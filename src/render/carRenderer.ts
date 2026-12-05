import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BOSS_BODY_INDEX, getCarBodySpec, CAR_PAINT_PRESETS, CarBodySpec, CarPaintPreset } from '../physics/constants';
import { MultiCarState, SimSnapshot, rlPosToThree, rlRotToThreeMatrix4 } from '../physics/simClient';
import { GlbCarTemplate, getGlbCarTemplateSync, hasGlbCarModel, loadGlbCarTemplate } from './carAssets';
import { BOSS_BACK_WHEEL_W, BOSS_FRONT_WHEEL_W, buildBossCar } from './bossCar';
import { BOOST_TRAILS, BoostTrailStyle, DECAL_COLORS, DEFAULT_LOADOUT, Loadout, PAINTS, RIM_COLORS, TEAM_RGB } from '../cosmetics/catalog';
import {
  TopperRig,
  buildTopper,
  buildWheelLook,
  createPaintMaterial,
  disposeTopper,
  fitPaintMaterialToGeometry,
} from '../cosmetics/carCosmetics';

function mergeCarGeos(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (geos.length === 0) return null;
  const normalized: THREE.BufferGeometry[] = [];
  for (const raw of geos) {
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (g.hasAttribute('uv')) g.deleteAttribute('uv');
    if (!g.hasAttribute('normal')) g.computeVertexNormals();
    normalized.push(g);
    if (g !== raw) raw.dispose();
  }
  const merged = mergeGeometries(normalized, false);
  for (const g of normalized) g.dispose();
  return merged;
}

/**
 * Builds a sleek extruded side-profile chassis geometry centered around (0, 0, 0) in Three.js
 * local car coordinates where +X = Right, +Y = Up, -Z = Forward, +Z = Rear.
 */
