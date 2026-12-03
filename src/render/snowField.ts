import * as THREE from 'three';

/**
 * Snowy stadium pitch for the 'snow' map theme (original design).
 *
 * One flat master surface draws the whole floor procedurally: a painted, mowed grass pitch (stripes,
 * team zones, white lines) peeking through wind-swept snow drifts, with three material states
 * blended per pixel: powder snow (rough), exposed frozen turf, and glossy ice / carved tracks.
 *
 * Tyre tracks live in one persistent RG render target (TrackRT):
 *   R = carve depth (with a tread pattern), G = the raised snow rim pushed out to each side.
 * Every frame each tyre that touches the floor stamps a capsule from its previous contact to the
 * current one (so tracks never dot at supersonic speed); landings stamp one wider impact splat; a car
 * on its roof or side presses its body imprint in. Stamps blend with MAX so tracks only ever deepen.
 * Snow slowly refills by subtracting one 8-bit step from the whole target every so often.
 *
 * The master shader:
 *   snowAmount = saturate(macroSnow - carved * CARVE + rim * RIM_BOOST)
 *   height-based blend (contrast 0.18) between turf and snow detail heights,
 *   4-tap track normals from h = -R + 0.4 G combined with detail normals (UDN),
 *   wet darkened turf in ruts, icy-blue snow AO + Fresnel brighten, ice/track gloss (roughness 0.18),
 *   micro-glitter and floodlight glare on ice.
 * Close to the camera, six alpha-tested shells add grass blades that are flattened inside tracks and
 * frosted at the tips. Wheels kick up snow spray scaled by speed, slip and snow coverage.
 *
 * Everything is procedural (no image assets). three.js space: x = -RL x, y = up, z = -RL y.
 */
const HX = 4200;
const HZ = 6080;
const TRACK_W = 2048;
const TRACK_H = Math.round((TRACK_W * HZ) / HX);
const MAX_STAMPS = 256;
/** One 8-bit refill step every REFILL_INTERVAL seconds: tracks soften over a few minutes */
const REFILL_INTERVAL = 1.2;
const FLAKES = 7000;
const SHELLS = 6;
const SHELL_PATCH = 3400;
const SPRAY_MAX = 2200;
const MACRO_W = 320;
const MACRO_H = Math.round((MACRO_W * HZ) / HX);
const CARVE_STRENGTH = 1.3;
const RIM_BOOST = 0.5;
const TRACK_ICE_GLOSS = 0.55;
const BLEND_CONTRAST = 0.18;

// ---------------------------------------------------------------------------------------------
// CPU procedural bakers (run once, lazily, the first time the snow theme is shown)
// ---------------------------------------------------------------------------------------------
function hash2(x: number, y: number, s: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(s | 0, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967295;
}

/** Value noise, optionally periodic (period in lattice cells) so baked tiles wrap seamlessly. */
function vnoise(x: number, y: number, seed: number, period = 1 << 20): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const m = (a: number) => ((a % period) + period) % period;
  const x0 = m(xi);
  const x1 = m(xi + 1);
  const y0 = m(yi);
  const y1 = m(yi + 1);
  const a = hash2(x0, y0, seed);
  const b = hash2(x1, y0, seed);
  const c = hash2(x0, y1, seed);
  const d = hash2(x1, y1, seed);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

function fbm(x: number, y: number, seed: number, oct: number, period = 1 << 20): number {
  let s = 0;
  let amp = 0.5;
  let norm = 0;
  let p = period;
  for (let i = 0; i < oct; i++) {
    s += amp * vnoise(x, y, seed + i * 31, p);
    norm += amp;
    x *= 2;
    y *= 2;
    p *= 2;
    amp *= 0.5;
  }
  return s / norm;
}

function makeDataTex(data: Uint8Array, w: number, h: number, repeat: boolean): THREE.DataTexture {
  const t = new THREE.DataTexture(data as Uint8Array<ArrayBuffer>, w, h, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = repeat ? THREE.RepeatWrapping : THREE.ClampToEdgeWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  return t;
}

/** Grass tile (covers 128 uu): R brightness, G dry/yellow tips, B blade height, A clump occlusion. */
function bakeGrassTile(): THREE.DataTexture {
  const N = 256;
  const d = new Uint8Array(N * N * 4);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      // blades: jittered 3-px cells, each with its own height; clumps from low-frequency noise
      const cx = Math.floor(x / 3);
      const cy = Math.floor(y / 3);
      const cells = Math.floor(N / 3) + 1;
      const blade = hash2(cx % cells, cy % cells, 11);
      const fx = (x % 3) / 3 - 0.5 + (hash2(cx, cy, 12) - 0.5) * 0.4;
      const fy = (y % 3) / 3 - 0.5 + (hash2(cx, cy, 13) - 0.5) * 0.4;
      const tip = Math.max(0, 1 - Math.hypot(fx, fy) * 1.6);
      const clump = fbm(x / 32, y / 32, 21, 3, 8);
      const h = Math.min(1, blade * 0.55 * (0.4 + tip * 0.6) + clump * 0.55);
      const bright = fbm(x / 16, y / 16, 31, 3, 16) * 0.6 + blade * 0.4;
      const dry = Math.pow(fbm(x / 64, y / 64, 41, 2, 4), 2.2) * 1.4 * (0.5 + blade * 0.5);
      const o = (y * N + x) * 4;
      d[o] = Math.round(bright * 255);
      d[o + 1] = Math.round(Math.min(1, dry) * 255);
      d[o + 2] = Math.round(h * 255);
      d[o + 3] = Math.round((0.55 + clump * 0.45) * 255);
    }
  }
  return makeDataTex(d, N, N, true);
}

