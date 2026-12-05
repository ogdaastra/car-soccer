import type Peer from 'peerjs';
import type { DataConnection, PeerOptions } from 'peerjs';
import { BOSS_BODY_INDEX, GameModeId, MapLightingTheme } from '../physics/constants';
import type { TimeOfDay } from '../render/graphicsSettings';
import { CarControlsInput, RocketSimClient, SimSnapshot } from '../physics/simClient';
import { MatchHostEngine, isBossId } from './matchHost';
import { BOT_NAMES, BotBrain, BotDifficulty, BotWorldView } from '../bots/botBrain';
import {
  AzurePublicRoom,
  ChatMessagePayload,
  FORMAT_MAX_PER_TEAM,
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
  base64ToUint8Array,
  bytesToBase64,
  decodeInputPacket,
  decodeSnapshotPacket,
  encodeInputPacket,
  encodeSnapshotPacket,
  generateRoomCode,
  sanitizePlayerName,
  HostAdminCommand,
} from './protocol';
import { SnapshotInterpolator } from './snapshotInterpolator';
import type { PlayerTagId } from '../account/tags';

export type OnlineMode = 'offline' | 'p2p_host' | 'p2p_guest' | 'ws_client';
export type AzureConnectionPref = 'auto' | 'relay';

export interface LocalPlayerProfile {
  name: string;
  bodyIndex: number;
  paintIndex: number;
  dodgeDeadzone: number;
  steerSens: number;
  aerialSens: number;
  cosmetics?: string;
  level?: number;
  tags?: PlayerTagId[];
  galaxyName?: boolean;
}

export interface BackendCapabilities {
  azureSignalAvailable: boolean;
  dedicatedWsUrl: string | null;
  rooms: AzurePublicRoom[];
}

export interface OnlineCallbacks {
  /** the host removed us from the room */
  onKicked?: (message: string) => void;
  onRoomState: (state: RoomStatePayload | null) => void;
  onQueueStatus: (status: QueueStatusPayload | null) => void;
  onStatusChange: (status: string, isError?: boolean) => void;
  onGoalEvent: (ev: GoalEventPayload) => void;
  onDemoEvent: (ev: DemoEventPayload) => void;
  onChatMessage?: (msg: ChatMessagePayload) => void;
  onDisconnect: () => void;
}

interface PeerChannels {
  peerId: string;
  ctrl: DataConnection | null;
  fast: DataConnection | null;
}

interface SeqCtrlMsg {
  seq: number;
  raw: string;
}

interface AzureGuestPeer {
  peerId: string;
  transport: 'connecting' | 'rtc' | 'relay';
  pc: RTCPeerConnection | null;
  ctrl: RTCDataChannel | null;
  fast: RTCDataChannel | null;
  pendingIce: RTCIceCandidateInit[];
  iceOutBuf: RTCIceCandidateInit[];
  iceFlushTimer: number | null;
  lastOfferSdp: string;
  localAnswerSdp: string;
  allLocalIce: RTCIceCandidateInit[];
  answerResendTimer: number | null;
  answerResendCount: number;
  nextCtrlSeq: number;
  unackedCtrl: SeqCtrlMsg[];
  lastGuestCtrlSeq: number;
  lastInputSeq: number;
  lastHeardAt: number;
}

interface AzureSession {
  roomCode: string;
  peerId: string;
  hostId: string;
  hostToken: string;
  isHost: boolean;
  forceRelay: boolean;
}

const PEER_PREFIX = 'rllab-';
const AZURE_SIGNAL_ENDPOINT = '/api/signal';
const RTC_FALLBACK_TIMEOUT_MS = 5500;
const RELAY_TICK_MS = 78; // ~13Hz full-duplex firewall-safe HTTPS relay (multi-worker safe)
const AZURE_DEAD_TIMEOUT_MS = 25000;

function randomHex(bytes: number): string {
  const arr = new Uint8Array(bytes);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(arr);
  } else {
    for (let i = 0; i < bytes; i++) arr[i] = Math.floor(Math.random() * 256);
  }
  let out = '';
  for (let i = 0; i < arr.length; i++) out += arr[i].toString(16).padStart(2, '0');
  return out;
}

