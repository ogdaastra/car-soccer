import * as THREE from 'three';
import { mergeVertices } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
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
  squall: { a: 0xd9dfe7, b: 0x0d1117 },
};

const decalTexCache = new Map<DecalPattern, THREE.CanvasTexture>();

/** Shared clock for animated paint effects (Founder's Mark galaxy). Advance with tickCosmeticTime(). */
const cosmeticTime = { value: 0 };
export function tickCosmeticTime(seconds: number): void {
  cosmeticTime.value = seconds;
}

/**
 * Founder's Mark "galaxy infection" (original shader): a living cosmos eats through the paint.
 * - an infection front seeded at the beta badges + hood, domain-warped 3D fbm that breathes, creeps
 *   and throws out pulsing splurges;
 * - inside it the paint becomes a window into deep space: three parallax star layers *beneath* the
 *   surface (interior-mapping style, so they slide against the paint as you move), a drifting nebula
 *   and spiral arms coiling round a golden core under each badge, lensed near the rim;
 * - the frontier burns gold -> violet, with thin veins creeping ahead and scorched paint in front.
 */
const GALAXY_GLSL = /* glsl */ `
float gH31(vec3 p) { p = fract(p * 0.1031); p += dot(p, p.zyx + 31.32); return fract((p.x + p.y) * p.z); }
vec3 gH33(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
float gN3(vec3 p) {
  vec3 i = floor(p); vec3 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(gH31(i), gH31(i + vec3(1.0, 0.0, 0.0)), f.x), mix(gH31(i + vec3(0.0, 1.0, 0.0)), gH31(i + vec3(1.0, 1.0, 0.0)), f.x), f.y),
             mix(mix(gH31(i + vec3(0.0, 0.0, 1.0)), gH31(i + vec3(1.0, 0.0, 1.0)), f.x), mix(gH31(i + vec3(0.0, 1.0, 1.0)), gH31(i + vec3(1.0, 1.0, 1.0)), f.x), f.y), f.z);
}
float gFbm(vec3 p) { float s = 0.0, a = 0.5; for (int i = 0; i < 4; i++) { s += gN3(p) * a; p = p * 2.07 + vec3(5.1, 1.3, 7.7); a *= 0.5; } return s; }
float gFbm2(vec3 p) { return gN3(p) * 0.62 + gN3(p * 2.11 + vec3(3.3, 8.1, 1.9)) * 0.38; }
float gStars(vec3 p, float t) {
  vec3 c = floor(p); vec3 f = fract(p); vec3 r = gH33(c);
  float d = length(f - (0.2 + r * 0.6));
  float on = step(0.58, r.x);
  float tw = 0.55 + 0.45 * sin(t * (1.5 + r.y * 5.0) + r.z * 40.0);
  return on * tw * (smoothstep(0.07, 0.0, d) * 2.4 + smoothstep(0.26, 0.0, d) * 0.1);
}
float gSpiral(vec2 d, float t) {
  float r = length(d) + 1e-4;
  float a = atan(d.y, d.x);
  float arms = pow(0.5 + 0.5 * cos(2.0 * a - log(r) * 4.2 + t * 0.55), 3.0);
  return arms * exp(-r * 7.5);
}
`;

/**
 * Squall Line (original decal), drawn procedurally rather than from a texture:
 * - shapes are signed-distance fields in the car's own side/top coordinates, anti-aliased with
 *   screen-space derivatives, so the edges stay razor sharp at any zoom;
 * - the bar and pinlines are a raised inlay: the SDF becomes a bevel height that bump-maps both the
 *   base and the clearcoat normals, so their edges catch light like real thick vinyl;
 * - the bar is anodized metal: a thin-film interference colour (oxide thickness drifting across the
 *   body) that slides through the spectrum with the view angle, brushed streaks along its length that
 *   stretch reflections, and fine metal flakes that glitter;
 * - the pinlines are polished chrome, and every few seconds a glint races along the bar.
 */
