'use strict';

const crypto = require('node:crypto');

const MAX_ROOMS = 64;
const ROOM_TTL_MS = 120_000;
const PEER_TTL_MS = 22_000;
const MAX_QUEUE_PER_PEER = 96;
const MAX_GUEST_CTRL_QUEUE = 128;
const MAX_SNAP_B64_LEN = 2048;
const FORMAT_MAX_PLAYERS = { '1v1': 2, '2v2': 4, '3v3': 6 };

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

/** @type {Map<string, any>} */
const rooms = new Map();

const BASE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate',
  Pragma: 'no-cache',
  'Content-Type': 'application/json; charset=utf-8',
};

function randHex(bytes) {
  return crypto.randomBytes(bytes).toString('hex');
}

function generateRoomCode() {
  let out = '';
  const bytes = crypto.randomBytes(6);
  for (let i = 0; i < 6; i++) {
    out += ROOM_ALPHABET[bytes[i] % ROOM_ALPHABET.length];
  }
  return out;
}

function sanitizeCode(raw) {
  return String(raw || '')
    .replace(/[^a-zA-Z0-9]/g, '')
    .toUpperCase()
    .slice(0, 8);
}

function sanitizeName(raw) {
  const cleaned = String(raw || '')
    .replace(/[^\w \-.]/g, '')
    .trim()
    .slice(0, 16);
  return cleaned || 'Player';
}

function sanitizeFormat(raw) {
  return raw === '2v2' || raw === '3v3' ? raw : '1v1';
}

function sanitizeGameMode(raw) {
  return raw === 'heatseeker' || raw === 'dropshot' ? raw : 'soccar';
}

function pushBounded(arr, item, limit) {
  if (arr.length >= limit) {
    arr.splice(0, arr.length - limit + 1);
  }
  arr.push(item);
}

function pruneRoomPeers(room, now) {
  const hostPeer = room.peers.get(room.hostId);
  for (const [pid, peer] of room.peers.entries()) {
    if (pid === room.hostId) continue;
    // Only expire peers that haven't polled recently AND aren't in an active WebRTC-only match
    // (During WebRTC matches guests stop polling /api/signal once DataChannel is open; they only
    // re-contact /api/signal if leaving or relaying. During lobby/connecting or relay, expire stale peers.)
    const timeout = peer.isRelaying ? PEER_TTL_MS : 90_000;
    if (now - peer.lastSeen > timeout) {
      room.peers.delete(pid);
      room.relay.hostOutCtrl.delete(pid);
      room.relay.guestInputs.delete(pid);
      if (hostPeer && peer.isRelaying) {
        pushBounded(hostPeer.queue, { type: 'peer_left', from: pid }, MAX_QUEUE_PER_PEER);
      }
    }
  }
}

function pruneStale(now) {
  for (const [code, room] of rooms.entries()) {
    if (now - room.lastHostSeen > ROOM_TTL_MS) {
      rooms.delete(code);
      continue;
    }
    pruneRoomPeers(room, now);
  }
}

function listPublicRooms(now) {
  pruneStale(now);
  const out = [];
  for (const room of rooms.values()) {
    out.push({
      roomCode: room.code,
      hostName: room.hostName,
      format: room.format,
      gameMode: room.gameMode || 'soccar',
      phase: room.phase,
      playerCount: room.playerCount,
      maxPlayers: room.maxPlayers,
      ageSec: Math.max(0, Math.floor((now - room.createdAt) / 1000)),
    });
  }
  out.sort((a, b) => a.ageSec - b.ageSec);
  return out;
}

function applyHostMeta(room, meta) {
  if (!meta || typeof meta !== 'object') return;
  if (meta.format === '1v1' || meta.format === '2v2' || meta.format === '3v3') {
    room.format = meta.format;
    room.maxPlayers = FORMAT_MAX_PLAYERS[meta.format];
  }
  if (meta.gameMode === 'soccar' || meta.gameMode === 'heatseeker' || meta.gameMode === 'dropshot') {
    room.gameMode = meta.gameMode;
  }
  if (
    meta.phase === 'lobby' ||
    meta.phase === 'countdown' ||
    meta.phase === 'playing' ||
    meta.phase === 'goal_scored' ||
    meta.phase === 'goal_replay' ||
    meta.phase === 'post_match'
  ) {
    room.phase = meta.phase;
  }
  if (typeof meta.playerCount === 'number' && Number.isFinite(meta.playerCount)) {
    room.playerCount = Math.max(1, Math.min(6, Math.floor(meta.playerCount)));
  }
  if (typeof meta.hostName === 'string' && meta.hostName.trim()) {
    room.hostName = sanitizeName(meta.hostName);
  }
}

function okResp(jsonBody, status = 200) {
  return { status, headers: BASE_HEADERS, jsonBody };
}

/**
 * Pure request dispatcher used both by Azure Functions v4 (`/api/signal`)
 * and local dev/E2E verification servers.
 */
