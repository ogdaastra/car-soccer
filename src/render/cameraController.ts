import * as THREE from 'three';
import { RL_CONST } from '../physics/constants';
import { SimSnapshot, rlPosToThree } from '../physics/simClient';

export interface CameraSettings {
  fov: number;             // 90..110 (Pro standard: 110)
  distance: number;        // 200..400 UU (Pro standard: 270)
  height: number;          // 70..150 UU (Pro standard: 100)
  angleDeg: number;        // -10..0 deg (Pro standard: -4)
  stiffness: number;       // 0..1 (Pro standard: 0.45)
  transitionSpeed: number; // 1.0..2.0 (Pro standard: 1.5)
}

export class CameraController {
  public ballCam = true;
  public settings: CameraSettings = {
    fov: 110,
    distance: 270,
    height: 100,
    angleDeg: -4,
    stiffness: 0.45,
    transitionSpeed: 1.5,
  };

  private currentLookDir = new THREE.Vector3(0, 0, -1);
  private currentCamPos = new THREE.Vector3(0, 140, 2100);
  private currentTarget = new THREE.Vector3(0, 80, 0);
  private carCamHeading = new THREE.Vector3(0, 0, -1);
  private supersonicFovBonus = 0;
  private shakeIntensity = 0;
  private initialized = false;

  private tmpCarPos = new THREE.Vector3();
  private tmpBallPos = new THREE.Vector3();
  private tmpCarFwd = new THREE.Vector3();
  private tmpCarVel = new THREE.Vector3();
  private tmpDesiredDir = new THREE.Vector3();
  private tmpDesiredPos = new THREE.Vector3();
  private tmpDesiredTarget = new THREE.Vector3();
  private tmpRight = new THREE.Vector3();

  toggleBallCam(): boolean {
    this.ballCam = !this.ballCam;
    return this.ballCam;
  }

  triggerShake(amount: number): void {
    this.shakeIntensity = Math.min(18, Math.max(this.shakeIntensity, amount));
  }

  snapToState(state: SimSnapshot, camera: THREE.PerspectiveCamera): void {
    this.initialized = false;
    this.supersonicFovBonus = state.isSupersonic ? 5.0 : 0.0;
    this.shakeIntensity = 0;
    this.update(state, camera, 1 / 60, 0, 0, false);
  }

