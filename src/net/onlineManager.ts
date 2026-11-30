import Peer, { DataConnection, PeerOptions } from 'peerjs';
import { CarControlsInput, RocketSimClient, SimSnapshot } from '../physics/simClient';
import { MatchHostEngine } from './matchHost';
import {
  ClientControlMsg,
  DemoEventPayload,
  GoalEventPayload,
  MatchFormat,
  NetInputSample,
  NetTransportKind,
  NetWorldSnapshot,
  QueueStatusPayload,
  RoomStatePayload,
  ServerControlMsg,
  decodeInputPacket,
  decodeSnapshotPacket,
  encodeInputPacket,
  encodeSnapshotPacket,
  generateRoomCode,
  sanitizePlayerName,
} from './protocol';
import { SnapshotInterpolator } from './snapshotInterpolator';

export type OnlineMode = 'offline' | 'p2p_host' | 'p2p_guest' | 'ws_client';

export interface LocalPlayerProfile {
  name: string;
  bodyIndex: number;
  paintIndex: number;
  dodgeDeadzone: number;
  steerSens: number;
  aerialSens: number;
}

export interface OnlineCallbacks {
  onRoomState: (state: RoomStatePayload | null) => void;
  onQueueStatus: (status: QueueStatusPayload | null) => void;
  onStatusChange: (status: string, isError?: boolean) => void;
  onGoalEvent: (ev: GoalEventPayload) => void;
  onDemoEvent: (ev: DemoEventPayload) => void;
  onDisconnect: () => void;
}

interface PeerChannels {
  peerId: string;
  ctrl: DataConnection | null;
  fast: DataConnection | null;
}

const PEER_PREFIX = 'rllab-';
const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
    { urls: 'stun:stun2.l.google.com:19302' },
  ],
};

function toUint8Array(data: unknown): Uint8Array | null {
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  return null;
}

export class OnlineManager {
  public mode: OnlineMode = 'offline';
  public roomState: RoomStatePayload | null = null;
  public queueStatus: QueueStatusPayload | null = null;
  public pingMs = 0;
  public statusText = 'Offline (Free Play)';

  private sim: RocketSimClient;
  private cb: OnlineCallbacks;
  private interpolator = new SnapshotInterpolator();

  // P2P state
  private peer: Peer | null = null;
  private hostEngine: MatchHostEngine | null = null;
  private guestChannels = new Map<string, PeerChannels>(); // host -> guests
  private hostCtrlConn: DataConnection | null = null;       // guest -> host
  private hostFastConn: DataConnection | null = null;       // guest -> host

  // Dedicated WS state
  private ws: WebSocket | null = null;

  // Timing & bandwidth throttling (60Hz snapshots & inputs)
  private inputSeq = 1;
  private lastInputSentAt = 0;
  private lastDigitalMask = -1;
  private lastSnapBroadcastAt = 0;
  private pingTimer: number | null = null;
  private lastRemoteSnapMeta: NetWorldSnapshot | null = null;

  constructor(sim: RocketSimClient, cb: OnlineCallbacks) {
    this.sim = sim;
    this.cb = cb;
  }

  get isOnline(): boolean {
    return this.mode !== 'offline';
  }

  get isHost(): boolean {
    if (this.mode === 'p2p_host') return true;
    return this.roomState !== null && this.roomState.hostId === this.roomState.yourId;
  }

  get isInMatch(): boolean {
    if (!this.roomState) return false;
    return (
      this.roomState.phase === 'countdown' ||
      this.roomState.phase === 'playing' ||
      this.roomState.phase === 'goal_scored'
    );
  }

  get transportKind(): NetTransportKind | null {
    if (this.mode === 'p2p_host' || this.mode === 'p2p_guest') return 'p2p';
    if (this.mode === 'ws_client') return 'ws';
    return null;
  }

  getLatestMatchClock(): { matchTimeSec: number; countdownSec: number; overtime: boolean } {
    if (this.mode === 'p2p_host' && this.hostEngine) {
      return {
        matchTimeSec: this.hostEngine.matchTimeSec,
        countdownSec: this.hostEngine.countdownSec,
        overtime: this.hostEngine.overtime,
      };
    }
    if (this.lastRemoteSnapMeta) {
      return {
        matchTimeSec: this.lastRemoteSnapMeta.matchTimeSec,
        countdownSec: this.lastRemoteSnapMeta.countdownSec,
        overtime: this.lastRemoteSnapMeta.overtime,
      };
    }
    return { matchTimeSec: 300, countdownSec: 0, overtime: false };
  }

