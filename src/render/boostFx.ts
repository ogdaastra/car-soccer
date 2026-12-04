import * as THREE from 'three';
import type { CarRenderer } from './carRenderer';
import type { SpecialBoostKind } from '../cosmetics/catalog';
import { GpuParticles, ParticleSpec, PS, NOISE_GLSL } from './goalfx/kit';

/**
 * Hand-built boost trails that go far beyond the generic particle jet:
 *  - Prototype (beta): double-helix plasma strands, a holographic beam, hex warp gates, glitching
 *    holographic afterimages of the car, chromatic pixel shards, lightning arcs and sonic shocks.
 *  - Hellfire, Frostbite, Storm Chaser, Starfall, Sakura Storm and Prism.
 *
 * Every trail is built from a few shared pieces: camera-facing strips that follow a short history
 * of exhaust samples (so they curve with the car and stream out even while parked), oriented
 * "gate" rings, GPU particles from the goal-explosion kit, and jagged lightning strips.
 */

const TAU = Math.PI * 2;
const rnd = (a: number, b: number) => a + Math.random() * (b - a);

// ---------------------------------------------------------------------------------------------
// Camera-facing strips
// ---------------------------------------------------------------------------------------------

const STYLE = { energy: 0, bolt: 1, beam: 2, prism: 3, nebula: 4, fire: 5, frost: 6 } as const;

const STRIP_VERT = /* glsl */ `
  attribute vec3 aTan;
  attribute float aSide;
  attribute float aAlong;
  attribute float aW;
  attribute vec4 aCol;
  attribute vec2 aMeta;
  varying float vAcross;
  varying float vAlong;
  varying vec4 vCol;
  varying float vStyle;
  varying float vSeed;
  varying float vFade;
  void main() {
    vec3 wp = (modelMatrix * vec4(position, 1.0)).xyz;
    vec3 toCam = normalize(cameraPosition - wp);
    vec3 sd = cross(aTan, toCam);
    float l = length(sd);
    sd = l > 1e-5 ? sd / l : vec3(0.0, 1.0, 0.0);
    wp += sd * aSide * aW;
    // seen straight down its length a strip piles up on itself; right by the lens it fills the view
    vFade = (1.0 - smoothstep(0.93, 0.995, abs(dot(aTan, toCam)))) * smoothstep(50.0, 200.0, distance(cameraPosition, wp));
    vAcross = aSide;
    vAlong = aAlong;
    vCol = aCol;
    vStyle = aMeta.x;
    vSeed = aMeta.y;
    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  }
`;

const STRIP_FRAG = /* glsl */ `
  uniform float uTime;
  varying float vAcross;
  varying float vAlong;
  varying vec4 vCol;
  varying float vStyle;
  varying float vSeed;
  varying float vFade;
  ${NOISE_GLSL}
  vec3 hsv(float h, float s, float v) {
    vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return v * mix(vec3(1.0), k, s);
  }
  void main() {
    if (vCol.a * vFade <= 0.002) discard;
    float x = vAcross;
    float ax = abs(x);
    int st = int(vStyle + 0.5);
    vec3 col;
    float a;
    if (st == 0) {
      // plasma strand: white-hot filament inside a coloured glow, energy pulses racing along it
      float core = exp(-ax * ax * 30.0);
      float glow = exp(-ax * ax * 3.5);
      float flow = pow(0.5 + 0.5 * sin(vAlong * 46.0 - uTime * 36.0 + vSeed * 6.2831), 6.0);
      col = vCol.rgb * ((0.75 + 1.1 * flow) * glow + core * 0.6) + vec3(1.0) * core * (0.22 + 0.35 * flow);
      a = glow * 0.75 + core * 0.7;
    } else if (st == 1) {
      // lightning
      float core = exp(-ax * ax * 26.0);
      float glow = exp(-ax * ax * 2.5);
      col = vec3(1.0) * core * 2.2 + vCol.rgb * glow * 1.8;
      a = core + glow * 0.7;
    } else if (st == 2) {
      // holographic beam: chromatic edges, racing scanlines, hex mesh and glitch blocks
      float body = smoothstep(1.0, 0.0, ax);
      float scan = 0.55 + 0.45 * sin(vAlong * 260.0 - uTime * 90.0);
      float blk = step(0.84, gfxHash2(vec2(floor(vAlong * 26.0 + vSeed * 7.0), floor(uTime * 18.0))));
      vec3 edgeC = x < 0.0 ? vec3(0.1, 0.95, 1.0) : vec3(1.0, 0.15, 0.9);
      col = mix(vec3(1.0), vCol.rgb, smoothstep(0.0, 0.25, ax));
      col = mix(col, edgeC, smoothstep(0.45, 0.95, ax));
      col *= scan * (1.0 + blk * 1.6);
      vec2 h = vec2(vAlong * 70.0 - uTime * 24.0, x * 2.6 + 4.0);
      h.x += mod(floor(h.y), 2.0) * 0.5;
      vec2 f = abs(fract(h) - 0.5);
      float hexl = smoothstep(0.4, 0.5, max(f.x, f.y));
      col += vCol.rgb * hexl * 0.9;
      a = body * (0.3 + 0.7 * exp(-ax * ax * 6.0)) * (0.7 + 0.3 * scan) + hexl * body * 0.25;
    } else if (st == 3) {
      // prism: a spectrum that slides along the band, with a white core and glints
      float hue = fract(vAlong * 1.4 - uTime * 0.7 + x * 0.22 + vSeed);
      col = hsv(hue, 0.8, 1.0) * 1.5;
      float sp = pow(gfxHash2(floor(vec2(vAlong * 120.0, x * 4.0 + uTime * 10.0))), 30.0);
      col += vec3(1.0) * (exp(-ax * ax * 20.0) * 0.9 + sp * 2.0);
      a = smoothstep(1.0, 0.35, ax) * (0.65 + 0.35 * sin(vAlong * 30.0 - uTime * 12.0)) + sp;
    } else if (st == 4) {
      // nebula band full of stars
      float n = gfxFbm(vec3(vAlong * 5.0 - uTime * 0.6, x * 1.6, vSeed * 10.0));
      float n2 = gfxFbm(vec3(vAlong * 9.0 + 3.1, x * 2.4 - uTime * 0.3, vSeed * 7.0));
      col = mix(vec3(0.45, 0.15, 0.9), vec3(0.1, 0.85, 0.95), smoothstep(0.35, 0.7, n2));
      col = mix(col, vec3(1.0, 0.5, 0.85), smoothstep(0.6, 0.85, n) * 0.6);
      col *= 1.3;
      float stars = pow(gfxHash2(floor(vec2(vAlong * 160.0, x * 7.0 + 9.0))), 40.0) * (0.6 + 0.4 * sin(uTime * 9.0 + vAlong * 50.0));
      col += vec3(1.0) * stars * 3.0;
      a = pow(max(1.0 - ax, 0.0), 1.3) * smoothstep(0.25, 0.75, n) * 0.9 + stars;
    } else if (st == 5) {
      // fire band
      float n = gfxFbm(vec3(vAlong * 8.0 - uTime * 7.0, x * 1.8, vSeed * 5.0));
      float shape = ax + (1.0 - n) * 0.9 - 0.2;
      float body = smoothstep(1.0, 0.35, shape);
      float hot = smoothstep(0.75, 0.2, shape);
      col = mix(vec3(0.7, 0.06, 0.0), vec3(1.0, 0.5, 0.05), body);
      col = mix(col, vec3(1.0, 0.92, 0.6), hot) * 1.4;
      a = body;
    } else {
      // frost aurora with crystalline glints
      float n = gfxFbm(vec3(vAlong * 6.0 - uTime * 1.2, x * 2.0, vSeed * 4.0));
      float curtain = 0.5 + 0.5 * sin(vAlong * 40.0 + n * 6.0 - uTime * 3.0);
      col = mix(vec3(0.45, 0.8, 1.0), vec3(0.92, 0.99, 1.0), curtain) * 1.2;
      float glint = pow(gfxHash2(floor(vec2(vAlong * 140.0, x * 6.0 + floor(uTime * 12.0)))), 45.0);
      col += vec3(1.0) * glint * 3.0;
      a = smoothstep(1.0, 0.2, ax) * (0.25 + 0.6 * curtain * n) + glint;
    }
    a *= vCol.a * vFade;
    if (a < 0.003) discard;
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  }
`;

/** Many independent camera-facing strips in one draw call. */
class StripBatch {
  readonly mesh: THREE.Mesh;
  private readonly pos: Float32Array;
  private readonly tan: Float32Array;
  private readonly along: Float32Array;
  private readonly wid: Float32Array;
  private readonly col: Float32Array;
  private readonly meta: Float32Array;
  private readonly free: number[] = [];
  private dirty = true;

  constructor(
    readonly strips: number,
    readonly pts: number,
    material: THREE.Material
  ) {
    const nv = strips * pts * 2;
    this.pos = new Float32Array(nv * 3);
    this.tan = new Float32Array(nv * 3);
    this.along = new Float32Array(nv);
    this.wid = new Float32Array(nv);
    this.col = new Float32Array(nv * 4);
    this.meta = new Float32Array(nv * 2);
    const side = new Float32Array(nv);
    const idx = new Uint32Array(strips * (pts - 1) * 6);
    let o = 0;
    for (let k = 0; k < strips; k++) {
      for (let i = 0; i < pts; i++) {
        const v = (k * pts + i) * 2;
        side[v] = -1;
        side[v + 1] = 1;
        this.tan[v * 3 + 2] = 1;
        this.tan[v * 3 + 5] = 1;
        if (i < pts - 1) {
          idx[o++] = v;
          idx[o++] = v + 1;
          idx[o++] = v + 2;
          idx[o++] = v + 1;
          idx[o++] = v + 3;
          idx[o++] = v + 2;
        }
      }
      this.free.push(strips - 1 - k);
    }
    const g = new THREE.BufferGeometry();
    const dyn = (a: Float32Array, n: number) => new THREE.BufferAttribute(a, n).setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('position', dyn(this.pos, 3));
    g.setAttribute('aTan', dyn(this.tan, 3));
    g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    g.setAttribute('aAlong', dyn(this.along, 1));
    g.setAttribute('aW', dyn(this.wid, 1));
    g.setAttribute('aCol', dyn(this.col, 4));
    g.setAttribute('aMeta', dyn(this.meta, 2));
    g.setIndex(new THREE.BufferAttribute(idx, 1));
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9;
  }

