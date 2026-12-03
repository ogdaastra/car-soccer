import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * Alpine winter valley around the stadium for the 'snow' map theme (all original, all procedural).
 *
 * The stadium sits on a snowy valley floor ringed by mountains, so everything on the slopes rises
 * above the grandstands and can be seen from the pitch:
 *   - layered mountain terrain with rock faces, snowfields, a valley notch and far peaks;
 *   - thousands of snow-laden pines (instanced) plus shader forests on the far slopes;
 *   - a hillside village (chalets with lit windows, chimney smoke, church, station, Christmas tree);
 *   - a ski area (groomed piste, chairlift with moving chairs, skiers, snow cannons, summit hotel),
 *     a gondola, a ski jump with jumpers;
 *   - a frozen mountain lake with skaters, ice-fishing huts and a bonfire;
 *   - a mountain railway on a ledge and a stone viaduct, with a train of lit carriages;
 *   - wind turbines, a radio mast with beacons, avalanche fences, power lines, summit crosses;
 *   - balloons, a plane with a contrail, a flock of birds, drifting cloud banks;
 *   - a plaza below the stands: lamp posts, snow-covered cars, snowmen, people, sledders.
 * One shared distance haze ties it to the snowy sky. Performance mode thins and freezes the extras.
 * three.js space: y up; the stadium is centred on the origin.
 */

// ------------------------------------------------------------------------------------------------
// Deterministic noise + helpers
// ------------------------------------------------------------------------------------------------
function hash2(x: number, y: number, s: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}
function vnoise(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2(xi, yi, seed);
  const b = hash2(xi + 1, yi, seed);
  const c = hash2(xi, yi + 1, seed);
  const d = hash2(xi + 1, yi + 1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}
function fbm(x: number, y: number, seed: number, oct: number): number {
  let s = 0;
  let amp = 0.5;
  let n = 0;
  for (let i = 0; i < oct; i++) {
    s += amp * vnoise(x, y, seed + i * 17);
    n += amp;
    x *= 2.03;
    y *= 2.03;
    amp *= 0.5;
  }
  return s / n;
}
function ridged(x: number, y: number, seed: number, oct: number): number {
  let s = 0;
  let amp = 1;
  let n = 0;
  for (let i = 0; i < oct; i++) {
    const r = 1 - Math.abs(vnoise(x, y, seed + i * 13) * 2 - 1);
    s += r * r * amp;
    n += amp;
    x *= 2.07;
    y *= 2.07;
    amp *= 0.5;
  }
  return s / n;
}
const smooth = (e0: number, e1: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};
const angDist = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
const polar = (r: number, th: number): [number, number] => [Math.cos(th) * r, Math.sin(th) * r];

function makeRng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Colour a geometry (non-indexed, no uv) so many parts can be merged into one draw call. */
function paint(geo: THREE.BufferGeometry, color: THREE.ColorRepresentation, colorFn?: (x: number, y: number, z: number, c: THREE.Color) => void): THREE.BufferGeometry {
  const g = geo.index ? geo.toNonIndexed() : geo;
  if (g !== geo) geo.dispose();
  if (g.hasAttribute('uv')) g.deleteAttribute('uv');
  if (g.hasAttribute('uv1')) g.deleteAttribute('uv1');
  if (!g.hasAttribute('normal')) g.computeVertexNormals();
  const pos = g.attributes.position;
  const col = new Float32Array(pos.count * 3);
  const base = new THREE.Color(color);
  const c = new THREE.Color();
  for (let i = 0; i < pos.count; i++) {
    c.copy(base);
    if (colorFn) colorFn(pos.getX(i), pos.getY(i), pos.getZ(i), c);
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  return g;
}

const tmpM = new THREE.Matrix4();
const tmpQ = new THREE.Quaternion();
const tmpE = new THREE.Euler();
const tmpP = new THREE.Vector3();
const tmpS = new THREE.Vector3();
function place(geo: THREE.BufferGeometry, x: number, y: number, z: number, ry = 0, sx = 1, sy = 1, sz = 1, rx = 0, rz = 0): THREE.BufferGeometry {
  tmpE.set(rx, ry, rz, 'YXZ');
  tmpQ.setFromEuler(tmpE);
  tmpM.compose(tmpP.set(x, y, z), tmpQ, tmpS.set(sx, sy, sz));
  geo.applyMatrix4(tmpM);
  return geo;
}

function merge(parts: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const m = mergeGeometries(parts, false)!;
  for (const p of parts) p.dispose();
  return m;
}

// ------------------------------------------------------------------------------------------------
// Layout
// ------------------------------------------------------------------------------------------------
const VALLEY_R = 9700;
const NOTCH_TH = 4.4;
const TRACK_R = 14000;
const TRACK_H = 2800;
const VILLAGE = { th: 0.75, r: 13800, h: 2720, flat: 1650, fall: 900 };
const LAKE = { th: 3.55, r: 15700, h: 3560, rx: 1750, rz: 1150, fall: 900 };
const PISTE = { th: 1.95, r0: 12900, r1: 20600 };
const LIFT_TH = PISTE.th + 0.075;
const JUMP = { th: 2.55, rTop: 14900, rTake: 14150, rLand: 12900 };
const TURBINES = { th0: 5.0, th1: 5.6, r: 16300 };
const MAST = { th: 5.95, r: 18800 };
const GONDOLA = { th0: 0.92, r0: 14600, th1: 1.08, r1: 21200 };
const HOTEL = { th: PISTE.th + 0.13, r: 20300 };

const pisteTheta = (r: number) => PISTE.th + 0.03 * Math.sin((r - PISTE.r0) / 1300);

function featureFlatten(x: number, z: number, h: number): number {
  const [vx, vz] = polar(VILLAGE.r, VILLAGE.th);
  const dv = Math.hypot(x - vx, z - vz);
  h = h + (VILLAGE.h - h) * (1 - smooth(VILLAGE.flat, VILLAGE.flat + VILLAGE.fall, dv));
  const [lx, lz] = polar(LAKE.r, LAKE.th);
  // lake ellipse aligned with the tangent direction
  const tx = -Math.sin(LAKE.th);
  const tz = Math.cos(LAKE.th);
  const du = (x - lx) * tx + (z - lz) * tz;
  const dw = (x - lx) * Math.cos(LAKE.th) + (z - lz) * Math.sin(LAKE.th);
  const de = Math.hypot(du / LAKE.rx, dw / LAKE.rz);
  h = h + (LAKE.h - h) * (1 - smooth(1.0, 1.0 + LAKE.fall / LAKE.rx, de));
  return h;
}

/** Natural mountain shape before the railway ledge is cut in. */
function naturalHeight(x: number, z: number): number {
  const r = Math.hypot(x, z);
  if (r < VALLEY_R - 200) return -20;
  const th = Math.atan2(z, x);
  const notch = 1 - 0.78 * Math.exp(-Math.pow(angDist(th, NOTCH_TH) / 0.2, 2)) * smooth(9000, 12500, r);
  let h = -20;
  h += Math.pow(smooth(VALLEY_R, 16500, r), 1.3) * 4200 * notch;
  h += smooth(13500, 20500, r) * (Math.pow(ridged(x * 0.00009, z * 0.00009, 300, 5), 1.5) * 11000 - 800) * (0.55 + 0.45 * notch);
  h += (fbm(x * 0.0005, z * 0.0005, 400, 3) - 0.5) * 760 * smooth(9300, 12500, r);
  // the great outer range: huge serrated massifs filling the horizon in every direction
  h += smooth(21000, 26500, r) * Math.pow(ridged(x * 0.000055 + 7.3, z * 0.000055 - 2.1, 900, 5), 1.35) * 15500;
  return featureFlatten(x, z, h);
}

/** Final terrain height: natural slopes with the railway ledge cut wherever the mountain is higher. */
export function winterTerrainHeight(x: number, z: number): number {
  const h = naturalHeight(x, z);
  const r = Math.hypot(x, z);
  const dr = Math.abs(r - TRACK_R);
  if (dr < 650 && h > TRACK_H - 15) {
    const w = smooth(240, 650, dr);
    return TRACK_H - 15 + (h - (TRACK_H - 15)) * w;
  }
  return h;
}

function slopeAt(x: number, z: number): number {
  const e = 60;
  const hx = winterTerrainHeight(x + e, z) - winterTerrainHeight(x - e, z);
  const hz = winterTerrainHeight(x, z + e) - winterTerrainHeight(x, z - e);
  const n = new THREE.Vector3(-hx, 2 * e, -hz).normalize();
  return 1 - n.y;
}

// ------------------------------------------------------------------------------------------------
// Shared distance haze injected into every scenery material
// ------------------------------------------------------------------------------------------------
const HAZE = {
  uHazeColor: { value: new THREE.Color(0xd5dfeb) },
  uHazeNear: { value: 5000 },
  uHazeFar: { value: 72000 },
  uTime: { value: 0 },
};

/** The valley's haze colour uniform, shared so the stadium can fade into the same air. */
export const WINTER_HAZE_UNIFORM = HAZE.uHazeColor;

const HAZE_VERT_DECL = 'varying vec3 vHazeW;';
const HAZE_VERT = `
  {
    vec4 hzw = vec4(transformed, 1.0);
    #ifdef USE_INSTANCING
      hzw = instanceMatrix * hzw;
    #endif
    vHazeW = (modelMatrix * hzw).xyz;
  }`;
const HAZE_FRAG_DECL = `
  varying vec3 vHazeW;
  uniform vec3 uHazeColor;
  uniform float uHazeNear;
  uniform float uHazeFar;
  uniform float uTime;
  float hazeAmount(vec3 w) {
    float d = length(w - cameraPosition);
    float t = clamp((d - uHazeNear) / (uHazeFar - uHazeNear), 0.0, 1.0);
    t = t * (2.0 - t);
    return t * mix(1.0, 0.45, clamp(w.y / 9000.0, 0.0, 1.0));
  }`;
const HAZE_FRAG = 'gl_FragColor.rgb = mix(gl_FragColor.rgb, uHazeColor, hazeAmount(vHazeW));';

function withHaze<T extends THREE.Material>(mat: T, extra?: (shader: THREE.WebGLProgramParametersWithUniforms) => void): T {
  (mat as unknown as { fog: boolean }).fog = false;
  mat.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, HAZE);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${HAZE_VERT_DECL}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${HAZE_VERT}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${HAZE_FRAG_DECL}`)
      .replace('#include <dithering_fragment>', `#include <dithering_fragment>\n${HAZE_FRAG}`);
    extra?.(shader);
  };
  return mat;
}

const lambertVC = () => withHaze(new THREE.MeshLambertMaterial({ vertexColors: true }));
const basicVC = () => withHaze(new THREE.MeshBasicMaterial({ vertexColors: true }));

/** Shared tint of the unlit cloud sprites (set from the haze colour). */
const CLOUD_TINT = new THREE.Color(1, 1, 1);

