'use strict';

const { usersUrl, fileUrl, describeKey } = require('./storage');
const prog = require('./progressCore');

/**
 * Player registry and admin tools.
 *
 * - Every signed-in player is registered by `POST /api/users/me` when the game loads. The reply
 *   tells the game whether the player has the beta rewards, is banned, or is an admin.
 * - Admins manage players through `/api/manage/users` and see every action in `/api/manage/audit`.
 *   (The routes avoid an `admin` prefix, which the Functions host reserves.)
 *
 * Beta rewards: a player is a beta player if they signed in before BETA_CUTOFF (2:30 pm UK time on
 * 4 December 2026). The server only started keeping a registry after that, so a beta reward that a
 * player's device earned before the cutoff (the old per-device grant) also counts. Admins can
 * grant or revoke beta for anyone, which overrides both.
 *
 * Who is an admin: only the GitHub account `ogdaastra`. This is fixed in code on purpose: no app
 * setting, Static Web Apps role or other sign-in provider can grant admin.
 *
 * Storage (see storage.js): the repository is public, so player records are NOT kept there. Set STORAGE_URL (or the older USERS_BLOB_URL) to a
 * SAS URL for one block blob in an Azure Storage account (read + write + create permissions) and
 * the registry is saved as a single JSON file with optimistic concurrency (ETag). Without it the
 * registry lives in memory and is lost whenever the API restarts.
 *
 * Privacy: records hold the sign-in id, the provider and the display name (the part of a Microsoft
 * email address before the @). Email addresses are never stored.
 *
 * Progression (see progressCore.js): each record also keeps the player's level, XP, unopened Nitro
 * crates and the garage items they have earned. Wins are reported by the game to
 * `/api/progress/win`, crates are opened (and rolled) here at `/api/progress/open`, and admins can
 * add or remove items, give crates and set levels from the admin panel.
 */

const BETA_CUTOFF = Date.parse(process.env.BETA_CUTOFF || '2026-12-04T14:30:00Z');
/** the only admin: GitHub sign-in with this username */
const ADMIN_PROVIDER = 'github';
const ADMIN_LOGIN = 'ogdaastra';
const MAX_USERS = 20000;
const MAX_AUDIT = 500;
const LIST_LIMIT = 5000;
/** don't rewrite the registry on every page load: refresh "last seen" at most this often */
const SEEN_REFRESH_MS = 10 * 60 * 1000;
/** how stale the cached registry may be for read-only checks (ban checks on other endpoints) */
/** how long after first registering a device's old beta grant still counts */
const DEVICE_CLAIM_WINDOW_MS = 24 * 3600e3;
const READ_CACHE_MS = 15 * 1000;

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };

function clean(s, max) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u001f\u007f<>]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** The signed-in user that Azure Static Web Apps forwards in x-ms-client-principal (base64 JSON). */
function parsePrincipal(headerValue) {
  if (!headerValue) return null;
  try {
    const p = JSON.parse(Buffer.from(String(headerValue), 'base64').toString('utf8'));
    if (!p || !p.userId) return null;
    const details = String(p.userDetails || '');
    return {
      userId: String(p.userId).slice(0, 128),
      provider: clean(p.identityProvider, 24).toLowerCase(),
      // the full userDetails (possibly an email) is only used for the admin check, never stored
      details: details.toLowerCase().slice(0, 256),
      name: clean(details.split('@')[0], 32) || 'Player',
    };
  } catch {
    return null;
  }
}

const TAG_IDS = ['dev', 'beta', 'contributor'];

function isAdmin(p) {
  // exact GitHub username only (SWA reports it as userDetails); roles and settings are ignored
  return !!p && p.provider === ADMIN_PROVIDER && p.details === ADMIN_LOGIN;
}

/** Only the GitHub `ogdaastra` account gets the rippling galaxy scoreboard name. */
function isGalaxyAccount(p) {
  return isAdmin(p);
}

function userHasGalaxyName(u) {
  return !!u && u.provider === ADMIN_PROVIDER && String(u.name || '').toLowerCase() === ADMIN_LOGIN;
}

function sanitizeTags(raw) {
  const t = raw && typeof raw === 'object' ? raw : {};
  return {
    dev: !!t.dev,
    contributor: !!t.contributor,
    beta: t.beta === 'granted' || t.beta === 'revoked' ? t.beta : 'auto',
  };
}