  alloc(): number {
    return this.free.length ? this.free.pop()! : -1;
  }

  release(k: number): void {
    if (k < 0) return;
    this.hide(k);
    this.free.push(k);
  }

  hide(k: number): void {
    if (k < 0) return;
    const base = k * this.pts * 2;
    for (let v = base; v < base + this.pts * 2; v++) {
      this.wid[v] = 0;
      this.col[v * 4 + 3] = 0;
    }
    this.dirty = true;
  }

  /** Writes strip k through n points: P xyz, W half-width, C rgba, U along-coordinate. */
  set(k: number, n: number, P: Float32Array, W: Float32Array, C: Float32Array, U: Float32Array, style: number, seed: number): void {
    if (k < 0) return;
    if (n < 2) {
      this.hide(k);
      return;
    }
    n = Math.min(n, this.pts);
    const base = k * this.pts;
    for (let i = 0; i < this.pts; i++) {
      const j = Math.min(i, n - 1);
      const a = Math.max(0, j - 1);
      const b = Math.min(n - 1, j + 1);
      let tx = P[a * 3] - P[b * 3];
      let ty = P[a * 3 + 1] - P[b * 3 + 1];
      let tz = P[a * 3 + 2] - P[b * 3 + 2];
      const l = Math.hypot(tx, ty, tz);
      if (l > 1e-4) {
        tx /= l;
        ty /= l;
        tz /= l;
      } else {
        tx = 0;
        ty = 0;
        tz = 1;
      }
      const live = i < n;
      for (let s = 0; s < 2; s++) {
        const v = (base + i) * 2 + s;
        this.pos[v * 3] = P[j * 3];
        this.pos[v * 3 + 1] = P[j * 3 + 1];
        this.pos[v * 3 + 2] = P[j * 3 + 2];
        this.tan[v * 3] = tx;
        this.tan[v * 3 + 1] = ty;
        this.tan[v * 3 + 2] = tz;
        this.along[v] = U[j];
        this.wid[v] = live ? W[j] : 0;
        this.col[v * 4] = C[j * 4];
        this.col[v * 4 + 1] = C[j * 4 + 1];
        this.col[v * 4 + 2] = C[j * 4 + 2];
        this.col[v * 4 + 3] = live ? C[j * 4 + 3] : 0;
        this.meta[v * 2] = style;
        this.meta[v * 2 + 1] = seed;
      }
    }
    this.dirty = true;
  }

  flush(): void {
    if (!this.dirty) return;
    this.dirty = false;
    const g = this.mesh.geometry;
    for (const name of ['position', 'aTan', 'aAlong', 'aW', 'aCol', 'aMeta']) {
      (g.getAttribute(name) as THREE.BufferAttribute).needsUpdate = true;
    }
  }

  clear(): void {
    for (let k = 0; k < this.strips; k++) this.hide(k);
  }
}

function makeStripMaterial(uTime: { value: number }): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uTime },
    vertexShader: STRIP_VERT,
    fragmentShader: STRIP_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
}

// ---------------------------------------------------------------------------------------------
// Oriented gate rings (hex warp gates, ice crystals, stars, flowers, spectra, fire coronas)
// ---------------------------------------------------------------------------------------------

const GATE = { hex: 0, crystal: 1, star: 2, flower: 3, spectrum: 4, fire: 5, shock: 6 } as const;

const GATE_VERT = /* glsl */ `
  attribute vec4 aG;   // birth, life, r0, r1
  attribute vec4 aK;   // kind, seed, spin, intensity
  attribute vec3 aCol;
  uniform float uTime;
  varying vec2 vUv;
  varying float vT;
  varying vec4 vK;
  varying vec3 vCol;
  varying vec3 vW;
  void main() {
    float age = uTime - aG.x;
    float t = age / aG.y;
    if (t < 0.0 || t > 1.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vT = 2.0;
      return;
    }
    float e = 1.0 - pow(1.0 - t, 2.6);
    float r = mix(aG.z, aG.w, e);
    float an = aK.z * age + aK.y * 6.2831;
    vec2 q = position.xy;
    vec2 rq = vec2(q.x * cos(an) - q.y * sin(an), q.x * sin(an) + q.y * cos(an)) * r;
    vec4 wp = modelMatrix * instanceMatrix * vec4(rq, 0.0, 1.0);
    vW = wp.xyz;
    vUv = q;
    vT = t;
    vK = aK;
    vCol = aCol;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const GATE_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec2 vUv;
  varying float vT;
  varying vec4 vK;
  varying vec3 vCol;
  varying vec3 vW;
  vec3 hsv(float h, float s, float v) {
    vec3 k = clamp(abs(mod(h * 6.0 + vec3(0.0, 4.0, 2.0), 6.0) - 3.0) - 1.0, 0.0, 1.0);
    return v * mix(vec3(1.0), k, s);
  }
  void main() {
    if (vT > 1.0) discard;
    vec2 p = vUv;
    float r = length(p);
    float an = atan(p.y, p.x);
    int k = int(vK.x + 0.5);
    float a = 0.0;
    vec3 col = vCol;
    if (k == 0) {
      vec2 q = abs(p);
      float h = max(q.x * 0.866 + q.y * 0.5, q.y);
      float line = exp(-pow((h - 0.84) * 34.0, 2.0));
      float inner = exp(-pow((h - 0.72) * 70.0, 2.0)) * 0.6;
      float seg = step(0.55, fract(an * 0.9549 + vK.y * 3.0));
      float ticks = exp(-pow((h - 0.95) * 60.0, 2.0)) * seg;
      float fill = smoothstep(0.84, 0.2, h) * 0.07;
      a = line + inner + ticks * 0.9 + fill;
      col = vCol * (0.9 + line * 0.4) + vec3(1.0) * line * 0.08;
    } else if (k == 6) {
      vec2 q = abs(p);
      float h = max(q.x * 0.866 + q.y * 0.5, q.y);
      float c1 = exp(-pow((h - 0.88) * 22.0, 2.0));
      float c2 = exp(-pow((h - 0.79) * 22.0, 2.0));
      float line = exp(-pow((h - 0.835) * 50.0, 2.0));
      col = vec3(0.15, 0.95, 1.0) * c1 * 1.2 + vec3(1.0, 0.2, 0.9) * c2 * 1.2 + vec3(1.0) * line * 0.4;
      a = max(c1, c2) + line * 0.5;
    } else if (k == 1) {
      float ring = exp(-pow((r - 0.62) * 30.0, 2.0));
      float sec = mod(an + 0.5236, 1.0472) - 0.5236;
      float spike = exp(-pow(sec * r * 16.0, 2.0)) * smoothstep(0.45, 0.62, r) * smoothstep(1.0, 0.82, r);
      vec2 qq = r * vec2(cos(sec), sin(sec));
      float tw = exp(-pow(abs(qq.y) - (qq.x - 0.72) * 0.9, 2.0) * 500.0) * step(0.72, qq.x) * smoothstep(0.92, 0.84, qq.x);
      a = ring + spike + tw;
      col = mix(vCol, vec3(1.0), ring * 0.4 + spike * 0.3);
    } else if (k == 2) {
      float sa = mod(an + 1.5708, 1.2566) - 0.6283;
      float tt = abs(sa) / 0.6283;
      float edge = mix(0.95, 0.42, tt);
      float d = r - edge;
      a = exp(-pow(d * 22.0, 2.0)) + 0.1 * step(d, 0.0);
      col = vCol + vec3(1.0) * exp(-pow(d * 50.0, 2.0)) * 0.6;
    } else if (k == 3) {
      float pr = 0.5 + 0.42 * abs(cos(an * 2.5 + vK.y * 3.0));
      float d = r - pr;
      a = exp(-pow(d * 20.0, 2.0)) + 0.12 * smoothstep(0.0, -0.3, d) + exp(-r * r * 60.0) * 0.8;
      col = mix(vCol, vec3(1.0, 0.95, 0.98), exp(-r * r * 40.0));
    } else if (k == 4) {
      float ring = exp(-pow((r - 0.8) * 16.0, 2.0));
      col = hsv(fract(an / 6.2831 + uTime * 0.5 + vK.y), 0.85, 1.0) * 1.5;
      a = ring + exp(-pow((r - 0.8) * 40.0, 2.0)) * 0.5;
    } else {
      float n = sin(an * 7.0 + uTime * 9.0 + vK.y * 20.0) * 0.5 + sin(an * 13.0 - uTime * 14.0) * 0.3;
      float d = r - (0.72 + n * 0.08);
      a = exp(-pow(d * 12.0, 2.0)) * (0.7 + 0.3 * n);
      col = mix(vec3(1.0, 0.35, 0.02), vec3(1.0, 0.9, 0.5), exp(-pow(d * 30.0, 2.0)));
    }
    float fade = pow(1.0 - vT, 1.6) * smoothstep(0.0, 0.06, vT);
    fade *= smoothstep(170.0, 430.0, distance(cameraPosition, vW));
    a *= fade * vK.w;
    if (a < 0.003) discard;
    gl_FragColor = vec4(col, clamp(a, 0.0, 1.0));
  }
`;

const Z_AXIS = new THREE.Vector3(0, 0, 1);

class Gates {
  readonly mesh: THREE.InstancedMesh;
  private readonly aG: THREE.InstancedBufferAttribute;
  private readonly aK: THREE.InstancedBufferAttribute;
  private readonly aCol: THREE.InstancedBufferAttribute;
  private readonly mat: THREE.ShaderMaterial;
  private cursor = 0;
  private time = 0;
  private aliveUntil = 0;
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly one = new THREE.Vector3(1, 1, 1);
  private readonly d = new THREE.Vector3();