const SQUALL_GLSL = /* glsl */ `
float sqH21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float sqN(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(sqH21(i), sqH21(i + vec2(1.0, 0.0)), f.x), mix(sqH21(i + vec2(0.0, 1.0)), sqH21(i + vec2(1.0, 1.0)), f.x), f.y);
}
vec3 sqH33(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
// raked parallelogram: the band |y - yc| < hh between the cuts z = z0 + (y - yc) * rake and z = z1 + (y - yc) * rake
float sqBar(vec2 p, float z0, float z1, float yc, float hh, float rake) {
  float zz = p.x - (p.y - yc) * rake;
  float dz = max(z0 - zz, zz - z1) * inversesqrt(1.0 + rake * rake);
  return max(dz, abs(p.y - yc) - hh);
}
const float SQ_RAKE = 0.85;
const float SQ_YC = 0.585;
// side view: p.x front -> rear (0..1), p.y up, both in car lengths. Returns (bar, pinline) distances.
vec2 sqSide(vec2 p, float asp) {
  float yc = SQ_YC * asp;
  float hh = 0.055 * asp;
  float d = sqBar(p, 0.3, 0.975, yc, hh, SQ_RAKE);
  // the leading edge breaks up into three shrinking gusts
  float z = 0.3;
  for (int i = 0; i < 3; i++) {
    float fi = float(i);
    float z1 = z - 0.013;
    float z0 = z1 - (0.05 - fi * 0.014);
    d = min(d, sqBar(p, z0, z1, yc, hh * (0.82 - fi * 0.2), SQ_RAKE));
    z = z0;
  }
  float yp = yc + hh + 0.03 * asp;
  float dp = sqBar(p, 0.36, 0.95, yp, 0.0042, SQ_RAKE);
  return vec2(d, dp);
}
// top view: p.x front -> rear, p.y across the car (centred), in car lengths
vec2 sqTop(vec2 p) {
  float xc = -0.1;
  float hw = 0.042;
  float d = sqBar(p, 0.035, 0.93, xc, hw, -0.6);
  float dp = sqBar(p, 0.06, 0.93, xc - hw - 0.017, 0.0042, -0.6);
  return vec2(d, dp);
}
// bump-map a surface from a height in world units (screen-space derivatives, no tangents needed)
vec3 sqBump(vec3 pos, vec3 n, float h) {
  vec3 sx = dFdx(pos);
  vec3 sy = dFdy(pos);
  vec3 r1 = cross(sy, n);
  vec3 r2 = cross(n, sx);
  float det = dot(sx, r1);
  vec2 dh = vec2(dFdx(h), dFdy(h));
  vec3 grad = sign(det) * (dh.x * r1 + dh.y * r2);
  return normalize(abs(det) * n - grad);
}
`;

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
  /** Overrides the decal's second colour (null = the decal's own) */
  decalColor2?: number | null;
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
  const decalB = new THREE.Color(
    o.decalColor2 !== undefined && o.decalColor2 !== null ? o.decalColor2 : dc.b === 'secondary' ? o.secondary : (dc.b as number)
  );
  const shiftColor = new THREE.Color(o.primary).offsetHSL(0.42, 0.1, 0.05);

  const uniforms = {
    uDecalMap: { value: pattern === 'none' || pattern === 'squall' ? null : getDecalTexture(pattern) },
    uDecalA: { value: decalA },
    uDecalB: { value: decalB },
    uDecalGlow: { value: dc.glowA ? 1.0 : 0.0 },
    uBoundsMin: { value: o.boundsMin.clone() },
    uBoundsSize: { value: o.boundsSize.clone().max(new THREE.Vector3(1, 1, 1)) },
    uObjOffset: { value: o.objOffset.clone() },
    uShiftColor: { value: shiftColor },
    uGlowColor: { value: new THREE.Color(o.accent) },
    uCosTime: cosmeticTime,
  };
  const squall = pattern === 'squall';
  const hasDecal = pattern !== 'none' && !squall;
  const galaxy = pattern === 'beta';
  mat.userData.cosUniforms = uniforms;

  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, uniforms);
    shader.defines = shader.defines ?? {};
    if (hasDecal) shader.defines.COS_DECAL = '';
    if (galaxy) shader.defines.COS_GALAXY = '';
    if (squall) shader.defines.COS_SQUALL = '';
    shader.defines[`COS_FINISH_${finish.toUpperCase()}`] = '';
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vCosPos;\nvarying vec3 vCosNrm;\nuniform vec3 uObjOffset;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvCosPos = transformed + uObjOffset;\nvCosNrm = objectNormal;')
      .replace(
        '#include <project_vertex>',
        galaxy
          ? '#include <project_vertex>\nvCosView = transformed - (inverse(modelMatrix) * vec4(cameraPosition, 1.0)).xyz;'
          : '#include <project_vertex>'
      );
    if (galaxy) shader.vertexShader = shader.vertexShader.replace('varying vec3 vCosPos;', 'varying vec3 vCosPos;\nvarying vec3 vCosView;');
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
uniform float uCosTime;
float cosDecalGlowMask = 0.0;
float cosGalaxyMask = 0.0;
vec3 cosGalaxyEmit = vec3(0.0);
#ifdef COS_GALAXY
varying vec3 vCosView;
${GALAXY_GLSL}
#endif
float cosSqBarM = 0.0;
float cosSqPinM = 0.0;
float cosSqRough = 0.3;
float cosSqMetal = 0.5;
float cosSqH = 0.0;
vec3 cosSqFlake = vec3(0.0);
vec3 cosSqEmit = vec3(0.0);
#ifdef COS_SQUALL
${SQUALL_GLSL}
#endif`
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
    #ifdef COS_GALAXY
    {
      float t = uCosTime;
      float L = max(uBoundsSize.z, 1.0);
      vec3 q = vCosPos / L;
      vec3 asp = uBoundsSize / L;
      vec3 r3 = rel * asp;
      // infection seeds: both beta badges and a core on the bonnet
      vec3 sB1 = vec3(0.0, 0.5, 0.70) * asp;
      vec3 sB2 = vec3(1.0, 0.5, 0.70) * asp;
      vec3 sH = vec3(0.5, 1.0, 0.30) * asp;
      float seedD = min(min(length(r3 - sB1), length(r3 - sB2)), length(r3 - sH));
      // domain-warped creeping field
      vec3 w = vec3(gFbm2(q * 3.1 + vec3(0.0, t * 0.05, 0.0)), gFbm2(q * 3.1 + vec3(4.2, -t * 0.04, 1.7)), gFbm2(q * 3.1 + vec3(-2.3, 1.1, t * 0.045)));
      float field = gFbm(q * 3.4 + (w - 0.5) * 1.9);
      // breathing spread + pulsing splurges racing out of the seeds
      float spread = 0.27 + 0.1 * sin(t * 0.31) + 0.04 * sin(t * 1.1 + 1.3);
      float splurge = pow(0.5 + 0.5 * sin(t * 0.9 - seedD * 13.0), 6.0) * smoothstep(0.6, 0.0, seedD) * 0.2;
      float inf = spread + splurge - seedD * 0.95 + (field - 0.5) * 0.75;
      float aaI = min(fwidth(inf), 0.025) + 0.003;
      float mask = max(smoothstep(-aaI, aaI, inf), m.g);
      float rimBand = (1.0 - smoothstep(0.0, 0.022 + aaI, abs(inf))) * (1.0 - m.g);
      float vein = 1.0 - abs(gN3(q * 24.0 + (w - 0.5) * 3.0 + vec3(0.0, t * 0.08, 0.0)) * 2.0 - 1.0);
      vein = smoothstep(0.9, 0.985, vein) * smoothstep(-0.16, -0.01, inf) * (1.0 - mask);
      // scorched lacquer just ahead of the front
      diffuseColor.rgb *= 1.0 - 0.6 * smoothstep(-0.1, 0.0, inf) * (1.0 - mask);

      if (mask > 0.001) {
        // deep space *under* the paint: march the view ray into the body for parallax layers
        vec3 V = normalize(vCosView);
        vec3 N = normalize(vCosNrm);
        float ndv = max(0.22, dot(-V, N));
        // gravitational lensing: the rim bends the view ray
        vec3 P = q + N * rimBand * 0.02 + (w - 0.5) * 0.015 * smoothstep(0.12, 0.0, abs(inf));
        vec3 stars = vec3(0.0);
        for (int i = 0; i < 3; i++) {
          float fi = float(i);
          vec3 Q = P + V * ((0.04 + fi * 0.085) / ndv);
          stars += gStars(Q * (46.0 - fi * 11.0), t + fi * 3.0) * mix(vec3(1.0, 0.95, 0.85), vec3(0.6, 0.75, 1.0), fi * 0.5) * (1.0 - fi * 0.22);
        }
        vec3 Qn = P + V * (0.3 / ndv);
        float neb = gFbm(Qn * 4.0 + vec3(t * 0.02, 0.0, -t * 0.015) + (w - 0.5));
        float neb2 = gFbm2(Qn * 10.0 - vec3(0.0, t * 0.03, 0.0));
        vec3 nebC = mix(vec3(0.004, 0.002, 0.02), vec3(0.26, 0.05, 0.48), smoothstep(0.46, 0.8, neb));
        nebC = mix(nebC, vec3(0.8, 0.12, 0.45), smoothstep(0.62, 0.9, neb * 0.6 + neb2 * 0.5));
        nebC = mix(nebC, vec3(0.06, 0.6, 0.8), smoothstep(0.7, 0.92, neb2) * 0.5);
        // spiral arms around each core, seen a little below the surface
        vec3 relS = rel * asp + V * (0.16 / ndv);
        vec2 dSide = vec2(relS.z - sB1.z, relS.y - sB1.y);
        vec2 dTop = vec2(relS.x - sH.x, relS.z - sH.z);
        float spir = gSpiral(dSide, t) * wSide + gSpiral(dTop, -t) * wTop;
        float core = exp(-length(dSide) * 26.0) * wSide + exp(-length(dTop) * 26.0) * wTop;
        vec3 gal = nebC * 0.9 + vec3(0.012, 0.004, 0.035) + stars * 1.2 + spir * vec3(0.55, 0.42, 1.0) * 0.9 + core * vec3(1.0, 0.82, 0.45) * 1.8;
        cosGalaxyEmit = gal * mask;
      }
      vec3 rimC = mix(vec3(1.0, 0.62, 0.18), vec3(0.82, 0.22, 1.0), gN3(q * 14.0 + vec3(t * 0.6)));
      cosGalaxyEmit += rimC * rimBand * 1.5 + vec3(0.85, 0.4, 1.0) * vein * 1.1;
      cosGalaxyMask = mask;
      diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.006, 0.004, 0.016), mask);
      // gold Founder's chevrons + badge ring float above the cosmos, with a shimmer sweeping back
      diffuseColor.rgb = mix(diffuseColor.rgb, uDecalA, m.r);
      cosGalaxyEmit *= 1.0 - m.r;
      cosDecalGlowMask = m.r * uDecalGlow * (0.55 + 1.2 * pow(0.5 + 0.5 * sin(rel.z * 18.0 - t * 3.2), 10.0));
    }
    #else
    diffuseColor.rgb = mix(diffuseColor.rgb, uDecalA, m.r);
    diffuseColor.rgb = mix(diffuseColor.rgb, uDecalB, m.g);
    cosDecalGlowMask = m.r * uDecalGlow;
    #endif
  #endif
  #ifdef COS_SQUALL
  {
    float L = max(uBoundsSize.z, 1.0);
    float asp = uBoundsSize.y / L;
    // the side art reaches up onto sloped shoulders and fenders; the top art only on flat-ish panels
    float wS = smoothstep(0.16, 0.45, abs(an.x));
    float wT = smoothstep(0.45, 0.8, an.y) * (1.0 - wS) * smoothstep(0.48, 0.58, rel.y);   // not on bumper tops
    vec2 ps = vec2(rel.z, rel.y * asp);
    vec2 pt = vec2(rel.z, (rel.x - 0.5) * uBoundsSize.x / L);
    vec2 dS = sqSide(ps, asp);
    vec2 dT = sqTop(pt);
    vec2 aaS = max(fwidth(dS), vec2(1e-5));
    vec2 aaT = max(fwidth(dT), vec2(1e-5));
    vec2 mS = 1.0 - smoothstep(-aaS, aaS, dS);
    vec2 mT = 1.0 - smoothstep(-aaT, aaT, dT);
    float mPin = mS.y * wS + mT.y * wT;
    float mBar = (mS.x * wS + mT.x * wT) * (1.0 - mPin);
    // raised inlay: bevelled bar edges, rounded chrome pinlines (heights in world units), faded out
    // once the bevel is smaller than a couple of pixels so distant cars do not sparkle
    float bw = 0.007;
    vec2 hS = vec2(smoothstep(0.0, bw, -dS.x) * 0.32, smoothstep(0.0, 0.0042, -dS.y) * 0.3);
    vec2 hT = vec2(smoothstep(0.0, bw, -dT.x) * 0.32, smoothstep(0.0, 0.0042, -dT.y) * 0.3);
    vec2 fadeS = smoothstep(vec2(1.0), vec2(3.0), vec2(bw, 0.0042) / aaS);
    vec2 fadeT = smoothstep(vec2(1.0), vec2(3.0), vec2(bw, 0.0042) / aaT);
    cosSqH = max(hS.x * fadeS.x, hS.y * fadeS.y) * wS + max(hT.x * fadeT.x, hT.y * fadeT.y) * wT;
    // anodized thin film: oxide thickness drifts across the body; the colour slides with the angle
    float ndv = clamp(abs(dot(normalize(vNormal), normalize(vViewPosition))), 0.0, 1.0);
    float thick = 1.0 + 0.3 * sqN(vCosPos.zy * 0.045 + vCosPos.x * 0.02);
    vec3 film = 0.5 + 0.5 * cos(6.2832 * (thick * (1.7 - 1.0 * ndv) + vec3(0.0, 0.33, 0.67)));
    float lumB = dot(uDecalB, vec3(0.299, 0.587, 0.114));
    float graze = pow(1.0 - ndv, 1.6);
    vec3 barCol = uDecalB * mix(vec3(1.0), 0.45 + 1.1 * film, 0.2 + 0.6 * graze) + film * graze * mix(0.05, 0.16, lumB);
    // brushed along the bar's length: fine streaks in the roughness (and a touch in the colour)
    float across = mix(pt.y, ps.y, step(wT, wS));
    float along = mix(pt.x, ps.x, step(wT, wS));
    float f1 = across * 140.0;
    float f2 = across * 520.0;
    float st1 = mix(0.5, sqN(vec2(f1, along * 5.0)), 1.0 - smoothstep(0.35, 0.8, fwidth(f1)));
    float st2 = mix(0.5, sqN(vec2(f2, along * 9.0 + 7.0)), 1.0 - smoothstep(0.35, 0.8, fwidth(f2)));
    float streak = st1 * 0.6 + st2 * 0.4;
    barCol *= 0.9 + 0.2 * streak;
    cosSqRough = mix(0.14, 0.46, streak);
    cosSqMetal = mix(0.2, 0.85, smoothstep(0.03, 0.25, lumB));
    // metal flakes: a random micro-tilt per tiny cell, faded out before it can alias
    vec3 fc = vCosPos * 2.6;
    vec3 fl = sqH33(floor(fc)) - 0.5;
    float flakeFade = 1.0 - smoothstep(0.3, 0.7, length(fwidth(fc)));
    cosSqFlake = fl * 0.22 * mBar * flakeFade;
    // a glint racing along the bar every few seconds
    float sweep = fract(uCosTime * 0.16) * 1.9 - 0.45;
    float sAlong = mix(pt.x + pt.y * 0.6, ps.x - (ps.y - SQ_YC * asp) * SQ_RAKE, step(wT, wS));
    float band = exp(-pow((sAlong - sweep) / 0.018, 2.0));
    cosSqEmit = (barCol * 0.5 + vec3(0.16)) * band * mBar + vec3(0.5) * band * mPin;
    diffuseColor.rgb = mix(diffuseColor.rgb, barCol, mBar);
    diffuseColor.rgb = mix(diffuseColor.rgb, uDecalA, mPin);
    cosSqBarM = mBar;
    cosSqPinM = mPin;
  }
  #endif
}`
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.1, cosGalaxyMask);
metalnessFactor = mix(metalnessFactor, 0.0, cosGalaxyMask);
roughnessFactor = mix(roughnessFactor, cosSqRough, cosSqBarM);
metalnessFactor = mix(metalnessFactor, cosSqMetal, cosSqBarM);
roughnessFactor = mix(roughnessFactor, 0.07, cosSqPinM);
metalnessFactor = mix(metalnessFactor, 1.0, cosSqPinM);`
      )
      .replace(
        '#include <normal_fragment_maps>',
        `#include <normal_fragment_maps>
#ifdef COS_SQUALL
normal = normalize(sqBump(-vViewPosition, normal, cosSqH) + cosSqFlake);
#endif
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
totalEmissiveRadiance += uDecalA * cosDecalGlowMask * 1.6;
totalEmissiveRadiance += cosGalaxyEmit;
totalEmissiveRadiance += cosSqEmit;`
      )
      .replace(
        '#include <clearcoat_normal_fragment_begin>',
        `#include <clearcoat_normal_fragment_begin>
#if defined(COS_SQUALL) && defined(USE_CLEARCOAT)
clearcoatNormal = sqBump(-vViewPosition, clearcoatNormal, cosSqH);
#endif`
      );
  };
  mat.customProgramCacheKey = () => `cos-paint-${finish}-${hasDecal ? 1 : 0}-${galaxy ? 1 : 0}-${squall ? 1 : 0}`;
  return mat;
}

