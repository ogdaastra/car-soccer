import * as THREE from 'three';
import { SimSnapshot, rlPosToThree } from '../physics/simClient';

export interface CameraSettings {
  fov: number;              // RL: 60..110 (step 1)
  distance: number;         // RL: 100..400 UU (step 10)
  height: number;           // RL: 40..200 UU (step 10)
  angleDeg: number;         // RL: -15..0 deg (step 1)
  stiffness: number;        // RL: 0.00..1.00 (step 0.05)
  swivelSpeed: number;      // RL: 1.0..10.0 (step 0.1)
  transitionSpeed: number;  // RL: 1.0..2.0 (step 0.1; 2.0 = instant)
  invertSwivel: boolean;
  cameraShake: boolean;
  ballCamMode: 'toggle' | 'hold';
}

// Exact UE3 Camera constants from Rocket League GameInfo_Soccar_SF.upk / TAGame.upk
const DEG_TO_UE = 65536 / 360;
const RAD_TO_UE = 32768 / Math.PI;
const UE_TO_RAD = Math.PI / 32768;

const CAR_CAM = {
  interpToAirRate: 4.0,
  interpToGroundRate: 2.0,
  focusInterpRate: 6.32,
  focusInterpMaxDistance: 100.0,
  focusOffsetInterpRate: 2.03,
  distanceInterpRate: 4.14,
  groundRotationInterpRate: 13.39,
  groundRotationInterpRateWall: 2.03,
  airVelocityInfluence: 35.0,
  airVelocityInfluenceMaxSpeed: 10.0,
  distanceSpeedScale: 0.05,
  distanceOffsetMin: -50.0,
  maxSpeedFov: 5.0,
  fovInterpSpeed: 25.0,
  supersonicFov: 10.0,
  supersonicFovInterpSpeed: 40.0,
  rollScale: 0.1,
  groundNormalInterpRate: 10.46,
} as const;

const BALL_CAM = {
  rotationRate: 8.59,
  pitchScale: 0.8,
  pitchFocusZFactor: 0.005, // up to +81.92 UU overhead lift at +90 deg
  pitchExtentMin: 4000,     // 21.9727 deg
  pitchExtentMax: 8000,     // 43.9453 deg
} as const;

const SWIVEL = {
  pitchMin: -8900,
  pitchMax: 5500,
  yawMaxSlow: 22500,
  yawMaxFast: 18000,
  fastSpeed: 2500,
  dieRate: 2.0,
} as const;

interface Vec3RL {
  x: number;
  y: number;
  z: number;
}

interface RotUE {
  pitch: number;
  yaw: number;
  roll: number;
}

interface CameraPOV {
  focus: Vec3RL;
  rotation: RotUE;
  distance: number;
  fov: number;
  calculatedLocation: Vec3RL;
}

interface ActiveShake {
  age: number;
  duration: number;
  blendIn: number;
  blendOut: number;
  scale: number;
  rotAmpP: number;
  rotAmpY: number;
  rotAmpR: number;
  rotFreq: number;
  locAmpX: number;
  locAmpY: number;
  locAmpZ: number;
  locFreqX: number;
  locFreqY: number;
  locFreqZ: number;
  phase0: number;
  phase1: number;
  phase2: number;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothAlpha(rate: number, dt: number): number {
  return dt <= 0 ? 0 : 1 - Math.exp(-rate * dt);
}

// Wrap UE3 rotator axis into (-32768, 32768]
function normalizeAxis(a: number): number {
  let x = a % 65536;
  if (x > 32768) x -= 65536;
  else if (x <= -32768) x += 65536;
  return x;
}

function normalizeRot(r: RotUE): void {
  r.pitch = normalizeAxis(r.pitch);
  r.yaw = normalizeAxis(r.yaw);
  r.roll = normalizeAxis(r.roll);
}

function rlerpInto(a: RotUE, b: RotUE, alpha: number, out: RotUE): void {
  out.pitch = normalizeAxis(a.pitch + alpha * normalizeAxis(b.pitch - a.pitch));
  out.yaw = normalizeAxis(a.yaw + alpha * normalizeAxis(b.yaw - a.yaw));
  out.roll = normalizeAxis(a.roll + alpha * normalizeAxis(b.roll - a.roll));
}

function rSmoothInterpInto(cur: RotUE, target: RotUE, rate: number, dt: number, out: RotUE): void {
  rlerpInto(cur, target, smoothAlpha(rate, dt), out);
}

function rotToForward(r: RotUE, out: Vec3RL): void {
  const p = r.pitch * UE_TO_RAD;
  const y = r.yaw * UE_TO_RAD;
  const cp = Math.cos(p);
  out.x = cp * Math.cos(y);
  out.y = cp * Math.sin(y);
  out.z = Math.sin(p);
}

function rotToUp(r: RotUE, out: Vec3RL): void {
  const p = r.pitch * UE_TO_RAD;
  const y = r.yaw * UE_TO_RAD;
  const ro = r.roll * UE_TO_RAD;
  const cp = Math.cos(p);
  const sp = Math.sin(p);
  const cy = Math.cos(y);
  const sy = Math.sin(y);
  const cr = Math.cos(ro);
  const sr = Math.sin(ro);
  out.x = -(cr * sp * cy + sr * sy);
  out.y = cy * sr - cr * sp * sy;
  out.z = cr * cp;
}

function vecToRotSafe(vx: number, vy: number, vz: number, fallbackYaw: number, out: RotUE): void {
  const len = Math.hypot(vx, vy, vz);
  if (len < 1e-6) {
    out.pitch = 0;
    out.yaw = fallbackYaw;
    out.roll = 0;
    return;
  }
  const horiz = Math.hypot(vx, vy);
  if (horiz < len * 1e-4) {
    out.pitch = vz >= 0 ? 16384 : -16384;
    out.yaw = fallbackYaw;
    out.roll = 0;
  } else {
    out.pitch = Math.atan2(vz, horiz) * RAD_TO_UE;
    out.yaw = Math.atan2(vy, vx) * RAD_TO_UE;
    out.roll = 0;
  }
}

function quantizeSignedByte(v: number): number {
  const c = clamp(v, -1, 1);
  const scaled = c < 0 ? Math.max(c * 128, -128) : Math.min(c * 127, 127);
  const b = Math.round(scaled + 128) & 0xff;
  const s = b - 128;
  return b < 128 ? s / 128 : s / 127;
}

function makePOV(): CameraPOV {
  return {
    focus: { x: 0, y: 0, z: 100 },
    rotation: { pitch: -4 * DEG_TO_UE, yaw: 16384, roll: 0 },
    distance: 270,
    fov: 110,
    calculatedLocation: { x: 0, y: -270, z: 120 },
  };
}

function copyPOV(src: CameraPOV, dst: CameraPOV): void {
  dst.focus.x = src.focus.x;
  dst.focus.y = src.focus.y;
  dst.focus.z = src.focus.z;
  dst.rotation.pitch = src.rotation.pitch;
  dst.rotation.yaw = src.rotation.yaw;
  dst.rotation.roll = src.rotation.roll;
  dst.distance = src.distance;
  dst.fov = src.fov;
  dst.calculatedLocation.x = src.calculatedLocation.x;
  dst.calculatedLocation.y = src.calculatedLocation.y;
  dst.calculatedLocation.z = src.calculatedLocation.z;
}

function finalizeOrientation(pov: CameraPOV, tmpFwd: Vec3RL): void {
  normalizeRot(pov.rotation);
  rotToForward(pov.rotation, tmpFwd);
  pov.calculatedLocation.x = pov.focus.x - tmpFwd.x * pov.distance;
  pov.calculatedLocation.y = pov.focus.y - tmpFwd.y * pov.distance;
  pov.calculatedLocation.z = pov.focus.z - tmpFwd.z * pov.distance;
}

class InterpVec3 {
  public loc: Vec3RL = { x: 0, y: 0, z: 0 };
  public initialized = false;