function buildProfileExtrusion(
  pointsZY: Array<[number, number]>,
  width: number,
  bevelSize = 3.0
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(pointsZY[0][0], pointsZY[0][1]);
  for (let i = 1; i < pointsZY.length; i++) {
    shape.lineTo(pointsZY[i][0], pointsZY[i][1]);
  }
  shape.closePath();

  const extrudeDepth = Math.max(4, width - bevelSize * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: extrudeDepth,
    bevelEnabled: true,
    bevelThickness: bevelSize,
    bevelSize: Math.min(bevelSize, 2.6),
    bevelSegments: 1,
    curveSegments: 4,
  });

  geo.translate(0, 0, -extrudeDepth * 0.5);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  // Crisp, dark grounded under-chassis shadow so the car feels weighty and planted on the turf
  const g = ctx.createRadialGradient(size / 2, size / 2, 10, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(2, 6, 12, 0.92)');
  g.addColorStop(0.42, 'rgba(2, 6, 12, 0.72)');
  g.addColorStop(0.72, 'rgba(2, 6, 12, 0.28)');
  g.addColorStop(1, 'rgba(2, 6, 12, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

let tireTreadTex: THREE.CanvasTexture | null = null;
/** Shared procedural rubber tread texture (chevron blocks around the barrel, smooth sidewalls). */
function getTireTreadTexture(): THREE.CanvasTexture {
  if (tireTreadTex) return tireTreadTex;
  const w = 256;
  const h = 64;
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#9aa0a8';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#5b6068';
  const blocks = 24;
  for (let i = 0; i < blocks; i++) {
    const x = (i / blocks) * w;
    const bw = w / blocks;
    // Offset chevron tread blocks, separated by dark grooves
    g.beginPath();
    g.moveTo(x + bw * 0.15, h * 0.12);
    g.lineTo(x + bw * 0.55, h * 0.5);
    g.lineTo(x + bw * 0.15, h * 0.88);
    g.lineTo(x + bw * 0.42, h * 0.88);
    g.lineTo(x + bw * 0.82, h * 0.5);
    g.lineTo(x + bw * 0.42, h * 0.12);
    g.closePath();
    g.fill();
  }
  tireTreadTex = new THREE.CanvasTexture(cv);
  tireTreadTex.colorSpace = THREE.SRGBColorSpace;
  tireTreadTex.wrapS = THREE.RepeatWrapping;
  tireTreadTex.wrapT = THREE.ClampToEdgeWrapping;
  return tireTreadTex;
}

interface GlbCarProfile {
  exhaustLeft: [number, number, number];
  exhaustRight: [number, number, number];
  frontVisualRadius: number;
  backVisualRadius: number;
  frontVisualTrackX: number;
  backVisualTrackX: number;
  customFrontWheelWidth: number;
  customBackWheelWidth: number;
  /** Fixed roof mount for toppers; omit to auto-compute from bodyGeo bounding box top */
  topperAnchor?: [number, number, number];
  /** Optional upper Y cap for decal projection bounds (prevents tall wings from stretching side decals upward) */
  decalBoundsMaxY?: number;
  chassisStyle: {
    roughness: number;
    metalness: number;
    envMapIntensity: number;
  };
  stockRimStyle: {
    color: number;
    emissive: number;
    emissiveIntensity: number;
    roughness: number;
    metalness: number;
    envMapIntensity: number;
  };
  treadStyle: {
    color: number;
    roughness: number;
    metalness: number;
    envMapIntensity: number;
  };
  aoMapIntensity?: number;
}

const GLB_CAR_PROFILES: Record<number, GlbCarProfile> = {
  // Authentic 3D Octane + Black Dieci stock wheels
  0: {
    exhaustLeft: [-12.5, 10.6, 49.5],
    exhaustRight: [12.5, 10.6, 49.5],
    frontVisualRadius: 12.31,
    backVisualRadius: 14.12,
    frontVisualTrackX: 25.9,
    backVisualTrackX: 28.12,
    customFrontWheelWidth: 12.0,
    customBackWheelWidth: 14.2,
    topperAnchor: [0, 33.1, -8.0],
    decalBoundsMaxY: 33.5,
    chassisStyle: {
      roughness: 0.38,
      metalness: 0.42,
      envMapIntensity: 1.05,
    },
    stockRimStyle: {
      color: 0x282e3a,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.22,
      metalness: 0.78,
      envMapIntensity: 1.55,
    },
    treadStyle: {
      color: 0xffffff,
      roughness: 0.84,
      metalness: 0.06,
      envMapIntensity: 0.34,
    },
    aoMapIntensity: 0.55,
  },
  // Authentic 3D Dominus + Cristiano stock wheels
  1: {
    exhaustLeft: [-11.8, 10.2, 57.8],
    exhaustRight: [11.8, 10.2, 57.8],
    frontVisualRadius: 12.19,
    backVisualRadius: 13.24,
    frontVisualTrackX: 31.16,
    backVisualTrackX: 32.03,
    customFrontWheelWidth: 12.2,
    customBackWheelWidth: 13.4,
    topperAnchor: [0, 23.6, 3.0],
    chassisStyle: {
      roughness: 0.38,
      metalness: 0.42,
      envMapIntensity: 1.05,
    },
    stockRimStyle: {
      color: 0x343b48,
      emissive: 0x000000,
      emissiveIntensity: 0,
      roughness: 0.28,
      metalness: 0.62,
      envMapIntensity: 1.45,
    },
    treadStyle: {
      color: 0xffffff,
      roughness: 0.84,
      metalness: 0.06,
      envMapIntensity: 0.34,
    },
  },
  // Authentic 3D Fennec + Alpha Goldstone stock wheels
  6: {
    exhaustLeft: [-11.6, 6.1, 57.5],
    exhaustRight: [11.6, 6.1, 57.5],
    frontVisualRadius: 12.41,
    backVisualRadius: 13.38,
    frontVisualTrackX: 29.4,
    backVisualTrackX: 30.2,
    customFrontWheelWidth: 13.6,
    customBackWheelWidth: 15.6,
    chassisStyle: {
      roughness: 0.44,
      metalness: 0.36,
      envMapIntensity: 0.85,
    },
    stockRimStyle: {
      color: 0xffffff,
      emissive: 0x3b2602,
      emissiveIntensity: 0.26,
      roughness: 0.26,
      metalness: 0.66,
      envMapIntensity: 1.35,
    },
    treadStyle: {
      color: 0x222730,
      roughness: 0.82,
      metalness: 0.08,
      envMapIntensity: 0.28,
    },
  },
};

export class CarRenderer {
  public readonly group = new THREE.Group();
  public readonly debugGroup = new THREE.Group();

  private bodyMeshGroup = new THREE.Group();
  private hitboxWireframe!: THREE.LineSegments;
  private wheelMeshes: THREE.Group[] = [];
  private wheelSpins: THREE.Group[] = [];
  private suspensionArms: THREE.Mesh[] = [];
  private boostFlameL!: THREE.Mesh;
  private boostFlameR!: THREE.Mesh;
  private boostGlowMat!: THREE.SpriteMaterial;
  private boostAnimTime = 0;
  private readonly flameUniforms = {
    uTime: { value: 0 },
    uCore: { value: new THREE.Vector3(1.0, 0.99, 0.9) },
    uMid: { value: new THREE.Vector3(1.0, 0.82, 0.28) },
    uTail: { value: new THREE.Vector3(0.92, 0.52, 0.05) },
    /** strength of the bright shock-diamond bands along the jet */
    uDiamond: { value: 0 },
  };
  /** flame cone width multiplier from the equipped trail */
  private flameWidth = 1;
  /** whole body merged into one geometry, for holographic afterimages (built on demand) */
  private ghostGeo: THREE.BufferGeometry | null = null;
  private ghostGeoBody = -1;
  private ghostGeoGlb = false;
  private loadout: Loadout = { ...DEFAULT_LOADOUT };
  /** In team matches the body stays team-coloured and the chosen paint becomes the trim */
  private matchMode = false;
  private team: 0 | 1 = 0;
  private topperRig: TopperRig | null = null;
  private topperAnchor = new THREE.Vector3(0, 40, 0);
  private topperSway = 0;
  private topperSwayVel = 0;
  private prevFwdSpeed = 0;
  private animClock = 0;
  /** Active boost trail look (read by VFXManager for particle style) */
  public boostTrail: BoostTrailStyle = BOOST_TRAILS.standard;
  /** Garage preview: show the boost flame even when not boosting */
  public forceBoostVisual = false;
  public get teamIndex(): 0 | 1 {
    return this.team;
  }
  private frontVisualRadius = 15.8;
  private backVisualRadius = 18.4;
  private frontVisualTrackX = 25.9;
  private backVisualTrackX = 29.5;
  private glbPendingBodies = new Set<number>();
  private glbLoadedBodyIndex = -1;
  /** 2 for the boss body: scales boost flames and the contact shadow */
  private fxScale = 1;
  private brakeLightMat!: THREE.MeshBasicMaterial;
  private ballArrowGroup = new THREE.Group();
  private contactShadow!: THREE.Mesh;

  private envMap: THREE.Texture | null = null;
  private envMaterials: THREE.MeshStandardMaterial[] = [];

  // Exposed world-space exhaust tips & rear wheel anchors for VFXManager / shared dynamic light
  public exhaustLocalLeft = new THREE.Vector3(-12, 14, 52);
  public exhaustLocalRight = new THREE.Vector3(12, 14, 52);
  public readonly exhaustWorldLeft = new THREE.Vector3();
  public readonly exhaustWorldRight = new THREE.Vector3();
  public readonly boostLightWorldPos = new THREE.Vector3();
  public readonly rearWheelWorldLeft = new THREE.Vector3();
  public readonly rearWheelWorldRight = new THREE.Vector3();

  private rayLines: THREE.Line[] = [];
  private contactDots: THREE.Mesh[] = [];
  private comDot!: THREE.Mesh;

  private currentBodyIndex = -1;
  private currentPaintIndex = 0;
  private wheelSpinAngle = 0;

  private tmpMat4 = new THREE.Matrix4();
  private tmpPos = new THREE.Vector3();
  private tmpBallPos = new THREE.Vector3();
  private tmpLocalBall = new THREE.Vector3();
  private tmpInvQuat = new THREE.Quaternion();
  private tmpContact = new THREE.Vector3();
  private tmpHard = new THREE.Vector3();
  private brakeIdleColor = new THREE.Color(0xc81e1e);
  private brakeHotColor = new THREE.Color(0xff4242);
  private scene: THREE.Scene;
  private nameplateSprite: THREE.Sprite | null = null;
  private nameplateKey = '';
  private isVisibleFlag = true;

  constructor(scene: THREE.Scene, envMap: THREE.Texture | null = null) {
    this.scene = scene;
    this.envMap = envMap;
    this.group.add(this.bodyMeshGroup);
    this.buildBoostFlames();
    this.buildBallArrow();
    this.buildContactShadow(scene);
    this.buildDebugHelpers();
    this.rebuildBody(0);
    scene.add(this.group);
    scene.add(this.debugGroup);
  }

  private readonly tmpWheelV = new THREE.Vector3();
  private readonly tmpCorner = new THREE.Vector3();
  private readonly cornerBuf = new Float32Array(8 * 3);
  private readonly lastTrackPos = new THREE.Vector3();
  private trackPosValid = false;
  /** 0..1 sideways slide of the car, updated by getWheelContacts (drives drift-deep snow tracks) */
  public trackSlip = 0;
  private hitboxSpec: CarBodySpec | null = null;

  /**
   * When the car lies on its roof or side, the footprint of the hitbox face touching the floor as a
   * capsule: out = [x0, z0, x1, z1, halfWidth, strength]. Returns false when upright or airborne.
   */
  public getBodyContact(out: Float32Array): boolean {
    const spec = this.hitboxSpec;
    if (!this.group.visible || !spec) return false;
    const q = this.group.quaternion;
    const upY = this.tmpCorner.set(0, 1, 0).applyQuaternion(q).y;
    if (upY > 0.55) return false; // on its wheels: the tyres do the work
    const [len, wid, hgt] = spec.hitboxSize;
    const [ox, oy, oz] = spec.hitboxOffset;
    let minY = Infinity;
    for (let i = 0; i < 8; i++) {
      this.tmpCorner
        .set(oy + (i & 1 ? wid : -wid) * 0.5, oz + (i & 2 ? hgt : -hgt) * 0.5, -ox + (i & 4 ? len : -len) * 0.5)
        .applyQuaternion(q)
        .add(this.group.position);
      this.cornerBuf[i * 3] = this.tmpCorner.x;
      this.cornerBuf[i * 3 + 1] = this.tmpCorner.y;
      this.cornerBuf[i * 3 + 2] = this.tmpCorner.z;
      minY = Math.min(minY, this.tmpCorner.y);
    }
    if (minY > 11) return false;
    // corners resting on the floor, then the farthest pair as the capsule axis
    const idx: number[] = [];
    for (let i = 0; i < 8; i++) if (this.cornerBuf[i * 3 + 1] < minY + 10) idx.push(i);
    let a = idx[0];
    let b = idx[0];
    let best = -1;
    for (let i = 0; i < idx.length; i++) {
      for (let j = i + 1; j < idx.length; j++) {
        const dx = this.cornerBuf[idx[i] * 3] - this.cornerBuf[idx[j] * 3];
        const dz = this.cornerBuf[idx[i] * 3 + 2] - this.cornerBuf[idx[j] * 3 + 2];
        const d = dx * dx + dz * dz;
        if (d > best) {
          best = d;
          a = idx[i];
          b = idx[j];
        }
      }
    }
    const ax = this.cornerBuf[a * 3];
    const az = this.cornerBuf[a * 3 + 2];
    const bx = this.cornerBuf[b * 3];
    const bz = this.cornerBuf[b * 3 + 2];
    const L = Math.hypot(bx - ax, bz - az);
    // half width: farthest touching corner from the axis
    let hw = 14;
    if (L > 1e-3) {
      const nx = -(bz - az) / L;
      const nz = (bx - ax) / L;
      for (const i of idx) {
        const d = Math.abs((this.cornerBuf[i * 3] - ax) * nx + (this.cornerBuf[i * 3 + 2] - az) * nz);
        hw = Math.max(hw, d * 0.5);
      }
    }
    // the face is a rectangle: the capsule axis runs between the short-edge midpoints
    const mx = (ax + bx) * 0.5;
    const mz = (az + bz) * 0.5;
    const half = Math.max(0, L * 0.5 - hw);
    const ux = L > 1e-3 ? (bx - ax) / L : 1;
    const uz = L > 1e-3 ? (bz - az) / L : 0;
    out[0] = mx - ux * half;
    out[1] = mz - uz * half;
    out[2] = mx + ux * half;
    out[3] = mz + uz * half;
    out[4] = hw;
    out[5] = Math.max(0.45, Math.min(1, 0.45 + (11 - minY) / 14));
    return true;
  }

  /**
   * World-space tyre contact patches for the four wheels, written as (x, y, z, width) quads into
   * `out` starting at `at`. Returns how many were written (0 while the car is hidden).
   */
  public getWheelContacts(out: Float32Array, at: number): number {
    if (!this.group.visible) {
      this.trackPosValid = false;
      return 0;
    }
    // sideways slide from frame-to-frame motion vs the car's facing (works for local and remote cars)
    const gp = this.group.position;
    if (this.trackPosValid) {
      const dx = gp.x - this.lastTrackPos.x;
      const dz = gp.z - this.lastTrackPos.z;
      const d = Math.hypot(dx, dz);
      if (d > 2.5 && d < 300) {
        this.tmpWheelV.set(1, 0, 0).applyQuaternion(this.group.quaternion);
        const rl = Math.hypot(this.tmpWheelV.x, this.tmpWheelV.z) || 1;
        const lateral = Math.abs((dx * this.tmpWheelV.x + dz * this.tmpWheelV.z) / rl) / d;
        const target = Math.max(0, Math.min(1, (lateral - 0.12) / 0.45));
        this.trackSlip += (target - this.trackSlip) * 0.35;
      } else {
        this.trackSlip *= 0.8;
      }
    }
    this.lastTrackPos.copy(gp);
    this.trackPosValid = true;
    let n = 0;
    for (let i = 0; i < 4 && at + n * 4 + 3 < out.length; i++) {
      const w = this.wheelMeshes[i];
      if (!w) continue;
      const r = i < 2 ? this.frontVisualRadius : this.backVisualRadius;
      this.tmpWheelV
        .set(w.position.x, w.position.y - r, w.position.z)
        .applyQuaternion(this.group.quaternion)
        .add(this.group.position);
      const o = at + n * 4;
      out[o] = this.tmpWheelV.x;
      out[o + 1] = this.tmpWheelV.y;
      out[o + 2] = this.tmpWheelV.z;
      out[o + 3] = r * (this.currentBodyIndex === BOSS_BODY_INDEX ? 1.5 : 1.15);
      n++;
    }
    return n;
  }

  public setVisible(visible: boolean): void {
    this.isVisibleFlag = visible;
    this.group.visible = visible;
    if (!visible) {
      this.contactShadow.visible = false;
      this.boostFlameL.visible = false;
      this.boostFlameR.visible = false;
      this.ballArrowGroup.visible = false;
      if (this.nameplateSprite) this.nameplateSprite.visible = false;
    }
  }

  public setNameplate(name: string | null, team: 0 | 1): void {
    if (!name) {
      if (this.nameplateSprite) this.nameplateSprite.visible = false;
      this.nameplateKey = '';
      return;
    }
    const key = `${team}:${name}`;
    if (key === this.nameplateKey && this.nameplateSprite) {
      this.nameplateSprite.visible = this.isVisibleFlag;
      return;
    }
    this.nameplateKey = key;

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 64);

    // Sleek RL team-colored nameplate pill
    const bg = team === 0 ? 'rgba(14, 116, 214, 0.88)' : 'rgba(220, 92, 18, 0.90)';
    const border = team === 0 ? '#7dd3fc' : '#fdba74';
    ctx.fillStyle = bg;
    ctx.strokeStyle = border;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(10, 10, 236, 44, 12);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 24px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name.slice(0, 14), 128, 33);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    if (!this.nameplateSprite) {
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
      this.nameplateSprite = new THREE.Sprite(mat);
      this.nameplateSprite.scale.set(170, 42.5, 1);
      this.nameplateSprite.renderOrder = 20;
      this.scene.add(this.nameplateSprite);
    } else {
      const mat = this.nameplateSprite.material as THREE.SpriteMaterial;
      mat.map?.dispose();
      mat.map = tex;
      mat.needsUpdate = true;
    }
    this.nameplateSprite.visible = this.isVisibleFlag;
  }

  public setEnvMap(envMap: THREE.Texture | null): void {
    this.envMap = envMap;
    for (const mat of this.envMaterials) {
      mat.envMap = envMap;
      mat.needsUpdate = true;
    }
  }

  private buildBoostFlames(): void {
    // Whisper-sleek translucent nozzle ignition jet (never blocks aerial vision) so the
    // ultra-fine Alpha Boost microparticle stream is the unmistakable star of the effect.
    const makeFlameMat = (inner: boolean) =>
      new THREE.ShaderMaterial({
        uniforms: this.flameUniforms,
        vertexShader: `
          varying vec2 vUv;
          void main() {
            vUv = uv;
            gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          }`,
        fragmentShader: `
          uniform float uTime;
          uniform vec3 uCore;
          uniform vec3 uMid;
          uniform vec3 uTail;
          uniform float uDiamond;
          varying vec2 vUv;
          float hash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
          float noise(vec2 p) {
            vec2 i = floor(p); vec2 f = fract(p);
            vec2 u = f * f * (3.0 - 2.0 * f);
            return mix(mix(hash(i), hash(i + vec2(1.0, 0.0)), u.x),
                       mix(hash(i + vec2(0.0, 1.0)), hash(i + vec2(1.0, 1.0)), u.x), u.y);
          }
          void main() {
            float t = vUv.y;                       // 0 at nozzle, 1 at tail tip
            float n = noise(vec2(vUv.x * 16.0, t * 8.0 - uTime * ${inner ? '44.0' : '32.0'}));
            n = 0.48 + 0.52 * n;
            float body = pow(1.0 - t, ${inner ? '2.6' : '2.2'}) * smoothstep(0.0, 0.08, t);
            float alpha = body * n * ${inner ? '0.56' : '0.32'};
            ${
              inner
                ? 'vec3 col = mix(uCore, uMid, smoothstep(0.0, 0.8, t));'
                : 'vec3 col = mix(mix(uCore, uMid, 0.45), uMid, smoothstep(0.0, 0.45, t));\n            col = mix(col, uTail, smoothstep(0.45, 1.0, t));'
            }
            if (uDiamond > 0.0) {
              float dia = uDiamond * pow(0.5 + 0.5 * cos(t * 34.0 - uTime * 4.0), 12.0) * (1.0 - t) * smoothstep(0.02, 0.12, t);
              col += uCore * dia * 1.1;
              alpha += dia * 0.35;
            }
            gl_FragColor = vec4(col * ${inner ? '1.15' : '0.92'}, clamp(alpha, 0.0, 1.0));
          }`,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });

    // Ultra-slender translucent thruster core (~3.5x shorter & 2.6x narrower than old solid cones)
    const outerGeo = new THREE.ConeGeometry(3.2, 32, 12, 5, true);
    outerGeo.rotateX(Math.PI / 2);
    outerGeo.translate(0, 0, 16);
    const innerGeo = new THREE.ConeGeometry(1.65, 18, 10, 4, true);
    innerGeo.rotateX(Math.PI / 2);
    innerGeo.translate(0, 0, 9);
    const outerMat = makeFlameMat(false);
    const innerMat = makeFlameMat(true);

    // Tight pinpoint thruster nozzle glow disc (dynamically tinted per boost trail)
    const glowCanvas = document.createElement('canvas');
    glowCanvas.width = glowCanvas.height = 64;
    const g = glowCanvas.getContext('2d')!;
    const grad = g.createRadialGradient(32, 32, 0, 32, 32, 32);
    grad.addColorStop(0, 'rgba(255,255,255,0.95)');
    grad.addColorStop(0.24, 'rgba(255,244,210,0.68)');
    grad.addColorStop(0.55, 'rgba(255,220,140,0.20)');
    grad.addColorStop(1, 'rgba(0,0,0,0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 64, 64);
    this.boostGlowMat = new THREE.SpriteMaterial({
      map: new THREE.CanvasTexture(glowCanvas),
      color: new THREE.Color(1.0, 0.85, 0.36),
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      transparent: true,
      opacity: 0.72,
    });

    const makeFlame = () => {
      const m = new THREE.Mesh(outerGeo, outerMat);
      const core = new THREE.Mesh(innerGeo, innerMat);
      const glow = new THREE.Sprite(this.boostGlowMat);
      glow.scale.set(13.5, 13.5, 1);
      glow.position.z = 1.2;
      m.add(core, glow);
      m.visible = false;
      m.renderOrder = 3;
      return m;
    };

    this.boostFlameL = makeFlame();
    this.boostFlameR = makeFlame();
    this.group.add(this.boostFlameL, this.boostFlameR);
  }

  private buildBallArrow(): void {
    const shape = new THREE.ConeGeometry(11, 32, 4);
    shape.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xf8fafc,
      transparent: true,
      opacity: 0.88,
    });
    const cone = new THREE.Mesh(shape, mat);
    cone.position.set(0, 0, -56);
    this.ballArrowGroup.add(cone);
    this.ballArrowGroup.visible = false;
    this.group.add(this.ballArrowGroup);
  }

  private buildContactShadow(scene: THREE.Scene): void {
    const geo = new THREE.PlaneGeometry(132, 170);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    });
    this.contactShadow = new THREE.Mesh(geo, mat);
    this.contactShadow.renderOrder = 1;
    scene.add(this.contactShadow);
  }

  private buildDebugHelpers(): void {
    this.debugGroup.visible = false;

    const comGeo = new THREE.SphereGeometry(6, 8, 8);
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

  /** The decal's chosen second colour (null = the decal's own). */
  private decalColor2(paint: CarPaintPreset): number | null {
    const d = DECAL_COLORS[this.loadout.decalColor];
    if (!d || d.hex === null) return null;
    if (d.hex === 'team') return this.team === 0 ? 0x2f8bff : 0xff7a1a;
    if (d.hex === 'trim') return paint.secondary;
    return d.hex;
  }

  /** Apply a cosmetic loadout (rebuilds the body only when a visual slot actually changed). */
  public setLoadout(loadout: Loadout, team: 0 | 1, matchMode = this.matchMode): void {
    const prev = this.loadout;
    const visualChanged =
      team !== this.team ||
      matchMode !== this.matchMode ||
      prev.paint !== loadout.paint ||
      prev.decal !== loadout.decal ||
      prev.finish !== loadout.finish ||
      prev.wheels !== loadout.wheels ||
      prev.rimColor !== loadout.rimColor ||
      prev.decalColor !== loadout.decalColor ||
      prev.topper !== loadout.topper;
    this.loadout = { ...loadout };
    this.team = team;
    this.matchMode = matchMode;
    this.applyBoostTrail();
    if (visualChanged && this.currentBodyIndex >= 0) {
      const body = this.currentBodyIndex;
      this.currentBodyIndex = -1;
      this.rebuildBody(body);
    }
  }

  public getLoadout(): Loadout {
    return this.loadout;
  }

  private applyBoostTrail(): void {
    const t = BOOST_TRAILS[this.loadout.boostTrail] ?? BOOST_TRAILS.standard;
    this.boostTrail = t;
    const tc = TEAM_RGB[this.team];
    const u = this.flameUniforms;
    u.uCore.value.set(...t.core);
    if (t.teamTinted) {
      u.uMid.value.set(tc[0] * 0.6 + 0.4, tc[1] * 0.6 + 0.4, tc[2] * 0.6 + 0.4);
      u.uTail.value.set(tc[0] * 0.8, tc[1] * 0.8, tc[2] * 0.8);
    } else {
      u.uMid.value.set(...t.mid);
      u.uTail.value.set(...t.tail);
    }
    if (this.boostGlowMat) {
      this.boostGlowMat.color.setRGB(
        u.uMid.value.x * 0.8 + 0.2,
        u.uMid.value.y * 0.8 + 0.2,
        u.uMid.value.z * 0.8 + 0.2
      );
    }
    u.uDiamond.value = t.diamonds ?? 0;
    this.flameWidth = t.flameWidth ?? 1;
    const len = t.length;
    if (this.boostFlameL) {
      this.boostFlameL.userData.trailLen = len;
      this.boostFlameR.userData.trailLen = len;
    }
  }

  public setPaintPreset(paintIndex: number): void {
    if (paintIndex === this.currentPaintIndex) return;
    this.currentPaintIndex = paintIndex;
    const prevBody = this.currentBodyIndex;
    this.currentBodyIndex = -1;
    this.rebuildBody(Math.max(0, prevBody));
  }

  /**
   * The car's visible body merged into one geometry in car-local space (positions and normals
   * only), for the Prototype boost's holographic afterimages. Rebuilt when the body changes.
   */
  public getGhostGeometry(): THREE.BufferGeometry | null {
    const isGlb = this.glbLoadedBodyIndex === this.currentBodyIndex;
    if (this.ghostGeo && this.ghostGeoBody === this.currentBodyIndex && this.ghostGeoGlb === isGlb) {
      return this.ghostGeo;
    }
    this.ghostGeo?.dispose();
    this.ghostGeo = null;
    this.ghostGeoBody = this.currentBodyIndex;
    this.ghostGeoGlb = isGlb;
    this.group.updateMatrixWorld(true);
    const inv = new THREE.Matrix4().copy(this.group.matrixWorld).invert();
    const rel = new THREE.Matrix4();
    const nrm = new THREE.Matrix3();
    const v = new THREE.Vector3();
    const parts: Array<{ g: THREE.BufferGeometry; m: THREE.Matrix4; n: THREE.Matrix3 }> = [];
    let verts = 0;
    let tris = 0;
    this.bodyMeshGroup.traverseVisible((o) => {
      const m = o as THREE.Mesh;
      if (!m.isMesh || (m as unknown as THREE.InstancedMesh).isInstancedMesh || (m as unknown as THREE.SkinnedMesh).isSkinnedMesh) return;
      const g = m.geometry;
      const pos = g?.getAttribute('position');
      if (!pos || pos.itemSize !== 3) return;
      rel.multiplyMatrices(inv, m.matrixWorld);
      parts.push({ g, m: rel.clone(), n: nrm.getNormalMatrix(rel).clone() });
      verts += pos.count;
      tris += g.index ? g.index.count : pos.count;
    });
    if (!parts.length || verts > 400000 || tris > 900000) return null;
    const P = new Float32Array(verts * 3);
    const N = new Float32Array(verts * 3);
    const I = new Uint32Array(tris);
    let vo = 0;
    let io = 0;
    for (const { g, m, n } of parts) {
      const pos = g.getAttribute('position');
      let nor = g.getAttribute('normal');
      if (!nor) {
        g.computeVertexNormals();
        nor = g.getAttribute('normal');
      }
      for (let i = 0; i < pos.count; i++) {
        v.fromBufferAttribute(pos, i).applyMatrix4(m);
        P[(vo + i) * 3] = v.x;
        P[(vo + i) * 3 + 1] = v.y;
        P[(vo + i) * 3 + 2] = v.z;
        if (nor) v.fromBufferAttribute(nor, i).applyMatrix3(n).normalize();
        else v.set(0, 1, 0);
        N[(vo + i) * 3] = v.x;
        N[(vo + i) * 3 + 1] = v.y;
        N[(vo + i) * 3 + 2] = v.z;
      }
      if (g.index) {
        const idx = g.index;
        for (let i = 0; i < idx.count; i++) I[io++] = idx.getX(i) + vo;
      } else {
        for (let i = 0; i < pos.count; i++) I[io++] = vo + i;
      }
      vo += pos.count;
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(P, 3));
    geo.setAttribute('normal', new THREE.BufferAttribute(N, 3));
    geo.setIndex(new THREE.BufferAttribute(I, 1));
    geo.computeBoundingSphere();
    this.ghostGeo = geo;
    return geo;
  }

  public rebuildBody(bodyIndex: number): void {
    if (bodyIndex === this.currentBodyIndex) return;
    this.currentBodyIndex = bodyIndex;
    this.ghostGeoBody = -2;

    disposeTopper(this.topperRig);
    this.topperRig = null;
    // Dispose previous body geometries cleanly (never dispose shared cached GLB buffers!)
    this.bodyMeshGroup.traverse((obj) => {
      const mesh = obj as THREE.Mesh;
      if (mesh.geometry && !mesh.userData.sharedGeo) {
        mesh.geometry.dispose();
      }
    });
    while (this.bodyMeshGroup.children.length > 0) {
      this.bodyMeshGroup.remove(this.bodyMeshGroup.children[0]);
    }
    this.wheelMeshes = [];
    this.wheelSpins = [];
    this.suspensionArms = [];
    this.envMaterials = [];
    this.glbLoadedBodyIndex = -1;
    this.fxScale = bodyIndex === BOSS_BODY_INDEX ? 2 : 1;

    const spec: CarBodySpec = getCarBodySpec(bodyIndex);
    this.hitboxSpec = spec;
    const basePaint: CarPaintPreset = CAR_PAINT_PRESETS[this.currentPaintIndex] ?? CAR_PAINT_PRESETS[0];
    const chosen = PAINTS[this.loadout.paint];
    const paint: CarPaintPreset = !chosen
      ? basePaint
      : this.matchMode
        ? { ...basePaint, accent: chosen.primary, secondary: chosen.secondary }
        : { ...basePaint, primary: chosen.primary, secondary: chosen.secondary, accent: chosen.accent };
    this.frontVisualTrackX = spec.frontWheelOffset[1];
    this.backVisualTrackX = spec.backWheelOffset[1];

    if (bodyIndex === BOSS_BODY_INDEX) {
      this.buildBossBody(spec, paint);
      return;
    }

    // Use authentic 3D GLB car models (Octane, Dominus, Fennec) with full paint/decal/shader/wheel parity
    if (hasGlbCarModel(bodyIndex)) {
      const tpl = getGlbCarTemplateSync(bodyIndex);
      if (tpl) {
        this.buildGlbCar(bodyIndex, tpl, spec, paint);
        return;
      }
      if (!this.glbPendingBodies.has(bodyIndex)) {
        this.glbPendingBodies.add(bodyIndex);
        void loadGlbCarTemplate(bodyIndex).then((loaded) => {
          this.glbPendingBodies.delete(bodyIndex);
          if (loaded && this.currentBodyIndex === bodyIndex && this.glbLoadedBodyIndex !== bodyIndex) {
            this.currentBodyIndex = -1;
            this.rebuildBody(bodyIndex);
          }
        });
      }
    }

    const [len, wid, hgt] = spec.hitboxSize;
    const [ox, oy, oz] = spec.hitboxOffset;
    const c = new THREE.Vector3(oy, oz, -ox);
    const halfL = len * 0.5;
    const halfH = hgt * 0.5;

    // Balanced glossy automotive PBR materials (crisp specular highlights without plastic/chrome blowout in Day or Night)
    // Cosmetic paint: finish (gloss/matte/pearl/chrome/carbon/shift/neon) + projected decal
    const paintMat = createPaintMaterial({
      primary: paint.primary,
      secondary: paint.secondary,
      accent: paint.accent,
      finishId: this.loadout.finish,
      decalId: this.loadout.decal,
      decalColor2: this.decalColor2(paint),
      envMap: this.envMap,
      boundsMin: new THREE.Vector3(-42, 0, -65),
      boundsSize: new THREE.Vector3(84, 50, 130),
      objOffset: new THREE.Vector3(),
    });
    const secondaryMat = new THREE.MeshStandardMaterial({
      color: paint.secondary,
      roughness: 0.38,
      metalness: 0.36,
      envMap: this.envMap,
      envMapIntensity: 0.72,
    });
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xdbe4ef,
      roughness: 0.20,
      metalness: 0.86,
      envMap: this.envMap,
      envMapIntensity: 1.05,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x243b55,
      emissive: 0x102238,
      emissiveIntensity: 0.42,
      roughness: 0.14,
      metalness: 0.36,
      envMap: this.envMap,
      envMapIntensity: 1.05,
    });
    const rimMat = new THREE.MeshStandardMaterial({
      color: paint.rim,
      roughness: 0.24,
      metalness: 0.80,
      envMap: this.envMap,
      envMapIntensity: 0.95,
    });
    this.envMaterials.push(paintMat, secondaryMat, chromeMat, glassMat, rimMat);

    // Lightweight non-IBL materials for matte trim & self-lit accents
    const carbonMat = new THREE.MeshLambertMaterial({ color: 0x1e293b });
    const tireMat = new THREE.MeshStandardMaterial({
      color: 0x2a2f36,
      map: getTireTreadTexture(),
      roughness: 0.92,
      metalness: 0.0,
    });
    const armMat = new THREE.MeshLambertMaterial({ color: 0x475569 });
    const accentGlowMat = new THREE.MeshBasicMaterial({ color: paint.accent });
    const headlightMat = new THREE.MeshBasicMaterial({ color: 0xf0f9ff });
    const pilotMat = new THREE.MeshBasicMaterial({ color: 0xff8c1a });
    this.brakeLightMat = new THREE.MeshBasicMaterial({ color: this.brakeIdleColor.clone() });

    // Geometry batching buckets for the static chassis (merges ~32 sub-meshes into 8 draw calls!)
    const paintGeos: THREE.BufferGeometry[] = [];
    const secondaryGeos: THREE.BufferGeometry[] = [];
    const carbonGeos: THREE.BufferGeometry[] = [];
    const chromeGeos: THREE.BufferGeometry[] = [];
    const glassGeos: THREE.BufferGeometry[] = [];
    const accentGeos: THREE.BufferGeometry[] = [];
    const headlightGeos: THREE.BufferGeometry[] = [];
    const brakeGeos: THREE.BufferGeometry[] = [];
    const pilotGeos: THREE.BufferGeometry[] = [];

    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const sc = new THREE.Vector3(1, 1, 1);
    const eu = new THREE.Euler();

    const pushGeo = (
      bucket: THREE.BufferGeometry[],
      geo: THREE.BufferGeometry,
      x: number,
      y: number,
      z: number,
      rx = 0,
      ry = 0,
      rz = 0
    ) => {
      eu.set(rx, ry, rz);
      q.setFromEuler(eu);
      p.set(x, y, z);
      m4.compose(p, q, sc);
      geo.applyMatrix4(m4);
      bucket.push(geo);
    };

    const pushBox = (
      bucket: THREE.BufferGeometry[],
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      rx = 0,
      ry = 0,
      rz = 0
    ) => {
      pushGeo(bucket, new THREE.BoxGeometry(w, h, d), x, y, z, rx, ry, rz);
    };

    // 1. Sculpted RL-accurate silhouette per hitbox with planted low ground clearance
    // (Visual skirts drop cleanly to ~8.5-9.5 UU off the turf like real RL, while hitboxWireframe stays 1:1 Bullet!)
    const bellyDrop = Math.max(4.5, oz - halfH + 8.2);
    const botY = -halfH - bellyDrop;

    interface CabinSpec {
      hoodEndZ: number;
      roofFrontZ: number;
      roofRearZ: number;
      deckStartZ: number;
      beltY: number;
      roofY: number;
      width: number;
      hasBPillar: boolean;
      pillarThick: number;
    }

    let lowerProfile: Array<[number, number]>;
    let cabin: CabinSpec;
    let bodyWidth = wid * 0.78;
    let spoilerY = halfH + 3.5;
    let spoilerZ = halfL - 10;
    let spoilerW = wid * 0.84;
    let exhaustSpacing = 12.5;
    let frontWheelW = 14.8;
    let backWheelW = 18.2;

    if (bodyIndex === 0) {
      // Iconic RL Octane: open-wheel nose, sculpted buggy hood, flush roll-cage greenhouse, rear engine & tall wing
      bodyWidth = wid * 0.46; // narrow open-wheel nose (~40 UU) clearing front tires
      lowerProfile = [
        [-halfL + 1.5, botY + 2.5],
        [-halfL + 2.5, botY + 11.5],
        [-halfL + 22, botY + 17.5],
        [-halfL + 38, botY + 22.5],
        [halfL - 22, botY + 23.0],
        [halfL - 3, botY + 18.5],
        [halfL - 5, botY + 2.0],
      ];
      cabin = {
        hoodEndZ: -halfL + 33,
        roofFrontZ: -halfL + 51,
        roofRearZ: halfL * 0.14,
        deckStartZ: halfL - 23,
        beltY: botY + 21.5,
        roofY: halfH + 1.6,
        width: wid * 0.45,
        hasBPillar: false,
        pillarThick: 2.6,
      };
      spoilerY = halfH + 5.8;
      spoilerZ = halfL - 6.5;
      spoilerW = wid * 0.86;
      exhaustSpacing = 12.6;
      frontWheelW = 15.2;
      backWheelW = 19.2;
    } else if (bodyIndex === 1) {
      // Iconic RL Dominus: long low-slung muscle hood, crisp fastback greenhouse, wide low deck spoiler
      bodyWidth = wid * 0.86;
      lowerProfile = [
        [-halfL + 1, botY + 1.5],
        [-halfL + 2, botY + 16.0],
        [-halfL + 50, botY + 19.5],
        [halfL - 12, botY + 19.5],
        [halfL - 1, botY + 17.5],
        [halfL - 2, botY + 1.5],
      ];
      cabin = {
        hoodEndZ: -halfL + 46,
        roofFrontZ: -halfL + 66,
        roofRearZ: halfL * 0.24,
        deckStartZ: halfL - 13,
        beltY: botY + 18.5,
        roofY: halfH + 0.6,
        width: wid * 0.68,
        hasBPillar: true,
        pillarThick: 2.8,
      };
      spoilerY = halfH - 3.8;
      spoilerZ = halfL - 5;
      spoilerW = wid * 0.88;
      exhaustSpacing = 15.5;
    } else if (bodyIndex === 2) {
      // Plank / Batmobile: ultra-low wedged interceptor nose, sleek flush fighter canopy + rear stabilizer fins
      bodyWidth = wid * 0.78;
      lowerProfile = [
        [-halfL + 1, botY + 1.0],
        [-halfL + 6, botY + 10.5],
        [-halfL + 44, botY + 15.5],
        [halfL - 12, botY + 16.0],
        [halfL - 2, botY + 12.5],
        [halfL - 4, botY + 1.5],
      ];
      cabin = {
        hoodEndZ: -halfL + 38,
        roofFrontZ: -halfL + 62,
        roofRearZ: halfL * 0.18,
        deckStartZ: halfL - 16,
        beltY: botY + 14.5,
        roofY: halfH + 0.4,
        width: wid * 0.44,
        hasBPillar: false,
        pillarThick: 2.2,
      };
      spoilerY = halfH - 2;
      spoilerZ = halfL - 9;
      spoilerW = wid * 0.88;
      exhaustSpacing = 9.5;
    } else if (bodyIndex === 3) {
      // Breakout: sharp wedged JDM coupe with low nose, raked flush windshield & fastback hatch
      bodyWidth = wid * 0.84;
      lowerProfile = [
        [-halfL + 1, botY + 1.5],
        [-halfL + 4, botY + 12.0],
        [-halfL + 50, botY + 18.0],
        [halfL - 6, botY + 18.8],
        [halfL - 2, botY + 14.0],
        [halfL - 3, botY + 1.5],
      ];
      cabin = {
        hoodEndZ: -halfL + 46,
        roofFrontZ: -halfL + 68,
        roofRearZ: halfL * 0.28,
        deckStartZ: halfL - 9,
        beltY: botY + 17.2,
        roofY: halfH + 0.4,
        width: wid * 0.64,
        hasBPillar: true,
        pillarThick: 2.6,
      };
      spoilerY = halfH - 2.4;
      spoilerZ = halfL - 6;
      spoilerW = wid * 0.86;
      exhaustSpacing = 14.5;
    } else if (bodyIndex === 4) {
      // Hybrid (Skyline / Endo): balanced GT coupe silhouette
      bodyWidth = wid * 0.82;
      lowerProfile = [
        [-halfL + 1, botY + 1.5],
        [-halfL + 3, botY + 15.5],
        [-halfL + 40, botY + 20.5],
        [halfL - 12, botY + 21.5],
        [halfL - 2, botY + 18.0],
        [halfL - 3, botY + 1.5],
      ];
      cabin = {
        hoodEndZ: -halfL + 37,
        roofFrontZ: -halfL + 56,
        roofRearZ: halfL * 0.26,
        deckStartZ: halfL - 14,
        beltY: botY + 19.6,
        roofY: halfH + 0.6,
        width: wid * 0.66,
        hasBPillar: true,
        pillarThick: 2.7,
      };
      spoilerY = halfH + 2.2;
      spoilerZ = halfL - 7;
      spoilerW = wid * 0.86;
      exhaustSpacing = 14;
    } else if (bodyIndex === 5) {
      // Merc: boxy armored battle van with clean fitted tall windshield & roof lightbar
      bodyWidth = wid * 0.86;
      lowerProfile = [
        [-halfL + 1, botY + 1.5],
        [-halfL + 2, botY + 24.5],
        [-halfL + 17, botY + 26.5],
        [halfL - 2, botY + 26.5],
        [halfL - 1, botY + 20.0],
        [halfL - 2, botY + 1.5],
      ];
      cabin = {
        hoodEndZ: -halfL + 14,
        roofFrontZ: -halfL + 26,
        roofRearZ: halfL - 6.5,
        deckStartZ: halfL - 3.5,
        beltY: botY + 25.0,
        roofY: halfH + 1.0,
        width: wid * 0.78,
        hasBPillar: true,
        pillarThick: 3.2,
      };
      spoilerY = halfH + 2.6;
      spoilerZ = halfL - 5;
      spoilerW = wid * 0.78;
      exhaustSpacing = 16;
    } else {
      // Iconic RL Fennec (bodyIndex 6, exact Octane hitbox):
      // Boxy Group-B rally hatchback — squared nose, flared box wheel-arches, crisp raked windshield,
      // long flat hatch roof, steep rear hatch glass & integrated upper hatch lip spoiler!
      bodyWidth = wid * 0.74;
      lowerProfile = [
        [-halfL + 1.2, botY + 1.8],
        [-halfL + 1.5, botY + 18.2],
        [-halfL + 36, botY + 22.8],
        [halfL - 3.5, botY + 23.2],
        [halfL - 1.8, botY + 17.5],
        [halfL - 2.8, botY + 1.8],
      ];
      cabin = {
        hoodEndZ: -halfL + 33,
        roofFrontZ: -halfL + 50,
        roofRearZ: halfL - 15.5,
        deckStartZ: halfL - 5.2,
        beltY: botY + 21.8,
        roofY: halfH + 1.2,
        width: wid * 0.68,
        hasBPillar: true,
        pillarThick: 3.1,
      };
      spoilerY = halfH + 1.6;
      spoilerZ = halfL - 11.5;
      spoilerW = wid * 0.72;
      exhaustSpacing = 16.5;
      frontWheelW = 15.4;
      backWheelW = 17.8;
    }

    // Extrude clean lower body shell
    paintGeos.push(buildProfileExtrusion(lowerProfile, bodyWidth, 2.4));

    // 1B. Flush Sculpted Greenhouse + Painted Roof Cap + Exact-Angle A / B / C Pillars!
    // Every vertex sits 100% flush along the beltline and roofline — ZERO sticking-out glass blocks!
    {
      const gInset = 1.4;
      const gProfile: Array<[number, number]> = [
        [cabin.hoodEndZ, cabin.beltY - 2.2],
        [cabin.roofFrontZ, cabin.roofY - 1.2],
        [cabin.roofRearZ, cabin.roofY - 1.2],
        [cabin.deckStartZ, cabin.beltY - 2.2],
      ];
      glassGeos.push(buildProfileExtrusion(gProfile, cabin.width - gInset, 1.4));

      // Painted flush roof panel capping the top of the greenhouse
      const roofLen = Math.max(8, cabin.roofRearZ - cabin.roofFrontZ + 3.2);
      const roofMidZ = (cabin.roofFrontZ + cabin.roofRearZ) * 0.5;
      pushBox(paintGeos, cabin.width + 1.2, 2.8, roofLen, 0, cabin.roofY - 0.3, roofMidZ);

      // Helper to lay a slim pillar exactly along the slope from (z0, y0) to (z1, y1)
      const pushPillar = (
        bucket: THREE.BufferGeometry[],
        z0: number,
        y0: number,
        z1: number,
        y1: number,
        thickX: number,
        thickY: number,
        xPos: number
      ) => {
        const dz = z1 - z0;
        const dy = y1 - y0;
        const pLen = Math.hypot(dz, dy) + 1.2;
        const pitchAng = -Math.atan2(dy, dz);
        pushBox(bucket, thickX, thickY, pLen, xPos, (y0 + y1) * 0.5, (z0 + z1) * 0.5, pitchAng, 0, 0);
      };

      const sideX = cabin.width * 0.5 + 0.1;
      for (const side of [-1, 1]) {
        // Painted A-pillars framing the windshield flush
        pushPillar(
          paintGeos,
          cabin.hoodEndZ - 0.5,
          cabin.beltY - 0.6,
          cabin.roofFrontZ + 0.5,
          cabin.roofY - 0.5,
          cabin.pillarThick,
          2.8,
          side * sideX
        );
        // Painted C-pillars framing the rear window / hatch flush (chunkier rally C-pillar on Fennec & Merc!)
        const cThickZ = bodyIndex === 6 || bodyIndex === 5 ? 5.2 : 3.2;
        pushPillar(
          paintGeos,
          cabin.roofRearZ - 0.5,
          cabin.roofY - 0.5,
          cabin.deckStartZ + 0.5,
          cabin.beltY - 0.6,
          cabin.pillarThick + (bodyIndex === 6 ? 0.6 : 0),
          cThickZ,
          side * sideX
        );
        // Painted upper door-frame roof rail connecting A-pillar to C-pillar
        pushBox(
          paintGeos,
          cabin.pillarThick * 0.92,
          2.5,
          roofLen + 1.0,
          side * sideX,
          cabin.roofY - 0.6,
          roofMidZ
        );
        // Slim dark B-pillar side-window divider on coupes/hatchbacks/vans
        if (cabin.hasBPillar) {
          const bZ = cabin.roofFrontZ + (cabin.roofRearZ - cabin.roofFrontZ) * 0.44;
          const bH = Math.max(4, cabin.roofY - cabin.beltY);
          pushBox(carbonGeos, 2.0, bH, 2.6, side * (cabin.width * 0.5 - 0.2), cabin.beltY + bH * 0.5, bZ);
        }
      }
      // Subtle dark windshield cowl trim strip right at base of glass
      pushBox(carbonGeos, cabin.width - 1.0, 1.8, 3.0, 0, cabin.beltY + 0.3, cabin.hoodEndZ - 0.4);
    }

    // Sidebody fenders / side-pods / wheel arches
    if (bodyIndex === 0) {
      // Octane signature tapered side-pods tucked cleanly between front & rear open wheels + over-wheel rear haunches
      for (const side of [-1, 1]) {
        pushBox(paintGeos, 15.0, 13.5, 42, side * (bodyWidth * 0.5 + 6.4), botY + 9.2, 4.5, 0, side * -0.08, 0);
        pushBox(carbonGeos, 11.5, 8.5, 4.5, side * (bodyWidth * 0.5 + 6.2), botY + 9.5, -16.2, 0, side * -0.08, 0);
        pushBox(accentGeos, 2.4, 2.6, 36, side * (bodyWidth * 0.5 + 13.5), botY + 8.5, 5.0);
        // Sculpted rear wheel-arch haunch flaring over the larger rear tires
        pushBox(secondaryGeos, 15.5, 6.2, 34, side * (bodyWidth * 0.5 + 6.8), botY + 23.5, halfL - 22, 0.12, 0, side * -0.14);
        // Aggressive front nose bumper & carbon splitter lip
        pushBox(carbonGeos, 26, 3.2, 10, 0, botY + 2.4, -halfL + 3.5);
        pushBox(secondaryGeos, 4.5, 7.5, 9, side * (bodyWidth * 0.5 - 1), botY + 6.2, -halfL + 4.5);
      }
    } else if (bodyIndex === 6) {
      // Fennec iconic squared Group-B rally widebody box-fenders + side skirts + twin hood vent louvres!
      const fenderW = (wid * 0.97 - bodyWidth) * 0.5;
      for (const side of [-1, 1]) {
        const fx = side * (bodyWidth * 0.5 + fenderW * 0.44);
        // Front squared box fender flare
        pushBox(paintGeos, fenderW + 1.5, 13.5, 30, fx, botY + 13.8, -halfL + 23);
        pushBox(carbonGeos, fenderW + 2.2, 2.4, 28, fx, botY + 20.6, -halfL + 23);
        // Rear squared box fender flare
        pushBox(paintGeos, fenderW + 1.8, 15.0, 34, fx, botY + 14.5, halfL - 23);
        pushBox(carbonGeos, fenderW + 2.4, 2.4, 32, fx, botY + 22.0, halfL - 23);
        // Low flat rally side sill connecting front & rear box fenders
        pushBox(paintGeos, fenderW * 0.85, 8.2, 42, side * (bodyWidth * 0.5 + fenderW * 0.34), botY + 6.2, 1.5);
        pushBox(accentGeos, 2.2, 2.4, 40, side * (bodyWidth * 0.5 + fenderW * 0.78), botY + 5.2, 1.5);
      }
      // Aggressive deep rally chin spoiler & twin hood cooling louvres
      pushBox(carbonGeos, bodyWidth + fenderW * 1.4, 3.8, 11, 0, botY + 2.4, -halfL + 4.2);
      for (const side of [-1, 1]) {
        pushBox(carbonGeos, 12.5, 1.6, 13.5, side * 14.5, botY + 21.8, -halfL + 20, 0.12, 0, 0);
      }
    } else {
      const sidePodW = (wid * 0.94 - bodyWidth) * 0.5;
      if (sidePodW > 2.0) {
        const podLen = len * 0.76;
        const podH = (hgt + bellyDrop) * 0.36;
        for (const side of [-1, 1]) {
          pushBox(
            paintGeos,
            sidePodW,
            podH,
            podLen,
            side * (bodyWidth * 0.5 + sidePodW * 0.42),
            botY + podH * 0.5 + 1.5,
            0
          );
          pushBox(
            accentGeos,
            2.2,
            2.6,
            podLen * 0.88,
            side * (bodyWidth * 0.5 + sidePodW * 0.92),
            botY + podH * 0.35 + 1.5,
            0
          );
        }
      }
      // Front chin splitter across all street/muscle/GT bodies
      pushBox(carbonGeos, bodyWidth * 0.94, 3.4, 11, 0, botY + 2.2, -halfL + 4);
    }

    // Center dark chassis undertray & racing center hood stripe
    pushBox(carbonGeos, bodyIndex === 0 ? bodyWidth * 1.15 : wid * 0.78, 4.2, len * 0.94, 0, botY + 2.1, 0);
    if (bodyIndex !== 6) {
      const hoodStripeLen = bodyIndex === 5 ? len * 0.16 : bodyIndex === 0 ? len * 0.27 : len * 0.34;
      pushBox(
        secondaryGeos,
        bodyWidth * 0.24,
        1.2,
        hoodStripeLen,
        0,
        cabin.beltY - (bodyIndex === 0 ? 3.2 : 0.4),
        -halfL + hoodStripeLen * 0.5 + 5,
        bodyIndex === 0 ? 0.22 : 0.05
      );
    } else {
      // Fennec twin rally hood stripes
      for (const side of [-1, 1]) {
        pushBox(secondaryGeos, 4.2, 1.2, 28, side * 5.2, botY + 21.1, -halfL + 18, 0.12, 0, 0);
      }
    }

    // Body-specific iconic details
    if (bodyIndex === 0) {
      // Exposed rear twin-turbo V8 block, intake plenum & chrome header pipes
      pushBox(chromeGeos, 24, 12, 24, 0, botY + 24.5, halfL - 19);
      pushGeo(secondaryGeos, new THREE.CylinderGeometry(5.2, 6.2, 18, 10), 0, botY + 29.5, halfL - 19, Math.PI / 2);
      for (const side of [-1, 1]) {
        pushGeo(chromeGeos, new THREE.CylinderGeometry(2.1, 2.1, 28, 8), side * 14.5, botY + 25.5, halfL - 17, 0.55);
      }
    } else if (bodyIndex === 1) {
      // Dominus supercharger scoop
      pushBox(chromeGeos, 22, 8.5, 24, 0, botY + 21.8, -halfL + 29);
      pushBox(accentGeos, 17, 4.2, 3, 0, botY + 22.8, -halfL + 17);
    } else if (bodyIndex === 2) {
      // Plank Batmobile swept rear fins
      for (const side of [-1, 1]) {
        pushBox(secondaryGeos, 3.2, 16, 38, side * (wid * 0.40), halfH - 2.5, halfL - 20, 0, 0, side * -0.22);
      }
    } else if (bodyIndex === 5) {
      // Merc roof lightbar
      pushBox(carbonGeos, wid * 0.64, 4.6, 6.5, 0, halfH + 3.0, -halfL + 34);
      pushBox(headlightGeos, wid * 0.56, 2.6, 2.2, 0, halfH + 3.0, -halfL + 30.8);
    }

    // Front headlights & aggressive recessed grille (placed flush on beveled nose face!)
    const hlW = bodyIndex === 6 ? 16.5 : Math.min(16, bodyWidth * 0.28);
    const hlSpread = bodyIndex === 6 ? bodyWidth * 0.34 : bodyWidth * 0.33;
    const hlY = bodyIndex === 0 ? botY + 10.5 : bodyIndex === 6 ? botY + 13.4 : botY + 11.8;
    const hlZ = bodyIndex === 6 ? -halfL - 1.5 : -halfL + 1.2;
    for (const side of [-1, 1]) {
      pushBox(headlightGeos, hlW, bodyIndex === 6 ? 4.4 : 4.2, 2.6, side * hlSpread, hlY, hlZ);
      if (bodyIndex === 6) {
        // Fennec dark headlight bezel housing + lower rally fog intake
        pushBox(carbonGeos, hlW + 3.0, 6.4, 2.0, side * hlSpread, hlY, hlZ + 0.6);
        pushBox(carbonGeos, 13.5, 4.4, 2.2, side * hlSpread, botY + 6.4, hlZ + 0.3);
      }
    }
    pushBox(
      carbonGeos,
      bodyIndex === 6 ? bodyWidth * 0.38 : hlSpread * 1.45,
      bodyIndex === 6 ? 5.6 : 4.2,
      2.4,
      0,
      hlY - (bodyIndex === 6 ? 0.2 : 3.0),
      hlZ + 0.2
    );

    // Sculpted rear diffuser + recessed taillight fascia
    const rearFasciaW = bodyIndex === 0 ? bodyWidth * 1.05 : bodyIndex === 6 ? wid * 0.86 : bodyWidth * 0.94;
    pushBox(carbonGeos, rearFasciaW, 10.5, 7.2, 0, botY + 7.2, halfL - 2.6);
    for (const sx of [-rearFasciaW * 0.34, 0, rearFasciaW * 0.34]) {
      pushBox(secondaryGeos, 2.2, 7.5, 4.4, sx, botY + 6.2, halfL + 0.6);
    }

    const tlY = bodyIndex === 0 ? botY + 19.5 : bodyIndex === 6 ? botY + 18.2 : botY + 15.8;
    const tlZ = bodyIndex === 0 ? halfL - 3.2 : halfL - 0.6;
    pushBox(carbonGeos, rearFasciaW * 0.96, bodyIndex === 6 ? 7.2 : 6.0, 4.4, 0, tlY, tlZ - 0.6);

    const tlW = bodyIndex === 6 ? 21.0 : Math.min(17, rearFasciaW * 0.30);
    const tlSpread = bodyIndex === 6 ? rearFasciaW * 0.34 : rearFasciaW * 0.32;
    for (const side of [-1, 1]) {
      pushBox(brakeGeos, tlW, bodyIndex === 6 ? 4.4 : 3.6, 2.8, side * tlSpread, tlY, tlZ + 1.1);
    }
    pushBox(accentGeos, bodyIndex === 6 ? 11.0 : 7.0, 2.4, 1.8, 0, tlY, tlZ + 1.0);

    // Rear spoiler wing (or Fennec's integrated rally roof hatch lip!)
    if (bodyIndex === 6) {
      // Iconic Fennec roof-mounted hatch lip spoiler
      pushBox(paintGeos, spoilerW, 3.2, 11.5, 0, spoilerY, spoilerZ, 0.14);
      pushBox(accentGeos, spoilerW * 0.92, 1.4, 2.2, 0, spoilerY + 1.2, spoilerZ + 5.2);
      for (const side of [-1, 1]) {
        pushBox(carbonGeos, 2.4, 6.2, 10.5, side * (spoilerW * 0.49), spoilerY - 1.2, spoilerZ);
      }
    } else if (bodyIndex !== 2) {
      pushBox(secondaryGeos, spoilerW, 3.4, 14.5, 0, spoilerY, spoilerZ, 0.16);
      pushBox(accentGeos, spoilerW * 0.96, 1.6, 2.4, 0, spoilerY + 1.3, spoilerZ + 6.8);
      for (const side of [-1, 1]) {
        pushBox(paintGeos, 2.6, 10.5, 16.5, side * (spoilerW * 0.5), spoilerY - 0.6, spoilerZ);
      }
      const strutH = Math.max(7, spoilerY - (halfH - 9.5));
      for (const side of [-1, 1]) {
        pushBox(carbonGeos, 3.4, strutH, 6.5, side * (spoilerW * 0.27), spoilerY - strutH * 0.5, spoilerZ - 1.2, -0.14);
      }
    }

    // Dual recessed chrome rocket boosters
    const exhaustY = botY + 11.2;
    const exhaustZ = halfL + 1.8;
    for (const side of [-1, 1]) {
      pushGeo(chromeGeos, new THREE.CylinderGeometry(5.6, 6.6, 15, 12), side * exhaustSpacing, exhaustY, exhaustZ - 4.5, Math.PI / 2);
      pushGeo(carbonGeos, new THREE.CylinderGeometry(4.2, 4.2, 3.2, 12), side * exhaustSpacing, exhaustY, exhaustZ + 1.6, Math.PI / 2);
      pushGeo(pilotGeos, new THREE.TorusGeometry(3.6, 0.85, 6, 14), side * exhaustSpacing, exhaustY, exhaustZ + 2.8);
    }

    // Build merged chassis group (only 9 draw calls for the entire detailed car body!)
    const chassisGroup = new THREE.Group();
    chassisGroup.position.copy(c);

    const addChassisBatch = (geos: THREE.BufferGeometry[], mat: THREE.Material, castShadow = false) => {
      const merged = mergeCarGeos(geos);
      if (!merged) return;
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = castShadow;
      chassisGroup.add(m);
    };
    addChassisBatch(paintGeos, paintMat, true);
    const paintMesh = chassisGroup.children[chassisGroup.children.length - 1] as THREE.Mesh | undefined;
    if (paintMesh) fitPaintMaterialToGeometry(paintMat, paintMesh.geometry, c);
    this.topperAnchor.set(c.x, c.y + cabin.roofY + 0.8, c.z + (cabin.roofFrontZ + cabin.roofRearZ) * 0.5);
    addChassisBatch(secondaryGeos, secondaryMat, true);
    addChassisBatch(carbonGeos, carbonMat, false);
    addChassisBatch(chromeGeos, chromeMat, false);
    addChassisBatch(glassGeos, glassMat, false);
    addChassisBatch(accentGeos, accentGlowMat, false);
    addChassisBatch(headlightGeos, headlightMat, false);
    addChassisBatch(brakeGeos, this.brakeLightMat, false);
    addChassisBatch(pilotGeos, pilotMat, false);

    this.bodyMeshGroup.add(chassisGroup);
    this.attachTopper();

    // Exhaust anchors for boost flames & particles
    this.exhaustLocalLeft.set(c.x - exhaustSpacing, c.y + exhaustY, c.z + exhaustZ + 3.2);
    this.exhaustLocalRight.set(c.x + exhaustSpacing, c.y + exhaustY, c.z + exhaustZ + 3.2);
    this.boostFlameL.position.copy(this.exhaustLocalLeft);
    this.boostFlameR.position.copy(this.exhaustLocalRight);

    // 2. Exact Bullet Hitbox Wireframe (1:1 match to btBoxShape!)
    const boxGeo = new THREE.BoxGeometry(wid, hgt, len);
    const edges = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose();
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    });
    this.hitboxWireframe = new THREE.LineSegments(edges, wireMat);
    this.hitboxWireframe.position.copy(c);
    this.hitboxWireframe.visible = this.debugGroup.visible;
    this.hitboxWireframe.renderOrder = 997;
    this.bodyMeshGroup.add(this.hitboxWireframe);

    // 3. Authentic Chunky RL Wheels (bottom-aligned 1:1 to exact Bullet ground contact!)
    this.frontVisualRadius = bodyIndex === 0 ? 16.0 : Math.max(spec.frontWheelRadius * 1.2, 15.2);
    this.backVisualRadius = bodyIndex === 0 ? 18.8 : Math.max(spec.backWheelRadius * 1.2, 17.6);

    const buildWheelGeos = (rad: number, wheelW: number) => {
      const look = buildWheelLook(this.loadout.wheels, rad, wheelW);
      return {
        tireGeo: mergeCarGeos([...look.tireGeos, ...look.tireExtraGeos])!,
        rimGeo: mergeCarGeos(look.rimGeos)!,
        glowGeo: mergeCarGeos(look.glowGeos),
        discGeo: mergeCarGeos(look.brakeDiscGeos),
        caliperGeo: mergeCarGeos(look.caliperGeos),
        look,
      };
    };

    const frontGeos = buildWheelGeos(this.frontVisualRadius, frontWheelW);
    const backGeos = buildWheelGeos(this.backVisualRadius, backWheelW);
    rimMat.metalness = frontGeos.look.rimMetalness;
    rimMat.roughness = frontGeos.look.rimRoughness;
    if (frontGeos.look.rimColorOverride !== null) rimMat.color.setHex(frontGeos.look.rimColorOverride);
    // Rim colour slot overrides the style's own colour
    const rimCol = RIM_COLORS[this.loadout.rimColor];
    if (rimCol && rimCol.hex !== null) {
      rimMat.color.setHex(rimCol.hex === 'team' ? (this.team === 0 ? 0x2f8bff : 0xff7a1a) : rimCol.hex);
      rimMat.metalness = rimCol.metalness;
      rimMat.roughness = rimCol.roughness;
    }
    tireMat.side = THREE.DoubleSide;
    const brakeDiscMat = new THREE.MeshStandardMaterial({ color: 0x8b929c, metalness: 0.9, roughness: 0.42, envMap: this.envMap, envMapIntensity: 0.6 });
    const caliperMat = new THREE.MeshStandardMaterial({ color: 0xd61f26, metalness: 0.35, roughness: 0.35 });

    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const isLeft = i % 2 === 1;
      const geos = isFront ? frontGeos : backGeos;

      const steerGroup = new THREE.Group();
      const spinGroup = new THREE.Group();

      const tireMesh = new THREE.Mesh(geos.tireGeo, tireMat);
      tireMesh.castShadow = true;
      const rimMesh = new THREE.Mesh(geos.rimGeo, rimMat);
      spinGroup.add(tireMesh, rimMesh);
      if (geos.glowGeo) spinGroup.add(new THREE.Mesh(geos.glowGeo, accentGlowMat));
      if (geos.discGeo) spinGroup.add(new THREE.Mesh(geos.discGeo, brakeDiscMat));
      if (geos.caliperGeo) steerGroup.add(new THREE.Mesh(geos.caliperGeo, caliperMat));
      steerGroup.add(spinGroup);

      const offset = isFront ? spec.frontWheelOffset : spec.backWheelOffset;
      const visOffset = isFront
        ? this.frontVisualRadius - spec.frontWheelRadius
        : this.backVisualRadius - spec.backWheelRadius;
      const localX = isLeft ? -offset[1] : offset[1];
      const localY = offset[2] - 8 + visOffset;
      const localZ = -offset[0];
      steerGroup.position.set(localX, localY, localZ);
      this.bodyMeshGroup.add(steerGroup);
      this.wheelMeshes.push(steerGroup);
      this.wheelSpins.push(spinGroup);

      // Beefy sculpted suspension wishbone control arm
      const armGeo = new THREE.BoxGeometry(Math.abs(localX) * 0.88, 3.6, 5.4);
      const arm = new THREE.Mesh(armGeo, armMat);
      arm.position.set(localX * 0.5, localY + 2, localZ);
      this.bodyMeshGroup.add(arm);
      this.suspensionArms.push(arm);
    }
  }

  private buildGlbCar(bodyIndex: number, tpl: GlbCarTemplate, spec: CarBodySpec, paint: CarPaintPreset): void {
    const profile = GLB_CAR_PROFILES[bodyIndex] ?? GLB_CAR_PROFILES[6];
    this.glbLoadedBodyIndex = bodyIndex;

    const [len, wid, hgt] = spec.hitboxSize;
    const [ox, oy, oz] = spec.hitboxOffset;
    const c = new THREE.Vector3(oy, oz, -ox);

    // Authentic 3D car PBR materials: team-recolorable primary body with full decal/finish shader + painted trim + textured chassis
    const bodyMat = createPaintMaterial({
      primary: paint.primary,
      secondary: paint.secondary,
      accent: paint.accent,
      finishId: this.loadout.finish,
      decalId: this.loadout.decal,
      decalColor2: this.decalColor2(paint),
      envMap: this.envMap,
      boundsMin: new THREE.Vector3(-42, 0, -65),
      boundsSize: new THREE.Vector3(84, 50, 130),
      objOffset: new THREE.Vector3(),
    });
    if (tpl.bodyAoMap && profile.aoMapIntensity) {
      bodyMat.aoMap = tpl.bodyAoMap;
      bodyMat.aoMapIntensity = profile.aoMapIntensity;
    }
    {
      const box = fitPaintMaterialToGeometry(bodyMat, tpl.bodyGeo, new THREE.Vector3());
      if (profile.decalBoundsMaxY !== undefined) {
        const u = (bodyMat.userData as { cosUniforms?: Record<string, { value: unknown }> }).cosUniforms;
        if (u?.uBoundsSize) {
          (u.uBoundsSize.value as THREE.Vector3).y = Math.max(1, profile.decalBoundsMaxY - box.min.y);
        }
      }
      if (profile.topperAnchor) {
        this.topperAnchor.set(...profile.topperAnchor);
      } else {
        this.topperAnchor.set((box.min.x + box.max.x) * 0.5, box.max.y - 0.5, (box.min.z + box.max.z) * 0.5 + 6);
      }
    }
    const trimMat = new THREE.MeshStandardMaterial({
      color: paint.secondary,
      roughness: 0.46,
      metalness: 0.42,
      envMap: this.envMap,
      envMapIntensity: 0.72,
    });
    const chassisMat = new THREE.MeshStandardMaterial({
      map: tpl.chassisMap,
      color: 0xffffff,
      roughness: profile.chassisStyle.roughness,
      metalness: profile.chassisStyle.metalness,
      envMap: this.envMap,
      envMapIntensity: profile.chassisStyle.envMapIntensity,
    });
    const windowMat = new THREE.MeshStandardMaterial({
      color: 0x101c2e,
      emissive: 0x081322,
      emissiveIntensity: 0.35,
      roughness: 0.12,
      metalness: 0.40,
      envMap: this.envMap,
      envMapIntensity: 1.15,
    });
    const rimMat = new THREE.MeshStandardMaterial({
      map: tpl.rimMap,
      normalMap: tpl.rimNormalMap,
      normalScale: new THREE.Vector2(0.85, 0.85),
      color: profile.stockRimStyle.color,
      emissive: profile.stockRimStyle.emissive,
      emissiveIntensity: profile.stockRimStyle.emissiveIntensity,
      roughness: profile.stockRimStyle.roughness,
      metalness: profile.stockRimStyle.metalness,
      envMap: this.envMap,
      envMapIntensity: profile.stockRimStyle.envMapIntensity,
    });
    const treadMat = new THREE.MeshStandardMaterial({
      map: tpl.treadMap,
      color: profile.treadStyle.color,
      normalMap: tpl.treadNormalMap,
      normalScale: new THREE.Vector2(0.9, 0.9),
      roughness: profile.treadStyle.roughness,
      metalness: profile.treadStyle.metalness,
      envMap: this.envMap,
      envMapIntensity: profile.treadStyle.envMapIntensity,
    });
    this.envMaterials.push(bodyMat, trimMat, chassisMat, windowMat, rimMat, treadMat);
    this.brakeLightMat = new THREE.MeshBasicMaterial({ color: this.brakeIdleColor.clone() });

    const makeSharedMesh = (geo: THREE.BufferGeometry, mat: THREE.Material, castShadow: boolean): THREE.Mesh => {
      const m = new THREE.Mesh(geo, mat);
      m.castShadow = castShadow;
      m.userData.sharedGeo = true;
      return m;
    };

    // Baked chassis meshes aligned 1:1 with RocketSim local car coordinates
    this.bodyMeshGroup.add(
      makeSharedMesh(tpl.bodyGeo, bodyMat, true),
      makeSharedMesh(tpl.trimGeo, trimMat, true),
      makeSharedMesh(tpl.chassisGeo, chassisMat, false),
      makeSharedMesh(tpl.windowGeo, windowMat, false)
    );
    if (tpl.headlightsGeo) {
      const headlightsMat = new THREE.MeshBasicMaterial({ color: 0xf4faff });
      this.bodyMeshGroup.add(makeSharedMesh(tpl.headlightsGeo, headlightsMat, false));
    }
    this.attachTopper();

    // Exhaust anchors aligned to the car's dual rear rocket booster thrusters
    this.exhaustLocalLeft.set(...profile.exhaustLeft);
    this.exhaustLocalRight.set(...profile.exhaustRight);
    this.boostFlameL.position.copy(this.exhaustLocalLeft);
    this.boostFlameR.position.copy(this.exhaustLocalRight);

    // Exact Bullet Hitbox Wireframe (1:1 btBoxShape)
    const boxGeo = new THREE.BoxGeometry(wid, hgt, len);
    const edges = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose();
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    });
    this.hitboxWireframe = new THREE.LineSegments(edges, wireMat);
    this.hitboxWireframe.position.copy(c);
    this.hitboxWireframe.visible = this.debugGroup.visible;
    this.hitboxWireframe.renderOrder = 997;
    this.bodyMeshGroup.add(this.hitboxWireframe);

    // 4 Live Spinning, Steering, Suspension-Tracked wheels: the model's own stock wheels
    // (Diecis on Octane, Cristianos on Dominus, Goldstones on Fennec), otherwise the chosen
    // custom wheel style built to this car's exact wheel dimensions.
    this.frontVisualRadius = profile.frontVisualRadius;
    this.backVisualRadius = profile.backVisualRadius;
    this.frontVisualTrackX = profile.frontVisualTrackX;
    this.backVisualTrackX = profile.backVisualTrackX;
    const rearScale = this.backVisualRadius / this.frontVisualRadius;
    const rimCol = RIM_COLORS[this.loadout.rimColor];
    const rimHex = rimCol && rimCol.hex !== null ? (rimCol.hex === 'team' ? (this.team === 0 ? 0x2f8bff : 0xff7a1a) : rimCol.hex) : null;
    const stockWheels = this.loadout.wheels === 'stock' || !this.loadout.wheels;

    type WheelParts = { spin: THREE.Object3D[]; steer: THREE.Object3D[] };
    let makeWheel: (isFront: boolean, isLeft: boolean) => WheelParts;
    if (stockWheels) {
      if (rimHex !== null) {
        // Repaint the stock rims while preserving any normal-map detail
        rimMat.map = null;
        rimMat.emissive.setHex(0x000000);
        rimMat.emissiveIntensity = 0;
        rimMat.color.setHex(rimHex);
        rimMat.metalness = rimCol.metalness;
        rimMat.roughness = rimCol.roughness;
        rimMat.needsUpdate = true;
      }
      makeWheel = (isFront, isLeft) => {
        const wPart = isLeft ? tpl.wheelLeft : tpl.wheelRight;
        const rim = makeSharedMesh(wPart.rimGeo, rimMat, false);
        const tread = makeSharedMesh(wPart.treadGeo, treadMat, true);
        if (!isFront) {
          rim.scale.setScalar(rearScale);
          tread.scale.setScalar(rearScale);
        }
        return { spin: [rim, tread], steer: [] };
      };
    } else {
      const look = (rad: number, w: number) => {
        const l = buildWheelLook(this.loadout.wheels, rad, w);
        return {
          tire: mergeCarGeos([...l.tireGeos, ...l.tireExtraGeos])!,
          rim: mergeCarGeos(l.rimGeos)!,
          glow: mergeCarGeos(l.glowGeos),
          disc: mergeCarGeos(l.brakeDiscGeos),
          caliper: mergeCarGeos(l.caliperGeos),
          l,
        };
      };
      const front = look(this.frontVisualRadius, profile.customFrontWheelWidth);
      const back = look(this.backVisualRadius, profile.customBackWheelWidth);
      const pRim = new THREE.MeshStandardMaterial({
        color: paint.rim,
        roughness: front.l.rimRoughness,
        metalness: front.l.rimMetalness,
        envMap: this.envMap,
        envMapIntensity: 0.95,
      });
      if (front.l.rimColorOverride !== null) pRim.color.setHex(front.l.rimColorOverride);
      if (rimHex !== null) {
        pRim.color.setHex(rimHex);
        pRim.metalness = rimCol.metalness;
        pRim.roughness = rimCol.roughness;
      }
      const pTire = new THREE.MeshStandardMaterial({ color: 0x2a2f36, map: getTireTreadTexture(), roughness: 0.92, metalness: 0, side: THREE.DoubleSide });
      const pGlow = new THREE.MeshBasicMaterial({ color: paint.accent });
      const pDisc = new THREE.MeshStandardMaterial({ color: 0x8b929c, metalness: 0.9, roughness: 0.42, envMap: this.envMap, envMapIntensity: 0.6 });
      const pCaliper = new THREE.MeshStandardMaterial({ color: 0xd61f26, metalness: 0.35, roughness: 0.35 });
      this.envMaterials.push(pRim, pDisc);
      makeWheel = (isFront) => {
        const g = isFront ? front : back;
        const tire = new THREE.Mesh(g.tire, pTire);
        tire.castShadow = true;
        const spin: THREE.Object3D[] = [tire, new THREE.Mesh(g.rim, pRim)];
        if (g.glow) spin.push(new THREE.Mesh(g.glow, pGlow));
        if (g.disc) spin.push(new THREE.Mesh(g.disc, pDisc));
        return { spin, steer: g.caliper ? [new THREE.Mesh(g.caliper, pCaliper)] : [] };
      };
    }

    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const isLeft = i % 2 === 1;

      const steerGroup = new THREE.Group();
      const spinGroup = new THREE.Group();
      const parts = makeWheel(isFront, isLeft);
      spinGroup.add(...parts.spin);
      if (parts.steer.length) steerGroup.add(...parts.steer);
      steerGroup.add(spinGroup);

      const offset = isFront ? spec.frontWheelOffset : spec.backWheelOffset;
      const trackX = isFront ? this.frontVisualTrackX : this.backVisualTrackX;
      const localX = isLeft ? -trackX : trackX;
      const localY = -spec.restZ + (isFront ? this.frontVisualRadius : this.backVisualRadius);
      const localZ = -offset[0];
      steerGroup.position.set(localX, localY, localZ);
      this.bodyMeshGroup.add(steerGroup);
      this.wheelMeshes.push(steerGroup);
      this.wheelSpins.push(spinGroup);
    }
  }

  /** RuofanGPT's Juggernaut: detailed original body + monster tyres on the doubled Octane chassis. */
  private buildBossBody(spec: CarBodySpec, paint: CarPaintPreset): void {
    const [len, wid, hgt] = spec.hitboxSize;
    const [ox, oy, oz] = spec.hitboxOffset;
    const c = new THREE.Vector3(oy, oz, -ox);
    const paintMat = createPaintMaterial({
      primary: paint.primary,
      secondary: paint.secondary,
      accent: paint.accent,
      finishId: this.loadout.finish,
      decalId: this.loadout.decal,
      decalColor2: this.decalColor2(paint),
      envMap: this.envMap,
      boundsMin: new THREE.Vector3(-80, 0, -150),
      boundsSize: new THREE.Vector3(160, 110, 265),
      objOffset: new THREE.Vector3(),
    });
    const trimMat = new THREE.MeshStandardMaterial({ color: paint.secondary, roughness: 0.4, metalness: 0.45, envMap: this.envMap, envMapIntensity: 0.8 });
    this.brakeLightMat = new THREE.MeshBasicMaterial({ color: this.brakeIdleColor.clone() });
    const parts = buildBossCar({ paintMat, trimMat, envMap: this.envMap, accent: paint.accent, brakeMat: this.brakeLightMat });
    fitPaintMaterialToGeometry(paintMat, parts.paintGeo, new THREE.Vector3());
    this.envMaterials.push(paintMat, trimMat);
    for (const m of parts.materials) if (m instanceof THREE.MeshStandardMaterial) this.envMaterials.push(m);
    this.bodyMeshGroup.add(parts.group);
    this.topperAnchor.copy(parts.topperAnchor);
    this.attachTopper();
    this.exhaustLocalLeft.copy(parts.exhaustLeft);
    this.exhaustLocalRight.copy(parts.exhaustRight);
    this.boostFlameL.position.copy(this.exhaustLocalLeft);
    this.boostFlameR.position.copy(this.exhaustLocalRight);

    const boxGeo = new THREE.BoxGeometry(wid, hgt, len);
    const edges = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose();
    this.hitboxWireframe = new THREE.LineSegments(edges, new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.92, depthTest: false }));
    this.hitboxWireframe.position.copy(c);
    this.hitboxWireframe.visible = this.debugGroup.visible;
    this.hitboxWireframe.renderOrder = 997;
    this.bodyMeshGroup.add(this.hitboxWireframe);

    // Monster tyres: true physics radius, knobbly off-road tread, rims in the accent colour
    this.frontVisualRadius = spec.frontWheelRadius;
    this.backVisualRadius = spec.backWheelRadius;
    this.frontVisualTrackX = spec.frontWheelOffset[1];
    this.backVisualTrackX = spec.backWheelOffset[1];
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x1f2329, roughness: 0.9, metalness: 0, side: THREE.DoubleSide });
    const rimMat = new THREE.MeshStandardMaterial({ color: paint.accent, roughness: 0.25, metalness: 0.75, envMap: this.envMap, envMapIntensity: 1.0 });
    const discMat = new THREE.MeshStandardMaterial({ color: 0x8b929c, metalness: 0.9, roughness: 0.42, envMap: this.envMap, envMapIntensity: 0.6 });
    const caliperMat = new THREE.MeshStandardMaterial({ color: 0xd61f26, metalness: 0.35, roughness: 0.35 });
    this.envMaterials.push(rimMat, discMat);
    const build = (rad: number, w: number) => {
      const look = buildWheelLook('offroad', rad, w);
      return {
        tire: mergeCarGeos([...look.tireGeos, ...look.tireExtraGeos])!,
        rim: mergeCarGeos(look.rimGeos)!,
        disc: mergeCarGeos(look.brakeDiscGeos),
        cal: mergeCarGeos(look.caliperGeos),
      };
    };
    const front = build(spec.frontWheelRadius, BOSS_FRONT_WHEEL_W);
    const back = build(spec.backWheelRadius, BOSS_BACK_WHEEL_W);
    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const isLeft = i % 2 === 1;
      const g = isFront ? front : back;
      const steerGroup = new THREE.Group();
      const spinGroup = new THREE.Group();
      const tire = new THREE.Mesh(g.tire, tireMat);
      tire.castShadow = true;
      spinGroup.add(tire, new THREE.Mesh(g.rim, rimMat));
      if (g.disc) spinGroup.add(new THREE.Mesh(g.disc, discMat));
      if (g.cal) steerGroup.add(new THREE.Mesh(g.cal, caliperMat));
      steerGroup.add(spinGroup);
      const offset = isFront ? spec.frontWheelOffset : spec.backWheelOffset;
      const trackX = isFront ? this.frontVisualTrackX : this.backVisualTrackX;
      steerGroup.position.set(isLeft ? -trackX : trackX, offset[2] - 64, -offset[0]);
      this.bodyMeshGroup.add(steerGroup);
      this.wheelMeshes.push(steerGroup);
      this.wheelSpins.push(spinGroup);
    }
  }

  private attachTopper(): void {
    disposeTopper(this.topperRig);
    const teamHex = this.team === 0 ? 0x2f80ff : 0xff7a1a;
    this.topperRig = buildTopper(this.loadout.topper, teamHex, this.envMap);
    if (!this.topperRig) return;
    this.topperRig.root.position.copy(this.topperAnchor);
    this.bodyMeshGroup.add(this.topperRig.root);
    this.topperSway = 0;
    this.topperSwayVel = 0;
  }

  /** Propeller spins with speed, antennas whip with acceleration, halo floats. */
  private animateTopper(fwdSpeed: number, dt: number): void {
    const rig = this.topperRig;
    this.animClock += dt;
    if (!rig || dt <= 0) {
      this.prevFwdSpeed = fwdSpeed;
      return;
    }
    if (rig.spinner) rig.spinner.rotation.y += (4 + Math.abs(fwdSpeed) / 60) * dt;
    if (rig.floater) {
      rig.floater.position.y = 13 + Math.sin(this.animClock * 2.2) * 1.4;
      rig.floater.rotation.y += dt * 0.8;
    }
    if (rig.swayPivot) {
      const accel = (fwdSpeed - this.prevFwdSpeed) / Math.max(dt, 1e-3);
      // Damped spring: acceleration pushes the antenna back, it whips forward and settles
      this.topperSwayVel += (-accel * 0.00035 - this.topperSway * 60 - this.topperSwayVel * 7) * dt;
      this.topperSway = Math.max(-0.7, Math.min(0.7, this.topperSway + this.topperSwayVel * dt));
      rig.swayPivot.rotation.x = this.topperSway + Math.min(Math.abs(fwdSpeed) / 2300, 1) * 0.35;
    }
    this.prevFwdSpeed = fwdSpeed;
  }

  public setDebugVisible(visible: boolean): void {
    this.debugGroup.visible = visible;
    if (this.hitboxWireframe) {
      this.hitboxWireframe.visible = visible;
    }
  }

  /**
   * Garage engine preview: spin the wheels at a given road speed (UU/s) while the car stays put,
   * like a car on a dyno. Works while the sim is paused.
   */
  public spinWheelsInPlace(speedUU: number, dt: number): void {
    this.wheelSpinAngle += (speedUU / Math.max(this.backVisualRadius, 12)) * dt;
    for (const w of this.wheelSpins) if (w) w.rotation.x = -this.wheelSpinAngle;
  }

  public update(state: SimSnapshot, ballCam: boolean, dt: number, braking = false): void {
    if (state.carBodyIndex !== this.currentBodyIndex) {
      this.rebuildBody(state.carBodyIndex);
    }

    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpPos);
    this.group.position.copy(this.tmpPos);

    rlRotToThreeMatrix4(state.carFwdRL, state.carRightRL, state.carUpRL, this.tmpMat4);
    this.group.quaternion.setFromRotationMatrix(this.tmpMat4);

    // Update world-space exhaust tips & boost light anchor
    this.exhaustWorldLeft.copy(this.exhaustLocalLeft).applyQuaternion(this.group.quaternion).add(this.tmpPos);
    this.exhaustWorldRight.copy(this.exhaustLocalRight).applyQuaternion(this.group.quaternion).add(this.tmpPos);
    this.boostLightWorldPos
      .set(0, this.exhaustLocalLeft.y + 10, this.exhaustLocalLeft.z + 32)
      .applyQuaternion(this.group.quaternion)
      .add(this.tmpPos);

    // Animate 4 wheels using exact live Bullet suspension lengths & steer angles
    // Bottom of visual tire stays 1:1 locked to Bullet wheel contact point (no clipping, no floating!)
    const spec = getCarBodySpec(state.carBodyIndex);
    this.wheelSpinAngle += (state.forwardSpeedUU / Math.max(this.backVisualRadius, 12)) * dt;
    this.animateTopper(state.forwardSpeedUU, dt);

    for (let i = 0; i < 4; i++) {
      const wMesh = this.wheelMeshes[i];
      const wSpin = this.wheelSpins[i];
      const arm = this.suspensionArms[i];
      if (!wMesh || !wSpin) continue;
      const isFront = i < 2;
      const isLeft = i % 2 === 1;
      const offset = isFront ? spec.frontWheelOffset : spec.backWheelOffset;
      const wState = state.wheels[i];
      const visRadiusLift = isFront
        ? this.frontVisualRadius - spec.frontWheelRadius
        : this.backVisualRadius - spec.backWheelRadius;

      const trackX = isFront ? this.frontVisualTrackX : this.backVisualTrackX;
      const localX = isLeft ? -trackX : trackX;
      const restSusp = offset[2] + spec.restZ - (isFront ? spec.frontWheelRadius : spec.backWheelRadius);
      const suspLen = wState.suspensionLength <= 0.001 ? restSusp : wState.suspensionLength;
      const localY = offset[2] - suspLen + visRadiusLift;
      const localZ = -offset[0];
      wMesh.position.set(localX, localY, localZ);
      wMesh.rotation.y = isFront ? -wState.steerAngle : 0;
      wSpin.rotation.x = -this.wheelSpinAngle;

      if (arm) {
        const innerAnchorY = offset[2] - 4.5;
        arm.position.set(localX * 0.48, (innerAnchorY + localY) * 0.5, localZ);
        arm.rotation.z = Math.atan2(localY - innerAnchorY, localX);
      }

      if (i === 2) {
        this.rearWheelWorldRight
          .set(localX, localY - this.backVisualRadius * 0.72, localZ)
          .applyQuaternion(this.group.quaternion)
          .add(this.tmpPos);
      } else if (i === 3) {
        this.rearWheelWorldLeft
          .set(localX, localY - this.backVisualRadius * 0.72, localZ)
          .applyQuaternion(this.group.quaternion)
          .add(this.tmpPos);
      }
    }

    // Dynamic brake taillights
    if (this.brakeLightMat) {
      this.brakeLightMat.color.copy(braking ? this.brakeHotColor : this.brakeIdleColor);
    }

    // Smooth harmonic dual boost jet flames
    const flameOn = state.isBoosting || this.forceBoostVisual;
    this.boostFlameL.visible = flameOn;
    this.boostFlameR.visible = flameOn;
    if (flameOn) {
      this.boostAnimTime += dt;
      this.flameUniforms.uTime.value = this.boostAnimTime;
      const w1 = Math.sin(this.boostAnimTime * 54);
      const w2 = Math.cos(this.boostAnimTime * 89 + 1.1);
      const rL = 0.94 + w1 * 0.08 + w2 * 0.05;
      const rR = 0.94 - w1 * 0.08 + w2 * 0.05;
      const lenL = 1.02 + w1 * 0.16 + w2 * 0.10;
      const lenR = 1.02 - w1 * 0.14 + w2 * 0.12;
      const tl = this.boostTrail.length;
      const fx = this.fxScale;
      const fw = this.flameWidth;
      this.boostFlameL.scale.set(rL * fx * fw, rL * fx * fw, lenL * tl * fx);
      this.boostFlameR.scale.set(rR * fx * fw, rR * fx * fw, lenR * tl * fx);
    }

    // Deep, crisp grounded contact shadow directly under car when near turf
    const heightAboveFloor = Math.max(0, state.carPosRL[2] - 17);
    const shadowAlpha = Math.max(0, 0.92 * (1 - heightAboveFloor / 360));
    this.contactShadow.visible = shadowAlpha > 0.03;
    if (this.contactShadow.visible) {
      this.contactShadow.position.set(this.tmpPos.x, 1.8, this.tmpPos.z);
      const yaw = Math.atan2(-state.carFwdRL[0], -state.carFwdRL[1]);
      this.contactShadow.rotation.y = yaw;
      const spread = 1 + heightAboveFloor / 260;
      this.contactShadow.scale.set(spread * this.fxScale, 1, spread * this.fxScale);
      (this.contactShadow.material as THREE.MeshBasicMaterial).opacity = shadowAlpha;
    }

    // Ball-Cam directional indicator arrow (zero allocations; hidden when ball has exploded)
    const showArrow = !ballCam && !state.ballExploded;
    this.ballArrowGroup.visible = showArrow;
    if (showArrow) {
      rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpBallPos);
      this.tmpLocalBall.subVectors(this.tmpBallPos, this.tmpPos);
      this.tmpInvQuat.copy(this.group.quaternion).invert();
      this.tmpLocalBall.applyQuaternion(this.tmpInvQuat);
      const yaw = Math.atan2(-this.tmpLocalBall.x, -this.tmpLocalBall.z);
      this.ballArrowGroup.position.set(0, 64, 0);
      this.ballArrowGroup.rotation.set(0, yaw, 0);
    }

    // Hide local car cleanly while demolished (3.0 s RL respawn)
    if (state.isDemoed || this.forceDemoed) {
      this.group.visible = false;
      this.contactShadow.visible = false;
      this.boostFlameL.visible = false;
      this.boostFlameR.visible = false;
      this.ballArrowGroup.visible = false;
      return;
    }
    this.group.visible = this.isVisibleFlag;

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
    }
  }

  /** Ground Zero: blown up by the blast until the next kickoff (render only, the sim is untouched). */
  public forceDemoed = false;

  public updateFromMultiCar(car: MultiCarState, dt: number): void {
    if (!this.isVisibleFlag || car.isDemoed || this.forceDemoed) {
      this.group.visible = false;
      this.contactShadow.visible = false;
      this.boostFlameL.visible = false;
      this.boostFlameR.visible = false;
      this.ballArrowGroup.visible = false;
      if (this.nameplateSprite) this.nameplateSprite.visible = false;
      return;
    }

    this.group.visible = true;
    if (car.bodyIndex !== this.currentBodyIndex) {
      this.rebuildBody(car.bodyIndex);
    }

    rlPosToThree(car.posRL[0], car.posRL[1], car.posRL[2], this.tmpPos);
    this.group.position.copy(this.tmpPos);
    rlRotToThreeMatrix4(car.fwdRL, car.rightRL, car.upRL, this.tmpMat4);
    this.group.quaternion.setFromRotationMatrix(this.tmpMat4);

    this.exhaustWorldLeft.copy(this.exhaustLocalLeft).applyQuaternion(this.group.quaternion).add(this.tmpPos);
    this.exhaustWorldRight.copy(this.exhaustLocalRight).applyQuaternion(this.group.quaternion).add(this.tmpPos);

    const spec = getCarBodySpec(car.bodyIndex);
    this.wheelSpinAngle += (car.forwardSpeedUU / Math.max(this.backVisualRadius, 12)) * dt;
    this.animateTopper(car.forwardSpeedUU, dt);
    for (let i = 0; i < 4; i++) {
      const wMesh = this.wheelMeshes[i];
      const wSpin = this.wheelSpins[i];
      const arm = this.suspensionArms[i];
      if (!wMesh || !wSpin) continue;
      const isFront = i < 2;
      const isLeft = i % 2 === 1;
      const offset = isFront ? spec.frontWheelOffset : spec.backWheelOffset;
      const visRadiusLift = isFront
        ? this.frontVisualRadius - spec.frontWheelRadius
        : this.backVisualRadius - spec.backWheelRadius;
      const trackX = isFront ? this.frontVisualTrackX : this.backVisualTrackX;
      const localX = isLeft ? -trackX : trackX;
      const restSusp = offset[2] + spec.restZ - (isFront ? spec.frontWheelRadius : spec.backWheelRadius);
      const suspLen = car.wheelSusp[i] <= 0.001 ? restSusp : car.wheelSusp[i];
      const localY = offset[2] - suspLen + visRadiusLift;
      const localZ = -offset[0];
      wMesh.position.set(localX, localY, localZ);
      wMesh.rotation.y = isFront ? -car.wheelSteer[i] : 0;
      wSpin.rotation.x = -this.wheelSpinAngle;
      if (arm) {
        const innerAnchorY = offset[2] - 4.5;
        arm.position.set(localX * 0.48, (innerAnchorY + localY) * 0.5, localZ);
        arm.rotation.z = Math.atan2(localY - innerAnchorY, localX);
      }
    }

    this.boostFlameL.visible = car.isBoosting;
    this.boostFlameR.visible = car.isBoosting;
    if (car.isBoosting) {
      this.boostAnimTime += dt;
      this.flameUniforms.uTime.value = this.boostAnimTime;
      const w1 = Math.sin(this.boostAnimTime * 54);
      const w2 = Math.cos(this.boostAnimTime * 89 + 1.1);
      const rL = 0.94 + w1 * 0.08 + w2 * 0.05;
      const rR = 0.94 - w1 * 0.08 + w2 * 0.05;
      const tl = this.boostTrail.length;
      const fx = this.fxScale;
      const fw = this.flameWidth;
      this.boostFlameL.scale.set(rL * fx * fw, rL * fx * fw, (1.02 + w1 * 0.16 + w2 * 0.10) * tl * fx);
      this.boostFlameR.scale.set(rR * fx * fw, rR * fx * fw, (1.02 - w1 * 0.14 + w2 * 0.12) * tl * fx);
    }

    const heightAboveFloor = Math.max(0, car.posRL[2] - 17);
    const shadowAlpha = Math.max(0, 0.92 * (1 - heightAboveFloor / 360));
    this.contactShadow.visible = shadowAlpha > 0.03;
    if (this.contactShadow.visible) {
      this.contactShadow.position.set(this.tmpPos.x, 1.8, this.tmpPos.z);
      this.contactShadow.rotation.y = Math.atan2(-car.fwdRL[0], -car.fwdRL[1]);
      const spread = 1 + heightAboveFloor / 260;
      this.contactShadow.scale.set(spread * this.fxScale, 1, spread * this.fxScale);
      (this.contactShadow.material as THREE.MeshBasicMaterial).opacity = shadowAlpha;
    }

    this.ballArrowGroup.visible = false;

    if (this.nameplateSprite && this.nameplateKey) {
      this.nameplateSprite.visible = true;
      this.nameplateSprite.position.set(this.tmpPos.x, this.tmpPos.y + 82, this.tmpPos.z);
    }
  }
}
