// Rocket League Replay Recorder, Instant Goal Replay & Full Replay Theater Engine
// Captures compact 60Hz world snapshots in a rolling 60-second ring buffer (~3600 frames)
// supporting Instant Goal Replays (Free Play & Online), Timeline Scrubbing, Speed Control,
// Camera Modes (Director Auto / Player Ball Cam / Player Car Cam), and .rlreplay Export/Import.

import { GameModeId } from '../physics/constants';
import { SimSnapshot, createEmptyMultiCar } from '../physics/simClient';
import {
  NetCarFrame,
  packDropshotTiles,
  quatToRotMat,
  rotMatToQuat,
  slerpQuat,
  unpackDropshotTiles,
} from '../net/protocol';

export type ReplayCameraMode = 'director' | 'ball_cam' | 'car_cam' | 'free';
export type ReplayPlaybackKind = 'none' | 'goal_instant' | 'theater';

export interface ReplayFrame {
  t: number; // monotonic clip time in seconds
  tick: number;
  gameMode: GameModeId;
  ballPos: [number, number, number];
  ballVel: [number, number, number];
  ballAngVel: [number, number, number];
  ballQuat: [number, number, number, number];
  ballExploded: boolean;
  goalExplosionActive: boolean;
  goalExplosionOriginRL: [number, number, number];
  goalExplosionRadius: number;
  goalScoredTeam: number;
  goalSpeedKmh: number;
  hsTargetSpeed: number;
  hsTargetDir: number;
  dsChargeLevel: number;
  dsTargetDir: number;
  padCooldowns: number[]; // 34 decisecond values (0..255)
  dsTilesPacked?: number[]; // 35 packed bytes when gameMode === 'dropshot'
  cars: NetCarFrame[];
}

export interface ReplayClipMeta {
  title: string;
  scorerName: string;
  speedKmh: number;
  scoringTeam: -1 | 0 | 1;
  focusSlot: number;
  gameMode: GameModeId;
  recordedAtIso: string;
}

export interface SerializedReplayFile {
  version: 1;
  meta: ReplayClipMeta;
  frames: ReplayFrame[];
}

const MAX_RING_FRAMES = 3600; // 60 seconds at 60Hz
const RECORD_INTERVAL_SEC = 1 / 60;
const _tmpQ: [number, number, number, number] = [0, 0, 0, 1];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerp3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
  out: [number, number, number]
): void {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
}

export function createReplaySimBuffer(): SimSnapshot {
  const makeWheel = () => ({
    hardPointRL: [0, 0, 0] as [number, number, number],
    contactPointRL: [0, 0, 0] as [number, number, number],
    inContact: true,
    radius: 12.5,
    suspensionLength: 20,
    steerAngle: 0,
  });
  const pads = [];
  for (let i = 0; i < 34; i++) {
    pads.push({ x: 0, y: 0, z: 70, isBig: i < 6, cooldown: 0 });
  }
  const cars = [];
  for (let i = 0; i < 6; i++) {
    cars.push(createEmptyMultiCar(i));
  }
  return {
    tickCount: 0,
    carPosRL: [0, -1800, 17],
    carVelRL: [0, 0, 0],
    carAngVelRL: [0, 0, 0],
    carFwdRL: [0, 1, 0],
    carRightRL: [-1, 0, 0],
    carUpRL: [0, 0, 1],
    carBoost: 100,
    isOnGround: true,
    isSupersonic: false,
    isJumping: false,
    hasJumped: false,
    hasDoubleJumped: false,
    hasFlipped: false,
    isFlipping: false,
    airTimeSinceJump: 0,
    hasFlipOrJump: true,
    hasFlipReset: false,
    handbrakeVal: 0,
    isBoosting: false,
    flipTime: 0,
    wheelsWithContact: [true, true, true, true],
    wheels: [makeWheel(), makeWheel(), makeWheel(), makeWheel()],
    ballPosRL: [0, 0, 93.15],
    ballVelRL: [0, 0, 0],
    ballAngVelRL: [0, 0, 0],
    ballFwdRL: [1, 0, 0],
    ballRightRL: [0, 1, 0],
    ballUpRL: [0, 0, 1],
    goalScoredTeam: -1,
    goalSpeedKmh: 0,
    hitboxSize: [120.50738, 86.69941, 38.659073],
    hitboxOffset: [13.87566, 0, 20.754988],
    lastBallHitTick: 0,
    lastBallHitExtraVel: [0, 0, 0],
    infiniteBoost: true,
    carBodyIndex: 0,
    forwardSpeedUU: 0,
    isAutoFlipping: false,
    airTime: 0,
    boostPads: pads,
    worldContact: false,
    worldContactNormalRL: [0, 0, 1],
    lastBallHitRelPosRL: [0, 0, 0],
    supersonicTime: 0,
    ballExploded: false,
    goalExplosionActive: false,
    goalExplosionOriginRL: [0, 0, 0],
    goalExplosionRadius: 0,
    goalExplosionLifeTime: 0,
    goalExplosionHitCar: false,
    postGoalTicks: 0,
    postGoalTimeDilation: 1,
    groundNormalRL: [0, 0, 1],
    isDemoed: false,
    demoRespawnTimer: 0,
    lastTouchSlot: -1,
    carCount: 1,
    cars,
    gameMode: 'soccar',
    hsTargetSpeed: 0,
    hsTargetDir: 0,
    dsChargeLevel: 1,
    dsAbsorbedForce: 0,
    dsTargetDir: 0,
    ballRadius: 91.24999,
    dropshotTiles: new Uint8Array(140),
  };
}

