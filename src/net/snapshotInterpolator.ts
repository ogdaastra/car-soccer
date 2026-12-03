import {
  NetCarFrame,
  NetWorldSnapshot,
  quatToRotMat,
  slerpQuat,
} from './protocol';
import { SimSnapshot } from '../physics/simClient';

interface TimedSnapshot {
  recvAtMs: number;
  snap: NetWorldSnapshot;
}

const _tmpQuat: [number, number, number, number] = [0, 0, 0, 1];

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function lerpVec3(
  a: readonly [number, number, number],
  b: readonly [number, number, number],
  t: number,
  out: [number, number, number]
): void {
  out[0] = a[0] + (b[0] - a[0]) * t;
  out[1] = a[1] + (b[1] - a[1]) * t;
  out[2] = a[2] + (b[2] - a[2]) * t;
}

/**
 * Adaptive 60Hz snapshot interpolator for online guests (both WebRTC P2P and Dedicated WS).
 * Smoothly interpolates ball + all cars between authoritative snapshots with quaternion SLERP
 * and short bounded extrapolation on packet jitter, then hydrates a live SimSnapshot directly
 * so CameraController, CarRenderer[], BallRenderer, VFXManager, and HudController run identically.
 */
export class SnapshotInterpolator {
  private buffer: TimedSnapshot[] = [];
  private latestSnap: NetWorldSnapshot | null = null;
  private renderDelayMs = 36; // ~2 packets at 60Hz for jitter-free smoothness

  setRenderDelay(ms: number): void {
    this.renderDelayMs = Math.max(20, Math.min(140, ms));
  }

  reset(): void {
    this.buffer.length = 0;
    this.latestSnap = null;
  }

  push(snap: NetWorldSnapshot, nowMs = performance.now()): void {
    // Drop out-of-order stale snapshots (unordered WebRTC DataChannel)
    if (this.latestSnap && snap.tick < this.latestSnap.tick) {
      // Allow tick wrap/reset on new match or kickoff reset if drastically smaller
      if (this.latestSnap.tick - snap.tick < 600) return;
      this.buffer.length = 0;
    }
    this.latestSnap = snap;
    this.buffer.push({ recvAtMs: nowMs, snap });
    if (this.buffer.length > 16) {
      this.buffer.splice(0, this.buffer.length - 16);
    }
  }

  getLatest(): NetWorldSnapshot | null {
    return this.latestSnap;
  }

  /**
   * Hydrates `out` SimSnapshot at `nowMs` for `localSlot`.
   * Returns the active interpolated metadata snapshot or null if no snapshot received yet.
   */
  applyToSimSnapshot(out: SimSnapshot, localSlot: number, nowMs = performance.now()): NetWorldSnapshot | null {
    const len = this.buffer.length;
    if (len === 0) return null;

    const targetTime = nowMs - this.renderDelayMs;
    let a = this.buffer[0];
    let b = this.buffer[len - 1];

    if (len === 1 || targetTime <= a.recvAtMs) {
      this.hydrateSingle(out, a.snap, localSlot, 0);
      return a.snap;
    }

    if (targetTime >= b.recvAtMs) {
      // Bounded short extrapolation (<= 55 ms) if a packet arrives slightly late
      const extraSec = Math.min((targetTime - b.recvAtMs) / 1000, 0.055);
      this.hydrateSingle(out, b.snap, localSlot, extraSec);
      return b.snap;
    }

    for (let i = 0; i < len - 1; i++) {
      if (this.buffer[i].recvAtMs <= targetTime && this.buffer[i + 1].recvAtMs >= targetTime) {
        a = this.buffer[i];
        b = this.buffer[i + 1];
        break;
      }
    }

    const span = Math.max(b.recvAtMs - a.recvAtMs, 1);
    const t = Math.max(0, Math.min(1, (targetTime - a.recvAtMs) / span));

    // Avoid lerping across teleport resets (kickoff / respawn)
    const ballJumpSq =
      (b.snap.ballPos[0] - a.snap.ballPos[0]) ** 2 +
      (b.snap.ballPos[1] - a.snap.ballPos[1]) ** 2 +
      (b.snap.ballPos[2] - a.snap.ballPos[2]) ** 2;
    if (ballJumpSq > 900 * 900 || a.snap.phase !== b.snap.phase) {
      this.hydrateSingle(out, b.snap, localSlot, 0);
      return b.snap;
    }

    this.hydrateBlended(out, a.snap, b.snap, t, localSlot);
    return b.snap;
  }

