'use strict';

/**
 * Bug reports: anyone can send one from the game's "Report a bug" button; only the admin can read
 * them (in the admin panel). Kept in bugs.json in the private storage container (STORAGE_URL),
 * or in memory when there is no container (lost on restart).
 */

const crypto = require('crypto');
const { fileUrl } = require('./storage');
const { parsePrincipal, isAdmin } = require('./usersCore');

const MAX_REPORTS = 500;
const MAX_TEXT = 2000;
const PER_SENDER_WINDOW_MS = 10 * 60 * 1000;
const PER_SENDER_MAX = 5;
const STATUSES = new Set(['open', 'resolved']);

const JSON_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' };
const reply = (status, jsonBody) => ({ status, headers: JSON_HEADERS, jsonBody });

function clean(s, max) {
  return String(s == null ? '' : s)
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .trim()
    .slice(0, max);
}

function sanitizeReport(r) {
  if (!r || typeof r !== 'object' || typeof r.id !== 'string' || !/^[a-f0-9]{12}$/.test(r.id)) return null;
  const text = clean(r.text, MAX_TEXT);
  if (!text) return null;
  const ctx = r.context && typeof r.context === 'object' ? r.context : {};
  return {
    id: r.id,
    at: Math.round(Number(r.at)) || 0,
    text,
    name: clean(r.name, 32) || 'Guest',
    signedIn: !!r.signedIn,
    status: STATUSES.has(r.status) ? r.status : 'open',
    context: {
      mode: clean(ctx.mode, 24),
      map: clean(ctx.map, 24),
      online: !!ctx.online,
      screen: clean(ctx.screen, 24),
      agent: clean(ctx.agent, 200),
      quality: clean(ctx.quality, 16),
    },
  };
}

class MemoryStore {
  constructor() {
    this.kind = 'memory';
    this.list = [];
  }
  async load() {
    return { list: this.list.slice(), etag: null };
  }
  async save(list) {
    this.list = list.slice();
  }
}

class BlobStore {
  constructor(url) {
    this.kind = 'blob';
    this.url = url;
  }
  async load() {
    const res = await fetch(this.url, { headers: { 'x-ms-version': '2021-08-06' } });
    if (res.status === 404) return { list: [], etag: null };
    if (!res.ok) throw new Error(`bug reports read failed (${res.status})`);
    let parsed = [];
    try {
      parsed = JSON.parse(await res.text());
    } catch {
      parsed = [];
    }
    const list = (Array.isArray(parsed) ? parsed : []).map(sanitizeReport).filter(Boolean);
    return { list, etag: res.headers.get('etag') };
  }
  async save(list, etag) {
    const headers = { 'x-ms-version': '2021-08-06', 'x-ms-blob-type': 'BlockBlob', 'Content-Type': 'application/json; charset=utf-8' };
    if (etag) headers['If-Match'] = etag;
    else headers['If-None-Match'] = '*';
    const res = await fetch(this.url, { method: 'PUT', headers, body: JSON.stringify(list) });
    if (res.status === 409 || res.status === 412) {
      const e = new Error('changed');
      e.conflict = true;
      throw e;
    }
    if (!res.ok) throw new Error(`bug reports write failed (${res.status})`);
  }
}

let store = null;
function getStore() {
  if (!store) {
    const url = fileUrl('bugs.json');
    store = url ? new BlobStore(url) : new MemoryStore();
  }
  return store;
}
/** tests swap in a store */
function setStore(s) {
  store = s;
}

/** load, change, save; retried when someone else saved in between */
async function update(fn) {
  for (let i = 0; i < 4; i++) {
    const { list, etag } = await getStore().load();
    const next = fn(list);
    try {
      await getStore().save(next, etag);
      return next;
    } catch (e) {
      if (!e.conflict) throw e;
    }
  }
  throw new Error('bug reports busy');
}

const recent = new Map(); // sender -> timestamps
function rateLimited(sender, now) {
  const times = (recent.get(sender) || []).filter((t) => now - t < PER_SENDER_WINDOW_MS);
  if (times.length >= PER_SENDER_MAX) {
    recent.set(sender, times);
    return true;
  }
  times.push(now);
  recent.set(sender, times);
  if (recent.size > 5000) recent.clear();
  return false;
}

/** POST /api/bugs from the game */
async function handleReport({ principal, body, ip, now = Date.now() }) {
  const text = clean(body && body.text, MAX_TEXT);
  if (text.length < 5) return reply(400, { error: 'Tell us a little more about the bug.' });
  const p = parsePrincipal(principal);
  const sender = p ? 'u:' + p.userId : 'ip:' + String(ip || 'unknown').split(',')[0].trim();
  if (rateLimited(sender, now)) return reply(429, { error: 'You have sent a lot of reports. Try again in a few minutes.' });
  const report = sanitizeReport({
    id: crypto.randomBytes(6).toString('hex'),
    at: now,
    text,
    name: p ? p.name : body && body.name,
    signedIn: !!p,
    status: 'open',
    context: body && body.context,
  });
  try {
    await update((list) => [report, ...list].slice(0, MAX_REPORTS));
  } catch {
    return reply(503, { error: 'Could not save the report right now. Try again later.' });
  }
  return reply(200, { ok: true, id: report.id });
}

/** GET / POST /api/manage/bugs from the admin panel */
async function handleManageBugs({ method, principal, body }) {
  if (!isAdmin(parsePrincipal(principal))) return reply(403, { error: 'Admins only.' });
  try {
    if (method === 'GET') {
      const { list } = await getStore().load();
      return reply(200, { reports: list, durable: getStore().kind === 'blob' });
    }
    const id = body && typeof body.id === 'string' ? body.id : '';
    const action = body && body.action;
    if (!/^[a-f0-9]{12}$/.test(id) || !['resolve', 'reopen', 'remove'].includes(action)) {
      return reply(400, { error: 'Unknown report or action.' });
    }
    const list = await update((l) =>
      action === 'remove'
        ? l.filter((r) => r.id !== id)
        : l.map((r) => (r.id === id ? { ...r, status: action === 'resolve' ? 'resolved' : 'open' } : r))
    );
    return reply(200, { reports: list, durable: getStore().kind === 'blob' });
  } catch {
    return reply(503, { error: 'Bug reports are unavailable right now.' });
  }
}

module.exports = { handleReport, handleManageBugs, setStore, MemoryStore, sanitizeReport };