export class ReplayManager {
  private ring: ReplayFrame[] = [];
  private recordAccum = 0;
  private recordClock = 0;
  private packTmp = new Uint8Array(35);

  // Saved last goal clip (6s lead-up + goal explosion)
  private lastGoalFrames: ReplayFrame[] = [];
  private lastGoalMeta: ReplayClipMeta | null = null;

  // Active playback state
  public kind: ReplayPlaybackKind = 'none';
  public paused = false;
  public speed = 1.0;
  public cameraMode: ReplayCameraMode = 'director';
  public currentTimeSec = 0;
  public durationSec = 0;
  public activeMeta: ReplayClipMeta | null = null;

  private activeFrames: ReplayFrame[] = [];
  public readonly replaySnapshot: SimSnapshot = createReplaySimBuffer();
  private prevExplodedInReplay = false;
  public justTriggeredGoalExplosionInReplay = false;
  /** clip time of the shot that went in (the last car touch before the goal); -1 = no slow-mo */
  private slomoTouchT = -1;
  /** extra playback rate from the final-touch slow-mo (1 = normal speed) */
  public slomoFactor = 1;

  get isPlaying(): boolean {
    return this.kind !== 'none';
  }

  get recordedDurationSec(): number {
    if (this.ring.length < 2) return 0;
    return this.ring[this.ring.length - 1].t - this.ring[0].t;
  }

  get hasGoalClip(): boolean {
    return this.lastGoalFrames.length > 15;
  }

  clearRing(): void {
    this.ring.length = 0;
    this.recordAccum = 0;
    this.recordClock = 0;
  }