  reset(): void {
    this.initialized = false;
  }

  update(tx: number, ty: number, tz: number, rate: number, maxDist: number, dt: number): void {
    if (!this.initialized) {
      this.loc.x = tx;
      this.loc.y = ty;
      this.loc.z = tz;
      this.initialized = true;
      return;
    }
    const a = smoothAlpha(rate, dt);
    this.loc.x += (tx - this.loc.x) * a;
    this.loc.y += (ty - this.loc.y) * a;
    this.loc.z += (tz - this.loc.z) * a;
    if (maxDist > 0) {
      const dx = tx - this.loc.x;
      const dy = ty - this.loc.y;
      const dz = tz - this.loc.z;
      const d = Math.hypot(dx, dy, dz);
      if (d > maxDist && d > 1e-6) {
        const s = maxDist / d;
        this.loc.x = tx - dx * s;
        this.loc.y = ty - dy * s;
        this.loc.z = tz - dz * s;
      }
    }
  }
}

export class CameraController {
  public ballCam = true;
  public settings: CameraSettings = {
    fov: 110,
    distance: 270,
    height: 100,
    angleDeg: -4,
    stiffness: 0.45,
    swivelSpeed: 4.5,
    transitionSpeed: 1.5,
    invertSwivel: false,
    cameraShake: true,
    ballCamMode: 'toggle',
  };

  // Persistent UE3 Camera_X POV (un-post-processed)
  private pov: CameraPOV = makePOV();
  private view: CameraPOV = makePOV();
  private activeMode: 'ball' | 'car' = 'ball';
  private firstExecution = true;
  private prevRearView = false;

  // Per-state smoothers (CarCam & BallCam)
  private airGroundBlend = 1.0;
  private wasOnGround = true;
  private groundNormal: Vec3RL = { x: 0, y: 0, z: 1 };
  private focusOffsetInterp = new InterpVec3();
  private focusInterp = new InterpVec3();
  private distanceInterp = new InterpVec3();

  // Exact UE3 CameraStateBlender_X EaseIn^2 transition state
  private blendTime = 0;
  private blendRemaining = 0;
  private frozenDeltaFocus: Vec3RL = { x: 0, y: 0, z: 0 };
  private frozenDeltaRot: RotUE = { pitch: 0, yaw: 0, roll: 0 };
  private frozenDeltaDist = 0;
  private frozenDeltaFov = 0;
  private curDeltaFocus: Vec3RL = { x: 0, y: 0, z: 0 };
  private curDeltaRot: RotUE = { pitch: 0, yaw: 0, roll: 0 };
  private curDeltaDist = 0;
  private curDeltaFov = 0;

  // Swivel state (runs on real dt, never dilated)
  private swivelPitch = 0;
  private swivelYaw = 0;

  // Active camera shake (dilated dt, gated on settings.cameraShake)
  private shake: ActiveShake | null = null;

  // Scratch buffers (zero per-frame allocations!)
  private tmpFwd: Vec3RL = { x: 0, y: 1, z: 0 };
  private tmpUp: Vec3RL = { x: 0, y: 0, z: 1 };
  private tmpRotA: RotUE = { pitch: 0, yaw: 0, roll: 0 };
  private tmpRotB: RotUE = { pitch: 0, yaw: 0, roll: 0 };
  private tmpRotC: RotUE = { pitch: 0, yaw: 0, roll: 0 };
  private tmpSnapPOV: CameraPOV = makePOV();
  private tmpGroundPOV: CameraPOV = makePOV();
  private tmpAirPOV: CameraPOV = makePOV();
  private tmpTargetThree = new THREE.Vector3();

  // Last computed Three.js camera state for diagnostics/E2E
  private lastCamPosThree: [number, number, number] = [0, 120, 2000];
  private lastCamTargetThree: [number, number, number] = [0, 90, 0];
  private lastHFov = 110;

  toggleBallCam(): boolean {
    this.ballCam = !this.ballCam;
    return this.ballCam;
  }

  setBallCam(active: boolean): void {
    this.ballCam = active;
  }

