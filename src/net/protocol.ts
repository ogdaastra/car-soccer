// Shared Binary & JSON Multiplayer Wire Protocol (Zero DOM / Three.js dependencies)
// Used identically by Browser P2P Host/Guest AND Dedicated Node.js Authoritative Server.

import { GameModeId, MapLightingTheme, gameModeToInt, intToGameMode } from '../physics/constants';
import type { TimeOfDay } from '../render/graphicsSettings';

const MAP_THEMES: readonly MapLightingTheme[] = ['day', 'night', 'neon', 'snow'];
const TODS: readonly TimeOfDay[] = ['dawn', 'day', 'sunset', 'night'];
export function sanitizeMapTheme(v: unknown): MapLightingTheme | undefined {
  return MAP_THEMES.includes(v as MapLightingTheme) ? (v as MapLightingTheme) : undefined;
}
export function sanitizeTimeOfDay(v: unknown): TimeOfDay | undefined {
  return TODS.includes(v as TimeOfDay) ? (v as TimeOfDay) : undefined;
}

export type MatchFormat = '1v1' | '2v2' | '3v3' | '4v4';
export type MatchPhase = 'lobby' | 'countdown' | 'playing' | 'goal_scored' | 'goal_replay' | 'post_match';
export type NetTransportKind = 'azure_rtc' | 'azure_relay' | 'p2p' | 'ws';

export interface AzurePublicRoom {
  roomCode: string;
  hostName: string;
  format: MatchFormat;
  gameMode?: GameModeId;
  phase: MatchPhase;
  playerCount: number;
  maxPlayers: number;
  ageSec: number;
}

export const PHASE_TO_ID: Record<MatchPhase, number> = {
  lobby: 0,
  countdown: 1,
  playing: 2,
  goal_scored: 3,
  post_match: 4,
  goal_replay: 5,
};

export const ID_TO_PHASE: readonly MatchPhase[] = [
  'lobby',
  'countdown',
  'playing',
  'goal_scored',
  'post_match',
  'goal_replay',
];

export const FORMAT_MAX_PER_TEAM: Record<MatchFormat, number> = {
  '1v1': 1,
  '2v2': 2,
  '3v3': 3,
  '4v4': 4,
};

export const BIN_TYPE_INPUT = 0x01;
export const BIN_TYPE_SNAPSHOT = 0x02;

import type { PlayerTagId } from '../account/tags';

export const VALID_PLAYER_TAGS: readonly PlayerTagId[] = ['dev', 'beta', 'contributor'];

export function sanitizePlayerLevel(v: unknown): number | undefined {
  if (v === undefined || v === null) return undefined;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return undefined;
  return Math.max(0, Math.min(999, n));
}

export function sanitizePlayerTags(v: unknown): PlayerTagId[] | undefined {
  if (!Array.isArray(v)) return undefined;
  const set = new Set<PlayerTagId>();
  for (const x of v) {
    if (x === 'dev' || x === 'beta' || x === 'contributor') set.add(x);
  }
  const out = VALID_PLAYER_TAGS.filter((t) => set.has(t));
  return out.length ? out : undefined;
}

export interface PlayerInfo {
  id: string;
  name: string;
  team: 0 | 1; // 0 = Blue, 1 = Orange
  slot: number; // -1 if unassigned, 0..5 during match
  bodyIndex: number;
  paintIndex: number;
  /** Encoded cosmetic loadout (see cosmetics/catalog encodeLoadout); optional for older clients */
  cosmetics?: string;
  /** Player progression level (0..999); omitted for bots and older clients */
  level?: number;
  /** Active scoreboard tags (DEV / BETA / CONTRIBUTOR) */
  tags?: PlayerTagId[];
  /** Verified `ogdaastra` galaxy scoreboard name */
  galaxyName?: boolean;
  isHost: boolean;
  goals: number;
  /** Match stats (optional: older hosts don't send them) */
  shots?: number;
  saves?: number;
  epicSaves?: number;
  touches?: number;
  score?: number;
  demos: number;
  pingMs: number;
}

