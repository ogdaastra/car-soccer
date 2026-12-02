import * as THREE from 'three';
import { DECALS, DecalPattern, FINISHES, FinishKind, TopperKind, TOPPERS, WheelStyle, WHEELS } from './catalog';

/* ------------------------------------------------------------------------------------------------
 * Paint material: one MeshPhysicalMaterial per car, with a small shader patch that adds
 *  - decals, projected from the car's own coordinates (sides + top), so they work on any body
 *    without UVs. The decal texture stores masks: R = colour A, G = colour B.
 *  - finish effects that need the view angle: colour shift, neon edge glow, carbon weave.
 * ---------------------------------------------------------------------------------------------- */

const DECAL_COLORS: Record<DecalPattern, { a: number | 'accent' | 'teamLight'; b: number | 'secondary'; glowA?: boolean }> = {
  none: { a: 0xffffff, b: 0x000000 },
  stripes: { a: 0xf8fafc, b: 'secondary' },
  flames: { a: 0xff5a0a, b: 0xffd21f },
  number: { a: 0xf8fafc, b: 0x0b0f17 },
  camo: { a: 0x2f3b1c, b: 0x5a3b1a },
  tiger: { a: 0x0b0f17, b: 0xf59e0b },
  checker: { a: 0xf8fafc, b: 0x0b0f17 },
  circuit: { a: 'accent', b: 0x0b1220, glowA: true },
  beta: { a: 0xfacc15, b: 0x0b1220, glowA: true },
};

const decalTexCache = new Map<DecalPattern, THREE.CanvasTexture>();