  triggerShake(amount: number): void {
    if (!this.settings.cameraShake) return;
    const scale = clamp(amount / 15, 0.1, 1.0);
    this.shake = {
      age: 0,
      duration: 0.32,
      blendIn: 0.03,
      blendOut: 0.28,
      scale,
      rotAmpP: 260 * scale,
      rotAmpY: 360 * scale,
      rotAmpR: 220 * scale,
      rotFreq: 24,
      locAmpX: 3.5 * scale,
      locAmpY: 3.5 * scale,
      locAmpZ: 3.5 * scale,
      locFreqX: 40,
      locFreqY: 50,
      locFreqZ: 65,
      phase0: Math.random() * Math.PI * 2,
      phase1: Math.random() * Math.PI * 2,
      phase2: Math.random() * Math.PI * 2,
    };
  }

  // Exact RL Explosion_Large camera shake with quadratic distance falloff over 6000 UU
  triggerGoalExplosionShake(originRL: [number, number, number], camPosRL?: Vec3RL): void {
    if (!this.settings.cameraShake) return;
    const ref = camPosRL ?? this.pov.calculatedLocation;
    const d = Math.hypot(originRL[0] - ref.x, originRL[1] - ref.y, originRL[2] - ref.z);
    const falloff = 1 - clamp(d / 6000, 0, 1);
    const scale = falloff * falloff;
    if (scale < 0.01) return;
    this.shake = {
      age: 0,
      duration: 1.0,
      blendIn: 0.1,
      blendOut: 1.0,
      scale,
      rotAmpP: 1000 * scale,
      rotAmpY: 2000 * scale,
      rotAmpR: 1000 * scale,
      rotFreq: 12,
      locAmpX: 5 * scale,
      locAmpY: 5 * scale,
      locAmpZ: 5 * scale,
      locFreqX: 40,
      locFreqY: 50,
      locFreqZ: 70,
      phase0: Math.random() * Math.PI * 2,
      phase1: Math.random() * Math.PI * 2,
      phase2: Math.random() * Math.PI * 2,
    };
  }

  reset(): void {
    this.firstExecution = true;
    this.blendTime = 0;
    this.blendRemaining = 0;
    this.curDeltaFocus.x = this.curDeltaFocus.y = this.curDeltaFocus.z = 0;
    this.curDeltaRot.pitch = this.curDeltaRot.yaw = this.curDeltaRot.roll = 0;
    this.curDeltaDist = 0;
    this.curDeltaFov = 0;
    this.focusOffsetInterp.reset();
    this.focusInterp.reset();
    this.distanceInterp.reset();
    this.swivelPitch = 0;
    this.swivelYaw = 0;
    this.shake = null;
    this.airGroundBlend = 1.0;
    this.wasOnGround = true;
    this.groundNormal.x = 0;
    this.groundNormal.y = 0;
    this.groundNormal.z = 1;
    this.prevRearView = false;
  }

  snapToState(state: SimSnapshot, camera: THREE.PerspectiveCamera): void {
    this.reset();
    this.activeMode = this.ballCam && !state.ballExploded ? 'ball' : 'car';
    this.update(state, camera, 1 / 60, 0, 0, false, 1 / 60);
  }

  getCameraState(): {
    mode: 'ball' | 'car';
    ballCamWanted: boolean;
    fov: number;
    position: [number, number, number];
    target: [number, number, number];
    positionRL: [number, number, number];
    focusRL: [number, number, number];
    rotationUE: { pitch: number; yaw: number; roll: number };
    blending: boolean;
  } {
    return {
      mode: this.activeMode,
      ballCamWanted: this.ballCam,
      fov: this.lastHFov,
      position: [...this.lastCamPosThree],
      target: [...this.lastCamTargetThree],
      positionRL: [this.view.calculatedLocation.x, this.view.calculatedLocation.y, this.view.calculatedLocation.z],
      focusRL: [this.view.focus.x, this.view.focus.y, this.view.focus.z],
      rotationUE: { pitch: this.view.rotation.pitch, yaw: this.view.rotation.yaw, roll: this.view.rotation.roll },
      blending: this.blendRemaining > 0,
    };
  }

  private evalGroundCarRot(
    state: SimSnapshot,
    viewPitchUE: number,
    dt: number,
    inRot: RotUE,
    outRot: RotUE
  ): void {
    const gnX = state.groundNormalRL[0];
    const gnY = state.groundNormalRL[1];
    const gnZ = state.groundNormalRL[2];
    const aGn = smoothAlpha(CAR_CAM.groundNormalInterpRate, dt);
    this.groundNormal.x += (gnX - this.groundNormal.x) * aGn;
    this.groundNormal.y += (gnY - this.groundNormal.y) * aGn;
    this.groundNormal.z += (gnZ - this.groundNormal.z) * aGn;
    const gnLen = Math.hypot(this.groundNormal.x, this.groundNormal.y, this.groundNormal.z);
    if (gnLen > 1e-5) {
      this.groundNormal.x /= gnLen;
      this.groundNormal.y /= gnLen;
      this.groundNormal.z /= gnLen;
    }

    const ux = this.groundNormal.x;
    const uy = this.groundNormal.y;
    const uz = this.groundNormal.z;

    // Project carForward into ground plane: f = fwd - (u . fwd) * u
    const cfX = state.carFwdRL[0];
    const cfY = state.carFwdRL[1];
    const cfZ = state.carFwdRL[2];
    const dotUF = ux * cfX + uy * cfY + uz * cfZ;
    let fx = cfX - dotUF * ux;
    let fy = cfY - dotUF * uy;
    let fz = cfZ - dotUF * uz;
    const fLen = Math.hypot(fx, fy, fz);
    if (fLen > 0.18) {
      fx /= fLen;
      fy /= fLen;
      fz /= fLen;
    } else {
      // Near-vertical pitch (e.g. mid-flip or nose straight up): hold current camera yaw instead of 180-deg whipping
      rotToForward(inRot, this.tmpFwd);
      fx = this.tmpFwd.x;
      fy = this.tmpFwd.y;
      fz = this.tmpFwd.z;
    }

    vecToRotSafe(fx, fy, fz, inRot.yaw, this.tmpRotA);
    const carPitch = this.tmpRotA.pitch;
    const pitchBlend = Math.min(Math.abs(carPitch) / 48000, 1);
    const dirSign = carPitch > 0 ? -1 : 1;
    const cx = lerp(fx, ux * dirSign, pitchBlend);
    const cy = lerp(fy, uy * dirSign, pitchBlend);
    const cz = lerp(fz, uz * dirSign, pitchBlend);

    vecToRotSafe(cx, cy, cz, inRot.yaw, this.tmpRotA);
    const targetPitch = clamp(
      this.tmpRotA.pitch + Math.min(viewPitchUE, 16384 - this.tmpRotA.pitch),
      -16000,
      16000
    );
    this.tmpRotA.pitch = targetPitch;
    this.tmpRotA.roll = 0;

    if (this.firstExecution) {
      outRot.pitch = this.tmpRotA.pitch;
      outRot.yaw = this.tmpRotA.yaw;
      outRot.roll = 0;
    } else {
      const rateScale = lerp(1.0, 3.427, this.settings.stiffness);
      if (this.settings.stiffness < 1.0) {
        rSmoothInterpInto(inRot, this.tmpRotA, CAR_CAM.groundRotationInterpRate * rateScale, dt, this.tmpRotB);
      } else {
        this.tmpRotB.pitch = this.tmpRotA.pitch;
        this.tmpRotB.yaw = this.tmpRotA.yaw;
        this.tmpRotB.roll = 0;
      }
      rSmoothInterpInto(inRot, this.tmpRotA, CAR_CAM.groundRotationInterpRateWall * rateScale, dt, this.tmpRotC);
      rlerpInto(this.tmpRotB, this.tmpRotC, 1 - Math.abs(uz), outRot);
    }
  }

