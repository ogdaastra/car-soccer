import * as THREE from 'three';
import { GpuParticles, ParticleSpec, PS, FRAG_TAIL } from './goalfx/kit';

/**
 * Gameplay impact effects: ball hits, jumps, flips, landings and the supersonic boom, plus the
 * ball's energy trail. Everything here is GPU driven: the shock waves are shader rings drawn on a
 * small pool of quads and the sparks, vapour and dust live in two analytic particle pools, so a
 * hit costs a handful of buffer writes and no allocations.
 */

export const WAVE = { hit: 0, jump: 1, dust: 2, boom: 3 } as const;

const WAVE_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = position.xy;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const WAVE_FRAG = /* glsl */ `
  uniform float uT;
  uniform float uAlpha;
  uniform float uKind;
  uniform float uSeed;
  uniform float uThick;
  uniform vec3 uColor;
  varying vec2 vUv;
  float h11(float p) { return fract(sin(p * 127.1) * 43758.5453); }
  float vnoise(float x) {
    float i = floor(x);
    float f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(h11(i), h11(i + 1.0), f);
  }
  void main() {
    float r = length(vUv);
    if (r > 1.0) discard;
    float t = uT;
    float ang = atan(vUv.y, vUv.x);
    float a = 0.0;
    vec3 col = uColor;
    int k = int(uKind + 0.5);
    // ragged leading edge: the radius wobbles a little around the ring
    float wob = (vnoise(ang * 2.4 + uSeed * 17.0) - 0.5) * 0.06 + (vnoise(ang * 9.0 + uSeed * 5.0) - 0.5) * 0.03;
    float rr = r + wob * (0.4 + t);
    if (k == 0) {
      // ball hit: a hot, thin pressure front with a glowing wake and fine radial striations
      float w = mix(0.16, 0.045, t) * uThick;
      float front = exp(-pow((rr - (1.0 - w * 1.2)) / w, 2.0));
      float wake = smoothstep(0.25, 0.95, rr) * (1.0 - smoothstep(0.92, 1.0, rr)) * 0.28;
      float stri = pow(0.5 + 0.5 * sin(ang * 34.0 + uSeed * 20.0 + vnoise(ang * 5.0) * 4.0), 8.0);
      float breakup = 0.6 + 0.4 * vnoise(ang * 6.0 + t * 6.0 + uSeed * 9.0);
      a = front * breakup + wake * 0.4 * (0.35 + stri * 1.1) * (1.0 - t);
      // chromatic fringe: warm outside, cool inside
      col = mix(col, vec3(1.0), front * 0.3);
      col += vec3(0.25, 0.08, -0.05) * smoothstep(0.0, w, rr - (1.0 - w * 1.2));
      // the first instant is a solid flash disc
      a += exp(-r * r * 12.0) * smoothstep(0.14, 0.0, t) * 0.6;
      a *= (1.0 - t) * (1.0 - 0.4 * t);
      col *= 1.5;
    } else if (k == 1) {
      // jump / flip: a soft, wide air pressure ring with swirling vapour streaks
      float w = mix(0.16, 0.06, t) * uThick;
      float front = exp(-pow((rr - (1.0 - w)) / w, 2.0));
      float second = exp(-pow((rr - (0.62 - w * 0.5)) / (w * 0.7), 2.0)) * 0.45 * smoothstep(0.0, 0.25, t);
      float swirl = pow(0.5 + 0.5 * sin(ang * 18.0 + rr * 9.0 - t * 6.0 + uSeed * 30.0), 5.0);
      float haze = smoothstep(0.1, 0.9, rr) * (1.0 - smoothstep(0.85, 1.0, rr)) * 0.08;
      a = front * (0.7 + 0.3 * swirl) + second + haze * (0.4 + swirl);
      col = mix(col, vec3(1.0), front * 0.5);
      a *= pow(1.0 - t, 1.6);
      col *= 1.7;
    } else if (k == 2) {
      // landing: a dusty ground ring that rolls outward and thins
      float w = mix(0.3, 0.14, t) * uThick;
      float front = exp(-pow((rr - (1.0 - w)) / w, 2.0));
      float clump = 0.45 + 0.55 * vnoise(ang * 14.0 + uSeed * 11.0) * vnoise(ang * 4.0 - uSeed * 3.0 + 7.0);
      a = front * clump * 0.9 + smoothstep(0.2, 0.9, rr) * (1.0 - smoothstep(0.85, 1.0, rr)) * 0.12;
      a *= pow(1.0 - t, 1.3);
      col *= 1.1;
    } else {
      // supersonic boom: a crisp vapour cone ring with a bright rim
      float w = mix(0.12, 0.05, t) * uThick;
      float front = exp(-pow((rr - (1.0 - w)) / w, 2.0));
      float vap = smoothstep(0.35, 0.95, rr) * (1.0 - smoothstep(0.9, 1.0, rr)) * 0.16 * (0.5 + 0.5 * vnoise(ang * 12.0 + t * 4.0));
      a = front + vap;
      col = mix(col, vec3(1.0), front * 0.6);
      a *= pow(1.0 - t, 1.4);
      col *= 1.4;
    }
    a *= uAlpha;
    if (a < 0.004) discard;
    gl_FragColor = vec4(col * a, a);
    ${FRAG_TAIL}
  }
`;

