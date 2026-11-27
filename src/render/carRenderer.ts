import * as THREE from 'three';
import { CAR_BODIES, CarBodySpec } from '../physics/constants';
import { SimSnapshot, rlPosToThree, rlRotToThreeMatrix4 } from '../physics/simClient';

export class CarRenderer {
  public readonly group = new THREE.Group();
  public readonly debugGroup = new THREE.Group();

  private bodyMeshGroup = new THREE.Group();
  private hitboxWireframe!: THREE.LineSegments;
  private wheelMeshes: THREE.Group[] = [];
  private boostFlame!: THREE.Mesh;
  private boostLight!: THREE.PointLight;
  private ballArrowGroup = new THREE.Group();

  // Debug raycast lines & contact points
  private rayLines: THREE.Line[] = [];
  private contactDots: THREE.Mesh[] = [];
  private comDot!: THREE.Mesh;

  // Supersonic trail ribbon
  private trailPoints: THREE.Vector3[] = [];
  private trailLine!: THREE.Line;
  private readonly maxTrailPts = 36;

  private currentBodyIndex = -1;
  private wheelSpinAngle = 0;

  private tmpMat4 = new THREE.Matrix4();
  private tmpPos = new THREE.Vector3();
  private tmpBallPos = new THREE.Vector3();
  private tmpContact = new THREE.Vector3();
  private tmpHard = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.group.add(this.bodyMeshGroup);
    this.buildBoostFlame();
    this.buildBallArrow();
    this.buildDebugHelpers();
    this.buildSupersonicTrail(scene);
    this.rebuildBody(0);
    scene.add(this.group);
    scene.add(this.debugGroup);
  }

  private buildBoostFlame(): void {
    const geo = new THREE.ConeGeometry(13, 72, 10);
    // Point cone backward along +Z local (since -Z is forward)
    geo.rotateX(Math.PI / 2);
    geo.translate(0, 0, 36);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xff9f1c,
      transparent: true,
      opacity: 0.9,
    });
    this.boostFlame = new THREE.Mesh(geo, mat);
    this.boostFlame.visible = false;
    this.group.add(this.boostFlame);

    this.boostLight = new THREE.PointLight(0xff8c00, 0, 280);
    this.group.add(this.boostLight);
  }

  private buildBallArrow(): void {
    // Grounded floating indicator arrow above car pointing toward the ball when in Car Cam
    const shape = new THREE.ConeGeometry(12, 34, 4);
    shape.rotateX(-Math.PI / 2); // points along -Z
    const mat = new THREE.MeshBasicMaterial({
      color: 0xf8fafc,
      transparent: true,
      opacity: 0.85,
    });
    const cone = new THREE.Mesh(shape, mat);
    cone.position.set(0, 0, -56);
    this.ballArrowGroup.add(cone);
    this.ballArrowGroup.visible = false;
    this.group.add(this.ballArrowGroup);
  }

  private buildDebugHelpers(): void {
    this.debugGroup.visible = false;

    const comGeo = new THREE.SphereGeometry(6, 10, 10);
    const comMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, depthTest: false });
    this.comDot = new THREE.Mesh(comGeo, comMat);
    this.comDot.renderOrder = 999;
    this.debugGroup.add(this.comDot);

    const dotGeo = new THREE.SphereGeometry(5.5, 8, 8);
    for (let i = 0; i < 4; i++) {
      const lineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(),
        new THREE.Vector3(),
      ]);
      const lineMat = new THREE.LineBasicMaterial({ color: 0x22c55e, depthTest: false });
      const line = new THREE.Line(lineGeo, lineMat);
      line.renderOrder = 998;
      this.debugGroup.add(line);
      this.rayLines.push(line);

      const dotMat = new THREE.MeshBasicMaterial({ color: 0x22c55e, depthTest: false });
      const dot = new THREE.Mesh(dotGeo, dotMat);
      dot.renderOrder = 999;
      this.debugGroup.add(dot);
      this.contactDots.push(dot);
    }
  }

  private buildSupersonicTrail(scene: THREE.Scene): void {
    const geo = new THREE.BufferGeometry();
    const positions = new Float32Array(this.maxTrailPts * 3);
    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
    const mat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.75,
    });
    this.trailLine = new THREE.Line(geo, mat);
    this.trailLine.frustumCulled = false;
    scene.add(this.trailLine);
  }

  public rebuildBody(bodyIndex: number): void {
    if (bodyIndex === this.currentBodyIndex) return;
    this.currentBodyIndex = bodyIndex;

    // Clear old meshes
    while (this.bodyMeshGroup.children.length > 0) {
      const child = this.bodyMeshGroup.children[0];
      this.bodyMeshGroup.remove(child);
    }
    this.wheelMeshes = [];

    const spec: CarBodySpec = CAR_BODIES[bodyIndex] ?? CAR_BODIES[0];
    // RocketSim hitboxSize = [length(X_rl), width(Y_rl), height(Z_rl)]
    // Three.js car local axes: +X = Right(Y_rl), +Y = Up(Z_rl), -Z = Forward(X_rl)
    const [len, wid, hgt] = spec.hitboxSize;
    const [ox, oy, oz] = spec.hitboxOffset;
    const localCenter = new THREE.Vector3(oy, oz, -ox);

    // 1. Sleek low-poly chassis scaled directly to the exact Bullet hitbox bounds so visual reads 1:1 with physics!
    const primaryMat = new THREE.MeshStandardMaterial({
      color: 0x0ea5e9,
      roughness: 0.32,
      metalness: 0.45,
    });
    const darkMat = new THREE.MeshStandardMaterial({
      color: 0x0f172a,
      roughness: 0.55,
      metalness: 0.3,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      emissive: 0x0284c7,
      emissiveIntensity: 0.25,
      roughness: 0.12,
      metalness: 0.85,
    });
    const accentMat = new THREE.MeshStandardMaterial({
      color: 0xf8fafc,
      emissive: 0x38bdf8,
      emissiveIntensity: 0.35,
      roughness: 0.3,
    });

    // Main lower hull aligned accurately to hitbox bottom/front/back
    const lowerH = hgt * 0.58;
    const lowerGeo = new THREE.BoxGeometry(wid * 0.94, lowerH, len * 0.98);
    const lowerMesh = new THREE.Mesh(lowerGeo, primaryMat);
    lowerMesh.position.set(localCenter.x, localCenter.y - (hgt - lowerH) * 0.5, localCenter.z);
    lowerMesh.castShadow = true;
    this.bodyMeshGroup.add(lowerMesh);

    // Upper cabin / canopy (taller for Octane/Merc, sleeker for Dominus/Plank/Breakout)
    const cabinH = hgt * 0.44;
    const cabinLen = bodyIndex === 5 ? len * 0.72 : bodyIndex === 0 || bodyIndex === 4 ? len * 0.48 : len * 0.44;
    const cabinW = wid * 0.74;
    const cabinGeo = new THREE.BoxGeometry(cabinW, cabinH, cabinLen);
    const cabinMesh = new THREE.Mesh(cabinGeo, glassMat);
    cabinMesh.position.set(
      localCenter.x,
      localCenter.y + hgt * 0.5 - cabinH * 0.5,
      localCenter.z + len * 0.08
    );
    cabinMesh.castShadow = true;
    this.bodyMeshGroup.add(cabinMesh);

    // Nose bumper strip (bright crisp indicator of exact front hitbox plane!)
    const noseGeo = new THREE.BoxGeometry(wid * 0.88, lowerH * 0.45, 5);
    const noseMesh = new THREE.Mesh(noseGeo, accentMat);
    noseMesh.position.set(localCenter.x, localCenter.y - lowerH * 0.25, localCenter.z - len * 0.5 + 2.5);
    this.bodyMeshGroup.add(noseMesh);

    // Rear spoiler
    const spoilerGeo = new THREE.BoxGeometry(wid * 0.86, 4.5, 13);
    const spoilerMesh = new THREE.Mesh(spoilerGeo, darkMat);
    spoilerMesh.position.set(localCenter.x, localCenter.y + hgt * 0.46, localCenter.z + len * 0.44);
    this.bodyMeshGroup.add(spoilerMesh);

    // Exhaust booster nozzle at exact rear
    const nozzleGeo = new THREE.CylinderGeometry(8, 10, 12, 10);
    nozzleGeo.rotateX(Math.PI / 2);
    const nozzle = new THREE.Mesh(nozzleGeo, darkMat);
    nozzle.position.set(localCenter.x, localCenter.y - 2, localCenter.z + len * 0.5);
    this.bodyMeshGroup.add(nozzle);

    // Reposition boost flame right behind nozzle
    this.boostFlame.position.set(localCenter.x, localCenter.y - 2, localCenter.z + len * 0.5 + 4);
    this.boostLight.position.set(localCenter.x, localCenter.y + 4, localCenter.z + len * 0.5 + 28);

    // 2. Exact Bullet Hitbox Wireframe (1:1 match to btBoxShape!)
    const boxGeo = new THREE.BoxGeometry(wid, hgt, len);
    const edges = new THREE.EdgesGeometry(boxGeo);
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    });
    this.hitboxWireframe = new THREE.LineSegments(edges, wireMat);
    this.hitboxWireframe.position.copy(localCenter);
    this.hitboxWireframe.visible = this.debugGroup.visible;
    this.hitboxWireframe.renderOrder = 997;
    this.bodyMeshGroup.add(this.hitboxWireframe);

    // 3. 4 Wheels positioned from exact CarConfig connection points & radii
    // RocketSim wheel order: 0 = Front Right (i=0, left=false), 1 = Front Left (i=1, left=true),
    //                        2 = Back Right (i=2, left=false),  3 = Back Left (i=3, left=true)
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x111827, roughness: 0.85 });
    const rimMat = new THREE.MeshStandardMaterial({ color: 0x94a3b8, roughness: 0.3, metalness: 0.8 });

    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const isLeft = i % 2 === 1;
      const rad = isFront ? spec.frontWheelRadius : spec.backWheelRadius;
      const wheelW = isFront ? 13 : 16;

      const wGroup = new THREE.Group();
      const tireGeo = new THREE.CylinderGeometry(rad, rad, wheelW, 14);
      tireGeo.rotateZ(Math.PI / 2); // cylinder axle along local +X (right)
      const tire = new THREE.Mesh(tireGeo, tireMat);
      tire.castShadow = true;

      const rimGeo = new THREE.CylinderGeometry(rad * 0.58, rad * 0.58, wheelW + 1, 8);
      rimGeo.rotateZ(Math.PI / 2);
      const rim = new THREE.Mesh(rimGeo, rimMat);

      wGroup.add(tire, rim);
      const offset = isFront ? spec.frontWheelOffset : spec.backWheelOffset;
      const localX = (isLeft ? -offset[1] : offset[1]);
      const localY = offset[2] - 20;
      const localZ = -offset[0];
      wGroup.position.set(localX, localY, localZ);
      this.bodyMeshGroup.add(wGroup);
      this.wheelMeshes.push(wGroup);
    }
  }

  public setDebugVisible(visible: boolean): void {
    this.debugGroup.visible = visible;
    if (this.hitboxWireframe) {
      this.hitboxWireframe.visible = visible;
    }
  }

  public update(state: SimSnapshot, ballCam: boolean, dt: number): void {
    if (state.carBodyIndex !== this.currentBodyIndex) {
      this.rebuildBody(state.carBodyIndex);
    }

    // Position & exact orthonormal basis from RocketSim Bullet body
    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpPos);
    this.group.position.copy(this.tmpPos);

    rlRotToThreeMatrix4(state.carFwdRL, state.carRightRL, state.carUpRL, this.tmpMat4);
    this.group.quaternion.setFromRotationMatrix(this.tmpMat4);

    // Animate 4 wheels using exact live Bullet suspension lengths & steer angles!
    const spec = CAR_BODIES[state.carBodyIndex] ?? CAR_BODIES[0];
    this.wheelSpinAngle += (state.forwardSpeedUU / 14) * dt;

    for (let i = 0; i < 4; i++) {
      const wMesh = this.wheelMeshes[i];
      if (!wMesh) continue;
      const isFront = i < 2;
      const isLeft = i % 2 === 1;
      const offset = isFront ? spec.frontWheelOffset : spec.backWheelOffset;
      const wState = state.wheels[i];

      const localX = isLeft ? -offset[1] : offset[1];
      // Bullet wheel hardpoint is at offset[2] along local +Y, wheel center is suspensionLength below it
      const localY = offset[2] - wState.suspensionLength;
      const localZ = -offset[0];
      wMesh.position.set(localX, localY, localZ);

      // Negate steerAngle because local +Y rotation turns -Z toward -X (left), while +steerAngle is right!
      wMesh.rotation.order = 'YXZ';
      wMesh.rotation.y = isFront ? -wState.steerAngle : 0;
      wMesh.rotation.x = -this.wheelSpinAngle;
    }

    // Boost flame flicker
    this.boostFlame.visible = state.isBoosting;
    if (state.isBoosting) {
      const pulse = 0.85 + Math.random() * 0.35;
      this.boostFlame.scale.set(pulse, pulse, 0.9 + Math.random() * 0.45);
      this.boostLight.intensity = 2.8;
    } else {
      this.boostLight.intensity = 0;
    }

    // Ball-Cam directional indicator arrow (shown in Car Cam, pointing toward the ball)
    this.ballArrowGroup.visible = !ballCam;
    if (!ballCam) {
      rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpBallPos);
      // Convert ball position into car local space
      const localBall = this.tmpBallPos.clone().sub(this.tmpPos);
      localBall.applyQuaternion(this.group.quaternion.clone().invert());
      const yaw = Math.atan2(-localBall.x, -localBall.z);
      this.ballArrowGroup.position.set(0, 62, 0);
      this.ballArrowGroup.rotation.set(0, yaw, 0);
    }

    // Debug raycasts & contact points
    if (this.debugGroup.visible) {
      this.comDot.position.copy(this.tmpPos);
      for (let i = 0; i < 4; i++) {
        const w = state.wheels[i];
        rlPosToThree(w.hardPointRL[0], w.hardPointRL[1], w.hardPointRL[2], this.tmpHard);
        rlPosToThree(w.contactPointRL[0], w.contactPointRL[1], w.contactPointRL[2], this.tmpContact);

        const posAttr = this.rayLines[i].geometry.getAttribute('position') as THREE.BufferAttribute;
        posAttr.setXYZ(0, this.tmpHard.x, this.tmpHard.y, this.tmpHard.z);
        posAttr.setXYZ(1, this.tmpContact.x, this.tmpContact.y, this.tmpContact.z);
        posAttr.needsUpdate = true;

        const color = w.inContact ? 0x22c55e : 0xef4444;
        (this.rayLines[i].material as THREE.LineBasicMaterial).color.setHex(color);
        (this.contactDots[i].material as THREE.MeshBasicMaterial).color.setHex(color);
        this.contactDots[i].position.copy(this.tmpContact);
        this.contactDots[i].visible = w.inContact;
      }

      // Highlight hitbox wireframe bright emerald when car has a Flip Reset!
      const hbMat = this.hitboxWireframe.material as THREE.LineBasicMaterial;
      hbMat.color.setHex(state.hasFlipReset ? 0x22c55e : state.isFlipping ? 0xf59e0b : 0x38bdf8);
    }

    // Supersonic trail
    if (state.isSupersonic) {
      this.trailPoints.push(this.tmpPos.clone());
      if (this.trailPoints.length > this.maxTrailPts) {
        this.trailPoints.shift();
      }
    } else if (this.trailPoints.length > 0) {
      this.trailPoints.shift();
    }

    const trailAttr = this.trailLine.geometry.getAttribute('position') as THREE.BufferAttribute;
    const n = this.trailPoints.length;
    if (n >= 2) {
      this.trailLine.visible = true;
      for (let i = 0; i < this.maxTrailPts; i++) {
        const pt = this.trailPoints[Math.min(i, n - 1)];
        trailAttr.setXYZ(i, pt.x, pt.y + 8, pt.z);
      }
      trailAttr.needsUpdate = true;
    } else {
      this.trailLine.visible = false;
    }
  }
}