  constructor(private readonly cap: number) {
    const geo = new THREE.PlaneGeometry(2, 2);
    const g = new Float32Array(cap * 4);
    for (let i = 0; i < cap; i++) {
      g[i * 4] = -1e6;
      g[i * 4 + 1] = 1;
    }
    this.aG = new THREE.InstancedBufferAttribute(g, 4).setUsage(THREE.DynamicDrawUsage);
    this.aK = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4).setUsage(THREE.DynamicDrawUsage);
    this.aCol = new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3).setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aG', this.aG);
    geo.setAttribute('aK', this.aK);
    geo.setAttribute('aCol', this.aCol);
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: GATE_VERT,
      fragmentShader: GATE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.mesh = new THREE.InstancedMesh(geo, this.mat, cap);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 9;
    this.mesh.visible = false;
  }

  spawn(pos: THREE.Vector3, dir: THREE.Vector3, kind: number, life: number, r0: number, r1: number, color: THREE.Color, spin: number, intensity = 1, delay = 0): void {
    const i = this.cursor;
    this.cursor = (i + 1) % this.cap;
    this.d.copy(dir);
    if (this.d.lengthSq() < 1e-6) this.d.set(0, 0, 1);
    this.q.setFromUnitVectors(Z_AXIS, this.d.normalize());
    this.m4.compose(pos, this.q, this.one);
    this.mesh.setMatrixAt(i, this.m4);
    this.mesh.instanceMatrix.needsUpdate = true;
    const birth = this.time + delay;
    this.aG.setXYZW(i, birth, life, r0, r1);
    this.aK.setXYZW(i, kind, Math.random(), spin, intensity);
    this.aCol.setXYZ(i, color.r, color.g, color.b);
    this.aG.needsUpdate = true;
    this.aK.needsUpdate = true;
    this.aCol.needsUpdate = true;
    this.aliveUntil = Math.max(this.aliveUntil, birth + life);
  }

  update(dt: number): void {
    this.time += dt;
    this.mat.uniforms.uTime.value = this.time;
    this.mesh.visible = this.time < this.aliveUntil;
  }

  clear(): void {
    for (let i = 0; i < this.cap; i++) this.aG.setX(i, -1e6);
    this.aG.needsUpdate = true;
    this.aliveUntil = 0;
    this.mesh.visible = false;
  }
}

// ---------------------------------------------------------------------------------------------
// Holographic afterimages of the car body (Prototype)
// ---------------------------------------------------------------------------------------------

const GHOSTS = 10;

const GHOST_VERT = /* glsl */ `
  attribute vec4 aG;   // birth, life, seed, growth
  attribute vec3 aV;   // drift velocity
  uniform float uTime;
  varying vec3 vN;
  varying vec3 vW;
  varying float vT;
  varying float vBehind;
  void main() {
    float age = uTime - aG.x;
    float t = age / aG.y;
    if (t < 0.0 || t > 1.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vT = 2.0;
      return;
    }
    vec3 p = position * (1.0 + aG.w * t);
    // glitch: thin horizontal slices jump sideways for a frame or two
    float band = floor(p.y * 0.2 + aG.z * 17.0);
    float tick = floor(uTime * 22.0);
    float hh = fract(sin(band * 91.7 + tick * 13.13 + aG.z * 7.0) * 43758.5453);
    p.x += step(0.78, hh) * (hh - 0.89) * 70.0 * (0.35 + t);
    vec4 wp = modelMatrix * instanceMatrix * vec4(p, 1.0);
    wp.xyz += aV * age;
    vN = normalize(mat3(modelMatrix * instanceMatrix) * normal);
    vW = wp.xyz;
    vT = t;
    vec3 carFwd = -normalize(mat3(modelMatrix * instanceMatrix) * vec3(0.0, 0.0, 1.0));
    vBehind = smoothstep(0.5, 0.85, dot(normalize(wp.xyz - cameraPosition), carFwd));
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const GHOST_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec3 vN;
  varying vec3 vW;
  varying float vT;
  varying float vBehind;
  void main() {
    if (vT > 1.0) discard;
    float fade = (1.0 - vT);
    fade *= fade * smoothstep(0.12, 0.42, vT);
    // from the chase camera the afterimages sit between you and your car: keep them faint there,
    // and gone entirely once the camera flies through them
    fade *= (1.0 - 0.85 * vBehind) * smoothstep(90.0, 240.0, distance(cameraPosition, vW));
#ifdef PREPASS
    if (fade < 0.04) discard;
    gl_FragColor = vec4(0.0);
#else
    vec3 V = normalize(cameraPosition - vW);
    float fr = pow(1.0 - abs(dot(normalize(vN), V)), 2.0);
    float scan = 0.5 + 0.5 * sin(vW.y * 1.4 - uTime * 50.0);
    float fine = 0.75 + 0.25 * sin(vW.y * 6.0 + uTime * 20.0);
    vec3 col = mix(vec3(0.15, 0.95, 1.0), vec3(1.0, 0.2, 0.9), clamp(vT * 1.4 + fr * 0.3 - 0.15, 0.0, 1.0));
    float a = (0.2 + fr * 1.1) * (0.45 + 0.55 * scan) * fine * fade;
    gl_FragColor = vec4(col * (0.9 + fr * 1.2), clamp(a, 0.0, 1.0));
#endif
  }
`;

class GhostPool {
  readonly mesh: THREE.InstancedMesh;
  /** depth-only pass of the same instances so only each afterimage's outer shell gets shaded */
  readonly depth: THREE.InstancedMesh;
  private geo: THREE.BufferGeometry;
  private readonly aG: THREE.InstancedBufferAttribute;
  private readonly aV: THREE.InstancedBufferAttribute;
  private cursor = 0;
  aliveUntil = 0;

  constructor(geo: THREE.BufferGeometry, mat: THREE.Material, depthMat: THREE.Material) {
    const g = new Float32Array(GHOSTS * 4);
    for (let i = 0; i < GHOSTS; i++) {
      g[i * 4] = -1e6;
      g[i * 4 + 1] = 1;
    }
    this.aG = new THREE.InstancedBufferAttribute(g, 4).setUsage(THREE.DynamicDrawUsage);
    this.aV = new THREE.InstancedBufferAttribute(new Float32Array(GHOSTS * 3), 3).setUsage(THREE.DynamicDrawUsage);
    this.geo = geo;
    geo.setAttribute('aG', this.aG);
    geo.setAttribute('aV', this.aV);
    this.mesh = new THREE.InstancedMesh(geo, mat, GHOSTS);
    this.mesh.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.mesh.frustumCulled = false;
    // drawn after the other effects so the depth pass never hides sparks behind an afterimage
    this.mesh.renderOrder = 11;
    this.mesh.visible = false;
    this.depth = new THREE.InstancedMesh(geo, depthMat, GHOSTS);
    this.depth.instanceMatrix = this.mesh.instanceMatrix;
    this.depth.frustumCulled = false;
    this.depth.renderOrder = 10;
    this.depth.visible = false;
  }

  setVisible(v: boolean): void {
    this.mesh.visible = v;
    this.depth.visible = v;
  }

  setGeometry(geo: THREE.BufferGeometry): void {
    if (geo === this.geo) return;
    geo.setAttribute('aG', this.aG);
    geo.setAttribute('aV', this.aV);
    this.mesh.geometry = geo;
    this.depth.geometry = geo;
    this.geo = geo;
  }

  spawn(m: THREE.Matrix4, birth: number, life: number, vel: THREE.Vector3, growth: number): void {
    const i = this.cursor;
    this.cursor = (i + 1) % GHOSTS;
    this.mesh.setMatrixAt(i, m);
    this.mesh.instanceMatrix.needsUpdate = true;
    this.aG.setXYZW(i, birth, life, Math.random(), growth);
    this.aV.setXYZ(i, vel.x, vel.y, vel.z);
    this.aG.needsUpdate = true;
    this.aV.needsUpdate = true;
    this.aliveUntil = Math.max(this.aliveUntil, birth + life);
  }

  clear(): void {
    for (let i = 0; i < GHOSTS; i++) this.aG.setX(i, -1e6);
    this.aG.needsUpdate = true;
    this.aliveUntil = 0;
    this.setVisible(false);
  }
}

// ---------------------------------------------------------------------------------------------
// Per-trail definitions
// ---------------------------------------------------------------------------------------------

interface StripDef {
  style: number;
  /** -1 = centre line, 0/1 = the two strands of a helix */
  strand: number;
  w0: number;
  w1: number;
  alpha: number;
  c0: THREE.Color;
  c1: THREE.Color;
  hel?: { r0: number; r1: number; w: number; w2: number };
  wave?: number;
}

interface KindDef {
  /** how long exhaust samples (and so the strips) live */
  life: number;
  /** how fast samples leave the nozzle */
  eject: number;
  /** upward drift of samples */
  rise: number;
  strips: StripDef[];
}

const C = (r: number, g: number, b: number) => new THREE.Color(r, g, b);
const WHITE = C(1, 1, 1);
const CYAN = C(0.15, 0.95, 1.0);
const MAGENTA = C(1.0, 0.2, 0.9);