/** Snow tile (covers 256 uu): RG normal, B height (soft lumps + grain), A sparkle seed. */
function bakeSnowTile(): THREE.DataTexture {
  const N = 256;
  const hgt = new Float32Array(N * N);
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const lumps = fbm(x / 32, y / 32, 51, 4, 8);
      const wind = vnoise(x / 64 + y / 128, y / 16, 57, 4) * 0.25; // tiny wind ripples
      const grain = hash2(x, y, 61) * 0.06;
      hgt[y * N + x] = lumps * 0.72 + wind + grain;
    }
  }
  const d = new Uint8Array(N * N * 4);
  const at = (x: number, y: number) => hgt[((y + N) % N) * N + ((x + N) % N)];
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const gx = at(x + 1, y - 1) + 2 * at(x + 1, y) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x - 1, y) - at(x - 1, y + 1);
      const gy = at(x - 1, y + 1) + 2 * at(x, y + 1) + at(x + 1, y + 1) - at(x - 1, y - 1) - 2 * at(x, y - 1) - at(x + 1, y - 1);
      const k = 3.2;
      let nx = -gx * k;
      let ny = -gy * k;
      const len = Math.hypot(nx, ny, 1);
      nx /= len;
      ny /= len;
      const o = (y * N + x) * 4;
      d[o] = Math.round((nx * 0.5 + 0.5) * 255);
      d[o + 1] = Math.round((ny * 0.5 + 0.5) * 255);
      d[o + 2] = Math.round(Math.min(1, hgt[y * N + x]) * 255);
      d[o + 3] = Math.round(hash2(x >> 1, y >> 1, 71) * 255);
    }
  }
  return makeDataTex(d, N, N, true);
}

/**
 * Macro snow mask over the whole pitch: R = drift depth (wind-swept ridges, piles against the walls,
 * thinner where play wears it down), G = ice sheets, B = wear. Also returned as floats for CPU queries.
 */
function bakeMacroMask(): { tex: THREE.DataTexture; drift: Float32Array } {
  const d = new Uint8Array(MACRO_W * MACRO_H * 4);
  const drift = new Float32Array(MACRO_W * MACRO_H);
  const wa = 0.52; // wind direction (radians from +x)
  const cw = Math.cos(wa);
  const sw = Math.sin(wa);
  for (let j = 0; j < MACRO_H; j++) {
    for (let i = 0; i < MACRO_W; i++) {
      const wx = ((i + 0.5) / MACRO_W) * 2 * HX - HX;
      const wz = ((j + 0.5) / MACRO_H) * 2 * HZ - HZ;
      const u = wx * cw + wz * sw;
      const v = -wx * sw + wz * cw;
      // domain warp so drifts meander
      const warp = fbm(wx * 0.0004, wz * 0.0004, 81, 3) - 0.5;
      const dr = fbm(u * 0.00042 + warp * 1.6, v * 0.0019 + warp, 91, 4);
      const ridgeN = vnoise(u * 0.0007 + warp, v * 0.0042, 101);
      const ridge = 1 - Math.abs(ridgeN * 2 - 1);
      const ax = Math.abs(wx);
      const az = Math.abs(wz);
      const smooth = (e0: number, e1: number, x: number) => {
        const t = Math.max(0, Math.min(1, (x - e0) / (e1 - e0)));
        return t * t * (3 - 2 * t);
      };
      const pile = smooth(2800, 4096, ax) * 0.4 + smooth(3900, 5120, az) * 0.22 + smooth(6200, 8064, ax + az) * 0.3;
      const centre = Math.exp(-Math.pow(Math.hypot(wx, wz) / 950, 2));
      const mouths = Math.exp(-Math.pow(ax / 1150, 2) - Math.pow((5120 - az) / 950, 2));
      const lanes = Math.exp(-Math.pow((ax - 2050) / 520, 2)) * smooth(1200, 2800, az) * (1 - smooth(4200, 5000, az)) * 0.45;
      const wear = Math.min(1, centre * 0.75 + mouths * 0.85 + lanes);
      let r = 0.6 + (dr - 0.5) * 1.05 + Math.pow(ridge, 3) * 0.28 + pile - wear * 0.42;
      r = Math.max(0, Math.min(1, r));
      const iceN = fbm(wx * 0.0011 + 13, wz * 0.0011 - 7, 111, 3);
      const ice = smooth(0.6, 0.76, iceN) * (1 - pile) * 0.85 + wear * 0.18;
      const o = (j * MACRO_W + i) * 4;
      d[o] = Math.round(r * 255);
      d[o + 1] = Math.round(Math.min(1, ice) * 255);
      d[o + 2] = Math.round(wear * 255);
      d[o + 3] = 255;
      drift[j * MACRO_W + i] = r;
    }
  }
  const tex = makeDataTex(d, MACRO_W, MACRO_H, false);
  tex.minFilter = THREE.LinearFilter;
  tex.generateMipmaps = false;
  return { tex, drift };
}

// ---------------------------------------------------------------------------------------------
// Shared GLSL
// ---------------------------------------------------------------------------------------------
const NOISE_GLSL = /* glsl */ `
  float snowHash(vec2 p) {
    p = fract(p * vec2(123.34, 456.21));
    p += dot(p, p + 45.32);
    return fract(p.x * p.y);
  }
  float snowNoise(vec2 p) {
    vec2 i = floor(p);
    vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    float a = snowHash(i);
    float b = snowHash(i + vec2(1.0, 0.0));
    float c = snowHash(i + vec2(0.0, 1.0));
    float d = snowHash(i + vec2(1.0, 1.0));
    return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
  }
`;