export interface RoomStatePayload {
  type: 'room_state';
  /** Host fills empty spots with bots (P2P/Azure rooms) */
  fillWithBots?: boolean;
  roomCode: string;
  transport: NetTransportKind;
  format: MatchFormat;
  gameMode: GameModeId;
  /** the host's map, so everyone in the match sees the same arena */
  mapTheme?: MapLightingTheme;
  timeOfDay?: TimeOfDay;
  phase: MatchPhase;
  hostId: string;
  yourId: string;
  yourSlot: number;
  players: PlayerInfo[];
  blueScore: number;
  orangeScore: number;
  overtime: boolean;
  matchDurationSec: number;
  winnerTeam: -1 | 0 | 1;
  lastScorerName: string;
  lastScorerTeam: -1 | 0 | 1;
  isOwnGoal: boolean;
  replaySkipCount?: number;
  replaySkipNeeded?: number;
}

export interface GoalEventPayload {
  type: 'goal_event';
  scoredOnTeam: 0 | 1; // 0 = Blue net, 1 = Orange net
  scoringTeam: 0 | 1;  // 0 = Blue scored, 1 = Orange scored
  scorerName: string;
  scorerSlot?: number;
  isOwnGoal: boolean;
  speedKmh: number;
  blueScore: number;
  orangeScore: number;
  overtime: boolean;
}

export interface DemoEventPayload {
  type: 'demo_event';
  victimSlot: number;
  attackerSlot: number;
  victimName: string;
  attackerName: string;
  victimTeam: 0 | 1;
  posRL: [number, number, number];
}

export interface ChatMessagePayload {
  type: 'chat';
  id: string;
  senderId: string;
  senderName: string;
  senderTeam: 0 | 1 | -1; // -1 = system
  text: string;
  isQuick: boolean;
  ts: number;
}

export interface QueueStatusPayload {
  type: 'queue_status';
  format: MatchFormat;
  waiting: number;
  needed: number;
}

/** What the room's host can change at any time, from the lobby or mid-match */
export type HostAdminCommand =
  | { action: 'score'; team: 0 | 1; delta: 1 | -1 }
  | { action: 'kick'; playerId: string }
  | { action: 'move'; playerId: string; team: 0 | 1 }
  | { action: 'add_bot'; team: 0 | 1 }
  | { action: 'length'; seconds: number }
  | { action: 'reset_kickoff' }
  | { action: 'end_match' };