  /**
   * Captures a live 60Hz frame from the current rendered SimSnapshot (works in Free Play AND Online!).
   */
  recordSample(state: SimSnapshot, dt: number, localPaintIndex = 0): void {
    if (this.isPlaying) return;
    if (dt <= 0) return;

    this.recordClock += dt;
    this.recordAccum += dt;
    if (this.recordAccum < RECORD_INTERVAL_SEC && this.ring.length > 0) return;
    this.recordAccum = Math.min(this.recordAccum - RECORD_INTERVAL_SEC, RECORD_INTERVAL_SEC);

    const cars: NetCarFrame[] = [];
    const count = Math.max(1, Math.min(state.carCount || 1, 6));
    for (let i = 0; i < count; i++) {
      const c = state.cars[i];
      if (!c) continue;
      let flags = 0;
      if (c.isOnGround) flags |= 1;
      if (c.isSupersonic) flags |= 2;
      if (c.isJumping) flags |= 4;
      if (c.hasJumped) flags |= 8;
      if (c.hasDoubleJumped) flags |= 16;
      if (c.hasFlipped) flags |= 32;
      if (c.isFlipping) flags |= 64;
      if (c.isBoosting) flags |= 128;
      if (c.isDemoed) flags |= 256;
      if (c.isAutoFlipping) flags |= 512;

      cars.push({
        slot: c.slot,
        team: c.team,
        bodyIndex: c.bodyIndex,
        paintIndex: count === 1 ? localPaintIndex : c.paintIndex,
        flags,
        boost: c.boost,
        demoRespawnTimer: c.demoRespawnTimer,
        pos: [c.posRL[0], c.posRL[1], c.posRL[2]],
        vel: [c.velRL[0], c.velRL[1], c.velRL[2]],
        angVel: [c.angVelRL[0], c.angVelRL[1], c.angVelRL[2]],
        quat: rotMatToQuat(c.fwdRL, c.rightRL, c.upRL),
        forwardSpeedUU: c.forwardSpeedUU,
        wheelSusp: [c.wheelSusp[0], c.wheelSusp[1], c.wheelSusp[2], c.wheelSusp[3]],
        wheelSteerFront: [c.wheelSteer[0], c.wheelSteer[1]],
        handbrakeVal: c.handbrakeVal,
        hasFlipOrJump: c.hasFlipOrJump,
        hasFlipReset: c.hasFlipReset,
      });
    }

    const padCooldowns = new Array<number>(34);
    for (let i = 0; i < 34; i++) {
      padCooldowns[i] = Math.min(255, Math.max(0, Math.round((state.boostPads[i]?.cooldown ?? 0) * 10)));
    }

    let dsTilesPacked: number[] | undefined;
    if (state.gameMode === 'dropshot') {
      packDropshotTiles(state.dropshotTiles, this.packTmp, 0);
      dsTilesPacked = Array.from(this.packTmp);
    }

    const frame: ReplayFrame = {
      t: this.recordClock,
      tick: state.tickCount,
      gameMode: state.gameMode,
      ballPos: [state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2]],
      ballVel: [state.ballVelRL[0], state.ballVelRL[1], state.ballVelRL[2]],
      ballAngVel: [state.ballAngVelRL[0], state.ballAngVelRL[1], state.ballAngVelRL[2]],
      ballQuat: rotMatToQuat(state.ballFwdRL, state.ballRightRL, state.ballUpRL),
      ballExploded: state.ballExploded,
      goalExplosionActive: state.goalExplosionActive,
      goalExplosionOriginRL: [
        state.goalExplosionOriginRL[0],
        state.goalExplosionOriginRL[1],
        state.goalExplosionOriginRL[2],
      ],
      goalExplosionRadius: state.goalExplosionRadius,
      goalScoredTeam: state.goalScoredTeam,
      goalSpeedKmh: state.goalSpeedKmh,
      hsTargetSpeed: state.hsTargetSpeed,
      hsTargetDir: state.hsTargetDir,
      dsChargeLevel: state.dsChargeLevel,
      dsTargetDir: state.dsTargetDir,
      padCooldowns,
      dsTilesPacked,
      cars,
    };

