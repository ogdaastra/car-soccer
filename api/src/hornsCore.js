'use strict';

/**
 * Goal horn gallery: short audio clips players cut from their own songs.
 *
 * - Anyone can list public clips and play them (that's how other players hear your horn online).
 * - Uploading / deleting needs Azure Static Web Apps sign-in; clips are saved against your account.
 * - Storage is the game's own (public) GitHub repository, so it costs nothing and needs no keys:
 *   a new clip is held in memory here and served straight away, then the "Goal horn gallery sync"
 *   GitHub Action (every 10 minutes) fetches it from /api/horns?sync=1 and commits it to
 *   horn-gallery/ with the workflow's built-in token. Committed clips are read back from
 *   raw.githubusercontent.com, so they survive restarts and ship with the code.
 * - HORN_GALLERY_REPO=off switches to a memory-only store (`durable: false`).
 */

const MAX_BYTES = 640 * 1024;
const MAX_DURATION_MS = 8500;
const MAX_PER_USER = 12;
const LIST_LIMIT = 300;
/** whole-gallery caps, so the repository can't be flooded */
const MAX_TOTAL_CLIPS = 400;
const MAX_PENDING = 60;
const MAX_PENDING_BYTES = 24 * 1024 * 1024;
const MAX_UPLOADS_PER_HOUR = 40;

const REPO = process.env.HORN_GALLERY_REPO || 'ogdaastra/car-soccer';
const BRANCH = process.env.HORN_GALLERY_BRANCH || 'main';
const GALLERY_DIR = 'horn-gallery';

const crypto = require('crypto');

const MIME_OK = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav']);
const MIME_EXT = { 'audio/webm': 'webm', 'audio/ogg': 'ogg', 'audio/mp4': 'm4a', 'audio/wav': 'wav' };

function sniffMime(buf) {
  if (buf.length < 12) return null;
  if (buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) return 'audio/webm';
  if (buf.toString('ascii', 0, 4) === 'OggS') return 'audio/ogg';
  if (buf.toString('ascii', 0, 4) === 'RIFF' && buf.toString('ascii', 8, 12) === 'WAVE') return 'audio/wav';
  if (buf.toString('ascii', 4, 8) === 'ftyp') return 'audio/mp4';
  return null;
}

function cleanName(s) {
  return String(s || '')
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 40);
}

function newId() {
  const a = 'abcdefghijkmnpqrstuvwxyz23456789';
  let s = '';
  for (let i = 0; i < 10; i++) s += a[Math.floor(Math.random() * a.length)];
  return s;
}

function isId(s) {
  return typeof s === 'string' && /^[a-z0-9]{6,16}$/.test(s);
}

/** Clip owners are stored as a one-way key, never the raw sign-in id (the gallery index is public). */
function ownerKey(userId) {
  return crypto.createHash('sha256').update('car-soccer-horn-owner:' + userId).digest('hex').slice(0, 32);
}

/** Validate a clip's details from an untrusted source (the repo index, or the sync job). */
function sanitizeMeta(m) {
  if (!m || typeof m !== 'object' || !isId(m.id)) return null;
  if (typeof m.owner !== 'string' || !/^[a-f0-9]{32}$/.test(m.owner)) return null;
  if (!MIME_OK.has(m.mime)) return null;
  const durationMs = Math.round(Number(m.durationMs));
  if (!Number.isFinite(durationMs) || durationMs < 300 || durationMs > MAX_DURATION_MS) return null;
  const size = Math.round(Number(m.size)) || 0;
  if (size < 0 || size > MAX_BYTES) return null;
  return {
    id: m.id,
    name: cleanName(m.name) || 'Untitled horn',
    owner: m.owner,
    ownerName: cleanName(String(m.ownerName || '').split('@')[0]).slice(0, 24) || 'Player',
    durationMs,
    isPublic: m.isPublic !== false,
    createdAt: Math.round(Number(m.createdAt)) || 0,
    mime: m.mime,
    size,
  };
}

function clipPath(meta) {
  return `${GALLERY_DIR}/clips/${meta.id}.${MIME_EXT[meta.mime]}`;
}