/** Analytic painted pitch: mowed stripes, team zones and crisp anti-aliased white lines. */
const PITCH_GLSL = /* glsl */ `
  bool offPitch(vec2 w) {
    float ax = abs(w.x);
    float az = abs(w.y);
    bool inGoal = ax < 893.0 && az < 6000.0;
    return !inGoal && (az > 5120.0 || ax > 4096.0 || ax + az > 8064.0);
  }
  float boxEdge(float ax, float az, float hw, float z0) {
    float dSide = (az > z0 && az < 5120.0) ? abs(ax - hw) : length(vec2(ax - hw, az < z0 ? az - z0 : az - 5120.0));
    float dFront = ax < hw ? abs(az - z0) : length(vec2(ax - hw, az - z0));
    return min(dSide, dFront);
  }
  float pitchLineD(vec2 w) {
    float ax = abs(w.x);
    float az = abs(w.y);
    float oct = max(max(ax - 4030.0, az - 5060.0), (ax + az - 7980.0) * 0.70710678);
    float d = abs(oct);
    d = min(d, ax < 4030.0 ? abs(w.y) : 1e5);
    d = min(d, abs(length(w) - 1024.0));
    d = min(d, boxEdge(ax, az, 1600.0, 3840.0));
    d = min(d, boxEdge(ax, az, 893.0, 4560.0));
    d = min(d, az < 3840.0 ? abs(length(vec2(ax, az - 3840.0)) - 592.0) : 1e5);
    return d;
  }
  // rgb = paint colour, a = coverage
  vec4 pitchPaint(vec2 w, float aa) {
    float d = pitchLineD(w);
    float cov = 1.0 - smoothstep(22.0 - aa, 22.0 + aa, d);
    cov = max(cov, 1.0 - smoothstep(34.0 - aa, 34.0 + aa, length(w)));
    vec3 col = vec3(0.86, 0.9, 0.88);
    // team-coloured goal-line thresholds
    float gl = (abs(w.x) < 893.0) ? 1.0 - smoothstep(30.0 - aa, 30.0 + aa, abs(abs(w.y) - 5120.0)) : 0.0;
    if (gl > 0.0) {
      col = mix(col, w.y > 0.0 ? vec3(0.1, 0.45, 1.0) : vec3(1.0, 0.36, 0.06), gl);
      cov = max(cov, gl);
    }
    return vec4(col, cov);
  }
  vec3 pitchTurf(vec2 w) {
    float stripe = mod(floor(w.y / 512.0), 2.0);
    vec3 turf = mix(vec3(0.036, 0.105, 0.046), vec3(0.062, 0.158, 0.07), stripe);
    float lane = mod(floor((w.x + 4096.0) / 512.0), 2.0);
    turf *= 0.95 + lane * 0.08;
    float zone = smoothstep(3200.0, 5120.0, abs(w.y));
    vec3 team = w.y > 0.0 ? vec3(0.03, 0.09, 0.22) : vec3(0.2, 0.08, 0.025);
    turf = mix(turf, team, zone * 0.32);
    return turf;
  }
  // Snow coverage before the height blend (0 = bare turf, 1 = deep powder)
  float snowCoverage(vec4 macro, vec2 track, float paint) {
    float macroSnow = smoothstep(0.4, 0.74, macro.r - paint * 0.3);
    return clamp(macroSnow - track.r * ${CARVE_STRENGTH.toFixed(2)} + track.g * ${RIM_BOOST.toFixed(2)} * (1.0 - track.r), 0.0, 1.0);
  }
`;

interface PrevContact {
  x: number;
  z: number;
  seen: number;
  air: number;
}

export class SnowField {
  public readonly group = new THREE.Group();
  private enabled = false;
  private highQuality = true;
  private readonly track: THREE.WebGLRenderTarget;
  private readonly stampScene = new THREE.Scene();
  private readonly stampCam = new THREE.Camera();
  private readonly stampGeo: THREE.InstancedBufferGeometry;
  private readonly segAttr: THREE.InstancedBufferAttribute;
  private readonly paramAttr: THREE.InstancedBufferAttribute;
  private readonly fadeMesh: THREE.Mesh;
  private stampCount = 0;
  /** previous contact per key so stamps join up into continuous ribbons */
  private readonly prev = new Map<number, PrevContact>();
  private frame = 0;
  private refillT = 0;
  private lastDt = 1 / 60;
  private needsClear = true;
  private baked = false;
  private macroDrift: Float32Array | null = null;
  private readonly snowMat: THREE.MeshStandardMaterial;
  private readonly shellMat: THREE.MeshLambertMaterial;
  private readonly shellMesh: THREE.Mesh;
  private readonly flakeMat: THREE.ShaderMaterial;
  private readonly uniforms = {
    uTrack: { value: null as THREE.Texture | null },
    uMacro: { value: null as THREE.Texture | null },
    uGrassTex: { value: null as THREE.Texture | null },
    uSnowTex: { value: null as THREE.Texture | null },
    uHalf: { value: new THREE.Vector2(HX, HZ) },
    uTexel: { value: new THREE.Vector2(1 / TRACK_W, 1 / TRACK_H) },
    uSunDir: { value: new THREE.Vector3(-0.42, 0.72, -0.55).normalize() },
    uShellCam: { value: new THREE.Vector3() },
  };
  private readonly tmpColor = new THREE.Color();

  // Snow spray particles (CPU simulated, one Points draw)
  private readonly sprayGeo: THREE.BufferGeometry;
  private readonly sprayPos: Float32Array;
  private readonly sprayAge: Float32Array; // x: life01 (−1 = dead), y: size
  private readonly sprayVel: Float32Array;
  private readonly sprayLife: Float32Array;
  private sprayHead = 0;
  private readonly sprayMat: THREE.ShaderMaterial;
  private sprayCarry = new Map<number, number>();