const KINDS: Record<SpecialBoostKind, KindDef> = {
  prototype: {
    life: 0.42,
    eject: 650,
    rise: 0,
    strips: [
      { style: STYLE.energy, strand: 0, w0: 4, w1: 9, alpha: 1, c0: CYAN, c1: C(0.2, 0.5, 1.0), hel: { r0: 3, r1: 36, w: 55, w2: 8 } },
      { style: STYLE.energy, strand: 1, w0: 4, w1: 9, alpha: 1, c0: MAGENTA, c1: C(0.6, 0.2, 1.0), hel: { r0: 3, r1: 36, w: 55, w2: 8 } },
      { style: STYLE.beam, strand: -1, w0: 4, w1: 22, alpha: 0.65, c0: C(0.4, 0.85, 1.0), c1: C(0.75, 0.3, 1.0), wave: 2 },
    ],
  },
  hellfire: {
    life: 0.36,
    eject: 560,
    rise: 90,
    strips: [{ style: STYLE.fire, strand: -1, w0: 7, w1: 38, alpha: 1, c0: WHITE, c1: WHITE, wave: 7 }],
  },
  frostbite: {
    life: 0.46,
    eject: 520,
    rise: 0,
    strips: [{ style: STYLE.frost, strand: -1, w0: 6, w1: 34, alpha: 0.9, c0: WHITE, c1: WHITE, wave: 5 }],
  },
  storm: {
    life: 0.9,
    eject: 380,
    rise: 30,
    strips: [{ style: STYLE.energy, strand: 0, w0: 1.2, w1: 2.4, alpha: 0.55, c0: C(0.7, 0.75, 1.0), c1: C(0.5, 0.4, 1.0), hel: { r0: 2, r1: 30, w: 30, w2: -12 } }],
  },
  starfall: {
    life: 0.62,
    eject: 450,
    rise: 0,
    strips: [
      { style: STYLE.nebula, strand: -1, w0: 8, w1: 56, alpha: 1, c0: WHITE, c1: WHITE, wave: 10 },
      { style: STYLE.energy, strand: 0, w0: 1.2, w1: 2.6, alpha: 0.85, c0: C(1.0, 0.85, 0.5), c1: C(1.0, 0.6, 0.9), hel: { r0: 4, r1: 42, w: 22, w2: 4 } },
    ],
  },
  sakura: {
    life: 0.62,
    eject: 380,
    rise: 0,
    strips: [
      { style: STYLE.energy, strand: 0, w0: 1.6, w1: 3.2, alpha: 0.75, c0: C(1.0, 0.75, 0.88), c1: C(1.0, 0.5, 0.72), hel: { r0: 6, r1: 48, w: 20, w2: 6 } },
      { style: STYLE.energy, strand: 1, w0: 1.6, w1: 3.2, alpha: 0.75, c0: C(1.0, 0.92, 0.96), c1: C(1.0, 0.6, 0.8), hel: { r0: 6, r1: 48, w: 20, w2: 6 } },
    ],
  },
  prism: {
    life: 0.46,
    eject: 620,
    rise: 0,
    strips: [
      { style: STYLE.prism, strand: -1, w0: 4, w1: 26, alpha: 0.95, c0: WHITE, c1: WHITE, wave: 5 },
      { style: STYLE.energy, strand: 0, w0: 1.2, w1: 2.5, alpha: 0.8, c0: WHITE, c1: C(0.8, 0.9, 1.0), hel: { r0: 4, r1: 30, w: 40, w2: 10 } },
      { style: STYLE.energy, strand: 1, w0: 1.2, w1: 2.5, alpha: 0.8, c0: WHITE, c1: C(1.0, 0.85, 0.95), hel: { r0: 4, r1: 30, w: 40, w2: 10 } },
    ],
  },
};

const MAX_SAMPLES = 64;
const STRIP_PTS = 64;
const SAMPLE_DRAG = 1.4;

interface Sample {
  p: THREE.Vector3;
  v: THREE.Vector3;
  birth: number;
  f: THREE.Vector3;
  h: THREE.Vector3;
}

interface Bolt {
  k: number;
  birth: number;
  life: number;
  n: number;
  pts: Float32Array;
  col: THREE.Color;
  width: number;
  seed: number;
}

class CarState {
  kind: SpecialBoostKind;
  readonly samples: Sample[] = [];
  head = 0;
  count = 0;
  strips: number[] = [];
  ghosts: GhostPool | null = null;
  readonly acc = new Map<string, number>();
  wasBoosting = false;
  lastSeen = 0;
  readonly prevMid = new THREE.Vector3();
  readonly prevH = new THREE.Vector3();
  readonly prevF = new THREE.Vector3(0, 0, 1);
  hasPrev = false;
  readonly velEst = new THREE.Vector3();
  flip = 0;
  nextBolt = 0.05;
  sampleAcc = 1;
  seed = Math.random();

  constructor(kind: SpecialBoostKind) {
    this.kind = kind;
    for (let i = 0; i < MAX_SAMPLES; i++) {
      this.samples.push({ p: new THREE.Vector3(), v: new THREE.Vector3(), birth: -1e6, f: new THREE.Vector3(0, 0, 1), h: new THREE.Vector3() });
    }
  }

  /** i-th newest sample */
  at(i: number): Sample {
    return this.samples[(this.head - 1 - i + MAX_SAMPLES * 4) % MAX_SAMPLES];
  }

  push(): Sample {
    const s = this.samples[this.head];
    this.head = (this.head + 1) % MAX_SAMPLES;
    this.count = Math.min(this.count + 1, MAX_SAMPLES);
    return s;
  }
}

// scratch for strip building
const SP = new Float32Array(STRIP_PTS * 3);
const SW = new Float32Array(STRIP_PTS);
const SC = new Float32Array(STRIP_PTS * 4);
const SU = new Float32Array(STRIP_PTS);
const BOLT_PTS = 14;

// ---------------------------------------------------------------------------------------------
// The manager
// ---------------------------------------------------------------------------------------------

export class BoostFx {
  readonly group = new THREE.Group();
  private time = 0;
  private readonly uTime = { value: 0 };
  private readonly add = new GpuParticles(20000, THREE.AdditiveBlending, 9);
  private readonly alpha = new GpuParticles(9000, THREE.NormalBlending, 8);
  private readonly trails: StripBatch;
  private readonly boltBatch: StripBatch;
  private readonly gates = new Gates(160);
  private readonly ghostMat: THREE.ShaderMaterial;
  private readonly ghostDepthMat: THREE.ShaderMaterial;
  private readonly states = new Map<CarRenderer, CarState>();
  private readonly bolts: Bolt[] = [];

  private readonly sp = new ParticleSpec();
  private readonly tL = new THREE.Vector3();
  private readonly tR = new THREE.Vector3();
  private readonly tM = new THREE.Vector3();
  private readonly tH = new THREE.Vector3();
  private readonly tF = new THREE.Vector3();
  private readonly tU = new THREE.Vector3();
  private readonly tV = new THREE.Vector3();
  private readonly tVel = new THREE.Vector3();
  private readonly tP = new THREE.Vector3();
  private readonly tQ = new THREE.Vector3();
  private readonly tE = new THREE.Vector3();
  private readonly tA = new THREE.Vector3();
  private readonly tB = new THREE.Vector3();
  private readonly tC = new THREE.Color();
  private readonly sU = new THREE.Vector3();
  private readonly ghostM = new THREE.Matrix4();
  private readonly sV = new THREE.Vector3();
  private speed = 0;
  private dt = 0;
  private density = 1;
  private nozzleFlip = 0;

  constructor() {
    this.add.setNearFade(40, 170);
    this.alpha.setNearFade(40, 170);
    const stripMat = makeStripMaterial(this.uTime);
    this.trails = new StripBatch(48, STRIP_PTS, stripMat);
    this.boltBatch = new StripBatch(36, BOLT_PTS, stripMat);
    this.ghostMat = new THREE.ShaderMaterial({
      uniforms: { uTime: this.uTime },
      vertexShader: GHOST_VERT,
      fragmentShader: GHOST_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      depthFunc: THREE.LessEqualDepth,
      fog: false,
    });
    this.ghostDepthMat = new THREE.ShaderMaterial({
      uniforms: { uTime: this.uTime },
      vertexShader: GHOST_VERT,
      fragmentShader: GHOST_FRAG,
      defines: { PREPASS: 1 },
      transparent: true,
      colorWrite: false,
      depthWrite: true,
      fog: false,
    });
    this.group.add(this.alpha.mesh, this.add.mesh, this.trails.mesh, this.boltBatch.mesh, this.gates.mesh);
  }

  /** Called every frame for each car whose trail has a special effect, boosting or not. */
  emit(car: CarRenderer, kind: SpecialBoostKind, boosting: boolean, dt: number, carVel: THREE.Vector3, carFwd: THREE.Vector3, density = 1): void {
    let st = this.states.get(car);
    if (!st) {
      st = new CarState(kind);
      this.states.set(car, st);
    }
    if (st.kind !== kind) this.resetState(st, kind);
    st.lastSeen = this.time;
    const def = KINDS[kind];

    const L = this.tL.copy(car.exhaustWorldLeft);
    const R = this.tR.copy(car.exhaustWorldRight);
    const M = this.tM.copy(L).add(R).multiplyScalar(0.5);
    const H = this.tH.copy(R).sub(L).multiplyScalar(0.5);
    const F = this.tF.copy(carFwd);
    if (F.lengthSq() < 1e-6) F.set(0, 0, -1);
    F.normalize();

    // velocity: prefer the sim's, otherwise estimate from the exhaust's motion (remote cars)
    if (st.hasPrev && dt > 0) {
      this.tE.copy(M).sub(st.prevMid).divideScalar(dt);
      if (this.tE.lengthSq() < 6000 * 6000) st.velEst.lerp(this.tE, 1 - Math.exp(-dt * 12));
    }
    const vel = this.tVel.copy(carVel.lengthSq() > 1 ? carVel : st.velEst);
    this.speed = vel.length();
    this.dt = dt;
    this.density = density;

    // disk basis across the exhaust
    if (Math.abs(F.y) < 0.92) this.tU.set(0, 1, 0).cross(F).normalize();
    else this.tU.set(1, 0, 0).cross(F).normalize();
    this.tV.crossVectors(F, this.tU).normalize();

    // exhaust samples, interpolated between frames so curves stay smooth at any frame rate
    if (boosting && dt > 0) {
      const interval = Math.max(1 / 120, def.life / (MAX_SAMPLES - 4));
      const acc = st.sampleAcc + dt / interval;
      const n = Math.min(6, Math.floor(acc));
      st.sampleAcc = Math.min(acc - n, 1);
      for (let i = 1; i <= n; i++) {
        const f = i / n;
        const s = st.push();
        if (st.hasPrev && st.wasBoosting) {
          s.p.lerpVectors(st.prevMid, M, f);
          s.h.lerpVectors(st.prevH, H, f);
          s.f.lerpVectors(st.prevF, F, f).normalize();
        } else {
          s.p.copy(M);
          s.h.copy(H);
          s.f.copy(F);
        }
        s.birth = this.time - dt * (1 - f);
        s.v.copy(vel).multiplyScalar(0.35).addScaledVector(s.f, -def.eject);
      }
    }

    if (dt > 0) {
      switch (kind) {
        case 'prototype':
          this.prototype(car, st, boosting);
          break;
        case 'hellfire':
          this.hellfire(st, boosting);
          break;
        case 'frostbite':
          this.frostbite(st, boosting);
          break;
        case 'storm':
          this.storm(st, boosting);
          break;
        case 'starfall':
          this.starfall(st, boosting);
          break;
        case 'sakura':
          this.sakura(st, boosting);
          break;
        case 'prism':
          this.prism(st, boosting);
          break;
      }
    }

    this.buildStrips(st, def, boosting);

    st.wasBoosting = boosting;
    st.prevMid.copy(M);
    st.prevH.copy(H);
    st.prevF.copy(F);
    st.hasPrev = true;
  }