interface Wave {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  age: number;
  life: number;
  r0: number;
  r1: number;
  alive: boolean;
}

const _look = new THREE.Vector3();
const _tmp = new THREE.Vector3();
const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _c = new THREE.Vector3();

export interface WaveOpts {
  kind: number;
  color: number;
  r0: number;
  r1: number;
  life: number;
  alpha?: number;
  thick?: number;
  /** start this many seconds late */
  delay?: number;
}

export class ImpactFx {
  public readonly group = new THREE.Group();
  public readonly add = new GpuParticles(6000, THREE.AdditiveBlending, 7);
  public readonly alpha = new GpuParticles(2500, THREE.NormalBlending, 6);
  private readonly waves: Wave[] = [];
  private readonly spec = new ParticleSpec();
  private readonly geo = new THREE.PlaneGeometry(2, 2);
  private readonly col = new THREE.Color();

  constructor() {
    this.group.name = 'impact-fx';
    this.group.add(this.add.mesh, this.alpha.mesh);
    // big flashes and puffs right in front of the camera would bloom the whole screen white
    this.add.setNearFade(30, 140);
    this.alpha.setNearFade(30, 140);
    for (let i = 0; i < 20; i++) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uT: { value: 0 },
          uAlpha: { value: 1 },
          uKind: { value: 0 },
          uSeed: { value: 0 },
          uThick: { value: 1 },
          uColor: { value: new THREE.Color() },
        },
        vertexShader: WAVE_VERT,
        fragmentShader: WAVE_FRAG,
        transparent: true,
        depthWrite: false,
        // premultiplied additive-ish: bright cores add, soft wakes stay subtle on bright maps
        blending: THREE.CustomBlending,
        blendSrc: THREE.OneFactor,
        blendDst: THREE.OneMinusSrcAlphaFactor,
        side: THREE.DoubleSide,
        fog: false,
      });
      const mesh = new THREE.Mesh(this.geo, mat);
      mesh.visible = false;
      mesh.frustumCulled = false;
      mesh.renderOrder = 7;
      this.group.add(mesh);
      this.waves.push({ mesh, mat, age: 0, life: 1, r0: 1, r1: 2, alive: false });
    }
  }

  get activeWaves(): number {
    let n = 0;
    for (const w of this.waves) if (w.alive) n++;
    return n;
  }

  wave(pos: THREE.Vector3, normal: THREE.Vector3, o: WaveOpts): void {
    let w = this.waves.find((x) => !x.alive);
    if (!w) {
      // steal the oldest
      w = this.waves.reduce((m, x) => (x.age / x.life > m.age / m.life ? x : m), this.waves[0]);
    }
    w.alive = true;
    w.age = -(o.delay ?? 0);
    w.life = o.life;
    w.r0 = o.r0;
    w.r1 = o.r1;
    w.mesh.position.copy(pos);
    if (normal.lengthSq() > 1e-6) {
      _look.copy(pos).add(normal);
      w.mesh.lookAt(_look);
    }
    const u = w.mat.uniforms;
    u.uKind.value = o.kind;
    u.uAlpha.value = o.alpha ?? 1;
    u.uThick.value = o.thick ?? 1;
    u.uSeed.value = Math.random();
    (u.uColor.value as THREE.Color).setHex(o.color);
    w.mesh.visible = false;
  }

  update(dt: number): void {
    this.add.update(dt);
    this.alpha.update(dt);
    for (const w of this.waves) {
      if (!w.alive) continue;
      w.age += dt;
      if (w.age < 0) continue;
      const t = w.age / w.life;
      if (t >= 1) {
        w.alive = false;
        w.mesh.visible = false;
        continue;
      }
      // fast out, long glide
      const e = 1 - Math.pow(1 - t, 3.2);
      w.mesh.scale.setScalar(w.r0 + (w.r1 - w.r0) * e);
      w.mat.uniforms.uT.value = t;
      w.mesh.visible = true;
    }
  }

  clear(): void {
    this.add.clear();
    this.alpha.clear();
    for (const w of this.waves) {
      w.alive = false;
      w.mesh.visible = false;
    }
  }

  // ---------- set pieces ----------

  /**
   * Ball touch. `normal` points from the ball centre to the contact point, `ballVel` is the
   * ball's new velocity (uu/s), power is 0..1.
   */
  ballHit(contact: THREE.Vector3, normal: THREE.Vector3, ballVel: THREE.Vector3, power: number, color: number, ringAllowed: boolean): void {
    const s = this.spec;
    const p = contact;
    const big = power > 0.55;
    if (ringAllowed) {
      this.wave(p, normal, { kind: WAVE.hit, color, r0: 30, r1: 130 + power * 260, life: 0.28 + power * 0.14, thick: 1 + power * 0.4 });
      if (big) {
        this.wave(p, normal, { kind: WAVE.hit, color: 0xffffff, r0: 20, r1: 110 + power * 170, life: 0.24, thick: 0.7, alpha: 0.7, delay: 0.05 });
        // a ring wrapped around the ball's flight line
        _tmp.copy(ballVel);
        if (_tmp.lengthSq() > 1) {
          _tmp.normalize();
          _a.copy(p).addScaledVector(_tmp, 70);
          this.wave(_a, _tmp, { kind: WAVE.boom, color, r0: 60, r1: 260 + power * 200, life: 0.34, alpha: 0.7, delay: 0.03 });
        }
      }
    }
    // hot core flash
    this.col.setHex(color);
    s.set({ life: 0.09 + power * 0.05, size0: 32 + power * 40, size1: 60 + power * 60, c0: 0xffffff, c1: color, shape: PS.glow, alpha: 0.8, gravity: 0, drag: 0, stretch: 0, turb: 0, twinkle: 0, spin: 0, delay: 0, gain: 1.0 + power * 0.3 });
    this.add.emit(s, p.x, p.y, p.z, 0, 0, 0);
    if (big) {
      s.set({ life: 0.2, size0: 95 + power * 70, size1: 40, c0: 0xffffff, c1: color, shape: PS.star, alpha: 0.75, gravity: 0, drag: 0, stretch: 0, turb: 0, twinkle: 0, spin: 3, gain: 1.2 });
      this.add.emit(s, p.x, p.y, p.z, 0, 0, 0);
    }

    // tangent basis on the contact plane
    _a.set(Math.abs(normal.y) < 0.9 ? 0 : 1, Math.abs(normal.y) < 0.9 ? 1 : 0, 0);
    _b.crossVectors(normal, _a).normalize();
    _c.crossVectors(normal, _b).normalize();

    // sparks fan out across the contact plane, kicked back toward the car
    const nSpark = Math.round(10 + power * 46);
    s.set({ life: 0.32, size0: 7 + power * 4, size1: 2, c0: 0xfff7d6, c1: power > 0.4 ? color : 0xffb547, shape: PS.spark, alpha: 1, gravity: -1100, drag: 2.2, stretch: 0.026, turb: 0, twinkle: 0.2, spin: 0, gain: 2.4 });
    for (let i = 0; i < nSpark; i++) {
      const ang = Math.random() * Math.PI * 2;
      const sp = 500 + Math.random() * (700 + power * 1900);
      const lift = 0.15 + Math.random() * 0.55;
      _tmp.set(0, 0, 0)
        .addScaledVector(_b, Math.cos(ang))
        .addScaledVector(_c, Math.sin(ang))
        .addScaledVector(normal, lift)
        .normalize()
        .multiplyScalar(sp);
      s.life = 0.18 + Math.random() * (0.2 + power * 0.25);
      this.add.emit(s, p.x, p.y, p.z, _tmp.x, _tmp.y, _tmp.z);
    }
    // glittering embers that hang a moment
    const nEmber = Math.round(4 + power * 18);
    s.set({ life: 0.6, size0: 9, size1: 3, c0: 0xffffff, c1: color, shape: PS.star, alpha: 1, gravity: -260, drag: 2.6, stretch: 0, turb: 25, twinkle: 0.6, spin: 0, gain: 2.0 });
    for (let i = 0; i < nEmber; i++) {
      _tmp.set(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize().multiplyScalar(200 + Math.random() * 600);
      _tmp.addScaledVector(normal, 200);
      s.life = 0.35 + Math.random() * 0.45;
      this.add.emit(s, p.x, p.y, p.z, _tmp.x, _tmp.y, _tmp.z);
    }
    // a puff of displaced air rolling off the contact
    if (power > 0.2) {
      const nPuff = Math.round(3 + power * 8);
      s.set({ life: 0.55, size0: 30 + power * 30, size1: 110 + power * 120, c0: 0xf1f5f9, c1: 0xcbd5e1, shape: PS.smoke, alpha: 0.22 + power * 0.18, gravity: 40, drag: 3.0, stretch: 0, turb: 20, twinkle: 0, spin: 1.2, gain: 1 });
      for (let i = 0; i < nPuff; i++) {
        const ang = Math.random() * Math.PI * 2;
        _tmp.set(0, 0, 0).addScaledVector(_b, Math.cos(ang)).addScaledVector(_c, Math.sin(ang)).addScaledVector(normal, 0.5).normalize().multiplyScalar(250 + Math.random() * 450 * power);
        _tmp.addScaledVector(ballVel, 0.08);
        s.life = 0.4 + Math.random() * 0.35;
        this.alpha.emit(s, p.x, p.y, p.z, _tmp.x, _tmp.y, _tmp.z);
      }
    }
    // power shots: speed streaks peel off the ball along its new path
    if (big && ballVel.lengthSq() > 1) {
      const n = Math.round(10 + power * 16);
      s.set({ life: 0.28, size0: 10, size1: 3, c0: 0xffffff, c1: color, shape: PS.streak, alpha: 0.9, gravity: 0, drag: 1.5, stretch: 0.05, turb: 0, twinkle: 0, spin: 0, gain: 2.0 });
      for (let i = 0; i < n; i++) {
        const ang = Math.random() * Math.PI * 2;
        _tmp.copy(ballVel).multiplyScalar(0.55 + Math.random() * 0.35);
        _a.set(Math.cos(ang), Math.sin(ang), Math.cos(ang * 1.7)).normalize().multiplyScalar(80);
        this.add.emit(s, p.x + _a.x, p.y + _a.y, p.z + _a.z, _tmp.x + _a.x * 3, _tmp.y + _a.y * 3, _tmp.z + _a.z * 3);
      }
    }
  }

  /** a glittering spark shed off a fast ball */
  trailSpark(p: THREE.Vector3, vel: THREE.Vector3, color: number): void {
    const s = this.spec;
    s.set({ life: 0.35 + Math.random() * 0.25, size0: 8, size1: 2, c0: 0xffffff, c1: color, shape: PS.star, alpha: 0.9, gravity: -300, drag: 2.5, stretch: 0, turb: 30, twinkle: 0.5, spin: 0, delay: 0, gain: 2 });
    const ang = Math.random() * Math.PI * 2;
    _a.set(Math.cos(ang), Math.sin(ang * 1.3), Math.sin(ang)).normalize().multiplyScalar(60 + Math.random() * 25);
    this.add.emit(s, p.x + _a.x, p.y + _a.y, p.z + _a.z, vel.x * 0.15 + _a.x * 2, vel.y * 0.15 + _a.y * 2, vel.z * 0.15 + _a.z * 2);
  }

  /** soft dribble touch: a couple of tiny sparkles, never a ring */
  softTouch(p: THREE.Vector3): void {
    const s = this.spec;
    s.set({ life: 0.22, size0: 6, size1: 1, c0: 0xe0f2fe, c1: 0x93c5fd, shape: PS.star, alpha: 0.8, gravity: -400, drag: 2, stretch: 0, turb: 0, twinkle: 0.3, spin: 0, delay: 0, gain: 1.6 });
    for (let i = 0; i < 3; i++) this.add.emit(s, p.x, p.y, p.z, (Math.random() - 0.5) * 240, 80 + Math.random() * 180, (Math.random() - 0.5) * 240);
  }

  /**
   * Jump from the ground (flip=false) or a double jump / dodge (flip=true).
   * `under` is just beneath the chassis, `up` the car's up axis, `fwd`/`right` its plane.
   */
  /**
   * Jump / double jump / flip: a small puff right under the chassis, about the car's footprint, so
   * it reads as air pushed out from under the car rather than a big ring around it.
   */
  jump(under: THREE.Vector3, up: THREE.Vector3, fwd: THREE.Vector3, right: THREE.Vector3, carVel: THREE.Vector3, flip: boolean, grounded: boolean): void {
    const s = this.spec;
    if (flip) {
      this.wave(under, up, { kind: WAVE.jump, color: 0xbfe9ff, r0: 16, r1: 80, life: 0.24, thick: 0.7, alpha: 0.45 });
      this.wave(under, up, { kind: WAVE.jump, color: 0xffffff, r0: 10, r1: 50, life: 0.18, thick: 0.55, alpha: 0.4, delay: 0.03 });
      s.set({ life: 0.08, size0: 22, size1: 34, c0: 0xffffff, c1: 0x7dd3fc, shape: PS.glow, alpha: 0.35, gravity: 0, drag: 0, stretch: 0, turb: 0, twinkle: 0, spin: 0, delay: 0, gain: 1 });
      this.add.emit(s, under.x, under.y, under.z, carVel.x * 0.6, carVel.y * 0.6, carVel.z * 0.6);
      // short vapour streaks pushed out under the car
      const n = 10;
      s.set({ life: 0.16, size0: 4, size1: 1, c0: 0xffffff, c1: 0x7dd3fc, shape: PS.streak, alpha: 0.6, gravity: 0, drag: 6, stretch: 0.025, turb: 0, twinkle: 0, spin: 0, gain: 1.3 });
      for (let i = 0; i < n; i++) {
        const ang = (i / n) * Math.PI * 2 + Math.random() * 0.2;
        const sp = 150 + Math.random() * 100;
        _tmp.copy(carVel).multiplyScalar(0.6)
          .addScaledVector(right, Math.cos(ang) * sp * 0.75)
          .addScaledVector(fwd, Math.sin(ang) * sp)
          .addScaledVector(up, -50 - Math.random() * 30);
        s.life = 0.1 + Math.random() * 0.08;
        this.add.emit(s, under.x, under.y, under.z, _tmp.x, _tmp.y, _tmp.z);
      }
      s.set({ life: 0.28, size0: 8, size1: 22, c0: 0xf0f9ff, c1: 0xe2e8f0, shape: PS.smoke, alpha: 0.12, gravity: 0, drag: 5, stretch: 0, turb: 6, twinkle: 0, spin: 1.5, gain: 1 });
      for (let i = 0; i < 4; i++) {
        const ang = (i / 4) * Math.PI * 2;
        _tmp.copy(carVel).multiplyScalar(0.5).addScaledVector(right, Math.cos(ang) * 80).addScaledVector(fwd, Math.sin(ang) * 95).addScaledVector(up, -35);
        this.alpha.emit(s, under.x, under.y, under.z, _tmp.x, _tmp.y, _tmp.z);
      }
    } else {
      this.wave(under, up, { kind: grounded ? WAVE.dust : WAVE.jump, color: grounded ? 0xe7e5e4 : 0xdbeafe, r0: 20, r1: 70, life: 0.22, alpha: grounded ? 0.38 : 0.42, thick: 0.8 });
      this.wave(under, up, { kind: WAVE.jump, color: 0xe0f2fe, r0: 12, r1: 45, life: 0.16, alpha: 0.26, thick: 0.6 });
      if (grounded) {
        // a little dust squeezed out from under the wheels
        s.set({ life: 0.32, size0: 8, size1: 22, c0: 0xe7e5e4, c1: 0xd6d3d1, shape: PS.smoke, alpha: 0.18, gravity: 10, drag: 5.5, stretch: 0, turb: 6, twinkle: 0, spin: 1.2, delay: 0, gain: 1 });
        for (let i = 0; i < 5; i++) {
          const ang = (i / 5) * Math.PI * 2 + Math.random() * 0.3;
          const sp = 70 + Math.random() * 60;
          _tmp.copy(carVel).multiplyScalar(0.2).addScaledVector(right, Math.cos(ang) * sp * 0.8).addScaledVector(fwd, Math.sin(ang) * sp).addScaledVector(up, 8 + Math.random() * 15);
          s.life = 0.25 + Math.random() * 0.12;
          this.alpha.emit(s, under.x, under.y, under.z, _tmp.x, _tmp.y, _tmp.z);
        }
      }
      s.set({ life: 0.18, size0: 3, size1: 0.8, c0: 0xffffff, c1: 0xbae6fd, shape: PS.star, alpha: 0.6, gravity: -300, drag: 4, stretch: 0, turb: 0, twinkle: 0.4, spin: 0, delay: 0, gain: 1.3 });
      for (let i = 0; i < 3; i++) {
        const ang = Math.random() * Math.PI * 2;
        _tmp.copy(carVel).multiplyScalar(0.3).addScaledVector(right, Math.cos(ang) * 100).addScaledVector(fwd, Math.sin(ang) * 110).addScaledVector(up, 20 + Math.random() * 30);
        this.add.emit(s, under.x, under.y, under.z, _tmp.x, _tmp.y, _tmp.z);
      }
    }
  }

  /** landing thud, intensity 0..1 - a small puff of dust about the size of the car, never a big cloud */
  land(p: THREE.Vector3, n: THREE.Vector3, fwd: THREE.Vector3, right: THREE.Vector3, k: number): void {
    const s = this.spec;
    if (k > 0.45) this.wave(p, n, { kind: WAVE.dust, color: 0xe7e5e4, r0: 30, r1: 70 + k * 40, life: 0.24 + k * 0.06, alpha: 0.18 + k * 0.17, thick: 0.9 });
    const count = Math.round(3 + k * 5);
    s.set({ life: 0.4, size0: 10, size1: 26 + k * 12, c0: 0xe7e5e4, c1: 0xd6d3d1, shape: PS.smoke, alpha: 0.1 + k * 0.12, gravity: 15, drag: 5, stretch: 0, turb: 6, twinkle: 0, spin: 1, delay: 0, gain: 1 });
    for (let i = 0; i < count; i++) {
      const ang = (i / count) * Math.PI * 2 + Math.random() * 0.4;
      const sp = (70 + Math.random() * 70) * (0.6 + k * 0.5);
      _tmp.set(0, 0, 0).addScaledVector(right, Math.cos(ang) * sp * 0.8).addScaledVector(fwd, Math.sin(ang) * sp).addScaledVector(n, 10 + Math.random() * 25 * k);
      s.life = 0.28 + Math.random() * 0.18;
      this.alpha.emit(s, p.x, p.y, p.z, _tmp.x, _tmp.y, _tmp.z);
    }
    if (k > 0.8) {
      s.set({ life: 0.18, size0: 3, size1: 1, c0: 0xfff4d6, c1: 0xfbbf24, shape: PS.spark, alpha: 0.9, gravity: -900, drag: 3, stretch: 0.015, turb: 0, twinkle: 0, spin: 0, gain: 1.6 });
      for (let i = 0; i < 4; i++) {
        const ang = Math.random() * Math.PI * 2;
        _tmp.set(0, 0, 0).addScaledVector(right, Math.cos(ang) * 220).addScaledVector(fwd, Math.sin(ang) * 220).addScaledVector(n, 60 + Math.random() * 80);
        this.add.emit(s, p.x, p.y, p.z, _tmp.x, _tmp.y, _tmp.z);
      }
    }
  }

  /** breaking the sound barrier: a vapour cone ring behind the car */
  boom(p: THREE.Vector3, fwd: THREE.Vector3, carVel: THREE.Vector3): void {
    const s = this.spec;
    // kept well inside the chase camera's view: a ring this close to the camera that grows past it fills the screen
    this.wave(p, fwd, { kind: WAVE.boom, color: 0x9be7ff, r0: 40, r1: 210, life: 0.42, alpha: 0.6 });
    this.wave(p, fwd, { kind: WAVE.boom, color: 0xd8b4fe, r0: 30, r1: 150, life: 0.32, alpha: 0.4, delay: 0.06 });
    s.set({ life: 0.55, size0: 24, size1: 110, c0: 0xf0f9ff, c1: 0xdbeafe, shape: PS.smoke, alpha: 0.22, gravity: 0, drag: 3.5, stretch: 0, turb: 20, twinkle: 0, spin: 1.5, delay: 0, gain: 1 });
    _a.set(Math.abs(fwd.y) < 0.9 ? 0 : 1, Math.abs(fwd.y) < 0.9 ? 1 : 0, 0);
    _b.crossVectors(fwd, _a).normalize();
    _c.crossVectors(fwd, _b).normalize();
    for (let i = 0; i < 14; i++) {
      const ang = (i / 14) * Math.PI * 2;
      _tmp.copy(carVel).multiplyScalar(0.55).addScaledVector(_b, Math.cos(ang) * 380).addScaledVector(_c, Math.sin(ang) * 380);
      this.alpha.emit(s, p.x, p.y, p.z, _tmp.x, _tmp.y, _tmp.z);
    }
    s.set({ life: 0.3, size0: 8, size1: 2, c0: 0xffffff, c1: 0x7dd3fc, shape: PS.streak, alpha: 0.85, gravity: 0, drag: 2.5, stretch: 0.04, turb: 0, twinkle: 0, spin: 0, gain: 1.8 });
    for (let i = 0; i < 18; i++) {
      const ang = (i / 18) * Math.PI * 2;
      _tmp.copy(carVel).multiplyScalar(0.7).addScaledVector(_b, Math.cos(ang) * 520).addScaledVector(_c, Math.sin(ang) * 520);
      this.add.emit(s, p.x, p.y, p.z, _tmp.x, _tmp.y, _tmp.z);
    }
  }
}