  constructor() {
    this.group.name = 'snow-field';
    this.group.visible = false;

    this.track = new THREE.WebGLRenderTarget(TRACK_W, TRACK_H, {
      format: THREE.RGFormat,
      type: THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.uniforms.uTrack.value = this.track.texture;

    // ---- Stamp pass: instanced capsules drawn straight into TrackRT clip space ----
    this.stampGeo = new THREE.InstancedBufferGeometry();
    this.stampGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    this.stampGeo.setIndex([0, 1, 2, 0, 2, 3]);
    this.segAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4);
    this.paramAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4);
    this.segAttr.setUsage(THREE.DynamicDrawUsage);
    this.paramAttr.setUsage(THREE.DynamicDrawUsage);
    this.stampGeo.setAttribute('aSeg', this.segAttr);
    this.stampGeo.setAttribute('aParam', this.paramAttr);
    this.stampGeo.instanceCount = 0;
    const stampMat = new THREE.ShaderMaterial({
      uniforms: { uHalf: this.uniforms.uHalf },
      vertexShader: /* glsl */ `
        attribute vec4 aSeg;   // x0, z0, x1, z1 (world)
        attribute vec4 aParam; // half-width, carve strength, rim strength, tread amount
        uniform vec2 uHalf;
        varying vec2 vW;
        varying vec4 vSeg;
        varying vec4 vParam;
        void main() {
          vec2 p0 = aSeg.xy;
          vec2 p1 = aSeg.zw;
          vec2 d = p1 - p0;
          float l = length(d);
          vec2 dir = l > 0.001 ? d / l : vec2(1.0, 0.0);
          vec2 nrm = vec2(-dir.y, dir.x);
          float r = aParam.x * 1.6; // room for the rim
          vec2 w = (position.x < 0.0 ? p0 - dir * r : p1 + dir * r) + nrm * position.y * r;
          vW = w;
          vSeg = aSeg;
          vParam = aParam;
          gl_Position = vec4(w / uHalf, 0.0, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        varying vec2 vW;
        varying vec4 vSeg;
        varying vec4 vParam;
        ${NOISE_GLSL}
        void main() {
          vec2 a = vSeg.xy;
          vec2 b = vSeg.zw;
          vec2 ab = b - a;
          float l2 = dot(ab, ab);
          float t = clamp(dot(vW - a, ab) / max(l2, 1e-4), 0.0, 1.0);
          vec2 closest = a + ab * t;
          float d = length(vW - closest);
          // organic, slightly ragged edges
          float n = snowNoise(vW * 0.09) * 0.6 + snowNoise(vW * 0.31) * 0.4;
          float r = vParam.x * (0.92 + n * 0.16);
          float u = d / r;
          // tread: world-anchored chevrons along the travel direction so ribbons stay continuous
          vec2 dir = l2 > 1e-4 ? ab * inversesqrt(l2) : vec2(1.0, 0.0);
          vec2 nrm = vec2(-dir.y, dir.x);
          float along = dot(vW, dir);
          float across = dot(vW - closest, nrm);
          float lug = step(0.5, fract((along + abs(across) * 0.7) / 15.0));
          float tread = mix(1.0, mix(0.8, 1.0, lug), vParam.w * (1.0 - smoothstep(0.55, 0.85, u)));
          float core = (1.0 - smoothstep(0.62, 0.98, u)) * vParam.y * tread;
          // berm of pushed snow just outside the cut, chunky
          float rim = exp(-pow((u - 1.2) / 0.2, 2.0)) * vParam.z * (0.55 + 0.45 * snowNoise(vW * 0.17 + 9.0));
          gl_FragColor = vec4(core, rim, 0.0, 1.0);
        }
      `,
      blending: THREE.CustomBlending,
      blendEquation: THREE.MaxEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneFactor,
      depthTest: false,
      depthWrite: false,
    });
    const stampMesh = new THREE.Mesh(this.stampGeo, stampMat);
    stampMesh.frustumCulled = false;
    this.stampScene.add(stampMesh);

    // ---- Refill pass: subtract one 8-bit step from the whole target ----
    const fadeGeo = new THREE.BufferGeometry();
    fadeGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.fadeMesh = new THREE.Mesh(
      fadeGeo,
      new THREE.ShaderMaterial({
        vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
        fragmentShader: 'void main() { gl_FragColor = vec4(1.0 / 255.0); }',
        blending: THREE.CustomBlending,
        blendEquation: THREE.ReverseSubtractEquation,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneFactor,
        depthTest: false,
        depthWrite: false,
      })
    );
    this.fadeMesh.frustumCulled = false;

    // ---- Master pitch surface ----
    this.snowMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      roughness: 0.78,
      metalness: 0,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -6,
    });
    this.snowMat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vSnowW;')
        .replace('#include <project_vertex>', '#include <project_vertex>\nvSnowW = (modelMatrix * vec4(transformed, 1.0)).xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vSnowW;
          uniform sampler2D uTrack;
          uniform sampler2D uMacro;
          uniform sampler2D uGrassTex;
          uniform sampler2D uSnowTex;
          uniform vec2 uHalf;
          uniform vec2 uTexel;
          uniform vec3 uSunDir;
          ${NOISE_GLSL}
          ${PITCH_GLSL}
          float gSnowW = 1.0;
          float gIce = 0.0;
          float gCarved = 0.0;
          float gRough = 0.78;
          vec3 gNrmW = vec3(0.0, 1.0, 0.0);
          float trackH(vec2 uv) {
            vec2 t = texture2D(uTrack, uv).rg;
            return -t.r + t.g * 0.4;
          }`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          {
            vec2 w = vSnowW.xz;
            if (offPitch(w)) discard;
            vec2 suv = w / (2.0 * uHalf) + 0.5;
            float aa = max(fwidth(w.x), fwidth(w.y)) * 0.8 + 1.0;
            // domain-warped lookup hides the bilinear staircase of the low-res drift mask
            vec2 warp = vec2(snowNoise(w * 0.017), snowNoise(w * 0.017 + 9.1)) - 0.5;
            warp += (vec2(snowNoise(w * 0.061 + 3.3), snowNoise(w * 0.061 + 7.7)) - 0.5) * 0.4;
            vec4 macro = texture2D(uMacro, suv + warp * (70.0 / (2.0 * uHalf)));
            vec2 trk = texture2D(uTrack, suv).rg;
            vec4 paint = pitchPaint(w, aa);
            vec4 gt = texture2D(uGrassTex, w / 128.0);
            vec4 st = texture2D(uSnowTex, w / 256.0);
            vec4 st2 = texture2D(uSnowTex, w / 1130.0 + vec2(0.37, 0.61));
            float snowAmount = snowCoverage(macro, trk, paint.a);
            float snowH = st.b * 0.55 + st2.b * 0.45;

            // height-based blend between the turf blades and the snow surface
            // organic, crisp drift edges: mid-frequency breakup on top of the macro mask
            float edgeN = (snowNoise(w * 0.021) - 0.5) * 0.3 + (snowNoise(w * 0.083) - 0.5) * 0.14;
            float hb = snowAmount + edgeN * (1.0 - trk.r) + (snowH - 0.5) * 0.36 - (gt.b - 0.5) * 0.26 * (1.0 - snowAmount);
            gSnowW = smoothstep(0.5 - ${BLEND_CONTRAST.toFixed(2)}, 0.5 + ${BLEND_CONTRAST.toFixed(2)}, hb);
            gCarved = trk.r;

            // --- turf: mowed stripes, zones, lines, blade colour, frost and wet ruts ---
            vec3 turf = pitchTurf(w);
            turf *= 0.78 + gt.r * 0.44;
            turf = mix(turf, turf * vec3(1.6, 1.35, 0.7), gt.g * 0.35);
            turf *= mix(0.72, 1.0, gt.a);
            turf = mix(turf, paint.rgb * (0.82 + gt.r * 0.18), paint.a);
            float frost = smoothstep(0.05, 0.45, snowAmount) * (1.0 - gSnowW) + macro.g * 0.25;
            turf = mix(turf, vec3(0.42, 0.5, 0.55), clamp(frost, 0.0, 1.0) * 0.45 * (1.0 - trk.r));
            turf *= mix(vec3(1.0), vec3(0.88, 0.95, 1.05) * 0.58, trk.r);

            // --- snow: powder drifts, packed track walls, icy-blue occlusion ---
            float driftLight = smoothstep(0.25, 1.0, macro.r);
            // drift undulation: broad soft shading so the snowfield never reads as flat white
            float undul = snowNoise(w * 0.0035 + vec2(3.0, 7.0)) * 0.6 + snowNoise(w * 0.011) * 0.4;
            vec3 powder = mix(vec3(0.66, 0.73, 0.84), vec3(0.88, 0.9, 0.94), driftLight * 0.35 + snowH * 0.35 + undul * 0.3);
            float packedAmt = smoothstep(0.08, 0.55, trk.r) * (1.0 - smoothstep(0.75, 1.0, trk.r));
            vec3 packedCol = vec3(0.70, 0.77, 0.87);
            vec3 snowCol = mix(powder, packedCol, packedAmt);
            snowCol = mix(snowCol, vec3(0.99, 1.0, 1.0), clamp(trk.g * 1.4, 0.0, 1.0) * (1.0 - trk.r) * 0.6);
            float ao = clamp(1.0 - trk.r * 0.6 - (1.0 - snowH) * 0.18 - macro.b * 0.12, 0.0, 1.0);
            snowCol *= mix(vec3(0.68, 0.79, 0.92), vec3(1.0), ao);

            // --- ice sheets and glossy carved tracks ---
            gIce = clamp(macro.g + trk.r * ${TRACK_ICE_GLOSS.toFixed(2)}, 0.0, 1.0);
            snowCol = mix(snowCol, snowCol * vec3(0.8, 0.88, 0.98), macro.g * 0.55);

            // --- normals: 4-tap track Sobel (h = -R + 0.4 G) combined with detail normals (UDN) ---
            vec2 o = uTexel * 1.6;
            float hl = trackH(suv - vec2(o.x, 0.0));
            float hr = trackH(suv + vec2(o.x, 0.0));
            float hd = trackH(suv - vec2(0.0, o.y));
            float hu = trackH(suv + vec2(0.0, o.y));
            float relief = 3.6 * max(smoothstep(0.26, 0.6, macro.r), 0.25);
            vec2 tg = vec2(hr - hl, hu - hd) * relief;
            vec2 snowN = (st.rg * 2.0 - 1.0) * 0.55 + (st2.rg * 2.0 - 1.0) * 0.45;
            float gx = texture2D(uGrassTex, w / 128.0 + vec2(1.0 / 256.0, 0.0)).b - gt.b;
            float gz = texture2D(uGrassTex, w / 128.0 + vec2(0.0, 1.0 / 256.0)).b - gt.b;
            vec2 detail = mix(vec2(-gx, -gz) * 1.4 * (1.0 - trk.r * 0.8), snowN * 0.45, gSnowW);
            gNrmW = normalize(vec3(-tg.x + detail.x, 1.0, -tg.y + detail.y));

            vec3 col = mix(turf, snowCol, gSnowW);
            // snow Fresnel brighten (grazing angles read as soft white sheen)
            vec3 V = normalize(cameraPosition - vSnowW);
            float ndv = clamp(dot(gNrmW, V), 0.0, 1.0);
            col += pow(1.0 - ndv, 3.0) * 0.22 * gSnowW * vec3(0.85, 0.92, 1.0);
            diffuseColor.rgb *= col;

            gRough = mix(mix(0.65, 0.78, gSnowW), 0.18, gIce);
          }`
        )
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\nroughnessFactor = gRough;')
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          normal = normalize((viewMatrix * vec4(gNrmW, 0.0)).xyz);`
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          {
            vec2 w = vSnowW.xz;
            vec3 V = normalize(cameraPosition - vSnowW);
            float dist = length(cameraPosition - vSnowW);
            // micro-glitter: sparse ice crystals, each with its own facet, flash toward the sun
            vec2 cell = floor(w * 0.45);
            float h = snowHash(cell);
            if (h > 0.9) {
              vec2 f = fract(w * 0.45) - 0.5;
              float dotMask = 1.0 - smoothstep(0.04, 0.2, length(f));
              vec3 facet = normalize(vec3(snowHash(cell + 3.1) - 0.5, 1.3, snowHash(cell + 7.7) - 0.5));
              vec3 H = normalize(uSunDir + V);
              float g = pow(max(dot(facet, H), 0.0), 64.0);
              float fade = 1.0 - smoothstep(1500.0, 4800.0, dist);
              totalEmissiveRadiance += vec3(0.86, 0.93, 1.0) * dotMask * g * 2.6 * fade * gSnowW * (1.0 - gIce * 0.5);
            }
            // floodlight glare reflected in ice and glossy tracks
            vec3 R = reflect(-V, gNrmW);
            float spec = 0.0;
            float pw = mix(60.0, 700.0, gIce);
            spec += pow(max(dot(R, normalize(vec3(3900.0, 2900.0, 5700.0) - vSnowW)), 0.0), pw);
            spec += pow(max(dot(R, normalize(vec3(-3900.0, 2900.0, 5700.0) - vSnowW)), 0.0), pw);
            spec += pow(max(dot(R, normalize(vec3(3900.0, 2900.0, -5700.0) - vSnowW)), 0.0), pw);
            spec += pow(max(dot(R, normalize(vec3(-3900.0, 2900.0, -5700.0) - vSnowW)), 0.0), pw);
            totalEmissiveRadiance += vec3(1.0, 0.96, 0.88) * spec * gIce * 1.4;
          }`
        );
    };
    const snowGeo = new THREE.PlaneGeometry(HX * 2, HZ * 2, 1, 1);
    snowGeo.rotateX(-Math.PI / 2);
    const snow = new THREE.Mesh(snowGeo, this.snowMat);
    snow.position.y = 0.6;
    snow.receiveShadow = true;
    snow.renderOrder = -1;
    this.group.add(snow);

    // ---- Grass shells (camera-following patch, alpha-tested blades) ----
    const sp = new Float32Array(SHELLS * 4 * 3);
    const sl = new Float32Array(SHELLS * 4);
    const sIdx: number[] = [];
    for (let k = 0; k < SHELLS; k++) {
      const y = (k + 1) * 1.5;
      const verts = [-0.5, y, -0.5, 0.5, y, -0.5, 0.5, y, 0.5, -0.5, y, 0.5];
      for (let v = 0; v < 4; v++) {
        sp[(k * 4 + v) * 3] = verts[v * 3] * SHELL_PATCH;
        sp[(k * 4 + v) * 3 + 1] = verts[v * 3 + 1];
        sp[(k * 4 + v) * 3 + 2] = verts[v * 3 + 2] * SHELL_PATCH;
        sl[k * 4 + v] = (k + 1) / SHELLS;
      }
      const b = k * 4;
      sIdx.push(b, b + 2, b + 1, b, b + 3, b + 2);
    }
    const shellGeo = new THREE.BufferGeometry();
    shellGeo.setAttribute('position', new THREE.BufferAttribute(sp, 3));
    shellGeo.setAttribute('aShell', new THREE.BufferAttribute(sl, 1));
    shellGeo.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(SHELLS * 4 * 3).map((_, i) => (i % 3 === 1 ? 1 : 0)), 3));
    shellGeo.setIndex(sIdx);
    this.shellMat = new THREE.MeshLambertMaterial({ color: 0xffffff, side: THREE.DoubleSide });
    this.shellMat.onBeforeCompile = (shader) => {
      Object.assign(shader.uniforms, this.uniforms);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float aShell;\nvarying float vShell;\nvarying vec3 vSnowW;')
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\nvShell = aShell;\nvSnowW = (modelMatrix * vec4(transformed, 1.0)).xyz;'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying float vShell;
          varying vec3 vSnowW;
          uniform sampler2D uTrack;
          uniform sampler2D uMacro;
          uniform sampler2D uGrassTex;
          uniform sampler2D uSnowTex;
          uniform vec2 uHalf;
          uniform vec3 uShellCam;
          ${NOISE_GLSL}
          ${PITCH_GLSL}`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          {
            vec2 w = vSnowW.xz;
            float dist = length(uShellCam.xz - w);
            if (dist > ${(SHELL_PATCH * 0.5 - 60).toFixed(1)}) discard;
            if (offPitch(w)) discard;
            vec2 suv = w / (2.0 * uHalf) + 0.5;
            // domain-warped lookup hides the bilinear staircase of the low-res drift mask
            vec2 warp = vec2(snowNoise(w * 0.017), snowNoise(w * 0.017 + 9.1)) - 0.5;
            warp += (vec2(snowNoise(w * 0.061 + 3.3), snowNoise(w * 0.061 + 7.7)) - 0.5) * 0.4;
            vec4 macro = texture2D(uMacro, suv + warp * (70.0 / (2.0 * uHalf)));
            vec2 trk = texture2D(uTrack, suv).rg;
            // tracks flatten the blades
            if (trk.r > 0.32) discard;
            float aa = max(fwidth(w.x), fwidth(w.y)) + 1.0;
            vec4 paint = pitchPaint(w, aa);
            float snowAmount = snowCoverage(macro, trk, paint.a);
            if (snowAmount > 0.62) discard;
            vec4 gt = texture2D(uGrassTex, w / 64.0);
            // blades thin out with distance and where snow lies, so the shells fade into the base turf
            float fadeOut = smoothstep(${(SHELL_PATCH * 0.2).toFixed(1)}, ${(SHELL_PATCH * 0.5 - 80).toFixed(1)}, dist);
            float need = vShell + snowAmount * 0.9 + fadeOut * 0.9 - 0.08;
            if (gt.b < need) discard;
            vec3 turf = pitchTurf(w);
            turf *= 0.78 + gt.r * 0.44;
            turf = mix(turf, turf * vec3(1.6, 1.35, 0.7), gt.g * 0.35);
            turf = mix(turf, paint.rgb * 0.9, paint.a);
            // darker near the ground, frosted crystals on the tips
            turf *= mix(0.55, 1.08, vShell);
            float frostTip = smoothstep(0.45, 1.0, vShell) * (0.45 + snowAmount * 0.9 + macro.g * 0.3);
            turf = mix(turf, vec3(0.72, 0.8, 0.88), clamp(frostTip, 0.0, 0.85));
            diffuseColor.rgb *= turf;
          }`
        );
    };
    this.shellMesh = new THREE.Mesh(shellGeo, this.shellMat);
    this.shellMesh.frustumCulled = false;
    this.shellMesh.renderOrder = 0;
    this.shellMesh.position.y = 0.6;
    this.group.add(this.shellMesh);

    // ---- Wheel snow spray ----
    this.sprayPos = new Float32Array(SPRAY_MAX * 3);
    this.sprayVel = new Float32Array(SPRAY_MAX * 3);
    this.sprayAge = new Float32Array(SPRAY_MAX * 2);
    this.sprayLife = new Float32Array(SPRAY_MAX);
    for (let i = 0; i < SPRAY_MAX; i++) {
      this.sprayAge[i * 2] = -1;
      this.sprayPos[i * 3 + 1] = -9999;
    }
    this.sprayGeo = new THREE.BufferGeometry();
    this.sprayGeo.setAttribute('position', new THREE.BufferAttribute(this.sprayPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.sprayGeo.setAttribute('aAge', new THREE.BufferAttribute(this.sprayAge, 2).setUsage(THREE.DynamicDrawUsage));
    this.sprayMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: { uPixel: { value: 1 }, uSunDir: this.uniforms.uSunDir },
      vertexShader: /* glsl */ `
        attribute vec2 aAge;
        uniform float uPixel;
        varying float vA;
        varying float vSeed;
        void main() {
          vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_Position = projectionMatrix * mv;
          float life = aAge.x;
          float size = aAge.y * (0.6 + life * 1.6);
          gl_PointSize = life < 0.0 ? 0.0 : clamp(size * uPixel * 700.0 / -mv.z, 1.0, 90.0);
          vA = life < 0.0 ? 0.0 : (1.0 - life) * smoothstep(0.0, 0.08, life) * 0.75;
          vSeed = fract(position.x * 0.013 + position.z * 0.007);
        }
      `,
      fragmentShader: /* glsl */ `
        varying float vA;
        varying float vSeed;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          float a = (1.0 - smoothstep(0.12, 0.5, d)) * vA;
          if (a < 0.01) discard;
          // lit from above: soft blue-grey underside
          float shade = 0.82 + 0.18 * (0.5 - c.y);
          gl_FragColor = vec4(vec3(0.93, 0.96, 1.0) * shade * (0.94 + vSeed * 0.06), a);
        }
      `,
    });
    const spray = new THREE.Points(this.sprayGeo, this.sprayMat);
    spray.frustumCulled = false;
    spray.renderOrder = 4;
    this.group.add(spray);

    // ---- Falling snow around the camera ----
    const fGeo = new THREE.BufferGeometry();
    const pos = new Float32Array(FLAKES * 3);
    const seed = new Float32Array(FLAKES);
    for (let i = 0; i < FLAKES; i++) {
      pos[i * 3] = Math.random() * 7000;
      pos[i * 3 + 1] = Math.random() * 3200;
      pos[i * 3 + 2] = Math.random() * 7000;
      seed[i] = Math.random();
    }
    fGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    fGeo.setAttribute('aSeed', new THREE.BufferAttribute(seed, 1));
    this.flakeMat = new THREE.ShaderMaterial({
      transparent: true,
      depthWrite: false,
      uniforms: {
        uTime: { value: 0 },
        uCam: { value: new THREE.Vector3() },
        uPixel: { value: 1 },
        uColor: { value: new THREE.Color(0xffffff) },
      },
      vertexShader: /* glsl */ `
        attribute float aSeed;
        uniform float uTime;
        uniform vec3 uCam;
        uniform float uPixel;
        varying float vA;
        void main() {
          vec3 box = vec3(7000.0, 3200.0, 7000.0);
          float fall = 120.0 + aSeed * 140.0;
          vec3 p = position;
          p.y -= uTime * fall;
          p.x += sin(uTime * (0.4 + aSeed * 0.5) + aSeed * 40.0) * 90.0 + uTime * 35.0;
          p.z += cos(uTime * (0.3 + aSeed * 0.4) + aSeed * 23.0) * 70.0;
          vec3 origin = uCam - box * 0.5;
          origin.y = max(uCam.y - 1200.0, -200.0);
          p = mod(p - origin, box) + origin;
          vec4 mv = modelViewMatrix * vec4(p, 1.0);
          gl_Position = projectionMatrix * mv;
          float size = (5.0 + aSeed * 7.0) * uPixel;
          gl_PointSize = clamp(size * 600.0 / -mv.z, 1.0, 26.0);
          vA = (0.55 + aSeed * 0.45) * (1.0 - smoothstep(2600.0, 3400.0, -mv.z)) * step(0.0, p.y);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform vec3 uColor;
        varying float vA;
        void main() {
          vec2 c = gl_PointCoord - 0.5;
          float d = length(c);
          float a = (1.0 - smoothstep(0.18, 0.5, d)) * vA;
          if (a < 0.01) discard;
          gl_FragColor = vec4(uColor, a);
        }
      `,
    });
    const flakes = new THREE.Points(fGeo, this.flakeMat);
    flakes.frustumCulled = false;
    flakes.renderOrder = 5;
    this.group.add(flakes);
  }

  get active(): boolean {
    return this.enabled;
  }

  private bake(): void {
    if (this.baked) return;
    this.baked = true;
    const macro = bakeMacroMask();
    this.macroDrift = macro.drift;
    this.uniforms.uMacro.value = macro.tex;
    this.uniforms.uGrassTex.value = bakeGrassTile();
    this.uniforms.uSnowTex.value = bakeSnowTile();
  }

  setEnabled(on: boolean): void {
    if (on) this.bake();
    if (on && !this.enabled) this.needsClear = true;
    this.enabled = on;
    this.group.visible = on;
    if (!on) this.prev.clear();
  }

  /** Performance mode drops the grass shells and thins the spray. */
  setQuality(high: boolean): void {
    this.highQuality = high;
    this.shellMesh.visible = high;
  }

  /** Light direction used for glitter and spray shading (world space, pointing at the sun). */
  setSunDirection(dir: THREE.Vector3): void {
    this.uniforms.uSunDir.value.copy(dir).normalize();
  }

  /** Wipe all tracks (new match / map switch). */
  clearTracks(): void {
    this.needsClear = true;
    this.prev.clear();
  }

  /** Snow depth from the baked drift mask at a world position (0 = bare turf, 1 = deep). */
  coverageAt(x: number, z: number): number {
    if (!this.macroDrift) return 0;
    const i = Math.max(0, Math.min(MACRO_W - 1, Math.floor(((x + HX) / (2 * HX)) * MACRO_W)));
    const j = Math.max(0, Math.min(MACRO_H - 1, Math.floor(((z + HZ) / (2 * HZ)) * MACRO_H)));
    const r = this.macroDrift[j * MACRO_W + i];
    const t = Math.max(0, Math.min(1, (r - 0.4) / 0.34));
    return t * t * (3 - 2 * t);
  }

  private pushStamp(x0: number, z0: number, x1: number, z1: number, halfWidth: number, carve: number, rim: number, tread: number): void {
    if (this.stampCount >= MAX_STAMPS) return;
    const i = this.stampCount++;
    this.segAttr.setXYZW(i, x0, z0, x1, z1);
    this.paramAttr.setXYZW(i, halfWidth, carve, rim, tread);
  }

  /**
   * Record one contact this frame. `key` identifies the wheel (or ball) so consecutive frames join up
   * into a ribbon. y is the contact height: only contacts on (or pressed into) the floor leave a track.
   * slip01 (sideways sliding) deepens, widens and raises the rim, as a drift does.
   */
  stamp(key: number, x: number, y: number, z: number, radius: number, strength = 1, slip01 = 0, tread = 1): void {
    if (!this.enabled) return;
    let p = this.prev.get(key);
    if (y > 9) {
      if (p) {
        p.seen = -1;
        p.air++;
      }
      return;
    }
    const slip = Math.max(0, Math.min(1, slip01));
    const carve = Math.min(1, strength * (0.66 + slip * 0.34) + (tread > 0 ? 0 : 0.1));
    const width = radius * (1 + slip * 0.32);
    const rim = 0.55 + slip * 0.45;
    let x0 = x;
    let z0 = z;
    if (p && p.seen === this.frame - 1) {
      const jump = Math.hypot(x - p.x, z - p.z);
      if (jump < 400) {
        x0 = p.x;
        z0 = p.z;
        this.emitSpray(key, x, y, z, x - p.x, z - p.z, slip, tread > 0);
      }
    } else if (p && p.seen === -1 && p.air > 8 && tread > 0) {
      // landing: one wider impact splat with a strong berm
      const impact = Math.min(1, 0.55 + p.air / 90);
      this.pushStamp(x, z, x, z, radius * (1.2 + impact * 0.35), Math.min(1, carve + 0.25 * impact), 1, 0);
      this.burstSpray(x, y, z, 10 + Math.round(impact * 18));
    }
    this.pushStamp(x0, z0, x, z, width, carve, rim, tread);
    if (!p) {
      p = { x, z, seen: this.frame, air: 0 };
      this.prev.set(key, p);
    } else {
      p.x = x;
      p.z = z;
      p.seen = this.frame;
      p.air = 0;
    }
  }

  /** Stamp a packed buffer of (x, y, z, width) contacts written by CarRenderer.getWheelContacts. */
  stampBuffer(baseKey: number, buf: Float32Array, count: number, slip01 = 0): void {
    const strength = 0.62 + slip01 * 0.38;
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      this.stamp(baseKey + i, buf[o], buf[o + 1], buf[o + 2], buf[o + 3], strength, slip01, 1);
    }
  }

  /** A car body lying on the snow (turtling, on its side): press its footprint in as a capsule. */
  stampBody(x0: number, z0: number, x1: number, z1: number, halfWidth: number, strength: number): void {
    if (!this.enabled) return;
    this.pushStamp(x0, z0, x1, z1, halfWidth, Math.min(1, strength), 0.85, 0);
  }

  private spawnSpray(x: number, y: number, z: number, vx: number, vy: number, vz: number, life: number, size: number): void {
    const i = this.sprayHead;
    this.sprayHead = (this.sprayHead + 1) % SPRAY_MAX;
    this.sprayPos[i * 3] = x;
    this.sprayPos[i * 3 + 1] = y;
    this.sprayPos[i * 3 + 2] = z;
    this.sprayVel[i * 3] = vx;
    this.sprayVel[i * 3 + 1] = vy;
    this.sprayVel[i * 3 + 2] = vz;
    this.sprayAge[i * 2] = 0;
    this.sprayAge[i * 2 + 1] = size;
    this.sprayLife[i] = life;
  }

  /** Spray behind a rolling tyre: rate scales with speed, slip and how much snow lies there. */
  private emitSpray(key: number, x: number, y: number, z: number, dx: number, dz: number, slip: number, isTyre: boolean): void {
    if (!isTyre) return;
    const dt = Math.max(1 / 240, this.lastDt);
    const speed = Math.hypot(dx, dz) / dt;
    if (speed < 250) return;
    const cover = this.coverageAt(x, z);
    if (cover < 0.05) return;
    const rate = (speed / 2300) * (0.35 + slip * 1.9) * cover * (this.highQuality ? 70 : 30);
    let carry = (this.sprayCarry.get(key) ?? 0) + rate * dt;
    const n = Math.floor(carry);
    carry -= n;
    this.sprayCarry.set(key, carry);
    if (n <= 0) return;
    const inv = 1 / Math.max(1e-3, Math.hypot(dx, dz));
    const fx = dx * inv;
    const fz = dz * inv;
    for (let k = 0; k < n; k++) {
      const side = (Math.random() - 0.5) * 2;
      const back = 0.15 + Math.random() * 0.3;
      const up = 140 + Math.random() * 320 * (0.5 + slip);
      const lat = side * (90 + slip * 260);
      this.spawnSpray(
        x + (Math.random() - 0.5) * 12,
        y + 4 + Math.random() * 6,
        z + (Math.random() - 0.5) * 12,
        fx * speed * back - fz * lat,
        up,
        fz * speed * back + fx * lat,
        0.55 + Math.random() * 0.6,
        7 + Math.random() * 9 + slip * 6
      );
    }
  }

  private burstSpray(x: number, y: number, z: number, n: number): void {
    if (this.coverageAt(x, z) < 0.05) return;
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2;
      const s = 120 + Math.random() * 260;
      this.spawnSpray(x, y + 4, z, Math.cos(a) * s, 160 + Math.random() * 280, Math.sin(a) * s, 0.6 + Math.random() * 0.5, 9 + Math.random() * 10);
    }
  }

  private updateSpray(dt: number): void {
    const drag = Math.exp(-dt * 2.2);
    for (let i = 0; i < SPRAY_MAX; i++) {
      let age = this.sprayAge[i * 2];
      if (age < 0) continue;
      age += dt / this.sprayLife[i];
      if (age >= 1) {
        this.sprayAge[i * 2] = -1;
        this.sprayPos[i * 3 + 1] = -9999;
        continue;
      }
      this.sprayAge[i * 2] = age;
      this.sprayVel[i * 3] *= drag;
      this.sprayVel[i * 3 + 2] *= drag;
      this.sprayVel[i * 3 + 1] = this.sprayVel[i * 3 + 1] * drag - 520 * dt;
      this.sprayPos[i * 3] += this.sprayVel[i * 3] * dt;
      this.sprayPos[i * 3 + 1] = Math.max(1.5, this.sprayPos[i * 3 + 1] + this.sprayVel[i * 3 + 1] * dt);
      this.sprayPos[i * 3 + 2] += this.sprayVel[i * 3 + 2] * dt;
    }
    (this.sprayGeo.attributes.position as THREE.BufferAttribute).needsUpdate = true;
    (this.sprayGeo.attributes.aAge as THREE.BufferAttribute).needsUpdate = true;
  }

  /** Draw this frame's stamps into TrackRT and animate snowfall + spray. Call once per rendered frame. */
  flush(renderer: THREE.WebGLRenderer, camera: THREE.Camera, dt: number, timeSec: number): void {
    if (!this.enabled) {
      this.stampCount = 0;
      return;
    }
    this.lastDt = Math.min(0.1, Math.max(1 / 500, dt));
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    if (this.needsClear) {
      renderer.getClearColor(this.tmpColor);
      const prevAlpha = renderer.getClearAlpha();
      renderer.setRenderTarget(this.track);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      renderer.setClearColor(this.tmpColor, prevAlpha);
      this.needsClear = false;
    }
    this.refillT += dt;
    if (this.refillT >= REFILL_INTERVAL) {
      this.refillT = 0;
      renderer.setRenderTarget(this.track);
      renderer.render(this.fadeMesh, this.stampCam);
    }
    if (this.stampCount > 0) {
      this.segAttr.needsUpdate = true;
      this.paramAttr.needsUpdate = true;
      this.segAttr.addUpdateRange(0, this.stampCount * 4);
      this.paramAttr.addUpdateRange(0, this.stampCount * 4);
      this.stampGeo.instanceCount = this.stampCount;
      renderer.setRenderTarget(this.track);
      renderer.render(this.stampScene, this.stampCam);
    }
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    this.stampCount = 0;
    this.frame++;

    const camPos = this.uniforms.uShellCam.value.setFromMatrixPosition(camera.matrixWorld);
    // shells follow the camera, snapped so blades don't swim
    const snap = 64;
    this.shellMesh.position.x = Math.round(camPos.x / snap) * snap;
    this.shellMesh.position.z = Math.round(camPos.z / snap) * snap;
    this.shellMesh.visible = this.highQuality && camPos.y < 2200;

    this.updateSpray(this.lastDt);
    this.sprayMat.uniforms.uPixel.value = renderer.getPixelRatio();

    const u = this.flakeMat.uniforms;
    u.uTime.value = timeSec;
    u.uCam.value.copy(camPos);
    u.uPixel.value = renderer.getPixelRatio();
  }

  dispose(): void {
    this.track.dispose();
    this.stampGeo.dispose();
  }
}
