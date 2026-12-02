'use strict';

const crypto = require('node:crypto');

const MAX_ROOMS = 64;
const ROOM_TTL_MS = 120_000;
const STUB_TTL_MS = 35_000;
const CLOSED_TOMBSTONE_TTL_MS = 60_000;
const PEER_TTL_MS = 28_000;
const MAX_QUEUE_PER_PEER = 96;
const MAX_CTRL_LOG_PER_PEER = 48;
const MAX_SNAP_B64_LEN = 4096;
const FORMAT_MAX_PLAYERS = { '1v1': 2, '2v2': 4, '3v3': 6 };

const ROOM_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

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

function sanitizePeerId(raw, prefix) {
  const s = String(raw || '').trim();
  const re = prefix ? new RegExp(`^${prefix}_[a-fA-F0-9]{6,20}$`) : /^[hg]_[a-fA-F0-9]{6,20}$/;
  return re.test(s) ? s : '';
}

function sanitizeToken(raw) {
  const s = String(raw || '').trim();
  return /^[a-fA-F0-9]{16,64}$/.test(s) ? s : '';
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

function trimSeqMap(map, ackSeq, limit) {
  if (!map) return;
  if (ackSeq > 0) {
    for (const seq of map.keys()) {
      if (seq <= ackSeq) map.delete(seq);
    }
  }
  while (map.size > limit) {
    let minSeq = Infinity;
    for (const seq of map.keys()) {
      if (seq < minSeq) minSeq = seq;
    }
    if (minSeq === Infinity) break;
    map.delete(minSeq);
  }
}

function okResp(jsonBody, status = 200) {
  return { status, headers: BASE_HEADERS, jsonBody };
}

/**
 * Creates an isolated per-worker signaling + relay store.
 * Azure Static Web Apps Managed Functions can run across multiple stateless workers concurrently;
 * every action in this store is therefore designed to be multi-worker safe:
 *   - Cold workers auto-hydrate rooms on host poll/relay_host and hold non-public stubs on guest signal/relay_guest.
 *   - Only explicit host `leave` tombstones return `explicitClosed: true` (cold misses NEVER falsely close a room).
 *   - Reliable control messages carry monotonic `seq` + `ack` numbers so zero lobby/match/chat events drop across workers.
 *   - Snapshots use Host-monotonic `snapSeq` checked with `>` so switching workers never rewinds time.
 */
function createSignalStore(workerId = `w_${randHex(3)}`) {
  /** @type {Map<string, any>} */
  const rooms = new Map();
  /** @type {Map<string, number>} */
  const closedRooms = new Map();

  function makeEmptyRoom(code, hostId, hostToken, hostName, format, gameMode, now, hydrated) {
    const cleanFmt = sanitizeFormat(format);
    const cleanMode = sanitizeGameMode(gameMode);
    const maxPlayers = FORMAT_MAX_PLAYERS[cleanFmt];
    const peers = new Map();
    if (hostId) {
      peers.set(hostId, { lastSeen: now, queue: [], isRelaying: false });
    }
    return {
      code,
      hostId: hostId || '',
      hostToken: hostToken || '',
      hostName: sanitizeName(hostName),
      format: cleanFmt,
      gameMode: cleanMode,
      phase: 'lobby',
      playerCount: 1,
      maxPlayers,
      createdAt: now,
      lastHostSeen: hydrated ? now : 0,
      lastActivityAt: now,
      hydrated: !!hydrated,
      peers,
      relay: {
        latestSnapB64: null,
        snapSeq: 0,
        /** @type {Map<string, Map<number, string>>} guestId -> (seq -> rawJson) */
        hostCtrlMap: new Map(),
        /** @type {Map<string, Map<number, string>>} guestId -> (seq -> rawJson) */
        guestCtrlMap: new Map(),
        /** @type {Map<string, number>} guestId -> highest host seq acked by guest */
        guestAck: new Map(),
        /** @type {Map<string, number>} guestId -> highest guest seq acked by host */
        hostAck: new Map(),
        /** @type {Map<string, { b64: string, seq: number }>} */
        guestInputs: new Map(),
        /** Legacy monotonic seq counter for unsequenced fallback senders */
        legacyHostSeq: 0,
        legacyGuestSeq: 0,
      },
    };
  }

  function ensurePeer(room, peerId, now, isRelaying = false) {
    if (!peerId) return null;
    let peer = room.peers.get(peerId);
    if (!peer) {
      peer = { lastSeen: now, queue: [], isRelaying: !!isRelaying };
      room.peers.set(peerId, peer);
    } else {
      peer.lastSeen = now;
      if (isRelaying) peer.isRelaying = true;
    }
    if (peerId !== room.hostId) {
      if (!room.relay.hostCtrlMap.has(peerId)) room.relay.hostCtrlMap.set(peerId, new Map());
      if (!room.relay.guestCtrlMap.has(peerId)) room.relay.guestCtrlMap.set(peerId, new Map());
    }
    return peer;
  }

  function evictOldestRoomIfFull() {
    if (rooms.size < MAX_ROOMS) return;
    let oldestCode = null;
    let oldestSeen = Infinity;
    for (const [c, r] of rooms.entries()) {
      const seen = r.hydrated ? r.lastHostSeen : r.lastActivityAt;
      if (seen < oldestSeen) {
        oldestSeen = seen;
        oldestCode = c;
      }
    }
    if (oldestCode) rooms.delete(oldestCode);
  }

  function hydrateRoomFromHost(code, hostId, hostToken, hostMeta, now) {
    let room = rooms.get(code);
    if (!room) {
      evictOldestRoomIfFull();
      room = makeEmptyRoom(
        code,
        hostId,
        hostToken,
        hostMeta?.hostName || 'Host',
        hostMeta?.format || '1v1',
        hostMeta?.gameMode || 'soccar',
        now,
        true
      );
      rooms.set(code, room);
    } else if (!room.hydrated) {
      // Promote guest-created stub while preserving all queued guest signals/ctrl/inputs!
      if (!room.hostId || room.hostId === hostId) {
        room.hostId = hostId;
        room.hostToken = hostToken;
        room.hydrated = true;
        room.lastHostSeen = now;
        ensurePeer(room, hostId, now, false);
      } else {
        return null;
      }
    } else if (room.hostId !== hostId || room.hostToken !== hostToken) {
      return null;
    }
    room.lastHostSeen = now;
    room.lastActivityAt = now;
    ensurePeer(room, hostId, now, false);
    applyHostMeta(room, hostMeta);
    return room;
  }

  function ensureStubRoom(code, hostId, now) {
    let room = rooms.get(code);
    if (!room) {
      evictOldestRoomIfFull();
      room = makeEmptyRoom(code, hostId || '', '', 'Host', '1v1', 'soccar', now, false);
      rooms.set(code, room);
    } else if (!room.hostId && hostId) {
      room.hostId = hostId;
      ensurePeer(room, hostId, now, false);
    }
    room.lastActivityAt = now;
    return room;
  }

  function pruneRoomPeers(room, now) {
    const hostPeer = room.peers.get(room.hostId);
    for (const [pid, peer] of room.peers.entries()) {
      if (pid === room.hostId) continue;
      const timeout = peer.isRelaying ? PEER_TTL_MS : 90_000;
      if (now - peer.lastSeen > timeout) {
        room.peers.delete(pid);
        room.relay.hostCtrlMap.delete(pid);
        room.relay.guestCtrlMap.delete(pid);
        room.relay.guestAck.delete(pid);
        room.relay.hostAck.delete(pid);
        room.relay.guestInputs.delete(pid);
        if (hostPeer && peer.isRelaying) {
          pushBounded(hostPeer.queue, { type: 'peer_left', from: pid }, MAX_QUEUE_PER_PEER);
        }
      }
    }
  }

  function pruneStale(now) {
    for (const [code, closedAt] of closedRooms.entries()) {
      if (now - closedAt > CLOSED_TOMBSTONE_TTL_MS) {
        closedRooms.delete(code);
      }
    }
    for (const [code, room] of rooms.entries()) {
      if (room.hydrated) {
        if (now - room.lastHostSeen > ROOM_TTL_MS) {
          rooms.delete(code);
          continue;
        }
      } else {
        if (now - room.lastActivityAt > STUB_TTL_MS) {
          rooms.delete(code);
          continue;
        }
      }
      pruneRoomPeers(room, now);
    }
  }

  function listPublicRooms(now) {
    pruneStale(now);
    const out = [];
    for (const room of rooms.values()) {
      if (!room.hydrated) continue;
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

  function handleSignalRequest(method, body, now = Date.now()) {
    const upperMethod = String(method || 'GET').toUpperCase();

    if (upperMethod === 'OPTIONS') {
      return { status: 204, headers: BASE_HEADERS, jsonBody: null };
    }

    if (upperMethod === 'GET') {
      return okResp({
        ok: true,
        mode: 'azure-swa',
        workerId,
        serverTime: now,
        rooms: listPublicRooms(now),
      });
    }

    if (upperMethod !== 'POST') {
      return okResp({ ok: false, workerId, error: 'Method not allowed' }, 405);
    }

    if (!body || typeof body !== 'object') {
      return okResp({ ok: false, workerId, error: 'Invalid JSON payload' }, 400);
    }

    const action = String(body.action || '');
    pruneStale(now);

    if (action === 'list') {
      return okResp({
        ok: true,
        mode: 'azure-swa',
        workerId,
        serverTime: now,
        rooms: listPublicRooms(now),
      });
    }

    if (action === 'create') {
      evictOldestRoomIfFull();

      const requestedCode = sanitizeCode(body.roomCode);
      const requestedHostId = sanitizePeerId(body.peerId, 'h');
      const requestedToken = sanitizeToken(body.hostToken);

      // Idempotent host replication if exact roomCode + peerId + hostToken provided
      if (requestedCode && requestedCode.length >= 4 && requestedHostId && requestedToken) {
        if (closedRooms.has(requestedCode)) {
          return okResp({ ok: false, workerId, closed: true, explicitClosed: true, error: 'Room closed' });
        }
        const hydrated = hydrateRoomFromHost(
          requestedCode,
          requestedHostId,
          requestedToken,
          {
            format: body.format,
            gameMode: body.gameMode,
            hostName: body.hostName,
            ...(body.hostMeta && typeof body.hostMeta === 'object' ? body.hostMeta : {}),
          },
          now
        );
        if (!hydrated) {
          return okResp({ ok: false, workerId, error: 'Unauthorized host token' }, 403);
        }
        return okResp({
          ok: true,
          workerId,
          roomCode: hydrated.code,
          peerId: hydrated.hostId,
          hostToken: hydrated.hostToken,
          format: hydrated.format,
          maxPlayers: hydrated.maxPlayers,
        });
      }

      let code = requestedCode;
      if (!code || code.length < 4 || rooms.has(code) || closedRooms.has(code)) {
        code = generateRoomCode();
        while (rooms.has(code) || closedRooms.has(code)) code = generateRoomCode();
      }
      closedRooms.delete(code);

      const hostId = requestedHostId || `h_${randHex(6)}`;
      const hostToken = requestedToken || randHex(16);
      const room = makeEmptyRoom(
        code,
        hostId,
        hostToken,
        body.hostName,
        body.format,
        body.gameMode,
        now,
        true
      );
      rooms.set(code, room);

      return okResp({
        ok: true,
        workerId,
        roomCode: code,
        peerId: hostId,
        hostToken,
        format: room.format,
        maxPlayers: room.maxPlayers,
      });
    }

    if (action === 'sync_host') {
      const code = sanitizeCode(body.roomCode);
      const hostId = sanitizePeerId(body.peerId, 'h');
      const hostToken = sanitizeToken(body.hostToken);
      if (!code || !hostId || !hostToken) {
        return okResp({ ok: false, workerId, error: 'Invalid sync_host payload' }, 400);
      }
      if (closedRooms.has(code)) {
        return okResp({ ok: false, workerId, closed: true, explicitClosed: true, error: 'Room closed' });
      }
      const room = hydrateRoomFromHost(code, hostId, hostToken, body.hostMeta, now);
      if (!room) {
        return okResp({ ok: false, workerId, error: 'Unauthorized host token' }, 403);
      }
      return okResp({ ok: true, workerId, roomCode: code });
    }

    if (action === 'join') {
      const code = sanitizeCode(body.roomCode);
      if (closedRooms.has(code)) {
        return okResp({ ok: false, workerId, closed: true, explicitClosed: true, error: `Room ${code} was closed by the host` });
      }
      const room = rooms.get(code);
      if (!room || !room.hydrated) {
        return okResp({
          ok: false,
          workerId,
          missing: true,
          error: `Room ${code || '?'} not found (host offline or invalid code)`,
        });
      }
      pruneRoomPeers(room, now);
      const requestedGuestId = sanitizePeerId(body.guestId, 'g');
      const guestId = requestedGuestId || `g_${randHex(6)}`;
      const alreadyInRoom = room.peers.has(guestId);
      if (!alreadyInRoom && room.playerCount >= room.maxPlayers && room.peers.size >= room.maxPlayers) {
        return okResp({ ok: false, workerId, error: `Room ${code} is full (${room.format})` }, 409);
      }

      const guestName = sanitizeName(body.guestName);
      ensurePeer(room, guestId, now, false);
      room.lastActivityAt = now;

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
        workerId,
        roomCode: room.code,
        peerId: guestId,
        hostId: room.hostId,
        format: room.format,
      });
    }

    if (action === 'signal') {
      const code = sanitizeCode(body.roomCode);
      if (closedRooms.has(code)) {
        return okResp({ ok: false, workerId, closed: true, explicitClosed: true, error: 'Host closed the room' });
      }
      const from = sanitizePeerId(body.from);
      const to = sanitizePeerId(body.to);
      if (!code || !from || !to) {
        return okResp({ ok: false, workerId, error: 'Invalid signal peer ids' }, 400);
      }

      let room = rooms.get(code);
      if (!room) {
        // Auto-create non-public stub on cold worker so SDP/ICE signals are NEVER lost across Azure instances
        const inferredHostId = from.startsWith('h_') ? from : to.startsWith('h_') ? to : '';
        room = ensureStubRoom(code, inferredHostId, now);
      }
      room.lastActivityAt = now;

      const hostToken = sanitizeToken(body.hostToken);
      if (from.startsWith('h_') && hostToken && !room.hydrated) {
        hydrateRoomFromHost(code, from, hostToken, body.hostMeta, now);
      }

      const fromPeer = ensurePeer(room, from, now, false);
      const toPeer = ensurePeer(room, to, now, false);
      if (!fromPeer || !toPeer) {
        return okResp({ ok: false, workerId, error: 'Peer not in room' }, 404);
      }

      if (from === room.hostId && (!room.hostToken || hostToken === room.hostToken)) {
        room.lastHostSeen = now;
      }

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
      return okResp({ ok: true, workerId });
    }

    if (action === 'poll') {
      const code = sanitizeCode(body.roomCode);
      if (closedRooms.has(code)) {
        return okResp({ ok: false, workerId, closed: true, explicitClosed: true, error: 'Room closed' });
      }
      const peerId = sanitizePeerId(body.peerId);
      const hostToken = sanitizeToken(body.hostToken);

      if (peerId.startsWith('h_') && hostToken) {
        const room = hydrateRoomFromHost(code, peerId, hostToken, body.hostMeta, now);
        if (!room) {
          return okResp({ ok: false, workerId, error: 'Unauthorized host token' }, 403);
        }
        const hostPeer = ensurePeer(room, peerId, now, false);
        const messages = hostPeer ? hostPeer.queue.splice(0, hostPeer.queue.length) : [];
        // If any guest has already started relaying on this worker, nudge host into relay_host immediately
        for (const [gid, p] of room.peers.entries()) {
          if (gid === peerId || !p.isRelaying) continue;
          const gMap = room.relay.guestCtrlMap.get(gid);
          const hasPending = gMap && gMap.size > 0;
          if (hasPending || now - p.lastSeen < 10_000) {
            messages.push({ type: 'signal', from: gid, payload: { kind: 'use_relay' } });
          }
        }
        return okResp({ ok: true, workerId, messages });
      }

      let room = rooms.get(code);
      if (!room) {
        // Cold worker hasn't received host heartbeat yet — NEVER falsely close the guest!
        return okResp({
          ok: true,
          workerId,
          pending: true,
          hostSeenAgoMs: null,
          messages: [],
        });
      }

      const peer = ensurePeer(room, peerId, now, false);
      if (!peer) {
        return okResp({ ok: false, workerId, error: 'Invalid peerId' }, 400);
      }
      room.lastActivityAt = now;
      if (peerId === room.hostId) {
        room.lastHostSeen = now;
        applyHostMeta(room, body.hostMeta);
      }

      const messages = peer.queue.splice(0, peer.queue.length);
      return okResp({
        ok: true,
        workerId,
        hydrated: room.hydrated,
        hostSeenAgoMs: room.hydrated ? Math.max(0, now - room.lastHostSeen) : null,
        messages,
      });
    }

    if (action === 'relay_host') {
      const code = sanitizeCode(body.roomCode);
      if (closedRooms.has(code)) {
        return okResp({ ok: false, workerId, closed: true, explicitClosed: true, error: 'Room closed' });
      }
      const peerId = sanitizePeerId(body.peerId, 'h');
      const hostToken = sanitizeToken(body.hostToken);
      if (!code || !peerId || !hostToken) {
        return okResp({ ok: false, workerId, error: 'Unauthorized host token' }, 403);
      }

      const room = hydrateRoomFromHost(code, peerId, hostToken, body.hostMeta, now);
      if (!room) {
        return okResp({ ok: false, workerId, error: 'Unauthorized host token' }, 403);
      }

      const hostPeer = ensurePeer(room, room.hostId, now, true);

      // Update latest world snapshot (strictly forward-monotone via Host's snapSeq!)
      if (typeof body.snapB64 === 'string' && body.snapB64.length > 0 && body.snapB64.length <= MAX_SNAP_B64_LEN) {
        const incomingSeq = typeof body.snapSeq === 'number' && Number.isFinite(body.snapSeq) && body.snapSeq > 0
          ? Math.floor(body.snapSeq)
          : room.relay.snapSeq + 1;
        if (incomingSeq > room.relay.snapSeq) {
          room.relay.latestSnapB64 = body.snapB64;
          room.relay.snapSeq = incomingSeq;
        }
      }

      // Reliable per-guest sequenced outbound control messages + Host ACK of guest messages
      if (Array.isArray(body.guestOut)) {
        const limit = Math.min(body.guestOut.length, 12);
        for (let i = 0; i < limit; i++) {
          const gOut = body.guestOut[i];
          if (!gOut || typeof gOut.to !== 'string') continue;
          const gid = sanitizePeerId(gOut.to, 'g');
          if (!gid) continue;
          ensurePeer(room, gid, now, true);

          if (typeof gOut.ack === 'number' && Number.isFinite(gOut.ack) && gOut.ack > 0) {
            const prevAck = room.relay.hostAck.get(gid) || 0;
            const nextAck = Math.max(prevAck, Math.floor(gOut.ack));
            room.relay.hostAck.set(gid, nextAck);
            trimSeqMap(room.relay.guestCtrlMap.get(gid), nextAck, MAX_CTRL_LOG_PER_PEER);
          }

          if (Array.isArray(gOut.msgs)) {
            const hMap = room.relay.hostCtrlMap.get(gid);
            const gAck = room.relay.guestAck.get(gid) || 0;
            const mLim = Math.min(gOut.msgs.length, 48);
            for (let j = 0; j < mLim; j++) {
              const m = gOut.msgs[j];
              if (!m || typeof m.raw !== 'string' || m.raw.length > 8192) continue;
              const seq = typeof m.seq === 'number' && Number.isFinite(m.seq) && m.seq > 0
                ? Math.floor(m.seq)
                : ++room.relay.legacyHostSeq;
              if (seq > gAck && !hMap.has(seq)) {
                hMap.set(seq, m.raw);
              }
            }
            trimSeqMap(hMap, gAck, MAX_CTRL_LOG_PER_PEER);
          }
        }
      }

      // Legacy fallback `outCtrl` support (backwards compatibility)
      if (Array.isArray(body.outCtrl)) {
        const limit = Math.min(body.outCtrl.length, 64);
        for (let i = 0; i < limit; i++) {
          const entry = body.outCtrl[i];
          if (!entry || typeof entry.raw !== 'string' || entry.raw.length > 8192) continue;
          const seq = ++room.relay.legacyHostSeq;
          if (entry.to === '*') {
            for (const [gid, hMap] of room.relay.hostCtrlMap.entries()) {
              if (room.peers.has(gid)) {
                hMap.set(seq, entry.raw);
                trimSeqMap(hMap, room.relay.guestAck.get(gid) || 0, MAX_CTRL_LOG_PER_PEER);
              }
            }
          } else if (typeof entry.to === 'string') {
            const hMap = room.relay.hostCtrlMap.get(entry.to);
            if (hMap) {
              hMap.set(seq, entry.raw);
              trimSeqMap(hMap, room.relay.guestAck.get(entry.to) || 0, MAX_CTRL_LOG_PER_PEER);
            }
          }
        }
      }

      const inputs = [];
      for (const [from, rec] of room.relay.guestInputs.entries()) {
        if (rec && rec.b64) {
          inputs.push({ from, b64: rec.b64, seq: rec.seq || 0 });
        }
      }

      const ctrl = [];
      for (const [from, gMap] of room.relay.guestCtrlMap.entries()) {
        const hAck = room.relay.hostAck.get(from) || 0;
        const seqs = Array.from(gMap.keys()).filter((s) => s > hAck).sort((a, b) => a - b);
        for (const seq of seqs) {
          ctrl.push({ from, seq, raw: gMap.get(seq) });
        }
      }

      const guestAcks = {};
      for (const [gid, ack] of room.relay.guestAck.entries()) {
        guestAcks[gid] = ack;
      }

      const signals = hostPeer ? hostPeer.queue.splice(0, hostPeer.queue.length) : [];

      return okResp({ ok: true, workerId, inputs, ctrl, guestAcks, signals });
    }

    if (action === 'relay_guest') {
      const code = sanitizeCode(body.roomCode);
      if (closedRooms.has(code)) {
        return okResp({ ok: false, workerId, closed: true, explicitClosed: true, error: 'Host closed the room' });
      }
      const peerId = sanitizePeerId(body.peerId, 'g');
      if (!code || !peerId) {
        return okResp({ ok: false, workerId, error: 'Invalid guest peerId' }, 400);
      }

      const hintedHostId = sanitizePeerId(body.hostId, 'h');
      const room = ensureStubRoom(code, hintedHostId, now);
      if (peerId === room.hostId) {
        return okResp({ ok: false, workerId, error: 'Not a guest peer' }, 400);
      }

      const peer = ensurePeer(room, peerId, now, true);

      if (typeof body.inputB64 === 'string' && body.inputB64.length > 0 && body.inputB64.length <= 128) {
        const inSeq = typeof body.inputSeq === 'number' && Number.isFinite(body.inputSeq)
          ? Math.floor(body.inputSeq)
          : 0;
        const prev = room.relay.guestInputs.get(peerId);
        if (!prev || inSeq === 0 || inSeq > prev.seq) {
          room.relay.guestInputs.set(peerId, { b64: body.inputB64, seq: inSeq });
        }
      }

      const ack = typeof body.ack === 'number' && Number.isFinite(body.ack) && body.ack > 0
        ? Math.floor(body.ack)
        : 0;
      const prevGuestAck = room.relay.guestAck.get(peerId) || 0;
      const effectiveGuestAck = Math.max(prevGuestAck, ack);
      if (effectiveGuestAck > 0) {
        room.relay.guestAck.set(peerId, effectiveGuestAck);
        trimSeqMap(room.relay.hostCtrlMap.get(peerId), effectiveGuestAck, MAX_CTRL_LOG_PER_PEER);
      }

      if (Array.isArray(body.ctrl)) {
        const gMap = room.relay.guestCtrlMap.get(peerId);
        const hAck = room.relay.hostAck.get(peerId) || 0;
        const limit = Math.min(body.ctrl.length, 32);
        for (let i = 0; i < limit; i++) {
          const item = body.ctrl[i];
          if (typeof item === 'string' && item.length <= 4096) {
            const seq = ++room.relay.legacyGuestSeq;
            gMap.set(seq, item);
          } else if (item && typeof item === 'object' && typeof item.raw === 'string' && item.raw.length <= 4096) {
            const seq = typeof item.seq === 'number' && Number.isFinite(item.seq) && item.seq > 0
              ? Math.floor(item.seq)
              : ++room.relay.legacyGuestSeq;
            if (seq > hAck && !gMap.has(seq)) {
              gMap.set(seq, item.raw);
            }
          }
        }
        trimSeqMap(gMap, hAck, MAX_CTRL_LOG_PER_PEER);
      }

      const hMap = room.relay.hostCtrlMap.get(peerId);
      const ctrl = [];
      if (hMap) {
        const seqs = Array.from(hMap.keys()).filter((s) => s > effectiveGuestAck).sort((a, b) => a - b);
        for (const seq of seqs) {
          ctrl.push({ seq, raw: hMap.get(seq) });
        }
      }

      const signals = peer.queue.splice(0, peer.queue.length);

      const lastSnapSeq = typeof body.lastSnapSeq === 'number' && Number.isFinite(body.lastSnapSeq)
        ? Math.floor(body.lastSnapSeq)
        : 0;
      // Strictly greater (`>`) so landing on a worker with an older cached snapshot NEVER rewinds game time!
      const hasNewSnap = room.relay.latestSnapB64 !== null && room.relay.snapSeq > lastSnapSeq;

      return okResp({
        ok: true,
        workerId,
        hydrated: room.hydrated,
        hostSeenAgoMs: room.hydrated ? Math.max(0, now - room.lastHostSeen) : null,
        snapB64: hasNewSnap ? room.relay.latestSnapB64 : null,
        snapSeq: room.relay.snapSeq,
        hostAck: room.relay.hostAck.get(peerId) || 0,
        ctrl,
        signals,
      });
    }

    if (action === 'leave') {
      const code = sanitizeCode(body.roomCode);
      if (!code) return okResp({ ok: true, workerId });
      const room = rooms.get(code);
      const peerId = sanitizePeerId(body.peerId);
      const hostToken = sanitizeToken(body.hostToken);

      if (peerId.startsWith('h_') && hostToken) {
        // Host explicitly closed the room -> plant tombstone even on workers that didn't have `room` yet!
        if (!room || !room.hostToken || (peerId === room.hostId && hostToken === room.hostToken)) {
          closedRooms.set(code, now);
          rooms.delete(code);
        }
      } else if (room && peerId && peerId !== room.hostId && room.peers.has(peerId)) {
        room.peers.delete(peerId);
        room.relay.hostCtrlMap.delete(peerId);
        room.relay.guestCtrlMap.delete(peerId);
        room.relay.guestAck.delete(peerId);
        room.relay.hostAck.delete(peerId);
        room.relay.guestInputs.delete(peerId);
        const hostPeer = room.peers.get(room.hostId);
        if (hostPeer) {
          pushBounded(hostPeer.queue, { type: 'peer_left', from: peerId }, MAX_QUEUE_PER_PEER);
        }
      }
      return okResp({ ok: true, workerId });
    }

    return okResp({ ok: false, workerId, error: `Unknown action: ${action}` }, 400);
  }

  function resetAllRoomsForTests() {
    rooms.clear();
    closedRooms.clear();
  }

  return {
    workerId,
    handleSignalRequest,
    resetAllRoomsForTests,
  };
}

const defaultStore = createSignalStore();

module.exports = {
  createSignalStore,
  handleSignalRequest: defaultStore.handleSignalRequest,
  resetAllRoomsForTests: defaultStore.resetAllRoomsForTests,
};