// ---------- ball trail ----------

const TRAIL_VERT = /* glsl */ `
  attribute vec3 aTan;
  attribute float aSide;
  attribute float aT;
  attribute float aArc;
  uniform float uWidth;
  varying float vS;
  varying float vT;
  varying float vArc;
  void main() {
    vec3 c = position;
    vec3 v = normalize(cameraPosition - c);
    vec3 side = cross(aTan, v);
    float l = length(side);
    side = l > 1e-4 ? side / l : vec3(0.0, 1.0, 0.0);
    // full width right behind the ball, tapering to a fine point
    float w = uWidth * (1.0 - aT) * (0.35 + 0.65 * (1.0 - aT));
    vS = aSide;
    vT = aT;
    vArc = aArc;
    gl_Position = projectionMatrix * viewMatrix * vec4(c + side * aSide * w, 1.0);
  }
`;

const TRAIL_FRAG = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  uniform float uTime;
  varying float vS;
  varying float vT;
  varying float vArc;
  float h11(float p) { return fract(sin(p * 127.1) * 43758.5453); }
  float vn(float x) {
    float i = floor(x);
    float f = fract(x);
    f = f * f * (3.0 - 2.0 * f);
    return mix(h11(i), h11(i + 1.0), f);
  }
  void main() {
    float s = vS;
    float glow = exp(-s * s * 2.6);
    float core = exp(-s * s * 22.0);
    // two energy filaments twisting around the core, left behind in the air
    float f1 = exp(-pow((s - 0.55 * sin(vArc * 0.011 + uTime * 2.0)) * 7.0, 2.0));
    float f2 = exp(-pow((s - 0.55 * sin(vArc * 0.011 + uTime * 2.0 + 3.14159)) * 7.0, 2.0));
    // turbulent wisps breaking up toward the tail
    float wisp = vn(vArc * 0.012 + s * 3.0 - uTime * 3.0) * vn(vArc * 0.031 - s * 5.0 + 11.0);
    float fadeT = pow(1.0 - vT, 1.6);
    float breakup = mix(1.0, smoothstep(0.15, 0.7, wisp), smoothstep(0.2, 0.9, vT));
    float a = (glow * 0.45 * breakup + core * 0.9 + (f1 + f2) * 0.5 * (1.0 - vT)) * fadeT * uOpacity;
    // the first stretch blends into the ball instead of starting with a hard edge
    a *= smoothstep(0.0, 0.05, vT);
    vec3 col = uColor * (1.3 + glow * 0.6) + vec3(1.0) * core * (0.9 - vT * 0.6) + vec3(1.0) * (f1 + f2) * 0.3;
    if (a < 0.003) discard;
    gl_FragColor = vec4(col * a, a);
    ${FRAG_TAIL}
  }
