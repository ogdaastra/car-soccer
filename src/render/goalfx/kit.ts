import * as THREE from 'three';

/**
 * Shared building blocks for the big stadium goal explosions: a GPU particle system that can
 * schedule thousands of particles (including ones born in the future, so whole firework volleys
 * are queued at trigger time), GLSL noise, and the "stadium" state the explosions write each frame
 * (lights dimming, colour tint, lens effect, camera shake).
 */

export const LENS = { none: 0, water: 1, reaper: 2, heat: 3, dream: 4 } as const;

/** What a goal explosion wants the rest of the stadium to do this frame. Reset every frame. */
export interface StadiumFx {
  /** 0 = normal lighting, 1 = lights fully out */
  dim: number;
  tint: THREE.Color;
  tintAmt: number;
  lens: number;
  lensAmt: number;
  /** extra kick for lens effects (slash flashes, impacts), decays on its own */
  lensPulse: number;
  /** camera shake amplitude in uu */
  shake: number;
  /** stadium point light */
  flash: number;
  flashColor: THREE.Color;
  flashPos: THREE.Vector3;
  /** colour the searchlight beams should take when beamOverride is set (otherwise team colour) */
  beamColor: THREE.Color;
  beamOverride: boolean;
}

export function makeStadiumFx(): StadiumFx {
  return {
    dim: 0,
    tint: new THREE.Color(1, 1, 1),
    tintAmt: 0,
    lens: 0,
    lensAmt: 0,
    lensPulse: 0,
    shake: 0,
    flash: 0,
    flashColor: new THREE.Color(1, 1, 1),
    flashPos: new THREE.Vector3(),
    beamColor: new THREE.Color(1, 1, 1),
    beamOverride: false,
  };
}

export function resetStadiumFx(s: StadiumFx): void {
  s.dim = 0;
  s.tintAmt = 0;
  s.lens = 0;
  s.lensAmt = 0;
  s.shake = 0;
  s.flash = 0;
  s.beamOverride = false;
}

/** Where and how a goal explosion fires. Local frame: x across, y up, d = distance from goal line toward the field. */
export interface GoalFxFrame {
  origin: THREE.Vector3;
  /** +1 / -1: field direction along world z */
  f: number;
  /** world z of the goal line */
  goalZ: number;
  /** arena half extents (uu) */
  hx: number;
  hz: number;
  wallH: number;
  team: number;
}

/** local (x, y, d) -> world */
export function toWorld(fr: GoalFxFrame, x: number, y: number, d: number, out: THREE.Vector3): THREE.Vector3 {
  return out.set(x * fr.f, y, fr.goalZ + d * fr.f);
}

export interface GoalFx {
  readonly group: THREE.Group;
  readonly active: boolean;
  trigger(frame: GoalFxFrame): void;
  update(dt: number, stadium: StadiumFx): void;
  clear(): void;
}

export const smooth = (a: number, b: number, x: number) => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};
export const clamp01 = (x: number) => Math.min(1, Math.max(0, x));
export const easeOut = (x: number) => 1 - Math.pow(1 - clamp01(x), 3);
export const rand = (a: number, b: number) => a + Math.random() * (b - a);
/** deterministic hash in [0,1) */
export const hash1 = (n: number) => {
  const s = Math.sin(n * 127.1 + 311.7) * 43758.5453;
  return s - Math.floor(s);
};

export const NOISE_GLSL = /* glsl */ `
  float gfxHash(vec3 p) {
    p = fract(p * 0.3183099 + vec3(0.71, 0.113, 0.419));
    p *= 17.0;
    return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
  }
  float gfxHash2(vec2 p) {
    return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453);
  }
  float gfxNoise(vec3 x) {
    vec3 i = floor(x);
    vec3 f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(
      mix(mix(gfxHash(i + vec3(0, 0, 0)), gfxHash(i + vec3(1, 0, 0)), f.x),
          mix(gfxHash(i + vec3(0, 1, 0)), gfxHash(i + vec3(1, 1, 0)), f.x), f.y),
      mix(mix(gfxHash(i + vec3(0, 0, 1)), gfxHash(i + vec3(1, 0, 1)), f.x),
          mix(gfxHash(i + vec3(0, 1, 1)), gfxHash(i + vec3(1, 1, 1)), f.x), f.y),
      f.z);
  }
  float gfxFbm(vec3 p) {
    float a = 0.5;
    float s = 0.0;
    for (int i = 0; i < 4; i++) {
      s += a * gfxNoise(p);
      p = p * 2.03 + vec3(1.7, 9.2, 3.1);
      a *= 0.5;
    }
    return s;
  }
`;