  private evalAirCarRot(
    state: SimSnapshot,
    viewPitchUE: number,
    dt: number,
    focus: Vec3RL,
    calcLoc: Vec3RL,
    inRot: RotUE,
    outRot: RotUE
  ): void {
    const vx = state.carVelRL[0];
    const vy = state.carVelRL[1];
    const vz = state.carVelRL[2];
    const speed = Math.hypot(vx, vy, vz);
    const horizSpeed = Math.hypot(vx, vy);

    if (this.firstExecution) {
      vecToRotSafe(state.carFwdRL[0], state.carFwdRL[1], state.carFwdRL[2], inRot.yaw, this.tmpRotA);
      vecToRotSafe(vx, vy, vz, this.tmpRotA.yaw, this.tmpRotB);
      rlerpInto(this.tmpRotA, this.tmpRotB, Math.min(horizSpeed / 500, 1), this.tmpRotC);
      outRot.pitch = viewPitchUE;
      outRot.yaw = this.tmpRotC.yaw;
      outRot.roll = 0;
      return;
    }

    const speedScale = Math.min(speed / 2300, 1);
    const interpRate = lerp(CAR_CAM.airVelocityInfluence, CAR_CAM.airVelocityInfluenceMaxSpeed, speedScale);
    vecToRotSafe(focus.x - calcLoc.x, focus.y - calcLoc.y, focus.z - calcLoc.z, inRot.yaw, this.tmpRotA);
    // Frame-rate normalized equivalent of RL's 60 Hz air drag step
    const step60 = Math.min(interpRate / 60, 1);
    const alpha = dt <= 0 ? 0 : 1 - Math.pow(1 - step60, dt * 60);
    rlerpInto(inRot, this.tmpRotA, alpha, outRot);
    outRot.roll = 0;

    // Flatten pitch when flying backward relative to camera view
    rotToForward(outRot, this.tmpFwd);
    if (vx * this.tmpFwd.x + vy * this.tmpFwd.y + vz * this.tmpFwd.z < 0) {
      const keep = Math.max(0, 1 - horizSpeed / 2300);
      outRot.pitch *= Math.pow(keep, dt * 60);
    }
  }