function sanitizeHiddenTags(raw) {
  if (!Array.isArray(raw)) return [];
  const set = new Set();
  for (const x of raw) {
    if (TAG_IDS.includes(x)) set.add(x);
  }
  return TAG_IDS.filter((id) => set.has(id));
}

// ------------------------------------------------------------------------------------------------
// Records
// ------------------------------------------------------------------------------------------------

function emptyDb() {
  return { version: 1, users: {}, audit: [] };
}

function sanitizeDb(v) {
  const db = emptyDb();
  if (!v || typeof v !== 'object') return db;
  if (v.users && typeof v.users === 'object') {
    for (const [id, u] of Object.entries(v.users)) {
      if (!u || typeof u !== 'object' || typeof id !== 'string') continue;
      db.users[id] = {
        id,
        name: clean(u.name, 32) || 'Player',
        provider: clean(u.provider, 24),
        firstSeen: Number(u.firstSeen) || Date.now(),
        lastSeen: Number(u.lastSeen) || Number(u.firstSeen) || Date.now(),
        visits: Math.max(0, Math.round(Number(u.visits) || 0)),
        deviceBeta: Number(u.deviceBeta) || 0,
        beta: u.beta === 'granted' || u.beta === 'revoked' ? u.beta : 'auto',
        horns: u.horns === 'granted' || u.horns === 'revoked' ? u.horns : 'auto',
        tags: sanitizeTags(u.tags),
        hiddenTags: sanitizeHiddenTags(u.hiddenTags),
        ban:
          u.ban && typeof u.ban === 'object'
            ? {
                reason: clean(u.ban.reason, 200),
                by: clean(u.ban.by, 32),
                at: Number(u.ban.at) || 0,
                until: u.ban.until == null ? null : Number(u.ban.until) || null,
              }
            : null,
        note: clean(u.note, 500),
        prog: prog.sanitizeProgress(u.prog),
      };
    }
  }
  if (Array.isArray(v.audit)) {
    db.audit = v.audit
      .filter((a) => a && typeof a === 'object')
      .slice(-MAX_AUDIT)
      .map((a) => ({
        at: Number(a.at) || 0,
        by: clean(a.by, 32),
        byId: clean(a.byId, 128),
        action: clean(a.action, 24),
        target: clean(a.target, 128),
        targetName: clean(a.targetName, 32),
        detail: clean(a.detail, 240),
      }));
  }
  return db;
}

function banActive(u, now = Date.now()) {
  return !!(u && u.ban && (u.ban.until == null || u.ban.until > now));
}

/** Why a player has (or hasn't) got the beta rewards. */
function betaSource(u) {
  if (u.beta === 'granted') return 'granted';
  if (u.beta === 'revoked') return 'revoked';
  if (u.firstSeen < BETA_CUTOFF) return 'early';
  if (u.deviceBeta) return 'device';
  return 'none';
}

function hasBeta(u) {
  const s = betaSource(u);
  return s === 'granted' || s === 'early' || s === 'device';
}

/** Scoreboard name tags: DEV and CONTRIBUTOR are admin-granted only; BETA follows beta status unless overridden. */
function hasTag(u, tag) {
  if (!u) return false;
  const t = sanitizeTags(u.tags);
  if (tag === 'dev') return t.dev;
  if (tag === 'contributor') return t.contributor;
  if (tag === 'beta') {
    if (t.beta === 'granted') return true;
    if (t.beta === 'revoked') return false;
    return hasBeta(u);
  }
  return false;
}

function unlockedTags(u) {
  return TAG_IDS.filter((id) => hasTag(u, id));
}

function activeTags(u) {
  const hidden = new Set(Array.isArray(u && u.hiddenTags) ? u.hiddenTags : []);
  return unlockedTags(u).filter((id) => !hidden.has(id));
}

/** Horn uploads: open to every signed-in player; admins can take it away. Never while banned. */
function canUploadHorns(u, now = Date.now()) {
  if (!u || banActive(u, now)) return false;
  return u.horns !== 'revoked';
}

