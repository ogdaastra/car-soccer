'use strict';

/**
 * Goal horn gallery: short audio clips players cut from their own songs.
 *
 * - Anyone can list public clips and play them (that's how other players hear your horn online).
 * - Uploading / deleting needs Azure Static Web Apps sign-in; clips are saved against your account.
 * - Storage: Azure Blob Storage when HORN_STORAGE_CONNECTION_STRING (or AzureWebJobsStorage /
 *   AZURE_STORAGE_CONNECTION_STRING) is set. Otherwise an in-memory store is used, which works but
 *   forgets everything when the function app restarts (the API reports `durable: false`).
 *
 * Each clip is one blob; its details live in the blob's metadata, so listing needs no index file.
 */

const MAX_BYTES = 640 * 1024;
const MAX_DURATION_MS = 8500;
const MAX_PER_USER = 12;
const LIST_LIMIT = 300;
const CONTAINER = process.env.HORN_STORAGE_CONTAINER || 'goal-horns';

const MIME_OK = new Set(['audio/webm', 'audio/ogg', 'audio/mp4', 'audio/wav']);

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
}

class BlobStore {
  constructor(connectionString) {
    // required lazily so the in-memory fallback works even without the SDK installed
    const { BlobServiceClient } = require('@azure/storage-blob');
    this.durable = true;
    this.container = BlobServiceClient.fromConnectionString(connectionString).getContainerClient(CONTAINER);
    this.ready = null;
    this.cache = null;
    this.cacheAt = 0;
  }
  async ensure() {
    if (!this.ready) this.ready = this.container.createIfNotExists().catch((e) => {
      this.ready = null;
      throw e;
    });
    return this.ready;
  }
  static metaToBlob(m) {
    return {
      name: encodeURIComponent(m.name),
      owner: encodeURIComponent(m.owner),
      ownername: encodeURIComponent(m.ownerName),
      durationms: String(m.durationMs),
      ispublic: m.isPublic ? '1' : '0',
      createdat: String(m.createdAt),
      mime: m.mime,
    };
  }
  static metaFromBlob(id, md) {
    const dec = (v) => {
      try {
        return decodeURIComponent(v || '');
      } catch {
        return '';
      }
    };
    return {
      id,
      name: dec(md.name),
      owner: dec(md.owner),
      ownerName: dec(md.ownername),
      durationMs: Number(md.durationms) || 0,
      isPublic: md.ispublic === '1',
      createdAt: Number(md.createdat) || 0,
      mime: MIME_OK.has(md.mime) ? md.mime : 'audio/webm',
    };
  }
  async list() {
    if (this.cache && Date.now() - this.cacheAt < 15000) return this.cache;
    await this.ensure();
    const out = [];
    for await (const b of this.container.listBlobsFlat({ includeMetadata: true, prefix: 'clips/' })) {
      out.push(BlobStore.metaFromBlob(b.name.slice(6), b.metadata || {}));
      if (out.length > 2000) break;
    }
    this.cache = out;
    this.cacheAt = Date.now();
    return out;
  }
  async get(id) {
    await this.ensure();
    const blob = this.container.getBlockBlobClient('clips/' + id);
    try {
      const props = await blob.getProperties();
      const bytes = await blob.downloadToBuffer();
      return { meta: BlobStore.metaFromBlob(id, props.metadata || {}), bytes };
    } catch (e) {
      if (e && e.statusCode === 404) return null;
      throw e;
    }
  }
  async put(meta, bytes) {
    await this.ensure();
    await this.container.getBlockBlobClient('clips/' + meta.id).uploadData(bytes, {
      blobHTTPHeaders: { blobContentType: meta.mime, blobCacheControl: 'public, max-age=31536000, immutable' },
      metadata: BlobStore.metaToBlob(meta),
    });
    this.cache = null;
  }
  async remove(id) {
    await this.ensure();
    await this.container.getBlockBlobClient('clips/' + id).deleteIfExists();
    this.cache = null;
  }
}

let store = null;
function getStore() {
  if (store) return store;
  const cs = process.env.HORN_STORAGE_CONNECTION_STRING || process.env.AZURE_STORAGE_CONNECTION_STRING || process.env.AzureWebJobsStorage;
  if (cs && !/UseDevelopmentStorage=true/i.test(cs)) {
    try {
      store = new BlobStore(cs);
      return store;
    } catch {
      /* fall through to memory */
    }
  }
  store = new MemoryStore();
  return store;
}

/** for tests */
function _setStore(s) {
  store = s;
}

const lastUploadAt = new Map();

function publicView(m, userId) {
  return {
    id: m.id,
    name: m.name,
    ownerName: m.ownerName,
    durationMs: m.durationMs,
    createdAt: m.createdAt,
    isPublic: m.isPublic,
    mine: !!userId && m.owner === userId,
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
  const id = req.query.get('id');

  try {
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
        .map((m) => publicView(m, user && user.userId));
      const mine = user
        ? all.filter((m) => m.owner === user.userId).sort((a, b) => b.createdAt - a.createdAt).map((m) => publicView(m, user.userId))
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
      const all = await s.list();
      if (all.filter((m) => m.owner === user.userId).length >= MAX_PER_USER) {
        return { status: 409, headers: JSON_HEADERS, jsonBody: { error: `You can keep up to ${MAX_PER_USER} horns. Delete one first.` } };
      }
      const meta = {
        id: newId(),
        name,
        owner: user.userId,
        ownerName: cleanName(String(req.query.get('by') || '').split('@')[0]).slice(0, 24) || user.name,
        durationMs,
        isPublic: req.query.get('public') !== '0',
        createdAt: now,
        mime,
      };
      await s.put(meta, bytes);
      lastUploadAt.set(user.userId, now);
      return { status: 201, headers: JSON_HEADERS, jsonBody: { item: publicView(meta, user.userId), durable: s.durable } };
    }

    if (req.method === 'DELETE') {
      if (!user) return { status: 401, headers: JSON_HEADERS, jsonBody: { error: 'Sign in first.' } };
      if (!isId(id)) return { status: 400, headers: JSON_HEADERS, jsonBody: { error: 'bad id' } };
      const c = await s.get(id);
      if (!c) return { status: 404, headers: JSON_HEADERS, jsonBody: { error: 'not found' } };
      if (c.meta.owner !== user.userId) return { status: 403, headers: JSON_HEADERS, jsonBody: { error: 'Not your horn.' } };
      await s.remove(id);
      return { status: 200, headers: JSON_HEADERS, jsonBody: { ok: true } };
    }

    return { status: 405, headers: JSON_HEADERS, jsonBody: { error: 'method not allowed' } };
  } catch (e) {
    return { status: 500, headers: JSON_HEADERS, jsonBody: { error: 'Horn storage is unavailable right now.' } };
  }
}

module.exports = { handleHornRequest, principalFrom, sniffMime, MemoryStore, _setStore };