  private hydrateMeta(out: SimSnapshot, snap: NetWorldSnapshot): void {
    out.tickCount = snap.tick;
    out.gameMode = snap.gameMode ?? 'soccar';
    out.hsTargetSpeed = snap.hsTargetSpeed ?? 0;
    out.hsTargetDir = snap.hsTargetDir ?? 0;
    out.dsChargeLevel = snap.dsChargeLevel ?? 1;
    out.dsTargetDir = snap.dsTargetDir ?? 0;
    out.dsAbsorbedForce = snap.dsAbsorbedForce ?? 0;
    out.ballRadius = out.gameMode === 'dropshot' ? 100.2565 : out.gameMode === 'hoops' ? 96.3831 : out.gameMode === 'snowday' ? 114.25 : 91.24999;
    out.goalScoredTeam = snap.goalScoredTeam;
    out.goalSpeedKmh = snap.goalSpeedKmh;
    out.postGoalTicks = snap.postGoalTicks;
    out.postGoalTimeDilation = snap.postGoalTimeDilation;
    out.ballExploded = snap.ballExploded;
    out.goalExplosionActive = snap.goalExplosionActive;
    out.goalExplosionOriginRL[0] = snap.goalExplosionOriginRL[0];
    out.goalExplosionOriginRL[1] = snap.goalExplosionOriginRL[1];
    out.goalExplosionOriginRL[2] = snap.goalExplosionOriginRL[2];
    out.goalExplosionRadius = snap.goalExplosionRadius;
    out.lastBallHitTick = snap.lastBallHitTick;
    out.lastBallHitExtraVel[0] = snap.lastBallHitExtraVel[0];
    out.lastBallHitExtraVel[1] = snap.lastBallHitExtraVel[1];
    out.lastBallHitExtraVel[2] = snap.lastBallHitExtraVel[2];
    out.infiniteBoost = out.gameMode === 'heatseeker';

    for (let i = 0; i < 34; i++) {
      out.boostPads[i].cooldown = snap.padCooldowns[i] ?? 0;
    }

    if (snap.dropshotTiles && snap.dropshotTiles.length >= 140) {
      out.dropshotTiles.set(snap.dropshotTiles.subarray(0, 140));
    }
  }

  private hydrateSingle(
    out: SimSnapshot,
    snap: NetWorldSnapshot,
    localSlot: number,
    extraSec: number
  ): void {
    this.hydrateMeta(out, snap);

    const ex = snap.phase === 'countdown' || snap.ballExploded ? 0 : extraSec;
    out.ballPosRL[0] = snap.ballPos[0] + snap.ballVel[0] * ex;
    out.ballPosRL[1] = snap.ballPos[1] + snap.ballVel[1] * ex;
    // In Dropshot the ball can drop below z=0 through broken tiles to score!
    const minBallZ = out.gameMode === 'dropshot' ? -300 : out.gameMode === 'snowday' ? 30 : 91.25;
    out.ballPosRL[2] = Math.max(minBallZ, snap.ballPos[2] + snap.ballVel[2] * ex);
    out.ballVelRL[0] = snap.ballVel[0];
    out.ballVelRL[1] = snap.ballVel[1];
    out.ballVelRL[2] = snap.ballVel[2];
    out.ballAngVelRL[0] = snap.ballAngVel[0];
    out.ballAngVelRL[1] = snap.ballAngVel[1];
    out.ballAngVelRL[2] = snap.ballAngVel[2];
    quatToRotMat(snap.ballQuat, out.ballFwdRL, out.ballRightRL, out.ballUpRL);

    const count = Math.min(snap.cars.length, 8);
    out.carCount = count;
    for (let i = 0; i < count; i++) {
      const src = snap.cars[i];
      const dst = out.cars[i];
      const cex = snap.phase === 'countdown' || (src.flags & 256) !== 0 ? 0 : extraSec;
      this.writeCarFrame(dst, src, cex);
      if (src.slot === localSlot || (localSlot < 0 && i === 0)) {
        this.copyLocalCarToPrimary(out, dst);
      }
    }
  }