function adminView(u, now = Date.now()) {
  return {
    id: u.id,
    name: u.name,
    provider: u.provider,
    firstSeen: u.firstSeen,
    lastSeen: u.lastSeen,
    visits: u.visits,
    beta: u.beta,
    betaSource: betaSource(u),
    hasBeta: hasBeta(u),
    deviceBeta: u.deviceBeta || null,
    horns: u.horns,
    canUploadHorns: canUploadHorns(u, now),
    tags: sanitizeTags(u.tags),
    unlockedTags: unlockedTags(u),
    activeTags: activeTags(u),
    galaxyName: userHasGalaxyName(u),
    banned: banActive(u, now),
    ban: u.ban,
    note: u.note,
    progress: prog.publicProgress(u.prog || prog.emptyProgress()),
  };
}

// ------------------------------------------------------------------------------------------------
// Stores
// ------------------------------------------------------------------------------------------------

class ConflictError extends Error {}

class MemoryStore {
  constructor() {
    this.durable = false;
    this.kind = 'memory';
    this.db = emptyDb();
    this.version = 0;
  }
  async load() {
    // hand out a copy so a failed mutation never leaves half-applied changes behind
    return { db: sanitizeDb(JSON.parse(JSON.stringify(this.db))), etag: String(this.version) };
  }
  async save(db, etag) {
    if (etag !== String(this.version)) throw new ConflictError('changed');
    this.db = db;
    this.version++;
  }
}

function httpError(op, status) {
  const e = new Error(`registry ${op} failed (${status})`);
  e.op = op;
  e.status = status;
  return e;
}

/** last storage failure on this instance, for the health check (never includes the URL) */
let lastError = null;
function noteError(e) {
  lastError = { at: Date.now(), op: (e && e.op) || 'unknown', status: (e && e.status) || 0, message: String((e && e.message) || e).slice(0, 160) };
}

/** One JSON block blob reached through a SAS URL. Uses ETags so concurrent writers never clobber. */
class BlobStore {
  constructor(url, fetchImpl) {
    this.durable = true;
    this.kind = 'blob';
    this.url = url;
    this.fetch = fetchImpl || globalThis.fetch;
  }
  async load() {
    const res = await this.fetch(this.url, { method: 'GET', headers: { 'x-ms-version': '2021-08-06' } });
    if (res.status === 404) return { db: emptyDb(), etag: null };
    if (!res.ok) throw httpError('read', res.status);
    const text = await res.text();
    let parsed = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    return { db: sanitizeDb(parsed), etag: res.headers.get('etag') };
  }
  async save(db, etag) {
    const headers = {
      'x-ms-version': '2021-08-06',
      'x-ms-blob-type': 'BlockBlob',
      'Content-Type': 'application/json; charset=utf-8',
    };
    if (etag) headers['If-Match'] = etag;
    else headers['If-None-Match'] = '*';
    const res = await this.fetch(this.url, { method: 'PUT', headers, body: JSON.stringify(db) });
    if (res.status === 412 || res.status === 409) throw new ConflictError('changed');
    if (!res.ok) throw httpError('write', res.status);
  }
}

let store = null;
let cache = null; // { db, at }

function getStore() {
  if (!store) {
    const url = usersUrl();
    store = url ? new BlobStore(url) : new MemoryStore();
  }
  return store;
}

/** For tests: swap the store (and clear the cache). */
function setStore(s) {
  store = s;
  cache = null;
}

async function readDb(maxAgeMs) {
  const now = Date.now();
  if (cache && now - cache.at <= maxAgeMs) return cache.db;
  const { db } = await getStore().load();
  cache = { db, at: now };
  return db;
}

const NO_CHANGE = Symbol('no-change');

/** Read-modify-write with retries on concurrent changes. fn returns a result, or NO_CHANGE. */
async function mutate(fn) {
  const s = getStore();
  for (let attempt = 0; attempt < 6; attempt++) {
    const { db, etag } = await s.load();
    const result = fn(db);
    if (result === NO_CHANGE) {
      cache = { db, at: Date.now() };
      return { db, result: undefined, changed: false };
    }
    try {
      await s.save(db, etag);
      cache = { db, at: Date.now() };
      return { db, result, changed: true };
    } catch (e) {
      if (!(e instanceof ConflictError)) throw e;
      await new Promise((r) => setTimeout(r, 40 + Math.random() * 120 * (attempt + 1)));
    }
  }
  throw new Error('registry is busy');
}