/** Particle shapes understood by the GPU particle shader. */
export const PS = {
  glow: 0,
  streak: 1,
  spark: 2,
  petal: 3,
  ember: 4,
  bubble: 5,
  smoke: 6,
  star: 7,
  drop: 8,
  ghost: 9,
  ring: 10,
  square: 11,
  shard: 12,
  hex: 13,
  flake: 14,
  flame: 15,
} as const;

/** Reusable emission settings: set what you need, then call emit() as many times as you like. */
export class ParticleSpec {
  life = 1;
  size0 = 10;
  size1 = 0;
  c0 = new THREE.Color(1, 1, 1);
  c1 = new THREE.Color(1, 1, 1);
  gravity = 0;
  drag = 0;
  /** seconds of velocity to smear the sprite over (0 = round sprite) */
  stretch = 0;
  shape: number = PS.glow;
  alpha = 1;
  twinkle = 0;
  /** curly drift amplitude (uu) */
  turb = 0;
  /** sprite spin (rad/s) for non-stretched sprites */
  spin = 0;
  delay = 0;
  /** colour multiplier (above 1 for HDR glows that bloom) */
  gain = 1;
  set(o: Partial<Omit<ParticleSpec, 'set' | 'c0' | 'c1'>> & { c0?: number; c1?: number }): this {
    const { c0, c1, ...rest } = o;
    this.gain = 1;
    Object.assign(this, rest);
    if (c0 !== undefined) {
      this.c0.setHex(c0);
      if (c1 === undefined) this.c1.setHex(c0);
    }
    if (c1 !== undefined) this.c1.setHex(c1);
    return this;
  }
}

const STRIDE = 24;

const PARTICLE_VERT = /* glsl */ `
  attribute vec4 aP;   // start xyz, birth time
  attribute vec4 aV;   // velocity xyz, life
  attribute vec4 aC0;  // rgb, size at birth
  attribute vec4 aC1;  // rgb, size at death
  attribute vec4 aPh;  // gravity, drag, stretch, shape
  attribute vec4 aM;   // alpha, twinkle, turbulence, spin
  uniform float uTime;
  uniform vec2 uNear;  // fade particles out between these view distances (off when y = 0)
  varying vec2 vUv;
  varying vec3 vCol;
  varying float vA;
  varying float vShape;
  varying float vT;
  varying float vSeed;
  void main() {
    float age = uTime - aP.w;
    float life = aV.w;
    if (age < 0.0 || age > life || life <= 0.0) {
      gl_Position = vec4(2.0, 2.0, 2.0, 1.0);
      vA = 0.0;
      return;
    }
    float t = age / life;
    float k = max(aPh.y, 0.001);
    vec3 g = vec3(0.0, aPh.x, 0.0);
    float e = exp(-k * age);
    vec3 gk = g / k;
    vec3 pos = aP.xyz + gk * age + (aV.xyz - gk) * (1.0 - e) / k;
    vec3 vel = gk + (aV.xyz - gk) * e;
    float seed = fract(aP.w * 13.37 + aP.x * 0.0123 + aP.z * 0.0071);
    if (aM.z > 0.0) {
      float ph = seed * 40.0;
      vec3 w = vec3(sin(age * 2.1 + ph), sin(age * 1.6 + ph * 1.3) * 0.7, cos(age * 2.7 + ph * 0.7));
      w += 0.5 * vec3(sin(age * 4.3 + ph * 2.1), cos(age * 3.7 + ph), sin(age * 5.1 + ph * 0.3));
      pos += aM.z * w * min(age * 1.5, 1.0);
    }
    float size = mix(aC0.w, aC1.w, t);
    vec4 mv = modelViewMatrix * vec4(pos, 1.0);
    vec3 vv = mat3(modelViewMatrix) * vel;
    vec2 dir;
    float len = size;
    if (aPh.z > 0.0) {
      float sp = length(vv.xy);
      dir = sp > 0.001 ? vv.xy / sp : vec2(0.0, 1.0);
      len = size + sp * aPh.z;
    } else {
      float a = aM.w * age + seed * 6.2831;
      dir = vec2(cos(a), sin(a));
    }
    vec2 nrm = vec2(-dir.y, dir.x);
    mv.xy += dir * position.x * len + nrm * position.y * size;
    gl_Position = projectionMatrix * mv;
    vUv = position.xy;
    vT = t;
    vCol = mix(aC0.rgb, aC1.rgb, t);
    float fade = smoothstep(0.0, 0.06, t) * (1.0 - smoothstep(0.55, 1.0, t));
    if (aM.y > 0.0) fade *= 1.0 - aM.y * (0.5 + 0.5 * sin(age * 28.0 + seed * 91.0));
    // big sprites cover the screen long before their centre reaches the camera, so they fade sooner
    if (uNear.y > 0.0) fade *= smoothstep(uNear.x + size, uNear.y + size * 2.0, -mv.z);
    vA = aM.x * fade;
    vShape = aPh.w;
    vSeed = seed;
  }
`;