/** 1024x256 mask texture: left half = side art, right half = top (roof/hood) art. x = front -> rear. */
function getDecalTexture(pattern: DecalPattern): THREE.CanvasTexture {
  const cached = decalTexCache.get(pattern);
  if (cached) return cached;
  const W = 1024;
  const H = 256;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const g = cv.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, W, H);
  const A = 'rgb(255,0,0)';
  const B = 'rgb(0,255,0)';
  // Deterministic pseudo-random so every client draws identical decals
  let seed = 1337;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const side = (fn: () => void) => {
    g.save();
    g.beginPath();
    g.rect(0, 0, 512, H);
    g.clip();
    fn();
    g.restore();
  };
  const top = (fn: () => void) => {
    g.save();
    g.beginPath();
    g.rect(512, 0, 512, H);
    g.clip();
    g.translate(512, 0);
    fn();
    g.restore();
  };

  switch (pattern) {
    case 'stripes':
      top(() => {
        g.fillStyle = B;
        g.fillRect(0, 80, 512, 40);
        g.fillRect(0, 136, 512, 40);
        g.fillStyle = A;
        g.fillRect(0, 86, 512, 28);
        g.fillRect(0, 142, 512, 28);
      });
      side(() => {
        g.fillStyle = A;
        g.fillRect(0, 96, 512, 10);
      });
      break;
    case 'flames': {
      const drawFlames = (inner: boolean) => {
        g.beginPath();
        g.moveTo(0, inner ? 70 : 40);
        const tongues = 6;
        for (let i = 0; i < tongues; i++) {
          const y0 = 40 + i * 30;
          const len = (inner ? 160 : 260) + rnd() * 90;
          g.quadraticCurveTo(len * 0.55, y0 - 18, len, y0 + 4);
          g.quadraticCurveTo(len * 0.5, y0 + 18, 0, y0 + 30);
        }
        g.closePath();
        g.fill();
      };
      side(() => {
        seed = 77;
        g.fillStyle = A;
        drawFlames(false);
        seed = 91;
        g.fillStyle = B;
        g.save();
        g.translate(0, 18);
        g.scale(0.8, 0.75);
        drawFlames(true);
        g.restore();
      });
      top(() => {
        seed = 55;
        g.fillStyle = A;
        g.save();
        g.translate(0, 28);
        g.scale(1, 0.78);
        drawFlames(false);
        g.restore();
      });
      break;
    }
    case 'number':
      side(() => {
        g.fillStyle = A;
        g.beginPath();
        g.arc(270, 128, 92, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = B;
        g.font = 'bold 130px Arial, Helvetica, sans-serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('7', 270, 136);
      });
      top(() => {
        g.fillStyle = A;
        g.fillRect(0, 118, 512, 20);
      });
      break;
    case 'camo':
    case 'tiger': {
      const blob = (cx: number, cy: number, r: number) => {
        g.beginPath();
        const n = 9;
        for (let k = 0; k <= n; k++) {
          const a = (k / n) * Math.PI * 2;
          const rr = r * (0.6 + rnd() * 0.6);
          const x = cx + Math.cos(a) * rr * 1.4;
          const y = cy + Math.sin(a) * rr;
          if (k === 0) g.moveTo(x, y);
          else g.lineTo(x, y);
        }
        g.closePath();
        g.fill();
      };
      const stripe = (x: number) => {
        g.beginPath();
        g.moveTo(x, -10);
        g.lineTo(x + 26 + rnd() * 18, 70 + rnd() * 40);
        g.lineTo(x + 6, 140 + rnd() * 30);
        g.lineTo(x + 30 + rnd() * 16, 270);
        g.lineTo(x + 8, 270);
        g.lineTo(x - 14, 150);
        g.lineTo(x + 4, 70);
        g.closePath();
        g.fill();
      };
      for (const half of [side, top]) {
        half(() => {
          if (pattern === 'camo') {
            for (let i = 0; i < 26; i++) {
              g.fillStyle = i % 2 ? A : B;
              blob(rnd() * 512, rnd() * 256, 22 + rnd() * 26);
            }
          } else {
            g.fillStyle = A;
            for (let x = 10; x < 512; x += 46 + rnd() * 20) stripe(x);
          }
        });
      }
      break;
    }
    case 'checker':
      for (const half of [side, top]) {
        half(() => {
          const s = 24;
          for (let x = 0; x < 512; x += s) {
            for (let y = 0; y < 256; y += s) {
              // fade: squares get sparser toward the front
              if (rnd() > x / 512 + 0.15) continue;
              g.fillStyle = ((x + y) / s) % 2 === 0 ? A : B;
              g.fillRect(x, y, s, s);
            }
          }
        });
      }
      break;
    case 'circuit':
      for (const half of [side, top]) {
        half(() => {
          g.strokeStyle = A;
          g.fillStyle = A;
          g.lineWidth = 4;
          for (let i = 0; i < 22; i++) {
            let x = rnd() * 512;
            let y = rnd() * 256;
            g.beginPath();
            g.moveTo(x, y);
            for (let k = 0; k < 4; k++) {
              if (k % 2 === 0) x += (rnd() - 0.5) * 160;
              else y += (rnd() - 0.5) * 90;
              g.lineTo(x, y);
            }
            g.stroke();
            g.beginPath();
            g.arc(x, y, 7, 0, Math.PI * 2);
            g.fill();
          }
        });
      }
      break;
    case 'beta':
      // Founder's Mark: gold chevron arrows sweeping back + a round badge with a beta symbol
      side(() => {
        g.fillStyle = A;
        for (let i = 0; i < 3; i++) {
          const x = 40 + i * 52;
          g.beginPath();
          g.moveTo(x, 70);
          g.lineTo(x + 34, 128);
          g.lineTo(x, 186);
          g.lineTo(x + 16, 186);
          g.lineTo(x + 50, 128);
          g.lineTo(x + 16, 70);
          g.closePath();
          g.fill();
        }
        g.beginPath();
        g.arc(360, 128, 64, 0, Math.PI * 2);
        g.lineWidth = 10;
        g.strokeStyle = A;
        g.stroke();
        g.fillStyle = B;
        g.beginPath();
        g.arc(360, 128, 56, 0, Math.PI * 2);
        g.fill();
        g.fillStyle = A;
        g.font = 'bold 96px Georgia, "Times New Roman", serif';
        g.textAlign = 'center';
        g.textBaseline = 'middle';
        g.fillText('\u03B2', 360, 136);
      });
      top(() => {
        g.fillStyle = A;
        for (let i = 0; i < 4; i++) {
          const x = 60 + i * 110;
          g.beginPath();
          g.moveTo(x, 90);
          g.lineTo(x + 40, 128);
          g.lineTo(x, 166);
          g.lineTo(x + 18, 166);
          g.lineTo(x + 58, 128);
          g.lineTo(x + 18, 90);
          g.closePath();
          g.fill();
        }
      });
      break;
    default:
      break;
  }

  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.NoColorSpace;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.anisotropy = 4;
  decalTexCache.set(pattern, tex);
  return tex;
}

