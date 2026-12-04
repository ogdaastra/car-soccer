import * as THREE from 'three';
import { SimSnapshot, rlPosToThree } from '../physics/simClient';
import { CarRenderer } from './carRenderer';
import { GoalExplosionKind } from '../cosmetics/catalog';
import { ShapeBurst } from './shapeBurst';
import { CelWave } from './celWave';
import { GoalSpotlights } from './goalSpotlights';
import { SupersonicTrail } from './supersonicTrail';
import { GpuParticles, makeStadiumFx, resetStadiumFx, GoalFx, GoalFxFrame, StadiumFx } from './goalfx/kit';
import { TidalSplash } from './goalfx/tidalSplash';
import { TwinDragons } from './goalfx/twinDragons';
import { ReapersHarvest } from './goalfx/reapersHarvest';
import { ButterflyBloom } from './goalfx/butterflyBloom';
import { GroundZero } from './goalfx/groundZero';
import { ImpactFx, BallTrail } from './impactFx';
import { BoostFx } from './boostFx';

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
  endR: number;
  endG: number;
  endB: number;
  alpha: number;
  twinkle: number;
  phase: number;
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

function makeEmptyParticle(): Particle {
  return {
    active: false,
    pos: new THREE.Vector3(),
    vel: new THREE.Vector3(),
    age: 0,
    life: 0.4,
    startSize: 4,
    endSize: 0.5,
    r: 1,
    g: 0.78,
    b: 0.2,
    endR: 1,
    endG: 0.55,
    endB: 0.05,
    alpha: 1,
    twinkle: 0,
    phase: 0,
    gravity: 0,
    drag: 2.0,
  };
}