const PARTICLE_FRAG = /* glsl */ `
  varying vec2 vUv;
  varying vec3 vCol;
  varying float vA;
  varying float vShape;
  varying float vT;
  varying float vSeed;
  void main() {
    if (vA <= 0.002) discard;
    vec2 p = vUv;
    float r2 = dot(p, p);
    float a = 0.0;
    vec3 col = vCol;
    int s = int(vShape + 0.5);
    if (s == 0) {
      // soft glow with a hot core
      a = exp(-r2 * 3.2);
      col += vec3(1.0) * exp(-r2 * 16.0) * 0.5;
    } else if (s == 1) {
      // streak with a bright head (head is +x)
      float across = exp(-p.y * p.y * 5.0);
      float along = smoothstep(1.0, 0.55, abs(p.x));
      a = across * along * (0.35 + 0.65 * smoothstep(-1.0, 0.7, p.x));
      col += vec3(1.0) * exp(-p.y * p.y * 30.0) * smoothstep(0.2, 0.9, p.x) * 0.4;
    } else if (s == 2) {
      // thin hot spark
      a = exp(-p.y * p.y * 22.0) * smoothstep(1.0, 0.2, abs(p.x));
      col = mix(col, vec3(1.0), exp(-p.y * p.y * 80.0) * 0.6);
    } else if (s == 3) {
      // petal: rounded teardrop with a darker base and a soft vein
      vec2 q = vec2(p.x * 0.8, p.y * 1.5 / (1.05 - 0.45 * p.x));
      float d = length(q);
      a = smoothstep(1.0, 0.86, d);
      col *= 0.7 + 0.45 * smoothstep(-1.0, 0.8, p.x);
      col *= 1.0 - 0.18 * exp(-p.y * p.y * 60.0);
      col += vec3(0.12) * smoothstep(0.6, 1.0, d);
    } else if (s == 4) {
      // flickering ember
      float fl = 0.65 + 0.35 * sin(vT * 40.0 + vSeed * 50.0);
      a = exp(-r2 * 4.5) * fl;
      col = mix(col, vec3(1.0, 0.95, 0.75), exp(-r2 * 20.0) * 0.7);
    } else if (s == 5) {
      // bubble: thin rim plus a glint
      float r = sqrt(r2);
      a = smoothstep(0.72, 0.9, r) * smoothstep(1.0, 0.92, r) * 0.9 + 0.12 * smoothstep(1.0, 0.0, r);
      a += exp(-dot(p - vec2(-0.35, 0.4), p - vec2(-0.35, 0.4)) * 40.0);
    } else if (s == 6) {
      // soft lumpy smoke
      float r = sqrt(r2);
      float lump = 0.75 + 0.25 * sin(atan(p.y, p.x) * 5.0 + vSeed * 30.0) * sin(r * 6.0 + vSeed * 9.0);
      a = smoothstep(1.0, 0.1, r / lump) * 0.8;
    } else if (s == 7) {
      // four point twinkle
      float ax = exp(-abs(p.y) * 14.0) * exp(-abs(p.x) * 1.8);
      float ay = exp(-abs(p.x) * 14.0) * exp(-abs(p.y) * 1.8);
      a = max(ax, ay) + exp(-r2 * 9.0) * 0.8;
      col += vec3(0.6) * exp(-r2 * 30.0);
    } else if (s == 8) {
      // water drop: clear body, dark rim, bright glint
      vec2 q = vec2(p.x * (0.9 + 0.3 * step(0.0, -p.x)), p.y * 1.25);
      float d = length(q);
      a = smoothstep(1.0, 0.8, d) * 0.85;
      col = mix(col * 0.55, col * 1.25, smoothstep(1.0, 0.3, d));
      col += vec3(1.0) * exp(-dot(p - vec2(0.3, 0.35), p - vec2(0.3, 0.35)) * 30.0) * 1.5;
    } else if (s == 9) {
      // ghost: round head (+x), wavy tail, two dark eyes
      float headD = length(vec2(p.x - 0.35, p.y * 1.05));
      float tailW = 0.55 * smoothstep(-1.0, 0.4, p.x) + 0.05;
      float wav = sin(p.x * 9.0 - vT * 30.0 + vSeed * 20.0) * 0.08;
      float tail = smoothstep(tailW, tailW - 0.15, abs(p.y + wav)) * smoothstep(-1.0, -0.4, p.x) * step(p.x, 0.4);
      float body = max(smoothstep(0.6, 0.45, headD), tail);
      float eyes = exp(-dot(vec2(p.x - 0.45, abs(p.y) - 0.2), vec2(p.x - 0.45, abs(p.y) - 0.2)) * 160.0);
      a = body * (0.55 + 0.45 * smoothstep(-1.0, 0.6, p.x));
      col = mix(col, col * 0.05, eyes);
      a = max(a * (1.0 - eyes * 0.7), exp(-r2 * 2.5) * 0.25);
    } else if (s == 10) {
      // ring
      float r = sqrt(r2);
      a = exp(-pow((r - 0.8) * 9.0, 2.0));
    } else if (s == 11) {
      // crisp pixel with a bright rim that glitches on and off
      vec2 q = abs(p);
      float d = max(q.x, q.y);
      a = smoothstep(0.7, 0.62, d) * (0.6 + 0.4 * smoothstep(0.4, 0.55, d));
      a *= step(0.22, fract(vT * 7.0 + vSeed * 13.0));
      col += vec3(0.5) * smoothstep(0.45, 0.6, d);
    } else if (s == 12) {
      // faceted crystal shard, long along x
      float d = abs(p.x) * 0.95 + abs(p.y) * 2.6;
      a = smoothstep(1.0, 0.88, d);
      col *= 0.62 + 0.55 * step(0.0, p.y) + 0.25 * step(0.0, p.x);
      col += vec3(1.0) * exp(-p.y * p.y * 160.0) * 0.55;
      col += vec3(0.7) * smoothstep(0.78, 0.98, d) * a;
    } else if (s == 13) {
      // hexagon outline with a faint fill
      vec2 q = abs(p);
      float h = max(q.x * 0.866 + q.y * 0.5, q.y);
      a = exp(-pow((h - 0.74) * 11.0, 2.0)) + 0.14 * step(h, 0.74);
      col += vec3(0.6) * exp(-pow((h - 0.74) * 26.0, 2.0));
    } else if (s == 14) {
      // six-armed snowflake
      float r = sqrt(r2);
      float an = atan(p.y, p.x);
      float sec = mod(an + 0.5236, 1.0472) - 0.5236;
      vec2 q = r * vec2(cos(sec), sin(sec));
      float arm = exp(-q.y * q.y * 260.0) * smoothstep(0.95, 0.8, q.x);
      float tw = exp(-pow(abs(q.y) - (q.x - 0.42) * 0.85, 2.0) * 300.0) * step(0.42, q.x) * smoothstep(0.82, 0.7, q.x);
      a = max(arm, tw) + exp(-r2 * 40.0) * 0.8;
      col += vec3(0.5) * exp(-r2 * 30.0);
    } else if (s == 15) {
      // licking flame tongue: round base behind, pointed tip at +x
      float x01 = p.x * 0.5 + 0.5;
      float wav = sin(p.x * 6.0 - vT * 22.0 + vSeed * 30.0) * 0.12 * x01;
      float wid = 0.8 * pow(max(1.0 - x01, 0.0), 0.7) * smoothstep(0.0, 0.3, x01) + 0.02;
      float ay = abs(p.y + wav);
      a = smoothstep(wid, wid * 0.35, ay);
      col = mix(col, vec3(1.0, 0.95, 0.75), smoothstep(wid * 0.55, 0.0, ay) * smoothstep(0.85, 0.15, x01) * 0.85);
    } else {
      a = exp(-r2 * 3.2);
    }
    a *= vA;
    if (a < 0.003) discard;
    gl_FragColor = vec4(col, a);
  }
`;

