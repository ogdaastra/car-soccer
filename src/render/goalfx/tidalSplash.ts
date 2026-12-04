import * as THREE from 'three';
import {
  GoalFx, GoalFxFrame, StadiumFx, GpuParticles, ParticleSpec, PS, Shocks, NOISE_GLSL, FRAG_TAIL,
  LENS, smooth, clamp01, rand, toWorld,
} from './kit';

/**
 * "Tidal Splash" (original design): the ball punches a crown of water out of the net and a jet
 * shoots to the roof, then a breaking wave the full width of the pitch rolls out of the goal and
 * charges down the field. The pitch floods behind it with rippling caustic water, rain hammers
 * the whole stadium leaving rings on the surface, fountains arc in from the rim and a double
 * rainbow rises behind the goal.
 */

export type CloudFn = (pos: THREE.Vector3, vel: THREE.Vector3, life: number, s0: number, s1: number, r: number, g: number, b: number, a: number, lift?: number, drag?: number) => void;

const WATER_GLSL = /* glsl */ `
  vec3 waterShade(vec3 n, vec3 v, vec3 base, float foam, float sss) {
    float nv = max(dot(n, v), 0.0);
    float fres = pow(1.0 - nv, 3.0);
    vec3 sky = vec3(0.5, 0.74, 1.0);
    vec3 L = normalize(vec3(-0.35, 0.85, -0.4));
    vec3 h = normalize(L + v);
    float spec = pow(max(dot(n, h), 0.0), 120.0) * 3.0 + pow(max(dot(n, h), 0.0), 18.0) * 0.25;
    vec3 col = base * (0.55 + 0.45 * max(dot(n, L), 0.0));
    col += vec3(0.0, 0.3, 0.28) * sss;
    col = mix(col, sky, fres * 0.32) + spec;
    return mix(col, vec3(1.0, 1.02, 1.05) * 1.15, clamp(foam, 0.0, 1.0));
  }
`;

// Crown shape, shared by the shader and the droplet scheduler.
function crownR(t: number): number {
  return 140 + 980 * (1 - Math.exp(-t * 3.2));
}
function crownH(t: number): number {
  return 1080 * Math.pow(Math.sin(clamp01(t / 1.55) * Math.PI), 0.7);
}
function crownLobe(th: number): number {
  return Math.pow(Math.abs(Math.sin(th * 8 + 0.6 * Math.sin(th * 3))), 5);
}

const CROWN_VERT = /* glsl */ `
  uniform float uT;
  varying vec3 vW;
  varying vec3 vN;
  varying float vH;
  varying float vTh;
  void main() {
    float th = uv.x * 6.2831853;
    float h = uv.y;
    float R = 140.0 + 980.0 * (1.0 - exp(-uT * 3.2));
    float H = 1080.0 * pow(sin(clamp(uT / 1.55, 0.0, 1.0) * 3.14159), 0.7);
    float lobe = pow(abs(sin(th * 8.0 + 0.6 * sin(th * 3.0))), 5.0);
    float top = H * (0.74 + 0.36 * lobe + 0.05 * sin(th * 23.0));
    float y = h * top;
    float r = R * (0.8 + 0.36 * h * h) + 36.0 * sin(th * 13.0 + uT * 4.0) * h;
    r += h * h * 300.0 * smoothstep(0.6, 1.6, uT);
    vec3 p = vec3(cos(th) * r, y, sin(th) * r);
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vW = wp.xyz;
    vN = normalize(mat3(modelMatrix) * vec3(cos(th), -0.35 - h * 0.4, sin(th)));
    vH = h;
    vTh = th;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const CROWN_FRAG = /* glsl */ `
  uniform float uT;
  uniform float uFade;
  varying vec3 vW;
  varying vec3 vN;
  varying float vH;
  varying float vTh;
  ${NOISE_GLSL}
  ${WATER_GLSL}
  void main() {
    vec3 v = normalize(cameraPosition - vW);
    vec3 n = normalize(vN);
    if (dot(n, v) < 0.0) n = -n;
    float streak = gfxFbm(vec3(vTh * 6.0, vH * 5.0 - uT * 3.5, uT * 0.7));
    float foam = smoothstep(0.62, 0.98, vH + streak * 0.35) + smoothstep(0.7, 0.9, streak) * 0.35;
    float sss = smoothstep(0.3, 0.9, vH) * 0.8;
    vec3 col = waterShade(n, v, vec3(0.02, 0.22, 0.42), foam, sss);
    float fres = pow(1.0 - abs(dot(n, v)), 2.0);
    float a = (0.42 + fres * 0.4 + foam * 0.5) * uFade;
    // ragged top edge
    a *= smoothstep(1.0, 0.9, vH + (streak - 0.5) * 0.25);
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
    ${FRAG_TAIL}
  }