/* ------------------------------------------------------------------------------------------------
 * Wheels: rim geometry per style (built around the wheel axle = X axis), plus tyre tweaks.
 * ---------------------------------------------------------------------------------------------- */

export interface WheelLook {
  style: WheelStyle;
  /** Hollow tyre (sidewalls + tread) replacing a solid cylinder so the rim face is actually visible */
  tireGeos: THREE.BufferGeometry[];
  rimGeos: THREE.BufferGeometry[];
  /** Extra knobbly tread blocks for off-road tyres */
  tireExtraGeos: THREE.BufferGeometry[];
  /** Geometry drawn with the self-lit accent colour (neon ring) */
  glowGeos: THREE.BufferGeometry[];
  /** Spinning brake rotors seen through the spokes */
  brakeDiscGeos: THREE.BufferGeometry[];
  /** Brake callipers: do NOT spin (mounted on the steering knuckle) */
  caliperGeos: THREE.BufferGeometry[];
  rimMetalness: number;
  rimRoughness: number;
  rimColorOverride: number | null;
}

/** An annular-sector window between two spokes, as a hole path in the rim face shape. */
function windowPath(a0: number, a1: number, r1: number, r2: number, spokeHalf: number, twist = 0): THREE.Path | null {
  const p = new THREE.Path();
  const g1 = Math.asin(Math.min(0.95, spokeHalf / r1));
  const g2 = Math.asin(Math.min(0.95, spokeHalf / r2));
  const s1 = a0 + g1;
  const e1 = a1 - g1;
  const s2 = a0 + g2 + twist;
  const e2 = a1 - g2 + twist;
  if (e1 <= s1 + 0.02 || e2 <= s2 + 0.02) return null;
  const rm = (r1 + r2) / 2;
  p.moveTo(Math.cos(s1) * r1, Math.sin(s1) * r1);
  const cm0 = (s1 + s2) / 2 + twist * 0.35;
  p.quadraticCurveTo(Math.cos(cm0) * rm, Math.sin(cm0) * rm, Math.cos(s2) * r2, Math.sin(s2) * r2);
  p.absarc(0, 0, r2, s2, e2, false);
  const cm1 = (e1 + e2) / 2 + twist * 0.35;
  p.quadraticCurveTo(Math.cos(cm1) * rm, Math.sin(cm1) * rm, Math.cos(e1) * r1, Math.sin(e1) * r1);
  p.absarc(0, 0, r1, e1, s1, true);
  return p;
}