export interface PaintMaterialOptions {
  primary: number;
  secondary: number;
  accent: number;
  finishId: string;
  decalId: string;
  envMap: THREE.Texture | null;
  /** Bounding box of the painted body in car-local space (for decal projection) */
  boundsMin: THREE.Vector3;
  boundsSize: THREE.Vector3;
  /** Offset added to the mesh's object-space position to reach car-local space */
  objOffset: THREE.Vector3;
}

export function createPaintMaterial(o: PaintMaterialOptions): THREE.MeshPhysicalMaterial {
  const finish: FinishKind = (FINISHES[o.finishId] ?? FINISHES.gloss).kind;
  const pattern: DecalPattern = (DECALS[o.decalId] ?? DECALS.none).pattern;

  const mat = new THREE.MeshPhysicalMaterial({
    color: o.primary,
    envMap: o.envMap,
    envMapIntensity: 1.0,
  });
  switch (finish) {
    case 'matte':
      Object.assign(mat, { roughness: 0.82, metalness: 0.05, clearcoat: 0 });
      mat.envMapIntensity = 0.35;
      break;
    case 'satin':
      Object.assign(mat, { roughness: 0.5, metalness: 0.35, clearcoat: 0.35, clearcoatRoughness: 0.45 });
      break;
    case 'pearl':
      Object.assign(mat, {
        roughness: 0.28, metalness: 0.3, clearcoat: 1, clearcoatRoughness: 0.05,
        iridescence: 1, iridescenceIOR: 1.35, iridescenceThicknessRange: [220, 640],
      });
      mat.color.lerp(new THREE.Color(0xffffff), 0.3);
      break;
    case 'chrome':
      Object.assign(mat, { roughness: 0.07, metalness: 1, clearcoat: 0.6, clearcoatRoughness: 0.02 });
      mat.color.lerp(new THREE.Color(0xffffff), 0.35);
      mat.envMapIntensity = 1.5;
      break;
    case 'carbon':
      Object.assign(mat, { roughness: 0.35, metalness: 0.25, clearcoat: 1, clearcoatRoughness: 0.04 });
      break;
    case 'shift':
      Object.assign(mat, { roughness: 0.22, metalness: 0.65, clearcoat: 1, clearcoatRoughness: 0.04 });
      break;
    case 'glow':
      Object.assign(mat, { roughness: 0.4, metalness: 0.4, clearcoat: 0.6, clearcoatRoughness: 0.1 });
      mat.color.multiplyScalar(0.55);
      break;
    case 'gloss':
    default:
      Object.assign(mat, { roughness: 0.34, metalness: 0.55, clearcoat: 1, clearcoatRoughness: 0.06 });
      break;
  }

  const dc = DECAL_COLORS[pattern];
  const decalA = new THREE.Color(dc.a === 'accent' ? o.accent : dc.a === 'teamLight' ? o.accent : (dc.a as number));
  const decalB = new THREE.Color(dc.b === 'secondary' ? o.secondary : (dc.b as number));
  const shiftColor = new THREE.Color(o.primary).offsetHSL(0.42, 0.1, 0.05);

  const uniforms = {
    uDecalMap: { value: pattern === 'none' ? null : getDecalTexture(pattern) },
    uDecalA: { value: decalA },
    uDecalB: { value: decalB },
    uDecalGlow: { value: dc.glowA ? 1.0 : 0.0 },
    uBoundsMin: { value: o.boundsMin.clone() },
    uBoundsSize: { value: o.boundsSize.clone().max(new THREE.Vector3(1, 1, 1)) },
    uObjOffset: { value: o.objOffset.clone() },
    uShiftColor: { value: shiftColor },
    uGlowColor: { value: new THREE.Color(o.accent) },
  };
  const hasDecal = pattern !== 'none';
  mat.userData.cosUniforms = uniforms;

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.defines = shader.defines ?? {};
    if (hasDecal) shader.defines.COS_DECAL = '';
    shader.defines[`COS_FINISH_${finish.toUpperCase()}`] = '';
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCosPos;\nvarying vec3 vCosNrm;\nuniform vec3 uObjOffset;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCosPos = transformed + uObjOffset;\nvCosNrm = objectNormal;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vCosPos;
varying vec3 vCosNrm;
uniform sampler2D uDecalMap;
uniform vec3 uDecalA;
uniform vec3 uDecalB;
uniform float uDecalGlow;
uniform vec3 uBoundsMin;
uniform vec3 uBoundsSize;
uniform vec3 uShiftColor;
uniform vec3 uGlowColor;
float cosDecalGlowMask = 0.0;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec3 rel = (vCosPos - uBoundsMin) / uBoundsSize;   // 0..1 across the body
  vec3 an = normalize(vCosNrm);
  #ifdef COS_FINISH_CARBON
    // Woven carbon: alternating diagonal twill cells
    vec2 cw = vec2(vCosPos.z + vCosPos.y, vCosPos.x + vCosPos.z * step(0.6, abs(an.x))) * 0.55;
    vec2 cell = floor(cw);
    vec2 f = fract(cw);
    float dirA = mod(cell.x + cell.y, 2.0);
    float weave = mix(f.x, f.y, dirA);
    float sheen = 0.55 + 0.45 * sin(weave * 3.14159);
    diffuseColor.rgb = mix(vec3(0.03, 0.035, 0.045), diffuseColor.rgb * 0.45, 0.35) * (0.7 + 0.5 * sheen);
  #endif
  #ifdef COS_DECAL
    float wSide = smoothstep(0.35, 0.7, abs(an.x));
    float wTop = smoothstep(0.35, 0.7, an.y) * (1.0 - wSide);
    float u = clamp(rel.z, 0.0, 1.0);                // front (min z) -> rear
    vec2 sideUv = vec2(u * 0.5, 1.0 - clamp(rel.y, 0.0, 1.0));
    vec2 topUv = vec2(0.5 + u * 0.5, clamp(rel.x, 0.0, 1.0));
    vec2 m = texture2D(uDecalMap, sideUv).rg * wSide + texture2D(uDecalMap, topUv).rg * wTop;
    diffuseColor.rgb = mix(diffuseColor.rgb, uDecalA, m.r);
    diffuseColor.rgb = mix(diffuseColor.rgb, uDecalB, m.g);
    cosDecalGlowMask = m.r * uDecalGlow;
  #endif
}`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
float cosFres = 1.0 - clamp(abs(dot(normal, normalize(vViewPosition))), 0.0, 1.0);
#ifdef COS_FINISH_SHIFT
  diffuseColor.rgb = mix(diffuseColor.rgb, uShiftColor, smoothstep(0.15, 0.85, cosFres));
#endif`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
#ifdef COS_FINISH_GLOW
  totalEmissiveRadiance += uGlowColor * pow(cosFres, 2.5) * 2.2;