  update(dt: number): void {
    if (dt <= 0) return;
    this.time += dt;
    this.uTime.value = this.time;
    this.add.update(dt);
    this.alpha.update(dt);
    this.gates.update(dt);
    this.updateBolts();
    for (const [car, st] of this.states) {
      if (st.ghosts) st.ghosts.setVisible(this.time < st.ghosts.aliveUntil);
      // cars that stopped reporting (left the match, changed trail) release their strips
      if (this.time - st.lastSeen > 0.5) {
        this.releaseState(st);
        this.states.delete(car);
      }
    }
    this.trails.flush();
    this.boltBatch.flush();
  }

  clear(): void {
    this.add.clear();
    this.alpha.clear();
    this.gates.clear();
    for (const b of this.bolts) this.boltBatch.release(b.k);
    this.bolts.length = 0;
    for (const st of this.states.values()) {
      st.count = 0;
      for (const k of st.strips) this.trails.hide(k);
      st.ghosts?.clear();
    }
    this.trails.flush();
    this.boltBatch.flush();
  }

  /** dev/screenshot helper: whether anything is currently drawn */
  get activeCars(): number {
    return this.states.size;
  }

  private resetState(st: CarState, kind: SpecialBoostKind): void {
    for (const k of st.strips) this.trails.release(k);
    st.strips = [];
    st.kind = kind;
    st.count = 0;
    st.acc.clear();
    if (st.ghosts) st.ghosts.clear();
  }

  private releaseState(st: CarState): void {
    for (const k of st.strips) this.trails.release(k);
    st.strips = [];
    if (st.ghosts) {
      this.group.remove(st.ghosts.mesh, st.ghosts.depth);
      st.ghosts.mesh.dispose();
      st.ghosts.depth.dispose();
      st.ghosts = null;
    }
  }

  // ------------------------------------------------------------------ helpers

  /** integer spawn count for a per-second rate, carried between frames */
  private rate(st: CarState, key: string, perSec: number): number {
    const a = (st.acc.get(key) ?? 0) + this.dt * perSec * this.density;
    const n = Math.floor(a);
    st.acc.set(key, a - n);
    return Math.min(n, 40);
  }

  /** true once every `interval` seconds */
  private every(st: CarState, key: string, interval: number): boolean {
    let a = (st.acc.get(key) ?? 0) + this.dt;
    let fire = false;
    if (a >= interval) {
      fire = true;
      a = a > interval * 2 ? 0 : a - interval;
    }
    st.acc.set(key, a);
    return fire;
  }

  /** configure the shared particle spec from defaults (ParticleSpec.set keeps unset fields) */
  private S(o: Parameters<ParticleSpec['set']>[0]): ParticleSpec {
    const s = this.sp;
    s.life = 1;
    s.size0 = 10;
    s.size1 = 0;
    s.gravity = 0;
    s.drag = 0;
    s.stretch = 0;
    s.shape = PS.glow;
    s.alpha = 1;
    s.twinkle = 0;
    s.turb = 0;
    s.spin = 0;
    s.delay = 0;
    return s.set(o);
  }

  private nozzle(): THREE.Vector3 {
    return (this.nozzleFlip++ & 1) === 0 ? this.tL : this.tR;
  }

  /** emission point at a nozzle, smeared back along this frame's motion */
  private emitPos(src: THREE.Vector3, disk = 2.5): THREE.Vector3 {
    const a = Math.random() * TAU;
    const r = Math.sqrt(Math.random()) * disk;
    return this.tP
      .copy(src)
      .addScaledVector(this.tVel, -this.dt * Math.random())
      .addScaledVector(this.tU, Math.cos(a) * r)
      .addScaledVector(this.tV, Math.sin(a) * r);
  }

  /** backward ejection velocity with a cone spread */
  private ejectVel(min: number, span: number, inherit: number, cone: number): THREE.Vector3 {
    const a = Math.random() * TAU;
    const r = Math.random() * cone;
    return this.tQ
      .copy(this.tVel)
      .multiplyScalar(inherit)
      .addScaledVector(this.tF, -(min + Math.random() * span))
      .addScaledVector(this.tU, Math.cos(a) * r)
      .addScaledVector(this.tV, Math.sin(a) * r);
  }

  private emitAdd(p: THREE.Vector3, v: THREE.Vector3): void {
    this.add.emit(this.sp, p.x, p.y, p.z, v.x, v.y, v.z);
  }

  private emitAlpha(p: THREE.Vector3, v: THREE.Vector3): void {
    this.alpha.emit(this.sp, p.x, p.y, p.z, v.x, v.y, v.z);
  }

  /** world position of sample s at its current age, plus the strand offset */
  private samplePoint(st: CarState, def: KindDef, s: Sample, age: number, strip: StripDef | null, out: THREE.Vector3): THREE.Vector3 {
    const k = SAMPLE_DRAG;
    const e = (1 - Math.exp(-k * age)) / k;
    const gk = def.rise / k;
    out.set(s.p.x + s.v.x * e, s.p.y + gk * age + (s.v.y - gk) * e, s.p.z + s.v.z * e);
    if (!strip) return out;
    const u = Math.min(1, age / def.life);
    const f = s.f;
    if (Math.abs(f.y) < 0.92) this.sU.set(0, 1, 0).cross(f).normalize();
    else this.sU.set(1, 0, 0).cross(f).normalize();
    this.sV.crossVectors(f, this.sU);
    if (strip.hel && strip.strand >= 0) {
      const h = strip.hel;
      const phi = s.birth * h.w + age * h.w2 + strip.strand * Math.PI + st.seed * TAU;
      const r = h.r0 + (h.r1 - h.r0) * Math.pow(u, 0.6);
      const ox = Math.cos(phi) * r;
      const oy = Math.sin(phi) * r;
      // strands leave from their own nozzle, then wind into the helix
      const blend = Math.min(1, age / 0.06);
      const sgn = strip.strand === 0 ? -1 : 1;
      out.x += (this.sU.x * ox + this.sV.x * oy) * blend + s.h.x * sgn * (1 - blend);
      out.y += (this.sU.y * ox + this.sV.y * oy) * blend + s.h.y * sgn * (1 - blend);
      out.z += (this.sU.z * ox + this.sV.z * oy) * blend + s.h.z * sgn * (1 - blend);
    } else if (strip.wave) {
      const w = strip.wave * u;
      const a = Math.sin(s.birth * 13 + age * 4 + st.seed * 10) * w;
      const b = Math.cos(s.birth * 9 + st.seed * 7) * w * 0.6;
      out.addScaledVector(this.sU, a).addScaledVector(this.sV, b);
    }
    return out;
  }

  private buildStrips(st: CarState, def: KindDef, boosting: boolean): void {
    while (st.strips.length < def.strips.length) {
      const k = this.trails.alloc();
      if (k < 0) break;
      st.strips.push(k);
    }
    // alive samples, newest first
    let alive = 0;
    for (let i = 0; i < st.count; i++) {
      if (this.time - st.at(i).birth >= def.life) break;
      alive++;
    }
    st.count = alive;
    for (let si = 0; si < st.strips.length; si++) {
      const sd = def.strips[si];
      const k = st.strips[si];
      let n = 0;
      const put = (p: THREE.Vector3, age: number) => {
        const u = Math.min(1, age / def.life);
        SP[n * 3] = p.x;
        SP[n * 3 + 1] = p.y;
        SP[n * 3 + 2] = p.z;
        SW[n] = sd.w0 + (sd.w1 - sd.w0) * Math.pow(u, 0.8);
        this.tC.copy(sd.c0).lerp(sd.c1, u);
        SC[n * 4] = this.tC.r;
        SC[n * 4 + 1] = this.tC.g;
        SC[n * 4 + 2] = this.tC.b;
        SC[n * 4 + 3] = sd.alpha * Math.pow(1 - u, 1.3);
        SU[n] = u;
        n++;
      };
      if (boosting && alive > 0) {
        // head sits right on the exhaust
        if (sd.strand >= 0) this.tA.copy(this.tM).addScaledVector(this.tH, sd.strand === 0 ? -1 : 1);
        else this.tA.copy(this.tM);
        put(this.tA, 0);
      }
      for (let i = 0; i < alive && n < STRIP_PTS; i++) {
        const s = st.at(i);
        const age = this.time - s.birth;
        put(this.samplePoint(st, def, s, age, sd, this.tA), age);
      }
      this.trails.set(k, n, SP, SW, SC, SU, sd.style, st.seed + si * 0.37);
    }
  }

  /** a point along the trail (sample index i, optional strand) */
  private trailPoint(st: CarState, i: number, strand: number, out: THREE.Vector3): boolean {
    const def = KINDS[st.kind];
    if (st.count < 2) return false;
    i = Math.min(i, st.count - 1);
    const s = st.at(i);
    const sd = strand >= 0 ? (def.strips.find((d) => d.strand === strand) ?? null) : null;
    this.samplePoint(st, def, s, this.time - s.birth, sd, out);
    return true;
  }