  private hydrateBlended(
    out: SimSnapshot,
    sa: NetWorldSnapshot,
    sb: NetWorldSnapshot,
    t: number,
    localSlot: number
  ): void {
    this.hydrateMeta(out, sb);

    lerpVec3(sa.ballPos, sb.ballPos, t, out.ballPosRL);
    lerpVec3(sa.ballVel, sb.ballVel, t, out.ballVelRL);
    lerpVec3(sa.ballAngVel, sb.ballAngVel, t, out.ballAngVelRL);
    slerpQuat(sa.ballQuat, sb.ballQuat, t, _tmpQuat);
    quatToRotMat(_tmpQuat, out.ballFwdRL, out.ballRightRL, out.ballUpRL);

    const count = Math.min(sb.cars.length, 8);
    out.carCount = count;
    for (let i = 0; i < count; i++) {
      const cb = sb.cars[i];
      const ca = sa.cars.find((c) => c.slot === cb.slot);
      const dst = out.cars[i];
      if (!ca) {
        this.writeCarFrame(dst, cb, 0);
      } else {
        const jumpSq =
          (cb.pos[0] - ca.pos[0]) ** 2 +
          (cb.pos[1] - ca.pos[1]) ** 2 +
          (cb.pos[2] - ca.pos[2]) ** 2;
        if (jumpSq > 800 * 800 || ((ca.flags & 256) !== (cb.flags & 256))) {
          this.writeCarFrame(dst, cb, 0);
        } else {
          this.writeCarFrameBlended(dst, ca, cb, t);
        }
      }
      if (cb.slot === localSlot || (localSlot < 0 && i === 0)) {
        this.copyLocalCarToPrimary(out, dst);
      }
    }
  }

  private writeCarFrame(dst: SimSnapshot['cars'][number], src: NetCarFrame, extraSec: number): void {
    dst.slot = src.slot;
    dst.team = src.team;
    dst.bodyIndex = src.bodyIndex;
    dst.paintIndex = src.paintIndex;
    dst.posRL[0] = src.pos[0] + src.vel[0] * extraSec;
    dst.posRL[1] = src.pos[1] + src.vel[1] * extraSec;
    dst.posRL[2] = Math.max(14, src.pos[2] + src.vel[2] * extraSec);
    dst.velRL[0] = src.vel[0];
    dst.velRL[1] = src.vel[1];
    dst.velRL[2] = src.vel[2];
    dst.angVelRL[0] = src.angVel[0];
    dst.angVelRL[1] = src.angVel[1];
    dst.angVelRL[2] = src.angVel[2];
    quatToRotMat(src.quat, dst.fwdRL, dst.rightRL, dst.upRL);
    dst.boost = src.boost;
    dst.isOnGround = (src.flags & 1) !== 0;
    dst.isSupersonic = (src.flags & 2) !== 0;
    dst.isJumping = (src.flags & 4) !== 0;
    dst.hasJumped = (src.flags & 8) !== 0;
    dst.hasDoubleJumped = (src.flags & 16) !== 0;
    dst.hasFlipped = (src.flags & 32) !== 0;
    dst.isFlipping = (src.flags & 64) !== 0;
    dst.isBoosting = (src.flags & 128) !== 0;
    dst.isDemoed = (src.flags & 256) !== 0;
    dst.isAutoFlipping = (src.flags & 512) !== 0;
    dst.demoRespawnTimer = src.demoRespawnTimer;
    dst.forwardSpeedUU = src.forwardSpeedUU;
    dst.wheelSusp[0] = src.wheelSusp[0];
    dst.wheelSusp[1] = src.wheelSusp[1];
    dst.wheelSusp[2] = src.wheelSusp[2];
    dst.wheelSusp[3] = src.wheelSusp[3];
    dst.wheelSteer[0] = src.wheelSteerFront[0];
    dst.wheelSteer[1] = src.wheelSteerFront[1];
    dst.wheelSteer[2] = 0;
    dst.wheelSteer[3] = 0;
    dst.handbrakeVal = src.handbrakeVal;
    dst.hasFlipOrJump = src.hasFlipOrJump;
    dst.hasFlipReset = src.hasFlipReset;
  }