function audit(db, admin, action, target, detail) {
  db.audit.push({
    at: Date.now(),
    by: admin.name,
    byId: admin.userId,
    action,
    target: target ? target.id : '',
    targetName: target ? target.name : '',
    detail: clean(detail, 240),
  });
  if (db.audit.length > MAX_AUDIT) db.audit.splice(0, db.audit.length - MAX_AUDIT);
}

// ------------------------------------------------------------------------------------------------
// Handlers
// ------------------------------------------------------------------------------------------------

function json(status, body) {
  return { status, headers: JSON_HEADERS, jsonBody: body };
}

/** POST /api/users/me  body: { deviceBeta?: boolean } */
async function handleMe(req) {
  const p = parsePrincipal(req.principal);
  if (!p) return json(200, { signedIn: false });
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const now = Date.now();
  const { db } = await mutate((d) => {
    let u = d.users[p.userId];
    let changed = false;
    if (!u) {
      if (Object.keys(d.users).length >= MAX_USERS) return NO_CHANGE;
      u = d.users[p.userId] = {
        id: p.userId,
        name: p.name,
        provider: p.provider,
        firstSeen: now,
        lastSeen: now,
        visits: 1,
        deviceBeta: 0,
        beta: 'auto',
        horns: 'auto',
        tags: sanitizeTags(null),
        hiddenTags: [],
        ban: null,
        note: '',
        prog: prog.emptyProgress(),
      };
      changed = true;
    } else {
      if (u.name !== p.name || u.provider !== p.provider) {
        u.name = p.name;
        u.provider = p.provider;
        changed = true;
      }
      if (now - u.lastSeen > SEEN_REFRESH_MS) {
        u.lastSeen = now;
        u.visits++;
        changed = true;
      }
    }
    // a beta reward this device earned before the registry existed (admins can revoke it). Only
    // accepted while the account is new to the registry, so it can't be switched on later.
    if (body.deviceBeta === true && !u.deviceBeta && now - u.firstSeen < DEVICE_CLAIM_WINDOW_MS) {
      u.deviceBeta = now;
      changed = true;
    }
    return changed ? true : NO_CHANGE;
  });
  const u = db.users[p.userId];
  const admin = isAdmin(p);
  const galaxyName = isGalaxyAccount(p);
  if (!u) {
    // registry full: still answer sensibly
    return json(200, {
      signedIn: true,
      registered: false,
      beta: false,
      betaSource: 'none',
      banned: false,
      ban: null,
      isAdmin: admin,
      galaxyName,
      unlockedTags: [],
      activeTags: [],
      durable: getStore().durable,
    });
  }
  const banned = banActive(u, now);
  return json(200, {
    signedIn: true,
    registered: true,
    beta: hasBeta(u),
    betaSource: betaSource(u),
    banned,
    ban: banned ? { reason: u.ban.reason, until: u.ban.until } : null,
    isAdmin: admin,
    galaxyName,
    unlockedTags: unlockedTags(u),
    activeTags: activeTags(u),
    durable: getStore().durable,
    betaCutoff: BETA_CUTOFF,
    canUploadHorns: canUploadHorns(u, now),
    progress: prog.publicProgress(u.prog),
  });
}

/** GET /api/manage/users */
async function handleList(admin) {
  const db = await readDb(0);
  const now = Date.now();
  const all = Object.values(db.users);
  const users = all
    .sort((a, b) => b.lastSeen - a.lastSeen)
    .slice(0, LIST_LIMIT)
    .map((u) => adminView(u, now));
  return json(200, {
    users,
    total: all.length,
    stats: {
      players: all.length,
      beta: all.filter(hasBeta).length,
      banned: all.filter((u) => banActive(u, now)).length,
      hornUploaders: all.filter((u) => canUploadHorns(u, now)).length,
      activeToday: all.filter((u) => now - u.lastSeen < 24 * 3600 * 1000).length,
    },
    store: { durable: getStore().durable, kind: getStore().kind },
    betaCutoff: BETA_CUTOFF,
    you: { userId: admin.userId, name: admin.name },
  });
}

const DAY = 24 * 3600 * 1000;