  private updateStatePOV(
    mode: 'ball' | 'car',
    state: SimSnapshot,
    dt: number,
    rearView: boolean,
    pov: CameraPOV
  ): void {
    const isBallCam = mode === 'ball';
    const lookAtBall = isBallCam && !rearView;

    // 1. Rear-view toggle resets Ball Cam acquisition cleanly
    if (isBallCam && rearView !== this.prevRearView) {
      this.firstExecution = true;
    }
    this.prevRearView = rearView;

    // 2. ViewOffset
    const focusZ = this.settings.height;
    const viewPitchUE = this.settings.angleDeg * DEG_TO_UE;
    const baseDist = this.settings.distance;

    // 3. Air / Ground blend (immediately release ground-heading lock when flipping in mid-air so Car Cam never whips 180 deg)
    const onGround = state.isOnGround && !state.isJumping && !state.isFlipping;
    if (onGround && !this.wasOnGround) {
      this.groundNormal.x = state.groundNormalRL[0];
      this.groundNormal.y = state.groundNormalRL[1];
      this.groundNormal.z = state.groundNormalRL[2];
    }
    this.wasOnGround = onGround;
    if (onGround) {
      this.airGroundBlend = Math.min(1.0, this.airGroundBlend + CAR_CAM.interpToGroundRate * dt);
    } else if (state.isFlipping) {
      this.airGroundBlend = 0.0;
    } else {
      const airRate = state.carUpRL[2] < 0.45 ? CAR_CAM.interpToAirRate * 4.0 : CAR_CAM.interpToAirRate;
      this.airGroundBlend = Math.max(0.0, this.airGroundBlend - airRate * dt);
    }

    // 4. Focus world offset (Ball Cam is world Z-up with zero lag; Car Cam tilts with car up on ground)
    let offX = 0;
    let offY = 0;
    let offZ = focusZ;
    if (!lookAtBall) {
      const tx = this.airGroundBlend >= 1.0 ? state.carUpRL[0] * focusZ : 0;
      const ty = this.airGroundBlend >= 1.0 ? state.carUpRL[1] * focusZ : 0;
      const tz = this.airGroundBlend >= 1.0 ? state.carUpRL[2] * focusZ : focusZ;
      if (this.firstExecution) {
        this.focusOffsetInterp.reset();
      }
      this.focusOffsetInterp.update(tx, ty, tz, CAR_CAM.focusOffsetInterpRate, 0, dt);
      offX = this.focusOffsetInterp.loc.x;
      offY = this.focusOffsetInterp.loc.y;
      offZ = this.focusOffsetInterp.loc.z;
    }

    // 5. Focus point (Ball Cam maxDistance=0.001 => zero lag; Car Cam projects lateral lag onto view plane)
    const realFx = state.carPosRL[0] + offX;
    const realFy = state.carPosRL[1] + offY;
    const realFz = state.carPosRL[2] + offZ;
    const maxDist = lookAtBall ? 0.001 : CAR_CAM.focusInterpMaxDistance;
    if (this.firstExecution) {
      this.focusInterp.reset();
    }
    this.focusInterp.update(realFx, realFy, realFz, CAR_CAM.focusInterpRate, maxDist, dt);

    rotToForward(pov.rotation, this.tmpFwd);
    const lx = pov.calculatedLocation.x;
    const ly = pov.calculatedLocation.y;
    const lz = pov.calculatedLocation.z;
    let ox = this.focusInterp.loc.x - lx;
    let oy = this.focusInterp.loc.y - ly;
    let oz = this.focusInterp.loc.z - lz;
    const dotCur = ox * this.tmpFwd.x + oy * this.tmpFwd.y + oz * this.tmpFwd.z;
    const dotReal = (realFx - lx) * this.tmpFwd.x + (realFy - ly) * this.tmpFwd.y + (realFz - lz) * this.tmpFwd.z;
    const projX = lx + ox + (dotReal - dotCur) * this.tmpFwd.x;
    const projY = ly + oy + (dotReal - dotCur) * this.tmpFwd.y;
    const projZ = lz + oz + (dotReal - dotCur) * this.tmpFwd.z;
    pov.focus.x = lerp(projX, realFx, this.settings.stiffness);
    pov.focus.y = lerp(projY, realFy, this.settings.stiffness);
    pov.focus.z = lerp(projZ, realFz, this.settings.stiffness);

    // 6. Rotation (Ball Cam vs Car Cam Ground / Air / Blend)
    if (lookAtBall) {
      const dx0 = state.ballPosRL[0] - pov.focus.x;
      const dy0 = state.ballPosRL[1] - pov.focus.y;
      const dz0 = state.ballPosRL[2] - pov.focus.z;
      vecToRotSafe(dx0, dy0, dz0, pov.rotation.yaw, this.tmpRotA);

      // Exact RL overhead focus lift: up to +81.92 UU when ball is straight overhead
      pov.focus.z += Math.abs(this.tmpRotA.pitch) * BALL_CAM.pitchFocusZFactor;

      const dx1 = state.ballPosRL[0] - pov.focus.x;
      const dy1 = state.ballPosRL[1] - pov.focus.y;
      const dz1 = state.ballPosRL[2] - pov.focus.z;
      vecToRotSafe(dx1, dy1, dz1, pov.rotation.yaw, this.tmpRotA);

      const strength = clamp(
        (Math.abs(this.tmpRotA.pitch) - BALL_CAM.pitchExtentMin) /
          (BALL_CAM.pitchExtentMax - BALL_CAM.pitchExtentMin),
        0,
        1
      );
      this.tmpRotA.pitch = lerp(viewPitchUE, this.tmpRotA.pitch, BALL_CAM.pitchScale * strength);
      this.tmpRotA.roll = 0;

      if (this.firstExecution) {
        pov.rotation.pitch = this.tmpRotA.pitch;
        pov.rotation.yaw = this.tmpRotA.yaw;
        pov.rotation.roll = 0;
      } else {
        rSmoothInterpInto(pov.rotation, this.tmpRotA, BALL_CAM.rotationRate, dt, pov.rotation);
        pov.rotation.roll = 0;
      }
    } else if (this.airGroundBlend >= 1.0) {
      this.evalGroundCarRot(state, viewPitchUE, dt, pov.rotation, pov.rotation);
    } else if (this.airGroundBlend <= 0.0) {
      this.evalAirCarRot(state, viewPitchUE, dt, pov.focus, pov.calculatedLocation, pov.rotation, pov.rotation);
    } else {
      copyPOV(pov, this.tmpGroundPOV);
      copyPOV(pov, this.tmpAirPOV);
      this.evalGroundCarRot(state, viewPitchUE, dt, pov.rotation, this.tmpGroundPOV.rotation);
      this.evalAirCarRot(state, viewPitchUE, dt, pov.focus, pov.calculatedLocation, pov.rotation, this.tmpAirPOV.rotation);
      rlerpInto(this.tmpAirPOV.rotation, this.tmpGroundPOV.rotation, this.airGroundBlend, pov.rotation);
    }

    // 7. Distance (velocity along viewDir, -50 UU reverse pull-in, 4.14/s smoothing)
    rotToForward(pov.rotation, this.tmpFwd);
    const velAlongView =
      state.carVelRL[0] * this.tmpFwd.x +
      state.carVelRL[1] * this.tmpFwd.y +
      state.carVelRL[2] * this.tmpFwd.z;
    const speedOffset = Math.max(
      velAlongView * CAR_CAM.distanceSpeedScale * (1 - this.settings.stiffness),
      CAR_CAM.distanceOffsetMin
    );
    const targetDist = baseDist + speedOffset;
    if (this.firstExecution) this.distanceInterp.reset();
    this.distanceInterp.update(targetDist, 0, 0, CAR_CAM.distanceInterpRate, 0, dt);
    pov.distance = this.distanceInterp.loc.x;

    // 8. FOV (+5 deg velocity ramp @ 25 deg/s, +10 deg supersonic @ 40 deg/s)
    const carSpeed = Math.hypot(state.carVelRL[0], state.carVelRL[1], state.carVelRL[2]);
    const targetFov = state.isSupersonic
      ? this.settings.fov + CAR_CAM.supersonicFov
      : lerp(this.settings.fov, this.settings.fov + CAR_CAM.maxSpeedFov, Math.min(carSpeed / 2300, 1));
    const fovRate = state.isSupersonic ? CAR_CAM.supersonicFovInterpSpeed : CAR_CAM.fovInterpSpeed;
    if (this.firstExecution) {
      pov.fov = targetFov;
    } else {
      pov.fov += clamp(targetFov - pov.fov, -fovRate * dt, fovRate * dt);
    }

    // 9. Ground roll tilt (Car Cam ONLY; Ball Cam always roll = 0)
    if (!isBallCam && this.airGroundBlend > 0) {
      vecToRotSafe(state.carRightRL[0], state.carRightRL[1], state.carRightRL[2], 0, this.tmpRotA);
      pov.rotation.roll = Math.trunc(this.tmpRotA.pitch * -CAR_CAM.rollScale * this.airGroundBlend);
    } else {
      pov.rotation.roll = 0;
    }

    this.firstExecution = false;
  }