// Soft round sprite for glows / smoke / clouds
function makeSoftTexture(kind: 'glow' | 'cloud'): THREE.CanvasTexture {
  const S = kind === 'cloud' ? 256 : 64;
  const cv = document.createElement('canvas');
  cv.width = cv.height = S;
  const g = cv.getContext('2d')!;
  if (kind === 'glow') {
    const gr = g.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    gr.addColorStop(0, 'rgba(255,255,255,1)');
    gr.addColorStop(0.25, 'rgba(255,255,255,0.55)');
    gr.addColorStop(1, 'rgba(255,255,255,0)');
    g.fillStyle = gr;
    g.fillRect(0, 0, S, S);
  } else {
    const rnd = makeRng(99);
    for (let i = 0; i < 38; i++) {
      const x = S * (0.18 + rnd() * 0.64);
      const y = S * (0.4 + (rnd() - 0.5) * 0.3);
      const r = S * (0.08 + rnd() * 0.16);
      const gr = g.createRadialGradient(x, y, 0, x, y, r);
      gr.addColorStop(0, 'rgba(255,255,255,0.32)');
      gr.addColorStop(1, 'rgba(255,255,255,0)');
      g.fillStyle = gr;
      g.fillRect(0, 0, S, S);
    }
  }
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ------------------------------------------------------------------------------------------------
// Little reusable figures
// ------------------------------------------------------------------------------------------------
/** A tiny person (body, legs, head, hat) scaled in uu, standing at the origin facing −Z. */
function personGeo(scale = 1): THREE.BufferGeometry {
  const parts = [
    place(new THREE.CylinderGeometry(9, 11, 34, 6), 0, 44, 0),
    place(new THREE.CylinderGeometry(4, 4, 28, 5), -5, 14, 0),
    place(new THREE.CylinderGeometry(4, 4, 28, 5), 5, 14, 0),
    place(new THREE.SphereGeometry(8, 7, 5), 0, 70, 0),
    place(new THREE.ConeGeometry(8, 12, 6), 0, 82, 0),
  ].map((g, i) => paint(g, i === 3 ? 0xf1c9a5 : i === 1 || i === 2 ? 0x2a2f3a : 0xffffff));
  const m = merge(parts);
  m.scale(scale, scale, scale);
  return m;
}

/** Instanced crowd of identical figures with per-instance jacket colours. */
function figureMesh(geo: THREE.BufferGeometry, count: number, palette: number[], seed: number): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, lambertVC(), count);
  const rnd = makeRng(seed);
  const c = new THREE.Color();
  for (let i = 0; i < count; i++) mesh.setColorAt(i, c.setHex(palette[Math.floor(rnd() * palette.length)]));
  mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  mesh.frustumCulled = false;
  return mesh;
}

const JACKETS = [0xe11d48, 0x2563eb, 0xf59e0b, 0x16a34a, 0x9333ea, 0xf97316, 0x0ea5e9, 0xfacc15, 0xdb2777, 0x334155];

// ------------------------------------------------------------------------------------------------
export class WinterScenery {
  public readonly group = new THREE.Group();
  private readonly detailOnly: THREE.Object3D[] = [];
  private readonly animators: Array<(t: number, dt: number) => void> = [];
  private readonly detailAnimators = new Set<(t: number, dt: number) => void>();
  private detail = true;
  private built = false;
  private time = 0;
  private readonly dummy = new THREE.Object3D();
  private trees: THREE.InstancedMesh | null = null;
  private treeCountHigh = 0;

  constructor() {
    this.group.name = 'winter-scenery';
    this.group.visible = false;
  }

  /** Build lazily the first time the snow theme is shown (keeps other themes' startup fast). */
  setVisible(v: boolean): void {
    if (v && !this.built) this.build();
    this.group.visible = v;
  }

  setDetail(high: boolean): void {
    this.detail = high;
    for (const o of this.detailOnly) o.visible = high;
    if (this.trees) this.trees.count = high ? this.treeCountHigh : Math.floor(this.treeCountHigh * 0.4);
  }

  /** Haze colour should match the theme's fog/horizon. */
  setHazeColor(hex: number): void {
    HAZE.uHazeColor.value.setHex(hex);
    // unlit cloud banks follow the sky: white by day, pink at sunset, dark at night
    CLOUD_TINT.setHex(hex).lerp(new THREE.Color(1, 1, 1), 0.3);
  }

  update(dt: number): void {
    if (!this.group.visible || !this.built) return;
    const step = Math.min(0.1, Math.max(0, dt));
    this.time += step;
    HAZE.uTime.value = this.time;
    for (const a of this.animators) {
      if (!this.detail && this.detailAnimators.has(a)) continue;
      a(this.time, step);
    }
  }

  private addAnim(fn: (t: number, dt: number) => void, detailOnly = false): void {
    this.animators.push(fn);
    if (detailOnly) this.detailAnimators.add(fn);
  }

  private add(o: THREE.Object3D, detailOnly = false): void {
    this.group.add(o);
    if (detailOnly) {
      this.detailOnly.push(o);
      o.visible = this.detail;
    }
  }

  private build(): void {
    this.built = true;
    this.buildTerrain();
    this.buildForest();
    this.buildVillage();
    this.buildRailway();
    this.buildSkiArea();
    this.buildSkiJump();
    this.buildLake();
    this.buildTurbinesAndMast();
    this.buildMountainExtras();
    this.buildPlaza();
    this.buildSky();
    this.setDetail(this.detail);
  }