/** POST /api/manage/users  body: { action, userId, ... } */
async function handleAction(admin, body) {
  if (!body || typeof body !== 'object') return json(400, { error: 'Bad request.' });
  const action = String(body.action || '');
  const userId = String(body.userId || '');
  if (!userId) return json(400, { error: 'No player given.' });
  if (!['ban', 'unban', 'beta', 'horns', 'tag', 'note', 'items', 'crate', 'clearCrates', 'level', 'resetProgress'].includes(action)) {
    return json(400, { error: `Unknown action: ${action}` });
  }
  if (action === 'ban' && userId === admin.userId) return json(400, { error: "You can't ban yourself." });

  let error = null;
  const { db, changed } = await mutate((d) => {
    const u = d.users[userId];
    if (!u) {
      error = json(404, { error: 'That player is not in the registry.' });
      return NO_CHANGE;
    }
    if (action === 'ban') {
      const reason = clean(body.reason, 200) || 'Breaking the rules';
      const days = Number(body.days);
      const until = Number.isFinite(days) && days > 0 ? Date.now() + Math.min(days, 3650) * DAY : null;
      u.ban = { reason, by: admin.name, at: Date.now(), until };
      audit(d, admin, 'ban', u, `${until ? `${Math.round(days)} day${Math.round(days) === 1 ? '' : 's'}` : 'permanent'}: ${reason}`);
      return true;
    }
    if (action === 'unban') {
      if (!u.ban) return NO_CHANGE;
      u.ban = null;
      audit(d, admin, 'unban', u, '');
      return true;
    }
    if (action === 'beta') {
      const mode = String(body.mode || '');
      if (!['auto', 'granted', 'revoked'].includes(mode)) {
        error = json(400, { error: 'Beta must be auto, granted or revoked.' });
        return NO_CHANGE;
      }
      if (u.beta === mode) return NO_CHANGE;
      const from = u.beta;
      u.beta = mode;
      audit(d, admin, 'beta', u, `${from} → ${mode}`);
      return true;
    }
    if (action === 'horns') {
      const mode = String(body.mode || '');
      if (!['auto', 'granted', 'revoked'].includes(mode)) {
        error = json(400, { error: 'Horn uploads must be auto, granted or revoked.' });
        return NO_CHANGE;
      }
      if (u.horns === mode) return NO_CHANGE;
      const from = u.horns;
      u.horns = mode;
      audit(d, admin, 'horns', u, `${from} → ${mode}`);
      return true;
    }
    if (action === 'tag') {
      const tag = String(body.tag || '');
      const mode = String(body.mode || '');
      if (!TAG_IDS.includes(tag)) {
        error = json(400, { error: 'Unknown tag.' });
        return NO_CHANGE;
      }
      u.tags = sanitizeTags(u.tags);
      if (tag === 'beta') {
        if (!['auto', 'granted', 'revoked'].includes(mode)) {
          error = json(400, { error: 'BETA tag must be auto, granted or revoked.' });
          return NO_CHANGE;
        }
        if (u.tags.beta === mode) return NO_CHANGE;
        const from = u.tags.beta;
        u.tags.beta = mode;
        audit(d, admin, 'tag', u, `BETA tag ${from} → ${mode}`);
        return true;
      }
      if (!['granted', 'none'].includes(mode)) {
        error = json(400, { error: 'Tag must be granted or none.' });
        return NO_CHANGE;
      }
      const next = mode === 'granted';
      if (u.tags[tag] === next) return NO_CHANGE;
      u.tags[tag] = next;
      audit(d, admin, 'tag', u, `${tag.toUpperCase()} tag ${next ? 'granted' : 'revoked'}`);
      return true;
    }
    if (action === 'items') {
      // add / remove garage items: lists of "slot:id". Starter items can't be taken away.
      const list = (v) => (Array.isArray(v) ? v.slice(0, 400).map(String) : []);
      const add = list(body.add).filter((k) => prog.isItemKey(k) && !prog.isStarterKey(k));
      const remove = list(body.remove).filter((k) => prog.isItemKey(k) && !prog.isStarterKey(k));
      const owned = new Set(u.prog.owned);
      const added = add.filter((k) => !owned.has(k));
      added.forEach((k) => owned.add(k));
      const removed = remove.filter((k) => owned.delete(k));
      if (!added.length && !removed.length) return NO_CHANGE;
      u.prog.owned = [...owned];
      const names = (ks) => ks.slice(0, 6).map(prog.itemLabel).join(', ') + (ks.length > 6 ? ` +${ks.length - 6} more` : '');
      const parts = [];
      if (added.length) parts.push(`added ${added.length}: ${names(added)}`);
      if (removed.length) parts.push(`removed ${removed.length}: ${names(removed)}`);
      audit(d, admin, 'garage', u, parts.join('; '));
      return true;
    }
    if (action === 'crate') {
      const tier = String(body.tier || '');
      if (!prog.TIERS.includes(tier)) {
        error = json(400, { error: 'Unknown crate.' });
        return NO_CHANGE;
      }
      const count = Math.max(1, Math.min(10, Math.round(Number(body.count) || 1)));
      const room = prog.R.limits.maxCrates - u.prog.crates.length;
      if (room <= 0) {
        error = json(400, { error: `${u.name} already has ${prog.R.limits.maxCrates} unopened crates.` });
        return NO_CHANGE;
      }
      const n = Math.min(count, room);
      for (let i = 0; i < n; i++) u.prog.crates.push({ id: prog.newCrateId(), tier, level: u.prog.level, src: 'admin', at: Date.now() });
      audit(d, admin, 'crate', u, `gave ${n} × ${prog.R.crates[tier].name}`);
      return true;
    }
    if (action === 'clearCrates') {
      if (!u.prog.crates.length) return NO_CHANGE;
      const n = u.prog.crates.length;
      u.prog.crates = [];
      audit(d, admin, 'crate', u, `removed ${n} unopened crate${n === 1 ? '' : 's'}`);
      return true;
    }
    if (action === 'level') {
      const level = Math.round(Number(body.level));
      if (!Number.isFinite(level) || level < 0 || level > prog.R.limits.maxLevel) {
        error = json(400, { error: `Level must be 0 to ${prog.R.limits.maxLevel}.` });
        return NO_CHANGE;
      }
      const xp = Math.max(0, Math.min(prog.levelNeed(level) - 1, Math.round(Number(body.xp) || 0)));
      if (u.prog.level === level && u.prog.xp === xp) return NO_CHANGE;
      const from = u.prog.level;
      u.prog.level = level;
      u.prog.xp = xp;
      audit(d, admin, 'level', u, `level ${from} → ${level}${xp ? ` (${xp} XP)` : ''}`);
      return true;
    }
    if (action === 'resetProgress') {
      u.prog = prog.emptyProgress();
      audit(d, admin, 'progress', u, 'reset level, crates and garage to the starter kit');
      return true;
    }
    // note
    const note = clean(body.note, 500);
    if (u.note === note) return NO_CHANGE;
    u.note = note;
    audit(d, admin, 'note', u, note ? 'updated the note' : 'cleared the note');
    return true;
  });
  if (error) return error;
  const u = db.users[userId];
  return json(200, { ok: true, changed, user: u ? adminView(u) : null });
}