/** Azure SWA forwards the signed-in user as base64 JSON in x-ms-client-principal. */
function principalFrom(headerValue) {
  if (!headerValue) return null;
  try {
    const p = JSON.parse(Buffer.from(String(headerValue), 'base64').toString('utf8'));
    if (!p || !p.userId) return null;
    // never expose an email address (Microsoft sign-ins report one as userDetails)
    const details = String(p.userDetails || 'Player').split('@')[0];
    return { userId: String(p.userId).slice(0, 64), name: cleanName(details).slice(0, 32) || 'Player' };
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------------------------------------
// Stores
// ------------------------------------------------------------------------------------------------

class MemoryStore {
  constructor() {
    this.durable = false;
    this.clips = new Map();
    this.totalBytes = 0;
  }
  async list() {
    return [...this.clips.values()].map((c) => c.meta);
  }
  async get(id) {
    return this.clips.get(id) || null;
  }
  async put(meta, bytes) {
    // keep the in-memory fallback bounded
    while (this.totalBytes + bytes.length > 40 * 1024 * 1024 || this.clips.size >= 400) {
      const oldest = [...this.clips.values()].sort((a, b) => a.meta.createdAt - b.meta.createdAt)[0];
      if (!oldest) break;
      this.clips.delete(oldest.meta.id);
      this.totalBytes -= oldest.bytes.length;
    }
    this.clips.set(meta.id, { meta, bytes });
    this.totalBytes += bytes.length;
  }
  async remove(id) {
    const c = this.clips.get(id);
    if (c) {
      this.totalBytes -= c.bytes.length;
      this.clips.delete(id);
    }
  }
  async syncState() {
    return { clips: [], deletes: [] };
  }
}

class StoreFullError extends Error {}

/**
 * The repository-backed store. Committed clips come from the repo (via raw.githubusercontent.com,
 * jsDelivr as a fallback); new uploads and deletions wait here until the sync Action applies them.
 */
class RepoStore {
  constructor(repo, branch, fetchImpl) {
    this.durable = true;
    this.fetch = fetchImpl || ((...a) => fetch(...a));
    this.rawBase = `https://raw.githubusercontent.com/${repo}/${branch}/${GALLERY_DIR}`;
    this.cdnBase = `https://cdn.jsdelivr.net/gh/${repo}@${branch}/${GALLERY_DIR}`;
    this.pending = new Map(); // id -> { meta, bytes }
    this.deleted = new Map(); // id -> deletedAt
    this.committedList = [];
    this.committedAt = 0;
    this.loading = null;
    this.bytesCache = new Map(); // id -> Buffer (small LRU of committed clips)
    this.bytesCacheSize = 0;
  }

  /** Committed clips from the repo index (cached for a minute; the last good copy on failure). */
  async committed() {
    if (Date.now() - this.committedAt < 60000) return this.committedList;
    if (!this.loading) {
      this.loading = (async () => {
        try {
          const res = await this.fetch(`${this.rawBase}/index.json`, { headers: { 'User-Agent': 'car-soccer-horns' } });
          if (res.status === 404) this.committedList = [];
          else if (res.ok) {
            const j = await res.json();
            const list = Array.isArray(j && j.clips) ? j.clips : [];
            this.committedList = list.map(sanitizeMeta).filter(Boolean);
          }
          this.committedAt = Date.now();
        } catch {
          // keep the last good index; try again shortly
          this.committedAt = Date.now() - 45000;
        } finally {
          this.loading = null;
        }
      })();
    }
    await this.loading;
    return this.committedList;
  }

  async list() {
    const committed = await this.committed();
    const ids = new Set(committed.map((m) => m.id));
    // uploads the sync job has committed no longer need holding here
    for (const [id, p] of this.pending) if (ids.has(id)) this.dropPending(id, p);
    // tombstones go once the deletion is committed (kept an hour to beat stale CDN copies)
    for (const [id, at] of this.deleted) if (!ids.has(id) && Date.now() - at > 3600000) this.deleted.delete(id);
    const out = committed.filter((m) => !this.deleted.has(m.id));
    for (const p of this.pending.values()) out.push(p.meta);
    return out;
  }

  dropPending(id, p) {
    this.pending.delete(id);
    this.cacheBytes(id, p.bytes);
  }

  cacheBytes(id, bytes) {
    if (this.bytesCache.has(id)) return;
    this.bytesCache.set(id, bytes);
    this.bytesCacheSize += bytes.length;
    for (const [k, b] of this.bytesCache) {
      if (this.bytesCacheSize <= 32 * 1024 * 1024) break;
      this.bytesCache.delete(k);
      this.bytesCacheSize -= b.length;
    }
  }

  async get(id) {
    if (this.deleted.has(id)) return null;
    const p = this.pending.get(id);
    if (p) return p;
    const meta = (await this.list()).find((m) => m.id === id);
    if (!meta) return null;
    let bytes = this.bytesCache.get(id);
    if (!bytes) {
      const rel = clipPath(meta).slice(GALLERY_DIR.length + 1);
      for (const base of [this.rawBase, this.cdnBase]) {
        try {
          const res = await this.fetch(`${base}/${rel}`, { headers: { 'User-Agent': 'car-soccer-horns' } });
          if (!res.ok) continue;
          const b = Buffer.from(await res.arrayBuffer());
          if (b.length > MAX_BYTES || sniffMime(b) !== meta.mime) continue;
          bytes = b;
          break;
        } catch {
          /* try the next mirror */
        }
      }
      if (!bytes) throw new Error('clip unavailable');
      this.cacheBytes(id, bytes);
    }
    return { meta, bytes };
  }

  async put(meta, bytes) {
    let pendingBytes = 0;
    for (const p of this.pending.values()) pendingBytes += p.bytes.length;
    if (this.pending.size >= MAX_PENDING || pendingBytes + bytes.length > MAX_PENDING_BYTES) {
      throw new StoreFullError('pending full');
    }
    this.pending.set(meta.id, { meta, bytes });
  }

  async remove(id) {
    this.pending.delete(id);
    this.deleted.set(id, Date.now());
  }

  /** What the sync Action should commit: new clips (fetched by id) and deletions. */
  async syncState() {
    await this.list();
    return {
      clips: [...this.pending.values()].map((p) => p.meta),
      deletes: [...this.deleted.keys()],
    };
  }
}

let store = null;
function getStore() {
  if (store) return store;
  store = /^(off|none|memory)$/i.test(REPO) ? new MemoryStore() : new RepoStore(REPO, BRANCH);
  return store;
}

/** for tests */
function _setStore(s) {
  store = s;
}

const lastUploadAt = new Map();
const recentUploads = [];

function publicView(m, key) {
  return {
    id: m.id,
    name: m.name,
    ownerName: m.ownerName,
    durationMs: m.durationMs,
    createdAt: m.createdAt,
    isPublic: m.isPublic,
    mine: !!key && m.owner === key,
  };
}

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

/**
 * @param {{method: string, query: URLSearchParams, principal: string|null, body: Buffer|null}} req
 * @returns {Promise<{status: number, headers?: object, jsonBody?: object, body?: Buffer}>}
 */
async function handleHornRequest(req) {
  const s = getStore();
  const user = principalFrom(req.principal);
  const key = user ? ownerKey(user.userId) : null;
  const id = req.query.get('id');

  try {
    if (req.method === 'GET' && req.query.get('sync') === '1') {
      return { status: 200, headers: JSON_HEADERS, jsonBody: await s.syncState() };
    }

    if (req.method === 'GET' && id) {
      if (!isId(id)) return { status: 400, headers: JSON_HEADERS, jsonBody: { error: 'bad id' } };
      const c = await s.get(id);
      if (!c) return { status: 404, headers: JSON_HEADERS, jsonBody: { error: 'not found' } };
      return {
        status: 200,
        headers: {
          'Content-Type': c.meta.mime,
          'Cache-Control': 'public, max-age=31536000, immutable',
          'X-Content-Type-Options': 'nosniff',
          'Content-Disposition': 'inline',
        },
        body: c.bytes,
      };
    }

    if (req.method === 'GET') {
      const all = await s.list();
      const items = all
        .filter((m) => m.isPublic)
        .sort((a, b) => b.createdAt - a.createdAt)
        .slice(0, LIST_LIMIT)
        .map((m) => publicView(m, key));
      const mine = key
        ? all.filter((m) => m.owner === key).sort((a, b) => b.createdAt - a.createdAt).map((m) => publicView(m, key))
        : [];
      return { status: 200, headers: JSON_HEADERS, jsonBody: { durable: s.durable, signedIn: !!user, items, mine } };
    }

    if (req.method === 'POST') {
      if (!user) return { status: 401, headers: JSON_HEADERS, jsonBody: { error: 'Sign in to save horns to your account.' } };
      const bytes = req.body;
      if (!bytes || bytes.length < 64) return { status: 400, headers: JSON_HEADERS, jsonBody: { error: 'No audio received.' } };
      if (bytes.length > MAX_BYTES) return { status: 413, headers: JSON_HEADERS, jsonBody: { error: 'Clip is too large.' } };
      const mime = sniffMime(bytes);
      if (!mime) return { status: 415, headers: JSON_HEADERS, jsonBody: { error: 'Unsupported audio format.' } };
      const durationMs = Math.round(Number(req.query.get('dur')));
      if (!Number.isFinite(durationMs) || durationMs < 300 || durationMs > MAX_DURATION_MS) {
        return { status: 400, headers: JSON_HEADERS, jsonBody: { error: 'Clips must be 0.3 - 8 seconds long.' } };
      }
      const name = cleanName(req.query.get('name')) || 'Untitled horn';
      const now = Date.now();
      if (now - (lastUploadAt.get(user.userId) || 0) < 8000) {
        return { status: 429, headers: JSON_HEADERS, jsonBody: { error: 'Slow down - try again in a few seconds.' } };
      }
      while (recentUploads.length && now - recentUploads[0] > 3600000) recentUploads.shift();
      if (recentUploads.length >= MAX_UPLOADS_PER_HOUR) {
        return { status: 429, headers: JSON_HEADERS, jsonBody: { error: 'Lots of horns are being uploaded right now - try again later.' } };
      }
      const all = await s.list();
      if (all.filter((m) => m.owner === key).length >= MAX_PER_USER) {
        return { status: 409, headers: JSON_HEADERS, jsonBody: { error: `You can keep up to ${MAX_PER_USER} horns. Delete one first.` } };
      }
      if (all.length >= MAX_TOTAL_CLIPS) {
        return { status: 409, headers: JSON_HEADERS, jsonBody: { error: 'The horn gallery is full right now.' } };
      }
      let newClipId = newId();
      while (all.some((m) => m.id === newClipId)) newClipId = newId();
      const meta = {
        id: newClipId,
        name,
        owner: key,
        ownerName: cleanName(String(req.query.get('by') || '').split('@')[0]).slice(0, 24) || user.name,
        durationMs,
        isPublic: req.query.get('public') !== '0',
        createdAt: now,
        mime,
        size: bytes.length,
      };
      try {
        await s.put(meta, bytes);
      } catch (e) {
        if (e instanceof StoreFullError) {
          return { status: 503, headers: JSON_HEADERS, jsonBody: { error: 'The gallery is saving other horns - try again in a few minutes.' } };
        }
        throw e;
      }
      lastUploadAt.set(user.userId, now);
      recentUploads.push(now);
      return { status: 201, headers: JSON_HEADERS, jsonBody: { item: publicView(meta, key), durable: s.durable } };
    }

    if (req.method === 'DELETE') {
      if (!user) return { status: 401, headers: JSON_HEADERS, jsonBody: { error: 'Sign in first.' } };
      if (!isId(id)) return { status: 400, headers: JSON_HEADERS, jsonBody: { error: 'bad id' } };
      const c = await s.get(id);
      if (!c) return { status: 404, headers: JSON_HEADERS, jsonBody: { error: 'not found' } };
      if (c.meta.owner !== key) return { status: 403, headers: JSON_HEADERS, jsonBody: { error: 'Not your horn.' } };
      await s.remove(id);
      return { status: 200, headers: JSON_HEADERS, jsonBody: { ok: true } };
    }

    return { status: 405, headers: JSON_HEADERS, jsonBody: { error: 'method not allowed' } };
  } catch (e) {
    console.error('horns:', e && e.message ? e.message : e);
    return { status: 500, headers: JSON_HEADERS, jsonBody: { error: 'Horn storage is unavailable right now.' } };
  }
}

module.exports = {
  handleHornRequest,
  principalFrom,
  sniffMime,
  sanitizeMeta,
  ownerKey,
  clipPath,
  isId,
  MemoryStore,
  RepoStore,
  _setStore,
  MAX_BYTES,
  MAX_TOTAL_CLIPS,
  GALLERY_DIR,
};