export type ClientControlMsg =
  | { type: 'host_admin'; cmd: HostAdminCommand }
  | {
      type: 'hello';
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
  | { type: 'update_profile'; name?: string; bodyIndex?: number; paintIndex?: number; dodgeDeadzone?: number; steerSens?: number; aerialSens?: number; cosmetics?: string; level?: number; tags?: PlayerTagId[]; galaxyName?: boolean }
  | { type: 'switch_team'; team: 0 | 1 }
  | { type: 'set_format'; format: MatchFormat }
  | { type: 'set_mode'; gameMode: GameModeId }
  | { type: 'set_map'; mapTheme: MapLightingTheme; timeOfDay?: TimeOfDay }
  | { type: 'start_match' }
  | { type: 'rematch' }
  | { type: 'return_lobby' }
  | { type: 'skip_replay' }
  | { type: 'chat'; text: string; isQuick?: boolean }
  | { type: 'create_room'; format: MatchFormat; gameMode?: GameModeId; mapTheme?: MapLightingTheme; timeOfDay?: TimeOfDay; name: string; bodyIndex: number; paintIndex: number; dodgeDeadzone: number; steerSens: number; aerialSens: number; cosmetics?: string; level?: number; tags?: PlayerTagId[]; galaxyName?: boolean }
  | { type: 'join_room'; roomCode: string; name: string; bodyIndex: number; paintIndex: number; dodgeDeadzone: number; steerSens: number; aerialSens: number; cosmetics?: string; level?: number; tags?: PlayerTagId[]; galaxyName?: boolean }
  | { type: 'quick_match'; format: MatchFormat; name: string; bodyIndex: number; paintIndex: number; dodgeDeadzone: number; steerSens: number; aerialSens: number; cosmetics?: string; level?: number; tags?: PlayerTagId[]; galaxyName?: boolean }
  | { type: 'cancel_queue' }
  | { type: 'ping'; ts: number };

export type ServerControlMsg =
  | RoomStatePayload
  | GoalEventPayload
  | DemoEventPayload
  | ChatMessagePayload
  | QueueStatusPayload
  | { type: 'pong'; ts: number }
  | { type: 'error'; message: string }
  | { type: 'kicked'; message: string };

export interface NetInputSample {
  seq: number;
  throttle: number;
  steer: number;
  pitch: number;
  yaw: number;
  roll: number;
  jump: boolean;
  boost: boolean;
  handbrake: boolean;
  airPitchSafety: boolean;
}

export interface NetCarFrame {
  slot: number;
  team: 0 | 1;
  bodyIndex: number;
  paintIndex: number;
  flags: number;
  boost: number;
  demoRespawnTimer: number;
  pos: [number, number, number];
  vel: [number, number, number];
  angVel: [number, number, number];
  quat: [number, number, number, number]; // [x, y, z, w] of RL RotMat
  forwardSpeedUU: number;
  wheelSusp: [number, number, number, number];
  wheelSteerFront: [number, number];
  handbrakeVal: number;
  hasFlipOrJump: boolean;
  hasFlipReset: boolean;
}

export interface NetWorldSnapshot {
  tick: number;
  phase: MatchPhase;
  gameMode: GameModeId;
  matchTimeSec: number;
  countdownSec: number;
  overtime: boolean;
  blueScore: number;
  orangeScore: number;
  goalScoredTeam: number;
  goalSpeedKmh: number;
  postGoalTicks: number;
  postGoalTimeDilation: number;
  ballExploded: boolean;
  goalExplosionActive: boolean;
  goalExplosionOriginRL: [number, number, number];
  goalExplosionRadius: number;
  lastBallHitTick: number;
  lastBallHitExtraVel: [number, number, number];
  ballPos: [number, number, number];
  ballVel: [number, number, number];
  ballAngVel: [number, number, number];
  ballQuat: [number, number, number, number];
  padCooldowns: Float32Array; // length 34
  hsTargetSpeed: number;
  hsTargetDir: number;
  dsChargeLevel: number;
  dsTargetDir: number;
  dsAbsorbedForce: number;
  dropshotTiles?: Uint8Array; // length 140 when gameMode === 'dropshot'
  cars: NetCarFrame[];
}

export function sanitizeChatText(raw: string | undefined): string {
  return (raw ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, 120);
}

// Suppress unused import warnings in case helpers are used below
export { gameModeToInt, intToGameMode };

// --- Pure Math: Orthonormal 3x3 RotMat (fwd, right, up columns) <-> Unit Quaternion [x,y,z,w] ---

export function rotMatToQuat(
  fwd: readonly [number, number, number],
  right: readonly [number, number, number],
  up: readonly [number, number, number]
): [number, number, number, number] {
  // Columns: c0 = fwd, c1 = right, c2 = up
  const m00 = fwd[0], m01 = right[0], m02 = up[0];
  const m10 = fwd[1], m11 = right[1], m12 = up[1];
  const m20 = fwd[2], m21 = right[2], m22 = up[2];
  const trace = m00 + m11 + m22;
  let qx: number, qy: number, qz: number, qw: number;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1.0) * 2;
    qw = 0.25 * s;
    qx = (m21 - m12) / s;
    qy = (m02 - m20) / s;
    qz = (m10 - m01) / s;
  } else if (m00 > m11 && m00 > m22) {
    const s = Math.sqrt(1.0 + m00 - m11 - m22) * 2;
    qw = (m21 - m12) / s;
    qx = 0.25 * s;
    qy = (m01 + m10) / s;
    qz = (m02 + m20) / s;
  } else if (m11 > m22) {
    const s = Math.sqrt(1.0 + m11 - m00 - m22) * 2;
    qw = (m02 - m20) / s;
    qx = (m01 + m10) / s;
    qy = 0.25 * s;
    qz = (m12 + m21) / s;
  } else {
    const s = Math.sqrt(1.0 + m22 - m00 - m11) * 2;
    qw = (m10 - m01) / s;
    qx = (m02 + m20) / s;
    qy = (m12 + m21) / s;
    qz = 0.25 * s;
  }
  const inv = 1 / (Math.hypot(qx, qy, qz, qw) || 1);
  return [qx * inv, qy * inv, qz * inv, qw * inv];
}