  update(
    state: SimSnapshot,
    camera: THREE.PerspectiveCamera,
    worldDt: number,
    swivelX: number,
    swivelY: number,
    rearView: boolean,
    realDt = worldDt
  ): void {
    const dt = Math.max(0, worldDt);
    const rDt = Math.max(0, realDt);

    // 1. Select active camera mode: Ball Cam automatically falls through to Car Cam when ball explodes/vanishes!
    const desiredMode: 'ball' | 'car' = this.ballCam && !state.ballExploded ? 'ball' : 'car';

    // 2. Start UE3 CameraStateBlender_X transition if mode changed
    if (desiredMode !== this.activeMode) {
      const prevMode = this.activeMode;
      this.activeMode = desiredMode;

      const bt = lerp(0.5, 0.0, clamp(this.settings.transitionSpeed - 1.0, 0, 1));
      if (bt > 0.001 && !this.firstExecution) {
        // Snapshot outgoing state before transitioning
        copyPOV(this.pov, this.tmpSnapPOV);
        this.updateStatePOV(prevMode, state, dt, rearView, this.tmpSnapPOV);
        // Preserve outgoing rotation per live RL CAM-7
        this.tmpSnapPOV.rotation.pitch = this.pov.rotation.pitch;
        this.tmpSnapPOV.rotation.yaw = this.pov.rotation.yaw;
        this.tmpSnapPOV.rotation.roll = this.pov.rotation.roll;

        this.firstExecution = true;
        this.updateStatePOV(desiredMode, state, dt, rearView, this.pov);

        // Fold any unfinished prior blend delta so rapid double-tapping never pops
        this.frozenDeltaFocus.x = this.tmpSnapPOV.focus.x - this.pov.focus.x + this.curDeltaFocus.x;
        this.frozenDeltaFocus.y = this.tmpSnapPOV.focus.y - this.pov.focus.y + this.curDeltaFocus.y;
        this.frozenDeltaFocus.z = this.tmpSnapPOV.focus.z - this.pov.focus.z + this.curDeltaFocus.z;
        this.frozenDeltaRot.pitch = normalizeAxis(
          normalizeAxis(this.tmpSnapPOV.rotation.pitch - this.pov.rotation.pitch) + this.curDeltaRot.pitch
        );
        this.frozenDeltaRot.yaw = normalizeAxis(
          normalizeAxis(this.tmpSnapPOV.rotation.yaw - this.pov.rotation.yaw) + this.curDeltaRot.yaw
        );
        this.frozenDeltaRot.roll = normalizeAxis(
          normalizeAxis(this.tmpSnapPOV.rotation.roll - this.pov.rotation.roll) + this.curDeltaRot.roll
        );
        this.frozenDeltaDist = this.tmpSnapPOV.distance - this.pov.distance + this.curDeltaDist;
        this.frozenDeltaFov = this.tmpSnapPOV.fov - this.pov.fov + this.curDeltaFov;
        this.blendTime = bt;
        this.blendRemaining = bt;
      } else {
        // TransitionSpeed = 2.0 (instant!)
        this.blendTime = 0;
        this.blendRemaining = 0;
        this.curDeltaFocus.x = this.curDeltaFocus.y = this.curDeltaFocus.z = 0;
        this.curDeltaRot.pitch = this.curDeltaRot.yaw = this.curDeltaRot.roll = 0;
        this.curDeltaDist = 0;
        this.curDeltaFov = 0;
        this.firstExecution = true;
        this.updateStatePOV(desiredMode, state, dt, rearView, this.pov);
      }
    } else {
      this.updateStatePOV(desiredMode, state, dt, rearView, this.pov);
    }

    // 3. Finalize base POV (states read this un-post-processed POV next frame)
    finalizeOrientation(this.pov, this.tmpFwd);

    // 4. Advance EaseIn^2 blender delta
    if (this.blendRemaining > 0 && this.blendTime > 0) {
      this.blendRemaining = Math.max(0, this.blendRemaining - dt);
      const frac = this.blendRemaining / this.blendTime;
      const pct = frac * frac; // VTBlend_EaseIn, BlendExp = 2
      this.curDeltaFocus.x = this.frozenDeltaFocus.x * pct;
      this.curDeltaFocus.y = this.frozenDeltaFocus.y * pct;
      this.curDeltaFocus.z = this.frozenDeltaFocus.z * pct;
      this.curDeltaRot.pitch = this.frozenDeltaRot.pitch * pct;
      this.curDeltaRot.yaw = this.frozenDeltaRot.yaw * pct;
      this.curDeltaRot.roll = this.frozenDeltaRot.roll * pct;
      this.curDeltaDist = this.frozenDeltaDist * pct;
      this.curDeltaFov = this.frozenDeltaFov * pct;
    } else {
      this.curDeltaFocus.x = this.curDeltaFocus.y = this.curDeltaFocus.z = 0;
      this.curDeltaRot.pitch = this.curDeltaRot.yaw = this.curDeltaRot.roll = 0;
      this.curDeltaDist = 0;
      this.curDeltaFov = 0;
    }

    // 5. Post-process display copy `view`
    copyPOV(this.pov, this.view);
    this.view.focus.x += this.curDeltaFocus.x;
    this.view.focus.y += this.curDeltaFocus.y;
    this.view.focus.z += this.curDeltaFocus.z;
    this.view.rotation.pitch += this.curDeltaRot.pitch;
    this.view.rotation.yaw += this.curDeltaRot.yaw;
    this.view.rotation.roll += this.curDeltaRot.roll;
    this.view.distance += this.curDeltaDist;
    this.view.fov += this.curDeltaFov;

    // 5b. Swivel (runs on REAL dt, scaled by FOV / 90)
    const fovScale = this.view.fov / 90;
    const swPitchDir = this.settings.invertSwivel ? -1 : 1;
    const qUp = quantizeSignedByte(swivelY * swPitchDir * fovScale);
    const qRight = quantizeSignedByte(swivelX * fovScale);
    const carSpeed = Math.hypot(state.carVelRL[0], state.carVelRL[1], state.carVelRL[2]);
    const speedAlpha = clamp(carSpeed / SWIVEL.fastSpeed, 0, 1);
    const yawMax = Math.trunc(lerp(SWIVEL.yawMaxSlow, SWIVEL.yawMaxFast, speedAlpha));
    const desiredSwYaw = Math.trunc(qRight * yawMax);
    const desiredSwPitch = Math.trunc(qUp > 0 ? qUp * SWIVEL.pitchMax : Math.abs(qUp) * SWIVEL.pitchMin);
    const pRate = this.settings.swivelSpeed * (Math.abs(desiredSwPitch) < Math.abs(this.swivelPitch) ? SWIVEL.dieRate : 1.0);
    const yRate = this.settings.swivelSpeed * (Math.abs(desiredSwYaw) < Math.abs(this.swivelYaw) ? SWIVEL.dieRate : 1.0);
    this.swivelPitch = Math.trunc(lerp(this.swivelPitch, desiredSwPitch, Math.min(pRate * rDt, 1)));
    this.swivelYaw = Math.trunc(lerp(this.swivelYaw, desiredSwYaw, Math.min(yRate * rDt, 1)));

    this.view.rotation.pitch += this.swivelPitch;
    this.view.rotation.yaw += this.swivelYaw;

    // 5c. Rear View (+180 deg yaw)
    if (rearView) {
      this.view.rotation.yaw += 32768;
    }

    // 5d. Finalize post-processed orbit position
    finalizeOrientation(this.view, this.tmpFwd);

    // 5e. Camera Shake (dilated dt, world axes, gated on settings.cameraShake)
    if (this.shake && this.settings.cameraShake) {
      const sh = this.shake;
      sh.age += dt;
      if (sh.age >= sh.duration) {
        this.shake = null;
      } else {
        const inEnv = sh.blendIn > 0 ? clamp(sh.age / sh.blendIn, 0, 1) : 1;
        const rem = sh.duration - sh.age;
        const outEnv = sh.blendOut > 0 ? clamp(rem / sh.blendOut, 0, 1) : 1;
        const env = inEnv * outEnv;
        this.view.rotation.pitch += Math.sin(sh.age * sh.rotFreq + sh.phase0) * sh.rotAmpP * env;
        this.view.rotation.yaw += Math.sin(sh.age * sh.rotFreq + sh.phase1) * sh.rotAmpY * env;
        this.view.rotation.roll += Math.sin(sh.age * sh.rotFreq + sh.phase2) * sh.rotAmpR * env;
        this.view.calculatedLocation.x += Math.sin(sh.age * sh.locFreqX + sh.phase0) * sh.locAmpX * env;
        this.view.calculatedLocation.y += Math.sin(sh.age * sh.locFreqY + sh.phase1) * sh.locAmpY * env;
        this.view.calculatedLocation.z += Math.sin(sh.age * sh.locFreqZ + sh.phase2) * sh.locAmpZ * env;
      }
    } else if (!this.settings.cameraShake) {
      this.shake = null;
    }

    // 5f. Exact RL ClipToField: floor-only clamp z >= 10.0 UU (walls/ceiling are single-sided FrontSide transparent!)
    if (this.view.calculatedLocation.z < 10.0) {
      this.view.calculatedLocation.z = 10.0;
    }

    // 6. Convert RL H-FOV (deg) -> Three.js V-FOV (deg) cleanly across full 60..110 deg + ultrawide
    this.lastHFov = this.view.fov;
    const aspect = Math.max(camera.aspect, 0.4);
    const hFovRad = THREE.MathUtils.degToRad(clamp(this.view.fov, 55, 130));
    const vFovDeg = clamp(THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(hFovRad / 2) / aspect)), 20, 125);
    if (Math.abs(camera.fov - vFovDeg) > 0.02) {
      camera.fov = vFovDeg;
      camera.updateProjectionMatrix();
    }