/**
 * Player progression.
 *   GET  /api/progress        → { progress }
 *   POST /api/progress/win    body { mode: 'bot'|'online', difficulty?, boss?, goals? }
 *   POST /api/progress/open   body { crateId }
 */
async function handleProgress(req) {
  const p = parsePrincipal(req.principal);
  if (!p) return json(401, { error: 'Sign in to save progress to your account.' });
  try {
    if (req.method === 'GET' && !req.action) {
      const u = (await readDb(0)).users[p.userId];
      if (!u) return json(404, { error: 'Reload the game, then try again.' });
      return json(200, { progress: prog.publicProgress(u.prog) });
    }
    if (req.method !== 'POST') return json(405, { error: 'method not allowed' });
    const body = req.body && typeof req.body === 'object' ? req.body : {};
    if (req.action === 'win') {
      const report = {
        mode: body.mode === 'online' ? 'online' : 'bot',
        difficulty: ['rookie', 'pro', 'allstar'].includes(body.difficulty) ? body.difficulty : 'pro',
        boss: !!body.boss,
        goals: Math.max(0, Math.min(20, Math.round(Number(body.goals) || 0))),
      };
      let out = null;
      const { db } = await mutate((d) => {
        const u = d.users[p.userId];
        if (!u) return NO_CHANGE;
        out = prog.applyWin(u.prog, report);
        return out.ok ? true : NO_CHANGE;
      });
      const u = db.users[p.userId];
      if (!u || !out) return json(404, { error: 'Reload the game, then try again.' });
      if (!out.ok) {
        return json(429, {
          error: out.reason === 'daily_cap' ? 'You have earned all the XP you can today. Come back tomorrow.' : 'XP counts one win every few minutes.',
          reason: out.reason,
          retryInSec: out.retryInSec,
          progress: prog.publicProgress(u.prog),
        });
      }
      return json(200, { xp: out.xp, crates: out.crates, progress: prog.publicProgress(u.prog) });
    }
    if (req.action === 'open') {
      const crateId = String(body.crateId || '').slice(0, 32);
      let out = null;
      let found = true;
      const { db } = await mutate((d) => {
        const u = d.users[p.userId];
        if (!u) {
          found = false;
          return NO_CHANGE;
        }
        out = prog.openCrate(u.prog, crateId);
        return out ? true : NO_CHANGE;
      });
      const u = db.users[p.userId];
      if (!found || !u) return json(404, { error: 'Reload the game, then try again.' });
      if (!out) return json(404, { error: 'That crate has already been opened.', progress: prog.publicProgress(u.prog) });
      return json(200, { crate: out.crate, items: out.items, bonusXp: out.bonusXp, crates: out.crates, progress: prog.publicProgress(u.prog) });
    }
    return json(404, { error: 'Unknown progress action.' });
  } catch (e) {
    console.error('progress:', e && e.message ? e.message : e);
    noteError(e);
    return json(503, { error: 'Progress is unavailable right now. Your win was not counted.' });
  }
}