  // ----------------------------------------------------------------------------------------------
  // Terrain
  // ----------------------------------------------------------------------------------------------
  private buildTerrain(): void {
    const rings: number[] = [0, 2500, 5000, 7000, 8200, 8900];
    for (let r = 9400; r <= 33000; r += r < 16000 ? 180 : r < 24000 ? 320 : 520) rings.push(r);
    for (let r = TRACK_R - 700; r <= TRACK_R + 700; r += 70) rings.push(r);
    rings.sort((a, b) => a - b);
    const uniq = rings.filter((r, i) => i === 0 || r - rings[i - 1] > 20);
    const SEG = 420;
    const nR = uniq.length;
    const pos = new Float32Array(nR * SEG * 3);
    const forest = new Float32Array(nR * SEG);
    for (let i = 0; i < nR; i++) {
      for (let j = 0; j < SEG; j++) {
        const th = (j / SEG) * Math.PI * 2;
        const r = uniq[i];
        const x = Math.cos(th) * r;
        const z = Math.sin(th) * r;
        const h = winterTerrainHeight(x, z);
        const o = (i * SEG + j) * 3;
        pos[o] = x;
        pos[o + 1] = h;
        pos[o + 2] = z;
        // shader forests on the far slopes, below the treeline
        const fm = smooth(0.46, 0.6, fbm(x * 0.0008, z * 0.0008, 500, 3));
        forest[i * SEG + j] = fm * (1 - smooth(4300, 5300, h)) * smooth(15500, 17500, r);
      }
    }
    const idx: number[] = [];
    for (let i = 0; i < nR - 1; i++) {
      for (let j = 0; j < SEG; j++) {
        const a = i * SEG + j;
        const b = i * SEG + ((j + 1) % SEG);
        const c = (i + 1) * SEG + j;
        const d = (i + 1) * SEG + ((j + 1) % SEG);
        idx.push(a, b, c, b, d, c);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setAttribute('aForest', new THREE.BufferAttribute(forest, 1));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    // vertex colours: snowfields, wind-scoured blue shadows, rock on steep faces, darker cliffs
    const nrm = geo.attributes.normal;
    const col = new Float32Array(nR * SEG * 3);
    const snow = new THREE.Color(0xf3f7fc);
    const snowShade = new THREE.Color(0xd6e1ee);
    const rock = new THREE.Color(0x6b7584);
    const cliff = new THREE.Color(0x454d59);
    const c = new THREE.Color();
    for (let v = 0; v < nR * SEG; v++) {
      const x = pos[v * 3];
      const y = pos[v * 3 + 1];
      const z = pos[v * 3 + 2];
      const slope = 1 - nrm.getY(v);
      const n = fbm(x * 0.0021, z * 0.0021, 600, 3);
      const strata = 0.5 + 0.5 * Math.sin(y * 0.012 + n * 6);
      // snow clings to everything but the steepest faces; couloirs of snow streak down the rock
      const couloir = smooth(0.55, 0.7, fbm(x * 0.0011 + y * 0.0004, z * 0.0011, 640, 2));
      const rockAmt = Math.min(1, smooth(0.3, 0.5, slope + (n - 0.5) * 0.3) * smooth(500, 1400, y)) * (1 - couloir * 0.85);
      c.copy(snow).lerp(snowShade, smooth(0.3, 0.75, n) * 0.7);
      c.lerp(rock, rockAmt);
      c.lerp(cliff, (smooth(0.4, 0.6, slope) * 0.8 + strata * 0.25) * rockAmt);
      col[v * 3] = c.r;
      col[v * 3 + 1] = c.g;
      col[v * 3 + 2] = c.b;
    }
    geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const mat = withHaze(new THREE.MeshLambertMaterial({ vertexColors: true }), (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aForest;\nvarying float vForest;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvForest = aForest;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying float vForest;
          float wHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          {
            // far forests: a dot per 80uu cell, dark pine with a snowy cap
            vec2 cell = floor(vHazeW.xz / 80.0);
            vec2 f = fract(vHazeW.xz / 80.0) - 0.5;
            float h = wHash(cell);
            float tree = (1.0 - smoothstep(0.18, 0.42, length(f + (vec2(wHash(cell + 1.7), wHash(cell + 4.1)) - 0.5) * 0.35))) * step(0.35, h);
            vec3 pine = mix(vec3(0.07, 0.12, 0.1), vec3(0.62, 0.68, 0.7), smoothstep(-0.15, 0.25, f.y) * 0.6);
            diffuseColor.rgb = mix(diffuseColor.rgb, pine, tree * vForest * 0.9);
            diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.32, 0.38, 0.38), vForest * 0.35);
            // fine snow grain so near slopes are not flat
            diffuseColor.rgb *= 0.95 + 0.07 * wHash(floor(vHazeW.xz / 9.0));
          }`
        );
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    this.add(mesh);
  }

  // ----------------------------------------------------------------------------------------------
  // Forests: snow-laden pines on the valley walls
  // ----------------------------------------------------------------------------------------------
  private excludedForTrees(x: number, z: number, r: number, th: number): boolean {
    const [vx, vz] = polar(VILLAGE.r, VILLAGE.th);
    if (Math.hypot(x - vx, z - vz) < VILLAGE.flat * 0.85) return true;
    const [lx, lz] = polar(LAKE.r, LAKE.th);
    if (Math.hypot(x - lx, z - lz) < LAKE.rx * 1.05) return true;
    if (Math.abs(r - TRACK_R) < 220) return true;
    if (r > PISTE.r0 - 300 && r < PISTE.r1 + 200) {
      const pth = pisteTheta(r);
      if (angDist(th, pth) * r < 420) return true;
      if (angDist(th, LIFT_TH) * r < 140) return true;
    }
    if (r > JUMP.rLand - 400 && r < JUMP.rTop + 300 && angDist(th, JUMP.th) * r < 420) return true;
    return false;
  }

  private buildForest(): void {
    // one pine: trunk + four snow-capped tiers, coloured green → white up each tier
    const green = new THREE.Color(0x0f2e1f);
    const snowC = new THREE.Color(0xf2f6fb);
    const parts: THREE.BufferGeometry[] = [paint(place(new THREE.CylinderGeometry(0.03, 0.045, 0.16, 5), 0, 0.08, 0), 0x3d2a1e)];
    const tiers = [
      [0.42, 0.42, 0.1],
      [0.34, 0.36, 0.32],
      [0.25, 0.3, 0.52],
      [0.15, 0.24, 0.72],
    ];
    for (const [rad, h, y0] of tiers) {
      const cone = place(new THREE.ConeGeometry(rad, h, 8, 2, true), 0, y0 + h / 2, 0);
      parts.push(
        paint(cone, 0xffffff, (_x, y, _z, c) => {
          const t = (y - y0) / h;
          c.copy(green).lerp(snowC, smooth(0.55, 0.92, t) * 0.95);
        })
      );
    }
    const treeGeo = merge(parts);
    const rnd = makeRng(4242);
    const MAX = 5200;
    const mesh = new THREE.InstancedMesh(treeGeo, lambertVC(), MAX);
    let n = 0;
    const c = new THREE.Color();
    for (let attempt = 0; attempt < 60000 && n < MAX; attempt++) {
      const r = 8900 + rnd() * 9600;
      const th = rnd() * Math.PI * 2;
      const [x, z] = polar(r, th);
      // forests grow in clumps
      const dens = fbm(x * 0.0007, z * 0.0007, 700, 3);
      if (dens < 0.47 + rnd() * 0.12) continue;
      if (this.excludedForTrees(x, z, r, th)) continue;
      const h = winterTerrainHeight(x, z);
      if (h > 4600 || h < 40) continue;
      if (slopeAt(x, z) > 0.62) continue;
      const s = 420 + rnd() * rnd() * 760;
      this.dummy.position.set(x, h - 8, z);
      this.dummy.rotation.set((rnd() - 0.5) * 0.06, rnd() * Math.PI * 2, (rnd() - 0.5) * 0.06);
      this.dummy.scale.set(s * (0.75 + rnd() * 0.4), s, s * (0.75 + rnd() * 0.4));
      this.dummy.updateMatrix();
      mesh.setMatrixAt(n, this.dummy.matrix);
      const k = 0.82 + rnd() * 0.22;
      mesh.setColorAt(n, c.setRGB(k * (0.94 + rnd() * 0.06), k, k * (0.95 + rnd() * 0.08)));
      n++;
    }
    mesh.count = n;
    this.treeCountHigh = n;
    mesh.frustumCulled = false;
    this.trees = mesh;
    this.add(mesh);
  }

  // ----------------------------------------------------------------------------------------------
  // Hillside village
  // ----------------------------------------------------------------------------------------------
  private chaletParts(parts: THREE.BufferGeometry[], windows: THREE.BufferGeometry[], chimneys: number[], x: number, y: number, z: number, ry: number, w: number, d: number, hgt: number, wall: number): void {
    const local: THREE.BufferGeometry[] = [];
    const winLocal: THREE.BufferGeometry[] = [];
    local.push(paint(place(new THREE.BoxGeometry(w, hgt, d), 0, hgt / 2, 0), wall));
    // timber base band
    local.push(paint(place(new THREE.BoxGeometry(w + 6, hgt * 0.28, d + 6), 0, hgt * 0.14, 0), 0x6b4a33));
    // gabled roof: two slabs with thick snow on top
    const roofH = w * 0.42;
    const slab = Math.hypot(w / 2 + 24, roofH);
    const ang = Math.atan2(roofH, w / 2 + 24);
    for (const side of [-1, 1]) {
      const g = place(new THREE.BoxGeometry(slab, 14, d + 40), (side * (w / 2 + 24)) / 2, hgt + roofH / 2, 0, 0, 1, 1, 1, 0, -side * ang);
      local.push(paint(g, 0x5a3a2a));
      const s = place(new THREE.BoxGeometry(slab + 6, 16, d + 46), (side * (w / 2 + 24)) / 2, hgt + roofH / 2 + 12, 0, 0, 1, 1, 1, 0, -side * ang);
      local.push(paint(s, 0xf4f8fc));
    }
    // gable ends
    const tri = new THREE.BufferGeometry();
    tri.setAttribute('position', new THREE.Float32BufferAttribute([-w / 2, 0, 0, w / 2, 0, 0, 0, roofH, 0], 3));
    tri.computeVertexNormals();
    for (const side of [-1, 1]) {
      const t = tri.clone();
      if (side < 0) t.rotateY(Math.PI);
      t.translate(0, hgt, (side * d) / 2);
      local.push(paint(t, wall));
    }
    tri.dispose();
    // balcony + snow along it
    local.push(paint(place(new THREE.BoxGeometry(w * 0.86, 10, 34), 0, hgt * 0.55, d / 2 + 17), 0x7a5236));
    local.push(paint(place(new THREE.BoxGeometry(w * 0.86, 7, 30), 0, hgt * 0.55 + 8, d / 2 + 17), 0xf4f8fc));
    // windows (lit) on the long sides
    const nWin = Math.max(2, Math.round(w / 90));
    for (let k = 0; k < nWin; k++) {
      const wx = -w / 2 + ((k + 0.5) * w) / nWin;
      for (const side of [-1, 1]) {
        for (const row of [0.35, 0.72]) {
          if (hash2(Math.round(x + wx), Math.round(z + row * 100 + side), 77) < 0.28) continue;
          const g = new THREE.PlaneGeometry(32, 36);
          if (side < 0) g.rotateY(Math.PI);
          g.translate(wx, hgt * row, side * (d / 2 + 1.5));
          winLocal.push(g);
        }
      }
    }
    // chimney
    const cx = w * 0.22;
    local.push(paint(place(new THREE.BoxGeometry(34, roofH + 70, 34), cx, hgt + (roofH + 70) / 2, -d * 0.15), 0x5f5a58));
    local.push(paint(place(new THREE.BoxGeometry(40, 12, 40), cx, hgt + roofH + 76, -d * 0.15), 0xf4f8fc));
    const m = new THREE.Matrix4().compose(new THREE.Vector3(x, y, z), new THREE.Quaternion().setFromEuler(new THREE.Euler(0, ry, 0)), new THREE.Vector3(1, 1, 1));
    for (const g of local) parts.push(g.applyMatrix4(m));
    for (const g of winLocal) windows.push(paint(g.applyMatrix4(m), Math.random() < 0.5 ? 0xffc46b : 0xffe0a0));
    const cp = new THREE.Vector3(cx, hgt + roofH + 84, -d * 0.15).applyMatrix4(m);
    chimneys.push(cp.x, cp.y, cp.z);
  }

  private buildVillage(): void {
    const rnd = makeRng(1717);
    const parts: THREE.BufferGeometry[] = [];
    const windows: THREE.BufferGeometry[] = [];
    const chimneys: number[] = [];
    const [vx, vz] = polar(VILLAGE.r, VILLAGE.th);
    const walls = [0xb5562f, 0x8a4b2f, 0xe8d8bd, 0x9c3b32, 0xd9c7a5, 0x5b7fa0, 0x7d8e5a, 0xe2b27a];
    const faceCentre = Math.atan2(-vx, -vz); // chalets look down the valley
    // streets: rings of chalets around a little square
    for (let k = 0; k < 46; k++) {
      const a = rnd() * Math.PI * 2;
      const rr = 380 + Math.sqrt(rnd()) * (VILLAGE.flat - 420);
      const x = vx + Math.cos(a) * rr;
      const z = vz + Math.sin(a) * rr;
      if (Math.abs(Math.hypot(x, z) - TRACK_R) < 230) continue;
      const y = winterTerrainHeight(x, z) - 6;
      const w = 170 + rnd() * 150;
      const d = 140 + rnd() * 120;
      this.chaletParts(parts, windows, chimneys, x, y, z, faceCentre + (rnd() - 0.5) * 0.7, w, d, 120 + rnd() * 110, walls[Math.floor(rnd() * walls.length)]);
    }
    // church with steeple on the square
    {
      const cx = vx + 120;
      const cz = vz - 60;
      const cy = winterTerrainHeight(cx, cz);
      const g: THREE.BufferGeometry[] = [];
      g.push(paint(place(new THREE.BoxGeometry(220, 200, 420), 0, 100, 0), 0xf1ece2));
      g.push(paint(place(new THREE.BoxGeometry(250, 20, 450), 0, 205, 0), 0xf4f8fc));
      g.push(paint(place(new THREE.BoxGeometry(120, 520, 120), 0, 260, -230), 0xf1ece2));
      g.push(paint(place(new THREE.ConeGeometry(92, 300, 4), 0, 670, -230, Math.PI / 4), 0x3d4f5f));
      g.push(paint(place(new THREE.ConeGeometry(94, 120, 4), 0, 590, -230, Math.PI / 4), 0xf4f8fc));
      g.push(paint(place(new THREE.CylinderGeometry(42, 42, 6, 16), 0, 420, -292, 0, 1, 1, 1, Math.PI / 2), 0xe8c766));
      for (const gg of g) parts.push(place(gg, cx, cy, cz, faceCentre));
    }
    const mesh = new THREE.Mesh(merge(parts), lambertVC());
    mesh.frustumCulled = false;
    this.add(mesh);
    const win = new THREE.Mesh(merge(windows), basicVC());
    win.frustumCulled = false;
    this.add(win);

    // village Christmas tree with twinkling lights
    const tx = vx - 160;
    const tz = vz + 140;
    const ty = winterTerrainHeight(tx, tz);
    this.addChristmasTree(tx, ty, tz, 520);

    // chimney smoke for every house
    this.addSmoke(chimneys, 14, 0.9);
  }

  private addChristmasTree(x: number, y: number, z: number, h: number): void {
    const parts: THREE.BufferGeometry[] = [paint(place(new THREE.CylinderGeometry(h * 0.04, h * 0.05, h * 0.12, 6), 0, h * 0.06, 0), 0x4a3020)];
    for (let k = 0; k < 5; k++) {
      const r = h * (0.36 - k * 0.065);
      const hh = h * 0.3;
      const y0 = h * (0.1 + k * 0.16);
      parts.push(
        paint(place(new THREE.ConeGeometry(r, hh, 10, 1, true), 0, y0 + hh / 2, 0), 0xffffff, (_x, yy, _z, c) => {
          c.setHex(0x1b4d2e).lerp(new THREE.Color(0xf2f6fb), smooth(0.55, 1, (yy - y0) / hh) * 0.6);
        })
      );
    }
    parts.push(paint(place(new THREE.OctahedronGeometry(h * 0.05), 0, h * 0.98, 0), 0xffd84a));
    const tree = new THREE.Mesh(merge(parts), lambertVC());
    tree.position.set(x, y, z);
    this.add(tree);
    // lights spiral
    const N = 90;
    const p = new Float32Array(N * 3);
    const col = new Float32Array(N * 3);
    const pal = [0xff3b3b, 0xffd23f, 0x3bc9ff, 0x7dff6b, 0xff7ae0, 0xffffff];
    const c = new THREE.Color();
    for (let i = 0; i < N; i++) {
      const t = i / N;
      const a = t * Math.PI * 2 * 6.5;
      const rr = h * 0.36 * (1 - t) + 6;
      p[i * 3] = x + Math.cos(a) * rr;
      p[i * 3 + 1] = y + h * (0.12 + t * 0.82);
      p[i * 3 + 2] = z + Math.sin(a) * rr;
      c.setHex(pal[i % pal.length]);
      col[i * 3] = c.r;
      col[i * 3 + 1] = c.g;
      col[i * 3 + 2] = c.b;
    }
    this.addTwinkleLights(p, col, 26, 1.6);
  }

  /** Twinkling point lights (string lights, beacons): one Points draw. */
  private addTwinkleLights(pos: Float32Array, col: Float32Array, size: number, speed: number, blink = false): void {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.BufferAttribute(col, 3));
    const seeds = new Float32Array(pos.length / 3).map((_, i) => hash2(i, 3, 9));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seeds, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      uniforms: { ...HAZE, uSize: { value: size }, uSpeed: { value: speed }, uBlink: { value: blink ? 1 : 0 } },
      vertexShader: `
        attribute vec3 color;
        attribute float aSeed;
        uniform float uTime;
        uniform float uSize;
        uniform float uSpeed;
        uniform float uBlink;
        varying vec3 vCol;
        varying float vA;
        varying vec3 vHazeW;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          vHazeW = (modelMatrix * vec4(position, 1.0)).xyz;
          float tw = 0.55 + 0.45 * sin(uTime * uSpeed * (1.0 + aSeed) + aSeed * 40.0);
          if (uBlink > 0.5) tw = step(0.82, fract(uTime * 0.7 + aSeed * 0.3)) * 1.2;
          vA = tw;
          vCol = color;
          gl_PointSize = clamp(uSize * 900.0 / -mv.z, 1.5, 22.0);
        }`,
      fragmentShader: `
        ${HAZE_FRAG_DECL}
        varying vec3 vCol;
        varying float vA;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = (1.0 - smoothstep(0.05, 0.5, d)) * vA * (1.0 - hazeAmount(vHazeW) * 0.75);
          if (a < 0.01) discard;
          gl_FragColor = vec4(vCol * a, a);
        }`,
    });
    const pts = new THREE.Points(g, mat);
    pts.frustumCulled = false;
    this.add(pts);
  }

  /** Rising, drifting smoke plumes from a list of emitter points (all animated in the shader). */
  private addSmoke(emitters: number[], perEmitter: number, scale: number): void {
    const n = (emitters.length / 3) * perEmitter;
    const pos = new Float32Array(n * 3);
    const seed = new Float32Array(n);
    let k = 0;
    for (let e = 0; e < emitters.length / 3; e++) {
      for (let i = 0; i < perEmitter; i++) {
        pos[k * 3] = emitters[e * 3];
        pos[k * 3 + 1] = emitters[e * 3 + 1];
        pos[k * 3 + 2] = emitters[e * 3 + 2];
        seed[k] = (i + hash2(e, i, 5)) / perEmitter;
        k++;
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    g.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    const mat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { ...HAZE, uScale: { value: scale } },
      vertexShader: `
        attribute float aSeed;
        uniform float uTime;
        uniform float uScale;
        varying float vA;
        varying vec3 vHazeW;
        void main() {
          float t = fract(uTime * 0.06 + aSeed);
          vec3 p = position;
          float s = fract(sin(dot(position.xz, vec2(12.9, 78.2))) * 437.5);
          p.y += t * 620.0 * uScale;
          p.x += (t * t * 420.0 + sin(t * 7.0 + s * 20.0) * 30.0) * uScale;
          p.z += (t * t * 160.0 + cos(t * 5.0 + s * 13.0) * 26.0) * uScale;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          vHazeW = (modelMatrix * vec4(p, 1.0)).xyz;
          gl_PointSize = clamp((30.0 + t * 170.0) * uScale * 900.0 / -mv.z, 1.0, 120.0);
          vA = smoothstep(0.0, 0.08, t) * (1.0 - t) * 0.42;
        }`,
      fragmentShader: `
        ${HAZE_FRAG_DECL}
        varying float vA;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = (1.0 - smoothstep(0.1, 0.5, d)) * vA;
          if (a < 0.01) discard;
          vec3 c = mix(vec3(0.78, 0.8, 0.84), uHazeColor, hazeAmount(vHazeW));
          gl_FragColor = vec4(c, a);
        }`,
    });
    const pts = new THREE.Points(g, mat);
    pts.frustumCulled = false;
    pts.renderOrder = 3;
    this.add(pts, true);
  }

  // ----------------------------------------------------------------------------------------------
  // Mountain railway: ledge track, stone viaduct over the notch, train with lit carriages
  // ----------------------------------------------------------------------------------------------
  private buildRailway(): void {
    const parts: THREE.BufferGeometry[] = [];
    const SEG = 720;
    // track bed + rails as a ring ribbon
    const bed: number[] = [];
    const bedIdx: number[] = [];
    for (let j = 0; j <= SEG; j++) {
      const th = (j / SEG) * Math.PI * 2;
      for (const off of [-70, 70]) {
        const [x, z] = polar(TRACK_R + off, th);
        bed.push(x, TRACK_H, z);
      }
      if (j < SEG) {
        const a = j * 2;
        bedIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const bedGeo = new THREE.BufferGeometry();
    bedGeo.setAttribute('position', new THREE.Float32BufferAttribute(bed, 3));
    bedGeo.setIndex(bedIdx);
    bedGeo.computeVertexNormals();
    parts.push(paint(bedGeo, 0x6e6a66));
    // sleepers poke through the snow
    for (let j = 0; j < 900; j++) {
      const th = (j / 900) * Math.PI * 2;
      const [x, z] = polar(TRACK_R, th);
      parts.push(paint(place(new THREE.BoxGeometry(150, 6, 18), x, TRACK_H + 3, z, -th), 0x4a3a2c));
    }
    // viaduct piers wherever the ground falls away below the track
    for (let j = 0; j < 400; j++) {
      const th = (j / 400) * Math.PI * 2;
      const [x, z] = polar(TRACK_R, th);
      const g = naturalHeight(x, z);
      if (g > TRACK_H - 90) continue;
      const hgt = TRACK_H - g + 40;
      parts.push(paint(place(new THREE.BoxGeometry(70, hgt, 120), x, g - 40 + hgt / 2, z, -th), 0x8a8580));
      // arch spandrel beam
      parts.push(paint(place(new THREE.BoxGeometry(250, 60, 150), x, TRACK_H - 30, z, -th + Math.PI / 2), 0x8f8a84));
      parts.push(paint(place(new THREE.BoxGeometry(250, 10, 160), x, TRACK_H + 1, z, -th + Math.PI / 2), 0xf4f8fc));
    }
    // a little station in the village
    {
      const [sx, sz] = polar(TRACK_R + 190, VILLAGE.th + 0.03);
      const g: THREE.BufferGeometry[] = [
        paint(place(new THREE.BoxGeometry(420, 130, 120), 0, 65, 0), 0xc8a27a),
        paint(place(new THREE.BoxGeometry(470, 22, 180), 0, 140, -10), 0x5a3a2a),
        paint(place(new THREE.BoxGeometry(476, 14, 186), 0, 156, -10), 0xf4f8fc),
        paint(place(new THREE.BoxGeometry(520, 18, 70), 0, 9, -110), 0x9a9690),
      ];
      for (const gg of g) parts.push(place(gg, sx, TRACK_H - 10, sz, -(VILLAGE.th + 0.03) + Math.PI / 2));
    }
    const mesh = new THREE.Mesh(merge(parts), lambertVC());
    mesh.frustumCulled = false;
    this.add(mesh);

    // train: locomotive + 7 carriages, lit windows, moving round the valley
    const carGeo = merge([
      paint(place(new THREE.BoxGeometry(70, 70, 260), 0, 50, 0), 0xb91c1c),
      paint(place(new THREE.BoxGeometry(74, 10, 264), 0, 90, 0), 0xf4f8fc),
      paint(place(new THREE.BoxGeometry(60, 16, 220), 0, 10, 0), 0x2b2b2b),
    ]);
    const winGeo = merge([
      paint(place(new THREE.BoxGeometry(72, 18, 220), 0, 62, 0), 0xffd27a),
    ]);
    const N = 8;
    const cars = new THREE.InstancedMesh(carGeo, lambertVC(), N);
    const wins = new THREE.InstancedMesh(winGeo, basicVC(), N);
    cars.frustumCulled = wins.frustumCulled = false;
    const c = new THREE.Color();
    for (let i = 0; i < N; i++) cars.setColorAt(i, c.setHex(i === 0 ? 0x1f3a5f : 0xffffff));
    this.add(cars);
    this.add(wins);
    const steamPos = new Float32Array(30 * 3);
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.BufferAttribute(steamPos, 3).setUsage(THREE.DynamicDrawUsage));
    const steamAge = new Float32Array(30).map((_, i) => i / 30);
    const sgA = new THREE.BufferAttribute(steamAge, 1).setUsage(THREE.DynamicDrawUsage);
    sg.setAttribute('aAge', sgA);
    const steamMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { ...HAZE },
      vertexShader: `
        attribute float aAge;
        varying float vA;
        varying vec3 vHazeW;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          vHazeW = position;
          gl_PointSize = clamp((40.0 + aAge * 200.0) * 900.0 / -mv.z, 1.0, 140.0);
          vA = (1.0 - aAge) * 0.5;
        }`,
      fragmentShader: `
        ${HAZE_FRAG_DECL}
        varying float vA;
        void main() {
          float d = length(gl_PointCoord - 0.5);
          float a = (1.0 - smoothstep(0.1, 0.5, d)) * vA;
          if (a < 0.01) discard;
          gl_FragColor = vec4(mix(vec3(0.92), uHazeColor, hazeAmount(vHazeW)), a);
        }`,
    });
    const steamPts = new THREE.Points(sg, steamMat);
    steamPts.frustumCulled = false;
    this.add(steamPts, true);
    const prevLoco = new THREE.Vector3();
    this.addAnim((t, dt) => {
      const base = t * 0.028;
      for (let i = 0; i < N; i++) {
        const th = base - i * 0.0195;
        const [x, z] = polar(TRACK_R, th);
        this.dummy.position.set(x, TRACK_H + 6, z);
        this.dummy.rotation.set(0, -th, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        cars.setMatrixAt(i, this.dummy.matrix);
        wins.setMatrixAt(i, this.dummy.matrix);
        if (i === 0) prevLoco.set(x, TRACK_H + 130, z);
      }
      cars.instanceMatrix.needsUpdate = true;
      wins.instanceMatrix.needsUpdate = true;
      // loco steam puffs trail behind
      for (let k = 0; k < 30; k++) {
        steamAge[k] += dt * 0.45;
        if (steamAge[k] >= 1) {
          steamAge[k] -= 1;
          steamPos[k * 3] = prevLoco.x;
          steamPos[k * 3 + 1] = prevLoco.y;
          steamPos[k * 3 + 2] = prevLoco.z;
        } else {
          steamPos[k * 3 + 1] += dt * 120;
        }
      }
      (sg.attributes.position as THREE.BufferAttribute).needsUpdate = true;
      sgA.needsUpdate = true;
    });
  }

  // ----------------------------------------------------------------------------------------------
  // Ski area: piste, chairlift + chairs, skiers, snow cannons, gondola, summit hotel
  // ----------------------------------------------------------------------------------------------
  private buildSkiArea(): void {
    const parts: THREE.BufferGeometry[] = [];
    // groomed piste ribbon following the slope, with corduroy stripes in the vertex colours
    const rows = 140;
    const pv: number[] = [];
    const pc: number[] = [];
    const pIdx: number[] = [];
    const c = new THREE.Color();
    for (let i = 0; i <= rows; i++) {
      const r = PISTE.r0 + ((PISTE.r1 - PISTE.r0) * i) / rows;
      const th = pisteTheta(r);
      for (let k = 0; k <= 6; k++) {
        const off = (k / 6 - 0.5) * 2 * 330;
        const thk = th + off / r;
        const [x, z] = polar(r, thk);
        pv.push(x, winterTerrainHeight(x, z) + 6, z);
        c.setHex(k % 2 === 0 ? 0xffffff : 0xeef3fa);
        pc.push(c.r, c.g, c.b);
      }
      if (i < rows) {
        for (let k = 0; k < 6; k++) {
          const a = i * 7 + k;
          pIdx.push(a, a + 7, a + 1, a + 1, a + 7, a + 8);
        }
      }
    }
    const pg = new THREE.BufferGeometry();
    pg.setAttribute('position', new THREE.Float32BufferAttribute(pv, 3));
    pg.setAttribute('color', new THREE.Float32BufferAttribute(pc, 3));
    pg.setIndex(pIdx);
    pg.computeVertexNormals();
    const piste = new THREE.Mesh(pg.toNonIndexed(), lambertVC());
    piste.frustumCulled = false;
    this.add(piste);
    // piste marker poles (orange/blue)
    for (let i = 0; i < 40; i++) {
      const r = PISTE.r0 + ((PISTE.r1 - PISTE.r0) * i) / 40;
      for (const side of [-1, 1]) {
        const th = pisteTheta(r) + (side * 360) / r;
        const [x, z] = polar(r, th);
        parts.push(paint(place(new THREE.CylinderGeometry(4, 4, 90, 4), x, winterTerrainHeight(x, z) + 45, z), side < 0 ? 0xf97316 : 0x2563eb));
      }
    }

    // chairlift line
    const liftPts: THREE.Vector3[] = [];
    const towers: THREE.Vector3[] = [];
    for (let r = PISTE.r0 + 80; r <= PISTE.r1 - 200; r += 620) {
      const [x, z] = polar(r, LIFT_TH);
      const y = winterTerrainHeight(x, z);
      towers.push(new THREE.Vector3(x, y, z));
      parts.push(paint(place(new THREE.CylinderGeometry(9, 12, 300, 6), x, y + 150, z), 0x9aa3ad));
      parts.push(paint(place(new THREE.BoxGeometry(150, 12, 14), x, y + 300, z, -LIFT_TH), 0x7c8692));
      liftPts.push(new THREE.Vector3(x, y + 290, z));
    }
    // stations
    for (const tp of [towers[0], towers[towers.length - 1]]) {
      parts.push(paint(place(new THREE.BoxGeometry(260, 180, 220), tp.x, tp.y + 90, tp.z, -LIFT_TH), 0x5a6b7d));
      parts.push(paint(place(new THREE.BoxGeometry(290, 20, 250), tp.x, tp.y + 190, tp.z, -LIFT_TH), 0xf4f8fc));
    }
    // cables (up and down) as line segments with sag
    const cablePts: number[] = [];
    const tangent = new THREE.Vector3(-Math.sin(LIFT_TH), 0, Math.cos(LIFT_TH));
    const cableAt = (s: number, side: number, out: THREE.Vector3) => {
      // s in [0, towers-1]
      const i = Math.min(liftPts.length - 2, Math.floor(s));
      const f = s - i;
      out.copy(liftPts[i]).lerp(liftPts[i + 1], f);
      out.y -= Math.sin(f * Math.PI) * 22;
      out.addScaledVector(tangent, side * 62);
      return out;
    };
    const va = new THREE.Vector3();
    const vb = new THREE.Vector3();
    for (const side of [-1, 1]) {
      for (let s = 0; s < liftPts.length - 1; s += 0.1) {
        cableAt(s, side, va);
        cableAt(Math.min(liftPts.length - 1, s + 0.1), side, vb);
        cablePts.push(va.x, va.y, va.z, vb.x, vb.y, vb.z);
      }
    }
    const cg = new THREE.BufferGeometry();
    cg.setAttribute('position', new THREE.Float32BufferAttribute(cablePts, 3));
    const cables = new THREE.LineSegments(cg, withHaze(new THREE.LineBasicMaterial({ color: 0x2a2f36 })));
    cables.frustumCulled = false;
    this.add(cables);

    // chairs (with riders) circulating
    const chairGeo = merge([
      paint(place(new THREE.BoxGeometry(4, 60, 4), 0, -30, 0), 0x3a3f46),
      paint(place(new THREE.BoxGeometry(70, 8, 30), 0, -62, 0), 0x334155),
      paint(place(new THREE.BoxGeometry(70, 30, 6), 0, -48, 14), 0x334155),
    ]);
    const riderGeo = personGeo(0.9);
    riderGeo.translate(0, -100, -4);
    const NCH = 38;
    const chairs = new THREE.InstancedMesh(chairGeo, lambertVC(), NCH);
    const riders = figureMesh(riderGeo, NCH, JACKETS, 31);
    chairs.frustumCulled = false;
    this.add(chairs);
    this.add(riders, true);
    const L = liftPts.length - 1;
    const tmpV = new THREE.Vector3();
    this.addAnim((t) => {
      for (let i = 0; i < NCH; i++) {
        let u = (t * 0.018 + i / NCH) % 1;
        const up = u < 0.5;
        u = up ? u * 2 : (1 - u) * 2;
        cableAt(u * L, up ? 1 : -1, tmpV);
        this.dummy.position.copy(tmpV);
        this.dummy.rotation.set(0, -LIFT_TH + (up ? Math.PI : 0), 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        chairs.setMatrixAt(i, this.dummy.matrix);
        this.dummy.scale.setScalar(up && i % 3 !== 0 ? 1 : 0.0001);
        this.dummy.updateMatrix();
        riders.setMatrixAt(i, this.dummy.matrix);
      }
      chairs.instanceMatrix.needsUpdate = true;
      riders.instanceMatrix.needsUpdate = true;
    });

    // skiers carving down the piste
    const skierGeo = merge([personGeo(1), paint(place(new THREE.BoxGeometry(26, 3, 120), 0, 1.5, 0), 0x111827)]);
    const NSK = 26;
    const skiers = figureMesh(skierGeo, NSK, JACKETS, 57);
    this.add(skiers, true);
    this.addAnim((t) => {
      for (let i = 0; i < NSK; i++) {
        const u = (t * (0.012 + (i % 5) * 0.002) + i / NSK) % 1;
        const r = PISTE.r1 - 150 - (PISTE.r1 - PISTE.r0 - 300) * u;
        const weave = Math.sin(u * 40 + i * 1.7) * (180 + (i % 3) * 50);
        const th = pisteTheta(r) + weave / r;
        const [x, z] = polar(r, th);
        this.dummy.position.set(x, winterTerrainHeight(x, z) + 8, z);
        const heading = Math.cos(u * 40 + i * 1.7) * 0.9;
        this.dummy.rotation.set(0, -th + Math.PI / 2 + heading, -heading * 0.3);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        skiers.setMatrixAt(i, this.dummy.matrix);
      }
      skiers.instanceMatrix.needsUpdate = true;
    }, true);

    // snow cannons along the piste with mist plumes
    const mist: number[] = [];
    for (let i = 0; i < 11; i++) {
      const r = PISTE.r0 + 400 + i * 650;
      const th = pisteTheta(r) - 400 / r;
      const [x, z] = polar(r, th);
      const y = winterTerrainHeight(x, z);
      parts.push(paint(place(new THREE.CylinderGeometry(6, 8, 220, 5), x, y + 110, z, 0, 1, 1, 1, 0.25), 0x8a96a3));
      parts.push(paint(place(new THREE.CylinderGeometry(26, 20, 50, 8), x + 30, y + 220, z, 0, 1, 1, 1, 0, 1.1), 0xfacc15));
      mist.push(x + 50, y + 235, z);
    }
    this.addSmoke(mist, 18, 0.7);

    // summit hotel with lit windows
    const windows: THREE.BufferGeometry[] = [];
    const chim: number[] = [];
    const [hx, hz] = polar(HOTEL.r, HOTEL.th);
    this.chaletParts(parts, windows, chim, hx, winterTerrainHeight(hx, hz) - 10, hz, -HOTEL.th - Math.PI / 2, 520, 260, 300, 0xc9b28f);
    // mountain huts scattered on the slopes
    const rnd = makeRng(808);
    for (let k = 0; k < 14; k++) {
      const r = 11500 + rnd() * 6500;
      const th = rnd() * Math.PI * 2;
      const [x, z] = polar(r, th);
      if (this.excludedForTrees(x, z, r, th)) continue;
      if (slopeAt(x, z) > 0.45) continue;
      this.chaletParts(parts, windows, chim, x, winterTerrainHeight(x, z) - 6, z, -th - Math.PI / 2, 150, 120, 110, 0x7a5236);
    }
    const win = new THREE.Mesh(merge(windows), basicVC());
    win.frustumCulled = false;
    this.add(win);
    this.addSmoke(chim, 10, 0.8);

    // gondola: two cabins shuttling between the village and a summit station
    const [g0x, g0z] = polar(GONDOLA.r0, GONDOLA.th0);
    const [g1x, g1z] = polar(GONDOLA.r1, GONDOLA.th1);
    const g0 = new THREE.Vector3(g0x, winterTerrainHeight(g0x, g0z) + 260, g0z);
    const g1 = new THREE.Vector3(g1x, winterTerrainHeight(g1x, g1z) + 260, g1z);
    for (const p of [g0, g1]) {
      parts.push(paint(place(new THREE.BoxGeometry(300, 240, 260), p.x, p.y - 140, p.z), 0x64748b));
      parts.push(paint(place(new THREE.BoxGeometry(330, 22, 290), p.x, p.y - 8, p.z), 0xf4f8fc));
    }
    const gondPts: number[] = [];
    for (const off of [-40, 40]) {
      for (let s = 0; s < 1; s += 0.05) {
        const a = new THREE.Vector3().lerpVectors(g0, g1, s);
        const b = new THREE.Vector3().lerpVectors(g0, g1, s + 0.05);
        a.y -= Math.sin(s * Math.PI) * 380;
        b.y -= Math.sin((s + 0.05) * Math.PI) * 380;
        a.x += off;
        b.x += off;
        gondPts.push(a.x, a.y, a.z, b.x, b.y, b.z);
      }
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(gondPts, 3));
    const gl = new THREE.LineSegments(gg, withHaze(new THREE.LineBasicMaterial({ color: 0x1f2937 })));
    gl.frustumCulled = false;
    this.add(gl);
    const cabinGeo = merge([
      paint(place(new THREE.BoxGeometry(6, 90, 6), 0, -45, 0), 0x374151),
      paint(place(new THREE.BoxGeometry(110, 90, 90), 0, -135, 0), 0xdc2626),
      paint(place(new THREE.BoxGeometry(112, 30, 92), 0, -120, 0), 0xfde68a),
    ]);
    const cabins = new THREE.InstancedMesh(cabinGeo, lambertVC(), 2);
    cabins.frustumCulled = false;
    this.add(cabins);
    this.addAnim((t) => {
      for (let i = 0; i < 2; i++) {
        const s = 0.5 - 0.5 * Math.cos(t * 0.05 + i * Math.PI);
        const p = new THREE.Vector3().lerpVectors(g0, g1, s);
        p.y -= Math.sin(s * Math.PI) * 380;
        p.x += i === 0 ? -40 : 40;
        this.dummy.position.copy(p);
        this.dummy.rotation.set(0, Math.atan2(g1.x - g0.x, g1.z - g0.z), Math.sin(t * 1.3 + i) * 0.03);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        cabins.setMatrixAt(i, this.dummy.matrix);
      }
      cabins.instanceMatrix.needsUpdate = true;
    });

    const mesh = new THREE.Mesh(merge(parts), lambertVC());
    mesh.frustumCulled = false;
    this.add(mesh);
  }

  // ----------------------------------------------------------------------------------------------
  // Ski jump with jumpers
  // ----------------------------------------------------------------------------------------------
  private buildSkiJump(): void {
    const parts: THREE.BufferGeometry[] = [];
    const [tx, tz] = polar(JUMP.rTop, JUMP.th);
    const [kx, kz] = polar(JUMP.rTake, JUMP.th);
    const top = new THREE.Vector3(tx, winterTerrainHeight(tx, tz) + 720, tz);
    const take = new THREE.Vector3(kx, winterTerrainHeight(kx, kz) + 110, kz);
    const dir = new THREE.Vector3().subVectors(take, top);
    const len = dir.length();
    const mid = new THREE.Vector3().addVectors(top, take).multiplyScalar(0.5);
    const yaw = Math.atan2(dir.x, dir.z);
    const pitch = Math.asin(dir.y / len);
    // inrun deck + snow surface + side rails
    parts.push(paint(place(new THREE.BoxGeometry(110, 24, len), mid.x, mid.y, mid.z, yaw, 1, 1, 1, -pitch), 0x7d8794));
    parts.push(paint(place(new THREE.BoxGeometry(90, 8, len), mid.x, mid.y + 15, mid.z, yaw, 1, 1, 1, -pitch), 0xffffff));
    // support trusses
    for (let i = 0; i <= 6; i++) {
      const p = new THREE.Vector3().lerpVectors(top, take, i / 6);
      const g = winterTerrainHeight(p.x, p.z);
      const h = p.y - g;
      if (h < 20) continue;
      parts.push(paint(place(new THREE.BoxGeometry(18, h, 18), p.x - 40 * Math.cos(yaw), g + h / 2, p.z + 40 * Math.sin(yaw)), 0x556070));
      parts.push(paint(place(new THREE.BoxGeometry(18, h, 18), p.x + 40 * Math.cos(yaw), g + h / 2, p.z - 40 * Math.sin(yaw)), 0x556070));
    }
    // start tower + judges' tower + floodlight masts
    parts.push(paint(place(new THREE.BoxGeometry(180, 220, 180), top.x, top.y + 60, top.z, yaw), 0x475569));
    parts.push(paint(place(new THREE.BoxGeometry(200, 16, 200), top.x, top.y + 178, top.z, yaw), 0xf4f8fc));
    const [jx, jz] = polar(JUMP.rTake - 500, JUMP.th + 0.035);
    parts.push(paint(place(new THREE.BoxGeometry(120, 260, 120), jx, winterTerrainHeight(jx, jz) + 130, jz, yaw), 0x9ca3af));
    const mesh = new THREE.Mesh(merge(parts), lambertVC());
    mesh.frustumCulled = false;
    this.add(mesh);
    // jumper: slides down the inrun, flies a long arc, lands on the hill
    const jumper = new THREE.Mesh(merge([personGeo(1.1), paint(place(new THREE.BoxGeometry(30, 3, 170), 0, 2, 0), 0xef4444)]), lambertVC());
    this.add(jumper, true);
    const [lx, lz] = polar(JUMP.rLand, JUMP.th);
    const land = new THREE.Vector3(lx, winterTerrainHeight(lx, lz) + 6, lz);
    this.addAnim((t) => {
      const cyc = (t % 11) / 11;
      const p = new THREE.Vector3();
      let lean = 0;
      if (cyc < 0.3) {
        p.lerpVectors(top, take, cyc / 0.3);
        p.y += 22;
        lean = -pitch;
      } else if (cyc < 0.62) {
        const u = (cyc - 0.3) / 0.32;
        p.lerpVectors(take, land, u);
        p.y += Math.sin(u * Math.PI) * 260 + 22 * (1 - u);
        lean = -0.5 + u * 0.4;
      } else {
        const u = (cyc - 0.62) / 0.38;
        const out = new THREE.Vector3().subVectors(land, take).setY(0).normalize();
        p.copy(land).addScaledVector(out, u * 600);
        p.y = winterTerrainHeight(p.x, p.z) + 6;
        lean = 0;
      }
      jumper.position.copy(p);
      jumper.rotation.set(lean, yaw + Math.PI, 0, 'YXZ');
      jumper.visible = this.detail && cyc < 0.95;
    }, true);
  }

  // ----------------------------------------------------------------------------------------------
  // Frozen mountain lake: ice, skaters, fishing huts, bonfire
  // ----------------------------------------------------------------------------------------------
  private buildLake(): void {
    const [lx, lz] = polar(LAKE.r, LAKE.th);
    const geo = new THREE.CircleGeometry(1, 64);
    geo.rotateX(-Math.PI / 2);
    const ice = new THREE.ShaderMaterial({
      uniforms: { ...HAZE, uSky: { value: new THREE.Color(0xc9d6e6) } },
      vertexShader: `
        varying vec3 vHazeW;
        varying vec2 vL;
        void main() {
          vL = position.xz;
          vec4 w = modelMatrix * vec4(position, 1.0);
          vHazeW = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: `
        ${HAZE_FRAG_DECL}
        uniform vec3 uSky;
        varying vec2 vL;
        float h2(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
        float n2(vec2 p) { vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
          return mix(mix(h2(i), h2(i + vec2(1, 0)), f.x), mix(h2(i + vec2(0, 1)), h2(i + vec2(1, 1)), f.x), f.y); }
        void main() {
          vec2 w = vHazeW.xz;
          float r = length(vL);
          // dark clear ice in the middle, milky towards the snowy shore
          vec3 deep = vec3(0.32, 0.45, 0.56);
          vec3 milky = vec3(0.72, 0.8, 0.88);
          vec3 col = mix(deep, milky, smoothstep(0.35, 0.95, r) * 0.8 + n2(w * 0.004) * 0.25);
          // cracks: thin bright lines from a warped noise field
          float cr = abs(n2(w * 0.006 + n2(w * 0.002) * 3.0) - 0.5);
          col += vec3(0.6, 0.7, 0.8) * (1.0 - smoothstep(0.0, 0.012, cr)) * 0.6;
          // skate scratch rings
          float ring = abs(fract(length(vL * vec2(1.0, 1.4)) * 9.0) - 0.5);
          col += vec3(0.25) * (1.0 - smoothstep(0.0, 0.03, ring)) * smoothstep(0.2, 0.6, r) * 0.4;
          // blown snow patches
          float sn = smoothstep(0.55, 0.7, n2(w * 0.003 + 4.0) + r * 0.35);
          col = mix(col, vec3(0.95, 0.97, 1.0), sn);
          // sky reflection and sheen
          vec3 V = normalize(cameraPosition - vHazeW);
          float fres = pow(1.0 - clamp(V.y, 0.0, 1.0), 4.0);
          col = mix(col, uSky * 1.05, fres * 0.65 * (1.0 - sn));
          float edge = smoothstep(0.96, 1.0, r);
          col = mix(col, vec3(0.96, 0.98, 1.0), edge);
          gl_FragColor = vec4(col, 1.0);
          ${HAZE_FRAG}
        }`,
    });
    const lake = new THREE.Mesh(geo, ice);
    lake.position.set(lx, LAKE.h + 3, lz);
    lake.scale.set(LAKE.rz, 1, LAKE.rx);
    lake.rotation.y = -LAKE.th;
    this.add(lake);

    const parts: THREE.BufferGeometry[] = [];
    const tx = -Math.sin(LAKE.th);
    const tz = Math.cos(LAKE.th);
    const nx = Math.cos(LAKE.th);
    const nz = Math.sin(LAKE.th);
    const hutCols = [0xdc2626, 0x2563eb, 0xf59e0b, 0x16a34a, 0x7c3aed, 0xea580c];
    for (let k = 0; k < 9; k++) {
      const u = (hash2(k, 1, 3) - 0.5) * LAKE.rx * 1.3;
      const v = (hash2(k, 2, 3) - 0.5) * LAKE.rz * 1.1;
      if (Math.hypot(u / LAKE.rx, v / LAKE.rz) > 0.8 || Math.hypot(u / LAKE.rx, v / LAKE.rz) < 0.35) continue;
      const x = lx + tx * u + nx * v;
      const z = lz + tz * u + nz * v;
      parts.push(paint(place(new THREE.BoxGeometry(90, 90, 110), x, LAKE.h + 48, z, k), hutCols[k % hutCols.length]));
      parts.push(paint(place(new THREE.BoxGeometry(100, 12, 120), x, LAKE.h + 99, z, k), 0xf4f8fc));
    }
    // benches + bonfire on the shore
    const bx = lx + nx * -(LAKE.rz + 120);
    const bz = lz + nz * -(LAKE.rz + 120);
    const by = winterTerrainHeight(bx, bz);
    for (let k = 0; k < 6; k++) {
      const a = (k / 6) * Math.PI * 2;
      parts.push(paint(place(new THREE.BoxGeometry(90, 18, 24), bx + Math.cos(a) * 110, by + 14, bz + Math.sin(a) * 110, -a + Math.PI / 2), 0x6b4a33));
    }
    parts.push(paint(place(new THREE.ConeGeometry(30, 50, 6), bx, by + 25, bz), 0x5b3a1f));
    const mesh = new THREE.Mesh(merge(parts), lambertVC());
    mesh.frustumCulled = false;
    this.add(mesh);
    const fire = new Float32Array([bx, by + 50, bz, bx + 6, by + 44, bz - 4, bx - 5, by + 46, bz + 5]);
    this.addTwinkleLights(fire, new Float32Array([1, 0.55, 0.15, 1, 0.4, 0.1, 1, 0.7, 0.2]), 60, 9);
    this.addSmoke([bx, by + 70, bz], 16, 0.8);

    // skaters gliding around lazy ellipses
    const skaterGeo = personGeo(1);
    const NS = 28;
    const skaters = figureMesh(skaterGeo, NS, JACKETS, 91);
    this.add(skaters, true);
    this.addAnim((t) => {
      for (let i = 0; i < NS; i++) {
        const sp = 0.12 + (i % 4) * 0.03;
        const a = t * sp * (i % 2 === 0 ? 1 : -1) + i * 2.1;
        const ru = (0.35 + (i % 5) * 0.11) * LAKE.rx * 0.9;
        const rv = (0.3 + (i % 4) * 0.12) * LAKE.rz * 0.9;
        const u = Math.cos(a) * ru;
        const v = Math.sin(a) * rv;
        const x = lx + tx * u + nx * v;
        const z = lz + tz * u + nz * v;
        const du = -Math.sin(a) * ru * (i % 2 === 0 ? 1 : -1);
        const dv = Math.cos(a) * rv * (i % 2 === 0 ? 1 : -1);
        const hx = tx * du + nx * dv;
        const hz = tz * du + nz * dv;
        this.dummy.position.set(x, LAKE.h + 4, z);
        this.dummy.rotation.set(0, Math.atan2(-hx, -hz), Math.sin(t * 2.4 + i) * 0.16);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        skaters.setMatrixAt(i, this.dummy.matrix);
      }
      skaters.instanceMatrix.needsUpdate = true;
    }, true);
  }

  // ----------------------------------------------------------------------------------------------
  // Wind turbines on the ridge + radio mast with beacons
  // ----------------------------------------------------------------------------------------------
  private buildTurbinesAndMast(): void {
    const parts: THREE.BufferGeometry[] = [];
    const hubs: THREE.Vector3[] = [];
    const yaws: number[] = [];
    const beacon: number[] = [];
    const N = 9;
    for (let i = 0; i < N; i++) {
      const th = TURBINES.th0 + ((TURBINES.th1 - TURBINES.th0) * i) / (N - 1);
      const r = TURBINES.r + Math.sin(i * 1.7) * 500;
      const [x, z] = polar(r, th);
      const y = winterTerrainHeight(x, z);
      parts.push(paint(place(new THREE.CylinderGeometry(22, 42, 1500, 10), x, y + 750, z), 0xf1f5f9));
      parts.push(paint(place(new THREE.BoxGeometry(70, 70, 180), x, y + 1520, z, -th + Math.PI / 2), 0xe2e8f0));
      const yaw = -th - Math.PI / 2; // rotor faces the valley
      const hub = new THREE.Vector3(x, y + 1520, z).add(new THREE.Vector3(-Math.cos(th), 0, -Math.sin(th)).multiplyScalar(100));
      hubs.push(hub);
      yaws.push(yaw);
      beacon.push(x, y + 1565, z);
    }
    const bladeGeo = merge(
      [0, 1, 2].map((k) => {
        const b = new THREE.BoxGeometry(16, 640, 6);
        b.translate(0, 330, 0);
        b.rotateZ((k * Math.PI * 2) / 3);
        return paint(b, 0xf8fafc);
      }).concat([paint(new THREE.SphereGeometry(30, 8, 6), 0xe2e8f0)])
    );
    const blades = new THREE.InstancedMesh(bladeGeo, lambertVC(), N);
    blades.frustumCulled = false;
    this.add(blades);
    this.addAnim((t) => {
      for (let i = 0; i < N; i++) {
        this.dummy.position.copy(hubs[i]);
        this.dummy.rotation.set(0, yaws[i], t * (0.9 + (i % 3) * 0.12) + i, 'YXZ');
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        blades.setMatrixAt(i, this.dummy.matrix);
      }
      blades.instanceMatrix.needsUpdate = true;
    });
    // radio mast: lattice tower of stacked frames + guy lines
    const [mx, mz] = polar(MAST.r, MAST.th);
    const my = winterTerrainHeight(mx, mz);
    const H = 2800;
    for (let k = 0; k < 14; k++) {
      const y0 = my + (k * H) / 14;
      const w = 90 - k * 4;
      for (const [dx, dz] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
        parts.push(paint(place(new THREE.BoxGeometry(8, H / 14 + 4, 8), mx + (dx * w) / 2, y0 + H / 28, mz + (dz * w) / 2), k % 2 === 0 ? 0xdc2626 : 0xf8fafc));
      }
      parts.push(paint(place(new THREE.BoxGeometry(w, 6, 6), mx, y0, mz - w / 2), 0xd1d5db));
      parts.push(paint(place(new THREE.BoxGeometry(6, 6, w), mx - w / 2, y0, mz), 0xd1d5db));
      beacon.push(mx, y0 + H / 14, mz);
    }
    const guy: number[] = [];
    for (let k = 0; k < 4; k++) {
      const a = (k * Math.PI) / 2 + 0.4;
      const gx = mx + Math.cos(a) * 1300;
      const gz = mz + Math.sin(a) * 1300;
      for (const f of [0.45, 0.8]) guy.push(mx, my + H * f, mz, gx, winterTerrainHeight(gx, gz), gz);
    }
    const gg = new THREE.BufferGeometry();
    gg.setAttribute('position', new THREE.Float32BufferAttribute(guy, 3));
    const guyLines = new THREE.LineSegments(gg, withHaze(new THREE.LineBasicMaterial({ color: 0x4b5563 })));
    guyLines.frustumCulled = false;
    this.add(guyLines);
    const mesh = new THREE.Mesh(merge(parts), lambertVC());
    mesh.frustumCulled = false;
    this.add(mesh);
    const bc = new Float32Array(beacon.length).map((_, i) => (i % 3 === 0 ? 1 : 0.08));
    this.addTwinkleLights(new Float32Array(beacon), bc, 90, 1, true);
  }

  // ----------------------------------------------------------------------------------------------
  // Mountain extras: avalanche fences, summit crosses, power line, cloud banks
  // ----------------------------------------------------------------------------------------------
  private buildMountainExtras(): void {
    const parts: THREE.BufferGeometry[] = [];
    const rnd = makeRng(5150);
    // avalanche fences: short rows on steep upper slopes
    let rows = 0;
    for (let attempt = 0; attempt < 4000 && rows < 70; attempt++) {
      const r = 16000 + rnd() * 4500;
      const th = rnd() * Math.PI * 2;
      const [x, z] = polar(r, th);
      const s = slopeAt(x, z);
      if (s < 0.3 || s > 0.6) continue;
      const h = winterTerrainHeight(x, z);
      if (h < 3500) continue;
      rows++;
      for (let k = -3; k <= 3; k++) {
        const tth = th + (k * 70) / r;
        const [fx, fz] = polar(r, tth);
        parts.push(paint(place(new THREE.BoxGeometry(80, 70, 8), fx, winterTerrainHeight(fx, fz) + 30, fz, -tth + Math.PI / 2, 1, 1, 1, 0.5), 0x5b4636));
      }
    }
    // summit crosses on the highest points found
    const peaks: Array<[number, number, number]> = [];
    for (let attempt = 0; attempt < 3000; attempt++) {
      const r = 18500 + rnd() * 4500;
      const th = rnd() * Math.PI * 2;
      const [x, z] = polar(r, th);
      peaks.push([winterTerrainHeight(x, z), x, z]);
    }
    peaks.sort((a, b) => b[0] - a[0]);
    const chosen: Array<[number, number, number]> = [];
    for (const p of peaks) {
      if (chosen.length >= 5) break;
      if (chosen.some((c) => Math.hypot(c[1] - p[1], c[2] - p[2]) < 5000)) continue;
      chosen.push(p);
    }
    for (const [h, x, z] of chosen) {
      parts.push(paint(place(new THREE.BoxGeometry(18, 260, 18), x, h + 120, z), 0x8b5a2b));
      parts.push(paint(place(new THREE.BoxGeometry(140, 18, 18), x, h + 190, z, Math.atan2(x, z)), 0x8b5a2b));
    }
    // power line marching down the valley side
    const pyl: THREE.Vector3[] = [];
    for (let k = 0; k < 12; k++) {
      const r = 9400 + k * 900;
      const th = 5.2 - k * 0.05;
      const [x, z] = polar(r, th);
      const y = winterTerrainHeight(x, z);
      pyl.push(new THREE.Vector3(x, y + 600, z));
      parts.push(paint(place(new THREE.CylinderGeometry(10, 40, 620, 4), x, y + 310, z), 0x9ca3af));
      parts.push(paint(place(new THREE.BoxGeometry(260, 12, 12), x, y + 600, z, -th), 0x9ca3af));
    }
    const wire: number[] = [];
    for (let k = 0; k < pyl.length - 1; k++) {
      for (const off of [-110, 0, 110]) {
        for (let s = 0; s < 1; s += 0.125) {
          const a = new THREE.Vector3().lerpVectors(pyl[k], pyl[k + 1], s);
          const b = new THREE.Vector3().lerpVectors(pyl[k], pyl[k + 1], s + 0.125);
          a.y -= Math.sin(s * Math.PI) * 60;
          b.y -= Math.sin((s + 0.125) * Math.PI) * 60;
          const th = 5.2 - k * 0.05;
          const ox = -Math.sin(th) * off;
          const oz = Math.cos(th) * off;
          wire.push(a.x + ox, a.y, a.z + oz, b.x + ox, b.y, b.z + oz);
        }
      }
    }
    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(wire, 3));
    const wires = new THREE.LineSegments(wg, withHaze(new THREE.LineBasicMaterial({ color: 0x374151 })));
    wires.frustumCulled = false;
    this.add(wires);
    const mesh = new THREE.Mesh(merge(parts), lambertVC());
    mesh.frustumCulled = false;
    this.add(mesh);

    // cloud banks drifting along the mountain faces
    const cloudTex = makeSoftTexture('cloud');
    const clouds: THREE.Sprite[] = [];
    for (let k = 0; k < 28; k++) {
      const mat = new THREE.SpriteMaterial({ map: cloudTex, transparent: true, depthWrite: false, opacity: 0.55 + rnd() * 0.3, fog: false });
      mat.color = CLOUD_TINT;
      const s = new THREE.Sprite(mat);
      const r = 15500 + rnd() * 6000;
      const th = rnd() * Math.PI * 2;
      s.userData = { r, th, sp: (rnd() - 0.5) * 0.004, y: 4200 + rnd() * 3200 };
      const w = 4500 + rnd() * 5000;
      s.scale.set(w, w * 0.32, 1);
      clouds.push(s);
      this.add(s);
    }
    this.addAnim((t) => {
      for (const s of clouds) {
        const th = s.userData.th + t * s.userData.sp;
        s.position.set(Math.cos(th) * s.userData.r, s.userData.y, Math.sin(th) * s.userData.r);
      }
    });
  }

  // ----------------------------------------------------------------------------------------------
  // Plaza below the stands (seen from high cameras and replays)
  // ----------------------------------------------------------------------------------------------
  private buildPlaza(): void {
    // the stands sit further out on this map, so the plaza ring moves out with them
    const plazaPolar = (r: number, th: number) => polar(r + 620, th);
    const parts: THREE.BufferGeometry[] = [];
    const rnd = makeRng(2026);
    const lamps: number[] = [];
    // lamp posts ring the stadium
    for (let k = 0; k < 44; k++) {
      const th = (k / 44) * Math.PI * 2;
      const [x, z] = plazaPolar(8350, th);
      parts.push(paint(place(new THREE.CylinderGeometry(6, 9, 420, 6), x, 190, z), 0x334155));
      parts.push(paint(place(new THREE.BoxGeometry(60, 14, 30), x, 402, z, -th), 0x1f2937));
      parts.push(paint(place(new THREE.BoxGeometry(64, 8, 34), x, 413, z, -th), 0xf4f8fc));
      lamps.push(x, 392, z);
    }
    this.addTwinkleLights(new Float32Array(lamps), new Float32Array(lamps.length).map((_, i) => [1, 0.86, 0.6][i % 3]), 70, 0.4);
    // parking lot of snow-covered cars
    const carCols = [0xb91c1c, 0x1d4ed8, 0x111827, 0xe5e7eb, 0x15803d, 0x92400e, 0x6b7280, 0xfbbf24];
    for (let k = 0; k < 84; k++) {
      const row = Math.floor(k / 14);
      const col = k % 14;
      const lot = row < 3 ? 2.45 : 5.55;
      const r = 8700 + (row % 3) * 230;
      const t2 = lot + (col - 7) * (240 / r);
      const [x, z] = plazaPolar(r, t2);
      const c = carCols[Math.floor(rnd() * carCols.length)];
      parts.push(paint(place(new THREE.BoxGeometry(80, 40, 170), x, 0, z, -t2), c));
      parts.push(paint(place(new THREE.BoxGeometry(70, 34, 90), x, 36, z, -t2), c));
      parts.push(paint(place(new THREE.BoxGeometry(74, 12, 96), x, 58, z, -t2), 0xf6f9fc));
      parts.push(paint(place(new THREE.BoxGeometry(84, 8, 60), x + Math.cos(t2) * 0, 24, z, -t2), 0xf6f9fc));
    }
    // snowmen
    const snowmen = (x: number, z: number, s: number, ry: number) => {
      const g = [
        paint(place(new THREE.SphereGeometry(40, 10, 8), 0, 34, 0), 0xf8fbff),
        paint(place(new THREE.SphereGeometry(29, 10, 8), 0, 92, 0), 0xf8fbff),
        paint(place(new THREE.SphereGeometry(20, 10, 8), 0, 136, 0), 0xf8fbff),
        paint(place(new THREE.ConeGeometry(4, 22, 6), 0, 136, -24, 0, 1, 1, 1, -Math.PI / 2), 0xf97316),
        paint(place(new THREE.CylinderGeometry(15, 15, 22, 10), 0, 162, 0), 0x111827),
        paint(place(new THREE.CylinderGeometry(22, 22, 3, 12), 0, 152, 0), 0x111827),
        paint(place(new THREE.TorusGeometry(19, 4, 5, 12), 0, 118, 0, 0, 1, 1, 1, Math.PI / 2), JACKETS[Math.floor(rnd() * JACKETS.length)]),
      ];
      for (const gg of g) parts.push(place(gg, x, -18, z, ry, s, s, s));
    };
    for (let k = 0; k < 26; k++) {
      const th = rnd() * Math.PI * 2;
      const [x, z] = plazaPolar(7950 + rnd() * 450, th);
      snowmen(x, z, 0.9 + rnd() * 0.4, -th + Math.PI / 2);
    }
    // a giant snowman mascot by the main gate
    {
      const [x, z] = plazaPolar(8500, 1.57);
      snowmen(x, z, 5.5, -1.57 + Math.PI / 2);
    }
    // giant Christmas tree in the plaza
    {
      const [x, z] = plazaPolar(8450, 4.71);
      this.addChristmasTree(x, -20, z, 1500);
    }
    // team flags on poles
    for (let k = 0; k < 16; k++) {
      const th = (k / 16) * Math.PI * 2 + 0.1;
      const [x, z] = plazaPolar(8150, th);
      parts.push(paint(place(new THREE.CylinderGeometry(4, 4, 600, 5), x, 280, z), 0xd1d5db));
      parts.push(paint(place(new THREE.BoxGeometry(4, 110, 170), x, 520, z + 0, -th), k % 2 === 0 ? 0x0ea5e9 : 0xf97316));
    }
    // sledding mound with sledders (animated)
    const [mx, mz] = plazaPolar(8800, 3.2);
    parts.push(paint(place(new THREE.SphereGeometry(600, 16, 8, 0, Math.PI * 2, 0, Math.PI / 2), mx, -30, mz, 0, 1, 0.42, 1), 0xf6f9fc));
    const mesh = new THREE.Mesh(merge(parts), lambertVC());
    mesh.frustumCulled = false;
    this.add(mesh);
    const sledGeo = merge([personGeo(1), paint(place(new THREE.BoxGeometry(40, 10, 90), 0, 4, 0), 0xdc2626)]);
    const NSL = 7;
    const sledders = figureMesh(sledGeo, NSL, JACKETS, 17);
    this.add(sledders, true);
    this.addAnim((t) => {
      for (let i = 0; i < NSL; i++) {
        const u = (t * 0.16 + i / NSL) % 1;
        const a = i * 0.9;
        const rr = u * 700;
        const x = mx + Math.cos(a) * rr;
        const z = mz + Math.sin(a) * rr;
        const y = -30 + Math.max(0, 1 - Math.pow(rr / 600, 2)) * 252;
        this.dummy.position.set(x, Math.max(-18, y) + 4, z);
        this.dummy.rotation.set(0, Math.atan2(-Math.cos(a), -Math.sin(a)), 0);
        this.dummy.scale.setScalar(u > 0.95 ? 0.0001 : 1);
        this.dummy.updateMatrix();
        sledders.setMatrixAt(i, this.dummy.matrix);
      }
      sledders.instanceMatrix.needsUpdate = true;
    }, true);
    // people strolling around the stadium
    const NP = 70;
    const people = figureMesh(personGeo(1), NP, JACKETS, 1234);
    this.add(people, true);
    this.addAnim((t) => {
      for (let i = 0; i < NP; i++) {
        const dir = i % 2 === 0 ? 1 : -1;
        const r = 7900 + (i % 7) * 70;
        const th = i * 0.61 + t * 0.006 * dir * (0.8 + (i % 3) * 0.2);
        const [x, z] = plazaPolar(r, th);
        this.dummy.position.set(x, -18 + Math.abs(Math.sin(t * 6 + i)) * 3, z);
        this.dummy.rotation.set(0, -th + (dir > 0 ? Math.PI : 0), 0);
        this.dummy.scale.setScalar(1);
        this.dummy.updateMatrix();
        people.setMatrixAt(i, this.dummy.matrix);
      }
      people.instanceMatrix.needsUpdate = true;
    }, true);
  }

  // ----------------------------------------------------------------------------------------------
  // Sky life: balloons, a plane with contrail, birds
  // ----------------------------------------------------------------------------------------------
  private buildSky(): void {
    // hot-air balloons
    const balloonCols = [
      [0xef4444, 0xfacc15],
      [0x2563eb, 0xf8fafc],
      [0x16a34a, 0xf97316],
    ];
    const balloons: THREE.Mesh[] = [];
    for (let k = 0; k < 3; k++) {
      const [a, b] = balloonCols[k];
      const env = paint(new THREE.SphereGeometry(260, 16, 12), 0xffffff, (x, _y, z, c) => {
        c.setHex(Math.floor(((Math.atan2(z, x) + Math.PI) / (Math.PI * 2)) * 12) % 2 === 0 ? a : b);
      });
      env.scale(1, 1.18, 1);
      const parts = [
        env,
        paint(place(new THREE.ConeGeometry(140, 200, 12, 1, true), 0, -330, 0, 0, 1, 1, 1, Math.PI), a),
        paint(place(new THREE.BoxGeometry(70, 50, 70), 0, -470, 0), 0x7c4a2b),
      ];
      const m = new THREE.Mesh(merge(parts), lambertVC());
      balloons.push(m);
      this.add(m, true);
    }
    this.addAnim((t) => {
      balloons.forEach((m, k) => {
        const th = t * 0.008 + k * 2.1;
        const r = 10500 + k * 1600;
        m.position.set(Math.cos(th) * r, 4600 + k * 700 + Math.sin(t * 0.2 + k) * 120, Math.sin(th) * r);
        m.rotation.y = t * 0.05 + k;
      });
    }, true);

    // plane with blinking lights and a fading contrail
    const plane = new THREE.Mesh(
      merge([
        paint(place(new THREE.CylinderGeometry(30, 22, 600, 8), 0, 0, 0, 0, 1, 1, 1, Math.PI / 2), 0xf1f5f9),
        paint(place(new THREE.BoxGeometry(640, 10, 110), 0, 0, 30), 0xe2e8f0),
        paint(place(new THREE.BoxGeometry(200, 8, 60), 0, 20, 270), 0xe2e8f0),
        paint(place(new THREE.BoxGeometry(8, 120, 70), 0, 70, 270), 0xdc2626),
      ]),
      lambertVC()
    );
    this.add(plane, true);
    const trailGeo = new THREE.PlaneGeometry(1, 1);
    trailGeo.translate(0, 0.5, 0);
    trailGeo.rotateX(Math.PI / 2);
    const trailMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }',
      fragmentShader: `
        varying vec2 vUv;
        void main() {
          float a = (1.0 - abs(vUv.x - 0.5) * 2.0) * smoothstep(0.0, 1.0, vUv.y) * 0.5;
          gl_FragColor = vec4(vec3(1.0), a);
        }`,
    });
    const trail = new THREE.Mesh(trailGeo, trailMat);
    this.add(trail, true);
    this.addAnim((t) => {
      const cyc = (t % 48) / 48;
      const along = -26000 + cyc * 52000;
      const off = 6000;
      const yaw = 0.7;
      const fx = Math.sin(yaw);
      const fz = Math.cos(yaw);
      plane.position.set(fx * along + fz * off, 10500, fz * along - fx * off);
      plane.rotation.set(0, yaw + Math.PI, 0);
      const len = Math.min(9000, cyc * 52000);
      trail.position.copy(plane.position).addScaledVector(new THREE.Vector3(fx, 0, fz), -len - 300);
      trail.rotation.set(0, yaw, 0);
      trail.scale.set(60, 1, len);
    }, true);

    // flock of birds flapping in a loose V
    const birdGeo = new THREE.BufferGeometry();
    birdGeo.setAttribute('position', new THREE.Float32BufferAttribute([-40, 12, 0, 0, 0, 10, 0, 0, -6, 40, 12, 0, 0, 0, 10, 0, 0, -6], 3));
    birdGeo.computeVertexNormals();
    const NB = 16;
    const birds = new THREE.InstancedMesh(birdGeo, withHaze(new THREE.MeshBasicMaterial({ color: 0x1f2937, side: THREE.DoubleSide })), NB);
    birds.frustumCulled = false;
    this.add(birds, true);
    this.addAnim((t) => {
      const th = t * 0.045;
      const cx = Math.cos(th) * 9200;
      const cz = Math.sin(th) * 9200;
      const heading = th + Math.PI / 2;
      for (let i = 0; i < NB; i++) {
        const row = Math.ceil(i / 2);
        const side = i % 2 === 0 ? 1 : -1;
        const back = row * 70;
        const lat = side * row * 60;
        const hx = Math.cos(heading);
        const hz = Math.sin(heading);
        this.dummy.position.set(cx - hx * back - hz * lat, 3300 + Math.sin(t + i) * 30, cz - hz * back + hx * lat);
        this.dummy.rotation.set(0, -heading + Math.PI / 2, 0);
        const flap = Math.sin(t * 7 + i * 0.7) * 1.2;
        this.dummy.scale.set(1, flap, 1);
        this.dummy.updateMatrix();
        birds.setMatrixAt(i, this.dummy.matrix);
      }
      birds.instanceMatrix.needsUpdate = true;
    }, true);
  }
}