function circlePath(cx: number, cy: number, r: number): THREE.Path {
  const p = new THREE.Path();
  p.absarc(cx, cy, r, 0, Math.PI * 2, true);
  return p;
}

function polyPath(cx: number, cy: number, r: number, sides: number, rot = 0): THREE.Path {
  const p = new THREE.Path();
  for (let i = 0; i <= sides; i++) {
    const a = rot - (i / sides) * Math.PI * 2;
    if (i === 0) p.moveTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    else p.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
  }
  return p;
}

/**
 * Wheels: a hollow tyre, a brake rotor + calliper behind the spokes, and an extruded, bevelled rim face
 * per style (built around the wheel axle = X axis, mirrored onto both sides of the wheel).
 */
export function buildWheelLook(wheelId: string, rad: number, wheelW: number): WheelLook {
  const style: WheelStyle = (WHEELS[wheelId] ?? WHEELS.star5).style;
  const tireGeos: THREE.BufferGeometry[] = [];
  const rimGeos: THREE.BufferGeometry[] = [];
  const tireExtraGeos: THREE.BufferGeometry[] = [];
  const glowGeos: THREE.BufferGeometry[] = [];
  const brakeDiscGeos: THREE.BufferGeometry[] = [];
  const caliperGeos: THREE.BufferGeometry[] = [];
  const axle = (geo: THREE.BufferGeometry) => {
    geo.rotateZ(Math.PI / 2);
    return geo;
  };
  const hw = wheelW / 2;
  const deep = style === 'deepdish';
  const R = rad * (deep ? 0.74 : 0.7); // rim face radius (tyre sidewall covers the rest)

  // ---- Tyre: lathe profile (x across the tread, r radius), inner bead seats on the rim lip
  const prof: THREE.Vector2[] = [];
  const bead = R * 1.02;
  const steps = 10;
  // Lathe uses (radius, height): we build around +Y then rotate onto the X axle
  prof.push(new THREE.Vector2(bead, -hw * 0.92));
  for (let i = 0; i <= steps; i++) {
    // outer sidewall bulge -> shoulder
    const t = i / steps;
    const r = bead + (rad * 0.97 - bead) * Math.sin((t * Math.PI) / 2);
    const x = -hw * 0.92 - Math.sin(t * Math.PI) * hw * 0.08;
    prof.push(new THREE.Vector2(r, x + t * hw * 0.1));
  }
  // tread with two shallow circumferential grooves
  const tread: Array<[number, number]> = [
    [rad, -hw * 0.72],
    [rad, -hw * 0.34],
    [rad * 0.975, -hw * 0.3],
    [rad * 0.975, -hw * 0.2],
    [rad, -hw * 0.16],
    [rad, hw * 0.16],
    [rad * 0.975, hw * 0.2],
    [rad * 0.975, hw * 0.3],
    [rad, hw * 0.34],
    [rad, hw * 0.72],
  ];
  for (const [r, x] of tread) prof.push(new THREE.Vector2(r, x));
  for (let i = steps; i >= 0; i--) {
    const t = i / steps;
    const r = bead + (rad * 0.97 - bead) * Math.sin((t * Math.PI) / 2);
    const x = hw * 0.92 + Math.sin(t * Math.PI) * hw * 0.08;
    prof.push(new THREE.Vector2(r, x - t * hw * 0.1));
  }
  // inner barrel (dark, closes the ring so you can't see through the tyre)
  prof.push(new THREE.Vector2(bead * 0.98, hw * 0.92));
  prof.push(new THREE.Vector2(bead * 0.98, -hw * 0.92));
  prof.push(new THREE.Vector2(bead, -hw * 0.92));
  const tire = new THREE.LatheGeometry(prof, 40);
  tire.rotateZ(-Math.PI / 2); // lathe axis Y -> X
  tireGeos.push(tire);
  // centre bulkhead so the wheel never looks hollow between the two faces
  tireGeos.push(axle(new THREE.CylinderGeometry(R, R, 0.4, 32)));

  // ---- Brake rotor (spins) + calliper (static), sitting just inside each face
  const faceIn = hw * (deep ? 0.52 : 0.62); // inner surface of the rim face
  for (const side of [-1, 1]) {
    const disc = axle(new THREE.CylinderGeometry(R * 0.78, R * 0.78, hw * 0.08, 36));
    disc.translate(side * (faceIn - hw * 0.2), 0, 0);
    brakeDiscGeos.push(disc);
    const hat = axle(new THREE.CylinderGeometry(R * 0.36, R * 0.4, hw * 0.16, 24));
    hat.translate(side * (faceIn - hw * 0.16), 0, 0);
    brakeDiscGeos.push(hat);
    // calliper: curved block hugging the top-rear of the rotor
    const cal = new THREE.TorusGeometry(R * 0.66, R * 0.13, 6, 10, Math.PI * 0.42);
    cal.rotateY(Math.PI / 2);
    cal.rotateX(Math.PI * 0.12);
    cal.scale(hw * 0.32 / (R * 0.26), 1, 1);
    cal.translate(side * (faceIn - hw * 0.2), 0, 0);
    caliperGeos.push(cal);
  }

  // ---- Rim face
  let rimMetalness = 0.85;
  let rimRoughness = 0.22;
  let rimColorOverride: number | null = null;
  const shape = new THREE.Shape();
  shape.absarc(0, 0, R, 0, Math.PI * 2, false);
  const hub = R * 0.24;
  const inner = R * 0.3;
  const outer = R * 0.84;
  const windows = (n: number, spokeHalf: number, twist = 0, r1 = inner, r2 = outer, phase = 0) => {
    for (let i = 0; i < n; i++) {
      const a0 = phase + (i / n) * Math.PI * 2;
      const a1 = phase + ((i + 1) / n) * Math.PI * 2;
      const w = windowPath(a0, a1, r1, r2, spokeHalf, twist);
      if (w) shape.holes.push(w);
    }
  };
  let faceDepth = hw * 0.12;

  switch (style) {
    case 'split':
      // five pairs: alternate wide and narrow gaps
      for (let i = 0; i < 5; i++) {
        const a = (i / 5) * Math.PI * 2;
        // narrow slit between the twin spokes, then the wide window to the next pair
        const slit = windowPath(a, a + Math.PI * 0.1, R * 0.4, outer, R * 0.03);
        const wide = windowPath(a + Math.PI * 0.1, a + Math.PI * 0.4, inner, outer, R * 0.03);
        if (slit) shape.holes.push(slit);
        if (wide) shape.holes.push(wide);
      }
      break;
    case 'mesh':
      // two rings of triangular windows give a cross-laced lattice
      windows(10, R * 0.035, 0.22, inner, R * 0.56);
      windows(10, R * 0.035, -0.22, R * 0.6, outer, Math.PI / 10);
      break;
    case 'turbine':
      windows(9, R * 0.05, 0.55);
      rimColorOverride = 0xf2b33d;
      break;
    case 'dish':
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        shape.holes.push(circlePath(Math.cos(a) * R * 0.62, Math.sin(a) * R * 0.62, R * 0.1));
      }
      rimMetalness = 0.55;
      rimRoughness = 0.16;
      rimColorOverride = 0xf1f5f9;
      faceDepth = hw * 0.1;
      break;
    case 'tri':
      windows(3, R * 0.17, 0.15, R * 0.34, R * 0.86);
      rimColorOverride = 0xdc2626;
      break;
    case 'neon': {
      windows(6, R * 0.05);
      const ring = new THREE.TorusGeometry(R * 0.9, R * 0.045, 8, 64);
      ring.rotateY(Math.PI / 2);
      for (const side of [-1, 1]) {
        const r = ring.clone();
        r.translate(side * (faceIn + faceDepth * 1.5), 0, 0);
        glowGeos.push(r);
      }
      ring.dispose();
      rimColorOverride = 0x1e293b;
      break;
    }
    case 'offroad': {
      // pressed steel "steelie" with round holes
      for (let i = 0; i < 8; i++) {
        const a = (i / 8) * Math.PI * 2;
        shape.holes.push(circlePath(Math.cos(a) * R * 0.6, Math.sin(a) * R * 0.6, R * 0.12));
      }
      rimColorOverride = 0x6b7280;
      rimMetalness = 0.6;
      rimRoughness = 0.45;
      const blocks = 18;
      for (let b = 0; b < blocks; b++) {
        for (const side of [-1, 1]) {
          const knob = new THREE.BoxGeometry(wheelW * 0.34, rad * 0.16, rad * 0.24);
          knob.translate(side * wheelW * 0.22, rad + rad * 0.04, 0);
          knob.rotateX(((b + (side > 0 ? 0.5 : 0)) * Math.PI * 2) / blocks);
          tireExtraGeos.push(knob);
        }
      }
      break;
    }
    case 'deepdish':
      windows(8, R * 0.03, 0, inner, R * 0.66);
      faceDepth = hw * 0.1;
      break;
    case 'honeycomb':
      for (const [rr, n, sz] of [[R * 0.46, 6, R * 0.13], [R * 0.72, 12, R * 0.1]] as Array<[number, number, number]>) {
        for (let i = 0; i < n; i++) {
          const a = (i / n) * Math.PI * 2 + (n === 12 ? Math.PI / 12 : 0);
          shape.holes.push(polyPath(Math.cos(a) * rr, Math.sin(a) * rr, sz, 6, a));
        }
      }
      rimColorOverride = 0xfacc15;
      break;
    case 'gear':
      windows(6, R * 0.09, 0, inner, R * 0.7);
      rimColorOverride = 0xa1a1aa;
      break;
    case 'blade':
      windows(12, R * 0.022, 0.9);
      rimColorOverride = 0xc4b5fd;
      break;
    case 'star5':
    default:
      windows(5, R * 0.09);
      break;
  }

  const face = new THREE.ExtrudeGeometry(shape, {
    depth: faceDepth,
    bevelEnabled: true,
    bevelThickness: faceDepth * 0.35,
    bevelSize: Math.min(R * 0.02, faceDepth * 0.4),
    bevelSegments: 2,
    curveSegments: 28,
  });
  const mount = (g: THREE.BufferGeometry, offset: number) => {
    for (const side of [-1, 1]) {
      const c = g.clone();
      c.rotateY(side * Math.PI / 2); // extrusion +Z -> +/-X
      c.translate(side * offset, 0, 0);
      rimGeos.push(c);
    }
    g.dispose();
  };
  mount(face, faceIn);

  // polished outer lip where the tyre bead sits (deep dish gets a wide stepped lip)
  const lipX = faceIn + faceDepth * 0.6;
  for (const side of [-1, 1]) {
    const lip = new THREE.TorusGeometry(R * 1.0, R * (deep ? 0.07 : 0.045), 8, 64);
    lip.rotateY(Math.PI / 2);
    lip.translate(side * (deep ? hw * 0.9 : lipX + faceDepth * 0.6), 0, 0);
    rimGeos.push(lip);
    if (deep) {
      // the "dish": a flared cone from the face out to the lip
      const dishCone = axle(new THREE.CylinderGeometry(R * 1.0, R * 0.93, hw * 0.9 - faceIn, 48, 1, true));
      // the wide end must face outward on both sides
      if (side > 0) dishCone.rotateZ(Math.PI);
      dishCone.translate(side * (faceIn + (hw * 0.9 - faceIn) / 2), 0, 0);
      rimGeos.push(dishCone);
    }
  }
  // gear teeth around the face edge
  if (style === 'gear') {
    for (let i = 0; i < 16; i++) {
      for (const side of [-1, 1]) {
        const tooth = new THREE.BoxGeometry(faceDepth * 1.6, R * 0.12, R * 0.14);
        tooth.translate(side * (faceIn + faceDepth), R * 0.86, 0);
        tooth.rotateX((i / 16) * Math.PI * 2);
        rimGeos.push(tooth);
      }
    }
  }
  // centre cap + five lug nuts
  for (const side of [-1, 1]) {
    const cap = axle(new THREE.CylinderGeometry(hub * 0.72, hub, faceDepth * 1.6, 24));
    cap.translate(side * (faceIn + faceDepth * 1.3), 0, 0);
    rimGeos.push(cap);
    for (let i = 0; i < 5; i++) {
      const a = (i / 5) * Math.PI * 2;
      const nut = axle(new THREE.CylinderGeometry(R * 0.045, R * 0.045, faceDepth * 1.2, 6));
      nut.translate(side * (faceIn + faceDepth * 1.25), Math.cos(a) * hub * 1.35, Math.sin(a) * hub * 1.35);
      rimGeos.push(nut);
    }
  }
  return { style, tireGeos, rimGeos, tireExtraGeos, glowGeos, brakeDiscGeos, caliperGeos, rimMetalness, rimRoughness, rimColorOverride };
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