/** Fluffy cloud sprite: several overlapping soft lobes with darker underside for a volumetric look. */
function createCloudTexture(): THREE.CanvasTexture {
  const size = 128;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const g = cv.getContext('2d')!;
  let seed = 4242;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  for (let i = 0; i < 14; i++) {
    const a = rnd() * Math.PI * 2;
    const d = rnd() * 26;
    const x = size / 2 + Math.cos(a) * d;
    const y = size / 2 + Math.sin(a) * d;
    const r = 22 + rnd() * 22;
    const grd = g.createRadialGradient(x, y - r * 0.25, 0, x, y, r);
    grd.addColorStop(0, 'rgba(255,255,255,0.55)');
    grd.addColorStop(0.6, 'rgba(235,238,245,0.32)');
    grd.addColorStop(1, 'rgba(200,205,215,0)');
    g.fillStyle = grd;
    g.beginPath();
    g.arc(x, y, r, 0, Math.PI * 2);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

interface Cloud {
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
  alpha: number;
  drag: number;
  lift: number;
}

export class VFXManager {
  // Soft billowing boost clouds (normal blending, so they read as real puffs of smoke)
  private readonly maxClouds = 900;
  private clouds: Cloud[] = [];
  private cloudCursor = 0;
  private activeClouds = 0;
  private cloudGeo!: THREE.BufferGeometry;
  private cloudPos!: Float32Array;
  private cloudCol!: Float32Array;
  private cloudSize!: Float32Array;
  private cloudAlpha!: Float32Array;
  private cloudPoints!: THREE.Points;
  private nozzleFlip = new WeakMap<CarRenderer, number>();

  private readonly maxParticles = 2000;
  private particles: Particle[] = [];
  private cursor = 0;
  private activeParticleCount = 0;

  private particleGeo: THREE.BufferGeometry;
  private particlePos: Float32Array;
  private particleCol: Float32Array;
  private particleSize: Float32Array;
  private particleAlpha: Float32Array;
  private particlePoints: THREE.Points;
  private particleMat: THREE.ShaderMaterial;

  // Dedicated NormalBlending micro-dust pool (+1 draw call) so fine 24k Alpha gold dust stays
  // richly saturated and razor-crisp even on bright sunlit daytime grass and blue sky!
  private readonly maxDust = 3200;
  private dust: Particle[] = [];
  private dustCursor = 0;
  private activeDustCount = 0;

  private dustGeo: THREE.BufferGeometry;
  private dustPos: Float32Array;
  private dustCol: Float32Array;
  private dustSize: Float32Array;
  private dustAlpha: Float32Array;
  private dustPoints: THREE.Points;
  private dustMat: THREE.ShaderMaterial;

  private supersonicTrailL: SupersonicTrail;
  private supersonicTrailR: SupersonicTrail;
  private ballTrail: BallTrail;
  /** ball hits, jump rings, landings, supersonic boom */
  public readonly impact = new ImpactFx();
  private readonly tmpBallVel = new THREE.Vector3();
  private trailSparkAccum = 0;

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
  private previewBoostOn = false;
  public get previewBoost(): boolean {
    return this.previewBoostOn;
  }
  public set previewBoost(v: boolean) {
    // the garage stops updating effects when the preview ends, so don't leave a frozen trail behind
    if (this.previewBoostOn && !v) this.boostFx.clear();
    this.previewBoostOn = v;
  }
  /** Hand-built special boost trails (Prototype, Hellfire, Frostbite...) */
  public readonly boostFx = new BoostFx();
  private boostRingAccum = new WeakMap<CarRenderer, number>();
  private boostPuffAccum = new WeakMap<CarRenderer, number>();
  private boostRibbons = new Map<CarRenderer, RibbonTrail>();
  private tmpMidNozzle = new THREE.Vector3();
  private tmpNozzlePos = new THREE.Vector3();
  private tmpBasisU = new THREE.Vector3();
  private tmpBasisV = new THREE.Vector3();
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
    return this.shockwaves.length + this.impact.activeWaves;
  }

  private shapeBurst = new ShapeBurst();
  /** Shape Storm's cel-shaded blue wave (a post-process the main loop renders through while active) */
  public readonly celWave = new CelWave();
  public readonly spotlights = new GoalSpotlights();
  /** What the active stadium goal explosion wants from lights, lens and camera this frame */
  public readonly stadium: StadiumFx = makeStadiumFx();
  private readonly goalAdd = new GpuParticles(22000, THREE.AdditiveBlending, 9);
  private readonly goalAlpha = new GpuParticles(18000, THREE.NormalBlending, 8);
  private readonly bigFx: Partial<Record<GoalExplosionKind, GoalFx>> = {};
  private activeBigFx: GoalFx | null = null;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    scene.add(this.shapeBurst.group);
    scene.add(this.spotlights.group);
    scene.add(this.goalAlpha.mesh, this.goalAdd.mesh);
    scene.add(this.boostFx.group);

    for (let i = 0; i < this.maxParticles; i++) this.particles.push(makeEmptyParticle());
    for (let i = 0; i < this.maxDust; i++) this.dust.push(makeEmptyParticle());

    this.particlePos = new Float32Array(this.maxParticles * 3);
    this.particleCol = new Float32Array(this.maxParticles * 3);
    this.particleSize = new Float32Array(this.maxParticles);
    this.particleAlpha = new Float32Array(this.maxParticles);

    this.particleGeo = new THREE.BufferGeometry();
    this.particleGeo.setAttribute('position', new THREE.BufferAttribute(this.particlePos, 3));
    this.particleGeo.setAttribute('color', new THREE.BufferAttribute(this.particleCol, 3));
    this.particleGeo.setAttribute('aSize', new THREE.BufferAttribute(this.particleSize, 1));
    this.particleGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.particleAlpha, 1));

    const initPr = Math.min(window.devicePixelRatio || 1, 1.5);

    this.particleMat = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: initPr },
      },
      vertexShader: `
        attribute float aSize;
        attribute float aAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        uniform float uPixelRatio;
        void main() {
          vColor = color;
          vAlpha = aAlpha;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize > 0.001
            ? clamp(aSize * uPixelRatio * (440.0 / max(-mvPosition.z, 24.0)), 1.25, 56.0)
            : 0.0;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv) * 2.0;
          if (d > 1.0) discard;
          // Crisp incandescent core with luminous tight halo — zero blurry sub-pixel washout!
          float core = exp(-d * d * 4.5);
          float disc = smoothstep(1.0, 0.25, d);
          float a = clamp(disc * 0.85 + core * 0.35, 0.0, 1.0) * vAlpha;
          if (a < 0.015) discard;
          vec3 col = mix(vColor, vec3(1.0, 0.96, 0.78), core * 0.38);
          gl_FragColor = vec4(col * (1.22 + core * 0.50), a);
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
    this.buildCloudLayer(scene);

    // NormalBlending ultra-fine golden micro-dust pool (rich 24k gold readability in daylight + night)
    this.dustPos = new Float32Array(this.maxDust * 3);
    this.dustCol = new Float32Array(this.maxDust * 3);
    this.dustSize = new Float32Array(this.maxDust);
    this.dustAlpha = new Float32Array(this.maxDust);

    this.dustGeo = new THREE.BufferGeometry();
    this.dustGeo.setAttribute('position', new THREE.BufferAttribute(this.dustPos, 3));
    this.dustGeo.setAttribute('color', new THREE.BufferAttribute(this.dustCol, 3));
    this.dustGeo.setAttribute('aSize', new THREE.BufferAttribute(this.dustSize, 1));
    this.dustGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.dustAlpha, 1));

    this.dustMat = new THREE.ShaderMaterial({
      uniforms: {
        uPixelRatio: { value: initPr },
      },
      vertexShader: `
        attribute float aSize;
        attribute float aAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        uniform float uPixelRatio;
        void main() {
          vColor = color;
          vAlpha = aAlpha;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = aSize > 0.001
            ? clamp(aSize * uPixelRatio * (440.0 / max(-mvPosition.z, 24.0)), 1.25, 42.0)
            : 0.0;
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec2 uv = gl_PointCoord - 0.5;
          float d = length(uv) * 2.0;
          if (d > 1.0) discard;
          // Crisp anti-aliased metallic gold micro-grain with delicate luminous highlight center
          float body = smoothstep(1.0, 0.28, d);
          float glint = exp(-d * d * 5.0);
          float a = body * vAlpha;
          if (a < 0.015) discard;
          vec3 col = mix(vColor, vec3(1.0, 0.97, 0.80), glint * 0.36);
          gl_FragColor = vec4(col, a);
        }
      `,
      transparent: true,
      vertexColors: true,
      blending: THREE.NormalBlending,
      depthWrite: false,
    });

    this.dustPoints = new THREE.Points(this.dustGeo, this.dustMat);
    this.dustPoints.frustumCulled = false;
    this.dustPoints.visible = false;
    this.dustPoints.renderOrder = 5;
    scene.add(this.dustPoints);

    this.supersonicTrailL = new SupersonicTrail(scene, 22, 12);
    this.supersonicTrailR = new SupersonicTrail(scene, 22, 12);
    this.ballTrail = new BallTrail(56, 80);
    scene.add(this.ballTrail.mesh);
    scene.add(this.impact.group);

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
    (this.cloudPoints.material as THREE.ShaderMaterial).uniforms.uPixelRatio.value = pr;
    this.dustMat.uniforms.uPixelRatio.value = pr;
  }

  public clearTrails(): void {
    this.supersonicTrailL.clear();
    this.supersonicTrailR.clear();
    this.ballTrail.clear();
    this.goalSphereAge = -1;
    this.goalSphere.visible = false;
    this.goalFlashIntensity = 0;
    for (const r of this.boostRibbons.values()) r.clear();
    this.boostFx.clear();
    for (const c of this.clouds) c.active = false;
    this.activeClouds = 0;
    if (this.cloudPoints) this.cloudPoints.visible = false;
    this.pendingBursts.length = 0;
  }

  /**
   * Wipe every goal-explosion effect immediately: used when a goal replay starts
   * (so the live explosion doesn't play over the replay) and when it ends.
   */
  public clearGoalEffects(): void {
    for (const fx of Object.values(this.bigFx)) fx?.clear();
    this.activeBigFx = null;
    this.goalAdd.clear();
    this.goalAlpha.clear();
    resetStadiumFx(this.stadium);
    this.stadium.lensPulse = 0;
    this.spotlights.setOverride(null);
    this.clearTrails();
    this.impact.clear();
    this.shapeBurst.clear();
    this.celWave.stop();
    this.spotlights.clear();
    for (const sw of this.shockwaves) {
      this.scene.remove(sw.mesh);
      (sw.mesh.material as THREE.Material).dispose();
    }
    this.shockwaves.length = 0;
    for (const bolt of this.bolts) {
      this.scene.remove(bolt.mesh);
      bolt.mesh.geometry.dispose();
      (bolt.mesh.material as THREE.Material).dispose();
    }
    this.bolts.length = 0;
    for (const p of this.particles) p.active = false;
    this.activeParticleCount = 0;
    this.particleSize.fill(0);
    this.particleAlpha.fill(0);
    (this.particleGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (this.particleGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    this.particlePoints.visible = false;
    this.goalFlashIntensity = 0;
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
    drag = 2.0,
    endR = r,
    endG = g,
    endB = b,
    twinkle = 0,
    alpha = 1.0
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
    p.endR = endR;
    p.endG = endG;
    p.endB = endB;
    p.alpha = alpha;
    p.twinkle = twinkle;
    p.phase = Math.random() * 6.283185;
    p.gravity = gravity;
    p.drag = drag;
  }

  private spawnDust(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    life: number,
    startSize: number,
    endSize: number,
    r: number,
    g: number,
    b: number,
    gravity = 0,
    drag = 3.0,
    endR = r,
    endG = g,
    endB = b,
    alpha = 0.85,
    twinkle = 0
  ): void {
    const p = this.dust[this.dustCursor];
    this.dustCursor = (this.dustCursor + 1) % this.maxDust;
    if (!p.active) this.activeDustCount++;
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
    p.endR = endR;
    p.endG = endG;
    p.endB = endB;
    p.alpha = alpha;
    p.twinkle = twinkle;
    p.phase = Math.random() * 6.283185;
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
    this.tmpEmitPos.copy(this.tmpCarPos).addScaledVector(this.tmpCarUp, isDoubleOrFlip ? -10 : -16);
    this.impact.jump(this.tmpEmitPos, this.tmpCarUp, this.tmpCarFwd, this.tmpCarRight, this.tmpCarVel, isDoubleOrFlip, !isDoubleOrFlip);
  }

  // Grounded landing impact dust puff scaled by vertical impact speed (adds tangible weight!)
  public triggerLandingDust(state: SimSnapshot, impactSpeedUU: number): void {
    const intensity = Math.min(Math.max((impactSpeedUU - 160) / 720, 0.15), 1.0);
    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpCarPos);
    this.tmpCarFwd.set(-state.carFwdRL[0], state.carFwdRL[2], -state.carFwdRL[1]).normalize();
    this.tmpCarRight.set(-state.carRightRL[0], state.carRightRL[2], -state.carRightRL[1]).normalize();
    this.tmpNormal.set(-state.groundNormalRL[0], state.groundNormalRL[2], -state.groundNormalRL[1]).normalize();
    this.tmpEmitPos.copy(this.tmpCarPos).addScaledVector(this.tmpNormal, -15);

    this.impact.land(this.tmpEmitPos, this.tmpNormal, this.tmpCarFwd, this.tmpCarRight, intensity);
  }

  // Subtle crisp RL supersonic boom ring when crossing 2200 UU/s
  public triggerSupersonicBurst(state: SimSnapshot): void {
    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpCarPos);
    this.tmpCarFwd.set(-state.carFwdRL[0], state.carFwdRL[2], -state.carFwdRL[1]).normalize();
    this.tmpCarVel.set(-state.carVelRL[0], state.carVelRL[2], -state.carVelRL[1]);
    this.tmpEmitPos.copy(this.tmpCarPos).addScaledVector(this.tmpCarFwd, -60);
    this.impact.boom(this.tmpEmitPos, this.tmpCarFwd, this.tmpCarVel);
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
        this.impact.softTouch(this.tmpHitPos);
      }
      return false;
    }

    // Genuine hit/shot: enforce ring cooldown (240ms normal, 130ms power shot) & cap concurrent rings
    const ringCooldown = extraSpd > 900 ? 0.13 : 0.24;
    const ringOk = this.elapsedTime - this.lastBallRingTime >= ringCooldown && this.impact.activeWaves < 12;
    if (!ringOk && this.elapsedTime - this.lastBallSparkTime < 0.075) return false;
    if (ringOk) this.lastBallRingTime = this.elapsedTime;
    this.lastBallSparkTime = this.elapsedTime;
    const ringColor =
      state.gameMode === 'heatseeker'
        ? 0xe879f9
        : state.gameMode === 'dropshot' && state.dsTargetDir !== 0
          ? state.dsTargetDir > 0
            ? 0x38bdf8
            : 0xf97316
          : intensity01 > 0.55
            ? 0xffc14d
            : 0x8fd8ff;
    this.tmpBallVel.set(-state.ballVelRL[0], state.ballVelRL[2], -state.ballVelRL[1]);
    this.impact.ballHit(this.tmpHitPos, this.tmpNormal, this.tmpBallVel, intensity01, ringColor, ringOk);
    return ringOk;
  }

  public triggerGoalExplosion(state: SimSnapshot, kind: GoalExplosionKind = 'classic'): void {
    this.spotlights.trigger(state.goalScoredTeam === 1 ? 1 : 0);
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

  /** Lazily build one of the stadium-wide explosions (they are big, so only when first needed). */
  private getBigFx(kind: GoalExplosionKind): GoalFx | null {
    const have = this.bigFx[kind];
    if (have) return have;
    const cloud = (p: THREE.Vector3, v: THREE.Vector3, life: number, s0: number, s1: number, r: number, g: number, b: number, a: number, lift?: number, drag?: number) =>
      this.spawnCloud(p, v, life, s0, s1, r, g, b, a, lift, drag);
    let fx: GoalFx | null = null;
    switch (kind) {
      case 'splash':
        fx = new TidalSplash(this.goalAdd, this.goalAlpha, cloud);
        break;
      case 'dragons':
        fx = new TwinDragons(this.goalAdd, this.goalAlpha, cloud);
        break;
      case 'reaper':
        fx = new ReapersHarvest(this.goalAdd, this.goalAlpha, cloud);
        break;
      case 'butterflies':
        fx = new ButterflyBloom(this.goalAdd, this.goalAlpha, cloud);
        break;
      case 'groundzero':
        fx = new GroundZero(this.goalAdd, this.goalAlpha, cloud);
        break;
      default:
        break;
    }
    if (fx) {
      this.scene.add(fx.group);
      this.bigFx[kind] = fx;
    }
    return fx;
  }

  /**
   * Build (and compile the shaders of) a stadium explosion ahead of time so the first goal
   * doesn't hitch.
   */
  public prepareGoalExplosion(kind: GoalExplosionKind, renderer?: THREE.WebGLRenderer, camera?: THREE.Camera): void {
    const fx = this.getBigFx(kind);
    if (!fx || !renderer || !camera) return;
    const saved: Array<[THREE.Object3D, boolean]> = [];
    const force = (o: THREE.Object3D) => o.traverse((c) => { saved.push([c, c.visible]); c.visible = true; });
    force(fx.group);
    force(this.goalAdd.mesh);
    force(this.goalAlpha.mesh);
    try {
      renderer.compile(fx.group, camera, this.scene);
      renderer.compile(this.goalAdd.mesh, camera, this.scene);
      renderer.compile(this.goalAlpha.mesh, camera, this.scene);
    } catch {
      /* compile is only a warm-up */
    }
    for (const [o, v] of saved) o.visible = v;
  }

  private goalFrame(state: SimSnapshot, origin: THREE.Vector3): GoalFxFrame {
    const f = state.goalScoredTeam === 1 ? 1 : -1;
    const hoops = state.gameMode === 'hoops';
    const hx = hoops ? 2966 : 4096;
    const hz = hoops ? 3581 : 5120;
    return { origin: origin.clone(), f, goalZ: -f * hz, hx, hz, wallH: hoops ? 1820 : 2044, team: state.goalScoredTeam === 1 ? 1 : 0 };
  }

  private triggerStyledGoalExplosion(state: SimSnapshot, kind: GoalExplosionKind): void {
    this.ballTrail.clear();
    const origin = this.goalOrigin(state);
    const big = this.getBigFx(kind);
    if (big) {
      for (const fx of Object.values(this.bigFx)) if (fx !== big) fx?.clear();
      big.trigger(this.goalFrame(state, origin));
      this.activeBigFx = big;
      return;
    }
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
      case 'shapes': {
        this.goalFlashColor = 0x60a5fa;
        this.goalFlashIntensity = 30;
        this.shapeBurst.trigger(origin, fieldDir);
        this.celWave.trigger(origin);
        break;
      }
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

  private buildCloudLayer(scene: THREE.Scene): void {
    for (let i = 0; i < this.maxClouds; i++) {
      this.clouds.push({ active: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), age: 0, life: 1, startSize: 10, endSize: 40, r: 1, g: 1, b: 1, alpha: 0.5, drag: 1.5, lift: 0 });
    }
    this.cloudPos = new Float32Array(this.maxClouds * 3);
    this.cloudCol = new Float32Array(this.maxClouds * 3);
    this.cloudSize = new Float32Array(this.maxClouds);
    this.cloudAlpha = new Float32Array(this.maxClouds);
    this.cloudGeo = new THREE.BufferGeometry();
    this.cloudGeo.setAttribute('position', new THREE.BufferAttribute(this.cloudPos, 3));
    this.cloudGeo.setAttribute('color', new THREE.BufferAttribute(this.cloudCol, 3));
    this.cloudGeo.setAttribute('aSize', new THREE.BufferAttribute(this.cloudSize, 1));
    this.cloudGeo.setAttribute('aAlpha', new THREE.BufferAttribute(this.cloudAlpha, 1));
    const mat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: createCloudTexture() }, uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 1.5) } },
      vertexShader: `
        attribute float aSize;
        attribute float aAlpha;
        varying vec3 vColor;
        varying float vAlpha;
        uniform float uPixelRatio;
        void main() {
          vColor = color;
          vAlpha = aAlpha;
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * uPixelRatio * (440.0 / max(-mv.z, 24.0)), 0.0, 220.0);
          gl_Position = projectionMatrix * mv;
        }`,
      fragmentShader: `
        uniform sampler2D uMap;
        varying vec3 vColor;
        varying float vAlpha;
        void main() {
          vec4 t = texture2D(uMap, gl_PointCoord);
          float a = t.a * vAlpha;
          if (a < 0.01) discard;
          // brighter top, shaded underside for volume
          float shade = mix(0.72, 1.08, 1.0 - gl_PointCoord.y);
          gl_FragColor = vec4(vColor * t.rgb * shade, a);
        }`,
      transparent: true,
      vertexColors: true,
      depthWrite: false,
    });
    this.cloudPoints = new THREE.Points(this.cloudGeo, mat);
    this.cloudPoints.frustumCulled = false;
    this.cloudPoints.visible = false;
    this.cloudPoints.renderOrder = 5;
    scene.add(this.cloudPoints);
  }

  private spawnCloud(pos: THREE.Vector3, vel: THREE.Vector3, life: number, startSize: number, endSize: number, r: number, g: number, b: number, alpha: number, lift = 50, drag = 1.6): void {
    const c = this.clouds[this.cloudCursor];
    this.cloudCursor = (this.cloudCursor + 1) % this.maxClouds;
    if (!c.active) this.activeClouds++;
    c.active = true;
    c.pos.copy(pos);
    c.vel.copy(vel);
    c.age = 0;
    c.life = life;
    c.startSize = startSize;
    c.endSize = endSize;
    c.r = r; c.g = g; c.b = b;
    c.alpha = alpha;
    c.lift = lift;
    c.drag = drag;
  }

  private updateClouds(dt: number): void {
    if (this.activeClouds <= 0) return;
    this.cloudPoints.visible = true;
    let liveLeft = this.activeClouds;
    for (let i = 0; i < this.maxClouds && liveLeft > 0; i++) {
      const c = this.clouds[i];
      if (!c.active) continue;
      liveLeft--;
      c.age += dt;
      if (c.age >= c.life) {
        c.active = false;
        this.activeClouds--;
        this.cloudSize[i] = 0;
        continue;
      }
      c.vel.multiplyScalar(Math.exp(-c.drag * dt));
      c.vel.y += c.lift * dt;
      c.pos.addScaledVector(c.vel, dt);
      const t = c.age / c.life;
      const grow = 1 - (1 - t) * (1 - t); // ease-out swell
      this.cloudPos[i * 3] = c.pos.x;
      this.cloudPos[i * 3 + 1] = c.pos.y;
      this.cloudPos[i * 3 + 2] = c.pos.z;
      this.cloudCol[i * 3] = c.r;
      this.cloudCol[i * 3 + 1] = c.g;
      this.cloudCol[i * 3 + 2] = c.b;
      this.cloudSize[i] = c.startSize + (c.endSize - c.startSize) * grow;
      // quick fade-in, long soft fade-out
      this.cloudAlpha[i] = c.alpha * Math.min(1, t * 8) * (1 - t) * (1 - t * 0.4);
    }
    (this.cloudGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.cloudGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    (this.cloudGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
    (this.cloudGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
    if (this.activeClouds === 0) this.cloudPoints.visible = false;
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
    if (trail.special) {
      this.boostFx.emit(car, trail.special, boosting, dt, carVel, carFwd, density);
      return;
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

    // Alternate exhausts per particle actually spawned. (Flipping once per frame aliased with spawn
    // cadence: a trail spawning every other frame always landed on the same side.)
    let nozzleCounter = this.nozzleFlip.get(car) ?? 0;
    const nextNozzle = () => ((nozzleCounter++ & 1) === 0 ? car.exhaustWorldLeft : car.exhaustWorldRight);

    // Every trail billows big Cumulus-style clouds, tinted with its own colours; its special
    // particles (gold dust, embers, rings, pixels, bubbles, ribbon...) still pour out on top.
    const poof = Math.max(trail.poof ?? 3.0, 3.0);
    const cloudCol = trail.cloud ?? [
      (cA[0] * 0.6 + cB[0] * 0.4) * 0.72 + 0.24,
      (cA[1] * 0.6 + cB[1] * 0.4) * 0.72 + 0.24,
      (cA[2] * 0.6 + cB[2] * 0.4) * 0.72 + 0.26,
    ];
    const puffAcc = (this.boostPuffAccum.get(car) ?? 0) + dt * 30 * poof * density;
    let puffs = Math.floor(puffAcc);
    this.boostPuffAccum.set(car, puffAcc - puffs);
    puffs = Math.min(puffs, 10);
    for (let i = 0; i < puffs; i++) {
      const nozzle = nextNozzle();
      this.tmpEmitVel.copy(carVel).multiplyScalar(0.5).addScaledVector(carFwd, -(90 + Math.random() * 160));
      this.tmpEmitVel.x += (Math.random() - 0.5) * 90;
      this.tmpEmitVel.y += 20 + Math.random() * 70;
      this.tmpEmitVel.z += (Math.random() - 0.5) * 90;
      const v = 0.85 + Math.random() * 0.25;
      const big = poof > 1.5;
      this.spawnCloud(
        nozzle,
        this.tmpEmitVel,
        (big ? 1.0 : 0.7) + Math.random() * 0.5,
        big ? 18 : 12,
        (big ? 120 : 70) + Math.random() * (big ? 70 : 30),
        Math.min(1, cloudCol[0] * v),
        Math.min(1, cloudCol[1] * v),
        Math.min(1, cloudCol[2] * v),
        big ? 0.75 : 0.45,
        big ? 70 : 45
      );
    }

    this.nozzleFlip.set(car, nozzleCounter);

    const rate =
      {
        alpha: 1750,
        embers: 340,
        smoke: 140,
        pixels: 150,
        rings: 120,
        ribbon: 100,
        sparks: 380,
        bubbles: 110,
      }[trail.particles] * density;

    let accum = density >= 1 ? this.boostSpawnAccum : 0;
    accum += dt * rate;
    let n = Math.floor(accum);
    accum -= n;
    if (density >= 1) this.boostSpawnAccum = accum;
    else if (n === 0 && Math.random() < dt * rate) n = 1;
    n = Math.min(n, trail.particles === 'alpha' ? 96 : 28);
    if (n <= 0) return;

    // Build orthonormal disk basis perpendicular to carFwd so dust spawns cleanly across each nozzle mouth
    if (Math.abs(carFwd.y) < 0.92) {
      this.tmpBasisU.set(0, 1, 0).cross(carFwd).normalize();
    } else {
      this.tmpBasisU.set(1, 0, 0).cross(carFwd).normalize();
    }
    this.tmpBasisV.crossVectors(carFwd, this.tmpBasisU).normalize();

    const invN = 1 / n;
    for (let i = 0; i < n; i++) {
      // Alternate cleanly between left and right exhaust nozzles for balanced twin streams
      const nozzle = nextNozzle();
      // Sub-frame motion interpolation prevents high-speed beading/clumping at 2300 UU/s
      const frac = (i + Math.random()) * invN;
      const diskAng = Math.random() * 6.283185;
      const diskRad = Math.sqrt(Math.random()) * (trail.particles === 'alpha' ? 2.6 : 3.4);
      const offU = Math.cos(diskAng) * diskRad;
      const offV = Math.sin(diskAng) * diskRad;

      this.tmpNozzlePos
        .copy(nozzle)
        .addScaledVector(carVel, -dt * frac)
        .addScaledVector(carFwd, -frac * 5.0)
        .addScaledVector(this.tmpBasisU, offU)
        .addScaledVector(this.tmpBasisV, offV);

      const back = (min: number, span: number, inherit = 0.42) =>
        this.tmpEmitVel.copy(carVel).multiplyScalar(inherit).addScaledVector(carFwd, -(min + Math.random() * span));

      const spreadCone = (radialAmt: number) => {
        const a = Math.random() * 6.283185;
        const r = Math.random() * radialAmt;
        this.tmpEmitVel.addScaledVector(this.tmpBasisU, Math.cos(a) * r);
        this.tmpEmitVel.addScaledVector(this.tmpBasisV, Math.sin(a) * r);
      };

      switch (trail.particles) {
        case 'alpha': {
          // Authentic Rocket League Alpha Boost (Gold Rush):
          // Ultra-dense pouring 24k gold micro-powder (razor-fine 1.3..2.8px individual specks)
          // + silky translucent golden mist core + incandescent champagne pinpoint glitter
          const roll = Math.random();
          if (roll < 0.70) {
            // 70% Incredibly fine 24k metallic gold powder grains
            back(200, 460, 0.44);
            spreadCone(12 + Math.random() * 36);
            const warm = Math.random();
            this.spawnDust(
              this.tmpNozzlePos,
              this.tmpEmitVel,
              0.28 + Math.random() * 0.28,
              1.35 + Math.random() * 1.4,
              0.30,
              1.0,
              0.76 + warm * 0.12,
              0.12 + warm * 0.16,
              -16,
              3.2 + Math.random() * 1.4,
              0.96,
              0.46 + warm * 0.10,
              0.02,
              0.92,
              0.24
            );
          } else if (roll < 0.80) {
            // 10% Silky translucent warm gold core shimmer motes tying the twin streams together
            back(135, 250, 0.48);
            spreadCone(8 + Math.random() * 14);
            this.spawnDust(
              this.tmpNozzlePos,
              this.tmpEmitVel,
              0.16 + Math.random() * 0.12,
              3.4 + Math.random() * 1.8,
              1.1,
              1.0,
              0.72,
              0.10,
              -6,
              4.2,
              0.92,
              0.44,
              0.02,
              0.22,
              0
            );
          } else {
            // 20% Incandescent warm champagne-gold pinpoint glitter sparkles (Additive!)
            back(250, 560, 0.40);
            spreadCone(22 + Math.random() * 58);
            this.spawnParticle(
              this.tmpNozzlePos,
              this.tmpEmitVel,
              0.28 + Math.random() * 0.28,
              1.15 + Math.random() * 1.15,
              0.22,
              1.0,
              0.91,
              0.56,
              -65,
              2.8,
              1.0,
              0.62,
              0.06,
              0.45,
              0.95
            );
          }
          break;
        }
        case 'smoke': {
          const isEmber = Math.random() < 0.45;
          back(isEmber ? 360 : 150, isEmber ? 360 : 140, 0.36);
          spreadCone(isEmber ? 85 : 42);
          if (isEmber) {
            this.spawnParticle(this.tmpNozzlePos, this.tmpEmitVel, 0.26 + Math.random() * 0.28, 2.0 + Math.random() * 1.4, 0.3, 1.0, 0.72, 0.22, -260, 2.4, 0.85, 0.26, 0.04, 0.3);
          } else {
            this.spawnParticle(this.tmpNozzlePos, this.tmpEmitVel, 0.34 + Math.random() * 0.24, 6.5, 16, 0.26, 0.24, 0.24, 75, 2.8, 0.12, 0.11, 0.11, 0);
          }
          break;
        }
        case 'pixels':
          back(280, 240, 0.38);
          spreadCone(58);
          this.spawnParticle(this.tmpNozzlePos, this.tmpEmitVel, 0.22 + Math.random() * 0.14, 5.5, 4.5, cA[0], cA[1], cA[2], -90, 3.2, cB[0], cB[1], cB[2], 0);
          break;
        case 'sparks':
          back(340, 560, 0.42);
          spreadCone(52);
          this.spawnParticle(
            this.tmpNozzlePos,
            this.tmpEmitVel,
            0.2 + Math.random() * 0.2,
            1.2 + Math.random() * 1.4,
            0.2,
            1.0,
            1.0,
            1.0,
            -120,
            3.3,
            cA[0],
            cA[1],
            cA[2],
            0.35
          );
          break;
        case 'bubbles':
          back(140, 170, 0.35);
          spreadCone(48);
          this.spawnParticle(this.tmpNozzlePos, this.tmpEmitVel, 0.38 + Math.random() * 0.32, 3.2, 6.8, cA[0], cA[1], cA[2], 120, 3.6, cB[0], cB[1], cB[2], 0.15);
          break;
        case 'ribbon':
        case 'rings':
        case 'embers':
        default: {
          const fine = Math.random() < 0.72;
          back(fine ? 320 : 220, fine ? 420 : 240, 0.42);
          spreadCone(fine ? 54 : 26);
          if (fine) {
            this.spawnParticle(
              this.tmpNozzlePos,
              this.tmpEmitVel,
              0.2 + Math.random() * 0.2,
              1.3 + Math.random() * 1.4,
              0.22,
              trail.core[0],
              trail.core[1],
              trail.core[2],
              -140,
              3.4,
              cA[0],
              cA[1],
              cA[2],
              0.25
            );
          } else {
            this.spawnParticle(
              this.tmpNozzlePos,
              this.tmpEmitVel,
              0.15 + Math.random() * 0.12,
              3.8 + Math.random() * 1.8,
              0.8,
              cA[0] * 0.55,
              cA[1] * 0.55,
              cA[2] * 0.55,
              15,
              4.6,
              cB[0] * 0.4,
              cB[1] * 0.4,
              cB[2] * 0.4,
              0
            );
          }
          break;
        }
      }
    }
    this.nozzleFlip.set(car, nozzleCounter);
  }

  private ensureBoostRibbon(car: CarRenderer): RibbonTrail {
    let r = this.boostRibbons.get(car);
    if (!r) {
      r = new RibbonTrail(this.scene, 64, 7.5, 0x5aa8ff, 0.8, true);
      this.boostRibbons.set(car, r);
    }
    return r;
  }

  /** dev: fire a gameplay impact at pos and fast-forward it to time t (for screenshots) */
  public debugImpact(kind: string, pos: number[], power: number, t: number): void {
    this.impact.clear();
    const p = new THREE.Vector3(pos[0], pos[1], pos[2]);
    const up = new THREE.Vector3(0, 1, 0);
    const fwd = new THREE.Vector3(0, 0, -1);
    const right = new THREE.Vector3(1, 0, 0);
    const vel = new THREE.Vector3(0, 0, -900);
    if (kind === 'hit') {
      const n = new THREE.Vector3(0, -0.3, 1).normalize();
      this.impact.ballHit(p, n, new THREE.Vector3(0, 600, -3200 * power - 800), power, power > 0.55 ? 0xffc14d : 0x8fd8ff, true);
    } else if (kind === 'jump') this.impact.jump(p, up, fwd, right, vel, false, true);
    else if (kind === 'flip') this.impact.jump(p, up, fwd, right, vel, true, false);
    else if (kind === 'land') this.impact.land(p, up, fwd, right, power);
    else if (kind === 'boom') this.impact.boom(p, fwd, new THREE.Vector3(0, 0, -2300));
    else if (kind === 'trail') {
      // a fast ball curving away from pos
      this.ballTrail.clear();
      this.ballTrail.setColor(power > 0.5 ? 0xff7a2e : 0x8ccfff);
      this.ballTrail.setOpacity(0.55 + power * 0.4);
      const steps = Math.max(2, Math.ceil(t * 60));
      const q = new THREE.Vector3();
      for (let i = 0; i <= steps; i++) {
        const tt = (i / steps) * t;
        q.set(pos[0] + Math.sin(tt * 3) * 500, pos[1] + 300 * tt - 400 * tt * tt, pos[2] - (1800 + power * 2400) * tt);
        this.ballTrail.push(q, true, t / steps);
        if (power > 0.5 && i % 2 === 0) this.impact.trailSpark(q, new THREE.Vector3(0, 0, -3000), 0xff8a3d);
        this.impact.update(t / steps);
      }
      return;
    }
    const steps = Math.max(1, Math.ceil(t * 60));
    for (let i = 0; i < steps; i++) this.impact.update(t / steps);
  }

  /** dev: freeze (0) or slow the stadium explosions for screenshots */
  public fxTimeScale = 1;

  /** dev: fire a stadium explosion directly and fast-forward it to time t */
  public debugGoalFx(kind: GoalExplosionKind, team: number, t: number): void {
    const big = this.getBigFx(kind);
    if (!big) return;
    this.clearGoalEffects();
    const f = team === 1 ? 1 : -1;
    const origin = new THREE.Vector3(0, 320, -f * 5120 - f * 260);
    this.spotlights.trigger(team);
    big.trigger({ origin, f, goalZ: -f * 5120, hx: 4096, hz: 5120, wallH: 2044, team });
    this.activeBigFx = big;
    const scale = this.fxTimeScale;
    this.fxTimeScale = 1;
    const steps = Math.ceil(t * 30);
    for (let i = 0; i < steps; i++) {
      this.updateBigFx(t / steps);
      this.updateClouds(t / steps);
      this.spotlights.update(t / steps);
    }
    this.fxTimeScale = scale;
  }

  private updateBigFx(dt: number): void {
    dt *= this.fxTimeScale;
    const st = this.stadium;
    resetStadiumFx(st);
    st.lensPulse = Math.max(0, st.lensPulse - dt * 2.2);
    if (this.activeBigFx) {
      this.activeBigFx.update(dt, st);
      if (!this.activeBigFx.active) this.activeBigFx = null;
    }
    this.goalAdd.update(dt);
    this.goalAlpha.update(dt);
    if (st.flash > 0.05) {
      this.goalFlashPos.copy(st.flashPos);
      this.goalFlashColor = st.flashColor.getHex();
      this.goalFlashIntensity = Math.max(this.goalFlashIntensity, st.flash);
    }
    this.spotlights.setOverride(st.beamOverride ? st.beamColor : null);
  }

  public update(state: SimSnapshot, carRenderer: CarRenderer, dt: number): void {
    if (dt <= 0) return;
    this.elapsedTime += dt;
    this.updateStyledGoalEffects(dt);
    this.updateBigFx(dt);
    this.impact.update(dt * this.fxTimeScale);
    this.shapeBurst.update(dt);
    this.celWave.update(dt);
    this.spotlights.update(dt);
    if (this.shapeBurst.flash > 0) {
      // keep the arena lit blue while the storm rages
      this.goalFlashColor = 0x60a5fa;
      this.goalFlashIntensity = Math.max(this.goalFlashIntensity, this.shapeBurst.flash * 28);
    }

    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpCarPos);
    this.tmpCarVel.set(-state.carVelRL[0], state.carVelRL[2], -state.carVelRL[1]);
    this.tmpCarFwd.set(-state.carFwdRL[0], state.carFwdRL[2], -state.carFwdRL[1]).normalize();
    rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpBallPos);

    // 1. Boost trail particles (style comes from the equipped boost trail)
    const localBoosting = (state.isBoosting || this.previewBoost) && !state.isDemoed;
    this.emitBoostTrail(carRenderer, localBoosting, dt, this.tmpCarVel, this.tmpCarFwd);
    this.boostFx.update(dt);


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
    this.supersonicTrailL.push(carRenderer.rearWheelWorldLeft, state.isSupersonic && !state.isDemoed, dt);
    this.supersonicTrailR.push(carRenderer.rearWheelWorldRight, state.isSupersonic && !state.isDemoed, dt);

    // 5. Ball Motion Ribbon Trail (Heatseeker purple-magenta 3D homing trail, Dropshot electric charge trail, or fast Soccar!)
    if (state.ballExploded) {
      this.ballTrail.clear();
    } else if (this.fxTimeScale === 0) {
      // dev freeze: leave the trail exactly as it is
    } else {
      const ballSpeed = Math.hypot(state.ballVelRL[0], state.ballVelRL[1], state.ballVelRL[2]);
      if (state.gameMode === 'heatseeker' && state.hsTargetDir !== 0) {
        const heatNorm = Math.max(0, Math.min(1, (state.hsTargetSpeed - 2900) / 1700));
        // Trail matches the goal the ball is seeking: orange net (+Y) vs blue net (-Y)
        const toOrange = state.hsTargetDir > 0;
        this.ballTrail.setColor(toOrange ? (heatNorm > 0.6 ? 0xffe2b8 : 0xff7a1a) : heatNorm > 0.6 ? 0xd6ecff : 0x2f8bff);
        this.ballTrail.setOpacity(0.76 + heatNorm * 0.18);
        this.ballTrail.push(this.tmpBallPos, ballSpeed > 320, dt);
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
        this.ballTrail.push(this.tmpBallPos, state.dsChargeLevel >= 2 || ballSpeed > 750, dt);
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
        const k = Math.max(0, Math.min(1, (ballSpeed - 1050) / 2000));
        this.ballTrail.setOpacity(0.55 + k * 0.4);
        if (ballSpeed > 1800) {
          // which half the ball is heading into decides the colour of a fast shot
          this.ballTrail.setColor(state.ballPosRL[1] >= 0 ? 0xff7a2e : 0x3aa8ff);
        } else {
          this.ballTrail.setColor(0x8ccfff);
        }
        this.ballTrail.push(this.tmpBallPos, ballSpeed > 1050, dt);
        // fast shots shed glittering sparks along their path
        if (ballSpeed > 1900 && dt > 0) {
          this.trailSparkAccum += dt * (20 + k * 70);
          this.tmpBallVel.set(-state.ballVelRL[0], state.ballVelRL[2], -state.ballVelRL[1]);
          while (this.trailSparkAccum >= 1) {
            this.trailSparkAccum -= 1;
            this.impact.trailSpark(this.tmpBallPos, this.tmpBallVel, state.ballPosRL[1] >= 0 ? 0xff8a3d : 0x4cb4ff);
          }
        }
      }
    }

    this.updateClouds(dt);

    // 6. Zero-work idle particle path: skip loop & GPU buffer uploads when 0 particles active!
    if (this.activeParticleCount > 0) {
      this.particlePoints.visible = true;
      // Stop scanning once every live particle has been processed (dead slots are zeroed on death)
      let liveLeft = this.activeParticleCount;
      for (let i = 0; i < this.maxParticles && liveLeft > 0; i++) {
        const p = this.particles[i];
        if (!p.active) continue;
        liveLeft--;
        p.age += dt;
        if (p.age >= p.life) {
          p.active = false;
          this.activeParticleCount--;
          this.particleSize[i] = 0;
          this.particleAlpha[i] = 0;
          continue;
        }
        const damp = Math.exp(-p.drag * dt);
        p.vel.multiplyScalar(damp);
        p.vel.y += p.gravity * dt;
        p.pos.addScaledVector(p.vel, dt);

        const t = p.age / p.life;
        const inv = 1 - t;
        let fade = inv * Math.sqrt(inv);
        if (p.twinkle > 0) {
          fade *= 1 - p.twinkle * 0.5 + p.twinkle * 0.5 * Math.sin(p.age * 46 + p.phase);
        }
        const cr = p.r + (p.endR - p.r) * t;
        const cg = p.g + (p.endG - p.g) * t;
        const cb = p.b + (p.endB - p.b) * t;
        this.particlePos[i * 3 + 0] = p.pos.x;
        this.particlePos[i * 3 + 1] = p.pos.y;
        this.particlePos[i * 3 + 2] = p.pos.z;
        this.particleCol[i * 3 + 0] = cr;
        this.particleCol[i * 3 + 1] = cg;
        this.particleCol[i * 3 + 2] = cb;
        this.particleSize[i] = p.startSize + (p.endSize - p.startSize) * t;
        this.particleAlpha[i] = p.alpha * fade;
      }

      (this.particleGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.particleGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
      (this.particleGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
      (this.particleGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
      if (this.activeParticleCount === 0) {
        this.particlePoints.visible = false;
      }
    }

    // 6b. Normal-blended ultra-fine Alpha Boost 24k gold dust pool
    if (this.activeDustCount > 0) {
      this.dustPoints.visible = true;
      let liveLeft = this.activeDustCount;
      for (let i = 0; i < this.maxDust && liveLeft > 0; i++) {
        const p = this.dust[i];
        if (!p.active) continue;
        liveLeft--;
        p.age += dt;
        if (p.age >= p.life) {
          p.active = false;
          this.activeDustCount--;
          this.dustSize[i] = 0;
          this.dustAlpha[i] = 0;
          continue;
        }
        const damp = Math.exp(-p.drag * dt);
        p.vel.multiplyScalar(damp);
        p.vel.y += p.gravity * dt;
        p.pos.addScaledVector(p.vel, dt);

        const t = p.age / p.life;
        const inv = 1 - t;
        let fade = inv * Math.sqrt(inv);
        if (p.twinkle > 0) {
          fade *= 1 - p.twinkle * 0.45 + p.twinkle * 0.45 * Math.sin(p.age * 42 + p.phase);
        }
        const cr = p.r + (p.endR - p.r) * t;
        const cg = p.g + (p.endG - p.g) * t;
        const cb = p.b + (p.endB - p.b) * t;
        this.dustPos[i * 3 + 0] = p.pos.x;
        this.dustPos[i * 3 + 1] = p.pos.y;
        this.dustPos[i * 3 + 2] = p.pos.z;
        this.dustCol[i * 3 + 0] = cr;
        this.dustCol[i * 3 + 1] = cg;
        this.dustCol[i * 3 + 2] = cb;
        this.dustSize[i] = p.startSize + (p.endSize - p.startSize) * t;
        this.dustAlpha[i] = p.alpha * fade;
      }

      (this.dustGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      (this.dustGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
      (this.dustGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;
      (this.dustGeo.getAttribute('aAlpha') as THREE.BufferAttribute).needsUpdate = true;
      if (this.activeDustCount === 0) {
        this.dustPoints.visible = false;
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