  private writeCarFrameBlended(
    dst: SimSnapshot['cars'][number],
    ca: NetCarFrame,
    cb: NetCarFrame,
    t: number
  ): void {
    this.writeCarFrame(dst, cb, 0);
    lerpVec3(ca.pos, cb.pos, t, dst.posRL);
    lerpVec3(ca.vel, cb.vel, t, dst.velRL);
    lerpVec3(ca.angVel, cb.angVel, t, dst.angVelRL);
    slerpQuat(ca.quat, cb.quat, t, _tmpQuat);
    quatToRotMat(_tmpQuat, dst.fwdRL, dst.rightRL, dst.upRL);
    dst.boost = lerp(ca.boost, cb.boost, t);
    dst.forwardSpeedUU = lerp(ca.forwardSpeedUU, cb.forwardSpeedUU, t);
    for (let w = 0; w < 4; w++) {
      dst.wheelSusp[w] = lerp(ca.wheelSusp[w], cb.wheelSusp[w], t);
    }
    dst.wheelSteer[0] = lerp(ca.wheelSteerFront[0], cb.wheelSteerFront[0], t);
    dst.wheelSteer[1] = lerp(ca.wheelSteerFront[1], cb.wheelSteerFront[1], t);
  }

  private copyLocalCarToPrimary(out: SimSnapshot, c: SimSnapshot['cars'][number]): void {
    out.carPosRL[0] = c.posRL[0]; out.carPosRL[1] = c.posRL[1]; out.carPosRL[2] = c.posRL[2];
    out.carVelRL[0] = c.velRL[0]; out.carVelRL[1] = c.velRL[1]; out.carVelRL[2] = c.velRL[2];
    out.carAngVelRL[0] = c.angVelRL[0]; out.carAngVelRL[1] = c.angVelRL[1]; out.carAngVelRL[2] = c.angVelRL[2];
    out.carFwdRL[0] = c.fwdRL[0]; out.carFwdRL[1] = c.fwdRL[1]; out.carFwdRL[2] = c.fwdRL[2];
    out.carRightRL[0] = c.rightRL[0]; out.carRightRL[1] = c.rightRL[1]; out.carRightRL[2] = c.rightRL[2];
    out.carUpRL[0] = c.upRL[0]; out.carUpRL[1] = c.upRL[1]; out.carUpRL[2] = c.upRL[2];
    out.carBoost = c.boost;
    out.isOnGround = c.isOnGround;
    out.isSupersonic = c.isSupersonic;
    out.isJumping = c.isJumping;
    out.hasJumped = c.hasJumped;
    out.hasDoubleJumped = c.hasDoubleJumped;
    out.hasFlipped = c.hasFlipped;
    out.isFlipping = c.isFlipping;
    out.isBoosting = c.isBoosting;
    out.isDemoed = c.isDemoed;
    out.demoRespawnTimer = c.demoRespawnTimer;
    out.isAutoFlipping = c.isAutoFlipping;
    out.carBodyIndex = c.bodyIndex;
    out.forwardSpeedUU = c.forwardSpeedUU;
    out.handbrakeVal = c.handbrakeVal;
    out.hasFlipOrJump = c.hasFlipOrJump;
    out.hasFlipReset = c.hasFlipReset;
    for (let w = 0; w < 4; w++) {
      out.wheels[w].suspensionLength = c.wheelSusp[w];
      out.wheels[w].steerAngle = c.wheelSteer[w];
      out.wheelsWithContact[w] = c.isOnGround;
    }
    // Use carUp as groundNormal approximation when on ground for rock-steady UE3 Car Cam
    if (c.isOnGround) {
      out.groundNormalRL[0] = c.upRL[0];
      out.groundNormalRL[1] = c.upRL[1];
      out.groundNormalRL[2] = c.upRL[2];
    } else {
      out.groundNormalRL[0] = 0;
      out.groundNormalRL[1] = 0;
      out.groundNormalRL[2] = 1;
    }
  }
}