export function quatToRotMat(
  q: readonly [number, number, number, number],
  fwd: [number, number, number],
  right: [number, number, number],
  up: [number, number, number]
): void {
  const x = q[0], y = q[1], z = q[2], w = q[3];
  const xx = x * x, yy = y * y, zz = z * z;
  const xy = x * y, xz = x * z, yz = y * z;
  const wx = w * x, wy = w * y, wz = w * z;

  fwd[0] = 1 - 2 * (yy + zz);
  fwd[1] = 2 * (xy + wz);
  fwd[2] = 2 * (xz - wy);

  right[0] = 2 * (xy - wz);
  right[1] = 1 - 2 * (xx + zz);
  right[2] = 2 * (yz + wx);

  up[0] = 2 * (xz + wy);
  up[1] = 2 * (yz - wx);
  up[2] = 1 - 2 * (xx + yy);
}

export function slerpQuat(
  a: readonly [number, number, number, number],
  b: readonly [number, number, number, number],
  t: number,
  out: [number, number, number, number]
): void {
  let bx = b[0], by = b[1], bz = b[2], bw = b[3];
  let dot = a[0] * bx + a[1] * by + a[2] * bz + a[3] * bw;
  if (dot < 0) {
    dot = -dot;
    bx = -bx; by = -by; bz = -bz; bw = -bw;
  }
  if (dot > 0.9995) {
    out[0] = a[0] + (bx - a[0]) * t;
    out[1] = a[1] + (by - a[1]) * t;
    out[2] = a[2] + (bz - a[2]) * t;
    out[3] = a[3] + (bw - a[3]) * t;
  } else {
    const theta0 = Math.acos(Math.min(1, dot));
    const sin0 = Math.sin(theta0);
    const s0 = Math.sin((1 - t) * theta0) / sin0;
    const s1 = Math.sin(t * theta0) / sin0;
    out[0] = a[0] * s0 + bx * s1;
    out[1] = a[1] * s0 + by * s1;
    out[2] = a[2] * s0 + bz * s1;
    out[3] = a[3] * s0 + bw * s1;
  }
  const inv = 1 / (Math.hypot(out[0], out[1], out[2], out[3]) || 1);
  out[0] *= inv; out[1] *= inv; out[2] *= inv; out[3] *= inv;
}

// --- Binary Encoders & Decoders (12 bytes for input, ~158 + 74*N bytes for snapshot) ---

function quantAxisI8(v: number): number {
  const c = v < -1 ? -1 : v > 1 ? 1 : v;
  return c < 0 ? Math.max(-128, Math.round(c * 128)) : Math.min(127, Math.round(c * 127));
}

function dequantAxisI8(b: number): number {
  return b < 0 ? b / 128 : b / 127;
}

export function encodeInputPacket(inp: NetInputSample): ArrayBuffer {
  const buf = new ArrayBuffer(12);
  const dv = new DataView(buf);
  dv.setUint8(0, BIN_TYPE_INPUT);
  let flags = 0;
  if (inp.jump) flags |= 1;
  if (inp.boost) flags |= 2;
  if (inp.handbrake) flags |= 4;
  if (inp.airPitchSafety) flags |= 8;
  dv.setUint8(1, flags);
  dv.setUint32(2, inp.seq >>> 0, true);
  dv.setInt8(6, quantAxisI8(inp.throttle));
  dv.setInt8(7, quantAxisI8(inp.steer));
  dv.setInt8(8, quantAxisI8(inp.pitch));
  dv.setInt8(9, quantAxisI8(inp.yaw));
  dv.setInt8(10, quantAxisI8(inp.roll));
  dv.setUint8(11, 0);
  return buf;
}

export function decodeInputPacket(buf: ArrayBuffer | Uint8Array): NetInputSample | null {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteLength < 12 || u8[0] !== BIN_TYPE_INPUT) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const flags = dv.getUint8(1);
  return {
    seq: dv.getUint32(2, true),
    throttle: dequantAxisI8(dv.getInt8(6)),
    steer: dequantAxisI8(dv.getInt8(7)),
    pitch: dequantAxisI8(dv.getInt8(8)),
    yaw: dequantAxisI8(dv.getInt8(9)),
    roll: dequantAxisI8(dv.getInt8(10)),
    jump: (flags & 1) !== 0,
    boost: (flags & 2) !== 0,
    handbrake: (flags & 4) !== 0,
    airPitchSafety: (flags & 8) !== 0,
  };
}