/** GET /api/manage/audit */
async function handleAudit() {
  const db = await readDb(0);
  return json(200, { entries: db.audit.slice().reverse(), store: { durable: getStore().durable, kind: getStore().kind } });
}

/**
 * Admin routes.
 * @param {{method: string, path: 'users'|'audit', principal: string|null, body: any}} req
 */
async function handleManage(req) {
  const p = parsePrincipal(req.principal);
  if (!p) return json(401, { error: 'Sign in first.' });
  if (!isAdmin(p)) return json(403, { error: 'Admins only.' });
  try {
    if (req.path === 'users' && req.method === 'GET') return await handleList(p);
    if (req.path === 'users' && req.method === 'POST') return await handleAction(p, req.body);
    if (req.path === 'audit' && req.method === 'GET') return await handleAudit();
    return json(405, { error: 'method not allowed' });
  } catch (e) {
    console.error('manage:', e && e.message ? e.message : e);
    noteError(e);
    const st = e && e.status;
    return json(500, {
      error:
        st === 403 || st === 401
          ? 'Storage refused the key (403). Check the SAS URL in STORAGE_URL: it needs Read, Create, Write and Delete, and must not be expired.'
          : st === 404 || st === 400
            ? `Storage said ${st}. STORAGE_URL should be a container SAS (…/registry?sv=…&sr=c…).`
            : 'The player registry is unavailable right now.',
    });
  }
}

async function handleUsersMe(req) {
  try {
    return await handleMe(req);
  } catch (e) {
    console.error('users/me:', e && e.message ? e.message : e);
    noteError(e);
    // storage is down: still tell the game who is signed in and whether they are the admin
    const p = parsePrincipal(req.principal);
    return json(200, {
      signedIn: !!p,
      registered: false,
      registryError: true,
      beta: false,
      betaSource: 'none',
      banned: false,
      ban: null,
      isAdmin: isAdmin(p),
      galaxyName: isGalaxyAccount(p),
      unlockedTags: [],
      activeTags: [],
      durable: getStore().durable,
    });
  }
}

/** POST /api/users/tags  body: { tag: 'dev'|'beta'|'contributor', enabled: boolean } */
async function handleUserTags(req) {
  const p = parsePrincipal(req.principal);
  if (!p) return json(401, { error: 'Sign in first.' });
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const tag = String(body.tag || '');
  if (!TAG_IDS.includes(tag) || typeof body.enabled !== 'boolean') {
    return json(400, { error: 'Bad tag toggle request.' });
  }
  try {
    let error = null;
    const { db } = await mutate((d) => {
      const u = d.users[p.userId];
      if (!u) {
        error = json(404, { error: 'Reload the game, then try again.' });
        return NO_CHANGE;
      }
      if (!hasTag(u, tag)) {
        error = json(403, { error: 'You have not unlocked that tag.' });
        return NO_CHANGE;
      }
      const hidden = new Set(sanitizeHiddenTags(u.hiddenTags));
      const had = hidden.has(tag);
      if (body.enabled) {
        if (!had) return NO_CHANGE;
        hidden.delete(tag);
      } else {
        if (had) return NO_CHANGE;
        hidden.add(tag);
      }
      u.hiddenTags = TAG_IDS.filter((id) => hidden.has(id));
      return true;
    });
    if (error) return error;
    const u = db.users[p.userId];
    return json(200, { ok: true, unlockedTags: unlockedTags(u), activeTags: activeTags(u) });
  } catch (e) {
    console.error('users/tags:', e && e.message ? e.message : e);
    noteError(e);
    return json(503, { error: 'Could not save tag preference right now.' });
  }
}