function handleSignalRequest(method, body, now = Date.now()) {
  const upperMethod = String(method || 'GET').toUpperCase();

  if (upperMethod === 'OPTIONS') {
    return { status: 204, headers: BASE_HEADERS, jsonBody: null };
  }

  if (upperMethod === 'GET') {
    return okResp({
      ok: true,
      mode: 'azure-swa',
      serverTime: now,
      rooms: listPublicRooms(now),
    });
  }

  if (upperMethod !== 'POST') {
    return okResp({ ok: false, error: 'Method not allowed' }, 405);
  }

  if (!body || typeof body !== 'object') {
    return okResp({ ok: false, error: 'Invalid JSON payload' }, 400);
  }

  const action = String(body.action || '');
  pruneStale(now);

  if (action === 'list') {
    return okResp({
      ok: true,
      mode: 'azure-swa',
      serverTime: now,
      rooms: listPublicRooms(now),
    });
  }

  if (action === 'create') {
    if (rooms.size >= MAX_ROOMS) {
      let oldestCode = null;
      let oldestSeen = Infinity;
      for (const [c, r] of rooms.entries()) {
        if (r.lastHostSeen < oldestSeen) {
          oldestSeen = r.lastHostSeen;
          oldestCode = c;
        }
      }
      if (oldestCode) rooms.delete(oldestCode);
    }

    let code = sanitizeCode(body.roomCode);
    if (!code || code.length < 4 || rooms.has(code)) {
      code = generateRoomCode();
      while (rooms.has(code)) code = generateRoomCode();
    }

    const format = sanitizeFormat(body.format);
    const gameMode = sanitizeGameMode(body.gameMode);
    const maxPlayers = FORMAT_MAX_PLAYERS[format];
    const hostId = `h_${randHex(6)}`;
    const hostToken = randHex(16);
    const hostName = sanitizeName(body.hostName);

    const peers = new Map();
    peers.set(hostId, { lastSeen: now, queue: [], isRelaying: false });

    const room = {
      code,
      hostId,
      hostToken,
      hostName,
      format,
      gameMode,
      phase: 'lobby',
      playerCount: 1,
      maxPlayers,
      createdAt: now,
      lastHostSeen: now,
      peers,
      relay: {
        latestSnapB64: null,
        snapSeq: 0,
        hostOutCtrl: new Map(),
        guestInCtrl: [],
        guestInputs: new Map(),
      },
    };
    rooms.set(code, room);

    return okResp({
      ok: true,
      roomCode: code,
      peerId: hostId,
      hostToken,
      format,
      maxPlayers,
    });
  }

  if (action === 'join') {
    const code = sanitizeCode(body.roomCode);
    const room = rooms.get(code);
    if (!room) {
      return okResp({ ok: false, error: `Room ${code || '?'} not found (host offline or invalid code)` }, 404);
    }
    pruneRoomPeers(room, now);
    if (room.playerCount >= room.maxPlayers && room.peers.size >= room.maxPlayers) {
      return okResp({ ok: false, error: `Room ${code} is full (${room.format})` }, 409);
    }

    const guestId = `g_${randHex(6)}`;
    const guestName = sanitizeName(body.guestName);
    room.peers.set(guestId, { lastSeen: now, queue: [], isRelaying: false });
    room.relay.hostOutCtrl.set(guestId, []);

    const hostPeer = room.peers.get(room.hostId);
    if (hostPeer) {
      pushBounded(
        hostPeer.queue,
        { type: 'peer_joined', from: guestId, name: guestName },
        MAX_QUEUE_PER_PEER
      );
    }

    return okResp({
      ok: true,
      roomCode: room.code,
      peerId: guestId,
      hostId: room.hostId,
      format: room.format,
    });
  }

  if (action === 'signal') {
    const code = sanitizeCode(body.roomCode);
    const room = rooms.get(code);
    if (!room) {
      return okResp({ ok: false, closed: true, error: 'Room not found' });
    }
    const from = String(body.from || '');
    const to = String(body.to || '');
    const fromPeer = room.peers.get(from);
    const toPeer = room.peers.get(to);
    if (!fromPeer || !toPeer) {
      return okResp({ ok: false, error: 'Peer not in room' }, 404);
    }

    fromPeer.lastSeen = now;
    if (from === room.hostId) room.lastHostSeen = now;

    if (body.payload && typeof body.payload === 'object') {
      if (body.payload.kind === 'use_relay') {
        fromPeer.isRelaying = true;
        toPeer.isRelaying = true;
      }
      pushBounded(
        toPeer.queue,
        { type: 'signal', from, payload: body.payload },
        MAX_QUEUE_PER_PEER
      );
    }
    return okResp({ ok: true });
  }

  if (action === 'poll') {
    const code = sanitizeCode(body.roomCode);
    const room = rooms.get(code);
    if (!room) {
      return okResp({ ok: false, closed: true, error: 'Room closed' });
    }
    const peerId = String(body.peerId || '');
    const peer = room.peers.get(peerId);
    if (!peer) {
      return okResp({ ok: false, closed: true, error: 'Peer disconnected' });
    }

    peer.lastSeen = now;
    if (peerId === room.hostId) {
      room.lastHostSeen = now;
      applyHostMeta(room, body.hostMeta);
    }

    const messages = peer.queue.splice(0, peer.queue.length);
    return okResp({ ok: true, messages });
  }

  if (action === 'relay_host') {
    const code = sanitizeCode(body.roomCode);
    const room = rooms.get(code);
    if (!room) {
      return okResp({ ok: false, closed: true, error: 'Room closed' });
    }
    const peerId = String(body.peerId || '');
    const hostToken = String(body.hostToken || '');
    if (peerId !== room.hostId || hostToken !== room.hostToken) {
      return okResp({ ok: false, error: 'Unauthorized host token' }, 403);
    }

    const hostPeer = room.peers.get(room.hostId);
    if (hostPeer) hostPeer.lastSeen = now;
    room.lastHostSeen = now;
    applyHostMeta(room, body.hostMeta);

    if (typeof body.snapB64 === 'string' && body.snapB64.length > 0 && body.snapB64.length <= MAX_SNAP_B64_LEN) {
      room.relay.latestSnapB64 = body.snapB64;
      room.relay.snapSeq++;
    }

    if (Array.isArray(body.outCtrl)) {
      const limit = Math.min(body.outCtrl.length, 64);
      for (let i = 0; i < limit; i++) {
        const entry = body.outCtrl[i];
        if (!entry || typeof entry.raw !== 'string' || entry.raw.length > 8192) continue;
        if (entry.to === '*') {
          for (const [gid, q] of room.relay.hostOutCtrl.entries()) {
            if (room.peers.has(gid)) {
              pushBounded(q, entry.raw, MAX_QUEUE_PER_PEER);
            }
          }
        } else if (typeof entry.to === 'string') {
          const q = room.relay.hostOutCtrl.get(entry.to);
          if (q) pushBounded(q, entry.raw, MAX_QUEUE_PER_PEER);
        }
      }
    }

    const inputs = [];
    for (const [from, b64] of room.relay.guestInputs.entries()) {
      inputs.push({ from, b64 });
    }
    room.relay.guestInputs.clear();

    const ctrl = room.relay.guestInCtrl.splice(0, room.relay.guestInCtrl.length);
    const signals = hostPeer ? hostPeer.queue.splice(0, hostPeer.queue.length) : [];

    return okResp({ ok: true, inputs, ctrl, signals });
  }

  if (action === 'relay_guest') {
    const code = sanitizeCode(body.roomCode);
    const room = rooms.get(code);
    if (!room) {
      return okResp({ ok: false, closed: true, error: 'Host closed the room' });
    }
    const peerId = String(body.peerId || '');
    const peer = room.peers.get(peerId);
    if (!peer || peerId === room.hostId) {
      return okResp({ ok: false, closed: true, error: 'Not connected to room' });
    }

    peer.lastSeen = now;
    peer.isRelaying = true;

    if (typeof body.inputB64 === 'string' && body.inputB64.length > 0 && body.inputB64.length <= 128) {
      room.relay.guestInputs.set(peerId, body.inputB64);
    }

    if (Array.isArray(body.ctrl)) {
      const limit = Math.min(body.ctrl.length, 16);
      for (let i = 0; i < limit; i++) {
        const raw = body.ctrl[i];
        if (typeof raw === 'string' && raw.length <= 4096) {
          pushBounded(room.relay.guestInCtrl, { from: peerId, raw }, MAX_GUEST_CTRL_QUEUE);
        }
      }
    }

    const outQueue = room.relay.hostOutCtrl.get(peerId);
    const ctrl = outQueue ? outQueue.splice(0, outQueue.length) : [];
    const signals = peer.queue.splice(0, peer.queue.length);

    const lastSnapSeq = typeof body.lastSnapSeq === 'number' ? body.lastSnapSeq : -1;
    const hasNewSnap = room.relay.latestSnapB64 !== null && room.relay.snapSeq !== lastSnapSeq;

    return okResp({
      ok: true,
      snapB64: hasNewSnap ? room.relay.latestSnapB64 : null,
      snapSeq: room.relay.snapSeq,
      ctrl,
      signals,
    });
  }

  if (action === 'leave') {
    const code = sanitizeCode(body.roomCode);
    const room = rooms.get(code);
    if (!room) return okResp({ ok: true });

    const peerId = String(body.peerId || '');
    if (peerId === room.hostId) {
      if (!body.hostToken || body.hostToken === room.hostToken) {
        rooms.delete(code);
      }
    } else if (room.peers.has(peerId)) {
      room.peers.delete(peerId);
      room.relay.hostOutCtrl.delete(peerId);
      room.relay.guestInputs.delete(peerId);
      const hostPeer = room.peers.get(room.hostId);
      if (hostPeer) {
        pushBounded(hostPeer.queue, { type: 'peer_left', from: peerId }, MAX_QUEUE_PER_PEER);
      }
    }
    return okResp({ ok: true });
  }

  return okResp({ ok: false, error: `Unknown action: ${action}` }, 400);
}

function resetAllRoomsForTests() {
  rooms.clear();
}

module.exports = {
  handleSignalRequest,
  resetAllRoomsForTests,
};