  private spawnBolt(a: THREE.Vector3, b: THREE.Vector3, col: THREE.Color, life: number, width: number, jag: number): void {
    const k = this.boltBatch.alloc();
    if (k < 0) return;
    const pts = new Float32Array(BOLT_PTS * 3);
    const d = this.tE.copy(b).sub(a);
    const len = d.length();
    if (len < 1) {
      this.boltBatch.release(k);
      return;
    }
    d.divideScalar(len);
    const u = this.tB.set(0, 1, 0);
    if (Math.abs(d.y) > 0.9) u.set(1, 0, 0);
    u.cross(d).normalize();
    const v = this.tQ.crossVectors(d, u);
    let wu = 0;
    let wv = 0;
    for (let i = 0; i < BOLT_PTS; i++) {
      const t = i / (BOLT_PTS - 1);
      wu = wu * 0.45 + (Math.random() * 2 - 1);
      wv = wv * 0.45 + (Math.random() * 2 - 1);
      const env = Math.sin(Math.PI * t) * jag * len;
      pts[i * 3] = a.x + (b.x - a.x) * t + (u.x * wu + v.x * wv) * env;
      pts[i * 3 + 1] = a.y + (b.y - a.y) * t + (u.y * wu + v.y * wv) * env;
      pts[i * 3 + 2] = a.z + (b.z - a.z) * t + (u.z * wu + v.z * wv) * env;
    }
    this.bolts.push({ k, birth: this.time, life, n: BOLT_PTS, pts, col: col.clone(), width, seed: Math.random() });
  }

  private updateBolts(): void {
    for (let i = this.bolts.length - 1; i >= 0; i--) {
      const b = this.bolts[i];
      const t = (this.time - b.birth) / b.life;
      if (t >= 1) {
        this.boltBatch.release(b.k);
        this.bolts.splice(i, 1);
        continue;
      }
      const flick = Math.random() < 0.25 ? 0.35 : 1;
      const a = (1 - t) * flick;
      for (let j = 0; j < b.n; j++) {
        SW[j] = b.width * (1 - 0.4 * (j / (b.n - 1)));
        SC[j * 4] = b.col.r;
        SC[j * 4 + 1] = b.col.g;
        SC[j * 4 + 2] = b.col.b;
        SC[j * 4 + 3] = a;
        SU[j] = j / (b.n - 1);
      }
      this.boltBatch.set(b.k, b.n, b.pts, SW, SC, SU, STYLE.bolt, b.seed);
    }
  }

  private flash(p: THREE.Vector3, size: number, life: number, color: number, gain: number): void {
    this.S({ life, size0: size, size1: size * 1.3, c0: color, shape: PS.glow, alpha: 0.9, gain });
    this.add.emit(this.sp, p.x, p.y, p.z, 0, 0, 0);
  }