`;

const JET_VERT = /* glsl */ `
  uniform float uT;
  uniform float uH;
  varying vec3 vW;
  varying vec3 vN;
  varying float vH;
  varying float vTh;
  void main() {
    float th = uv.x * 6.2831853;
    float h = uv.y;
    float r = 120.0 * (1.0 - 0.72 * h) + 95.0 * exp(-pow((h - 0.965) * 14.0, 2.0)) + 30.0 * exp(-h * 12.0) * 3.0;
    r *= 0.85 + 0.15 * sin(h * 30.0 - uT * 20.0 + th * 2.0);
    vec2 wob = vec2(sin(h * 7.0 + uT * 5.0), cos(h * 6.0 + uT * 4.3)) * 40.0 * h;
    vec3 p = vec3(cos(th) * r + wob.x, h * uH, sin(th) * r + wob.y);
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vW = wp.xyz;
    vN = normalize(mat3(modelMatrix) * vec3(cos(th), 0.15, sin(th)));
    vH = h;
    vTh = th;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const JET_FRAG = /* glsl */ `
  uniform float uT;
  uniform float uFade;
  varying vec3 vW;
  varying vec3 vN;
  varying float vH;
  varying float vTh;
  ${NOISE_GLSL}
  ${WATER_GLSL}
  void main() {
    vec3 v = normalize(cameraPosition - vW);
    vec3 n = normalize(vN);
    float streak = gfxFbm(vec3(vTh * 3.0, vH * 14.0 - uT * 9.0, uT));
    float foam = smoothstep(0.55, 0.85, streak) * 0.8 + smoothstep(0.88, 1.0, vH) * 0.7;
    vec3 col = waterShade(n, v, vec3(0.03, 0.3, 0.5), foam, 0.5 + 0.5 * vH);
    float a = (0.75 + foam * 0.25) * uFade * smoothstep(1.0, 0.97, vH + (streak - 0.5) * 0.06);
    gl_FragColor = vec4(col, a);
    ${FRAG_TAIL}
  }
`;

const WAVE_VERT = /* glsl */ `
  attribute vec2 aProf;
  attribute vec2 aProfN;
  attribute float aS;
  attribute float aX;
  uniform float uT;
  uniform float uFront;
  uniform float uH;
  uniform float uHX;
  uniform float uGoalZ;
  uniform float uF;
  uniform float uBreak;
  varying vec3 vW;
  varying vec3 vN;
  varying float vS;
  varying float vX;
  void main() {
    float edge = smoothstep(0.72, 1.0, abs(aX));
    float peaks = 0.78 + 0.2 * sin(aX * 7.0 + uT * 1.3) + 0.12 * sin(aX * 17.0 - uT * 2.1) + 0.06 * sin(aX * 41.0 + uT * 3.0);
    float hv = uH * (peaks + 0.55 * edge);
    float front = uFront - 700.0 * aX * aX;
    vec2 prof = aProf;
    // when breaking, the lip pitches forward and drops
    prof.x += uBreak * aS * aS * 380.0;
    prof.y *= 1.0 - uBreak * aS * aS * 0.55;
    float x = aX * uHX;
    vec3 p = vec3(x, max(prof.y * hv, 0.0), front + prof.x * (1.0 + 0.25 * edge));
    p.y += sin(aX * 34.0 + uT * 9.0) * 18.0 * aS;
    p.z += (sin(aX * 21.0 - uT * 6.0) * 40.0 + sin(aX * 63.0 + uT * 4.0) * 16.0) * aS * aS;
    // vertical ridges running up the face
    p.z += sin(aX * 120.0) * 10.0 * (1.0 - aS);
    vec3 w = vec3(p.x * uF, p.y, uGoalZ + p.z * uF);
    vW = w;
    vN = normalize(vec3(0.0, aProfN.y, aProfN.x * uF));
    vS = aS;
    vX = aX;
    gl_Position = projectionMatrix * viewMatrix * vec4(w, 1.0);
  }
`;

const WAVE_FRAG = /* glsl */ `
  uniform float uT;
  uniform float uFade;
  uniform float uBreak;
  varying vec3 vW;
  varying vec3 vN;
  varying float vS;
  varying float vX;
  ${NOISE_GLSL}
  ${WATER_GLSL}
  void main() {
    vec3 v = normalize(cameraPosition - vW);
    vec3 n = normalize(vN);
    if (dot(n, v) < 0.0) n = -n;
    float nz = gfxFbm(vec3(vX * 38.0, vS * 7.0 - uT * 2.6, uT * 0.4));
    float flow = gfxFbm(vec3(vX * 90.0, vS * 2.5 + uT * 1.4, 3.0));
    float crest = smoothstep(0.7, 0.9, vS + (nz - 0.5) * 0.45);
    float foam = crest * smoothstep(0.35, 0.75, nz) * 0.95;
    foam += smoothstep(0.7, 0.92, flow) * (1.0 - vS) * 0.22;
    foam += uBreak * smoothstep(0.45, 0.8, nz) * 0.75;
    foam += smoothstep(0.06, 0.0, vS) * 0.35;
    float sss = smoothstep(0.55, 0.8, vS) * (1.0 - smoothstep(0.86, 1.0, vS)) * (0.7 + 0.8 * pow(1.0 - abs(dot(n, v)), 2.0));
    vec3 base = mix(vec3(0.0, 0.025, 0.09), vec3(0.0, 0.13, 0.25), smoothstep(0.0, 0.75, vS));
    // darker troughs along the face for depth
    base *= 0.75 + 0.5 * flow;
    vec3 col = waterShade(n, v, base, foam, sss * 1.1);
    float a = mix(0.86, 1.0, clamp(foam, 0.0, 1.0)) * uFade;
    a *= smoothstep(0.0, 0.05, vS);
    gl_FragColor = vec4(col, a);
    ${FRAG_TAIL}
  }
`;

const FLOOD_VERT = /* glsl */ `
  varying vec3 vW;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vW = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FLOOD_FRAG = /* glsl */ `
  uniform float uT;
  uniform float uFront;
  uniform float uDrain;
  uniform float uGoalZ;
  uniform float uF;
  uniform vec3 uOrigin;
  uniform float uFade;
  varying vec3 vW;
  ${NOISE_GLSL}
  ${WATER_GLSL}
  void main() {
    float d = (vW.z - uGoalZ) * uF;
    float wet = smoothstep(uFront + 60.0, uFront - 500.0, d) * smoothstep(-1300.0, -900.0, d);
    wet *= smoothstep(uDrain - 600.0, uDrain + 300.0, d);
    if (wet < 0.002) discard;
    vec2 q = vW.xz;
    float dist = length(q - uOrigin.xz);
    // radial ripples from the impact plus wind chop
    float rip = sin(dist * 0.03 - uT * 9.0) * exp(-dist * 0.0006) * 0.6;
    vec2 g = vec2(
      sin(q.x * 0.011 + uT * 2.1) + sin(q.x * 0.023 + q.y * 0.017 - uT * 3.3) * 0.6,
      sin(q.y * 0.013 - uT * 1.7) + sin(q.y * 0.029 - q.x * 0.012 + uT * 2.7) * 0.6
    );
    g += (vec2(gfxNoise(vec3(q * 0.006, uT * 0.8)), gfxNoise(vec3(q * 0.006 + 17.0, uT * 0.8))) - 0.5) * 2.0;
    g += normalize(q - uOrigin.xz + 0.001) * rip;
    vec3 n = normalize(vec3(g.x * 0.12, 1.0, g.y * 0.12));
    vec3 v = normalize(cameraPosition - vW);
    // caustic web, warped by noise so it never looks tiled
    float wn = gfxNoise(vec3(q * 0.0016, uT * 0.25)) * 4.0;
    float c1 = abs(sin(q.x * 0.016 + sin(q.y * 0.011 + uT * 1.3) * 2.0 + wn + uT));
    float c2 = abs(sin(q.y * 0.015 + sin(q.x * 0.013 - uT * 1.1) * 2.0 - wn - uT * 0.8));
    float caustic = pow(1.0 - min(c1, c2), 12.0) * (0.3 + 0.7 * gfxNoise(vec3(q * 0.0022 + 5.0, uT * 0.4)));
    float edgeFoam = smoothstep(uFront - 900.0, uFront - 80.0, d) * smoothstep(0.45, 0.75, gfxFbm(vec3(q * 0.004, uT)));
    float foam = edgeFoam + smoothstep(0.8, 0.95, gfxFbm(vec3(q * 0.0025, uT * 0.4))) * 0.15;
    vec3 col = waterShade(n, v, vec3(0.005, 0.12, 0.24), foam, caustic * 0.5);
    col += vec3(0.6, 1.0, 1.0) * caustic * 0.16;
    float fres = pow(1.0 - max(dot(n, v), 0.0), 3.0);
    float a = wet * (0.42 + fres * 0.45 + foam * 0.4 + caustic * 0.15) * uFade;
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
    ${FRAG_TAIL}
  }
`;

const RIPPLE_VERT = /* glsl */ `
  attribute vec4 aR; // x, z, birth, size
  uniform float uTime;
  varying vec2 vUv;
  varying float vAge;
  void main() {
    float age = uTime - aR.z;
    if (age < 0.0 || age > 1.3) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vAge = -1.0; return; }
    vAge = age;
    vUv = position.xy;
    vec3 p = vec3(aR.x + position.x * aR.w, 9.0, aR.y + position.y * aR.w);
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;

const RIPPLE_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying float vAge;
  void main() {
    if (vAge < 0.0) discard;
    float r = length(vUv);
    float t = vAge / 1.3;
    float r1 = t * 0.95;
    float r2 = max(0.0, t - 0.18) * 0.95;
    float ring = exp(-pow((r - r1) * 26.0, 2.0)) + 0.6 * exp(-pow((r - r2) * 30.0, 2.0));
    float a = ring * (1.0 - t) * smoothstep(1.0, 0.9, r);
    gl_FragColor = vec4(vec3(0.75, 0.95, 1.0) * 1.3, a * 0.8);
  }
`;

const RAINBOW_FRAG = /* glsl */ `
  uniform float uFade;
  uniform float uInner;
  uniform float uOuter;
  uniform float uFlip;
  varying vec3 vL;
  vec3 spectrum(float x) {
    // red outside -> violet inside
    vec3 c = vec3(
      smoothstep(0.55, 0.9, x) + smoothstep(0.15, 0.0, x) * 0.35,
      smoothstep(0.25, 0.55, x) * smoothstep(0.95, 0.65, x),
      smoothstep(0.55, 0.2, x)
    );
    return c;
  }
  void main() {
    float r = length(vL.xy);
    float x = clamp((r - uInner) / (uOuter - uInner), 0.0, 1.0);
    if (uFlip > 0.5) x = 1.0 - x;
    float band = pow(sin(3.14159 * x), 0.7);
    float ends = smoothstep(0.0, 0.25, vL.y / uOuter);
    vec3 c = spectrum(x) * 1.25;
    float a = band * ends * uFade;
    gl_FragColor = vec4(c, a * 0.5);
  }
`;

interface Ripples {
  mesh: THREE.Mesh;
  data: Float32Array;
  attr: THREE.InstancedBufferAttribute;
  cursor: number;
  mat: THREE.ShaderMaterial;
}

export class TidalSplash implements GoalFx {
  public readonly group = new THREE.Group();
  private t = -1;
  private fr!: GoalFxFrame;
  private readonly shocks = new Shocks();
  private readonly spec = new ParticleSpec();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly crown: THREE.Mesh;
  private readonly crownMat: THREE.ShaderMaterial;
  private readonly jet: THREE.Mesh;
  private readonly jetMat: THREE.ShaderMaterial;
  private readonly wave: THREE.Mesh;
  private readonly waveMat: THREE.ShaderMaterial;
  private readonly flood: THREE.Mesh;
  private readonly floodMat: THREE.ShaderMaterial;
  private readonly rainbow: THREE.Group;
  private readonly rainbowMats: THREE.ShaderMaterial[] = [];
  private readonly ripples: Ripples;
  private crashed = false;

  constructor(private readonly add: GpuParticles, private readonly alpha: GpuParticles, private readonly cloud: CloudFn) {
    this.group.name = 'tidal-splash';
    this.group.visible = false;
    this.group.add(this.shocks.group);

    const crownGeo = new THREE.CylinderGeometry(1, 1, 1, 128, 24, true);
    this.crownMat = new THREE.ShaderMaterial({
      uniforms: { uT: { value: 0 }, uFade: { value: 1 } },
      vertexShader: CROWN_VERT,
      fragmentShader: CROWN_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.crown = new THREE.Mesh(crownGeo, this.crownMat);
    this.crown.frustumCulled = false;
    this.crown.renderOrder = 6;

    const jetGeo = new THREE.CylinderGeometry(1, 1, 1, 40, 48, true);
    this.jetMat = new THREE.ShaderMaterial({
      uniforms: { uT: { value: 0 }, uH: { value: 0 }, uFade: { value: 1 } },
      vertexShader: JET_VERT,
      fragmentShader: JET_FRAG,
      transparent: true,
      depthWrite: true,
    });
    this.jet = new THREE.Mesh(jetGeo, this.jetMat);
    this.jet.frustumCulled = false;
    this.jet.renderOrder = 6;

    this.waveMat = new THREE.ShaderMaterial({
      uniforms: {
        uT: { value: 0 }, uFront: { value: 0 }, uH: { value: 0 }, uHX: { value: 4096 }, uGoalZ: { value: 0 },
        uF: { value: 1 }, uBreak: { value: 0 }, uFade: { value: 1 },
      },
      vertexShader: WAVE_VERT,
      fragmentShader: WAVE_FRAG,
      transparent: true,
      depthWrite: true,
      side: THREE.DoubleSide,
    });
    this.wave = new THREE.Mesh(this.buildWaveGeometry(), this.waveMat);
    this.wave.frustumCulled = false;
    this.wave.renderOrder = 5;

    this.floodMat = new THREE.ShaderMaterial({
      uniforms: {
        uT: { value: 0 }, uFront: { value: 0 }, uDrain: { value: -5000 }, uGoalZ: { value: 0 }, uF: { value: 1 },
        uOrigin: { value: new THREE.Vector3() }, uFade: { value: 1 },
      },
      vertexShader: FLOOD_VERT,
      fragmentShader: FLOOD_FRAG,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
    });
    this.flood = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.floodMat);
    this.flood.frustumCulled = false;
    this.flood.renderOrder = 4;

    this.ripples = this.buildRipples(900);

    this.rainbow = new THREE.Group();
    const bows: Array<[number, number, number, number]> = [[5000, 5550, 0, 1], [6100, 6450, 1, 0.45]];
    for (const [inner, outer, flip, k] of bows) {
      const mat = new THREE.ShaderMaterial({
        uniforms: { uFade: { value: 0 }, uInner: { value: inner }, uOuter: { value: outer }, uFlip: { value: flip }, uK: { value: k } },
        vertexShader: /* glsl */ `
          varying vec3 vL;
          void main() { vL = position; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }
        `,
        fragmentShader: RAINBOW_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        fog: false,
      });
      (mat.userData as { k: number }).k = k;
      this.rainbowMats.push(mat);
      const m = new THREE.Mesh(new THREE.RingGeometry(inner, outer, 160, 1, 0, Math.PI), mat);
      m.frustumCulled = false;
      m.renderOrder = 3;
      this.rainbow.add(m);
    }

    this.group.add(this.flood, this.ripples.mesh, this.crown, this.jet, this.wave, this.rainbow);
  }

  get active(): boolean {
    return this.t >= 0;
  }

  private buildWaveGeometry(): THREE.BufferGeometry {
    const ctrl = [
      [-1500, 0.0], [-1000, 0.14], [-560, 0.42], [-200, 0.8], [90, 1.0], [360, 0.97],
      [560, 0.8], [640, 0.56], [590, 0.36], [480, 0.26],
    ].map(([d, y]) => new THREE.Vector3(d, y, 0));
    const curve = new THREE.CatmullRomCurve3(ctrl, false, 'centripetal');
    const NS = 48;
    const NX = 180;
    const prof: THREE.Vector3[] = [];
    for (let j = 0; j <= NS; j++) prof.push(curve.getPoint(j / NS));
    const pos: number[] = [];
    const aProf: number[] = [];
    const aProfN: number[] = [];
    const aS: number[] = [];
    const aX: number[] = [];
    const idx: number[] = [];
    for (let i = 0; i <= NX; i++) {
      const x = (i / NX) * 2 - 1;
      for (let j = 0; j <= NS; j++) {
        const p = prof[j];
        const a = prof[Math.max(0, j - 1)];
        const b = prof[Math.min(NS, j + 1)];
        // tangent in (d, y*1000) space, normal rotated toward the front/top
        const td = b.x - a.x;
        const ty = (b.y - a.y) * 1000;
        const l = Math.hypot(td, ty) || 1;
        pos.push(0, 0, 0);
        aProf.push(p.x, p.y);
        aProfN.push(-ty / l, td / l);
        aS.push(j / NS);
        aX.push(x);
      }
    }
    const row = NS + 1;
    for (let i = 0; i < NX; i++) {
      for (let j = 0; j < NS; j++) {
        const a = i * row + j;
        const b = a + row;
        idx.push(a, b, a + 1, b, b + 1, a + 1);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setAttribute('aProf', new THREE.Float32BufferAttribute(aProf, 2));
    geo.setAttribute('aProfN', new THREE.Float32BufferAttribute(aProfN, 2));
    geo.setAttribute('aS', new THREE.Float32BufferAttribute(aS, 1));
    geo.setAttribute('aX', new THREE.Float32BufferAttribute(aX, 1));
    geo.setIndex(idx);
    return geo;
  }

  private buildRipples(cap: number): Ripples {
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 2, 1, 0, 3, 2]);
    const data = new Float32Array(cap * 4);
    for (let i = 0; i < cap; i++) data[i * 4 + 2] = -1e6;
    const attr = new THREE.InstancedBufferAttribute(data, 4);
    attr.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aR', attr);
    geo.instanceCount = cap;
    const mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: RIPPLE_VERT,
      fragmentShader: RIPPLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 5;
    return { mesh, data, attr, cursor: 0, mat };
  }

  private ripple(x: number, z: number, delay: number, size: number): void {
    const r = this.ripples;
    const i = r.cursor;
    r.cursor = (r.cursor + 1) % (r.data.length / 4);
    r.data[i * 4] = x;
    r.data[i * 4 + 1] = z;
    r.data[i * 4 + 2] = this.t + delay;
    r.data[i * 4 + 3] = size;
    r.attr.needsUpdate = true;
  }

  trigger(fr: GoalFxFrame): void {
    this.clear();
    this.fr = fr;
    this.t = 0;
    this.crashed = false;
    this.group.visible = true;
    const o = fr.origin;
    const ground = this.tmp.set(o.x, 0, o.z);
    this.crown.position.copy(ground);
    this.crown.visible = true;
    this.jet.position.set(o.x, 0, o.z);
    this.jet.visible = false;
    const wu = this.waveMat.uniforms;
    wu.uHX.value = fr.hx - 60;
    wu.uGoalZ.value = fr.goalZ;
    wu.uF.value = fr.f;
    this.wave.visible = false;
    this.flood.scale.set(fr.hx * 2 + 400, 1, fr.hz * 2 + 2400);
    this.flood.position.set(0, 7, 0);
    const fu = this.floodMat.uniforms;
    fu.uGoalZ.value = fr.goalZ;
    fu.uF.value = fr.f;
    (fu.uOrigin.value as THREE.Vector3).copy(o);
    this.rainbow.position.copy(toWorld(fr, 0, -1500, -2300, this.tmp2));
    this.rainbow.rotation.set(0, 0, 0);
    this.rainbow.visible = false;
    this.ripples.mat.uniforms.uTime.value = 0;

    this.impact();
    this.scheduleCrownSpray();
    this.scheduleJet();
    this.scheduleRain();
    this.scheduleFountains();
  }

  private impact(): void {
    const fr = this.fr;
    const o = fr.origin;
    const s = this.spec;
    const fieldDir = this.tmp2.set(0, 0.55, fr.f).normalize();
    // white-out impact flash
    s.set({ life: 0.32, size0: 500, size1: 1100, c0: 0xd9fbff, c1: 0x0ea5e9, shape: PS.glow, alpha: 0.8, gravity: 0, drag: 0, stretch: 0, turb: 0, twinkle: 0, spin: 0, delay: 0 });
    this.add.emit(s, o.x, o.y, o.z, 0, 0, 0);
    // big spray burst
    s.set({ life: 1.6, size0: 22, size1: 12, c0: 0xc7f6ff, c1: 0x38bdf8, shape: PS.drop, alpha: 0.95, gravity: -1700, drag: 0.35, stretch: 0.012 });
    this.alpha.burst(s, 650, o, 900, 3600, fieldDir, 0.9);
    s.set({ life: 1.0, size0: 8, size1: 2, c0: 0xffffff, c1: 0x7dd3fc, shape: PS.spark, alpha: 1, gravity: -1500, drag: 0.6, stretch: 0.025 });
    this.add.burst(s, 260, o, 1400, 3800, fieldDir, 0.7);
    // mist clouds
    for (let i = 0; i < 26; i++) {
      this.tmp.set(rand(-1, 1), rand(0.2, 1.2), rand(-0.3, 1) * fr.f).normalize().multiplyScalar(rand(300, 900));
      this.cloud(o, this.tmp, rand(1.4, 2.4), rand(90, 160), rand(420, 700), 0.86, 0.95, 1.0, 0.55, 60, 1.6);
    }
    // ground shock rings of water
    this.tmp.set(o.x, 12, o.z);
    this.shocks.add(this.tmp, 0x7dd3fc, 60, 2600, 0.9, 0, new THREE.Vector3(0, 1, 0));
    this.shocks.add(this.tmp, 0xe0f2fe, 60, 1700, 0.7, 0.12, new THREE.Vector3(0, 1, 0));
    this.shocks.add(o, 0xbae6fd, 40, 1300, 0.55);
    for (let i = 0; i < 4; i++) this.ripple(o.x, o.z, i * 0.12, 900 + i * 500);
  }

  private scheduleCrownSpray(): void {
    const s = this.spec;
    const o = this.fr.origin;
    s.set({ size0: 16, size1: 8, c0: 0xe0fbff, c1: 0x38bdf8, shape: PS.drop, alpha: 0.9, gravity: -1800, drag: 0.3, stretch: 0.0145, turb: 0, twinkle: 0 });
    for (let k = 0; k < 16; k++) {
      const th = ((k + 0.5) / 16) * Math.PI * 2 - 0.6 * Math.sin(((k + 0.5) / 16) * Math.PI * 6) / 8;
      for (let j = 0; j < 22; j++) {
        const t = 0.15 + Math.random() * 1.1;
        const r = crownR(t) * (0.8 + 0.36) + 300 * smooth(0.6, 1.6, t);
        const y = crownH(t) * (0.74 + 0.36 * crownLobe(th));
        const c = Math.cos(th);
        const sn = Math.sin(th);
        s.delay = t;
        s.life = rand(0.8, 1.5);
        const out = rand(300, 900);
        this.alpha.emit(s, o.x + c * r, y, o.z + sn * r, c * out, rand(400, 1300), sn * out);
      }
    }
    s.delay = 0;
  }

  private scheduleJet(): void {
    const s = this.spec;
    const o = this.fr.origin;
    s.set({ size0: 20, size1: 9, c0: 0xffffff, c1: 0x7dd3fc, shape: PS.drop, alpha: 0.9, gravity: -1900, drag: 0.25, stretch: 0.014 });
    for (let i = 0; i < 260; i++) {
      const t = rand(0.25, 1.9);
      const h = this.jetHeight(t);
      s.delay = t;
      s.life = rand(0.9, 1.7);
      const a = Math.random() * Math.PI * 2;
      const sp = rand(150, 700);
      this.alpha.emit(s, o.x, h * rand(0.85, 1.0), o.z, Math.cos(a) * sp, rand(-200, 500), Math.sin(a) * sp);
    }
    // glitter falling off the column
    s.set({ size0: 10, size1: 3, c0: 0xffffff, c1: 0x67e8f9, shape: PS.star, alpha: 1, gravity: -900, drag: 0.8, stretch: 0, twinkle: 0.6 });
    for (let i = 0; i < 140; i++) {
      const t = rand(0.3, 2.0);
      s.delay = t;
      s.life = rand(0.8, 1.6);
      const a = Math.random() * Math.PI * 2;
      this.add.emit(s, o.x, this.jetHeight(t) * Math.random(), o.z, Math.cos(a) * 260, rand(0, 300), Math.sin(a) * 260);
    }
    s.delay = 0;
    s.twinkle = 0;
  }

  private jetHeight(t: number): number {
    const u = clamp01((t - 0.06) / 2.0);
    return 2150 * Math.pow(Math.sin(u * Math.PI), 0.6);
  }

  private scheduleRain(): void {
    const fr = this.fr;
    const s = this.spec;
    const gy = -900;
    for (let i = 0; i < 950; i++) {
      const x = rand(-fr.hx, fr.hx);
      // denser near the scoring end
      const d = Math.pow(Math.random(), 1.6) * fr.hz * 2;
      toWorld(fr, x, 0, d, this.tmp);
      const y0 = rand(2300, 3200);
      const vy = -rand(2200, 2700);
      const delay = rand(0.55, 3.4);
      // time to reach the floor
      const tHit = (-vy - Math.sqrt(vy * vy - 2 * gy * (y0 - 8))) / gy;
      const life = Math.abs(tHit);
      s.set({ life, size0: 3.2, size1: 3.2, c0: 0xdff7ff, shape: PS.streak, alpha: 0.6, gravity: gy, drag: 0, stretch: 0.04, delay });
      this.alpha.emit(s, this.tmp.x, y0, this.tmp.z, 0, vy, 0);
      this.ripple(this.tmp.x, this.tmp.z, delay + life, rand(110, 220));
      s.set({ life: 0.35, size0: 5, size1: 3, c0: 0xe0f2fe, shape: PS.drop, alpha: 0.8, gravity: -1500, drag: 0.5, stretch: 0.02, delay: delay + life });
      for (let k = 0; k < 2; k++) this.alpha.emit(s, this.tmp.x, 10, this.tmp.z, rand(-160, 160), rand(220, 420), rand(-160, 160));
    }
    s.delay = 0;
  }

  private scheduleFountains(): void {
    const fr = this.fr;
    const s = this.spec;
    // nozzles around the rim at the scoring end and along both sides
    const nozzles: Array<[number, number]> = [];
    for (let i = 0; i < 7; i++) nozzles.push([-fr.hx * 0.9 + (i / 6) * fr.hx * 1.8, -900]);
    for (let i = 0; i < 4; i++) {
      nozzles.push([-fr.hx - 300, 900 + i * 1800]);
      nozzles.push([fr.hx + 300, 900 + i * 1800]);
    }
    nozzles.forEach(([x, d], n) => {
      const start = 0.35 + n * 0.06;
      toWorld(fr, x, 2050, d, this.tmp);
      const nx = this.tmp.x;
      const ny = this.tmp.y;
      const nz = this.tmp.z;
      // aim at the pitch centre-ish
      toWorld(fr, x * 0.25, 0, Math.max(1400, d * 0.7 + 1400), this.tmp2);
      const dx = this.tmp2.x - nx;
      const dz = this.tmp2.z - nz;
      const dl = Math.hypot(dx, dz) || 1;
      const g = -2000;
      const T = 1.45;
      const vh = dl / T;
      const vy = (0 - ny - 0.5 * g * T * T) / T;
      for (let k = 0; k < 70; k++) {
        const delay = start + (k / 70) * 2.1;
        const j = rand(0.92, 1.06);
        s.set({ life: T * rand(0.9, 1.0), size0: 13, size1: 9, c0: 0xe0fbff, c1: 0x22d3ee, shape: PS.drop, alpha: 0.85, gravity: g, drag: 0, stretch: 0.014, delay });
        this.alpha.emit(s, nx, ny, nz, (dx / dl) * vh * j, vy * j, (dz / dl) * vh * j);
        if (k % 3 === 0) {
          s.set({ life: T, size0: 26, size1: 40, c0: 0x9be8ff, shape: PS.glow, alpha: 0.35, gravity: g, drag: 0, stretch: 0.02, delay });
          this.add.emit(s, nx, ny, nz, (dx / dl) * vh, vy, (dz / dl) * vh);
        }
      }
      // nozzle flare
      s.set({ life: 2.3, size0: 160, size1: 220, c0: 0xbaf3ff, shape: PS.glow, alpha: 0.7, gravity: 0, drag: 0, stretch: 0, delay: start });
      this.add.emit(s, nx, ny, nz, 0, 0, 0);
    });
    // four towering geysers behind the goal
    for (let gi = 0; gi < 4; gi++) {
      const x = (gi / 3 - 0.5) * fr.hx * 1.7;
      toWorld(fr, x, 0, -1400, this.tmp);
      for (let k = 0; k < 90; k++) {
        const delay = 0.5 + gi * 0.15 + (k / 90) * 1.6;
        s.set({ life: rand(1.4, 2.0), size0: 24, size1: 14, c0: 0xffffff, c1: 0x38bdf8, shape: PS.drop, alpha: 0.9, gravity: -1500, drag: 0.15, stretch: 0.014, delay });
        this.alpha.emit(s, this.tmp.x + rand(-40, 40), 300, this.tmp.z + rand(-40, 40), rand(-160, 160), rand(2600, 3300), rand(-160, 160));
      }
    }
    s.delay = 0;
  }

  /** world position on the wave crest at across-coordinate ax (-1..1) */
  private crestPoint(ax: number, front: number, h: number, out: THREE.Vector3): THREE.Vector3 {
    const fr = this.fr;
    const edge = smooth(0.72, 1, Math.abs(ax));
    const hv = h * (0.86 + 0.55 * edge);
    return toWorld(fr, ax * (fr.hx - 60), hv * 0.95, front - 700 * ax * ax + 380, out);
  }

  update(dt: number, st: StadiumFx): void {
    if (this.t < 0) return;
    this.t += dt;
    const t = this.t;
    const fr = this.fr;
    this.shocks.update(dt);
    this.ripples.mat.uniforms.uTime.value = t;

    // crown
    this.crownMat.uniforms.uT.value = t;
    this.crownMat.uniforms.uFade.value = 1 - smooth(1.2, 1.9, t);
    this.crown.visible = t < 1.9;

    // jet
    const jh = this.jetHeight(t);
    this.jet.visible = t > 0.06 && t < 2.1 && jh > 20;
    this.jetMat.uniforms.uT.value = t;
    this.jetMat.uniforms.uH.value = jh;
    this.jetMat.uniforms.uFade.value = 1 - smooth(1.7, 2.06, t);

    // wave: rises out of the goal, charges down the pitch, breaks and collapses
    const front = 150 + Math.max(0, t - 0.3) * 3000 - 900 * Math.exp(-Math.max(0, t - 0.3) * 3);
    const h = 1180 * smooth(0.3, 0.95, t) * (1 - smooth(2.7, 3.5, t));
    const brk = smooth(2.15, 3.1, t);
    const wu = this.waveMat.uniforms;
    wu.uT.value = t;
    wu.uFront.value = front;
    wu.uH.value = h;
    wu.uBreak.value = brk;
    wu.uFade.value = 1 - smooth(3.2, 3.6, t);
    this.wave.visible = t > 0.3 && t < 3.6;

    // spray and spume off the lip
    if (this.wave.visible && h > 120) {
      const s = this.spec;
      const n = Math.round(46 * Math.min(1, dt * 60));
      for (let k = 0; k < n; k++) {
        const ax = rand(-1, 1);
        this.crestPoint(ax, front, h, this.tmp);
        s.set({ life: rand(0.6, 1.2), size0: rand(6, 12), size1: 4, c0: 0xf0fdff, c1: 0x67e8f9, shape: PS.drop, alpha: 0.85, gravity: -1500, drag: 0.4, stretch: 0.014, delay: 0 });
        this.alpha.emit(s, this.tmp.x, this.tmp.y, this.tmp.z, rand(-200, 200), rand(300, 1000), fr.f * rand(800, 2000));
      }
      if (Math.random() < Math.min(1, dt * 60) * 0.9) {
        const ax = rand(-1, 1);
        this.crestPoint(ax, front, h, this.tmp);
        this.tmp2.set(rand(-100, 100), rand(80, 260), fr.f * rand(200, 600));
        this.cloud(this.tmp, this.tmp2, rand(1.2, 2.0), rand(140, 220), rand(500, 800), 0.9, 0.97, 1.0, 0.5, 40, 1.4);
      }
    }
    // the wave crashes
    if (!this.crashed && t > 2.75) {
      this.crashed = true;
      const s = this.spec;
      for (let k = 0; k < 24; k++) {
        const ax = (k / 23) * 2 - 1;
        this.crestPoint(ax, front + 300, h * 0.6, this.tmp);
        s.set({ life: rand(0.9, 1.6), size0: 24, size1: 10, c0: 0xffffff, c1: 0x38bdf8, shape: PS.drop, alpha: 0.9, gravity: -1600, drag: 0.4, stretch: 0.014, delay: 0 });
        for (let j = 0; j < 14; j++) this.alpha.emit(s, this.tmp.x, this.tmp.y * 0.5, this.tmp.z, rand(-500, 500), rand(800, 2000), fr.f * rand(400, 1600));
        this.tmp2.set(rand(-80, 80), rand(200, 400), fr.f * rand(200, 500));
        this.cloud(this.tmp, this.tmp2, rand(1.6, 2.4), 200, 900, 0.92, 0.97, 1.0, 0.55, 50, 1.3);
      }
      st.lensPulse = Math.max(st.lensPulse, 1);
    }

    // flood
    const fu = this.floodMat.uniforms;
    fu.uT.value = t;
    fu.uFront.value = t < 3.6 ? Math.max(front, -300 + 1800 * t) : 1e5;
    fu.uDrain.value = -2200 + Math.max(0, t - 3.0) * 3600;
    fu.uFade.value = smooth(0.15, 0.5, t) * (1 - smooth(5.6, 6.6, t));
    this.flood.visible = t > 0.12 && t < 6.6;

    // rising bubbles and caustic glints in the flood
    if (t > 0.5 && t < 4.5) {
      const s = this.spec;
      s.set({ life: rand(0.8, 1.4), size0: rand(6, 14), size1: 16, c0: 0xd1f7ff, shape: PS.bubble, alpha: 0.8, gravity: 260, drag: 1.2, stretch: 0, turb: 18, delay: 0 });
      for (let k = 0; k < 4; k++) {
        const d = rand(-600, Math.min(front - 300, fr.hz * 2));
        toWorld(fr, rand(-fr.hx, fr.hx), 10, d, this.tmp);
        this.add.emit(s, this.tmp.x, 12, this.tmp.z, 0, rand(60, 160), 0);
      }
      s.turb = 0;
    }

    // rainbow
    const rb = smooth(1.5, 2.6, t) * (1 - smooth(6.2, 7.4, t));
    this.rainbow.visible = rb > 0.001;
    for (const m of this.rainbowMats) m.uniforms.uFade.value = rb * (m.userData as { k: number }).k;

    // stadium
    st.dim = Math.max(st.dim, 0.28 * smooth(0, 0.3, t) * (1 - smooth(5, 6.5, t)));
    st.tint.setRGB(0.62, 0.95, 1.12);
    st.tintAmt = 0.4 * smooth(0, 0.4, t) * (1 - smooth(5, 6.5, t));
    st.lens = LENS.water;
    st.lensAmt = Math.max(smooth(0.2, 0.45, t) * (1 - smooth(1.6, 2.2, t)) * 0.7, smooth(1.8, 2.4, t) * (1 - smooth(4.6, 6.0, t)));
    st.shake = Math.max(st.shake, 22 * Math.exp(-t * 4) + (t > 2.75 ? 14 * Math.exp(-(t - 2.75) * 4) : 0) + 5 * smooth(0.5, 1, t) * (1 - smooth(2.6, 3.2, t)));
    st.flash = 34 * Math.exp(-t * 2.2) + 10 * smooth(0.3, 0.8, t) * (1 - smooth(2.8, 3.6, t));
    st.flashColor.setHex(0x67e8f9);
    if (t < 0.6) st.flashPos.copy(fr.origin);
    else this.crestPoint(0, front, Math.max(h, 400), st.flashPos).y += 300;
    st.beamOverride = true;
    st.beamColor.setHex(0x9be8ff);

    if (t > 7.5) this.clear();
  }

  clear(): void {
    this.t = -1;
    this.group.visible = false;
    this.shocks.clear();
    const r = this.ripples;
    for (let i = 0; i < r.data.length / 4; i++) r.data[i * 4 + 2] = -1e6;
    r.attr.needsUpdate = true;
  }
}