const SNAP_HEADER_BYTES = 160;
const SNAP_CAR_BYTES = 76;
const DROPSHOT_PACKED_BYTES = 35; // 140 tiles * 2 bits = 280 bits = 35 bytes

export function packDropshotTiles(tiles: Uint8Array, out: Uint8Array, offset = 0): void {
  for (let b = 0; b < DROPSHOT_PACKED_BYTES; b++) {
    const i = b * 4;
    const v0 = (tiles[i] ?? 0) & 3;
    const v1 = (tiles[i + 1] ?? 0) & 3;
    const v2 = (tiles[i + 2] ?? 0) & 3;
    const v3 = (tiles[i + 3] ?? 0) & 3;
    out[offset + b] = v0 | (v1 << 2) | (v2 << 4) | (v3 << 6);
  }
}

export function unpackDropshotTiles(src: Uint8Array, offset = 0): Uint8Array {
  const tiles = new Uint8Array(140);
  for (let b = 0; b < DROPSHOT_PACKED_BYTES; b++) {
    const byte = src[offset + b] ?? 0;
    const i = b * 4;
    tiles[i] = byte & 3;
    tiles[i + 1] = (byte >> 2) & 3;
    tiles[i + 2] = (byte >> 4) & 3;
    tiles[i + 3] = (byte >> 6) & 3;
  }
  return tiles;
}