/**
 * Ban check for other endpoints (online rooms, horn uploads). Uses a briefly cached copy of the
 * registry and fails open if the registry can't be read, so an outage never locks everyone out.
 * Returns the ban ({reason, until}) or null.
 */
/** GET /api/users/health: is the storage key working? Never returns the URL or signature. */
async function handleHealth() {
  const s = getStore();
  const out = { store: s.kind, durable: s.durable, key: describeKey() };
  if (s.kind === 'blob') {
    try {
      const { db, etag } = await s.load();
      out.read = { ok: true, exists: !!etag, players: Object.keys(db.users).length };
    } catch (e) {
      out.read = { ok: false, status: e.status || 0 };
    }
    // write probe: only creates the file if missing; if it exists, Azure answers 409/412 (allowed, untouched)
    try {
      await s.save(emptyDb(), null);
      out.write = { ok: true, created: true };
    } catch (e) {
      out.write = e instanceof ConflictError ? { ok: true, created: false } : { ok: false, status: e.status || 0 };
    }
  }
  // horns need Delete too: deleting a file that doesn't exist answers 404 when allowed, 403 when not
  const probe = fileUrl('horns/.delete-probe');
  if (probe && s.kind === 'blob') {
    try {
      const res = await s.fetch(probe, { method: 'DELETE', headers: { 'x-ms-version': '2021-08-06' } });
      out.delete = { ok: res.status === 404 || res.status === 202, status: res.status };
    } catch {
      out.delete = { ok: false, status: 0 };
    }
  }
  out.hornsInContainer = !!probe;
  out.ok = s.kind !== 'blob' || (!!out.read && out.read.ok && !!out.write && out.write.ok && (!out.delete || out.delete.ok));
  out.lastError = lastError;
  return json(200, out);
}

/**
 * May this signed-in player upload a horn? Unlike bans this fails closed: if the registry can't be
 * read, nobody uploads (so a storage outage can't be used to flood the gallery).
 */
async function hornUploadAccess(principalHeader) {
  const p = parsePrincipal(principalHeader);
  if (!p) return { ok: false, status: 401, error: 'Sign in to save horns to your account.' };
  let u;
  try {
    u = (await readDb(READ_CACHE_MS)).users[p.userId];
  } catch {
    return { ok: false, status: 503, error: 'Horn uploads are unavailable right now.' };
  }
  if (!u) return { ok: false, status: 403, error: 'Reload the game, then try again.' };
  if (banActive(u)) return { ok: false, status: 403, error: banMessage({ reason: u.ban.reason, until: u.ban.until }) };
  if (!canUploadHorns(u)) return { ok: false, status: 403, error: 'An admin has turned off horn uploads for your account.' };
  return { ok: true };
}

async function banFor(principalHeader) {
  const p = parsePrincipal(principalHeader);
  if (!p) return null;
  try {
    const db = await readDb(READ_CACHE_MS);
    const u = db.users[p.userId];
    return banActive(u) ? { reason: u.ban.reason, until: u.ban.until } : null;
  } catch {
    return null;
  }
}

function banMessage(ban) {
  const when = ban.until ? ` until ${new Date(ban.until).toUTCString()}` : '';
  return `Your account is banned${when}. Reason: ${ban.reason}`;
}

module.exports = {
  handleHealth,
  hornUploadAccess,
  canUploadHorns,
  BETA_CUTOFF,
  TAG_IDS,
  parsePrincipal,
  isAdmin,
  isGalaxyAccount,
  sanitizeDb,
  betaSource,
  hasBeta,
  hasTag,
  unlockedTags,
  activeTags,
  banActive,
  MemoryStore,
  BlobStore,
  ConflictError,
  setStore,
  handleUsersMe,
  handleUserTags,
  handleManage,
  handleProgress,
  banFor,
  banMessage,
};