/**
 * Instanced camera-facing sprites whose motion is integrated analytically in the vertex shader
 * (gravity + drag + curl drift), so the CPU only writes a particle once when it is emitted.
 */
export class GpuParticles {
  public readonly mesh: THREE.Mesh;
  private readonly data: Float32Array;
  private readonly buf: THREE.InstancedInterleavedBuffer;
  private readonly mat: THREE.ShaderMaterial;
  private readonly cap: number;
  private cursor = 0;
  private time = 0;
  private aliveUntil = 0;
  private dirtyLo = Infinity;
  private dirtyHi = -1;
  private dirtyAll = false;

  constructor(capacity: number, blending: THREE.Blending, renderOrder = 9) {
    this.cap = capacity;
    this.data = new Float32Array(capacity * STRIDE);
    this.buf = new THREE.InstancedInterleavedBuffer(this.data, STRIDE, 1);
    this.buf.setUsage(THREE.DynamicDrawUsage);
    const geo = new THREE.InstancedBufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3));
    geo.setIndex([0, 1, 2, 0, 2, 3]);
    geo.setAttribute('aP', new THREE.InterleavedBufferAttribute(this.buf, 4, 0));
    geo.setAttribute('aV', new THREE.InterleavedBufferAttribute(this.buf, 4, 4));
    geo.setAttribute('aC0', new THREE.InterleavedBufferAttribute(this.buf, 4, 8));
    geo.setAttribute('aC1', new THREE.InterleavedBufferAttribute(this.buf, 4, 12));
    geo.setAttribute('aPh', new THREE.InterleavedBufferAttribute(this.buf, 4, 16));
    geo.setAttribute('aM', new THREE.InterleavedBufferAttribute(this.buf, 4, 20));
    geo.instanceCount = capacity;
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uNear: { value: new THREE.Vector2(0, 0) } },
      vertexShader: PARTICLE_VERT,
      fragmentShader: PARTICLE_FRAG,
      transparent: true,
      depthWrite: false,
      blending,
      fog: false,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.visible = false;
  }

  get now(): number {
    return this.time;
  }

  /** fade particles out as they come within [near, far] of the camera (for trails it flies through) */
  setNearFade(near: number, far: number): void {
    (this.mat.uniforms.uNear.value as THREE.Vector2).set(near, far);
  }

  emit(s: ParticleSpec, px: number, py: number, pz: number, vx: number, vy: number, vz: number): void {
    const i = this.cursor;
    this.cursor = (this.cursor + 1) % this.cap;
    if (this.cursor === 0) this.dirtyAll = true;
    const o = i * STRIDE;
    const d = this.data;
    const birth = this.time + s.delay;
    d[o] = px; d[o + 1] = py; d[o + 2] = pz; d[o + 3] = birth;
    d[o + 4] = vx; d[o + 5] = vy; d[o + 6] = vz; d[o + 7] = s.life;
    const gn = s.gain;
    d[o + 8] = s.c0.r * gn; d[o + 9] = s.c0.g * gn; d[o + 10] = s.c0.b * gn; d[o + 11] = s.size0;
    d[o + 12] = s.c1.r * gn; d[o + 13] = s.c1.g * gn; d[o + 14] = s.c1.b * gn; d[o + 15] = s.size1;
    d[o + 16] = s.gravity; d[o + 17] = s.drag; d[o + 18] = s.stretch; d[o + 19] = s.shape;
    d[o + 20] = s.alpha; d[o + 21] = s.twinkle; d[o + 22] = s.turb; d[o + 23] = s.spin;
    if (i < this.dirtyLo) this.dirtyLo = i;
    if (i > this.dirtyHi) this.dirtyHi = i;
    if (birth + s.life > this.aliveUntil) this.aliveUntil = birth + s.life;
  }

  /** emit with a random direction scaled to [smin, smax] speed, optionally biased */
  burst(s: ParticleSpec, n: number, p: THREE.Vector3, smin: number, smax: number, bias?: THREE.Vector3, biasAmt = 0): void {
    for (let k = 0; k < n; k++) {
      let x = Math.random() * 2 - 1;
      let y = Math.random() * 2 - 1;
      let z = Math.random() * 2 - 1;
      const l = Math.hypot(x, y, z) || 1;
      x /= l; y /= l; z /= l;
      if (bias) {
        x += bias.x * biasAmt; y += bias.y * biasAmt; z += bias.z * biasAmt;
        const l2 = Math.hypot(x, y, z) || 1;
        x /= l2; y /= l2; z /= l2;
      }
      const sp = smin + Math.random() * (smax - smin);
      this.emit(s, p.x, p.y, p.z, x * sp, y * sp, z * sp);
    }
  }

  update(dt: number): void {
    this.time += dt;
    this.mat.uniforms.uTime.value = this.time;
    if (this.dirtyAll || this.dirtyHi >= 0) {
      this.buf.clearUpdateRanges();
      if (!this.dirtyAll) this.buf.addUpdateRange(this.dirtyLo * STRIDE, (this.dirtyHi - this.dirtyLo + 1) * STRIDE);
      this.buf.needsUpdate = true;
      this.dirtyAll = false;
      this.dirtyLo = Infinity;
      this.dirtyHi = -1;
    }
    this.mesh.visible = this.time < this.aliveUntil;
  }

  clear(): void {
    for (let i = 0; i < this.cap; i++) this.data[i * STRIDE + 7] = 0;
    this.dirtyAll = true;
    this.aliveUntil = 0;
    this.mesh.visible = false;
  }
}