    // 7. Convert final RL (pos, fwd, up) -> Three.js right-handed space
    normalizeRot(this.view.rotation);
    rotToForward(this.view.rotation, this.tmpFwd);
    rotToUp(this.view.rotation, this.tmpUp);

    rlPosToThree(
      this.view.calculatedLocation.x,
      this.view.calculatedLocation.y,
      this.view.calculatedLocation.z,
      camera.position
    );
    rlPosToThree(this.tmpUp.x, this.tmpUp.y, this.tmpUp.z, camera.up);
    rlPosToThree(
      this.view.calculatedLocation.x + this.tmpFwd.x * 200,
      this.view.calculatedLocation.y + this.tmpFwd.y * 200,
      this.view.calculatedLocation.z + this.tmpFwd.z * 200,
      this.tmpTargetThree
    );
    camera.lookAt(this.tmpTargetThree);

    this.lastCamPosThree[0] = camera.position.x;
    this.lastCamPosThree[1] = camera.position.y;
    this.lastCamPosThree[2] = camera.position.z;
    this.lastCamTargetThree[0] = this.tmpTargetThree.x;
    this.lastCamTargetThree[1] = this.tmpTargetThree.y;
    this.lastCamTargetThree[2] = this.tmpTargetThree.z;
  }

  // Smooth Replay Director Camera (tracks scorer + ball in a cinematic arena broadcast view)
  private dirCamPosRL: Vec3RL = { x: 0, y: -1200, z: 420 };
  private dirTargetRL: Vec3RL = { x: 0, y: 0, z: 120 };
  private dirInit = false;

  resetDirector(): void {
    this.dirInit = false;
  }

  updateReplayDirector(
    state: SimSnapshot,
    camera: THREE.PerspectiveCamera,
    realDt: number,
    focusSlot = -1
  ): void {
    const dt = Math.max(0.001, Math.min(realDt, 0.05));
    const bx = state.ballPosRL[0];
    const by = state.ballPosRL[1];
    const bz = Math.max(state.ballPosRL[2], -60);

    // Find scorer / focus car if available
    let focusCar = state.cars[0] ?? null;
    if (focusSlot >= 0) {
      for (let i = 0; i < state.carCount; i++) {
        if (state.cars[i].slot === focusSlot && !state.cars[i].isDemoed) {
          focusCar = state.cars[i];
          break;
        }
      }
    }

    // Target: frame ball predominantly, with slight bias toward scorer car before goal explosion
    let tx = bx;
    let ty = by;
    let tz = bz + 35;
    if (focusCar && !state.ballExploded && state.goalScoredTeam === -1) {
      tx = lerp(bx, focusCar.posRL[0], 0.28);
      ty = lerp(by, focusCar.posRL[1], 0.28);
      tz = lerp(bz, focusCar.posRL[2] + 45, 0.22);
    }

    // Desired camera position: cinematic 3/4 trailing-side angle behind scorer -> ball vector,
    // or dramatic elevated midfield pull-back during goal explosion!
    let desX: number;
    let desY: number;
    let desZ: number;

    if (state.ballExploded || state.goalScoredTeam !== -1) {
      // Pull back into midfield looking into the goal explosion
      const goalSideSign = state.goalExplosionOriginRL[1] >= 0 ? 1 : -1;
      desX = clamp(bx * 0.45 + (bx >= 0 ? -720 : 720), -3200, 3200);
      desY = clamp(by - goalSideSign * 1450, -4300, 4300);
      desZ = clamp(Math.max(bz + 340, 460), 280, 1400);
    } else if (focusCar) {
      const dx = bx - focusCar.posRL[0];
      const dy = by - focusCar.posRL[1];
      const dist = Math.hypot(dx, dy);
      let nx: number;
      let ny: number;
      if (dist > 60) {
        nx = dx / dist;
        ny = dy / dist;
      } else {
        nx = focusCar.fwdRL[0];
        ny = focusCar.fwdRL[1];
        const fl = Math.hypot(nx, ny) || 1;
        nx /= fl;
        ny /= fl;
      }
      // Side offset so car & ball don't eclipse each other
      const sideSign = focusCar.posRL[0] >= 0 ? -1 : 1;
      const sideX = -ny * sideSign;
      const sideY = nx * sideSign;
      const backDist = clamp(dist * 0.45 + 520, 520, 1080);
      desX = focusCar.posRL[0] - nx * backDist + sideX * 260;
      desY = focusCar.posRL[1] - ny * backDist + sideY * 260;
      desZ = Math.max(focusCar.posRL[2], bz) * 0.55 + 260;
    } else {
      const sideSign = bx >= 0 ? -1 : 1;
      desX = bx + sideSign * 850;
      desY = by - (by >= 0 ? 950 : -950);
      desZ = bz + 380;
    }

    // Clamp cleanly inside arena bounds (Dropshot vs Soccar)
    const maxX = state.gameMode === 'dropshot' ? 3500 : state.gameMode === 'hoops' ? 2700 : 3650;
    const maxY = state.gameMode === 'dropshot' ? 3900 : state.gameMode === 'hoops' ? 3300 : 4750;
    desX = clamp(desX, -maxX, maxX);
    desY = clamp(desY, -maxY, maxY);
    desZ = clamp(desZ, 160, 1550);

    if (!this.dirInit) {
      this.dirCamPosRL.x = desX;
      this.dirCamPosRL.y = desY;
      this.dirCamPosRL.z = desZ;
      this.dirTargetRL.x = tx;
      this.dirTargetRL.y = ty;
      this.dirTargetRL.z = tz;
      this.dirInit = true;
    } else {
      const aPos = smoothAlpha(3.6, dt);
      const aTgt = smoothAlpha(7.5, dt);
      this.dirCamPosRL.x += (desX - this.dirCamPosRL.x) * aPos;
      this.dirCamPosRL.y += (desY - this.dirCamPosRL.y) * aPos;
      this.dirCamPosRL.z += (desZ - this.dirCamPosRL.z) * aPos;
      this.dirTargetRL.x += (tx - this.dirTargetRL.x) * aTgt;
      this.dirTargetRL.y += (ty - this.dirTargetRL.y) * aTgt;
      this.dirTargetRL.z += (tz - this.dirTargetRL.z) * aTgt;
    }

    // Cinema H-FOV ~92 deg
    const replayHFov = 92;
    this.lastHFov = replayHFov;
    const aspect = Math.max(camera.aspect, 0.4);
    const hFovRad = THREE.MathUtils.degToRad(replayHFov);
    const vFovDeg = clamp(THREE.MathUtils.radToDeg(2 * Math.atan(Math.tan(hFovRad / 2) / aspect)), 22, 115);
    if (Math.abs(camera.fov - vFovDeg) > 0.02) {
      camera.fov = vFovDeg;
      camera.updateProjectionMatrix();
    }

    rlPosToThree(this.dirCamPosRL.x, this.dirCamPosRL.y, this.dirCamPosRL.z, camera.position);
    camera.up.set(0, 1, 0);
    rlPosToThree(this.dirTargetRL.x, this.dirTargetRL.y, this.dirTargetRL.z, this.tmpTargetThree);
    camera.lookAt(this.tmpTargetThree);

    this.lastCamPosThree[0] = camera.position.x;
    this.lastCamPosThree[1] = camera.position.y;
    this.lastCamPosThree[2] = camera.position.z;
    this.lastCamTargetThree[0] = this.tmpTargetThree.x;
    this.lastCamTargetThree[1] = this.tmpTargetThree.y;
    this.lastCamTargetThree[2] = this.tmpTargetThree.z;
  }
}
