import * as THREE from 'three';
import { SimSnapshot, rlPosToThree } from '../physics/simClient';
import { CarRenderer } from './carRenderer';
import { GoalExplosionKind } from '../cosmetics/catalog';

interface Particle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  startSize: number;
  endSize: number;
  r: number;
  g: number;
  b: number;
  gravity: number;
  drag: number;
}

interface Shockwave {
  mesh: THREE.Mesh;
  age: number;
  life: number;
  maxScale: number;
  baseOpacity: number;
}

class RibbonTrail {
  public readonly mesh: THREE.Mesh;
  private readonly ring: THREE.Vector3[];
  private head = 0;
  private count = 0;
  private readonly maxPts: number;
  private readonly halfWidth: number;
  private readonly crossed: boolean;
  private positions: Float32Array;
  private colors: Float32Array;
  private baseColor: THREE.Color;
  private tmpSide = new THREE.Vector3();
  private tmpUp = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  private upVec = new THREE.Vector3(0, 1, 0);

  constructor(
    scene: THREE.Scene,
    maxPts: number,
    halfWidth: number,
    colorHex: number,
    opacity = 0.75,
    crossed = false
  ) {
    this.maxPts = maxPts;
    this.halfWidth = halfWidth;
    this.crossed = crossed;
    this.baseColor = new THREE.Color(colorHex);
    this.ring = Array.from({ length: maxPts }, () => new THREE.Vector3());

    const vertsPerPt = crossed ? 4 : 2;
    const vertCount = maxPts * vertsPerPt;
    this.positions = new Float32Array(vertCount * 3);
    this.colors = new Float32Array(vertCount * 3);

    const indices: number[] = [];
    for (let i = 0; i < maxPts - 1; i++) {
      const a = i * vertsPerPt;
      const b = a + 1;
      const c = a + vertsPerPt;
      const d = c + 1;
      indices.push(a, b, c, b, d, c);
      if (crossed) {
        const a2 = a + 2;
        const b2 = a + 3;
        const c2 = c + 2;
        const d2 = c + 3;
        indices.push(a2, b2, c2, b2, d2, c2);
      }
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    geo.setIndex(indices);

    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 4;
    scene.add(this.mesh);
  }

  public setColor(colorHex: number): void {
    this.baseColor.setHex(colorHex);
  }

  public setOpacity(opacity: number): void {
    (this.mesh.material as THREE.MeshBasicMaterial).opacity = opacity;
  }

  public clear(): void {
    this.head = 0;
    this.count = 0;
    this.mesh.visible = false;
  }

  private getPoint(logicalIdx: number): THREE.Vector3 {
    const start = (this.head - this.count + this.maxPts) % this.maxPts;
    return this.ring[(start + logicalIdx) % this.maxPts];
  }

  public push(point: THREE.Vector3, active: boolean): void {
    if (active) {
      if (this.count === 0 || this.getPoint(this.count - 1).distanceToSquared(point) > 16) {
        this.ring[this.head].copy(point);
        this.head = (this.head + 1) % this.maxPts;
        if (this.count < this.maxPts) this.count++;
      }
    } else if (this.count > 0) {
      this.count--;
    }

    const n = this.count;
    if (n < 2) {
      this.mesh.visible = false;
      return;
    }

    this.mesh.visible = true;
    const posAttr = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = this.mesh.geometry.getAttribute('color') as THREE.BufferAttribute;
    const vertsPerPt = this.crossed ? 4 : 2;

    for (let i = 0; i < this.maxPts; i++) {
      const idx = i < n ? i : n - 1;
      const p = this.getPoint(idx);
      const pNext = this.getPoint(idx + 1 < n ? idx + 1 : n - 1);
      const pPrev = this.getPoint(idx > 0 ? idx - 1 : 0);

      this.tmpDir.subVectors(pNext, pPrev);
      if (this.tmpDir.lengthSq() < 1e-4) this.tmpDir.set(0, 0, -1);
      else this.tmpDir.normalize();

      this.tmpSide.crossVectors(this.tmpDir, this.upVec);
      if (this.tmpSide.lengthSq() < 1e-4) this.tmpSide.set(1, 0, 0);
      else this.tmpSide.normalize();

      const t = i < n ? i / (n - 1) : 1.0;
      const w = this.halfWidth * t;
      const fade = t * t;

      const r = this.baseColor.r * fade;
      const g = this.baseColor.g * fade;
      const b = this.baseColor.b * fade;

      const v0 = i * vertsPerPt;
      const v1 = v0 + 1;

      this.positions[v0 * 3 + 0] = p.x - this.tmpSide.x * w;
      this.positions[v0 * 3 + 1] = p.y - this.tmpSide.y * w;
      this.positions[v0 * 3 + 2] = p.z - this.tmpSide.z * w;

      this.positions[v1 * 3 + 0] = p.x + this.tmpSide.x * w;
      this.positions[v1 * 3 + 1] = p.y + this.tmpSide.y * w;
      this.positions[v1 * 3 + 2] = p.z + this.tmpSide.z * w;

      this.colors[v0 * 3 + 0] = r;
      this.colors[v0 * 3 + 1] = g;
      this.colors[v0 * 3 + 2] = b;
      this.colors[v1 * 3 + 0] = r;
      this.colors[v1 * 3 + 1] = g;
      this.colors[v1 * 3 + 2] = b;

      if (this.crossed) {
        this.tmpUp.crossVectors(this.tmpSide, this.tmpDir).normalize();
        const v2 = v0 + 2;
        const v3 = v0 + 3;
        this.positions[v2 * 3 + 0] = p.x - this.tmpUp.x * w;
        this.positions[v2 * 3 + 1] = p.y - this.tmpUp.y * w;
        this.positions[v2 * 3 + 2] = p.z - this.tmpUp.z * w;

        this.positions[v3 * 3 + 0] = p.x + this.tmpUp.x * w;
        this.positions[v3 * 3 + 1] = p.y + this.tmpUp.y * w;
        this.positions[v3 * 3 + 2] = p.z + this.tmpUp.z * w;

        this.colors[v2 * 3 + 0] = r;
        this.colors[v2 * 3 + 1] = g;
        this.colors[v2 * 3 + 2] = b;
        this.colors[v3 * 3 + 0] = r;
        this.colors[v3 * 3 + 1] = g;
        this.colors[v3 * 3 + 2] = b;
      }
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }
}

function createSoftParticleTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  // Crisp pinpoint metallic core with steep falloff so sparks look razor-sharp like RL
  const g = ctx.createRadialGradient(size / 2, size / 2, 0.5, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,248,230,0.92)');
  g.addColorStop(0.42, 'rgba(255,205,130,0.36)');
  g.addColorStop(0.72, 'rgba(255,150,70,0.08)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Boost trail particles live this much longer than other sparks, for a longer visible trail */
const BOOST_LIFE = 1.6;

export class VFXManager {
  private readonly maxParticles = 900;
  private particles: Particle[] = [];
  private cursor = 0;
  private activeParticleCount = 0;

  private particleGeo: THREE.BufferGeometry;
  private particlePos: Float32Array;
  private particleCol: Float32Array;
  private particleSize: Float32Array;
  private particlePoints: THREE.Points;
  private particleMat: THREE.ShaderMaterial;

  private supersonicTrailL: RibbonTrail;
  private supersonicTrailR: RibbonTrail;
  private ballTrail: RibbonTrail;

  private shockwaves: Shockwave[] = [];
  private shockwaveGeo: THREE.RingGeometry;
  private goalSphere: THREE.Mesh;
  private goalSphereAge = -1;

  // Exposed for main.ts's single shared dynamic PointLight (no duplicate PointLight in scene!)
  public goalFlashIntensity = 0;
  public goalFlashColor = 0xffffff;
  public readonly goalFlashPos = new THREE.Vector3();

  private scene: THREE.Scene;
  private elapsedTime = 0;
  private lastBallRingTime = -10;
  private lastBallSparkTime = -10;
  private boostSpawnAccum = 0;
  /** Garage preview: emit the local boost trail while parked */
  public previewBoost = false;
  private boostRingAccum = new WeakMap<CarRenderer, number>();
  private boostRibbons = new Map<CarRenderer, RibbonTrail>();
  private tmpMidNozzle = new THREE.Vector3();
  private tmpColA = new THREE.Color();
  private tmpColB = new THREE.Color();
  /** Delayed bursts for multi-stage goal explosions (fireworks, singularity) */
  private pendingBursts: Array<{ t: number; pos: THREE.Vector3; kind: 'firework' | 'implodePop'; color: number }> = [];
  private bolts: Array<{ mesh: THREE.Line; age: number; life: number }> = [];
  private driftSpawnAccum = 0;
  private scrapeSpawnAccum = 0;

  private tmpCarPos = new THREE.Vector3();
  private tmpCarVel = new THREE.Vector3();
  private tmpCarFwd = new THREE.Vector3();
  private tmpCarRight = new THREE.Vector3();
  private tmpCarUp = new THREE.Vector3();
  private tmpBallPos = new THREE.Vector3();
  private tmpHitPos = new THREE.Vector3();
  private tmpNormal = new THREE.Vector3();
  private tmpEmitPos = new THREE.Vector3();
  private tmpEmitVel = new THREE.Vector3();
  private tmpLookTarget = new THREE.Vector3();

  public getActiveShockwaveCount(): number {
    return this.shockwaves.length;
  }

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    for (let i = 0; i < this.maxParticles; i++) {
      this.particles.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        life: 0.4,
        startSize: 12,
        endSize: 2,
        r: 1,
        g: 0.7,
        b: 0.2,
        gravity: 0,
        drag: 2.0,
      });
    }

    this.particlePos = new Float32Array(this.maxParticles * 3);
    this.particleCol = new Float32Array(this.maxParticles * 3);
    this.particleSize = new Float32Array(this.maxParticles);

    this.particleGeo = new THREE.BufferGeometry();
    this.particleGeo.setAttribute('position', new THREE.BufferAttribute(this.particlePos, 3));
    this.particleGeo.setAttribute('color', new THREE.BufferAttribute(this.particleCol, 3));
    this.particleGeo.setAttribute('aSize', new THREE.BufferAttribute(this.particleSize, 1));

    this.particleMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: createSoftParticleTexture() },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) },
      },
      vertexShader: `
        attribute float aSize;
        varying vec3 vColor;
        uniform float uPixelRatio;
        void main() {
          vColor = color;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * uPixelRatio * (420.0 / max(-mvPosition.z, 24.0)), 0.0, 74.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        varying vec3 vColor;
        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          if (tex.a < 0.025) discard;
          gl_FragColor = vec4(vColor * tex.rgb, tex.a);
        }
      `,
      transparent: true,
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.particlePoints = new THREE.Points(this.particleGeo, this.particleMat);
    this.particlePoints.frustumCulled = false;
    this.particlePoints.visible = false;
    this.particlePoints.renderOrder = 6;
    scene.add(this.particlePoints);

    this.supersonicTrailL = new RibbonTrail(scene, 26, 6.2, 0x38bdf8, 0.85, false);
    this.supersonicTrailR = new RibbonTrail(scene, 26, 6.2, 0x38bdf8, 0.85, false);
    this.ballTrail = new RibbonTrail(scene, 28, 36, 0xf8fafc, 0.52, true);

    // Thinner, crisper RL-style shockwave ring
    this.shockwaveGeo = new THREE.RingGeometry(21, 26.5, 28);

    const sphereGeo = new THREE.SphereGeometry(1, 20, 14);
    const sphereMat = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.goalSphere = new THREE.Mesh(sphereGeo, sphereMat);
    this.goalSphere.visible = false;
    this.goalSphere.renderOrder = 7;
    scene.add(this.goalSphere);
  }

  public setPixelRatio(pr: number): void {
    this.particleMat.uniforms.uPixelRatio.value = pr;
  }

  public clearTrails(): void {
    this.supersonicTrailL.clear();
    this.supersonicTrailR.clear();
    this.ballTrail.clear();
    this.goalSphereAge = -1;
    this.goalSphere.visible = false;
    this.goalFlashIntensity = 0;
    for (const r of this.boostRibbons.values()) r.clear();
    this.pendingBursts.length = 0;
  }

  private spawnParticle(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    life: number,
    startSize: number,
    endSize: number,
    r: number,
    g: number,
    b: number,
    gravity = 0,
    drag = 2.0
  ): void {
    const p = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxParticles;
    if (!p.active) this.activeParticleCount++;
    p.active = true;
    p.pos.copy(pos);
    p.vel.copy(vel);
    p.age = 0;
    p.life = life;
    p.startSize = startSize;
    p.endSize = endSize;
    p.r = r;
    p.g = g;
    p.b = b;
    p.gravity = gravity;
    p.drag = drag;
  }

  private spawnShockwave(
    pos: THREE.Vector3,
    normal: THREE.Vector3,
    colorHex: number,
    maxScale: number,
    life: number,
    initialOpacity = 0.78
  ): void {
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: initialOpacity,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.shockwaveGeo, mat);
    mesh.position.copy(pos);
    if (normal.lengthSq() > 0.001) {
      this.tmpLookTarget.copy(pos).add(normal);
      mesh.lookAt(this.tmpLookTarget);
    }
    mesh.renderOrder = 7;
    this.scene.add(mesh);
    this.shockwaves.push({ mesh, age: 0, life, maxScale, baseOpacity: initialOpacity });
  }

  // Iconic RL jump & flip/dodge shockwave + crisp radial air burst
  public triggerJumpBurst(state: SimSnapshot, isDoubleOrFlip: boolean): void {
    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpCarPos);
    this.tmpCarFwd.set(-state.carFwdRL[0], state.carFwdRL[2], -state.carFwdRL[1]).normalize();
    this.tmpCarRight.set(-state.carRightRL[0], state.carRightRL[2], -state.carRightRL[1]).normalize();
    this.tmpCarUp.set(-state.carUpRL[0], state.carUpRL[2], -state.carUpRL[1]).normalize();
    this.tmpCarVel.set(-state.carVelRL[0], state.carVelRL[2], -state.carVelRL[1]);

    // Ring sits just beneath the chassis underside along car Up
    this.tmpEmitPos.copy(this.tmpCarPos).addScaledVector(this.tmpCarUp, isDoubleOrFlip ? -8 : -14);

    if (isDoubleOrFlip) {
      // Crisp bright cyan-white RL dodge / double-jump shockwave ring + radial vapor burst
      this.spawnShockwave(this.tmpEmitPos, this.tmpCarUp, 0xe0f2fe, 3.2, 0.24, 0.75);
      const count = 14;
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2 + Math.random() * 0.25;
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const spd = 240 + Math.random() * 210;
        this.tmpEmitVel
          .copy(this.tmpCarVel)
          .multiplyScalar(0.35)
          .addScaledVector(this.tmpCarRight, c * spd)
          .addScaledVector(this.tmpCarFwd, s * spd)
          .addScaledVector(this.tmpCarUp, -70 - Math.random() * 60);
        this.spawnParticle(
          this.tmpEmitPos,
          this.tmpEmitVel,
          0.16 + Math.random() * 0.12,
          7.5 + Math.random() * 3.0,
          1.2,
          0.82,
          0.94,
          1.0,
          0,
          5.2
        );
      }
    } else {
      // Subtle grounded jump dust/air ring under wheels
      this.spawnShockwave(this.tmpEmitPos, this.tmpCarUp, 0xdbeafe, 1.9, 0.20, 0.52);
      const count = 9;
      for (let i = 0; i < count; i++) {
        const ang = (i / count) * Math.PI * 2 + Math.random() * 0.35;
        const c = Math.cos(ang);
        const s = Math.sin(ang);
        const spd = 140 + Math.random() * 140;
        this.tmpEmitVel
          .copy(this.tmpCarVel)
          .multiplyScalar(0.25)
          .addScaledVector(this.tmpCarRight, c * spd)
          .addScaledVector(this.tmpCarFwd, s * spd)
          .addScaledVector(this.tmpCarUp, 25 + Math.random() * 45);
        this.spawnParticle(
          this.tmpEmitPos,
          this.tmpEmitVel,
          0.18 + Math.random() * 0.12,
          9.5 + Math.random() * 3.5,
          1.8,
          0.62,
          0.72,
          0.68,
          -120,
          4.8
        );
      }
    }
  }

  // Grounded landing impact dust puff scaled by vertical impact speed (adds tangible weight!)
  public triggerLandingDust(state: SimSnapshot, impactSpeedUU: number): void {
    const intensity = Math.min(Math.max((impactSpeedUU - 160) / 720, 0.15), 1.0);
    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpCarPos);
    this.tmpCarFwd.set(-state.carFwdRL[0], state.carFwdRL[2], -state.carFwdRL[1]).normalize();
    this.tmpCarRight.set(-state.carRightRL[0], state.carRightRL[2], -state.carRightRL[1]).normalize();
    this.tmpNormal.set(-state.groundNormalRL[0], state.groundNormalRL[2], -state.groundNormalRL[1]).normalize();
    this.tmpEmitPos.copy(this.tmpCarPos).addScaledVector(this.tmpNormal, -15);

    if (intensity > 0.35) {
      this.spawnShockwave(this.tmpEmitPos, this.tmpNormal, 0xcbd5e1, 1.4 + intensity * 1.4, 0.22, 0.45);
    }

    const count = Math.round(7 + intensity * 10);
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.3;
      const spd = (110 + Math.random() * 170) * (0.55 + intensity * 0.65);
      this.tmpEmitVel
        .set(0, 0, 0)
        .addScaledVector(this.tmpCarRight, Math.cos(ang) * spd)
        .addScaledVector(this.tmpCarFwd, Math.sin(ang) * spd)
        .addScaledVector(this.tmpNormal, 35 + Math.random() * 65 * intensity);
      this.spawnParticle(
        this.tmpEmitPos,
        this.tmpEmitVel,
        0.20 + Math.random() * 0.16,
        9 + intensity * 6,
        2.0,
        0.58,
        0.64,
        0.60,
        -180,
        4.4
      );
    }
  }

  // Subtle crisp RL supersonic boom ring when crossing 2200 UU/s
  public triggerSupersonicBurst(state: SimSnapshot): void {
    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpCarPos);
    this.tmpCarFwd.set(-state.carFwdRL[0], state.carFwdRL[2], -state.carFwdRL[1]).normalize();
    this.tmpEmitPos.copy(this.tmpCarPos).addScaledVector(this.tmpCarFwd, -44);
    this.spawnShockwave(this.tmpEmitPos, this.tmpCarFwd, 0x7dd3fc, 2.4, 0.20, 0.46);
  }

  public triggerBallHit(state: SimSnapshot, intensity01: number, impactSpeedUU?: number): boolean {
    const extraSpd =
      impactSpeedUU ??
      Math.hypot(
        state.lastBallHitExtraVel[0],
        state.lastBallHitExtraVel[1],
        state.lastBallHitExtraVel[2]
      );

    rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpBallPos);
    const rx = state.lastBallHitRelPosRL[0];
    const ry = state.lastBallHitRelPosRL[1];
    const rz = state.lastBallHitRelPosRL[2];
    const hasRel = rx * rx + ry * ry + rz * rz > 1;
    if (hasRel) {
      rlPosToThree(
        state.ballPosRL[0] + rx,
        state.ballPosRL[1] + ry,
        state.ballPosRL[2] + rz,
        this.tmpHitPos
      );
      this.tmpNormal.subVectors(this.tmpHitPos, this.tmpBallPos).normalize();
    } else {
      this.tmpHitPos.copy(this.tmpBallPos);
      this.tmpNormal.set(0, 1, 0);
    }

    // Dribble carry suppression: gentle hood/roof touches (< 260 UU/s impulse) NEVER spawn shockwave rings,
    // and only emit rare tiny micro-sparks so dribbling stays clean & readable!
    if (extraSpd < 260) {
      if (this.elapsedTime - this.lastBallSparkTime >= 0.18) {
        this.lastBallSparkTime = this.elapsedTime;
        for (let i = 0; i < 3; i++) {
          this.tmpEmitVel.set(Math.random() - 0.5, Math.random() * 0.6 + 0.1, Math.random() - 0.5).normalize();
          this.tmpEmitVel.multiplyScalar(140 + Math.random() * 180);
          this.spawnParticle(
            this.tmpHitPos,
            this.tmpEmitVel,
            0.12 + Math.random() * 0.08,
            3.6,
            0.5,
            0.78,
            0.9,
            1.0,
            -480,
            3.8
          );
        }
      }
      return false;
    }

    // Genuine hit/shot: enforce ring cooldown (240ms normal, 130ms power shot) & cap concurrent rings
    const ringCooldown = extraSpd > 900 ? 0.13 : 0.24;
    let spawnedRing = false;
    if (this.elapsedTime - this.lastBallRingTime >= ringCooldown && this.shockwaves.length < 3) {
      this.lastBallRingTime = this.elapsedTime;
      const scale = 1.6 + intensity01 * 3.2;
      const ringColor =
        state.gameMode === 'heatseeker'
          ? 0xd946ef
          : state.gameMode === 'dropshot' && state.dsTargetDir !== 0
            ? state.dsTargetDir > 0
              ? 0x38bdf8
              : 0xf97316
            : intensity01 > 0.55
              ? 0xfbbf24
              : 0x7dd3fc;
      this.spawnShockwave(this.tmpHitPos, this.tmpNormal, ringColor, scale, 0.22, 0.72);
      spawnedRing = true;
    }

    // Small, crisp metallic RL ball-hit sparks (throttled on multi-tick contact)
    if (this.elapsedTime - this.lastBallSparkTime >= 0.075) {
      this.lastBallSparkTime = this.elapsedTime;
      const sparkCount = Math.round(7 + intensity01 * 16);
      for (let i = 0; i < sparkCount; i++) {
        this.tmpEmitVel.set(Math.random() - 0.5, Math.random() - 0.32, Math.random() - 0.5).normalize();
        const spd = 280 + Math.random() * (400 + intensity01 * 820);
        this.tmpEmitVel.multiplyScalar(spd);
        const hot = Math.random() > 0.32;
        this.spawnParticle(
          this.tmpHitPos,
          this.tmpEmitVel,
          0.15 + Math.random() * 0.16,
          5.8 + intensity01 * 4.2,
          0.7,
          hot ? 1.0 : 0.42,
          hot ? 0.78 + Math.random() * 0.2 : 0.88,
          hot ? 0.25 : 1.0,
          -680,
          3.4
        );
      }
    }
    return spawnedRing;
  }

  public triggerGoalExplosion(state: SimSnapshot, kind: GoalExplosionKind = 'classic'): void {
    if (kind !== 'classic') {
      this.triggerStyledGoalExplosion(state, kind);
      return;
    }
    this.ballTrail.clear();
    const ox = state.goalExplosionOriginRL[0] || state.ballPosRL[0];
    const oy = state.goalExplosionOriginRL[1] || state.ballPosRL[1];
    const oz = state.goalExplosionOriginRL[2] || state.ballPosRL[2];
    rlPosToThree(ox, oy, oz, this.tmpBallPos);
    const isOrangeNet = state.goalScoredTeam === 1;
    const primaryHex = isOrangeNet ? 0xf97316 : 0x38bdf8;
    const secondaryHex = isOrangeNet ? 0xfef08a : 0xe0f2fe;

    this.goalSphere.position.copy(this.tmpBallPos);
    this.goalSphere.scale.setScalar(40);
    this.goalSphere.visible = true;
    (this.goalSphere.material as THREE.MeshBasicMaterial).color.setHex(primaryHex);
    this.goalSphereAge = 0;

    this.goalFlashPos.copy(this.tmpBallPos);
    this.goalFlashColor = primaryHex;
    this.goalFlashIntensity = 20;

    this.tmpNormal.set(0, 0, 1);
    this.spawnShockwave(this.tmpBallPos, this.tmpNormal, secondaryHex, 40, 0.55);
    this.tmpNormal.set(0, 1, 0);
    this.spawnShockwave(this.tmpBallPos, this.tmpNormal, primaryHex, 48, 0.65);

    const colA = new THREE.Color(primaryHex);
    const colB = new THREE.Color(secondaryHex);
    // Tighter, crisper goal explosion spark shower
    for (let i = 0; i < 115; i++) {
      this.tmpEmitVel.set(Math.random() - 0.5, Math.random() - 0.25, Math.random() - 0.5).normalize();
      this.tmpEmitVel.z += isOrangeNet ? 0.55 : -0.55;
      this.tmpEmitVel.normalize().multiplyScalar(720 + Math.random() * 2350);
      const c = i % 3 === 0 ? colB : colA;
      this.spawnParticle(
        this.tmpBallPos,
        this.tmpEmitVel,
        0.62 + Math.random() * 0.72,
        16 + Math.random() * 14,
        1.8,
        c.r,
        c.g,
        c.b,
        -440,
        1.6
      );
    }
  }


  private goalOrigin(state: SimSnapshot): THREE.Vector3 {
    const ox = state.goalExplosionOriginRL[0] || state.ballPosRL[0];
    const oy = state.goalExplosionOriginRL[1] || state.ballPosRL[1];
    const oz = state.goalExplosionOriginRL[2] || state.ballPosRL[2];
    return rlPosToThree(ox, oy, oz, new THREE.Vector3());
  }

  private triggerStyledGoalExplosion(state: SimSnapshot, kind: GoalExplosionKind): void {
    this.ballTrail.clear();
    const origin = this.goalOrigin(state);
    const isOrangeNet = state.goalScoredTeam === 1;
    const teamHex = isOrangeNet ? 0xf97316 : 0x38bdf8;
    // Push effects slightly out of the net toward the field so they're visible
    const towardField = isOrangeNet ? 1 : -1; // RL +Y (orange net) maps to three -Z, so the field is +Z from it
    const fieldDir = new THREE.Vector3(0, 0, towardField);
    this.goalFlashPos.copy(origin);

    const burst = (pos: THREE.Vector3, count: number, speed: number, colors: number[], life: number, size: number, gravity: number, drag: number) => {
      for (let i = 0; i < count; i++) {
        this.tmpEmitVel.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(speed * (0.55 + Math.random() * 0.45));
        this.tmpColA.setHex(colors[i % colors.length]);
        this.spawnParticle(pos, this.tmpEmitVel, life * (0.7 + Math.random() * 0.5), size, size * 0.15, this.tmpColA.r, this.tmpColA.g, this.tmpColA.b, gravity, drag);
      }
    };

    switch (kind) {
      case 'fireworks': {
        this.goalFlashColor = 0xfff1c1;
        this.goalFlashIntensity = 12;
        const palette = [0xf472b6, 0xfacc15, 0x60a5fa, 0x34d399, 0xf97316, 0xc084fc];
        for (let k = 0; k < 7; k++) {
          const pos = origin.clone().add(new THREE.Vector3((Math.random() - 0.5) * 1400, 500 + Math.random() * 700, fieldDir.z * (300 + Math.random() * 700)));
          // rising streak
          this.tmpEmitVel.copy(pos).sub(origin).multiplyScalar(1.6);
          this.spawnParticle(origin, this.tmpEmitVel, 0.6, 14, 4, 1, 0.9, 0.6, 0, 0.4);
          this.pendingBursts.push({ t: 0.45 + k * 0.12, pos, kind: 'firework', color: palette[k % palette.length] });
        }
        break;
      }
      case 'dome': {
        this.goalFlashColor = 0x7dd3fc;
        this.goalFlashIntensity = 18;
        this.goalSphere.position.copy(origin);
        this.goalSphere.visible = true;
        (this.goalSphere.material as THREE.MeshBasicMaterial).color.setHex(0x7dd3fc);
        this.goalSphereAge = 0;
        for (let r = 0; r < 4; r++) {
          const n = new THREE.Vector3(Math.random() - 0.5, Math.random(), Math.random() - 0.5).normalize();
          this.spawnShockwave(origin, n, 0xe0f2fe, 55 + r * 10, 0.7 + r * 0.15, 0.85);
        }
        burst(origin, 120, 1800, [0xe0f2fe, 0x38bdf8, 0xffffff], 0.8, 9, -60, 2.2);
        break;
      }
      case 'confetti': {
        this.goalFlashColor = 0xffffff;
        this.goalFlashIntensity = 10;
        const palette = [0xf43f5e, 0x22c55e, 0xeab308, 0x3b82f6, 0xa855f7, 0xf97316, 0xffffff];
        for (let i = 0; i < 380; i++) {
          this.tmpEmitVel.set((Math.random() - 0.5) * 1.4, 0.6 + Math.random() * 0.9, (Math.random() - 0.2) * 1.2 * towardField)
            .normalize()
            .multiplyScalar(900 + Math.random() * 1600);
          this.tmpColA.setHex(palette[i % palette.length]);
          this.spawnParticle(origin, this.tmpEmitVel, 2.2 + Math.random() * 1.6, 9, 7, this.tmpColA.r, this.tmpColA.g, this.tmpColA.b, -220, 2.6);
        }
        this.tmpNormal.set(0, 1, 0);
        this.spawnShockwave(origin, this.tmpNormal, 0xffffff, 30, 0.5);
        break;
      }
      case 'lightning': {
        this.goalFlashColor = 0xc4b5fd;
        this.goalFlashIntensity = 26;
        for (let b = 0; b < 6; b++) {
          const end = origin.clone().add(new THREE.Vector3((Math.random() - 0.5) * 500, -origin.y + 10, fieldDir.z * Math.random() * 400));
          const start = end.clone().add(new THREE.Vector3((Math.random() - 0.5) * 900, 1900, (Math.random() - 0.5) * 600));
          const pts: THREE.Vector3[] = [];
          const segs = 14;
          for (let i = 0; i <= segs; i++) {
            const t = i / segs;
            const p = start.clone().lerp(end, t);
            if (i > 0 && i < segs) p.add(new THREE.Vector3((Math.random() - 0.5) * 160, 0, (Math.random() - 0.5) * 160));
            pts.push(p);
          }
          const geo = new THREE.BufferGeometry().setFromPoints(pts);
          const mat = new THREE.LineBasicMaterial({ color: b % 2 ? 0xffffff : 0xc4b5fd, transparent: true, opacity: 1, blending: THREE.AdditiveBlending, depthWrite: false });
          const line = new THREE.Line(geo, mat);
          line.renderOrder = 8;
          this.scene.add(line);
          this.bolts.push({ mesh: line, age: -b * 0.07, life: 0.55 });
          burst(end, 26, 900, [0xffffff, 0xc4b5fd], 0.45, 8, -500, 2.0);
        }
        this.tmpNormal.set(0, 1, 0);
        this.spawnShockwave(origin, this.tmpNormal, 0xc4b5fd, 44, 0.6);
        break;
      }
      case 'implode': {
        this.goalFlashColor = 0x7c3aed;
        this.goalFlashIntensity = 8;
        // Particles start on a shell and rush inward...
        for (let i = 0; i < 220; i++) {
          const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize();
          const start = origin.clone().addScaledVector(dir, 700 + Math.random() * 400);
          this.tmpEmitVel.copy(dir).multiplyScalar(-(1500 + Math.random() * 600));
          this.tmpColA.setHex(i % 3 === 0 ? 0xc4b5fd : 0x7c3aed);
          this.spawnParticle(start, this.tmpEmitVel, 0.5, 10, 3, this.tmpColA.r, this.tmpColA.g, this.tmpColA.b, 0, 0.2);
        }
        // ...then everything pops outward
        this.pendingBursts.push({ t: 0.55, pos: origin.clone(), kind: 'implodePop', color: 0xc4b5fd });
        break;
      }
      default:
        break;
    }
    void teamHex;
  }

  private updateStyledGoalEffects(dt: number): void {
    for (let i = this.pendingBursts.length - 1; i >= 0; i--) {
      const b = this.pendingBursts[i];
      b.t -= dt;
      if (b.t > 0) continue;
      this.pendingBursts.splice(i, 1);
      if (b.kind === 'firework') {
        this.tmpColB.setHex(b.color);
        for (let k = 0; k < 70; k++) {
          this.tmpEmitVel.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(520 + Math.random() * 260);
          this.spawnParticle(b.pos, this.tmpEmitVel, 1.1 + Math.random() * 0.6, 11, 2, this.tmpColB.r, this.tmpColB.g, this.tmpColB.b, -260, 1.4);
        }
        this.goalFlashPos.copy(b.pos);
        this.goalFlashColor = b.color;
        this.goalFlashIntensity = Math.max(this.goalFlashIntensity, 9);
      } else {
        this.goalFlashIntensity = 24;
        this.goalFlashColor = 0xe9d5ff;
        this.tmpNormal.set(0, 1, 0);
        this.spawnShockwave(b.pos, this.tmpNormal, 0xe9d5ff, 60, 0.7);
        this.tmpNormal.set(0, 0, 1);
        this.spawnShockwave(b.pos, this.tmpNormal, 0x7c3aed, 50, 0.8);
        for (let k = 0; k < 200; k++) {
          this.tmpEmitVel.set(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize().multiplyScalar(1200 + Math.random() * 2200);
          this.tmpColB.setHex(k % 2 ? 0xffffff : 0xa78bfa);
          this.spawnParticle(b.pos, this.tmpEmitVel, 0.7 + Math.random() * 0.6, 14, 2, this.tmpColB.r, this.tmpColB.g, this.tmpColB.b, -300, 1.5);
        }
      }
    }
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const bolt = this.bolts[i];
      bolt.age += dt;
      const mat = bolt.mesh.material as THREE.LineBasicMaterial;
      if (bolt.age >= bolt.life) {
        this.scene.remove(bolt.mesh);
        bolt.mesh.geometry.dispose();
        mat.dispose();
        this.bolts.splice(i, 1);
        continue;
      }
      bolt.mesh.visible = bolt.age >= 0;
      // flicker
      mat.opacity = bolt.age < 0 ? 0 : (1 - bolt.age / bolt.life) * (0.6 + 0.4 * Math.sin(bolt.age * 90));
    }
    if (this.goalFlashIntensity > 0 && this.goalSphereAge < 0) {
      this.goalFlashIntensity = Math.max(0, this.goalFlashIntensity - dt * 30);
    }
  }

  public triggerDemoExplosion(posRL: [number, number, number], victimTeam: 0 | 1): void {
    rlPosToThree(posRL[0], posRL[1], posRL[2], this.tmpHitPos);
    const primaryHex = victimTeam === 0 ? 0xff6a00 : 0xff4500;
    this.tmpNormal.set(0, 1, 0);
    this.spawnShockwave(this.tmpHitPos, this.tmpNormal, primaryHex, 14, 0.44);

    // Crisp smaller sparks + tighter fireball puffs
    for (let i = 0; i < 48; i++) {
      const isSpark = i % 3 !== 0;
      this.tmpEmitVel.set(Math.random() - 0.5, Math.random() * 0.9 + 0.15, Math.random() - 0.5)
        .normalize()
        .multiplyScalar(isSpark ? 450 + Math.random() * 1150 : 180 + Math.random() * 480);
      this.spawnParticle(
        this.tmpHitPos,
        this.tmpEmitVel,
        isSpark ? 0.28 + Math.random() * 0.30 : 0.35 + Math.random() * 0.32,
        isSpark ? 7.5 + Math.random() * 5.0 : 22 + Math.random() * 14,
        isSpark ? 1.0 : 4.0,
        1.0,
        isSpark ? 0.75 + Math.random() * 0.2 : 0.42 + Math.random() * 0.24,
        isSpark ? 0.24 : 0.08,
        isSpark ? -680 : -240,
        isSpark ? 2.4 : 2.8
      );
    }
  }

  public emitRemoteBoost(carRenderer: CarRenderer, isBoosting: boolean, dt: number): void {
    // Remote cars: derive forward from the exhaust anchors' motion-free layout (nozzles sit behind the car)
    carRenderer.group.getWorldDirection(this.tmpCarFwd).negate(); // Object3D faces +Z; car front is -Z
    this.tmpCarVel.set(0, 0, 0);
    this.emitBoostTrail(carRenderer, isBoosting, dt, this.tmpCarVel, this.tmpCarFwd, 0.55);
  }

  /** Emits the equipped boost trail's particles behind a car. `density` scales spawn rate (remote cars use less). */
  private emitBoostTrail(
    car: CarRenderer,
    boosting: boolean,
    dt: number,
    carVel: THREE.Vector3,
    carFwd: THREE.Vector3,
    density = 1
  ): void {
    const trail = car.boostTrail;
    const ribbon = trail.particles === 'ribbon' ? this.ensureBoostRibbon(car) : this.boostRibbons.get(car);
    this.tmpMidNozzle.copy(car.exhaustWorldLeft).add(car.exhaustWorldRight).multiplyScalar(0.5);
    if (ribbon) {
      if (trail.particles === 'ribbon') {
        ribbon.setColor(car.teamIndex === 0 ? 0x5aa8ff : 0xff8a3a);
        ribbon.push(this.tmpMidNozzle, boosting && dt > 0);
      } else {
        ribbon.clear();
      }
    }
    if (!boosting || dt <= 0) {
      if (density >= 1) this.boostSpawnAccum = 0;
      return;
    }
    const mid = trail.mid;
    const tail = trail.tail;
    const team = car.teamIndex === 0 ? [0.3, 0.6, 1.0] : [1.0, 0.55, 0.15];
    const cA = trail.teamTinted ? team : mid;
    const cB = trail.teamTinted ? team : tail;

    if (trail.particles === 'rings') {
      const acc = (this.boostRingAccum.get(car) ?? 0) + dt;
      if (acc >= 0.075) {
        this.spawnShockwave(this.tmpMidNozzle, carFwd, new THREE.Color(cA[0], cA[1], cA[2]).getHex(), 1.2, 0.32, 0.7);
        this.boostRingAccum.set(car, 0);
      } else {
        this.boostRingAccum.set(car, acc);
      }
    }

    const rate = { embers: 96, smoke: 70, pixels: 60, rings: 40, ribbon: 26, sparks: 120, bubbles: 55 }[trail.particles] * density;
    let accum = density >= 1 ? this.boostSpawnAccum : 0;
    accum += dt * rate;
    let n = Math.floor(accum);
    accum -= n;
    if (density >= 1) this.boostSpawnAccum = accum;
    else if (n === 0 && Math.random() < dt * rate) n = 1;
    n = Math.min(n, 14);

    for (let i = 0; i < n; i++) {
      const nozzle = Math.random() > 0.5 ? car.exhaustWorldLeft : car.exhaustWorldRight;
      const back = (min: number, span: number) =>
        this.tmpEmitVel.copy(carVel).multiplyScalar(0.32).addScaledVector(carFwd, -(min + Math.random() * span));
      const jitter = (amt: number) => {
        this.tmpEmitVel.x += (Math.random() - 0.5) * amt;
        this.tmpEmitVel.y += (Math.random() - 0.5) * amt;
        this.tmpEmitVel.z += (Math.random() - 0.5) * amt;
      };
      switch (trail.particles) {
        case 'smoke': {
          const isEmber = Math.random() < 0.3;
          back(isEmber ? 420 : 160, isEmber ? 380 : 140);
          jitter(isEmber ? 140 : 60);
          if (isEmber) this.spawnParticle(nozzle, this.tmpEmitVel, BOOST_LIFE * 0.35 + Math.random() * 0.3, 4.5, 0.8, 1.0, 0.6, 0.15, -320, 2.2);
          else this.spawnParticle(nozzle, this.tmpEmitVel, BOOST_LIFE * 0.45 + Math.random() * 0.3, 14, 34, 0.32, 0.3, 0.3, 90, 2.6);
          break;
        }
        case 'pixels':
          back(300, 220);
          jitter(90);
          this.spawnParticle(nozzle, this.tmpEmitVel, BOOST_LIFE * 0.22 + Math.random() * 0.12, 15, 15, cA[0], cA[1], cA[2], -120, 3.0);
          break;
        case 'sparks':
          back(620, 520);
          jitter(150);
          this.spawnParticle(nozzle, this.tmpEmitVel, BOOST_LIFE * 0.14 + Math.random() * 0.14, 5 + Math.random() * 2, 0.6, cA[0], cA[1], cA[2], -200, 3.2);
          break;
        case 'bubbles':
          back(140, 160);
          jitter(70);
          this.spawnParticle(nozzle, this.tmpEmitVel, BOOST_LIFE * 0.5 + Math.random() * 0.4, 6, 13, cA[0], cA[1], cA[2], 140, 3.5);
          break;
        case 'ribbon':
        case 'rings':
        case 'embers':
        default: {
          const fine = Math.random() < 0.28;
          back(fine ? 540 : 390, fine ? 420 : 280);
          jitter(fine ? 130 : 62);
          const c = Math.random() > 0.42 ? cA : cB;
          if (fine) this.spawnParticle(nozzle, this.tmpEmitVel, BOOST_LIFE * 0.14 + Math.random() * 0.14, 4.2 + Math.random() * 2.2, 0.7, 1.0, 0.86, 0.42, -260, 3.6);
          else this.spawnParticle(nozzle, this.tmpEmitVel, BOOST_LIFE * 0.12 + Math.random() * 0.1, 16, 3.2, c[0], c[1], c[2], 35, 5.0);
          break;
        }
      }
    }
  }

  private ensureBoostRibbon(car: CarRenderer): RibbonTrail {
    let r = this.boostRibbons.get(car);
    if (!r) {
      r = new RibbonTrail(this.scene, 64, 7.5, 0x5aa8ff, 0.8, true);
      this.boostRibbons.set(car, r);
    }
    return r;
  }

  public update(state: SimSnapshot, carRenderer: CarRenderer, dt: number): void {
    if (dt <= 0) return;
    this.elapsedTime += dt;
    this.updateStyledGoalEffects(dt);

    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpCarPos);
    this.tmpCarVel.set(-state.carVelRL[0], state.carVelRL[2], -state.carVelRL[1]);
    this.tmpCarFwd.set(-state.carFwdRL[0], state.carFwdRL[2], -state.carFwdRL[1]).normalize();
    rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpBallPos);

    // 1. Boost trail particles (style comes from the equipped boost trail)
    const localBoosting = (state.isBoosting || this.previewBoost) && !state.isDemoed;
    this.emitBoostTrail(carRenderer, localBoosting, dt, this.tmpCarVel, this.tmpCarFwd);


    // 2. Powerslide tire drift smoke + tiny crisp drift sparks when sliding fast on ground
    const speed = this.tmpCarVel.length();
    if (state.isOnGround && !state.isDemoed && state.handbrakeVal > 0.22 && speed > 420) {
      this.driftSpawnAccum += dt * 42;
      while (this.driftSpawnAccum >= 1) {
        this.driftSpawnAccum -= 1;
        const wheelPos = Math.random() > 0.5 ? carRenderer.rearWheelWorldLeft : carRenderer.rearWheelWorldRight;
        if (Math.random() < 0.35 && speed > 720) {
          // Tiny metallic skid spark
          this.tmpEmitVel.copy(this.tmpCarVel).multiplyScalar(-0.22);
          this.tmpEmitVel.x += (Math.random() - 0.5) * 160;
          this.tmpEmitVel.y += 45 + Math.random() * 110;
          this.tmpEmitVel.z += (Math.random() - 0.5) * 160;
          this.spawnParticle(wheelPos, this.tmpEmitVel, 0.12 + Math.random() * 0.10, 4.2, 0.6, 1.0, 0.82, 0.35, -520, 2.5);
        } else {
          this.tmpEmitVel.set((Math.random() - 0.5) * 75, 32 + Math.random() * 48, (Math.random() - 0.5) * 75);
          this.spawnParticle(wheelPos, this.tmpEmitVel, 0.24 + Math.random() * 0.14, 13, 28, 0.52, 0.58, 0.64, 24, 3.4);
        }
      }
    }

    // 3. Body world-contact sparks (small, crisp RL metallic sparks!)
    if (state.worldContact && !state.isDemoed && speed > 360) {
      this.scrapeSpawnAccum += dt * 44;
      while (this.scrapeSpawnAccum >= 1) {
        this.scrapeSpawnAccum -= 1;
        this.tmpEmitVel
          .copy(this.tmpCarVel)
          .multiplyScalar(-0.32);
        this.tmpEmitVel.x += (Math.random() - 0.5) * 260;
        this.tmpEmitVel.y += 75 + Math.random() * 170;
        this.tmpEmitVel.z += (Math.random() - 0.5) * 260;
        this.spawnParticle(
          this.tmpCarPos,
          this.tmpEmitVel,
          0.13 + Math.random() * 0.13,
          5.2 + Math.random() * 2.2,
          0.7,
          1.0,
          0.84,
          0.38,
          -720,
          2.2
        );
      }
    }

    // 4. Dual Supersonic Rear-Wheel Ribbons
    this.supersonicTrailL.push(carRenderer.rearWheelWorldLeft, state.isSupersonic && !state.isDemoed);
    this.supersonicTrailR.push(carRenderer.rearWheelWorldRight, state.isSupersonic && !state.isDemoed);

    // 5. Ball Motion Ribbon Trail (Heatseeker purple-magenta 3D homing trail, Dropshot electric charge trail, or fast Soccar!)
    if (state.ballExploded) {
      this.ballTrail.clear();
    } else {
      const ballSpeed = Math.hypot(state.ballVelRL[0], state.ballVelRL[1], state.ballVelRL[2]);
      if (state.gameMode === 'heatseeker' && state.hsTargetDir !== 0) {
        const heatNorm = Math.max(0, Math.min(1, (state.hsTargetSpeed - 2900) / 1700));
        // Trail matches the goal the ball is seeking: orange net (+Y) vs blue net (-Y)
        const toOrange = state.hsTargetDir > 0;
        this.ballTrail.setColor(toOrange ? (heatNorm > 0.6 ? 0xffe2b8 : 0xff7a1a) : heatNorm > 0.6 ? 0xd6ecff : 0x2f8bff);
        this.ballTrail.setOpacity(0.76 + heatNorm * 0.18);
        this.ballTrail.push(this.tmpBallPos, ballSpeed > 320);
        // Crisp trailing plasma ember sparks along the curved Heatseeker homing arc
        if (ballSpeed > 600 && Math.random() < 0.45 + heatNorm * 0.4) {
          this.tmpEmitVel.set(
            (Math.random() - 0.5) * 180,
            (Math.random() - 0.5) * 180,
            (Math.random() - 0.5) * 180
          );
          this.spawnParticle(
            this.tmpBallPos,
            this.tmpEmitVel,
            0.16 + Math.random() * 0.12,
            6.0 + heatNorm * 4.5,
            0.9,
            state.hsTargetDir > 0 ? 1.0 : 0.35 + heatNorm * 0.4,
            state.hsTargetDir > 0 ? 0.5 + heatNorm * 0.3 : 0.6 + heatNorm * 0.3,
            state.hsTargetDir > 0 ? 0.15 + heatNorm * 0.5 : 1.0,
            0,
            3.5
          );
        }
      } else if (state.gameMode === 'dropshot' && state.dsTargetDir !== 0) {
        const isBlue = state.dsTargetDir > 0;
        this.ballTrail.setColor(isBlue ? 0x38bdf8 : 0xf97316);
        this.ballTrail.setOpacity(state.dsChargeLevel >= 3 ? 0.82 : state.dsChargeLevel === 2 ? 0.65 : 0.42);
        this.ballTrail.push(this.tmpBallPos, state.dsChargeLevel >= 2 || ballSpeed > 750);
        if (state.dsChargeLevel >= 2 && ballSpeed > 300 && Math.random() < (state.dsChargeLevel === 3 ? 0.55 : 0.25)) {
          this.tmpEmitVel.set(
            (Math.random() - 0.5) * 220,
            (Math.random() - 0.5) * 220,
            (Math.random() - 0.5) * 220
          );
          this.spawnParticle(
            this.tmpBallPos,
            this.tmpEmitVel,
            0.14 + Math.random() * 0.1,
            state.dsChargeLevel === 3 ? 6.5 : 4.5,
            0.7,
            isBlue ? 0.35 : 1.0,
            isBlue ? 0.85 : 0.6,
            isBlue ? 1.0 : 0.18,
            -180,
            4.0
          );
        }
      } else {
        this.ballTrail.setOpacity(0.46);
        if (ballSpeed > 1800) {
          this.ballTrail.setColor(state.ballPosRL[1] >= 0 ? 0xf97316 : 0x38bdf8);
        } else {
          this.ballTrail.setColor(0xe2e8f0);
        }
        this.ballTrail.push(this.tmpBallPos, ballSpeed > 1050);
      }
    }

    // 6. Zero-work idle particle path: skip loop & GPU buffer uploads when 0 particles active!
    if (this.activeParticleCount > 0) {
      this.particlePoints.visible = true;
      for (let i = 0; i < this.maxParticles; i++) {
        const p = this.particles[i];
        if (!p.active) {
          this.particleSize[i] = 0;
          continue;
        }
        p.age += dt;
        if (p.age >= p.life) {
          p.active = false;
          this.activeParticleCount--;
          this.particleSize[i] = 0;
          continue;
        }
        const damp = Math.exp(-p.drag * dt);
        p.vel.multiplyScalar(damp);
        p.vel.y += p.gravity * dt;
        p.pos.addScaledVector(p.vel, dt);

        const t = p.age / p.life;
        const fade = 1 - t;
        this.particlePos[i * 3 + 0] = p.pos.x;
        this.particlePos[i * 3 + 1] = p.pos.y;
        this.particlePos[i * 3 + 2] = p.pos.z;
        this.particleCol[i * 3 + 0] = p.r * fade;
        this.particleCol[i * 3 + 1] = p.g * fade;
        this.particleCol[i * 3 + 2] = p.b * fade;
        this.particleSize[i] = p.startSize + (p.endSize - p.startSize) * t;
      }

      (this.particleGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.particleGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
      (this.particleGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
      if (this.activeParticleCount === 0) {
        this.particlePoints.visible = false;
      }
    }

    // 7. Animate shockwave rings
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.age += dt;
      if (sw.age >= sw.life) {
        this.scene.remove(sw.mesh);
        (sw.mesh.material as THREE.Material).dispose();
        this.shockwaves.splice(i, 1);
        continue;
      }
      const t = sw.age / sw.life;
      const easeOut = 1 - (1 - t) * (1 - t);
      sw.mesh.scale.setScalar(1 + easeOut * sw.maxScale);
      (sw.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * sw.baseOpacity;
    }

    // 8. Animate goal explosion blast sphere synced 1:1 to authoritative physics shockwave radius (0..3000 UU)
    if (this.goalSphereAge >= 0) {
      this.goalSphereAge += dt;
      const duration = 0.72;
      if (this.goalSphereAge >= duration) {
        this.goalSphereAge = -1;
        this.goalSphere.visible = false;
        this.goalFlashIntensity = 0;
      } else {
        const t = this.goalSphereAge / duration;
        const waveRad = state.goalExplosionRadius > 40 ? state.goalExplosionRadius : 40 + (1 - Math.pow(1 - t, 3)) * 2960;
        this.goalSphere.scale.setScalar(waveRad);
        const waveAlpha = state.goalExplosionActive
          ? Math.max(0.08, (1 - waveRad / 3000) * 0.42 + 0.14)
          : Math.max(0, (1 - t) * 0.28);
        (this.goalSphere.material as THREE.MeshBasicMaterial).opacity = waveAlpha;
        this.goalFlashIntensity = (1 - t) * (1 - t) * 20;
      }
    }
  }
}