    this.ring.push(frame);
    if (this.ring.length > MAX_RING_FRAMES) {
      this.ring.shift();
    }
  }

  /**
   * Snapshots a goal-anchored window around the current goal explosion (lead-up + goal explosion)
   * as an Instant Goal Replay clip, so extending the live post-goal celebration never pushes the
   * scoring shot out of the replay window. Total wall playback time (including final-touch slow-mo)
   * stays comfortably inside the 8s goal horn window.
   */
  captureGoalClip(
    meta: Omit<ReplayClipMeta, 'recordedAtIso'>,
    preGoalSec = 3.6,
    postGoalSec = 3.2
  ): boolean {
    if (this.ring.length < 20) return false;
    const endIdx = this.ring.length - 1;
    const endT = this.ring[endIdx].t;

    // Walk backward across the current post-goal celebration frames to find the exact goal moment
    let goalStartIdx = endIdx;
    while (
      goalStartIdx > 0 &&
      (this.ring[goalStartIdx - 1].goalScoredTeam !== -1 || this.ring[goalStartIdx - 1].ballExploded)
    ) {
      goalStartIdx--;
    }
    const hasGoalEvent =
      this.ring[goalStartIdx].goalScoredTeam !== -1 || this.ring[goalStartIdx].ballExploded;
    const startT = hasGoalEvent
      ? Math.max(this.ring[0].t, this.ring[goalStartIdx].t - preGoalSec)
      : Math.max(this.ring[0].t, endT - (preGoalSec + postGoalSec));
    const endClipT = hasGoalEvent ? Math.min(endT, this.ring[goalStartIdx].t + postGoalSec) : endT;

    const slice: ReplayFrame[] = [];
    let firstT = -1;
    for (let i = 0; i < this.ring.length; i++) {
      const f = this.ring[i];
      if (f.t < startT) continue;
      if (f.t > endClipT) break;
      if (firstT < 0) firstT = f.t;
      slice.push({ ...f, t: f.t - firstT });
    }
    if (slice.length < 15) return false;
    this.lastGoalFrames = slice;
    this.lastGoalMeta = { ...meta, recordedAtIso: new Date().toISOString() };
    return true;
  }

  /**
   * Starts automatic Rocket League-style Instant Goal Replay!
   */
  startGoalReplay(): boolean {
    if (this.lastGoalFrames.length < 15) return false;
    this.activeFrames = this.lastGoalFrames;
    this.activeMeta = this.lastGoalMeta;
    this.kind = 'goal_instant';
    this.paused = false;
    this.speed = 1.0;
    this.cameraMode = 'director';
    this.currentTimeSec = 0;
    this.durationSec = this.activeFrames[this.activeFrames.length - 1].t;
    this.prevExplodedInReplay = false;
    this.justTriggeredGoalExplosionInReplay = false;
    this.slomoTouchT = findFinalTouchTime(this.activeFrames);
    this.slomoFactor = 1;
    this.hydrateAt(0);
    return true;
  }

  /** Playback rate including the slow-mo, for anything that animates with the replay. */
  get effectiveSpeed(): number {
    return this.speed * this.slomoFactor;
  }

  /**
   * Opens the interactive Replay Theater on the full rolling 60s gameplay buffer!
   */
  startTheaterFromBuffer(title = 'Recent Gameplay', focusSlot = 0): boolean {
    if (this.ring.length < 15) return false;
    const baseT = this.ring[0].t;
    const frames = this.ring.map((f) => ({ ...f, t: f.t - baseT }));
    const last = frames[frames.length - 1];
    this.activeFrames = frames;
    this.activeMeta = {
      title,
      scorerName: '',
      speedKmh: 0,
      scoringTeam: -1,
      focusSlot,
      gameMode: last.gameMode,
      recordedAtIso: new Date().toISOString(),
    };
    this.kind = 'theater';
    this.paused = false;
    this.speed = 1.0;
    this.cameraMode = 'director';
    // Start near the last 12 seconds by default if buffer is long, or 0 if short
    this.durationSec = last.t;
    this.currentTimeSec = Math.max(0, this.durationSec - 15);
    this.slomoTouchT = -1;
    this.slomoFactor = 1;
    this.prevExplodedInReplay = false;
    this.justTriggeredGoalExplosionInReplay = false;
    this.hydrateAt(this.currentTimeSec);
    return true;
  }

  startTheaterFromFile(file: SerializedReplayFile): boolean {
    if (!file || file.version !== 1 || !Array.isArray(file.frames) || file.frames.length < 2) {
      return false;
    }
    const baseT = file.frames[0].t;
    this.activeFrames = file.frames.map((f) => ({ ...f, t: f.t - baseT }));
    this.activeMeta = file.meta;
    this.kind = 'theater';
    this.paused = false;
    this.speed = 1.0;
    this.cameraMode = 'director';
    this.durationSec = this.activeFrames[this.activeFrames.length - 1].t;
    this.currentTimeSec = 0;
    this.slomoTouchT = -1;
    this.slomoFactor = 1;
    this.prevExplodedInReplay = false;
    this.justTriggeredGoalExplosionInReplay = false;
    this.hydrateAt(0);
    return true;
  }

  exportCurrentOrRecentReplay(): SerializedReplayFile | null {
    const frames =
      this.activeFrames.length >= 2
        ? this.activeFrames
        : this.ring.length >= 2
          ? this.ring.map((f) => ({ ...f, t: f.t - this.ring[0].t }))
          : null;
    if (!frames) return null;
    const meta: ReplayClipMeta = this.activeMeta ?? {
      title: 'Nitrokick replay',
      scorerName: '',
      speedKmh: 0,
      scoringTeam: -1,
      focusSlot: 0,
      gameMode: frames[frames.length - 1].gameMode,
      recordedAtIso: new Date().toISOString(),
    };
    return { version: 1, meta, frames };
  }

  stop(): void {
    this.kind = 'none';
    this.paused = false;
    this.speed = 1.0;
    this.activeFrames = [];
    this.slomoTouchT = -1;
    this.slomoFactor = 1;
    this.prevExplodedInReplay = false;
    this.justTriggeredGoalExplosionInReplay = false;
  }

  seek(timeSec: number): void {
    if (!this.isPlaying) return;
    this.currentTimeSec = Math.max(0, Math.min(this.durationSec, timeSec));
    this.prevExplodedInReplay = false;
    this.hydrateAt(this.currentTimeSec);
  }

  /**
   * Advances replay playback by `dt` seconds.
   * Returns `true` if an Instant Goal Replay reached its natural end!
   */
  stepPlayback(dt: number): boolean {
    this.justTriggeredGoalExplosionInReplay = false;
    if (!this.isPlaying || this.activeFrames.length < 2) return false;

    if (!this.paused) {
      this.slomoFactor = slomoAt(this.currentTimeSec, this.slomoTouchT);
      this.currentTimeSec += dt * this.speed * this.slomoFactor;
      if (this.currentTimeSec >= this.durationSec) {
        if (this.kind === 'goal_instant') {
          this.currentTimeSec = this.durationSec;
          this.hydrateAt(this.currentTimeSec);
          return true;
        }
        // Loop cleanly in Replay Theater
        this.currentTimeSec = 0;
        this.prevExplodedInReplay = false;
      }
    }
    this.hydrateAt(this.currentTimeSec);
    return false;
  }

  private hydrateAt(timeSec: number): void {
    const frames = this.activeFrames;
    if (frames.length === 0) return;

    // Binary search for bracketing frames
    let lo = 0;
    let hi = frames.length - 1;
    while (lo < hi - 1) {
      const mid = (lo + hi) >> 1;
      if (frames[mid].t <= timeSec) lo = mid;
      else hi = mid;
    }
    const fa = frames[lo];
    const fb = frames[hi];
    const span = Math.max(fb.t - fa.t, 1e-4);
    const alpha = Math.max(0, Math.min(1, (timeSec - fa.t) / span));

    const out = this.replaySnapshot;
    const jumpSq =
      (fb.ballPos[0] - fa.ballPos[0]) ** 2 +
      (fb.ballPos[1] - fa.ballPos[1]) ** 2 +
      (fb.ballPos[2] - fa.ballPos[2]) ** 2;
    const blend = jumpSq > 850 * 850 ? 1 : alpha;

    out.tickCount = fb.tick;
    out.gameMode = fb.gameMode;
    out.ballRadius = fb.gameMode === 'dropshot' ? 100.2565 : fb.gameMode === 'hoops' ? 96.3831 : fb.gameMode === 'snowday' ? 114.25 : 91.24999;
    out.hsTargetSpeed = fb.hsTargetSpeed;
    out.hsTargetDir = fb.hsTargetDir;
    out.dsChargeLevel = fb.dsChargeLevel;
    out.dsTargetDir = fb.dsTargetDir;
    out.ballExploded = fb.ballExploded;
    out.goalExplosionActive = fb.goalExplosionActive;
    out.goalExplosionOriginRL[0] = fb.goalExplosionOriginRL[0];
    out.goalExplosionOriginRL[1] = fb.goalExplosionOriginRL[1];
    out.goalExplosionOriginRL[2] = fb.goalExplosionOriginRL[2];
    out.goalExplosionRadius = lerp(fa.goalExplosionRadius, fb.goalExplosionRadius, blend);
    out.goalScoredTeam = fb.goalScoredTeam;
    out.goalSpeedKmh = fb.goalSpeedKmh;

    if (out.ballExploded && !this.prevExplodedInReplay) {
      this.justTriggeredGoalExplosionInReplay = true;
    }
    this.prevExplodedInReplay = out.ballExploded;

    lerp3(fa.ballPos, fb.ballPos, blend, out.ballPosRL);
    lerp3(fa.ballVel, fb.ballVel, blend, out.ballVelRL);
    lerp3(fa.ballAngVel, fb.ballAngVel, blend, out.ballAngVelRL);
    slerpQuat(fa.ballQuat, fb.ballQuat, blend, _tmpQ);
    quatToRotMat(_tmpQ, out.ballFwdRL, out.ballRightRL, out.ballUpRL);

    for (let i = 0; i < 34; i++) {
      out.boostPads[i].cooldown = (fb.padCooldowns[i] ?? 0) / 10;
    }

    if (fb.dsTilesPacked && fb.dsTilesPacked.length >= 35) {
      this.packTmp.set(fb.dsTilesPacked.slice(0, 35));
      out.dropshotTiles.set(unpackDropshotTiles(this.packTmp, 0));
    }

    const focusSlot = this.activeMeta?.focusSlot ?? 0;
    const count = Math.min(fb.cars.length, 6);
    out.carCount = count;
    let primaryCopied = false;
    for (let i = 0; i < count; i++) {
      const cb = fb.cars[i];
      const ca = fa.cars.find((c) => c.slot === cb.slot) ?? cb;
      const dst = out.cars[i];
      const carJumpSq =
        (cb.pos[0] - ca.pos[0]) ** 2 +
        (cb.pos[1] - ca.pos[1]) ** 2 +
        (cb.pos[2] - ca.pos[2]) ** 2;
      const ct = carJumpSq > 800 * 800 ? 1 : blend;

      dst.slot = cb.slot;
      dst.team = cb.team;
      dst.bodyIndex = cb.bodyIndex;
      dst.paintIndex = cb.paintIndex;
      lerp3(ca.pos, cb.pos, ct, dst.posRL);
      lerp3(ca.vel, cb.vel, ct, dst.velRL);
      lerp3(ca.angVel, cb.angVel, ct, dst.angVelRL);
      slerpQuat(ca.quat, cb.quat, ct, _tmpQ);
      quatToRotMat(_tmpQ, dst.fwdRL, dst.rightRL, dst.upRL);
      dst.boost = lerp(ca.boost, cb.boost, ct);
      dst.isOnGround = (cb.flags & 1) !== 0;
      dst.isSupersonic = (cb.flags & 2) !== 0;
      dst.isJumping = (cb.flags & 4) !== 0;
      dst.hasJumped = (cb.flags & 8) !== 0;
      dst.hasDoubleJumped = (cb.flags & 16) !== 0;
      dst.hasFlipped = (cb.flags & 32) !== 0;
      dst.isFlipping = (cb.flags & 64) !== 0;
      dst.isBoosting = (cb.flags & 128) !== 0;
      dst.isDemoed = (cb.flags & 256) !== 0;
      dst.isAutoFlipping = (cb.flags & 512) !== 0;
      dst.demoRespawnTimer = cb.demoRespawnTimer;
      dst.forwardSpeedUU = lerp(ca.forwardSpeedUU, cb.forwardSpeedUU, ct);
      for (let w = 0; w < 4; w++) dst.wheelSusp[w] = lerp(ca.wheelSusp[w], cb.wheelSusp[w], ct);
      dst.wheelSteer[0] = lerp(ca.wheelSteerFront[0], cb.wheelSteerFront[0], ct);
      dst.wheelSteer[1] = lerp(ca.wheelSteerFront[1], cb.wheelSteerFront[1], ct);
      dst.handbrakeVal = cb.handbrakeVal;
      dst.hasFlipOrJump = cb.hasFlipOrJump;
      dst.hasFlipReset = cb.hasFlipReset;

      if (cb.slot === focusSlot || (!primaryCopied && i === count - 1)) {
        primaryCopied = true;
        out.carPosRL[0] = dst.posRL[0]; out.carPosRL[1] = dst.posRL[1]; out.carPosRL[2] = dst.posRL[2];
        out.carVelRL[0] = dst.velRL[0]; out.carVelRL[1] = dst.velRL[1]; out.carVelRL[2] = dst.velRL[2];
        out.carAngVelRL[0] = dst.angVelRL[0]; out.carAngVelRL[1] = dst.angVelRL[1]; out.carAngVelRL[2] = dst.angVelRL[2];
        out.carFwdRL[0] = dst.fwdRL[0]; out.carFwdRL[1] = dst.fwdRL[1]; out.carFwdRL[2] = dst.fwdRL[2];
        out.carRightRL[0] = dst.rightRL[0]; out.carRightRL[1] = dst.rightRL[1]; out.carRightRL[2] = dst.rightRL[2];
        out.carUpRL[0] = dst.upRL[0]; out.carUpRL[1] = dst.upRL[1]; out.carUpRL[2] = dst.upRL[2];
        out.carBoost = dst.boost;
        out.isOnGround = dst.isOnGround;
        out.isSupersonic = dst.isSupersonic;
        out.isBoosting = dst.isBoosting;
        out.isDemoed = dst.isDemoed;
        out.carBodyIndex = dst.bodyIndex;
        out.forwardSpeedUU = dst.forwardSpeedUU;
        out.handbrakeVal = dst.handbrakeVal;
        out.groundNormalRL[0] = dst.isOnGround ? dst.upRL[0] : 0;
        out.groundNormalRL[1] = dst.isOnGround ? dst.upRL[1] : 0;
        out.groundNormalRL[2] = dst.isOnGround ? dst.upRL[2] : 1;
      }
    }
  }
}