  update(
    state: SimSnapshot,
    camera: THREE.PerspectiveCamera,
    dt: number,
    swivelX: number,
    swivelY: number,
    rearView: boolean
  ): void {
    // Authentic Rocket League supersonic FOV kick (+5 deg smooth H-FOV widen while supersonic)
    const targetFovBonus = state.isSupersonic ? 5.0 : 0.0;
    this.supersonicFovBonus += (targetFovBonus - this.supersonicFovBonus) * (1 - Math.exp(-7.5 * dt));

    // Note: Rocket League FOV is horizontal FOV (~110 deg); Three.js uses vertical FOV!
    const aspect = Math.max(camera.aspect, 0.5);
    const hFovRad = THREE.MathUtils.degToRad(this.settings.fov + this.supersonicFovBonus);
    const vFovRad = 2 * Math.atan(Math.tan(hFovRad / 2) / aspect);
    const targetVFov = THREE.MathUtils.clamp(THREE.MathUtils.radToDeg(vFovRad), 45, 95);
    if (Math.abs(camera.fov - targetVFov) > 0.03) {
      camera.fov = targetVFov;
      camera.updateProjectionMatrix();
    }

    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpCarPos);
    rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpBallPos);
    this.tmpCarFwd.set(-state.carFwdRL[0], state.carFwdRL[2], -state.carFwdRL[1]).normalize();
    this.tmpCarVel.set(-state.carVelRL[0], state.carVelRL[2], -state.carVelRL[1]);

    // Update smooth Car Cam heading: follows horizontal velocity when moving fast, or car nose when slow/airborne
    const horizVelSq = this.tmpCarVel.x * this.tmpCarVel.x + this.tmpCarVel.z * this.tmpCarVel.z;
    const desiredCarDir = new THREE.Vector3();
    if (horizVelSq > 160 * 160) {
      desiredCarDir.set(this.tmpCarVel.x, 0, this.tmpCarVel.z).normalize();
    } else {
      desiredCarDir.set(this.tmpCarFwd.x, 0, this.tmpCarFwd.z);
      if (desiredCarDir.lengthSq() < 0.01) {
        desiredCarDir.copy(this.carCamHeading);
      } else {
        desiredCarDir.normalize();
      }
    }

    const headingRate = 1 - Math.exp(-9.5 * dt);
    if (!this.initialized) {
      this.carCamHeading.copy(desiredCarDir);
    } else {
      this.carCamHeading.lerp(desiredCarDir, headingRate).normalize();
    }

    // Compute desired camera look direction (Ball Cam vs Car Cam)
    if (this.ballCam) {
      this.tmpDesiredDir.subVectors(this.tmpBallPos, this.tmpCarPos);
      const distToBall = this.tmpDesiredDir.length();
      if (distToBall < 10) {
        this.tmpDesiredDir.copy(this.carCamHeading);
      } else {
        this.tmpDesiredDir.divideScalar(distToBall);
      }
    } else {
      this.tmpDesiredDir.copy(this.carCamHeading);
    }

    // Apply rear view or right-stick swivel
    if (rearView) {
      this.tmpDesiredDir.negate();
    } else if (Math.abs(swivelX) > 0.01 || Math.abs(swivelY) > 0.01) {
      const yawAxis = new THREE.Vector3(0, 1, 0);
      this.tmpDesiredDir.applyAxisAngle(yawAxis, -swivelX * 1.35);
      this.tmpDesiredDir.y = THREE.MathUtils.clamp(this.tmpDesiredDir.y - swivelY * 0.45, -0.75, 0.75);
      this.tmpDesiredDir.normalize();
    }

    // Smooth camera direction transition (controlled by RL Transition Speed)
    const dirLerp = 1 - Math.exp(-(6.5 * this.settings.transitionSpeed) * dt);
    if (!this.initialized) {
      this.currentLookDir.copy(this.tmpDesiredDir);
    } else {
      this.currentLookDir.lerp(this.tmpDesiredDir, dirLerp).normalize();
    }

    // Speed-based distance stretch (in RL, lower stiffness lets camera pull back slightly at supersonic speeds)
    const speedRatio = Math.min(this.tmpCarVel.length() / RL_CONST.CAR_MAX_SPEED, 1.0);
    const dynamicDist = this.settings.distance + (1 - this.settings.stiffness) * 58 * speedRatio;

    // Position camera behind the car along -lookDir, lifted by height & pitched by angleDeg
    const pitchRad = THREE.MathUtils.degToRad(this.settings.angleDeg);
    const horizDir = new THREE.Vector3(this.currentLookDir.x, 0, this.currentLookDir.z);
    if (horizDir.lengthSq() < 0.001) horizDir.set(0, 0, -1);
    horizDir.normalize();

    if (this.ballCam) {
      // Ball Cam places camera on the line from ball through car, pitched slightly upward when ball is high
      const elevOffset = Math.max(0, this.currentLookDir.y) * dynamicDist * 0.48;
      this.tmpDesiredPos.copy(this.tmpCarPos)
        .addScaledVector(horizDir, -dynamicDist * Math.cos(pitchRad))
        .add(new THREE.Vector3(0, this.settings.height - elevOffset - dynamicDist * Math.sin(pitchRad), 0));

      // Look point sits above car slightly biased toward the ball
      this.tmpDesiredTarget.copy(this.tmpCarPos)
        .add(new THREE.Vector3(0, this.settings.height * 0.42, 0))
        .lerp(this.tmpBallPos, 0.45);
    } else {
      // Car Cam sits cleanly behind car heading at exact distance, height, and angle
      this.tmpDesiredPos.copy(this.tmpCarPos)
        .addScaledVector(horizDir, -dynamicDist * Math.cos(pitchRad))
        .add(new THREE.Vector3(0, this.settings.height - dynamicDist * Math.sin(pitchRad), 0));

      this.tmpDesiredTarget.copy(this.tmpCarPos)
        .addScaledVector(horizDir, 220)
        .add(new THREE.Vector3(0, this.settings.height * 0.48 + 220 * Math.tan(pitchRad), 0));
    }

    // Clamp camera strictly inside stadium boundaries so walls/floor/ceiling never block view!
    const margin = 42;
    this.tmpDesiredPos.y = THREE.MathUtils.clamp(this.tmpDesiredPos.y, 26, RL_CONST.ARENA_HEIGHT - margin);
    this.tmpDesiredPos.x = THREE.MathUtils.clamp(
      this.tmpDesiredPos.x,
      -(RL_CONST.ARENA_EXTENT_X - margin),
      RL_CONST.ARENA_EXTENT_X - margin
    );
    const maxZ =
      Math.abs(this.tmpDesiredPos.x) < RL_CONST.GOAL_HALF_WIDTH - 40 && this.tmpDesiredPos.y < RL_CONST.GOAL_HEIGHT - 30
        ? RL_CONST.ARENA_EXTENT_Y + RL_CONST.GOAL_DEPTH - margin
        : RL_CONST.ARENA_EXTENT_Y - margin;
    this.tmpDesiredPos.z = THREE.MathUtils.clamp(this.tmpDesiredPos.z, -maxZ, maxZ);

    // Also clamp against 45-deg corners |x| + |z| <= 8064 - margin*sqrt(2)
    const cornerLimit = 8064 - margin * 1.6;
    const manhattan = Math.abs(this.tmpDesiredPos.x) + Math.abs(this.tmpDesiredPos.z);
    if (manhattan > cornerLimit) {
      const excess = (manhattan - cornerLimit) * 0.5;
      this.tmpDesiredPos.x -= Math.sign(this.tmpDesiredPos.x) * excess;
      this.tmpDesiredPos.z -= Math.sign(this.tmpDesiredPos.z) * excess;
    }

    // Stiffness smoothing for camera position
    const posRate = 1 - Math.exp(-(12 + this.settings.stiffness * 24) * dt);
    if (!this.initialized) {
      this.currentCamPos.copy(this.tmpDesiredPos);
      this.currentTarget.copy(this.tmpDesiredTarget);
      this.initialized = true;
    } else {
      this.currentCamPos.lerp(this.tmpDesiredPos, posRate);
      this.currentTarget.lerp(this.tmpDesiredTarget, 1 - Math.exp(-18 * dt));
    }

    camera.position.copy(this.currentCamPos);
    if (this.shakeIntensity > 0.15) {
      camera.position.x += (Math.random() - 0.5) * this.shakeIntensity;
      camera.position.y += (Math.random() - 0.5) * this.shakeIntensity;
      camera.position.z += (Math.random() - 0.5) * this.shakeIntensity;
      this.shakeIntensity *= Math.exp(-11 * dt);
    } else {
      this.shakeIntensity = 0;
    }
    camera.up.set(0, 1, 0);
    // Keep right vector stable
    this.tmpRight.subVectors(this.currentTarget, this.currentCamPos);
    if (this.tmpRight.lengthSq() > 1) {
      camera.lookAt(this.currentTarget);
    }
  }
}