export function encodeSnapshotPacket(snap: NetWorldSnapshot): ArrayBuffer {
  const n = Math.min(snap.cars.length, 8);
  const modeNum = gameModeToInt(snap.gameMode ?? 'soccar');
  const includeTiles = modeNum === 2 && snap.dropshotTiles && snap.dropshotTiles.length >= 140;
  const totalBytes = SNAP_HEADER_BYTES + n * SNAP_CAR_BYTES + (includeTiles ? DROPSHOT_PACKED_BYTES : 0);
  const buf = new ArrayBuffer(totalBytes);
  const dv = new DataView(buf);
  const u8 = new Uint8Array(buf);
  let o = 0;

  dv.setUint8(o++, BIN_TYPE_SNAPSHOT);
  dv.setUint8(o++, PHASE_TO_ID[snap.phase] ?? 0);
  dv.setUint8(o++, snap.overtime ? 1 : 0);
  dv.setUint8(o++, n);

  dv.setUint32(o, snap.tick >>> 0, true); o += 4;
  dv.setFloat32(o, snap.matchTimeSec, true); o += 4;
  dv.setFloat32(o, snap.countdownSec, true); o += 4;

  dv.setUint8(o++, Math.min(255, snap.blueScore));
  dv.setUint8(o++, Math.min(255, snap.orangeScore));
  dv.setInt8(o++, snap.goalScoredTeam);
  dv.setUint8(o++, (snap.ballExploded ? 1 : 0) | (snap.goalExplosionActive ? 2 : 0));

  dv.setUint16(o, Math.min(65535, Math.round(Math.max(0, snap.goalSpeedKmh) * 10)), true); o += 2;
  dv.setUint16(o, Math.min(65535, Math.max(0, snap.postGoalTicks)), true); o += 2;
  dv.setUint16(o, Math.min(65535, Math.round(Math.max(0, snap.postGoalTimeDilation) * 10000)), true); o += 2;
  dv.setUint16(o, 0, true); o += 2; // align to 28

  dv.setFloat32(o, snap.goalExplosionOriginRL[0], true); o += 4;
  dv.setFloat32(o, snap.goalExplosionOriginRL[1], true); o += 4;
  dv.setFloat32(o, snap.goalExplosionOriginRL[2], true); o += 4;
  dv.setFloat32(o, snap.goalExplosionRadius, true); o += 4; // 44

  dv.setUint32(o, snap.lastBallHitTick >>> 0, true); o += 4;
  dv.setFloat32(o, snap.lastBallHitExtraVel[0], true); o += 4;
  dv.setFloat32(o, snap.lastBallHitExtraVel[1], true); o += 4;
  dv.setFloat32(o, snap.lastBallHitExtraVel[2], true); o += 4; // 60

  dv.setFloat32(o, snap.ballPos[0], true); o += 4;
  dv.setFloat32(o, snap.ballPos[1], true); o += 4;
  dv.setFloat32(o, snap.ballPos[2], true); o += 4;
  dv.setFloat32(o, snap.ballVel[0], true); o += 4;
  dv.setFloat32(o, snap.ballVel[1], true); o += 4;
  dv.setFloat32(o, snap.ballVel[2], true); o += 4;
  dv.setFloat32(o, snap.ballAngVel[0], true); o += 4;
  dv.setFloat32(o, snap.ballAngVel[1], true); o += 4;
  dv.setFloat32(o, snap.ballAngVel[2], true); o += 4;
  dv.setFloat32(o, snap.ballQuat[0], true); o += 4;
  dv.setFloat32(o, snap.ballQuat[1], true); o += 4;
  dv.setFloat32(o, snap.ballQuat[2], true); o += 4;
  dv.setFloat32(o, snap.ballQuat[3], true); o += 4; // 112

  // 34 boost pad cooldowns packed as uint8 deciseconds (0..25.5 s) -> 34 bytes (112..146)
  for (let i = 0; i < 34; i++) {
    const cd = snap.padCooldowns[i] ?? 0;
    dv.setUint8(o++, Math.min(255, Math.max(0, Math.round(cd * 10))));
  }
  // Mode + Heatseeker + Dropshot header fields in bytes 146..154
  dv.setUint8(o++, modeNum);
  dv.setInt8(o++, Math.max(-1, Math.min(1, Math.round(snap.hsTargetDir ?? 0))));
  dv.setUint16(o, Math.min(65535, Math.max(0, Math.round(snap.hsTargetSpeed ?? 0))), true); o += 2;
  dv.setUint8(o++, Math.max(1, Math.min(3, Math.round(snap.dsChargeLevel ?? 1))));
  dv.setInt8(o++, Math.max(-1, Math.min(1, Math.round(snap.dsTargetDir ?? 0))));
  dv.setUint16(o, Math.min(65535, Math.max(0, Math.round(snap.dsAbsorbedForce ?? 0))), true); o += 2;
  dv.setUint8(o++, includeTiles ? 1 : 0);
  // Padding up to SNAP_HEADER_BYTES (160)
  o = SNAP_HEADER_BYTES;

  for (let i = 0; i < n; i++) {
    const c = snap.cars[i];
    const start = o;
    dv.setUint8(o++, c.slot);
    dv.setUint8(o++, (c.team & 1) | ((c.bodyIndex & 7) << 1) | ((c.paintIndex & 7) << 4));
    dv.setUint16(o, c.flags & 0xffff, true); o += 2;
    dv.setUint8(o++, Math.min(200, Math.max(0, Math.round(c.boost * 2))));
    dv.setUint8(o++, Math.min(255, Math.max(0, Math.round(c.demoRespawnTimer * 50))));
    dv.setUint8(o++, Math.min(255, Math.max(0, Math.round(c.handbrakeVal * 255))));
    dv.setUint8(o++, (c.hasFlipOrJump ? 1 : 0) | (c.hasFlipReset ? 2 : 0));

    dv.setFloat32(o, c.pos[0], true); o += 4;
    dv.setFloat32(o, c.pos[1], true); o += 4;
    dv.setFloat32(o, c.pos[2], true); o += 4;
    dv.setFloat32(o, c.vel[0], true); o += 4;
    dv.setFloat32(o, c.vel[1], true); o += 4;
    dv.setFloat32(o, c.vel[2], true); o += 4;
    dv.setFloat32(o, c.angVel[0], true); o += 4;
    dv.setFloat32(o, c.angVel[1], true); o += 4;
    dv.setFloat32(o, c.angVel[2], true); o += 4;
    dv.setFloat32(o, c.quat[0], true); o += 4;
    dv.setFloat32(o, c.quat[1], true); o += 4;
    dv.setFloat32(o, c.quat[2], true); o += 4;
    dv.setFloat32(o, c.quat[3], true); o += 4;
    dv.setFloat32(o, c.forwardSpeedUU, true); o += 4;

    // 4 wheel suspension lengths (0..63 UU packed as uint8 * 4) + 2 front steer angles (int8 * 100)
    dv.setUint8(o++, Math.min(255, Math.max(0, Math.round(c.wheelSusp[0] * 4))));
    dv.setUint8(o++, Math.min(255, Math.max(0, Math.round(c.wheelSusp[1] * 4))));
    dv.setUint8(o++, Math.min(255, Math.max(0, Math.round(c.wheelSusp[2] * 4))));
    dv.setUint8(o++, Math.min(255, Math.max(0, Math.round(c.wheelSusp[3] * 4))));
    dv.setInt8(o++, Math.max(-127, Math.min(127, Math.round(c.wheelSteerFront[0] * 100))));
    dv.setInt8(o++, Math.max(-127, Math.min(127, Math.round(c.wheelSteerFront[1] * 100))));
    o = start + SNAP_CAR_BYTES;
  }

  if (includeTiles && snap.dropshotTiles) {
    packDropshotTiles(snap.dropshotTiles, u8, o);
  }

  return buf;
}