// ------------------------------------------------------------------------------------------------
// Final-touch slow-mo
// ------------------------------------------------------------------------------------------------

/** How long before the shot the replay starts slowing, and how slow it gets (~0.57s wall overhead). */
const SLOMO_LEAD = 0.55;
const SLOMO_EASE = 0.18;
const SLOMO_MIN = 0.45;
/** Back to full speed this quickly once the ball is struck. */
const SLOMO_RELEASE = 0.08;

function slomoAt(t: number, touchT: number): number {
  if (touchT < 0) return 1;
  const d = touchT - t;
  if (d > SLOMO_LEAD || d < -SLOMO_RELEASE) return 1;
  if (d < 0) return SLOMO_MIN + (1 - SLOMO_MIN) * (-d / SLOMO_RELEASE);
  // ease down into the slow-mo, hold it until the touch
  const into = Math.min(1, (SLOMO_LEAD - d) / SLOMO_EASE);
  const e = into * into * (3 - 2 * into);
  return 1 + (SLOMO_MIN - 1) * e;
}

/**
 * Clip time of the last car touch before the ball went in, or -1 when there isn't one inside the
 * clip (the shot came from before the replay window, or nobody touched it) — then no slow-mo.
 *
 * Frames don't store touches, so a touch is a sudden change in the ball's velocity, much more than
 * gravity gives in one frame, while a car is right next to the ball. Wall and floor bounces change
 * the velocity too, but with no car beside the ball.
 */