  /** radial burst in the exhaust plane, used for ignition effects */
  private ringBurst(n: number, speed: number, pool: GpuParticles): void {
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + Math.random() * 0.2;
      const s = speed * rnd(0.6, 1.1);
      this.tQ
        .copy(this.tU)
        .multiplyScalar(Math.cos(a) * s)
        .addScaledVector(this.tV, Math.sin(a) * s)
        .addScaledVector(this.tF, -rnd(80, 260))
        .addScaledVector(this.tVel, 0.5);
      pool.emit(this.sp, this.tM.x, this.tM.y, this.tM.z, this.tQ.x, this.tQ.y, this.tQ.z);
    }
  }

  private gateAt(back: number): THREE.Vector3 {
    return this.tA.copy(this.tM).addScaledVector(this.tF, -back);
  }

  // ------------------------------------------------------------------ PROTOTYPE

  private prototype(car: CarRenderer, st: CarState, boosting: boolean): void {
    if (!boosting) return;
    const sup = this.speed > 2100;
    const sp = this.sp;

    if (!st.wasBoosting) {
      // ignition: a chromatic hex shock and a ring of sparks
      this.gates.spawn(this.tM, this.tF, GATE.shock, 0.5, 12, 130, CYAN, 1.5, 1.3);
      this.gates.spawn(this.tM, this.tF, GATE.hex, 0.4, 8, 70, MAGENTA, -2.5, 1.0, 0.05);
      this.S({ life: 0.32, size0: 2.2, size1: 0.5, c0: 0xffffff, c1: 0x22d3ee, gravity: -200, drag: 3.2, stretch: 0.03, shape: PS.streak, gain: 2.4 });
      this.ringBurst(36, 800, this.add);
      this.S({ life: 0.32, size0: 2.2, size1: 0.5, c0: 0xffffff, c1: 0xe040fb, gravity: -200, drag: 3.2, stretch: 0.03, shape: PS.streak, gain: 2.4 });
      this.ringBurst(36, 700, this.add);
      this.flash(this.tM, 46, 0.14, 0xbff6ff, 1.1);
    }

    // nozzle flares: four-point stars and coloured glows
    const fl = this.rate(st, 'flare', 40);
    for (let i = 0; i < fl; i++) {
      for (let j = 0; j < 2; j++) {
        const nz = j === 0 ? this.tL : this.tR;
        this.S({ life: 0.06, size0: rnd(7, 11), size1: 4, c0: 0xffffff, c1: j === 0 ? 0x22e6ff : 0xff3df0, shape: PS.star, spin: 3, gain: 1.2, alpha: 0.7 });
        this.add.emit(sp, nz.x, nz.y, nz.z, this.tVel.x, this.tVel.y, this.tVel.z);
        this.S({ life: 0.07, size0: 8, size1: 6, c0: j === 0 ? 0x40e8ff : 0xff40e0, shape: PS.glow, gain: 0.9, alpha: 0.6 });
        this.add.emit(sp, nz.x, nz.y, nz.z, this.tVel.x, this.tVel.y, this.tVel.z);
      }
    }

    // electric sparks
    const ns = this.rate(st, 'spark', sup ? 420 : 280);
    for (let i = 0; i < ns; i++) {
      const cy = Math.random() < 0.5;
      this.S({ life: rnd(0.16, 0.32), size0: rnd(1.2, 2.2), size1: 0.3, c0: cy ? 0xb8f6ff : 0xffc2f6, c1: cy ? 0x22d3ee : 0xe040fb, gravity: -260, drag: 2.6, stretch: 0.028, shape: PS.streak, gain: 1.7 });
      this.emitAdd(this.emitPos(this.nozzle()), this.ejectVel(380, 520, 0.42, 140));
    }

    // glitch pixels: each one a cyan/magenta pair split apart like a broken screen
    const np = this.rate(st, 'pix', sup ? 130 : 85);
    for (let i = 0; i < np; i++) {
      const p = this.emitPos(this.nozzle(), 6);
      const v = this.ejectVel(220, 420, 0.4, 170);
      const size = rnd(2.4, 4.2);
      const off = rnd(1.4, 3.2);
      const life = rnd(0.25, 0.45);
      this.S({ life, size0: size, size1: size * 0.5, c0: 0x22e6ff, drag: 3.0, shape: PS.square, gain: 1.8 });
      this.add.emit(sp, p.x - this.tU.x * off, p.y - this.tU.y * off, p.z - this.tU.z * off, v.x, v.y, v.z);
      this.S({ life, size0: size, size1: size * 0.5, c0: 0xff3df0, drag: 3.0, shape: PS.square, gain: 1.8 });
      this.add.emit(sp, p.x + this.tU.x * off, p.y + this.tU.y * off, p.z + this.tU.z * off, v.x, v.y, v.z);
    }

    // drifting hex motes
    const nh = this.rate(st, 'hex', 26);
    for (let i = 0; i < nh; i++) {
      this.S({ life: rnd(0.35, 0.55), size0: rnd(4, 6), size1: rnd(8, 12), c0: Math.random() < 0.5 ? 0x5ef0ff : 0xc36bff, drag: 3.2, shape: PS.hex, spin: rnd(-3, 3), turb: 8, gain: 1.4, alpha: 0.8 });
      this.emitAdd(this.emitPos(this.tM, 10), this.ejectVel(160, 300, 0.4, 90));
    }

    // hex warp gates the car punches through
    if (this.every(st, 'gate', sup ? 0.06 : 0.085)) {
      st.flip ^= 1;
      this.gates.spawn(this.gateAt(6), this.tF, GATE.hex, 0.45, 10, rnd(40, 52), st.flip ? CYAN : MAGENTA, st.flip ? 2.4 : -2.4, 0.85);
    }
    if (sup && this.every(st, 'shock', 0.32)) {
      this.gates.spawn(this.gateAt(20), this.tF, GATE.shock, 0.45, 20, 115, WHITE, 0.8, 0.8);
    }

    // holographic afterimages
    if (this.every(st, 'ghost', sup ? 0.04 : 0.06)) this.spawnGhost(car, st, sup ? 0.36 : 0.3);

    // lightning arcs: nozzle to helix, between nozzles, and out into the trail
    if (this.every(st, 'bolt', st.nextBolt)) {
      st.nextBolt = rnd(0.035, 0.1);
      const roll = Math.random();
      const col = Math.random() < 0.5 ? C(0.4, 0.95, 1.0) : C(1.0, 0.45, 0.95);
      if (roll < 0.5 && this.trailPoint(st, Math.floor(rnd(4, 22)), Math.random() < 0.5 ? 0 : 1, this.tB)) {
        this.spawnBolt(this.nozzle(), this.tB.clone(), col, rnd(0.07, 0.12), rnd(1.6, 2.4), 0.12);
      } else if (roll < 0.75) {
        const mid = this.tE.copy(this.tM).addScaledVector(this.tF, -rnd(10, 30)).addScaledVector(this.tV, rnd(-8, 8));
        const m = mid.clone();
        this.spawnBolt(this.tL, m, col, 0.08, 1.4, 0.18);
        this.spawnBolt(m, this.tR, col, 0.08, 1.4, 0.18);
      } else {
        const end = this.tE
          .copy(this.tM)
          .addScaledVector(this.tF, -rnd(70, 150))
          .addScaledVector(this.tU, rnd(-45, 45))
          .addScaledVector(this.tV, rnd(-45, 45))
          .addScaledVector(this.tVel, -0.02);
        this.spawnBolt(this.nozzle(), end.clone(), col, rnd(0.08, 0.13), rnd(1.6, 2.6), 0.16);
      }
    }
  }

  private spawnGhost(car: CarRenderer, st: CarState, life: number): void {
    const geo = car.getGhostGeometry();
    if (!geo) return;
    if (!st.ghosts) {
      st.ghosts = new GhostPool(geo, this.ghostMat, this.ghostDepthMat);
      this.group.add(st.ghosts.depth, st.ghosts.mesh);
    } else {
      st.ghosts.setGeometry(geo);
    }
    car.group.updateWorldMatrix(true, false);
    const drift = Math.max(160, 620 - this.speed * 0.25);
    const v = this.tQ
      .copy(this.tF)
      .multiplyScalar(-rnd(drift * 0.85, drift * 1.15))
      .addScaledVector(this.tU, rnd(-25, 25))
      .addScaledVector(this.tV, rnd(-15, 15));
    this.ghostM.copy(car.group.matrixWorld);
    this.ghostM.elements[12] -= this.tF.x * 18;
    this.ghostM.elements[13] -= this.tF.y * 18;
    this.ghostM.elements[14] -= this.tF.z * 18;
    st.ghosts.spawn(this.ghostM, this.time, life, v, 0.1);
  }

  // ------------------------------------------------------------------ HELLFIRE

  private hellfire(st: CarState, boosting: boolean): void {
    if (!boosting) return;
    if (!st.wasBoosting) {
      this.S({ life: 0.4, size0: 10, size1: 24, c0: 0xfff1b0, c1: 0xff3a00, drag: 3.0, gravity: 160, stretch: 0.04, shape: PS.flame, gain: 1.6 });
      this.ringBurst(30, 520, this.add);
      this.gates.spawn(this.tM, this.tF, GATE.fire, 0.5, 10, 90, C(1, 0.5, 0.1), 2, 1.2);
      this.flash(this.tM, 80, 0.18, 0xffa040, 1.6);
    }
    // licking flame tongues
    const nf = this.rate(st, 'flame', 170);
    for (let i = 0; i < nf; i++) {
      this.S({ life: rnd(0.2, 0.34), size0: rnd(6, 9), size1: rnd(16, 24), c0: 0xfff1b0, c1: Math.random() < 0.5 ? 0xff4a00 : 0xd81e00, gravity: 140, drag: 2.4, stretch: 0.05, shape: PS.flame, turb: 6, gain: 1.6 });
      this.emitAdd(this.emitPos(this.nozzle(), 3), this.ejectVel(380, 380, 0.42, 70));
    }
    // fireballs
    const nb = this.rate(st, 'ball', 40);
    for (let i = 0; i < nb; i++) {
      this.S({ life: rnd(0.28, 0.42), size0: rnd(10, 14), size1: rnd(30, 42), c0: 0xffb030, c1: 0x801000, gravity: 120, drag: 2.0, shape: PS.smoke, turb: 10, gain: 1.2, alpha: 0.8 });
      this.emitAdd(this.emitPos(this.tM, 6), this.ejectVel(240, 260, 0.4, 60));
    }
    // thick black smoke rolling up behind the fire
    const nk = this.rate(st, 'smoke', 48);
    for (let i = 0; i < nk; i++) {
      this.S({ life: rnd(0.9, 1.25), size0: rnd(12, 18), size1: rnd(70, 95), c0: 0x2a120a, c1: 0x0a0a0a, gravity: 80, drag: 1.8, shape: PS.smoke, turb: 20, alpha: 0.72, delay: 0.07 });
      this.emitAlpha(this.emitPos(this.tM, 8), this.ejectVel(200, 220, 0.38, 70));
    }
    // swirling embers
    const ne = this.rate(st, 'ember', 95);
    for (let i = 0; i < ne; i++) {
      this.S({ life: rnd(0.8, 1.3), size0: rnd(1.8, 3.0), size1: 0.6, c0: 0xffd27a, c1: 0xff3300, gravity: 110, drag: 1.4, shape: PS.ember, turb: 34, twinkle: 0.4, gain: 2.0 });
      this.emitAdd(this.emitPos(this.nozzle(), 5), this.ejectVel(260, 420, 0.4, 190));
    }
    if (this.every(st, 'gate', 0.2)) this.gates.spawn(this.gateAt(8), this.tF, GATE.fire, 0.4, 8, 38, C(1, 0.5, 0.1), 3, 0.9);
  }

  // ------------------------------------------------------------------ FROSTBITE

  private frostbite(st: CarState, boosting: boolean): void {
    if (!boosting) return;
    if (!st.wasBoosting) {
      this.S({ life: 0.6, size0: 6, size1: 3, c0: 0xf0fbff, c1: 0x7cc8ff, gravity: -500, drag: 2.4, shape: PS.shard, spin: 10, alpha: 0.95 });
      this.ringBurst(32, 520, this.alpha);
      this.gates.spawn(this.tM, this.tF, GATE.crystal, 0.6, 10, 100, C(0.7, 0.92, 1.0), 1.2, 1.2);
      this.flash(this.tM, 70, 0.18, 0xd8f3ff, 1.5);
    }
    // ice shards tumbling and falling
    const nsh = this.rate(st, 'shard', 75);
    for (let i = 0; i < nsh; i++) {
      this.S({ life: rnd(0.45, 0.7), size0: rnd(3.5, 6.0), size1: 2.2, c0: 0xf0fbff, c1: 0x7cc8ff, gravity: -380, drag: 2.0, shape: PS.shard, spin: rnd(-10, 10), alpha: 0.92 });
      this.emitAlpha(this.emitPos(this.nozzle(), 4), this.ejectVel(260, 380, 0.42, 150));
    }
    // snowflakes
    const nfl = this.rate(st, 'flake', 42);
    for (let i = 0; i < nfl; i++) {
      this.S({ life: rnd(1.0, 1.5), size0: rnd(5, 8), size1: 4, c0: 0xffffff, c1: 0xa8e4ff, gravity: -60, drag: 2.6, shape: PS.flake, spin: rnd(-2, 2), turb: 22, twinkle: 0.3, gain: 1.4 });
      this.emitAdd(this.emitPos(this.tM, 10), this.ejectVel(160, 260, 0.4, 160));
    }
    // frost mist
    const nm = this.rate(st, 'mist', 46);
    for (let i = 0; i < nm; i++) {
      this.S({ life: rnd(0.7, 1.0), size0: rnd(10, 14), size1: rnd(50, 66), c0: 0xe4f6ff, c1: 0xb0dcf5, gravity: 20, drag: 2.2, shape: PS.smoke, turb: 14, alpha: 0.38 });
      this.emitAlpha(this.emitPos(this.tM, 6), this.ejectVel(160, 200, 0.38, 70));
    }
    // glints
    const ng = this.rate(st, 'glint', 60);
    for (let i = 0; i < ng; i++) {
      this.S({ life: rnd(0.18, 0.3), size0: rnd(5, 8), size1: 0, c0: 0xffffff, c1: 0xbfeaff, drag: 3.0, shape: PS.star, twinkle: 0.8, gain: 2.4 });
      this.emitAdd(this.emitPos(this.nozzle(), 6), this.ejectVel(200, 400, 0.42, 140));
    }
    if (this.every(st, 'gate', 0.16)) this.gates.spawn(this.gateAt(8), this.tF, GATE.crystal, 0.45, 8, 34, C(0.7, 0.92, 1.0), 1.5, 0.9);
  }

  // ------------------------------------------------------------------ STORM CHASER

  private storm(st: CarState, boosting: boolean): void {
    const sp = this.sp;
    if (boosting && !st.wasBoosting) {
      // thunderclap
      this.flash(this.tM, 70, 0.14, 0xd6deff, 1.4);
      for (let i = 0; i < 3; i++) {
        const end = this.tE
          .copy(this.tM)
          .addScaledVector(this.tF, -rnd(60, 160))
          .addScaledVector(this.tU, rnd(-80, 80))
          .addScaledVector(this.tV, rnd(-50, 80));
        this.spawnBolt(this.tM, end.clone(), C(0.6, 0.7, 1.0), 0.14, 2.6, 0.18);
      }
    }
    if (boosting) {
      // dark storm clouds
      const nc = this.rate(st, 'cloud', 56);
      for (let i = 0; i < nc; i++) {
        const g = Math.random();
        this.S({ life: rnd(1.0, 1.4), size0: rnd(16, 22), size1: rnd(80, 105), c0: g < 0.5 ? 0x3a4458 : 0x2c3346, c1: 0x161a24, gravity: 25, drag: 2.0, shape: PS.smoke, turb: 20, alpha: 0.8 });
        this.emitAlpha(this.emitPos(this.tM, 8), this.ejectVel(170, 220, 0.38, 80));
      }
      // electric crackle at the nozzles
      const ns = this.rate(st, 'spark', 150);
      for (let i = 0; i < ns; i++) {
        this.S({ life: rnd(0.12, 0.22), size0: rnd(1.2, 2.0), size1: 0.3, c0: 0xffffff, c1: 0x9fb4ff, gravity: -200, drag: 2.8, stretch: 0.03, shape: PS.spark, gain: 2.2 });
        this.emitAdd(this.emitPos(this.nozzle(), 3), this.ejectVel(300, 500, 0.42, 200));
      }
    }
    if (st.count < 4) return;
    // lightning flickering inside the cloud trail
    if (this.every(st, 'flash', st.nextBolt * 1.4)) {
      if (this.trailPoint(st, Math.floor(rnd(8, st.count - 1)), -1, this.tB)) {
        this.flash(this.tB.addScaledVector(this.tU, rnd(-30, 30)), rnd(36, 60), 0.1, 0xc7d2ff, 0.9);
      }
    }
    if (this.every(st, 'bolt', st.nextBolt)) {
      st.nextBolt = rnd(0.05, 0.14);
      const col = Math.random() < 0.6 ? C(0.62, 0.72, 1.0) : C(0.8, 0.55, 1.0);
      const i0 = Math.floor(rnd(6, st.count - 1));
      if (this.trailPoint(st, i0, -1, this.tB)) {
        const ground = this.tB.y < 700 && Math.random() < 0.35;
        if (ground) {
          // strike the ground below the trail
          const a = this.tB.clone();
          const g = new THREE.Vector3(a.x + rnd(-90, 90), 3, a.z + rnd(-90, 90));
          this.spawnBolt(a, g, col, rnd(0.12, 0.18), rnd(2.4, 3.4), 0.12);
          this.flash(g, 55, 0.16, 0xc7d2ff, 1.2);
          this.S({ life: 0.4, size0: 2, size1: 0.4, c0: 0xffffff, c1: 0x9fb4ff, gravity: -900, drag: 1.2, stretch: 0.03, shape: PS.spark, gain: 2.2 });
          for (let i = 0; i < 14; i++) this.add.emit(sp, g.x, g.y + 2, g.z, rnd(-260, 260), rnd(180, 460), rnd(-260, 260));
        } else if (boosting) {
          this.spawnBolt(this.nozzle(), this.tB.clone(), col, rnd(0.08, 0.14), rnd(1.8, 2.8), 0.14);
        } else {
          const j = Math.floor(rnd(4, st.count - 1));
          if (this.trailPoint(st, j, -1, this.tE)) this.spawnBolt(this.tB.clone(), this.tE.clone(), col, 0.1, 2, 0.2);
        }
      }
    }
    // rain falling out of the clouds
    const nr = this.rate(st, 'rain', 130);
    for (let i = 0; i < nr; i++) {
      if (!this.trailPoint(st, Math.floor(rnd(6, st.count - 1)), -1, this.tB)) break;
      this.tB.x += rnd(-40, 40);
      this.tB.z += rnd(-40, 40);
      this.tB.y -= rnd(0, 20);
      this.S({ life: rnd(0.35, 0.5), size0: 1.1, size1: 0.9, c0: 0x9fb8e8, gravity: -1500, drag: 0.4, stretch: 0.03, shape: PS.streak, gain: 0.7, alpha: 0.7 });
      this.add.emit(sp, this.tB.x, this.tB.y, this.tB.z, rnd(-20, 20), -380, rnd(-20, 20));
    }
  }

  // ------------------------------------------------------------------ STARFALL

  private starfall(st: CarState, boosting: boolean): void {
    if (!boosting) return;
    const starCols = [0xffffff, 0xfff1c4, 0xbdf3ff, 0xffc4ec, 0xd9c2ff];
    if (!st.wasBoosting) {
      this.S({ life: 0.9, size0: 9, size1: 3, c0: 0xffffff, c1: 0xffe08a, drag: 3.0, shape: PS.star, twinkle: 0.6, gain: 2.2 });
      this.ringBurst(30, 420, this.add);
      this.gates.spawn(this.tM, this.tF, GATE.star, 0.7, 10, 90, C(1.0, 0.85, 0.5), 1, 1.2);
      this.flash(this.tM, 70, 0.18, 0xe9d5ff, 1.5);
    }
    // twinkling stars left hanging in the air
    const ns = this.rate(st, 'star', 58);
    for (let i = 0; i < ns; i++) {
      const c = starCols[(Math.random() * starCols.length) | 0];
      this.S({ life: rnd(1.0, 1.6), size0: rnd(6, 10), size1: 2.5, c0: c, drag: 3.6, shape: PS.star, spin: rnd(-0.6, 0.6), twinkle: 0.85, gain: 2.0 });
      this.emitAdd(this.emitPos(this.tM, 12), this.ejectVel(140, 320, 0.4, 210));
    }
    // shooting stars
    const nsh = this.rate(st, 'shoot', 14);
    for (let i = 0; i < nsh; i++) {
      this.S({ life: rnd(0.4, 0.6), size0: rnd(2.0, 3.0), size1: 0.6, c0: 0xfff4c8, c1: 0xffb347, drag: 0.6, gravity: -60, stretch: 0.06, shape: PS.streak, gain: 2.4 });
      this.emitAdd(this.emitPos(this.tM, 6), this.ejectVel(600, 600, 0.3, 520));
    }
    // star dust
    const nd = this.rate(st, 'dust', 150);
    for (let i = 0; i < nd; i++) {
      this.S({ life: rnd(0.5, 0.9), size0: rnd(1.6, 2.6), size1: 0.4, c0: Math.random() < 0.5 ? 0xb28bff : 0x5eead4, drag: 2.6, shape: PS.glow, turb: 10, gain: 1.3 });
      this.emitAdd(this.emitPos(this.nozzle(), 4), this.ejectVel(240, 360, 0.42, 120));
    }
    if (this.every(st, 'gate', 0.3)) this.gates.spawn(this.gateAt(8), this.tF, GATE.star, 0.55, 6, 30, C(1.0, 0.85, 0.5), 1.4, 0.9);
  }

  // ------------------------------------------------------------------ SAKURA STORM

  private sakura(st: CarState, boosting: boolean): void {
    if (!boosting) return;
    if (!st.wasBoosting) {
      this.S({ life: 1.4, size0: 5, size1: 4, c0: 0xffc4dd, c1: 0xff8fbf, gravity: -40, drag: 2.4, shape: PS.petal, spin: 5, turb: 24, alpha: 0.95 });
      this.ringBurst(40, 460, this.alpha);
      this.gates.spawn(this.tM, this.tF, GATE.flower, 0.8, 10, 90, C(1.0, 0.6, 0.8), 0.8, 1.2);
    }
    // petals
    const np = this.rate(st, 'petal', 80);
    for (let i = 0; i < np; i++) {
      const white = Math.random() < 0.15;
      this.S({ life: rnd(1.2, 1.8), size0: rnd(3.6, 5.2), size1: 3.6, c0: white ? 0xfff2f7 : 0xffc4dd, c1: white ? 0xffe0ec : 0xff8fbf, gravity: -45, drag: 2.2, shape: PS.petal, spin: rnd(-6, 6), turb: 26, alpha: 0.95 });
      this.emitAlpha(this.emitPos(this.tM, 10), this.ejectVel(160, 300, 0.4, 170));
    }
    // soft pink mist
    const nm = this.rate(st, 'mist', 30);
    for (let i = 0; i < nm; i++) {
      this.S({ life: rnd(0.6, 0.9), size0: rnd(10, 14), size1: rnd(40, 52), c0: 0xffd6e8, c1: 0xffb3d1, drag: 2.2, shape: PS.smoke, turb: 12, alpha: 0.32 });
      this.emitAlpha(this.emitPos(this.tM, 6), this.ejectVel(140, 180, 0.38, 60));
    }
    // golden pollen
    const ng = this.rate(st, 'pollen', 60);
    for (let i = 0; i < ng; i++) {
      this.S({ life: rnd(0.7, 1.1), size0: rnd(1.8, 2.6), size1: 0.6, c0: 0xffe7a3, drag: 2.4, shape: PS.glow, turb: 15, twinkle: 0.6, gain: 1.8 });
      this.emitAdd(this.emitPos(this.nozzle(), 6), this.ejectVel(200, 300, 0.4, 150));
    }
    if (this.every(st, 'gate', 0.28)) this.gates.spawn(this.gateAt(8), this.tF, GATE.flower, 0.6, 6, 32, C(1.0, 0.6, 0.8), 1.5, 0.9);
  }

  // ------------------------------------------------------------------ PRISM

  private prism(st: CarState, boosting: boolean): void {
    if (!boosting) return;
    const sp = this.sp;
    if (!st.wasBoosting) {
      for (let h = 0; h < 6; h++) {
        this.tC.setHSL(h / 6, 1, 0.6);
        this.S({ life: 0.4, size0: 2.2, size1: 0.5, drag: 3, stretch: 0.03, shape: PS.streak, gain: 2.2 });
        sp.c0.copy(this.tC);
        sp.c1.copy(this.tC);
        this.ringBurst(10, 700, this.add);
      }
      this.gates.spawn(this.tM, this.tF, GATE.spectrum, 0.5, 10, 110, WHITE, 1, 1.2);
      this.flash(this.tM, 70, 0.16, 0xffffff, 1.5);
    }
    const hue0 = (this.time * 0.6) % 1;
    // rainbow shards
    const ns = this.rate(st, 'shard', 70);
    for (let i = 0; i < ns; i++) {
      this.tC.setHSL((hue0 + Math.random() * 0.4) % 1, 1, 0.62);
      this.S({ life: rnd(0.45, 0.7), size0: rnd(4, 6), size1: 2.5, drag: 2.4, gravity: -120, shape: PS.shard, spin: rnd(-8, 8), gain: 1.6 });
      sp.c0.copy(this.tC);
      sp.c1.copy(this.tC);
      this.emitAdd(this.emitPos(this.nozzle(), 4), this.ejectVel(220, 360, 0.42, 150));
    }
    // glitter
    const ng = this.rate(st, 'glitter', 70);
    for (let i = 0; i < ng; i++) {
      this.tC.setHSL(Math.random(), 0.9, 0.75);
      this.S({ life: rnd(0.35, 0.55), size0: rnd(4, 6), size1: 0, drag: 3, shape: PS.star, twinkle: 0.7, gain: 2.2 });
      sp.c0.copy(this.tC);
      sp.c1.copy(this.tC);
      this.emitAdd(this.emitPos(this.tM, 10), this.ejectVel(160, 360, 0.42, 160));
    }
    // dispersion: white light splitting into a fan of seven colours
    if (this.every(st, 'fan', 0.11)) {
      const spin = this.time * 3;
      const ax = Math.cos(spin);
      const ay = Math.sin(spin);
      for (let h = 0; h < 7; h++) {
        this.tC.setHSL(h / 7, 1, 0.6);
        this.S({ life: 0.32, size0: 2.2, size1: 1.2, drag: 1.2, stretch: 0.05, shape: PS.streak, gain: 2.4 });
        sp.c0.copy(this.tC);
        sp.c1.copy(this.tC);
        const o = (h - 3) * 0.11;
        this.tQ
          .copy(this.tF)
          .multiplyScalar(-900)
          .addScaledVector(this.tU, ax * o * 900)
          .addScaledVector(this.tV, ay * o * 900)
          .addScaledVector(this.tVel, 0.4);
        this.add.emit(sp, this.tM.x, this.tM.y, this.tM.z, this.tQ.x, this.tQ.y, this.tQ.z);
      }
    }
    if (this.every(st, 'gate', 0.2)) this.gates.spawn(this.gateAt(8), this.tF, GATE.spectrum, 0.5, 8, 38, WHITE, 2, 0.9);
  }
}