/** Camera-independent ribbon: a strip through a list of points, with width and colour along it. */
export class Ribbon {
  public readonly mesh: THREE.Mesh;
  private readonly pos: Float32Array;
  private readonly n: number;
  private readonly side = new THREE.Vector3();
  private readonly dir = new THREE.Vector3();

  constructor(points: number, material: THREE.Material) {
    this.n = points;
    this.pos = new Float32Array(points * 2 * 3);
    const along = new Float32Array(points * 2);
    const across = new Float32Array(points * 2);
    const idx: number[] = [];
    for (let i = 0; i < points; i++) {
      along[i * 2] = along[i * 2 + 1] = i / (points - 1);
      across[i * 2] = 0;
      across[i * 2 + 1] = 1;
      if (i < points - 1) {
        const a = i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    geo.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
    geo.setAttribute('aAcross', new THREE.BufferAttribute(across, 1));
    geo.setIndex(idx);
    this.mesh = new THREE.Mesh(geo, material);
    this.mesh.frustumCulled = false;
  }

  /** pts[0] is the head. width(i01) gives the half-width; up is the plane's reference normal. */
  setPoints(pts: THREE.Vector3[], width: (t: number) => number, up: THREE.Vector3): void {
    const n = this.n;
    for (let i = 0; i < n; i++) {
      const p = pts[Math.min(i, pts.length - 1)];
      const a = pts[Math.max(0, Math.min(i - 1, pts.length - 1))];
      const b = pts[Math.min(i + 1, pts.length - 1)];
      this.dir.subVectors(a, b);
      if (this.dir.lengthSq() < 1e-6) this.dir.set(0, 0, 1);
      this.side.crossVectors(this.dir, up);
      if (this.side.lengthSq() < 1e-6) this.side.set(1, 0, 0);
      this.side.normalize();
      const w = width(i / (n - 1));
      const o = i * 6;
      this.pos[o] = p.x - this.side.x * w;
      this.pos[o + 1] = p.y - this.side.y * w;
      this.pos[o + 2] = p.z - this.side.z * w;
      this.pos[o + 3] = p.x + this.side.x * w;
      this.pos[o + 4] = p.y + this.side.y * w;
      this.pos[o + 5] = p.z + this.side.z * w;
    }
    (this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }
}

/** Tonemapping/colour-space tail so custom shaders match the rest of the scene. */
export const FRAG_TAIL = /* glsl */ `
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
`;

/** Expanding spherical (or flat) shock shell. */
export function makeShockMaterial(color: number, flat = false): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: new THREE.Color(color) }, uK: { value: 0 }, uAlpha: { value: 1 } },
    vertexShader: /* glsl */ `
      varying vec3 vN;
      varying vec3 vW;
      varying vec2 vUv;
      void main() {
        vUv = uv;
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vW = wp.xyz;
        vN = normalize(mat3(modelMatrix) * normal);
        gl_Position = projectionMatrix * viewMatrix * wp;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor;
      uniform float uK;
      uniform float uAlpha;
      varying vec3 vN;
      varying vec3 vW;
      varying vec2 vUv;
      void main() {
        ${flat
          ? `float r = length(vUv - 0.5) * 2.0;
             float a = smoothstep(1.0, 0.86, r) * smoothstep(0.55 + uK * 0.35, 0.95, r);`
          : `vec3 v = normalize(cameraPosition - vW);
             float a = pow(1.0 - abs(dot(normalize(vN), v)), 5.0) * 0.45;`}
        gl_FragColor = vec4(uColor * (1.0 + a * 2.0), a * uAlpha);
      }
    `,
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
}