#endif
totalEmissiveRadiance += uDecalA * cosDecalGlowMask * 1.6;`
      );
  };
  mat.customProgramCacheKey = () => `cos-paint-${finish}-${hasDecal ? 1 : 0}`;
  return mat;
}

/* ------------------------------------------------------------------------------------------------
 * Wheels: rim geometry per style (built around the wheel axle = X axis), plus tyre tweaks.
 * ---------------------------------------------------------------------------------------------- */

export interface WheelLook {
  style: WheelStyle;
  rimGeos: THREE.BufferGeometry[];
  /** Extra knobbly tread blocks for off-road tyres */
  tireExtraGeos: THREE.BufferGeometry[];
  /** Geometry drawn with the self-lit accent colour (neon ring) */
  glowGeos: THREE.BufferGeometry[];
  rimMetalness: number;
  rimRoughness: number;
  rimColorOverride: number | null;
}

export function buildWheelLook(wheelId: string, rad: number, wheelW: number): WheelLook {
  const style: WheelStyle = (WHEELS[wheelId] ?? WHEELS.star5).style;
  const rimGeos: THREE.BufferGeometry[] = [];
  const tireExtraGeos: THREE.BufferGeometry[] = [];
  const glowGeos: THREE.BufferGeometry[] = [];
  const axle = (geo: THREE.BufferGeometry) => {
    geo.rotateZ(Math.PI / 2);
    return geo;
  };
  const barrel = axle(new THREE.CylinderGeometry(rad * 0.67, rad * 0.67, wheelW + 0.5, 18));
  rimGeos.push(barrel);
  const hub = axle(new THREE.CylinderGeometry(rad * 0.22, rad * 0.22, wheelW + 2.2, 10));
  rimGeos.push(hub);
  let rimMetalness = 0.8;
  let rimRoughness = 0.24;
  let rimColorOverride: number | null = null;

  const spokeRing = (count: number, spokeW: number, twist = 0, len = rad * 1.18) => {
    for (let s = 0; s < count; s++) {
      const spoke = new THREE.BoxGeometry(wheelW + 1.4, len, spokeW);
      if (twist) spoke.rotateY(twist);
      spoke.rotateX((s * Math.PI) / count);
      rimGeos.push(spoke);
    }
  };

  switch (style) {
    case 'mesh':
      spokeRing(10, 1.3, 0.35);
      spokeRing(10, 1.3, -0.35);
      break;
    case 'turbine':
      for (let s = 0; s < 9; s++) {
        const blade = new THREE.BoxGeometry(wheelW + 1.2, rad * 0.55, 2.4);
        blade.rotateX(0.6);
        blade.translate(0, rad * 0.32, 0);
        blade.rotateX((s * Math.PI * 2) / 9);
        rimGeos.push(blade);
      }
      rimColorOverride = 0xf2b33d;
      break;
    case 'dish': {
      const disc = axle(new THREE.CylinderGeometry(rad * 0.66, rad * 0.66, wheelW + 1.6, 22));
      rimGeos.push(disc);
      rimMetalness = 0.55;
      rimRoughness = 0.18;
      rimColorOverride = 0xf1f5f9;
      break;
    }
    case 'tri':
      spokeRing(3, 5.2, 0, rad * 1.22);
      rimColorOverride = 0xdc2626;
      break;
    case 'neon': {
      spokeRing(6, 1.8);
      const ring = new THREE.TorusGeometry(rad * 1.0, 0.9, 6, 32);
      ring.rotateY(Math.PI / 2);
      for (const x of [-wheelW * 0.52, wheelW * 0.52]) {
        const r = ring.clone();
        r.translate(x, 0, 0);
        glowGeos.push(r);
      }
      ring.dispose();
      rimColorOverride = 0x1e293b;
      break;
    }
    case 'offroad': {
      spokeRing(8, 1.6, 0, rad * 1.0);
      rimColorOverride = 0x6b7280;
      rimMetalness = 0.6;
      rimRoughness = 0.45;
      const blocks = 16;
      for (let b = 0; b < blocks; b++) {
        for (const side of [-1, 1]) {
          const knob = new THREE.BoxGeometry(wheelW * 0.36, 2.4, 4.2);
          knob.translate(side * wheelW * 0.22, rad + 0.6, 0);
          knob.rotateX(((b + (side > 0 ? 0.5 : 0)) * Math.PI * 2) / blocks);
          tireExtraGeos.push(knob);
        }
      }
      break;
    }
    case 'star5':
    default:
      spokeRing(5, 2.8);
      break;
  }
  return { style, rimGeos, tireExtraGeos, glowGeos, rimMetalness, rimRoughness, rimColorOverride };
}

/* ------------------------------------------------------------------------------------------------
 * Toppers / antennas
 * ---------------------------------------------------------------------------------------------- */

export interface TopperRig {
  root: THREE.Group;
  /** Spins with car speed (propeller) */
  spinner: THREE.Object3D | null;
  /** Sways with acceleration (antennas) */
  swayPivot: THREE.Object3D | null;
  /** Bobs/rotates gently (halo) */
  floater: THREE.Object3D | null;
  materials: THREE.Material[];
  geometries: THREE.BufferGeometry[];
}

export function buildTopper(topperId: string, teamColor: number): TopperRig | null {
  const kind: TopperKind = (TOPPERS[topperId] ?? TOPPERS.none).kind;
  if (kind === 'none') return null;
  const root = new THREE.Group();
  const materials: THREE.Material[] = [];
  const geometries: THREE.BufferGeometry[] = [];
  const mesh = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
    geometries.push(geo);
    if (!materials.includes(mat)) materials.push(mat);
    const m = new THREE.Mesh(geo, mat);
    m.castShadow = true;
    return m;
  };
  const std = (color: number, rough = 0.5, metal = 0.1, emissive = 0x000000) =>
    new THREE.MeshStandardMaterial({ color, roughness: rough, metalness: metal, emissive });
  let spinner: THREE.Object3D | null = null;
  let swayPivot: THREE.Object3D | null = null;
  let floater: THREE.Object3D | null = null;

  switch (kind) {
    case 'antennaFlag':
    case 'antennaBall': {
      // Antennas mount at the rear of the roof
      const pivot = new THREE.Group();
      pivot.position.set(10, 0, 18);
      const rod = mesh(new THREE.CylinderGeometry(0.35, 0.5, 30, 6), std(0x1f2937, 0.4, 0.6));
      rod.position.y = 15;
      pivot.add(rod);
      if (kind === 'antennaFlag') {
        const flagGeo = new THREE.PlaneGeometry(10, 6.5, 6, 1);
        flagGeo.translate(5, 0, 0);
        const flag = mesh(flagGeo, new THREE.MeshStandardMaterial({ color: teamColor, roughness: 0.7, side: THREE.DoubleSide }));
        flag.rotation.y = Math.PI / 2;
        flag.position.set(0, 26.5, 0);
        pivot.add(flag);
      } else {
        const ball = mesh(new THREE.SphereGeometry(3.4, 14, 10), std(0xfacc15, 0.35, 0.1, 0x3a2a00));
        ball.position.y = 31;
        pivot.add(ball);
      }
      root.add(pivot);
      swayPivot = pivot;
      break;
    }
    case 'cone': {
      const orange = std(0xf97316, 0.6);
      const white = std(0xf8fafc, 0.5);
      const base = mesh(new THREE.BoxGeometry(13, 1.4, 13), orange);
      base.position.y = 0.7;
      const body = mesh(new THREE.ConeGeometry(5.2, 17, 16), orange);
      body.position.y = 9.6;
      const band = mesh(new THREE.CylinderGeometry(3.15, 3.75, 3.2, 16), white);
      band.position.y = 10.6;
      root.add(base, body, band);
      break;
    }
    case 'halo': {
      const halo = mesh(new THREE.TorusGeometry(9, 1.3, 8, 32), std(0xfde047, 0.25, 0.9, 0x6b5200));
      halo.rotation.x = Math.PI / 2;
      const g = new THREE.Group();
      g.position.y = 13;
      g.add(halo);
      root.add(g);
      floater = g;
      break;
    }
    case 'crown': {
      const gold = std(0xfacc15, 0.25, 0.95);
      const band = mesh(new THREE.CylinderGeometry(7.5, 8, 4.5, 20, 1, true), gold);
      band.position.y = 2.6;
      root.add(band);
      for (let i = 0; i < 6; i++) {
        const a = (i / 6) * Math.PI * 2;
        const spike = mesh(new THREE.ConeGeometry(1.8, 6, 6), gold);
        spike.position.set(Math.cos(a) * 7.4, 7.4, Math.sin(a) * 7.4);
        root.add(spike);
        const gem = mesh(new THREE.SphereGeometry(0.9, 8, 6), std(i % 2 ? 0xdc2626 : 0x2563eb, 0.2, 0.2));
        gem.position.set(Math.cos(a) * 8.1, 2.8, Math.sin(a) * 8.1);
        root.add(gem);
      }
      break;
    }
    case 'shark': {
      const shape = new THREE.Shape();
      shape.moveTo(-8, 0);
      shape.quadraticCurveTo(-2, 4, 6, 15);
      shape.quadraticCurveTo(5, 6, 9, 0);
      shape.closePath();
      const geo = new THREE.ExtrudeGeometry(shape, { depth: 1.6, bevelEnabled: true, bevelSize: 0.5, bevelThickness: 0.5, bevelSegments: 2 });
      geo.translate(0, 0, -0.8);
      const fin = mesh(geo, std(0x64748b, 0.45, 0.2));
      fin.rotation.y = Math.PI / 2; // point the fin backwards along +Z
      root.add(fin);
      break;
    }
    case 'propeller': {
      const cap = mesh(new THREE.SphereGeometry(7.5, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), std(0x2563eb, 0.6));
      const brim = mesh(new THREE.CylinderGeometry(7.6, 7.6, 1.2, 16), std(0xef4444, 0.6));
      brim.position.y = 0.6;
      const stem = mesh(new THREE.CylinderGeometry(0.6, 0.6, 4, 6), std(0x111827, 0.4, 0.5));
      stem.position.y = 9;
      const prop = new THREE.Group();
      prop.position.y = 11;
      for (const sgn of [-1, 1]) {
        const blade = mesh(new THREE.BoxGeometry(8, 0.5, 2.4), std(sgn > 0 ? 0xfacc15 : 0x22c55e, 0.5));
        blade.position.x = sgn * 4.2;
        blade.rotation.x = sgn * 0.25;
        prop.add(blade);
      }
      root.add(cap, brim, stem, prop);
      spinner = prop;
      break;
    }
    default:
      return null;
  }
  return { root, spinner, swayPivot, floater, materials, geometries };
}

export function disposeTopper(rig: TopperRig | null): void {
  if (!rig) return;
  rig.root.removeFromParent();
  for (const g of rig.geometries) g.dispose();
  for (const m of rig.materials) m.dispose();
}

/** Point the decal projection at a painted mesh's real bounds (call after the geometry exists). */
export function fitPaintMaterialToGeometry(mat: THREE.Material, geo: THREE.BufferGeometry, objOffset: THREE.Vector3): THREE.Box3 {
  geo.computeBoundingBox();
  const box = geo.boundingBox!.clone();
  box.min.add(objOffset);
  box.max.add(objOffset);
  const u = (mat.userData as { cosUniforms?: Record<string, { value: unknown }> }).cosUniforms;
  if (u) {
    (u.uBoundsMin.value as THREE.Vector3).copy(box.min);
    (u.uBoundsSize.value as THREE.Vector3).copy(box.max).sub(box.min).max(new THREE.Vector3(1, 1, 1));
    (u.uObjOffset.value as THREE.Vector3).copy(objOffset);
  }
  return box;
}