// STUN is optional & non-blocking via Trickle ICE:
// on office/school LANs, local host candidates connect directly in <250ms even if STUN is firewalled!
const RTC_CONFIG: RTCConfiguration = {
  iceServers: [
    { urls: 'stun:stun.l.google.com:19302' },
    { urls: 'stun:stun1.l.google.com:19302' },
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
  /** Offline match against AI bots (runs the normal match host with no networking) */
  public isBotMatch = false;
  private botBrains: BotBrain[] = [];
  private botKickoffT = 0;
  private botPrevPhase = '';
  private readonly botWorld: BotWorldView = { ballPosRL: [0, 0, 0], ballVelRL: [0, 0, 0], cars: [], isKickoff: true };
  public roomState: RoomStatePayload | null = null;
  public queueStatus: QueueStatusPayload | null = null;
  public pingMs = 0;
  public statusText = 'Offline (Free Play)';

  private sim: RocketSimClient;
  private cb: OnlineCallbacks;
  private interpolator = new SnapshotInterpolator();
  private sessionGen = 0;

  // Authoritative host match engine (shared by Azure RTC/Relay and legacy PeerJS)
  private hostEngine: MatchHostEngine | null = null;

  // Same-origin Azure SWA signaling & WebRTC/HTTPS Relay state
  private azureSession: AzureSession | null = null;
  private azureGuests = new Map<string, AzureGuestPeer>();
  private azureHostLoopTimer: number | null = null;
  private azureHostLoopInFlight = false;
  private azureHostWarmTimers: number[] = [];
  private azureHostLatestSnapPacket: ArrayBuffer | null = null;
  private azureHostSnapSeq = 0;

  private azureGuestTransport: 'none' | 'connecting' | 'rtc' | 'relay' = 'none';
  private azureGuestProfile: LocalPlayerProfile | null = null;
  private azureGuestPc: RTCPeerConnection | null = null;
  private azureGuestCtrl: RTCDataChannel | null = null;
  private azureGuestFast: RTCDataChannel | null = null;
  private azureGuestPendingIce: RTCIceCandidateInit[] = [];
  private azureGuestIceOutBuf: RTCIceCandidateInit[] = [];
  private azureGuestAllLocalIce: RTCIceCandidateInit[] = [];
  private azureGuestLocalOfferSdp = '';
  private azureGuestIceFlushTimer: number | null = null;
  private azureGuestOfferResendTimer: number | null = null;
  private azureGuestPollTimer: number | null = null;
  private azureGuestPollInFlight = false;
  private azureGuestFallbackTimer: number | null = null;
  private azureGuestStopPollTimer: number | null = null;
  private azureGuestNextCtrlSeq = 1;
  private azureGuestUnackedCtrl: SeqCtrlMsg[] = [];
  private azureGuestLastHostCtrlSeq = 0;
  private azureGuestLatestInputPacket: ArrayBuffer | null = null;
  private azureGuestInputSeq = 0;
  private azureGuestLastSnapSeq = 0;
  private azureGuestLastHostHeardAt = 0;

  // Legacy PeerJS P2P fallback state (only used if /api/signal is absent)
  private peer: Peer | null = null;
  private guestChannels = new Map<string, PeerChannels>();
  private hostCtrlConn: DataConnection | null = null;
  private hostFastConn: DataConnection | null = null;

  // Dedicated 120Hz WebSocket state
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

    // Cleanly remove room from Live Azure Rooms if the tab closes
    window.addEventListener('pagehide', () => {
      if (this.azureSession && typeof navigator.sendBeacon === 'function') {
        const payload = JSON.stringify({
          action: 'leave',
          roomCode: this.azureSession.roomCode,
          peerId: this.azureSession.peerId,
          hostToken: this.azureSession.hostToken,
        });
        navigator.sendBeacon(
          AZURE_SIGNAL_ENDPOINT,
          new Blob([payload], { type: 'application/json' })
        );
      }
    });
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
      this.roomState.phase === 'goal_scored' ||
      this.roomState.phase === 'goal_replay'
    );
  }

  get transportKind(): NetTransportKind | null {
    if (this.mode === 'ws_client') return 'ws';
    if (this.azureSession) {
      if (this.azureSession.isHost) {
        if (this.azureSession.forceRelay) return 'azure_relay';
        let anyRelay = false;
        let anyRtc = false;
        for (const g of this.azureGuests.values()) {
          if (g.transport === 'relay') anyRelay = true;
          if (g.transport === 'rtc') anyRtc = true;
        }
        return anyRelay && !anyRtc ? 'azure_relay' : 'azure_rtc';
      }
      return this.azureGuestTransport === 'relay' ? 'azure_relay' : 'azure_rtc';
    }
    if (this.mode === 'p2p_host' || this.mode === 'p2p_guest') return 'p2p';
    return null;
  }

  get activeConnectionLabel(): string {
    const kind = this.transportKind;
    if (kind === 'azure_rtc') return 'Azure WebRTC (Direct)';
    if (kind === 'azure_relay') return 'Azure HTTPS Relay (Firewall-Safe)';
    if (kind === 'ws') return 'Dedicated 120Hz WebSocket';
    if (kind === 'p2p') return 'Fallback P2P';
    return 'Offline';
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

  // =========================================================================
  // 0. SAME-ORIGIN AZURE CAPABILITY DETECTION & LIVE ROOM DISCOVERY
  // =========================================================================

  async detectBackendCapabilities(): Promise<BackendCapabilities> {
    const result: BackendCapabilities = {
      azureSignalAvailable: false,
      dedicatedWsUrl: null,
      rooms: [],
    };

    const probeSignal = async () => {
      const ctrl = new AbortController();
      const t = window.setTimeout(() => ctrl.abort(), 10000);
      try {
        const res = await fetch(AZURE_SIGNAL_ENDPOINT, {
          method: 'GET',
          cache: 'no-store',
          signal: ctrl.signal,
        });
        if (res.ok) {
          const data = (await res.json()) as { ok?: boolean; rooms?: AzurePublicRoom[] };
          if (data && data.ok) {
            result.azureSignalAvailable = true;
            result.rooms = Array.isArray(data.rooms) ? data.rooms : [];
          }
        }
      } catch {
        // Not running with /api/signal
      } finally {
        clearTimeout(t);
      }
    };

    const probeDedicated = async () => {
      const ctrl = new AbortController();
      const t = window.setTimeout(() => ctrl.abort(), 8000);
      try {
        const res = await fetch('/health', {
          method: 'GET',
          cache: 'no-store',
          signal: ctrl.signal,
        });
        if (res.ok) {
          const data = (await res.json()) as { ok?: boolean; ws?: boolean };
          if (data && data.ok && data.ws) {
            const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
            result.dedicatedWsUrl = `${proto}//${window.location.host}/ws`;
          }
        }
      } catch {
        // Not running on dedicated Node server
      } finally {
        clearTimeout(t);
      }
    };

    await Promise.all([probeSignal(), probeDedicated()]);
    return result;
  }

  async listAzureRooms(): Promise<{ available: boolean; rooms: AzurePublicRoom[] }> {
    const fetchOnce = async (): Promise<{ available: boolean; rooms: AzurePublicRoom[] }> => {
      try {
        const res = await fetch(AZURE_SIGNAL_ENDPOINT, { method: 'GET', cache: 'no-store' });
        if (!res.ok) return { available: false, rooms: [] };
        const data = (await res.json()) as { ok?: boolean; rooms?: AzurePublicRoom[] };
        if (!data?.ok) return { available: false, rooms: [] };
        return { available: true, rooms: Array.isArray(data.rooms) ? data.rooms : [] };
      } catch {
        return { available: false, rooms: [] };
      }
    };

    const first = await fetchOnce();
    if (!first.available) return first;
    // If Azure SWA scaled across multiple workers, one quick follow-up GET catches rooms hosted on another worker
    if (first.rooms.length === 0) {
      await new Promise((r) => window.setTimeout(r, 90));
      const second = await fetchOnce();
      if (second.available && second.rooms.length > 0) return second;
    }
    return first;
  }

  /**
   * True ONLY when /api/signal isn't usable on this host: unreachable (0), wrong method (405),
   * or non-JSON 404/5xx (static host or Azure Functions outage). Any structured JSON response
   * containing boolean `ok` came directly from our live /api/signal endpoint and must NEVER
   * trigger the legacy PeerJS fallback.
   */
  private static signalBackendMissing(resp: { status: number; data: unknown }): boolean {
    const d = resp.data as { ok?: unknown } | null;
    if (d && typeof d === 'object' && typeof d.ok === 'boolean') return false;
    if (resp.status === 0 || resp.status === 404 || resp.status === 405) return true;
    if (resp.status >= 500) return true;
    return false;
  }

  private async postAzureSignal<T = Record<string, unknown>>(
    payload: Record<string, unknown>,
    keepalive = false
  ): Promise<{ httpOk: boolean; status: number; data: T | null }> {
    try {
      const res = await fetch(AZURE_SIGNAL_ENDPOINT, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        cache: 'no-store',
        keepalive,
        body: JSON.stringify(payload),
      });
      let data: T | null = null;
      try {
        data = (await res.json()) as T;
      } catch {
        data = null;
      }
      return { httpOk: res.ok, status: res.status, data };
    } catch {
      return { httpOk: false, status: 0, data: null };
    }
  }

  // =========================================================================
  // 1. PURE-AZURE SAME-ORIGIN ONLINE (Native WebRTC + Auto HTTPS Relay)
  //    Zero external third-party signaling domains — 100% on *.azurestaticapps.net!
  // =========================================================================

  async createAzureRoom(
    format: MatchFormat,
    profile: LocalPlayerProfile,
    connPref: AzureConnectionPref = 'auto',
    gameMode: GameModeId = 'soccar'
  ): Promise<void> {
    this.teardownConnections();
    const gen = this.sessionGen;
    const forceRelay = connPref === 'relay';
    const cleanName = sanitizePlayerName(profile.name);

    this.mode = 'p2p_host';
    this.pingMs = 0;
    this.setStatus('Creating room on Azure...');

    const resp = await this.postAzureSignal<{
      ok?: boolean;
      roomCode?: string;
      peerId?: string;
      hostToken?: string;
      error?: string;
    }>({
      action: 'create',
      format,
      gameMode,
      hostName: cleanName,
    });

    if (gen !== this.sessionGen) return;

    if (!resp.httpOk || !resp.data?.ok || !resp.data.roomCode || !resp.data.peerId || !resp.data.hostToken) {
      if (OnlineManager.signalBackendMissing(resp)) {
        if (!forceRelay) {
          this.setStatus('Azure room service unavailable — creating a direct peer-to-peer room instead...');
          this.createP2PRoom(format, profile, undefined, gameMode);
          return;
        }
        this.mode = 'offline';
        this.setStatus('Azure HTTPS relay is unavailable right now. Switch the connection setting to Auto to play peer-to-peer.', true);
        return;
      }
      this.mode = 'offline';
      this.setStatus(resp.data?.error || 'Could not reach Azure /api/signal endpoint', true);
      return;
    }

    const { roomCode, peerId, hostToken } = resp.data;
    this.azureSession = {
      roomCode,
      peerId,
      hostId: peerId,
      hostToken,
      isHost: true,
      forceRelay,
    };

    const transport: NetTransportKind = forceRelay ? 'azure_relay' : 'azure_rtc';
    const engine = new MatchHostEngine(this.sim, roomCode, transport, peerId, {
      onRoomStateChanged: () => this.broadcastP2PRoomState(),
      onGoalEvent: (ev) => {
        this.broadcastP2PJson(ev);
        this.cb.onGoalEvent(ev);
      },
      onDemoEvent: (ev) => {
        this.broadcastP2PJson(ev);
        this.cb.onDemoEvent(ev);
      },
      onChatMessage: (msg) => {
        this.broadcastP2PJson(msg);
        this.cb.onChatMessage?.(msg);
      },
    });
    engine.setFormat(format);
    engine.setGameMode(gameMode);
    engine.addPlayer(
      peerId,
      cleanName,
      profile.bodyIndex,
      profile.paintIndex,
      profile.dodgeDeadzone,
      profile.steerSens,
      profile.aerialSens,
      true,
      {
        cosmetics: profile.cosmetics,
        level: profile.level,
        tags: profile.tags,
        galaxyName: profile.galaxyName,
      }
    );
    this.hostEngine = engine;
    if (this.localMap) engine.setMap(this.localMap.theme, this.localMap.tod);
    this.broadcastP2PRoomState();
    this.setStatus(
      forceRelay
        ? `Azure HTTPS Relay Room ${roomCode} Ready (Firewall-Safe)`
        : `Azure Room ${roomCode} Ready — Visible in Live Rooms or share link!`
    );

    // Warm-replicate the newly created room so any additional Azure Functions workers learn it immediately
    for (const delay of [80, 240]) {
      const tid = window.setTimeout(() => {
        if (gen !== this.sessionGen || !this.azureSession?.isHost) return;
        void this.postAzureSignal({
          action: 'sync_host',
          roomCode: this.azureSession.roomCode,
          peerId: this.azureSession.peerId,
          hostToken: this.azureSession.hostToken,
          hostMeta: this.getAzureHostMeta(),
        });
      }, delay);
      this.azureHostWarmTimers.push(tid);
    }

    this.scheduleAzureHostLoop(gen, 150);
  }

  async joinAzureRoom(
    roomCodeRaw: string,
    profile: LocalPlayerProfile,
    connPref: AzureConnectionPref = 'auto'
  ): Promise<void> {
    this.teardownConnections();
    const code = roomCodeRaw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8);
    if (!code) {
      this.setStatus('Enter a valid room code', true);
      return;
    }

    const gen = this.sessionGen;
    const forceRelay = connPref === 'relay';
    const cleanName = sanitizePlayerName(profile.name);
    const stableGuestId = `g_${randomHex(6)}`;

    this.mode = 'p2p_guest';
    this.interpolator.reset();
    this.interpolator.setRenderDelay(forceRelay ? 105 : 28);
    this.azureGuestProfile = { ...profile, name: cleanName };
    this.setStatus(`Joining Azure room ${code}...`);

    // Retry transient `missing` 404s across Azure Functions workers while host heartbeat hydrates them
    const retryDelaysMs = [110, 190, 270, 350, 460, 560, 680];
    let resp: {
      httpOk: boolean;
      status: number;
      data: {
        ok?: boolean;
        missing?: boolean;
        explicitClosed?: boolean;
        roomCode?: string;
        peerId?: string;
        hostId?: string;
        error?: string;
      } | null;
    } = { httpOk: false, status: 0, data: null };

    for (let attempt = 0; attempt <= retryDelaysMs.length; attempt++) {
      resp = await this.postAzureSignal({
        action: 'join',
        roomCode: code,
        guestId: stableGuestId,
        guestName: cleanName,
      });

      if (gen !== this.sessionGen) return;

      if (resp.httpOk && resp.data?.ok && resp.data.peerId && resp.data.hostId) {
        break;
      }
      if (resp.data?.explicitClosed || OnlineManager.signalBackendMissing(resp)) {
        break;
      }
      if (resp.data?.missing && attempt < retryDelaysMs.length) {
        this.setStatus(`Locating Azure room ${code}...`);
        await new Promise((r) => window.setTimeout(r, retryDelaysMs[attempt]));
        if (gen !== this.sessionGen) return;
        continue;
      }
      break;
    }

    if (gen !== this.sessionGen) return;

    if (!resp.httpOk || !resp.data?.ok || !resp.data.peerId || !resp.data.hostId) {
      if (OnlineManager.signalBackendMissing(resp)) {
        if (!forceRelay) {
          this.setStatus('Azure room service unavailable — joining the room peer-to-peer instead...');
          this.joinP2PRoom(code, profile);
          return;
        }
        this.mode = 'offline';
        this.setStatus('Azure HTTPS relay is unavailable right now. Switch the connection setting to Auto to play peer-to-peer.', true);
        return;
      }
      this.mode = 'offline';
      this.setStatus(resp.data?.error || `Could not join room ${code}`, true);
      return;
    }

    this.azureSession = {
      roomCode: resp.data.roomCode || code,
      peerId: resp.data.peerId,
      hostId: resp.data.hostId,
      hostToken: '',
      isHost: false,
      forceRelay,
    };
    this.azureGuestLastHostHeardAt = performance.now();

    if (forceRelay) {
      this.activateAzureGuestRelay(gen, `Connecting to ${code} via Azure HTTPS Relay...`);
      return;
    }

    await this.startAzureGuestWebRTC(gen);
  }

  private getAzureHostMeta(): Record<string, unknown> | undefined {
    if (!this.hostEngine) return undefined;
    const hostPlayer = this.hostEngine.players.find((p) => p.isHost) ?? this.hostEngine.players[0];
    return {
      format: this.hostEngine.format,
      gameMode: this.hostEngine.gameMode,
      phase: this.hostEngine.phase,
      playerCount: this.hostEngine.players.length,
      hostName: hostPlayer?.name ?? 'Host',
    };
  }

  private hasAzureRelayGuests(): boolean {
    if (this.azureSession?.forceRelay && this.azureGuests.size > 0) return true;
    for (const g of this.azureGuests.values()) {
      if (g.transport === 'relay') return true;
    }
    return false;
  }

  private hasPendingHostRelayCtrl(): boolean {
    for (const g of this.azureGuests.values()) {
      if (g.transport === 'relay' && g.unackedCtrl.length > 0) return true;
    }
    return false;
  }

  private hasAzureConnectingGuests(): boolean {
    for (const g of this.azureGuests.values()) {
      if (g.transport === 'connecting') return true;
    }
    return false;
  }

  private enqueueAzureHostCtrl(g: AzureGuestPeer, rawJson: string, coalesceType?: string): void {
    if (coalesceType) {
      // Replace older unacked control message of the same replaceable type (e.g. room_state or pong)
      for (let i = g.unackedCtrl.length - 1; i >= 0; i--) {
        if (g.unackedCtrl[i].raw.includes(`"type":"${coalesceType}"`)) {
          g.unackedCtrl.splice(i, 1);
        }
      }
    }
    g.unackedCtrl.push({ seq: g.nextCtrlSeq++, raw: rawJson });
    if (g.unackedCtrl.length > 32) {
      g.unackedCtrl.splice(0, g.unackedCtrl.length - 32);
    }
  }

  private scheduleAzureHostLoop(gen: number, delayMs: number): void {
    if (gen !== this.sessionGen || !this.azureSession?.isHost) return;
    if (this.azureHostLoopTimer !== null) {
      clearTimeout(this.azureHostLoopTimer);
      this.azureHostLoopTimer = null;
    }
    this.azureHostLoopTimer = window.setTimeout(() => {
      this.azureHostLoopTimer = null;
      void this.runAzureHostTick(gen);
    }, delayMs);
  }

  private wakeAzureHostLoop(): void {
    if (!this.azureSession?.isHost || this.azureHostLoopInFlight) return;
    this.scheduleAzureHostLoop(this.sessionGen, 12);
  }

  private async runAzureHostTick(gen: number): Promise<void> {
    if (gen !== this.sessionGen || !this.azureSession?.isHost || !this.hostEngine) return;
    if (this.azureHostLoopInFlight) return;
    this.azureHostLoopInFlight = true;

    const t0 = performance.now();
    const sess = this.azureSession;
    const useRelay = this.hasAzureRelayGuests() || sess.forceRelay;

    try {
      if (useRelay) {
        let snapB64: string | undefined;
        let snapSeq: number | undefined;
        if (this.hostEngine.phase !== 'lobby' && this.azureHostLatestSnapPacket) {
          snapB64 = bytesToBase64(this.azureHostLatestSnapPacket);
          snapSeq = this.azureHostSnapSeq;
        }

        const guestOut: Array<{ to: string; ack: number; msgs?: SeqCtrlMsg[] }> = [];
        for (const g of this.azureGuests.values()) {
          if (g.transport !== 'relay') continue;
          guestOut.push({
            to: g.peerId,
            ack: g.lastGuestCtrlSeq,
            msgs: g.unackedCtrl.length > 0 ? g.unackedCtrl : undefined,
          });
        }

        const resp = await this.postAzureSignal<{
          ok?: boolean;
          explicitClosed?: boolean;
          inputs?: Array<{ from: string; b64: string; seq?: number }>;
          ctrl?: Array<{ from: string; seq?: number; raw: string }>;
          guestAcks?: Record<string, number>;
          signals?: Array<{ type: string; from: string; payload?: Record<string, unknown> }>;
        }>({
          action: 'relay_host',
          roomCode: sess.roomCode,
          peerId: sess.peerId,
          hostToken: sess.hostToken,
          snapB64,
          snapSeq,
          guestOut: guestOut.length > 0 ? guestOut : undefined,
          hostMeta: this.getAzureHostMeta(),
        });

        if (gen !== this.sessionGen || !this.hostEngine) return;

        if (resp.data?.ok) {
          const nowPerf = performance.now();
          if (resp.data.guestAcks && typeof resp.data.guestAcks === 'object') {
            for (const [gid, ackVal] of Object.entries(resp.data.guestAcks)) {
              const g = this.azureGuests.get(gid);
              if (g && typeof ackVal === 'number' && ackVal > 0) {
                g.unackedCtrl = g.unackedCtrl.filter((m) => m.seq > ackVal);
              }
            }
          }
          if (Array.isArray(resp.data.signals) && resp.data.signals.length > 0) {
            await this.handleAzureHostSignals(gen, resp.data.signals);
          }
          if (Array.isArray(resp.data.ctrl) && resp.data.ctrl.length > 0) {
            const sorted = [...resp.data.ctrl].sort((a, b) => (a.seq ?? 0) - (b.seq ?? 0));
            for (const c of sorted) {
              const g = this.ensureAzureGuest(c.from);
              if (g.transport !== 'relay') {
                this.switchAzureGuestToRelay(g);
              }
              g.lastHeardAt = nowPerf;
              const seq = typeof c.seq === 'number' ? c.seq : 0;
              if (seq > 0) {
                if (seq <= g.lastGuestCtrlSeq) continue;
                g.lastGuestCtrlSeq = seq;
              }
              this.handleAzureGuestControlJson(c.from, c.raw);
            }
          }
          if (Array.isArray(resp.data.inputs) && resp.data.inputs.length > 0) {
            for (const item of resp.data.inputs) {
              const g = this.azureGuests.get(item.from);
              if (g) {
                const inSeq = typeof item.seq === 'number' ? item.seq : 0;
                if (inSeq > 0 && inSeq <= g.lastInputSeq) continue;
                if (inSeq > 0) g.lastInputSeq = inSeq;
                g.lastHeardAt = nowPerf;
              }
              const bin = base64ToUint8Array(item.b64);
              if (bin) {
                const inp = decodeInputPacket(bin);
                if (inp) this.hostEngine.applyPlayerInput(item.from, inp);
              }
            }
          }

          // Evict relay guests only if completely silent for 25+ seconds
          for (const [gid, g] of this.azureGuests.entries()) {
            if (g.transport === 'relay' && nowPerf - g.lastHeardAt > AZURE_DEAD_TIMEOUT_MS) {
              this.removeAzureGuest(gid);
            }
          }
        }
      } else {
        const resp = await this.postAzureSignal<{
          ok?: boolean;
          explicitClosed?: boolean;
          messages?: Array<{ type: string; from: string; payload?: Record<string, unknown> }>;
        }>({
          action: 'poll',
          roomCode: sess.roomCode,
          peerId: sess.peerId,
          hostToken: sess.hostToken,
          hostMeta: this.getAzureHostMeta(),
        });

        if (gen !== this.sessionGen || !this.hostEngine) return;

        if (resp.data?.ok && Array.isArray(resp.data.messages) && resp.data.messages.length > 0) {
          await this.handleAzureHostSignals(gen, resp.data.messages);
        }
      }
    } finally {
      this.azureHostLoopInFlight = false;
    }

    if (gen !== this.sessionGen || !this.azureSession?.isHost || !this.hostEngine) return;

    const elapsed = performance.now() - t0;
    let nextDelay = 380;
    if (this.hasPendingHostRelayCtrl()) {
      nextDelay = Math.max(25, 55 - elapsed);
    } else if (this.hasAzureRelayGuests()) {
      const target = this.hostEngine.phase === 'lobby' || this.hostEngine.phase === 'post_match' ? 220 : RELAY_TICK_MS;
      nextDelay = Math.max(15, target - elapsed);
    } else if (this.hasAzureConnectingGuests()) {
      nextDelay = 140;
    } else if (this.hostEngine.phase === 'lobby' || this.hostEngine.phase === 'post_match') {
      nextDelay = 400;
    } else {
      // Active match with direct WebRTC peers — keep lightweight room heartbeat only
      nextDelay = 5000;
    }
    this.scheduleAzureHostLoop(gen, nextDelay);
  }

  private ensureAzureGuest(peerId: string): AzureGuestPeer {
    let g = this.azureGuests.get(peerId);
    if (!g) {
      g = {
        peerId,
        transport: this.azureSession?.forceRelay ? 'relay' : 'connecting',
        pc: null,
        ctrl: null,
        fast: null,
        pendingIce: [],
        iceOutBuf: [],
        iceFlushTimer: null,
        lastOfferSdp: '',
        localAnswerSdp: '',
        allLocalIce: [],
        answerResendTimer: null,
        answerResendCount: 0,
        nextCtrlSeq: 1,
        unackedCtrl: [],
        lastGuestCtrlSeq: 0,
        lastInputSeq: 0,
        lastHeardAt: performance.now(),
      };
      this.azureGuests.set(peerId, g);
    }
    return g;
  }

  private closeAzureGuestRtcOnly(g: AzureGuestPeer): void {
    if (g.iceFlushTimer !== null) {
      clearTimeout(g.iceFlushTimer);
      g.iceFlushTimer = null;
    }
    if (g.answerResendTimer !== null) {
      clearInterval(g.answerResendTimer);
      g.answerResendTimer = null;
    }
    g.iceOutBuf.length = 0;
    g.pendingIce.length = 0;
    g.allLocalIce.length = 0;
    g.lastOfferSdp = '';
    g.localAnswerSdp = '';
    try { g.ctrl?.close(); } catch { /* ignore */ }
    try { g.fast?.close(); } catch { /* ignore */ }
    try { g.pc?.close(); } catch { /* ignore */ }
    g.ctrl = null;
    g.fast = null;
    g.pc = null;
  }

  private switchAzureGuestToRelay(g: AzureGuestPeer): void {
    if (g.transport === 'relay') return;
    g.transport = 'relay';
    g.lastHeardAt = performance.now();
    this.closeAzureGuestRtcOnly(g);
    this.wakeAzureHostLoop();
  }

  private removeAzureGuest(peerId: string): void {
    const g = this.azureGuests.get(peerId);
    if (!g) return;
    this.closeAzureGuestRtcOnly(g);
    this.azureGuests.delete(peerId);
    this.hostEngine?.removePlayer(peerId);
  }

  private flushHostGuestIce(gen: number, g: AzureGuestPeer): void {
    if (g.iceFlushTimer !== null) {
      clearTimeout(g.iceFlushTimer);
      g.iceFlushTimer = null;
    }
    if (gen !== this.sessionGen || !this.azureSession || g.iceOutBuf.length === 0) return;
    const batch = g.iceOutBuf.splice(0, g.iceOutBuf.length);
    void this.postAzureSignal({
      action: 'signal',
      roomCode: this.azureSession.roomCode,
      from: this.azureSession.peerId,
      hostToken: this.azureSession.hostToken,
      to: g.peerId,
      payload: { kind: 'ice_batch', candidates: batch },
    });
  }

  private postHostAnswerSnapshot(g: AzureGuestPeer): void {
    if (!this.azureSession || !g.localAnswerSdp) return;
    void this.postAzureSignal({
      action: 'signal',
      roomCode: this.azureSession.roomCode,
      from: this.azureSession.peerId,
      hostToken: this.azureSession.hostToken,
      to: g.peerId,
      payload: {
        kind: 'answer',
        sdp: g.localAnswerSdp,
        ice: g.allLocalIce.length > 0 ? g.allLocalIce.slice(0, 24) : undefined,
      },
    });
  }

  private async handleAzureHostSignals(
    gen: number,
    messages: Array<{ type: string; from: string; payload?: Record<string, unknown> }>
  ): Promise<void> {
    if (gen !== this.sessionGen || !this.azureSession) return;
    const sess = this.azureSession;

    for (const msg of messages) {
      if (gen !== this.sessionGen) return;
      const from = msg.from;
      if (!from || from === sess.peerId) continue;

      if (msg.type === 'peer_joined') {
        const g = this.ensureAzureGuest(from);
        g.lastHeardAt = performance.now();
        if (sess.forceRelay) {
          this.switchAzureGuestToRelay(g);
          void this.postAzureSignal({
            action: 'signal',
            roomCode: sess.roomCode,
            from: sess.peerId,
            hostToken: sess.hostToken,
            to: from,
            payload: { kind: 'use_relay' },
          });
        }
        continue;
      }

      if (msg.type === 'peer_left') {
        this.removeAzureGuest(from);
        continue;
      }

      if (msg.type !== 'signal' || !msg.payload) continue;
      const payload = msg.payload;
      const kind = String(payload.kind || '');
      const g = this.ensureAzureGuest(from);
      g.lastHeardAt = performance.now();

      if (kind === 'use_relay') {
        this.switchAzureGuestToRelay(g);
        continue;
      }

      if (kind === 'offer') {
        if (sess.forceRelay || g.transport === 'relay') {
          this.switchAzureGuestToRelay(g);
          void this.postAzureSignal({
            action: 'signal',
            roomCode: sess.roomCode,
            from: sess.peerId,
            hostToken: sess.hostToken,
            to: from,
            payload: { kind: 'use_relay' },
          });
          continue;
        }

        const offerSdp = String(payload.sdp || '');
        const bundledIce: RTCIceCandidateInit[] = Array.isArray(payload.ice)
          ? (payload.ice as RTCIceCandidateInit[])
          : [];

        // Idempotent multi-worker offer resend: keep existing RTCPeerConnection & re-send answer + ICE!
        if (g.pc && g.lastOfferSdp === offerSdp && g.localAnswerSdp) {
          for (const c of bundledIce) {
            g.pc.addIceCandidate(c).catch(() => {});
          }
          if (g.transport === 'connecting') {
            this.postHostAnswerSnapshot(g);
          }
          continue;
        }

        this.closeAzureGuestRtcOnly(g);
        const pc = new RTCPeerConnection(RTC_CONFIG);
        g.pc = pc;
        g.lastOfferSdp = offerSdp;
        g.transport = 'connecting';

        pc.onicecandidate = (ev) => {
          if (gen !== this.sessionGen || g.pc !== pc || !ev.candidate) return;
          const cand = ev.candidate.toJSON();
          g.allLocalIce.push(cand);
          g.iceOutBuf.push(cand);
          if (g.iceFlushTimer === null) {
            g.iceFlushTimer = window.setTimeout(() => this.flushHostGuestIce(gen, g), 50);
          }
        };

        pc.ondatachannel = (ev) => {
          if (gen !== this.sessionGen || g.pc !== pc) return;
          const dc = ev.channel;
          dc.binaryType = 'arraybuffer';
          const isFast = dc.label === 'fast';
          if (isFast) g.fast = dc;
          else g.ctrl = dc;

          dc.onopen = () => {
            if (gen !== this.sessionGen || g.pc !== pc) return;
            if (!isFast && g.transport !== 'relay') {
              g.transport = 'rtc';
              if (g.answerResendTimer !== null) {
                clearInterval(g.answerResendTimer);
                g.answerResendTimer = null;
              }
            }
          };

          dc.onmessage = (mev) => {
            if (gen !== this.sessionGen || !this.hostEngine) return;
            this.handleAzureHostDcMessage(from, mev.data);
          };

          dc.onclose = () => {
            if (gen !== this.sessionGen) return;
            if (!isFast && g.transport === 'rtc' && g.ctrl === dc) {
              this.removeAzureGuest(from);
            } else if (isFast && g.fast === dc) {
              g.fast = null;
            }
          };
        };

        try {
          await pc.setRemoteDescription({ type: 'offer', sdp: offerSdp });
          if (gen !== this.sessionGen || g.pc !== pc) return;

          for (const c of g.pendingIce.splice(0, g.pendingIce.length)) {
            pc.addIceCandidate(c).catch(() => {});
          }
          for (const c of bundledIce) {
            pc.addIceCandidate(c).catch(() => {});
          }

          const answer = await pc.createAnswer();
          if (gen !== this.sessionGen || g.pc !== pc) return;
          await pc.setLocalDescription(answer);
          if (gen !== this.sessionGen || g.pc !== pc) return;

          g.localAnswerSdp = answer.sdp || '';
          g.answerResendCount = 0;
          this.postHostAnswerSnapshot(g);

          // Replicate answer + accumulated ICE across Azure workers until DataChannel opens
          g.answerResendTimer = window.setInterval(() => {
            if (gen !== this.sessionGen || g.pc !== pc || g.transport !== 'connecting') {
              if (g.answerResendTimer !== null) {
                clearInterval(g.answerResendTimer);
                g.answerResendTimer = null;
              }
              return;
            }
            if (++g.answerResendCount > 9) {
              if (g.answerResendTimer !== null) {
                clearInterval(g.answerResendTimer);
                g.answerResendTimer = null;
              }
              return;
            }
            this.postHostAnswerSnapshot(g);
          }, 520);
        } catch {
          // If WebRTC negotiation fails on host, switch guest cleanly to HTTPS relay
          this.switchAzureGuestToRelay(g);
          void this.postAzureSignal({
            action: 'signal',
            roomCode: sess.roomCode,
            from: sess.peerId,
            hostToken: sess.hostToken,
            to: from,
            payload: { kind: 'use_relay' },
          });
        }
        continue;
      }

      if (kind === 'ice' || kind === 'ice_batch') {
        if (g.transport === 'relay') continue;
        const list: RTCIceCandidateInit[] =
          kind === 'ice_batch' && Array.isArray(payload.candidates)
            ? (payload.candidates as RTCIceCandidateInit[])
            : payload.candidate
            ? [payload.candidate as RTCIceCandidateInit]
            : [];
        for (const c of list) {
          if (g.pc && g.pc.remoteDescription) {
            g.pc.addIceCandidate(c).catch(() => {});
          } else {
            g.pendingIce.push(c);
          }
        }
      }
    }
  }

  private handleAzureHostDcMessage(remoteId: string, data: unknown): void {
    if (!this.hostEngine) return;
    if (typeof data === 'string') {
      this.handleAzureGuestControlJson(remoteId, data);
      return;
    }
    const bin = toUint8Array(data);
    if (bin) {
      const inp = decodeInputPacket(bin);
      if (inp) this.hostEngine.applyPlayerInput(remoteId, inp);
      return;
    }
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      data.arrayBuffer().then((ab) => {
        if (!this.hostEngine) return;
        const inp = decodeInputPacket(ab);
        if (inp) this.hostEngine.applyPlayerInput(remoteId, inp);
      }).catch(() => {});
    }
  }

  private sendToAzureGuest(remoteId: string, rawJson: string, coalesceType?: string): void {
    const g = this.azureGuests.get(remoteId);
    if (!g) return;
    if (g.transport === 'rtc' && g.ctrl && g.ctrl.readyState === 'open') {
      try { g.ctrl.send(rawJson); } catch { /* ignore */ }
    } else if (g.transport === 'relay') {
      this.enqueueAzureHostCtrl(g, rawJson, coalesceType);
      this.wakeAzureHostLoop();
    }
  }

  private handleAzureGuestControlJson(remoteId: string, rawJson: string): void {
    let msg: ClientControlMsg;
    try {
      msg = JSON.parse(rawJson) as ClientControlMsg;
    } catch {
      return;
    }
    const engine = this.hostEngine;
    if (!engine) return;

    if (msg.type === 'hello') {
      const already = engine.players.find((p) => p.id === remoteId);
      if (!already) {
        const added = engine.addPlayer(
          remoteId,
          msg.name,
          msg.bodyIndex,
          msg.paintIndex,
          msg.dodgeDeadzone,
          msg.steerSens,
          msg.aerialSens,
          false,
          {
            cosmetics: msg.cosmetics,
            level: msg.level,
            tags: msg.tags,
            galaxyName: msg.galaxyName,
          }
        );
        if (!added) {
          this.sendToAzureGuest(
            remoteId,
            JSON.stringify({ type: 'error', message: 'Room is full!' } satisfies ServerControlMsg)
          );
          return;
        }
      }
      this.broadcastP2PRoomState();
    } else if (msg.type === 'update_profile') {
      engine.updatePlayerProfile(remoteId, msg);
    } else if (msg.type === 'switch_team') {
      engine.switchTeam(remoteId, msg.team);
    } else if (msg.type === 'chat') {
      engine.handleChat(remoteId, msg.text, msg.isQuick);
    } else if (msg.type === 'skip_replay') {
      engine.voteSkipReplay(remoteId);
    } else if (msg.type === 'ping') {
      this.sendToAzureGuest(
        remoteId,
        JSON.stringify({ type: 'pong', ts: msg.ts } satisfies ServerControlMsg),
        'pong'
      );
    }
  }

  // --- Azure Guest Side (WebRTC -> automatic HTTPS Relay fallback) ---

  private enqueueAzureGuestCtrl(rawJson: string, coalesceType?: string): void {
    if (coalesceType) {
      for (let i = this.azureGuestUnackedCtrl.length - 1; i >= 0; i--) {
        if (this.azureGuestUnackedCtrl[i].raw.includes(`"type":"${coalesceType}"`)) {
          this.azureGuestUnackedCtrl.splice(i, 1);
        }
      }
    }
    this.azureGuestUnackedCtrl.push({ seq: this.azureGuestNextCtrlSeq++, raw: rawJson });
    if (this.azureGuestUnackedCtrl.length > 32) {
      this.azureGuestUnackedCtrl.splice(0, this.azureGuestUnackedCtrl.length - 32);
    }
  }

  private closeAzureGuestRtcOnlyLocal(): void {
    if (this.azureGuestIceFlushTimer !== null) {
      clearTimeout(this.azureGuestIceFlushTimer);
      this.azureGuestIceFlushTimer = null;
    }
    if (this.azureGuestOfferResendTimer !== null) {
      clearInterval(this.azureGuestOfferResendTimer);
      this.azureGuestOfferResendTimer = null;
    }
    if (this.azureGuestFallbackTimer !== null) {
      clearTimeout(this.azureGuestFallbackTimer);
      this.azureGuestFallbackTimer = null;
    }
    if (this.azureGuestStopPollTimer !== null) {
      clearTimeout(this.azureGuestStopPollTimer);
      this.azureGuestStopPollTimer = null;
    }
    this.azureGuestIceOutBuf.length = 0;
    this.azureGuestPendingIce.length = 0;
    this.azureGuestAllLocalIce.length = 0;
    this.azureGuestLocalOfferSdp = '';
    try { this.azureGuestCtrl?.close(); } catch { /* ignore */ }
    try { this.azureGuestFast?.close(); } catch { /* ignore */ }
    try { this.azureGuestPc?.close(); } catch { /* ignore */ }
    this.azureGuestCtrl = null;
    this.azureGuestFast = null;
    this.azureGuestPc = null;
  }

  private flushGuestIce(gen: number): void {
    if (this.azureGuestIceFlushTimer !== null) {
      clearTimeout(this.azureGuestIceFlushTimer);
      this.azureGuestIceFlushTimer = null;
    }
    if (gen !== this.sessionGen || !this.azureSession || this.azureGuestIceOutBuf.length === 0) return;
    const batch = this.azureGuestIceOutBuf.splice(0, this.azureGuestIceOutBuf.length);
    void this.postAzureSignal({
      action: 'signal',
      roomCode: this.azureSession.roomCode,
      from: this.azureSession.peerId,
      to: this.azureSession.hostId,
      payload: { kind: 'ice_batch', candidates: batch },
    });
  }

  private postGuestOfferSnapshot(): void {
    if (!this.azureSession || !this.azureGuestLocalOfferSdp) return;
    void this.postAzureSignal({
      action: 'signal',
      roomCode: this.azureSession.roomCode,
      from: this.azureSession.peerId,
      to: this.azureSession.hostId,
      payload: {
        kind: 'offer',
        sdp: this.azureGuestLocalOfferSdp,
        ice: this.azureGuestAllLocalIce.length > 0 ? this.azureGuestAllLocalIce.slice(0, 24) : undefined,
      },
    });
  }

  private async startAzureGuestWebRTC(gen: number): Promise<void> {
    if (gen !== this.sessionGen || !this.azureSession) return;
    const sess = this.azureSession;

    if (typeof RTCPeerConnection === 'undefined') {
      this.activateAzureGuestRelay(gen, 'WebRTC unavailable — using Azure HTTPS Relay...');
      return;
    }

    this.azureGuestTransport = 'connecting';
    this.setStatus(`Negotiating direct Azure WebRTC with room ${sess.roomCode}...`);

    const pc = new RTCPeerConnection(RTC_CONFIG);
    this.azureGuestPc = pc;

    const ctrl = pc.createDataChannel('ctrl', { ordered: true });
    const fast = pc.createDataChannel('fast', { ordered: false, maxRetransmits: 0 });
    ctrl.binaryType = 'arraybuffer';
    fast.binaryType = 'arraybuffer';
    this.azureGuestCtrl = ctrl;
    this.azureGuestFast = fast;

    const onDcMessage = (data: unknown) => {
      if (gen !== this.sessionGen) return;
      if (typeof data === 'string') {
        try {
          const msg = JSON.parse(data) as ServerControlMsg;
          this.handleServerControlMsg(msg);
        } catch {
          // ignore
        }
        return;
      }
      const bin = toUint8Array(data);
      if (bin) {
        const snap = decodeSnapshotPacket(bin);
        if (snap) {
          this.interpolator.push(snap);
          this.lastRemoteSnapMeta = snap;
        }
        return;
      }
      if (typeof Blob !== 'undefined' && data instanceof Blob) {
        data.arrayBuffer().then((ab) => {
          if (gen !== this.sessionGen) return;
          const snap = decodeSnapshotPacket(ab);
          if (snap) {
            this.interpolator.push(snap);
            this.lastRemoteSnapMeta = snap;
          }
        }).catch(() => {});
      }
    };

    ctrl.onmessage = (ev) => onDcMessage(ev.data);
    fast.onmessage = (ev) => onDcMessage(ev.data);

    ctrl.onopen = () => {
      if (gen !== this.sessionGen || this.azureGuestCtrl !== ctrl) return;
      if (this.azureGuestFallbackTimer !== null) {
        clearTimeout(this.azureGuestFallbackTimer);
        this.azureGuestFallbackTimer = null;
      }
      if (this.azureGuestOfferResendTimer !== null) {
        clearInterval(this.azureGuestOfferResendTimer);
        this.azureGuestOfferResendTimer = null;
      }
      this.azureGuestTransport = 'rtc';
      this.interpolator.setRenderDelay(28);
      this.setStatus(`Connected to Azure room ${sess.roomCode} (Direct WebRTC)`);

      if (this.azureGuestProfile) {
        const hello: ClientControlMsg = {
          type: 'hello',
          name: this.azureGuestProfile.name,
          bodyIndex: this.azureGuestProfile.bodyIndex,
          paintIndex: this.azureGuestProfile.paintIndex,
          dodgeDeadzone: this.azureGuestProfile.dodgeDeadzone,
          steerSens: this.azureGuestProfile.steerSens,
          aerialSens: this.azureGuestProfile.aerialSens,
          cosmetics: this.azureGuestProfile.cosmetics,
          level: this.azureGuestProfile.level,
          tags: this.azureGuestProfile.tags,
          galaxyName: this.azureGuestProfile.galaxyName,
        };
        ctrl.send(JSON.stringify(hello));
      }
      this.startPingLoop();

      // Stop guest signaling poll 3s after DataChannel opens (zero HTTP traffic during direct play!)
      this.azureGuestStopPollTimer = window.setTimeout(() => {
        this.azureGuestStopPollTimer = null;
        if (gen === this.sessionGen && this.azureGuestTransport === 'rtc' && this.azureGuestPollTimer !== null) {
          clearTimeout(this.azureGuestPollTimer);
          this.azureGuestPollTimer = null;
        }
      }, 3000);
    };

    ctrl.onclose = () => {
      if (gen !== this.sessionGen || this.azureGuestTransport !== 'rtc') return;
      this.setStatus('Host disconnected', true);
      this.disconnect();
    };

    pc.onicecandidate = (ev) => {
      if (gen !== this.sessionGen || this.azureGuestPc !== pc || !ev.candidate) return;
      const cand = ev.candidate.toJSON();
      this.azureGuestAllLocalIce.push(cand);
      this.azureGuestIceOutBuf.push(cand);
      if (this.azureGuestIceFlushTimer === null) {
        this.azureGuestIceFlushTimer = window.setTimeout(() => this.flushGuestIce(gen), 50);
      }
    };

    pc.oniceconnectionstatechange = () => {
      if (gen !== this.sessionGen || this.azureGuestPc !== pc) return;
      if (pc.iceConnectionState === 'failed' && this.azureGuestTransport === 'connecting') {
        this.activateAzureGuestRelay(
          gen,
          'Firewall blocked direct WebRTC — switched to Azure HTTPS Relay'
        );
      }
    };

    try {
      const offer = await pc.createOffer();
      if (gen !== this.sessionGen || this.azureGuestPc !== pc) return;
      await pc.setLocalDescription(offer);
      if (gen !== this.sessionGen || this.azureGuestPc !== pc) return;

      this.azureGuestLocalOfferSdp = offer.sdp || '';
      this.postGuestOfferSnapshot();

      // Re-send offer + accumulated ICE every 520ms while connecting so multi-worker Azure SWA always delivers it
      this.azureGuestOfferResendTimer = window.setInterval(() => {
        if (gen !== this.sessionGen || this.azureGuestTransport !== 'connecting') {
          if (this.azureGuestOfferResendTimer !== null) {
            clearInterval(this.azureGuestOfferResendTimer);
            this.azureGuestOfferResendTimer = null;
          }
          return;
        }
        this.postGuestOfferSnapshot();
      }, 520);
    } catch {
      this.activateAzureGuestRelay(gen, 'Direct WebRTC unavailable — using Azure HTTPS Relay...');
      return;
    }

    if (gen !== this.sessionGen) return;

    // Auto-fallback timer: if strict corporate firewall blocks UDP/ICE, switch seamlessly to HTTPS Relay!
    this.azureGuestFallbackTimer = window.setTimeout(() => {
      this.azureGuestFallbackTimer = null;
      if (gen === this.sessionGen && this.azureGuestTransport === 'connecting') {
        this.activateAzureGuestRelay(
          gen,
          'Firewall blocked direct WebRTC — switched to Azure HTTPS Relay'
        );
      }
    }, RTC_FALLBACK_TIMEOUT_MS);

    this.scheduleAzureGuestLoop(gen, 120);
  }

  private activateAzureGuestRelay(gen: number, statusMsg?: string): void {
    if (gen !== this.sessionGen || !this.azureSession || this.azureGuestTransport === 'relay') return;
    const sess = this.azureSession;

    this.closeAzureGuestRtcOnlyLocal();
    this.azureGuestTransport = 'relay';
    this.azureGuestLastSnapSeq = 0;
    this.azureGuestNextCtrlSeq = 1;
    this.azureGuestLastHostCtrlSeq = 0;
    this.azureGuestUnackedCtrl.length = 0;
    this.azureGuestLastHostHeardAt = performance.now();
    this.interpolator.setRenderDelay(105);

    if (statusMsg) {
      this.setStatus(statusMsg);
    }

    // Tell host to switch this peer to relay_host immediately
    void this.postAzureSignal({
      action: 'signal',
      roomCode: sess.roomCode,
      from: sess.peerId,
      to: sess.hostId,
      payload: { kind: 'use_relay' },
    });

    if (this.azureGuestProfile) {
      const hello: ClientControlMsg = {
        type: 'hello',
        name: this.azureGuestProfile.name,
        bodyIndex: this.azureGuestProfile.bodyIndex,
        paintIndex: this.azureGuestProfile.paintIndex,
        dodgeDeadzone: this.azureGuestProfile.dodgeDeadzone,
        steerSens: this.azureGuestProfile.steerSens,
        aerialSens: this.azureGuestProfile.aerialSens,
        cosmetics: this.azureGuestProfile.cosmetics,
        level: this.azureGuestProfile.level,
        tags: this.azureGuestProfile.tags,
        galaxyName: this.azureGuestProfile.galaxyName,
      };
      this.enqueueAzureGuestCtrl(JSON.stringify(hello), 'hello');
    }

    this.startPingLoop();
    this.scheduleAzureGuestLoop(gen, 20);
  }

  private scheduleAzureGuestLoop(gen: number, delayMs: number): void {
    if (gen !== this.sessionGen || !this.azureSession || this.azureSession.isHost) return;
    if (this.azureGuestPollTimer !== null) {
      clearTimeout(this.azureGuestPollTimer);
      this.azureGuestPollTimer = null;
    }
    this.azureGuestPollTimer = window.setTimeout(() => {
      this.azureGuestPollTimer = null;
      void this.runAzureGuestTick(gen);
    }, delayMs);
  }

  private wakeAzureGuestRelayLoop(): void {
    if (!this.azureSession || this.azureSession.isHost) return;
    if (this.azureGuestTransport !== 'relay' || this.azureGuestPollInFlight) return;
    this.scheduleAzureGuestLoop(this.sessionGen, 12);
  }

  private async runAzureGuestTick(gen: number): Promise<void> {
    if (gen !== this.sessionGen || !this.azureSession || this.azureSession.isHost) return;
    if (this.azureGuestPollInFlight) return;
    this.azureGuestPollInFlight = true;

    const t0 = performance.now();
    const sess = this.azureSession;

    try {
      if (this.azureGuestTransport === 'relay') {
        let inputB64: string | undefined;
        let inputSeq: number | undefined;
        if (this.azureGuestLatestInputPacket) {
          inputB64 = bytesToBase64(this.azureGuestLatestInputPacket);
          inputSeq = this.azureGuestInputSeq;
        }

        const resp = await this.postAzureSignal<{
          ok?: boolean;
          explicitClosed?: boolean;
          error?: string;
          hydrated?: boolean;
          hostSeenAgoMs?: number | null;
          snapB64?: string | null;
          snapSeq?: number;
          hostAck?: number;
          ctrl?: Array<{ seq?: number; raw: string } | string>;
        }>({
          action: 'relay_guest',
          roomCode: sess.roomCode,
          peerId: sess.peerId,
          hostId: sess.hostId,
          inputB64,
          inputSeq,
          ack: this.azureGuestLastHostCtrlSeq,
          ctrl: this.azureGuestUnackedCtrl.length > 0 ? this.azureGuestUnackedCtrl : undefined,
          lastSnapSeq: this.azureGuestLastSnapSeq,
        });

        if (gen !== this.sessionGen) return;

        // Only disconnect immediately when Host explicitly closed the room (tombstone)
        if (resp.data?.explicitClosed) {
          this.setStatus(resp.data.error || 'Host closed the room', true);
          this.disconnect();
          return;
        }

        if (resp.data?.ok) {
          const nowPerf = performance.now();
          let sawHostLife = false;

          if (typeof resp.data.hostSeenAgoMs === 'number' && resp.data.hostSeenAgoMs < 15000) {
            sawHostLife = true;
          }

          if (typeof resp.data.hostAck === 'number' && resp.data.hostAck > 0) {
            const prevLen = this.azureGuestUnackedCtrl.length;
            this.azureGuestUnackedCtrl = this.azureGuestUnackedCtrl.filter((m) => m.seq > resp.data!.hostAck!);
            if (this.azureGuestUnackedCtrl.length < prevLen) sawHostLife = true;
          }

          if (
            typeof resp.data.snapSeq === 'number' &&
            resp.data.snapSeq > this.azureGuestLastSnapSeq &&
            typeof resp.data.snapB64 === 'string' &&
            resp.data.snapB64.length > 0
          ) {
            this.azureGuestLastSnapSeq = resp.data.snapSeq;
            sawHostLife = true;
            const bin = base64ToUint8Array(resp.data.snapB64);
            if (bin) {
              const snap = decodeSnapshotPacket(bin);
              if (snap) {
                this.interpolator.push(snap);
                this.lastRemoteSnapMeta = snap;
              }
            }
          }

          if (Array.isArray(resp.data.ctrl) && resp.data.ctrl.length > 0) {
            const normalized: Array<{ seq: number; raw: string }> = [];
            for (const entry of resp.data.ctrl) {
              if (typeof entry === 'string') {
                normalized.push({ seq: 0, raw: entry });
              } else if (entry && typeof entry.raw === 'string') {
                normalized.push({ seq: typeof entry.seq === 'number' ? entry.seq : 0, raw: entry.raw });
              }
            }
            normalized.sort((a, b) => a.seq - b.seq);
            for (const item of normalized) {
              if (item.seq > 0) {
                if (item.seq <= this.azureGuestLastHostCtrlSeq) continue;
                this.azureGuestLastHostCtrlSeq = item.seq;
              }
              sawHostLife = true;
              try {
                const msg = JSON.parse(item.raw) as ServerControlMsg;
                this.handleServerControlMsg(msg);
              } catch {
                // ignore
              }
            }
          }

          if (sawHostLife) {
            this.azureGuestLastHostHeardAt = nowPerf;
          } else if (nowPerf - this.azureGuestLastHostHeardAt > AZURE_DEAD_TIMEOUT_MS) {
            this.setStatus('Lost connection to host', true);
            this.disconnect();
            return;
          }
        }
      } else if (this.azureGuestTransport === 'connecting' || this.azureGuestTransport === 'rtc') {
        const resp = await this.postAzureSignal<{
          ok?: boolean;
          explicitClosed?: boolean;
          error?: string;
          messages?: Array<{ type: string; from: string; payload?: Record<string, unknown> }>;
        }>({
          action: 'poll',
          roomCode: sess.roomCode,
          peerId: sess.peerId,
        });

        if (gen !== this.sessionGen) return;

        if (resp.data?.explicitClosed && this.azureGuestTransport === 'connecting') {
          this.setStatus(resp.data.error || 'Host closed the room', true);
          this.disconnect();
          return;
        }

        if (resp.data?.ok && Array.isArray(resp.data.messages)) {
          for (const msg of resp.data.messages) {
            if (gen !== this.sessionGen) return;
            if (msg.type !== 'signal' || !msg.payload) continue;
            const kind = String(msg.payload.kind || '');

            if (kind === 'use_relay') {
              this.activateAzureGuestRelay(
                gen,
                `Connected to ${sess.roomCode} (Azure HTTPS Relay)`
              );
              return;
            }

            if (kind === 'answer' && this.azureGuestPc) {
              const bundledIce: RTCIceCandidateInit[] = Array.isArray(msg.payload.ice)
                ? (msg.payload.ice as RTCIceCandidateInit[])
                : [];
              if (!this.azureGuestPc.remoteDescription) {
                try {
                  await this.azureGuestPc.setRemoteDescription({
                    type: 'answer',
                    sdp: String(msg.payload.sdp || ''),
                  });
                  if (gen !== this.sessionGen || !this.azureGuestPc) return;
                  for (const c of this.azureGuestPendingIce.splice(0, this.azureGuestPendingIce.length)) {
                    this.azureGuestPc.addIceCandidate(c).catch(() => {});
                  }
                  for (const c of bundledIce) {
                    this.azureGuestPc.addIceCandidate(c).catch(() => {});
                  }
                } catch {
                  this.activateAzureGuestRelay(gen, 'Direct WebRTC failed — switched to Azure HTTPS Relay');
                  return;
                }
              } else {
                for (const c of bundledIce) {
                  this.azureGuestPc.addIceCandidate(c).catch(() => {});
                }
              }
            } else if ((kind === 'ice' || kind === 'ice_batch') && this.azureGuestPc) {
              const list: RTCIceCandidateInit[] =
                kind === 'ice_batch' && Array.isArray(msg.payload.candidates)
                  ? (msg.payload.candidates as RTCIceCandidateInit[])
                  : msg.payload.candidate
                  ? [msg.payload.candidate as RTCIceCandidateInit]
                  : [];
              for (const c of list) {
                if (this.azureGuestPc.remoteDescription) {
                  this.azureGuestPc.addIceCandidate(c).catch(() => {});
                } else {
                  this.azureGuestPendingIce.push(c);
                }
              }
            }
          }
        }
      }
    } finally {
      this.azureGuestPollInFlight = false;
    }

    if (gen !== this.sessionGen || !this.azureSession) return;

    const elapsed = performance.now() - t0;
    if (this.azureGuestTransport === 'relay') {
      if (this.azureGuestUnackedCtrl.length > 0) {
        this.scheduleAzureGuestLoop(gen, Math.max(25, 55 - elapsed));
      } else {
        const inLobby = !this.roomState || this.roomState.phase === 'lobby' || this.roomState.phase === 'post_match';
        const target = inLobby ? 220 : RELAY_TICK_MS;
        this.scheduleAzureGuestLoop(gen, Math.max(15, target - elapsed));
      }
    } else if (this.azureGuestTransport === 'connecting') {
      this.scheduleAzureGuestLoop(gen, 150);
    } else if (this.azureGuestTransport === 'rtc' && this.azureGuestStopPollTimer !== null) {
      // Keep polling briefly while trailing ICE candidates arrive, then stop cleanly
      this.scheduleAzureGuestLoop(gen, 280);
    }
  }

  // =========================================================================
  // 2. LEGACY PEERJS P2P FALLBACK (Only used when /api/signal is unavailable)
  // =========================================================================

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

  async createP2PRoom(
    format: MatchFormat,
    profile: LocalPlayerProfile,
    signalingUrl?: string,
    gameMode: GameModeId = 'soccar'
  ): Promise<void> {
    this.teardownConnections();
    const gen = this.sessionGen;
    const code = generateRoomCode();
    const peerId = `${PEER_PREFIX}${code}`;
    this.mode = 'p2p_host';
    this.pingMs = 0;
    this.setStatus(`Creating P2P room ${code}...`);

    let PeerCtor: typeof Peer;
    try {
      const mod = await import('peerjs');
      PeerCtor = mod.default;
    } catch (err) {
      if (gen !== this.sessionGen) return;
      this.mode = 'offline';
      this.setStatus(`P2P unavailable: ${(err as Error).message}`, true);
      return;
    }
    if (gen !== this.sessionGen) return;

    const peer = new PeerCtor(peerId, this.buildPeerOptions(signalingUrl));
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
        onChatMessage: (msg) => {
          this.broadcastP2PJson(msg);
          this.cb.onChatMessage?.(msg);
        },
      });
      engine.setFormat(format);
      engine.setGameMode(gameMode);
      engine.addPlayer(
        id,
        sanitizePlayerName(profile.name),
        profile.bodyIndex,
        profile.paintIndex,
        profile.dodgeDeadzone,
        profile.steerSens,
        profile.aerialSens,
        true,
        {
          cosmetics: profile.cosmetics,
          level: profile.level,
          tags: profile.tags,
          galaxyName: profile.galaxyName,
        }
      );
      this.hostEngine = engine;
      if (this.localMap) engine.setMap(this.localMap.theme, this.localMap.tod);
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

  async joinP2PRoom(roomCodeRaw: string, profile: LocalPlayerProfile, signalingUrl?: string): Promise<void> {
    this.teardownConnections();
    const gen = this.sessionGen;
    const code = roomCodeRaw.replace(/[^a-zA-Z0-9]/g, '').toUpperCase().slice(0, 8);
    if (!code) {
      this.setStatus('Enter a valid room code', true);
      return;
    }

    this.mode = 'p2p_guest';
    this.interpolator.reset();
    this.interpolator.setRenderDelay(28);
    this.setStatus(`Connecting to P2P room ${code}...`);

    let PeerCtor: typeof Peer;
    try {
      const mod = await import('peerjs');
      PeerCtor = mod.default;
    } catch (err) {
      if (gen !== this.sessionGen) return;
      this.mode = 'offline';
      this.setStatus(`P2P unavailable: ${(err as Error).message}`, true);
      return;
    }
    if (gen !== this.sessionGen) return;

    const peer = new PeerCtor(this.buildPeerOptions(signalingUrl));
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
          cosmetics: profile.cosmetics,
          level: profile.level,
          tags: profile.tags,
          galaxyName: profile.galaxyName,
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
        false,
        {
          cosmetics: msg.cosmetics,
          level: msg.level,
          tags: msg.tags,
          galaxyName: msg.galaxyName,
        }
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
    } else if (msg.type === 'chat') {
      engine.handleChat(remoteId, msg.text, msg.isQuick);
    } else if (msg.type === 'skip_replay') {
      engine.voteSkipReplay(remoteId);
    } else if (msg.type === 'ping') {
      conn.send(JSON.stringify({ type: 'pong', ts: msg.ts } satisfies ServerControlMsg));
    }
  }

  private broadcastP2PRoomState(): void {
    if (!this.hostEngine) return;
    const hostState = this.hostEngine.buildRoomStateFor(this.hostEngine.hostId);
    if (this.azureSession) {
      hostState.transport = this.transportKind ?? 'azure_rtc';
    }
    this.roomState = hostState;
    this.cb.onRoomState(this.roomState);

    // 1. Azure guests (direct WebRTC or HTTPS Relay)
    let queuedRelay = false;
    for (const [peerId, g] of this.azureGuests) {
      const stateForPeer = this.hostEngine.buildRoomStateFor(peerId);
      stateForPeer.transport = g.transport === 'relay' ? 'azure_relay' : 'azure_rtc';
      const raw = JSON.stringify(stateForPeer);
      if (g.transport === 'rtc' && g.ctrl && g.ctrl.readyState === 'open') {
        try { g.ctrl.send(raw); } catch { /* ignore */ }
      } else if (g.transport === 'relay') {
        this.enqueueAzureHostCtrl(g, raw, 'room_state');
        queuedRelay = true;
      }
    }
    if (queuedRelay) this.wakeAzureHostLoop();

    // 2. Legacy PeerJS guests
    for (const [peerId, ch] of this.guestChannels) {
      if (ch.ctrl && ch.ctrl.open) {
        const stateForPeer = this.hostEngine.buildRoomStateFor(peerId);
        ch.ctrl.send(JSON.stringify(stateForPeer));
      }
    }
  }

  private broadcastP2PJson(msg: ServerControlMsg): void {
    const raw = JSON.stringify(msg);

    let hasRelay = false;
    for (const g of this.azureGuests.values()) {
      if (g.transport === 'rtc' && g.ctrl && g.ctrl.readyState === 'open') {
        try { g.ctrl.send(raw); } catch { /* ignore */ }
      } else if (g.transport === 'relay') {
        this.enqueueAzureHostCtrl(g, raw);
        hasRelay = true;
      }
    }
    if (hasRelay) {
      this.wakeAzureHostLoop();
    }

    for (const ch of this.guestChannels.values()) {
      if (ch.ctrl && ch.ctrl.open) ch.ctrl.send(raw);
    }
  }

  private broadcastP2PSnapshot(buf: ArrayBuffer): void {
    this.azureHostLatestSnapPacket = buf;
    this.azureHostSnapSeq++;

    for (const g of this.azureGuests.values()) {
      if (g.transport !== 'rtc') continue;
      if (g.fast && g.fast.readyState === 'open') {
        if (g.fast.bufferedAmount < 32768) {
          try { g.fast.send(buf); } catch { /* ignore */ }
        }
      } else if (g.ctrl && g.ctrl.readyState === 'open') {
        if (g.ctrl.bufferedAmount < 32768) {
          try { g.ctrl.send(buf); } catch { /* ignore */ }
        }
      }
    }

    for (const ch of this.guestChannels.values()) {
      if (ch.fast && ch.fast.open) {
        ch.fast.send(buf);
      } else if (ch.ctrl && ch.ctrl.open) {
        ch.ctrl.send(buf);
      }
    }
  }

  // =========================================================================
  // 3. DEDICATED AUTHORITATIVE SERVER (WebSocket — Quick Match & Custom Rooms)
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
    this.interpolator.setRenderDelay(28);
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
      this.setStatus('Connected to Dedicated 120Hz Server');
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

  connectWsCreateRoom(
    wsUrl: string,
    format: MatchFormat,
    profile: LocalPlayerProfile,
    gameMode: GameModeId = 'soccar'
  ): void {
    this.openWebSocket(wsUrl, () => ({
      type: 'create_room',
      format,
      gameMode,
      mapTheme: this.localMap?.theme,
      timeOfDay: this.localMap?.tod,
      name: sanitizePlayerName(profile.name),
      bodyIndex: profile.bodyIndex,
      paintIndex: profile.paintIndex,
      dodgeDeadzone: profile.dodgeDeadzone,
      steerSens: profile.steerSens,
      aerialSens: profile.aerialSens,
      cosmetics: profile.cosmetics,
      level: profile.level,
      tags: profile.tags,
      galaxyName: profile.galaxyName,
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
      cosmetics: profile.cosmetics,
      level: profile.level,
      tags: profile.tags,
      galaxyName: profile.galaxyName,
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
      cosmetics: profile.cosmetics,
      level: profile.level,
      tags: profile.tags,
      galaxyName: profile.galaxyName,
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
      const label =
        msg.transport === 'ws'
          ? `Dedicated 120Hz Room ${msg.roomCode} (${msg.format})`
          : msg.transport === 'azure_relay'
          ? `Azure HTTPS Relay Room ${msg.roomCode} (${msg.format})`
          : msg.transport === 'azure_rtc'
          ? `Azure WebRTC Room ${msg.roomCode} (${msg.format})`
          : `P2P Room ${msg.roomCode} (${msg.format})`;
      this.setStatus(label);
    } else if (msg.type === 'queue_status') {
      this.queueStatus = msg;
      this.cb.onQueueStatus(msg);
      this.setStatus(`Searching ${msg.format} Quick Match (${msg.waiting}/${msg.needed})...`);
    } else if (msg.type === 'goal_event') {
      this.cb.onGoalEvent(msg);
    } else if (msg.type === 'demo_event') {
      this.cb.onDemoEvent(msg);
    } else if (msg.type === 'chat') {
      this.cb.onChatMessage?.(msg);
    } else if (msg.type === 'pong') {
      this.pingMs = Math.max(1, Math.round(performance.now() - msg.ts));
    } else if (msg.type === 'error') {
      this.setStatus(msg.message, true);
    } else if (msg.type === 'kicked') {
      this.disconnect();
      this.setStatus(msg.message, true);
      this.cb.onKicked?.(msg.message);
    }
  }

  // =========================================================================
  // 4. SHARED ROOM ACTIONS & PER-FRAME SIMULATION / NETWORK LOOP
  // =========================================================================

  private sendClientControl(msg: ClientControlMsg): void {
    const raw = JSON.stringify(msg);
    if (this.mode === 'p2p_guest') {
      if (this.azureSession) {
        if (this.azureGuestTransport === 'rtc' && this.azureGuestCtrl?.readyState === 'open') {
          try { this.azureGuestCtrl.send(raw); } catch { /* ignore */ }
        } else if (this.azureGuestTransport === 'relay') {
          const coalesce = msg.type === 'ping' || msg.type === 'update_profile' ? msg.type : undefined;
          this.enqueueAzureGuestCtrl(raw, coalesce);
          this.wakeAzureGuestRelayLoop();
        }
      } else if (this.hostCtrlConn?.open) {
        this.hostCtrlConn.send(raw);
      }
    } else if (this.mode === 'ws_client' && this.ws?.readyState === WebSocket.OPEN) {
      this.ws.send(raw);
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

  private localMap: { theme: MapLightingTheme; tod: TimeOfDay } | null = null;

  /** Our map choice: when hosting, everyone in the room plays on it. */
  setLocalMap(theme: MapLightingTheme, tod: TimeOfDay): void {
    this.localMap = { theme, tod };
    if (this.hostEngine) this.hostEngine.setMap(theme, tod);
    else if (this.isHost && this.mode === 'ws_client') this.sendClientControl({ type: 'set_map', mapTheme: theme, timeOfDay: tod });
  }

  setGameMode(gameMode: GameModeId): void {
    if (this.mode === 'p2p_host' && this.hostEngine) {
      this.hostEngine.setGameMode(gameMode);
    } else if (this.isHost) {
      this.sendClientControl({ type: 'set_mode', gameMode });
    }
  }

  sendChat(text: string, isQuick = false): void {
    const cleaned = text.trim().slice(0, 120);
    if (!cleaned || !this.isOnline) return;
    if (this.mode === 'p2p_host' && this.hostEngine) {
      this.hostEngine.handleChat(this.hostEngine.hostId, cleaned, isQuick);
    } else {
      this.sendClientControl({ type: 'chat', text: cleaned, isQuick });
    }
  }

  skipGoalReplay(): void {
    if (!this.isOnline) return;
    if (this.mode === 'p2p_host' && this.hostEngine) {
      this.hostEngine.voteSkipReplay(this.hostEngine.hostId);
    } else {
      this.sendClientControl({ type: 'skip_replay' });
    }
  }

  startMatch(): void {
    if (this.mode === 'p2p_host' && this.hostEngine) {
      this.hostEngine.startMatch();
    } else if (this.isHost) {
      this.sendClientControl({ type: 'start_match' });
    }
  }

  /**
   * Starts an offline match against bots. Reuses the authoritative match host (kickoff countdown,
   * scoring, goal replays, overtime, post-match) with no network transport.
   */
  startBotMatch(
    format: MatchFormat,
    gameMode: GameModeId,
    profile: LocalPlayerProfile,
    difficulty: BotDifficulty,
    loadoutCode?: string,
    boss = false
  ): void {
    this.teardownConnections();
    this.mode = 'p2p_host';
    this.isBotMatch = true;
    const localId = 'local-player';
    const engine = new MatchHostEngine(this.sim, 'BOTS', 'p2p', localId, {
      onRoomStateChanged: () => this.broadcastP2PRoomState(),
      onGoalEvent: (ev) => this.cb.onGoalEvent(ev),
      onDemoEvent: (ev) => this.cb.onDemoEvent(ev),
      onChatMessage: (msg) => this.cb.onChatMessage?.(msg),
    });
    engine.setFormat(format);
    engine.setGameMode(gameMode);
    engine.addPlayer(
      localId,
      sanitizePlayerName(profile.name),
      profile.bodyIndex,
      profile.paintIndex,
      profile.dodgeDeadzone,
      profile.steerSens,
      profile.aerialSens,
      true,
      {
        cosmetics: loadoutCode ?? profile.cosmetics,
        level: profile.level,
        tags: profile.tags,
        galaxyName: profile.galaxyName,
      }
    );
    const perTeam = FORMAT_MAX_PER_TEAM[format] ?? 1;
    const names = [...BOT_NAMES].sort(() => Math.random() - 0.5);
    // RuofanGPT boss: joins first so it is the first bot on the other team (bots fill the shorter team)
    if (boss) engine.addPlayer('bot-boss', 'RuofanGPT', BOSS_BODY_INDEX, 1);
    for (let i = boss ? 1 : 0; i < perTeam * 2 - 1; i++) {
      engine.addPlayer(`bot-${i}`, names[i % names.length], [0, 1, 2, 3, 4, 5, 6][Math.floor(Math.random() * 7)], 1);
    }
    this.hostEngine = engine;
    if (this.localMap) engine.setMap(this.localMap.theme, this.localMap.tod);
    engine.startMatch();
    this.botDifficulty = difficulty;
    this.botBrains = [];
    this.syncBotBrains();
    this.botKickoffT = 0;
    this.broadcastP2PRoomState();
    this.setStatus(`Offline ${format} vs bots (${difficulty})`);
  }

  /** Feed every bot a fresh view of the world and apply its controls (called before each host step). */
  private botDifficulty: BotDifficulty = 'pro';

  /** Keep one brain per bot player (bots come and go as people join/leave mid-match). */
  private syncBotBrains(): void {
    const engine = this.hostEngine;
    if (!engine) {
      this.botBrains = [];
      return;
    }
    const bots = engine.players.filter((p) => p.id.startsWith('bot-') && p.slot >= 0);
    const keep: BotBrain[] = [];
    for (const p of bots) {
      const existing = this.botBrains.find((b) => b.slot === p.slot && b.team === p.team);
      const brain = existing ?? new BotBrain(p.slot, p.team, this.botDifficulty);
      brain.setHunter(isBossId(p.id));
      keep.push(brain);
    }
    this.botBrains = keep;
  }

  /** Room host only: change the score, players or settings, in the lobby or mid-match. */
  hostAdmin(cmd: HostAdminCommand): void {
    if (this.mode === 'p2p_host' && this.hostEngine) {
      if (cmd.action === 'kick') this.dropGuest(cmd.playerId, 'The host removed you from the room.');
      this.hostEngine.hostAdmin(cmd);
      this.syncBotBrains();
    } else if (this.isHost) {
      this.sendClientControl({ type: 'host_admin', cmd });
    }
  }

  /** Tell a guest they were removed, then close their connection (host side). */
  private dropGuest(peerId: string, message: string): void {
    const raw = JSON.stringify({ type: 'kicked', message } satisfies ServerControlMsg);
    if (this.azureGuests.has(peerId)) {
      this.sendToAzureGuest(peerId, raw);
      window.setTimeout(() => this.removeAzureGuest(peerId), 400);
    }
    const ch = this.guestChannels.get(peerId);
    if (ch) {
      try { ch.ctrl?.send(raw); } catch { /* ignore */ }
      window.setTimeout(() => {
        try { ch.ctrl?.close(); ch.fast?.close(); } catch { /* ignore */ }
        this.guestChannels.delete(peerId);
      }, 400);
    }
  }

  setFillWithBots(v: boolean): void {
    if (this.mode === 'p2p_host' && this.hostEngine) this.hostEngine.setFillWithBots(v);
  }

  private driveBots(realDt: number): void {
    const engine = this.hostEngine;
    if (!engine) return;
    this.syncBotBrains();
    if (this.botBrains.length === 0) return;
    const phase = engine.phase;
    if (phase === 'countdown' && this.botPrevPhase !== 'countdown') {
      this.botKickoffT = 0;
      for (const b of this.botBrains) b.reset();
    }
    this.botPrevPhase = phase;
    if (phase === 'playing') this.botKickoffT += realDt;
    const st = this.sim.state;
    const w = this.botWorld;
    w.ballPosRL = st.ballPosRL;
    w.ballVelRL = st.ballVelRL;
    w.cars = st.cars.slice(0, st.carCount);
    w.isKickoff = phase === 'countdown' || this.botKickoffT < 2.2;
    w.gameMode = engine.gameMode;
    w.hsTargetDir = st.hsTargetDir;
    w.hsTargetSpeed = st.hsTargetSpeed;
    w.humanSlots = engine.players.filter((p) => !p.id.startsWith('bot-') && p.slot >= 0).map((p) => p.slot);
    for (const brain of this.botBrains) {
      const c = brain.update(w, Math.max(realDt, 1 / 240));
      const p = engine.players.find((x) => x.slot === brain.slot);
      if (!p) continue;
      engine.applyPlayerInput(p.id, {
        seq: 0,
        throttle: c.throttle,
        steer: c.steer,
        pitch: c.pitch,
        yaw: c.yaw,
        roll: c.roll,
        jump: c.jump,
        boost: c.boost,
        handbrake: c.handbrake,
        airPitchSafety: false,
      });
    }
  }

  /** Difficulty of the bots in the current offline match */
  get currentBotDifficulty(): BotDifficulty {
    return this.botDifficulty;
  }

  setBotDifficulty(d: BotDifficulty): void {
    this.botDifficulty = d;
    for (const b of this.botBrains) b.setDifficulty(d);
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
   * Called each frame for Host: advances authoritative 120Hz RocketSim match and
   * broadcasts compact 60Hz binary snapshots to all connected guests (WebRTC / HTTPS Relay / PeerJS).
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
    this.driveBots(realDt > 0 ? realDt : steps / 120);
    this.hostEngine.stepFixedTicks(steps, realDt);

    const hasGuests = this.azureGuests.size > 0 || this.guestChannels.size > 0;
    if (hasGuests && nowMs - this.lastSnapBroadcastAt >= 16.0) {
      this.lastSnapBroadcastAt = nowMs;
      const snap = this.hostEngine.buildWorldSnapshot();
      const packet = encodeSnapshotPacket(snap);
      this.broadcastP2PSnapshot(packet);
    }
  }

  /**
   * Called each frame for Guests (Azure WebRTC, Azure HTTPS Relay, PeerJS, Dedicated WS):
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

    const digitalChanged = digitalMask !== this.lastDigitalMask;
    // 125 Hz input stream (12-byte packets) - halves worst-case input delay vs 60 Hz
    const shouldSend = digitalChanged || nowMs - this.lastInputSentAt >= 8.0;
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
        if (this.azureSession) {
          if (this.azureGuestTransport === 'rtc') {
            if (this.azureGuestFast?.readyState === 'open') {
              try { this.azureGuestFast.send(packet); } catch { /* ignore */ }
            } else if (this.azureGuestCtrl?.readyState === 'open') {
              try { this.azureGuestCtrl.send(packet); } catch { /* ignore */ }
            }
          } else if (this.azureGuestTransport === 'relay') {
            this.azureGuestLatestInputPacket = packet;
            this.azureGuestInputSeq++;
            if (digitalChanged) this.wakeAzureGuestRelayLoop();
          }
        } else {
          if (this.hostFastConn?.open) this.hostFastConn.send(packet);
          else if (this.hostCtrlConn?.open) this.hostCtrlConn.send(packet);
        }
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
    this.sessionGen++;
    this.isBotMatch = false;
    this.botBrains = [];
    this.stopPingLoop();

    for (const tid of this.azureHostWarmTimers.splice(0, this.azureHostWarmTimers.length)) {
      clearTimeout(tid);
    }

    // Notify Azure signaling server cleanly so room/peer disappears across workers immediately
    if (this.azureSession) {
      const old = this.azureSession;
      this.azureSession = null;
      const leaveBody = {
        action: 'leave',
        roomCode: old.roomCode,
        peerId: old.peerId,
        hostToken: old.hostToken,
      };
      void this.postAzureSignal(leaveBody, true);
      if (old.isHost && old.hostToken) {
        // Staggered tombstones ensure all warm Azure Functions workers mark this room closed
        for (const delay of [65, 160]) {
          window.setTimeout(() => {
            void this.postAzureSignal(leaveBody, true);
          }, delay);
        }
      }
    }

    if (this.azureHostLoopTimer !== null) {
      clearTimeout(this.azureHostLoopTimer);
      this.azureHostLoopTimer = null;
    }
    this.azureHostLoopInFlight = false;
    this.azureHostLatestSnapPacket = null;
    this.azureHostSnapSeq = 0;

    for (const g of this.azureGuests.values()) {
      this.closeAzureGuestRtcOnly(g);
    }
    this.azureGuests.clear();

    if (this.azureGuestPollTimer !== null) {
      clearTimeout(this.azureGuestPollTimer);
      this.azureGuestPollTimer = null;
    }
    this.azureGuestPollInFlight = false;
    this.closeAzureGuestRtcOnlyLocal();
    this.azureGuestTransport = 'none';
    this.azureGuestProfile = null;
    this.azureGuestNextCtrlSeq = 1;
    this.azureGuestUnackedCtrl.length = 0;
    this.azureGuestLastHostCtrlSeq = 0;
    this.azureGuestLatestInputPacket = null;
    this.azureGuestInputSeq = 0;
    this.azureGuestLastSnapSeq = 0;
    this.azureGuestLastHostHeardAt = 0;

    // Legacy PeerJS cleanup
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
    this.interpolator.setRenderDelay(28);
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