export function findFinalTouchTime(frames: readonly ReplayFrame[]): number {
  let goalIdx = frames.findIndex((f) => f.goalScoredTeam !== -1 || f.ballExploded);
  if (goalIdx < 0) goalIdx = frames.length - 1;
  for (let i = goalIdx; i >= 1; i--) {
    const a = frames[i - 1];
    const b = frames[i];
    const dvx = b.ballVel[0] - a.ballVel[0];
    const dvy = b.ballVel[1] - a.ballVel[1];
    const dvz = b.ballVel[2] - a.ballVel[2] + 650 * (b.t - a.t);
    if (dvx * dvx + dvy * dvy + dvz * dvz < 220 * 220) continue;
    let near = false;
    for (const f of [a, b]) {
      for (const c of f.cars) {
        if (c.flags & 256) continue; // demoed
        const dx = c.pos[0] - f.ballPos[0];
        const dy = c.pos[1] - f.ballPos[1];
        const dz = c.pos[2] - f.ballPos[2];
        if (dx * dx + dy * dy + dz * dz < 300 * 300) near = true;
      }
    }
    if (!near) continue;
    const t = a.t;
    // too close to the start to slow into: the shot was effectively before the replay window
    return t >= SLOMO_LEAD * 0.6 ? t : -1;
  }
  return -1;
}