  private setStatus(text: string, isError = false): void {
    this.statusText = text;
    this.cb.onStatusChange(text, isError);
  }

  private buildPeerOptions(signalingUrl?: string): PeerOptions {
    const base: PeerOptions = {
      config: RTC_CONFIG,
      debug: 0,
    };
    const trimmed = signalingUrl?.trim();
    if (trimmed) {
      try {
        const u = new URL(trimmed);
        base.host = u.hostname;
        base.port = u.port ? Number(u.port) : u.protocol === 'https:' || u.protocol === 'wss:' ? 443 : 80;
        base.path = u.pathname && u.pathname !== '/' ? u.pathname : '/';
        base.secure = u.protocol === 'https:' || u.protocol === 'wss:';
      } catch {
        // Fallback to default PeerJS cloud signaling
      }
    }
    return base;
  }

  // =========================================================================
  // 1. ZERO-SERVER WEBRTC P2P ROOMS (PeerJS — works on Azure Static & Vercel)
  // =========================================================================

  createP2PRoom(format: MatchFormat, profile: LocalPlayerProfile, signalingUrl?: string): void {
    this.teardownConnections();
    const code = generateRoomCode();
    const peerId = `${PEER_PREFIX}${code}`;
    this.mode = 'p2p_host';
    this.pingMs = 0;
    this.setStatus(`Creating P2P room ${code}...`);

    const peer = new Peer(peerId, this.buildPeerOptions(signalingUrl));
    this.peer = peer;

    peer.on('open', (id) => {
      if (this.peer !== peer) return;
      const engine = new MatchHostEngine(this.sim, code, 'p2p', id, {
        onRoomStateChanged: () => this.broadcastP2PRoomState(),
        onGoalEvent: (ev) => {
          this.broadcastP2PJson(ev);
          this.cb.onGoalEvent(ev);
        },
        onDemoEvent: (ev) => {
          this.broadcastP2PJson(ev);
          this.cb.onDemoEvent(ev);
        },
      });
      engine.setFormat(format);
      engine.addPlayer(
        id,
        sanitizePlayerName(profile.name),
        profile.bodyIndex,
        profile.paintIndex,
        profile.dodgeDeadzone,
        profile.steerSens,
        profile.aerialSens,
        true
      );
      this.hostEngine = engine;
      this.broadcastP2PRoomState();
      this.setStatus(`P2P Room ${code} Ready (Share invite link!)`);
    });

    peer.on('connection', (conn) => {
      if (this.peer !== peer || !this.hostEngine) {
        conn.close();
        return;
      }
      const remoteId = conn.peer;
      let entry = this.guestChannels.get(remoteId);
      if (!entry) {
        entry = { peerId: remoteId, ctrl: null, fast: null };
        this.guestChannels.set(remoteId, entry);
      }

      const isFast = conn.label === 'fast';
      if (isFast) entry.fast = conn;
      else entry.ctrl = conn;

      conn.on('data', (data) => {
        if (!this.hostEngine) return;
        const bin = toUint8Array(data);
        if (bin) {
          const inp = decodeInputPacket(bin);
          if (inp) this.hostEngine.applyPlayerInput(remoteId, inp);
          return;
        }
        if (typeof data === 'string') {
          try {
            const msg = JSON.parse(data) as ClientControlMsg;
            this.handleP2PGuestControl(remoteId, conn, msg);
          } catch {
            // ignore malformed JSON
          }
        }
      });

      conn.on('close', () => {
        if (isFast) {
          if (entry && entry.fast === conn) entry.fast = null;
          return;
        }
        this.guestChannels.delete(remoteId);
        this.hostEngine?.removePlayer(remoteId);
      });

      conn.on('error', () => {
        if (!isFast) {
          this.guestChannels.delete(remoteId);
          this.hostEngine?.removePlayer(remoteId);
        }
      });
    });

    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      this.setStatus(`P2P Error: ${err.message || err.type}`, true);
    });
  }

  joinP2PRoom(roomCodeRaw: string, profile: LocalPlayerProfile, signalingUrl?: string): void {
    this.teardownConnections();
    const code = roomCodeRaw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8);
    if (!code) {
      this.setStatus('Enter a valid room code', true);
      return;
    }

    this.mode = 'p2p_guest';
    this.interpolator.reset();
    this.setStatus(`Connecting to P2P room ${code}...`);

    const peer = new Peer(this.buildPeerOptions(signalingUrl));
    this.peer = peer;

    peer.on('open', () => {
      if (this.peer !== peer) return;
      const hostPeerId = `${PEER_PREFIX}${code}`;

      const ctrl = peer.connect(hostPeerId, {
        label: 'ctrl',
        reliable: true,
        serialization: 'raw',
      });
      const fast = peer.connect(hostPeerId, {
        label: 'fast',
        reliable: false,
        serialization: 'raw',
      });

      this.hostCtrlConn = ctrl;
      this.hostFastConn = fast;

      ctrl.on('open', () => {
        if (this.hostCtrlConn !== ctrl) return;
        this.setStatus(`Connected to room ${code}`);
        const hello: ClientControlMsg = {
          type: 'hello',
          name: sanitizePlayerName(profile.name),
          bodyIndex: profile.bodyIndex,
          paintIndex: profile.paintIndex,
          dodgeDeadzone: profile.dodgeDeadzone,
          steerSens: profile.steerSens,
          aerialSens: profile.aerialSens,
        };
        ctrl.send(JSON.stringify(hello));
        this.startPingLoop();
      });

      const onData = (data: unknown) => {
        const bin = toUint8Array(data);
        if (bin) {
          const snap = decodeSnapshotPacket(bin);
          if (snap) {
            this.interpolator.push(snap);
            this.lastRemoteSnapMeta = snap;
          }
          return;
        }
        if (typeof data === 'string') {
          try {
            const msg = JSON.parse(data) as ServerControlMsg;
            this.handleServerControlMsg(msg);
          } catch {
            // ignore
          }
        }
      };

      ctrl.on('data', onData);
      fast.on('data', onData);

      ctrl.on('close', () => {
        if (this.hostCtrlConn !== ctrl) return;
        this.setStatus('Host disconnected', true);
        this.disconnect();
      });

      ctrl.on('error', (err) => {
        if (this.hostCtrlConn !== ctrl) return;
        this.setStatus(`Room connection error: ${err.message || err.type}`, true);
      });
    });

    peer.on('error', (err) => {
      if (this.peer !== peer) return;
      const friendly =
        err.type === 'peer-unavailable'
          ? `Room ${code} not found (host offline or invalid code)`
          : `P2P Error: ${err.message || err.type}`;
      this.setStatus(friendly, true);
    });
  }

  private handleP2PGuestControl(remoteId: string, conn: DataConnection, msg: ClientControlMsg): void {
    const engine = this.hostEngine;
    if (!engine) return;

    if (msg.type === 'hello') {
      const added = engine.addPlayer(
        remoteId,
        msg.name,
        msg.bodyIndex,
        msg.paintIndex,
        msg.dodgeDeadzone,
        msg.steerSens,
        msg.aerialSens,
        false
      );
      if (!added) {
        conn.send(JSON.stringify({ type: 'error', message: 'Room is full!' } satisfies ServerControlMsg));
        return;
      }
      this.broadcastP2PRoomState();
    } else if (msg.type === 'update_profile') {
      engine.updatePlayerProfile(remoteId, msg);
    } else if (msg.type === 'switch_team') {
      engine.switchTeam(remoteId, msg.team);
    } else if (msg.type === 'ping') {
      conn.send(JSON.stringify({ type: 'pong', ts: msg.ts } satisfies ServerControlMsg));
    }
  }

  private broadcastP2PRoomState(): void {
    if (!this.hostEngine) return;
    this.roomState = this.hostEngine.buildRoomStateFor(this.hostEngine.hostId);
    this.cb.onRoomState(this.roomState);

    for (const [peerId, ch] of this.guestChannels) {
      if (ch.ctrl && ch.ctrl.open) {
        const stateForPeer = this.hostEngine.buildRoomStateFor(peerId);
        ch.ctrl.send(JSON.stringify(stateForPeer));
      }
    }
  }

  private broadcastP2PJson(msg: ServerControlMsg): void {
    const raw = JSON.stringify(msg);
    for (const ch of this.guestChannels.values()) {
      if (ch.ctrl && ch.ctrl.open) ch.ctrl.send(raw);
    }
  }

  private broadcastP2PSnapshot(buf: ArrayBuffer): void {
    for (const ch of this.guestChannels.values()) {
      if (ch.fast && ch.fast.open) {
        ch.fast.send(buf);
      } else if (ch.ctrl && ch.ctrl.open) {
        ch.ctrl.send(buf);
      }
    }
  }

  // =========================================================================
  // 2. DEDICATED AUTHORITATIVE SERVER (WebSocket — Quick Match & Custom Rooms)
  // =========================================================================

  private openWebSocket(wsUrl: string, onOpenSend: () => ClientControlMsg): void {
    this.teardownConnections();
    const cleaned = wsUrl.trim();
    if (!cleaned) {
      this.setStatus('Enter your Dedicated Server WebSocket URL (ws:// or wss://)', true);
      return;
    }

    this.mode = 'ws_client';
    this.interpolator.reset();
    this.setStatus(`Connecting to ${cleaned}...`);

    let ws: WebSocket;
    try {
      ws = new WebSocket(cleaned);
    } catch (err) {
      this.setStatus(`Invalid WebSocket URL: ${(err as Error).message}`, true);
      this.mode = 'offline';
      return;
    }

    ws.binaryType = 'arraybuffer';
    this.ws = ws;

    ws.onopen = () => {
      if (this.ws !== ws) return;
      this.setStatus('Connected to Dedicated Server');
      ws.send(JSON.stringify(onOpenSend()));
      this.startPingLoop();
    };

    ws.onmessage = (ev) => {
      if (this.ws !== ws) return;
      if (ev.data instanceof ArrayBuffer) {
        const snap = decodeSnapshotPacket(ev.data);
        if (snap) {
          this.interpolator.push(snap);
          this.lastRemoteSnapMeta = snap;
        }
        return;
      }
      if (typeof ev.data === 'string') {
        try {
          const msg = JSON.parse(ev.data) as ServerControlMsg;
          this.handleServerControlMsg(msg);
        } catch {
          // ignore
        }
      }
    };

    ws.onerror = () => {
      if (this.ws !== ws) return;
      this.setStatus(`Could not reach server at ${cleaned}`, true);
    };

    ws.onclose = () => {
      if (this.ws !== ws) return;
      const wasOnline = this.mode === 'ws_client';
      this.teardownConnections();
      if (wasOnline) {
        this.setStatus('Disconnected from Dedicated Server', true);
        this.cb.onDisconnect();
      }
    };
  }

  connectWsCreateRoom(wsUrl: string, format: MatchFormat, profile: LocalPlayerProfile): void {
    this.openWebSocket(wsUrl, () => ({
      type: 'create_room',
      format,
      name: sanitizePlayerName(profile.name),
      bodyIndex: profile.bodyIndex,
      paintIndex: profile.paintIndex,
      dodgeDeadzone: profile.dodgeDeadzone,
      steerSens: profile.steerSens,
      aerialSens: profile.aerialSens,
    }));
  }

  connectWsJoinRoom(wsUrl: string, roomCode: string, profile: LocalPlayerProfile): void {
    const code = roomCode.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8);
    if (!code) {
      this.setStatus('Enter a valid room code', true);
      return;
    }
    this.openWebSocket(wsUrl, () => ({
      type: 'join_room',
      roomCode: code,
      name: sanitizePlayerName(profile.name),
      bodyIndex: profile.bodyIndex,
      paintIndex: profile.paintIndex,
      dodgeDeadzone: profile.dodgeDeadzone,
      steerSens: profile.steerSens,
      aerialSens: profile.aerialSens,
    }));
  }

  connectWsQuickMatch(wsUrl: string, format: MatchFormat, profile: LocalPlayerProfile): void {
    this.openWebSocket(wsUrl, () => ({
      type: 'quick_match',
      format,
      name: sanitizePlayerName(profile.name),
      bodyIndex: profile.bodyIndex,
      paintIndex: profile.paintIndex,
      dodgeDeadzone: profile.dodgeDeadzone,
      steerSens: profile.steerSens,
      aerialSens: profile.aerialSens,
    }));
  }

  cancelQueue(): void {
    if (this.mode === 'ws_client' && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify({ type: 'cancel_queue' } satisfies ClientControlMsg));
    }
    this.queueStatus = null;
    this.cb.onQueueStatus(null);
    this.disconnect();
  }

  private handleServerControlMsg(msg: ServerControlMsg): void {
    if (msg.type === 'room_state') {
      this.queueStatus = null;
      this.cb.onQueueStatus(null);
      this.roomState = msg;
      this.cb.onRoomState(msg);
      this.setStatus(
        msg.transport === 'ws'
          ? `Dedicated Room ${msg.roomCode} (${msg.format})`
          : `P2P Room ${msg.roomCode} (${msg.format})`
      );
    } else if (msg.type === 'queue_status') {
      this.queueStatus = msg;
      this.cb.onQueueStatus(msg);
      this.setStatus(`Searching ${msg.format} Quick Match (${msg.waiting}/${msg.needed})...`);
    } else if (msg.type === 'goal_event') {
      this.cb.onGoalEvent(msg);
    } else if (msg.type === 'demo_event') {
      this.cb.onDemoEvent(msg);
    } else if (msg.type === 'pong') {
      this.pingMs = Math.max(1, Math.round(performance.now() - msg.ts));
    } else if (msg.type === 'error') {
      this.setStatus(msg.message, true);
    }
  }

  // =========================================================================
  // 3. SHARED ROOM ACTIONS & PER-FRAME SIMULATION / NETWORK LOOP
  // =========================================================================

  private sendClientControl(msg: ClientControlMsg): void {
    if (this.mode === 'p2p_guest' && this.hostCtrlConn?.open) {
      this.hostCtrlConn.send(JSON.stringify(msg));
    } else if (this.mode === 'ws_client' && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(JSON.stringify(msg));
    }
  }

  switchTeam(team: 0 | 1): void {
    if (this.mode === 'p2p_host' && this.hostEngine) {
      this.hostEngine.switchTeam(this.hostEngine.hostId, team);
    } else {
      this.sendClientControl({ type: 'switch_team', team });
    }
  }

  setFormat(format: MatchFormat): void {
    if (this.mode === 'p2p_host' && this.hostEngine) {
      this.hostEngine.setFormat(format);
    } else if (this.isHost) {
      this.sendClientControl({ type: 'set_format', format });
    }
  }

  startMatch(): void {
    if (this.mode === 'p2p_host' && this.hostEngine) {
      this.hostEngine.startMatch();
    } else if (this.isHost) {
      this.sendClientControl({ type: 'start_match' });
    }
  }

  rematch(): void {
    if (this.mode === 'p2p_host' && this.hostEngine) {
      this.hostEngine.startMatch();
    } else {
      this.sendClientControl({ type: 'rematch' });
    }
  }

  returnToLobby(): void {
    if (this.mode === 'p2p_host' && this.hostEngine) {
      this.hostEngine.returnToLobby();
    } else if (this.isHost) {
      this.sendClientControl({ type: 'return_lobby' });
    }
  }

  updateLocalProfile(patch: Partial<LocalPlayerProfile>): void {
    if (this.mode === 'p2p_host' && this.hostEngine) {
      this.hostEngine.updatePlayerProfile(this.hostEngine.hostId, patch);
    } else if (this.isOnline) {
      this.sendClientControl({ type: 'update_profile', ...patch });
    }
  }

  /**
   * Called each frame for P2P Host: advances authoritative 120Hz RocketSim match and
   * broadcasts compact 60Hz binary snapshots to all connected guests.
   */
  stepHostMatch(
    steps: number,
    realDt: number,
    localControls: CarControlsInput,
    airPitchSafety: boolean,
    nowMs: number
  ): void {
    if (this.mode !== 'p2p_host' || !this.hostEngine) return;
    this.hostEngine.applyPlayerInput(this.hostEngine.hostId, {
      seq: this.inputSeq++,
      throttle: localControls.throttle,
      steer: localControls.steer,
      pitch: localControls.pitch,
      yaw: localControls.yaw,
      roll: localControls.roll,
      jump: localControls.jump,
      boost: localControls.boost,
      handbrake: localControls.handbrake,
      airPitchSafety,
    });
    this.hostEngine.stepFixedTicks(steps, realDt);

    // Broadcast compact binary snapshots at 60Hz (~16.6 ms) during active match phases
    if (this.guestChannels.size > 0 && nowMs - this.lastSnapBroadcastAt >= 16.0) {
      this.lastSnapBroadcastAt = nowMs;
      const snap = this.hostEngine.buildWorldSnapshot();
      const packet = encodeSnapshotPacket(snap);
      this.broadcastP2PSnapshot(packet);
    }
  }

  /**
   * Called each frame for Guests (P2P Guest & Dedicated WS Client):
   * sends 12-byte binary inputs at 60Hz (or immediately on jump/boost/drift edge)
   * and hydrates interpolated authoritative state into `targetSimSnapshot`.
   */
  tickRemoteClient(
    controls: CarControlsInput,
    airPitchSafety: boolean,
    targetSimSnapshot: SimSnapshot,
    nowMs: number
  ): NetWorldSnapshot | null {
    if (this.mode !== 'p2p_guest' && this.mode !== 'ws_client') return null;

    const digitalMask =
      (controls.jump ? 1 : 0) |
      (controls.boost ? 2 : 0) |
      (controls.handbrake ? 4 : 0) |
      (airPitchSafety ? 8 : 0);

    const shouldSend = digitalMask !== this.lastDigitalMask || nowMs - this.lastInputSentAt >= 16.0;
    if (shouldSend) {
      this.lastDigitalMask = digitalMask;
      this.lastInputSentAt = nowMs;
      const sample: NetInputSample = {
        seq: this.inputSeq++,
        throttle: controls.throttle,
        steer: controls.steer,
        pitch: controls.pitch,
        yaw: controls.yaw,
        roll: controls.roll,
        jump: controls.jump,
        boost: controls.boost,
        handbrake: controls.handbrake,
        airPitchSafety,
      };
      const packet = encodeInputPacket(sample);
      if (this.mode === 'p2p_guest') {
        if (this.hostFastConn?.open) this.hostFastConn.send(packet);
        else if (this.hostCtrlConn?.open) this.hostCtrlConn.send(packet);
      } else if (this.mode === 'ws_client' && this.ws?.readyState === WebSocket.OPEN) {
        this.ws.send(packet);
      }
    }

    const localSlot = this.roomState?.yourSlot ?? 0;
    return this.interpolator.applyToSimSnapshot(targetSimSnapshot, localSlot, nowMs);
  }

  private startPingLoop(): void {
    this.stopPingLoop();
    this.pingTimer = window.setInterval(() => {
      const msg: ClientControlMsg = { type: 'ping', ts: performance.now() };
      this.sendClientControl(msg);
    }, 2000);
  }

  private stopPingLoop(): void {
    if (this.pingTimer !== null) {
      clearInterval(this.pingTimer);
      this.pingTimer = null;
    }
  }

  private teardownConnections(): void {
    this.stopPingLoop();
    for (const ch of this.guestChannels.values()) {
      try { ch.ctrl?.close(); } catch { /* ignore */ }
      try { ch.fast?.close(); } catch { /* ignore */ }
    }
    this.guestChannels.clear();
    try { this.hostCtrlConn?.close(); } catch { /* ignore */ }
    try { this.hostFastConn?.close(); } catch { /* ignore */ }
    this.hostCtrlConn = null;
    this.hostFastConn = null;
    try { this.peer?.destroy(); } catch { /* ignore */ }
    this.peer = null;
    if (this.ws) {
      try { this.ws.close(); } catch { /* ignore */ }
      this.ws = null;
    }
    this.hostEngine = null;
    this.roomState = null;
    this.queueStatus = null;
    this.lastRemoteSnapMeta = null;
    this.interpolator.reset();
    this.mode = 'offline';
    this.pingMs = 0;
  }

  disconnect(): void {
    const wasOnline = this.mode !== 'offline';
    this.teardownConnections();
    this.cb.onRoomState(null);
    this.cb.onQueueStatus(null);
    this.setStatus('Offline (Free Play)');
    if (wasOnline) {
      this.cb.onDisconnect();
    }
  }
}