export function decodeSnapshotPacket(buf: ArrayBuffer | Uint8Array): NetWorldSnapshot | null {
  const u8 = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  if (u8.byteLength < SNAP_HEADER_BYTES || u8[0] !== BIN_TYPE_SNAPSHOT) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  let o = 1;

  const phaseId = dv.getUint8(o++);
  const overtime = dv.getUint8(o++) !== 0;
  const numCars = dv.getUint8(o++);
  if (u8.byteLength < SNAP_HEADER_BYTES + numCars * SNAP_CAR_BYTES) return null;

  const tick = dv.getUint32(o, true); o += 4;
  const matchTimeSec = dv.getFloat32(o, true); o += 4;
  const countdownSec = dv.getFloat32(o, true); o += 4;

  const blueScore = dv.getUint8(o++);
  const orangeScore = dv.getUint8(o++);
  const goalScoredTeam = dv.getInt8(o++);
  const exBits = dv.getUint8(o++);
  const ballExploded = (exBits & 1) !== 0;
  const goalExplosionActive = (exBits & 2) !== 0;

  const goalSpeedKmh = dv.getUint16(o, true) / 10; o += 2;
  const postGoalTicks = dv.getUint16(o, true); o += 2;
  const postGoalTimeDilation = dv.getUint16(o, true) / 10000; o += 2;
  o += 2;

  const goalExplosionOriginRL: [number, number, number] = [
    dv.getFloat32(o, true),
    dv.getFloat32(o + 4, true),
    dv.getFloat32(o + 8, true),
  ];
  o += 12;
  const goalExplosionRadius = dv.getFloat32(o, true); o += 4;

  const lastBallHitTick = dv.getUint32(o, true); o += 4;
  const lastBallHitExtraVel: [number, number, number] = [
    dv.getFloat32(o, true),
    dv.getFloat32(o + 4, true),
    dv.getFloat32(o + 8, true),
  ];
  o += 12;

  const ballPos: [number, number, number] = [
    dv.getFloat32(o, true),
    dv.getFloat32(o + 4, true),
    dv.getFloat32(o + 8, true),
  ];
  o += 12;
  const ballVel: [number, number, number] = [
    dv.getFloat32(o, true),
    dv.getFloat32(o + 4, true),
    dv.getFloat32(o + 8, true),
  ];
  o += 12;
  const ballAngVel: [number, number, number] = [
    dv.getFloat32(o, true),
    dv.getFloat32(o + 4, true),
    dv.getFloat32(o + 8, true),
  ];
  o += 12;
  const ballQuat: [number, number, number, number] = [
    dv.getFloat32(o, true),
    dv.getFloat32(o + 4, true),
    dv.getFloat32(o + 8, true),
    dv.getFloat32(o + 12, true),
  ];
  o += 16;

  const padCooldowns = new Float32Array(34);
  for (let i = 0; i < 34; i++) {
    padCooldowns[i] = dv.getUint8(o++) / 10;
  }

  // Mode + Heatseeker + Dropshot header fields (bytes 146..154)
  const gameModeNum = dv.getUint8(o++);
  const hsTargetDir = dv.getInt8(o++);
  const hsTargetSpeed = dv.getUint16(o, true); o += 2;
  const dsChargeLevel = Math.max(1, dv.getUint8(o++));
  const dsTargetDir = dv.getInt8(o++);
  const dsAbsorbedForce = dv.getUint16(o, true); o += 2;
  const hasDropshotTiles = dv.getUint8(o++) !== 0;
  o = SNAP_HEADER_BYTES;

  const cars: NetCarFrame[] = [];
  for (let i = 0; i < numCars; i++) {
    const start = o;
    const slot = dv.getUint8(o++);
    const packed = dv.getUint8(o++);
    const team: 0 | 1 = (packed & 1) === 1 ? 1 : 0;
    const bodyIndex = (packed >> 1) & 7;
    const paintIndex = (packed >> 4) & 7;
    const flags = dv.getUint16(o, true); o += 2;
    const boost = dv.getUint8(o++) / 2;
    const demoRespawnTimer = dv.getUint8(o++) / 50;
    const handbrakeVal = dv.getUint8(o++) / 255;
    const flipBits = dv.getUint8(o++);

    const pos: [number, number, number] = [dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)]; o += 12;
    const vel: [number, number, number] = [dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)]; o += 12;
    const angVel: [number, number, number] = [dv.getFloat32(o, true), dv.getFloat32(o + 4, true), dv.getFloat32(o + 8, true)]; o += 12;
    const quat: [number, number, number, number] = [
      dv.getFloat32(o, true),
      dv.getFloat32(o + 4, true),
      dv.getFloat32(o + 8, true),
      dv.getFloat32(o + 12, true),
    ]; o += 16;
    const forwardSpeedUU = dv.getFloat32(o, true); o += 4;

    const wheelSusp: [number, number, number, number] = [
      dv.getUint8(o++) / 4,
      dv.getUint8(o++) / 4,
      dv.getUint8(o++) / 4,
      dv.getUint8(o++) / 4,
    ];
    const wheelSteerFront: [number, number] = [
      dv.getInt8(o++) / 100,
      dv.getInt8(o++) / 100,
    ];
    o = start + SNAP_CAR_BYTES;

    cars.push({
      slot,
      team,
      bodyIndex,
      paintIndex,
      flags,
      boost,
      demoRespawnTimer,
      pos,
      vel,
      angVel,
      quat,
      forwardSpeedUU,
      wheelSusp,
      wheelSteerFront,
      handbrakeVal,
      hasFlipOrJump: (flipBits & 1) !== 0,
      hasFlipReset: (flipBits & 2) !== 0,
    });
  }

  let dropshotTiles: Uint8Array | undefined;
  if (hasDropshotTiles && u8.byteLength >= o + DROPSHOT_PACKED_BYTES) {
    dropshotTiles = unpackDropshotTiles(u8, o);
  }

  return {
    tick,
    phase: ID_TO_PHASE[phaseId] ?? 'lobby',
    gameMode: intToGameMode(gameModeNum),
    matchTimeSec,
    countdownSec,
    overtime,
    blueScore,
    orangeScore,
    goalScoredTeam,
    goalSpeedKmh,
    postGoalTicks,
    postGoalTimeDilation,
    ballExploded,
    goalExplosionActive,
    goalExplosionOriginRL,
    goalExplosionRadius,
    lastBallHitTick,
    lastBallHitExtraVel,
    ballPos,
    ballVel,
    ballAngVel,
    ballQuat,
    padCooldowns,
    hsTargetSpeed,
    hsTargetDir,
    dsChargeLevel,
    dsTargetDir,
    dsAbsorbedForce,
    dropshotTiles,
    cars,
  };
}

export function generateRoomCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return out;
}

export function sanitizePlayerName(name: string | undefined): string {
  const cleaned = (name ?? '').replace(/[^\w \-.]/g, '').trim().slice(0, 16);
  return cleaned || 'Player';
}

export function bytesToBase64(data: ArrayBuffer | Uint8Array): string {
  const u8 = data instanceof Uint8Array ? data : new Uint8Array(data);
  let bin = '';
  for (let i = 0; i < u8.length; i++) {
    bin += String.fromCharCode(u8[i]);
  }
  return btoa(bin);
}

export function base64ToUint8Array(b64: string): Uint8Array | null {
  try {
    const bin = atob(b64);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}