`;

/** Camera-facing energy trail behind the ball. Points age out by time, so it shrinks smoothly. */
export class BallTrail {
  public readonly mesh: THREE.Mesh;
  private readonly n: number;
  private readonly pts: THREE.Vector3[];
  private readonly born: Float32Array;
  private readonly arc: Float32Array;
  private head = 0;
  private count = 0;
  private time = 0;
  private arcTotal = 0;
  private readonly pos: Float32Array;
  private readonly tan: Float32Array;
  private readonly tAttr: Float32Array;
  private readonly arcAttr: Float32Array;
  private readonly mat: THREE.ShaderMaterial;
  private readonly lastPt = new THREE.Vector3();
  /** seconds a point lives */
  public maxAge = 0.32;

  constructor(points: number, width: number) {
    this.n = points;
    this.pts = Array.from({ length: points }, () => new THREE.Vector3());
    this.born = new Float32Array(points);
    this.arc = new Float32Array(points);
    const V = points * 2;
    this.pos = new Float32Array(V * 3);
    this.tan = new Float32Array(V * 3);
    this.tAttr = new Float32Array(V);
    this.arcAttr = new Float32Array(V);
    const side = new Float32Array(V);
    const idx: number[] = [];
    for (let i = 0; i < points; i++) {
      side[i * 2] = -1;
      side[i * 2 + 1] = 1;
      if (i < points - 1) {
        const a = i * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aTan', new THREE.BufferAttribute(this.tan, 3).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aT', new THREE.BufferAttribute(this.tAttr, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aArc', new THREE.BufferAttribute(this.arcAttr, 1).setUsage(THREE.DynamicDrawUsage));
    g.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    g.setIndex(idx);
    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uColor: { value: new THREE.Color(0xe2e8f0) },
        uOpacity: { value: 0.6 },
        uTime: { value: 0 },
        uWidth: { value: width },
      },
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.mesh = new THREE.Mesh(g, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 4;
  }

  setColor(hex: number): void {
    (this.mat.uniforms.uColor.value as THREE.Color).setHex(hex);
  }

  setOpacity(o: number): void {
    this.mat.uniforms.uOpacity.value = o;
  }

  setWidth(w: number): void {
    this.mat.uniforms.uWidth.value = w;
  }

  clear(): void {
    this.count = 0;
    this.head = 0;
    this.mesh.visible = false;
  }

  private at(i: number): number {
    // logical 0 = newest
    return (this.head - 1 - i + this.n * 2) % this.n;
  }

  push(p: THREE.Vector3, active: boolean, dt: number): void {
    this.time += dt;
    this.mat.uniforms.uTime.value = this.time;
    if (active) {
      const d = this.count > 0 ? this.lastPt.distanceTo(p) : 0;
      if (this.count === 0 || d > 8) {
        if (d > 600) this.count = 0; // teleported (kickoff reset, replay jump)
        if (this.count === 0) this.arcTotal = 0;
        this.arcTotal += d;
        this.pts[this.head].copy(p);
        this.born[this.head] = this.time;
        this.arc[this.head] = this.arcTotal;
        this.head = (this.head + 1) % this.n;
        this.count = Math.min(this.count + 1, this.n);
        this.lastPt.copy(p);
      }
    }
    // drop expired points from the tail
    while (this.count > 0 && this.time - this.born[this.at(this.count - 1)] > this.maxAge) this.count--;
    const n = this.count;
    if (n < 2) {
      this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;
    // the head always sits on the ball, even between recorded points
    for (let i = 0; i < this.n; i++) {
      const li = Math.min(i, n - 1);
      const k = this.at(li);
      const pt = i === 0 && active ? p : this.pts[k];
      const kn = this.at(Math.max(0, li - 1));
      const kp = this.at(Math.min(n - 1, li + 1));
      _tmp.subVectors(this.pts[kn], this.pts[kp]);
      if (li === 0 && active) _tmp.subVectors(p, this.pts[kp]);
      if (_tmp.lengthSq() < 1e-6) _tmp.set(0, 0, 1);
      _tmp.normalize();
      // taper by age so a slowing ball pulls its trail in
      const age = (this.time - this.born[k]) / this.maxAge;
      const order = li / (n - 1);
      const t = i < n ? Math.min(1, Math.max(age, order * 0.85)) : 1;
      for (let s = 0; s < 2; s++) {
        const v = i * 2 + s;
        this.pos[v * 3] = pt.x;
        this.pos[v * 3 + 1] = pt.y;
        this.pos[v * 3 + 2] = pt.z;
        this.tan[v * 3] = _tmp.x;
        this.tan[v * 3 + 1] = _tmp.y;
        this.tan[v * 3 + 2] = _tmp.z;
        this.tAttr[v] = t;
        this.arcAttr[v] = this.arc[k];
      }
    }
    const g = this.mesh.geometry;
    for (const k of ['position', 'aTan', 'aT', 'aArc']) (g.getAttribute(k) as THREE.BufferAttribute).needsUpdate = true;
  }
}