export function buildTopper(topperId: string, teamColor: number, envMap: THREE.Texture | null = null): TopperRig | null {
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
    case 'goldNugget': {
      // Whip antenna (same mount as the pennant) topped with a sculpted gold nugget instead of a flag
      const pivot = new THREE.Group();
      pivot.position.set(10, 0, 18);
      const rod = mesh(new THREE.CylinderGeometry(0.32, 0.5, 30, 8), std(0x1f2937, 0.4, 0.6));
      rod.position.y = 15;
      pivot.add(rod);
      const collar = mesh(new THREE.CylinderGeometry(0.9, 0.7, 1.4, 12), std(0x9ca3af, 0.3, 0.9));
      collar.position.y = 29.6;
      pivot.add(collar);
      const goldMat = new THREE.MeshPhysicalMaterial({
        color: 0xffc94a,
        metalness: 1.0,
        roughness: 0.28,
        clearcoat: 0.4,
        clearcoatRoughness: 0.2,
        vertexColors: true,
        envMap,
        envMapIntensity: 1.6,
        emissive: 0x3a2200,
        emissiveIntensity: 0.6,
      });
      const nugget = mesh(buildGoldNuggetGeometry(4.4), goldMat);
      nugget.position.y = 34.2;
      nugget.rotation.set(0.3, 0.8, -0.2);
      pivot.add(nugget);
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

/** Deterministic smooth 3D value noise used to sculpt the nugget */
function hash3(x: number, y: number, z: number): number {
  const h = Math.sin(x * 127.1 + y * 311.7 + z * 74.7) * 43758.5453;
  return h - Math.floor(h);
}
function noise3(x: number, y: number, z: number): number {
  const ix = Math.floor(x), iy = Math.floor(y), iz = Math.floor(z);
  const fx = x - ix, fy = y - iy, fz = z - iz;
  const s = (t: number) => t * t * (3 - 2 * t);
  const ux = s(fx), uy = s(fy), uz = s(fz);
  let v = 0;
  for (let dz = 0; dz < 2; dz++)
    for (let dy = 0; dy < 2; dy++)
      for (let dx = 0; dx < 2; dx++) {
        const w = (dx ? ux : 1 - ux) * (dy ? uy : 1 - uy) * (dz ? uz : 1 - uz);
        v += w * hash3(ix + dx, iy + dy, iz + dz);
      }
  return v * 2 - 1;
}

/**
 * High-detail gold nugget: a subdivided sphere squashed into an irregular lump, then displaced by
 * several octaves of noise (big lobes, dents, fine pitting). Crevices are darkened via vertex colours
 * so the metal reads with depth even under flat lighting.
 */
export function buildGoldNuggetGeometry(size: number): THREE.BufferGeometry {
  const base = new THREE.IcosahedronGeometry(1, 24);
  base.deleteAttribute('normal');
  base.deleteAttribute('uv');
  // polyhedra are non-indexed: weld so the displaced surface gets smooth normals
  const geo = mergeVertices(base);
  base.dispose();
  const pos = geo.getAttribute('position') as THREE.BufferAttribute;
  const colors = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).normalize();
    // irregular overall lump
    const lobes = noise3(v.x * 1.3 + 3.1, v.y * 1.3 + 7.7, v.z * 1.3 + 1.9) * 0.32;
    const dents = noise3(v.x * 3.4, v.y * 3.4, v.z * 3.4) * 0.14;
    // sharp creases (ridged noise)
    const ridge = (1 - Math.abs(noise3(v.x * 5.5 + 11, v.y * 5.5, v.z * 5.5 - 4))) ** 3 * -0.07;
    const pits = noise3(v.x * 14, v.y * 14, v.z * 14) * 0.025;
    const r = 1 + lobes + dents + ridge + pits;
    v.multiplyScalar(r);
    v.x *= 1.25;
    v.y *= 0.82;
    v.z *= 1.0;
    pos.setXYZ(i, v.x * size, v.y * size, v.z * size);
    // cavity shading: lower radius -> darker, pits slightly darker still
    const cav = Math.max(0, Math.min(1, 0.55 + (r - 1) * 1.6 + pits * 4));
    const shade = 0.55 + 0.45 * cav;
    colors[i * 3] = shade;
    colors[i * 3 + 1] = shade * (0.92 + 0.08 * cav);
    colors[i * 3 + 2] = shade * (0.8 + 0.2 * cav);
  }
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.computeVertexNormals();
  return geo;
}