/** Simple lifetime-driven shock shell list. */
export class Shocks {
  public readonly group = new THREE.Group();
  private readonly sphere = new THREE.IcosahedronGeometry(1, 4);
  private readonly disc = new THREE.PlaneGeometry(2, 2);
  private items: Array<{ mesh: THREE.Mesh; mat: THREE.ShaderMaterial; age: number; life: number; r0: number; r1: number; delay: number }> = [];

  add(pos: THREE.Vector3, color: number, r0: number, r1: number, life: number, delay = 0, flat?: THREE.Vector3): void {
    const mat = makeShockMaterial(color, !!flat);
    const mesh = new THREE.Mesh(flat ? this.disc : this.sphere, mat);
    mesh.position.copy(pos);
    if (flat) mesh.lookAt(pos.clone().add(flat));
    mesh.frustumCulled = false;
    mesh.renderOrder = 8;
    mesh.visible = false;
    this.group.add(mesh);
    this.items.push({ mesh, mat, age: 0, life, r0, r1, delay });
  }

  update(dt: number): void {
    for (let i = this.items.length - 1; i >= 0; i--) {
      const it = this.items[i];
      if (it.delay > 0) {
        it.delay -= dt;
        continue;
      }
      it.age += dt;
      const t = it.age / it.life;
      if (t >= 1) {
        this.group.remove(it.mesh);
        it.mat.dispose();
        this.items.splice(i, 1);
        continue;
      }
      it.mesh.visible = true;
      const e = 1 - Math.pow(1 - t, 2.4);
      it.mesh.scale.setScalar(it.r0 + (it.r1 - it.r0) * e);
      it.mat.uniforms.uK.value = t;
      it.mat.uniforms.uAlpha.value = (1 - t) * (1 - t);
    }
  }

  clear(): void {
    for (const it of this.items) {
      this.group.remove(it.mesh);
      it.mat.dispose();
    }
    this.items.length = 0;
  }

  get count(): number {
    return this.items.length;
  }
}
