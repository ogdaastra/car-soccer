import * as THREE from 'three';
import {
  GoalFx, GoalFxFrame, StadiumFx, GpuParticles, ParticleSpec, PS, Shocks, NOISE_GLSL, FRAG_TAIL,
  LENS, smooth, easeOut, rand, toWorld,
} from './kit';
import type { CloudFn } from './tidalSplash';

/**
 * "Ground Zero" (original design, white colourway): a blinding flash and a white-hot fireball
 * punch out of the net, a ground shock and a dust skirt race across the pitch, then the fireball
 * climbs on a churning column and rolls itself into a towering mushroom cloud: a domed cap over a
 * rolling vortex ring, with condensation rings flashing out around the stem. Then it slowly
 * dissolves into drifting smoke.
 *
 * The cloud body is three procedural meshes (dome, ring and stem) built in the vertex shader
 * from a grid, displaced by fbm noise and shaded as lit smoke with a cooling inner glow. They are
 * drawn opaque and dissolve with a noise threshold, so they never need sorting.
 */

const SHAPE = { dome: 0, ring: 1, stem: 2 } as const;

const BODY_VERT = /* glsl */ `
  uniform int uShape;
  uniform float uT;
  uniform vec3 uC;      // centre (dome / ring) or base (stem)
  uniform vec3 uR;      // dome: radii xyz | ring: major, minor, - | stem: height, top radius, base radius
  uniform float uRoll;  // ring roll angle (rad)
  uniform float uAmp;   // displacement amplitude (fraction of the local radius)
  varying vec3 vW;
  varying vec3 vN;
  varying vec3 vQ;      // noise domain point (stable while the shape grows)
  varying float vH;     // 0 bottom .. 1 top of the part
  varying float vD;     // displacement noise
  ${NOISE_GLSL}
  void main() {
    float u = uv.x * 6.2831853;
    float v = uv.y;
    vec3 p;
    vec3 n;
    vec3 q;
    float rad;
    if (uShape == 0) {
      // dome: an ellipsoid, flattened by uR
      float ph = v * 3.14159265;
      vec3 d = vec3(sin(ph) * cos(u), -cos(ph), sin(ph) * sin(u));
      p = d * uR;
      n = normalize(d / max(uR, vec3(1.0)));
      q = d * 3.0 + vec3(0.0, -uT * 0.35, 0.0);
      rad = min(uR.x, uR.y);
      vH = v;
    } else if (uShape == 1) {
      // ring: a torus lying flat, rolling outward over the top like a smoke ring
      float ph = v * 6.2831853;
      vec3 radial = vec3(cos(u), 0.0, sin(u));
      vec3 local = radial * cos(ph) + vec3(0.0, sin(ph), 0.0);
      p = radial * uR.x + local * uR.y;
      n = local;
      float pr = ph + uRoll;
      q = (radial * (2.2 + 0.9 * cos(pr)) + vec3(0.0, 0.9 * sin(pr), 0.0)) * 2.2;
      rad = uR.y;
      vH = 0.5 + 0.5 * sin(ph);
    } else {
      // stem: a column that flares into a skirt at the ground
      float h = v;
      float r = mix(uR.z, uR.y, smoothstep(0.0, 0.35, h)) + (uR.z - uR.y) * 0.25 * exp(-h * 14.0);
      vec3 radial = vec3(cos(u), 0.0, sin(u));
      p = radial * r + vec3(0.0, h * uR.x, 0.0);
      float slope = (uR.y - uR.z) * 3.0 / max(uR.x, 1.0) * (1.0 - smoothstep(0.0, 0.35, h));
      n = normalize(radial - vec3(0.0, slope, 0.0));
      q = vec3(cos(u) * 2.0, h * 7.0 - uT * 1.6, sin(u) * 2.0);
      rad = r;
      vH = h;
    }
    float d = gfxFbm(q + vec3(uT * 0.08));
    float lump = gfxNoise(q * 2.3 + vec3(3.1, uT * 0.1, 7.7));
    vD = d;
    p += n * ((d - 0.45) + (lump * lump - 0.3) * 0.5) * uAmp * rad;
    vec4 wp = modelMatrix * vec4(p + uC, 1.0);
    vW = wp.xyz;
    vN = normalize(mat3(modelMatrix) * n);
    vQ = q;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const BODY_FRAG = /* glsl */ `
  uniform float uT;
  uniform float uHeat;      // 0..1 inner glow (white-hot early, cooling to smoke)
  uniform float uDissolve;  // 0 solid .. 1 gone
  uniform vec3 uLit;
  uniform vec3 uDark;
  uniform vec3 uHot;
  varying vec3 vW;
  varying vec3 vN;
  varying vec3 vQ;
  varying float vH;
  varying float vD;
  ${NOISE_GLSL}
  void main() {
    float detail = gfxFbm(vQ * 3.1 + vec3(0.0, -uT * 0.6, uT * 0.2));
    float fine = gfxFbm(vQ * 9.0 + vec3(uT * 0.3, -uT * 0.9, 0.0));
    float puff = clamp(vD * 0.6 + detail * 0.55 + fine * 0.25, 0.0, 1.0);
    // dissolve from the thin, low-density wisps first
    if (puff < uDissolve * 1.15 - 0.05) discard;
    vec3 n = normalize(vN);
    vec3 v = normalize(cameraPosition - vW);
    if (dot(n, v) < 0.0) n = -n;
    vec3 L = normalize(vec3(-0.35, 0.9, 0.3));
    float lam = 0.5 + 0.5 * dot(n, L);
    // self-shadowed billows: the crevices between puffs go dark, the tops catch the light
    float shade = pow(lam, 1.3) * (0.3 + 1.0 * smoothstep(0.25, 0.85, puff));
    vec3 col = mix(uDark, uLit, clamp(shade, 0.0, 1.0));
    // creases glow from the hot core while it's still burning
    float crease = smoothstep(0.62, 0.18, puff);
    float glow = uHeat * (0.35 + crease * 1.2) * (0.6 + 0.4 * vH);
    col += uHot * glow;
    // a soft rim of scattered light
    float rim = pow(1.0 - abs(dot(n, v)), 3.0);
    col += uLit * rim * 0.18;
    // charred edge just before a patch dissolves away
    float edge = smoothstep(0.08, 0.0, puff - (uDissolve * 1.15 - 0.05));
    col = mix(col, uDark * 0.8, edge * step(0.001, uDissolve) * 0.6);
    gl_FragColor = vec4(col, 1.0);
    ${FRAG_TAIL}
  }
`;

interface Body {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
}

export class GroundZero implements GoalFx {
  public readonly group = new THREE.Group();
  private t = -1;
  private fr!: GoalFxFrame;
  private readonly shocks = new Shocks();
  private readonly spec = new ParticleSpec();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly dome: Body;
  private readonly ring: Body;
  private readonly stem: Body;
  /** where the fireball starts (the ball) and where the column settles, in world space */
  private readonly start = new THREE.Vector3();
  private readonly base = new THREE.Vector3();
  private readonly cap = new THREE.Vector3();
  private rings = 0;
  private puffAcc = 0;

  constructor(private readonly add: GpuParticles, private readonly alpha: GpuParticles, private readonly cloud: CloudFn) {
    this.group.name = 'ground-zero';
    this.group.visible = false;
    this.group.add(this.shocks.group);
    this.dome = this.makeBody(SHAPE.dome, 96, 48);
    this.ring = this.makeBody(SHAPE.ring, 128, 40);
    this.stem = this.makeBody(SHAPE.stem, 64, 64);
    this.group.add(this.stem.mesh, this.ring.mesh, this.dome.mesh);
  }

  get active(): boolean {
    return this.t >= 0;
  }

  private makeBody(shape: number, su: number, sv: number): Body {
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uShape: { value: shape },
        uT: { value: 0 },
        uC: { value: new THREE.Vector3() },
        uR: { value: new THREE.Vector3(1, 1, 1) },
        uRoll: { value: 0 },
        uAmp: { value: 0.3 },
        uHeat: { value: 1 },
        uDissolve: { value: 0 },
        // titanium-white smoke: bright cool white, silver-grey in shadow, a white-hot glow inside
        uLit: { value: new THREE.Color(0.9, 0.92, 0.95) },
        uDark: { value: new THREE.Color(0.3, 0.33, 0.39) },
        uHot: { value: new THREE.Color(1.0, 0.97, 0.9) },
      },
      vertexShader: BODY_VERT,
      fragmentShader: BODY_FRAG,
      side: THREE.DoubleSide,
    });
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1, su, sv), mat);
    mesh.frustumCulled = false;
    mesh.renderOrder = 4;
    mesh.visible = false;
    return { mesh, mat };
  }

  trigger(fr: GoalFxFrame): void {
    this.clear();
    this.fr = fr;
    this.t = 0;
    this.rings = 0;
    this.puffAcc = 0;
    this.group.visible = true;
    const o = fr.origin;
    this.start.set(o.x, Math.max(140, o.y), o.z);
    // the column stands just out in front of the goal so the cap clears the back wall
    const lx = THREE.MathUtils.clamp(o.x * fr.f, -450, 450);
    toWorld(fr, lx, 0, 900, this.base);
    this.cap.copy(this.start);
    this.impact();
  }

  private impact(): void {
    const fr = this.fr;
    const o = this.start;
    const s = this.spec;
    // the flash
    s.set({ life: 0.4, size0: 380, size1: 1200, c0: 0xffffff, c1: 0xe0ecff, shape: PS.glow, alpha: 0.85, gain: 1.1 });
    this.add.emit(s, o.x, o.y, o.z, 0, 0, 0);
    s.set({ life: 0.22, size0: 900, size1: 200, c0: 0xffffff, shape: PS.star, alpha: 0.6, spin: 1.5, gain: 1.0 });
    this.add.emit(s, o.x, o.y, o.z, 0, 0, 0);
    // white-hot sparks and glowing debris
    const up = this.tmp2.set(0, 0.5, fr.f).normalize();
    s.set({ life: 1.1, size0: 9, size1: 2, c0: 0xffffff, c1: 0xcbd5e1, shape: PS.spark, alpha: 1, gravity: -1400, drag: 0.7, stretch: 0.03, gain: 2.0 });
    this.add.burst(s, 320, o, 1200, 4200, up, 0.6);
    s.set({ life: 2.0, size0: 16, size1: 10, c0: 0x94a3b8, c1: 0x475569, shape: PS.shard, alpha: 1, gravity: -1500, drag: 0.4, spin: 9 });
    this.alpha.burst(s, 120, o, 700, 2600, up, 0.7);
    s.set({ life: 2.6, size0: 7, size1: 3, c0: 0xffffff, c1: 0xfde68a, shape: PS.ember, alpha: 1, gravity: -500, drag: 1.4, turb: 40, twinkle: 0.5, gain: 1.8 });
    this.add.burst(s, 140, o, 300, 1500, up, 0.8);
    // shock shell and the ground shock racing across the pitch
    this.shocks.add(o, 0xffffff, 60, 2600, 0.9);
    this.tmp.set(o.x, 10, o.z);
    this.shocks.add(this.tmp, 0xf8fafc, 80, 5200, 1.4, 0, new THREE.Vector3(0, 1, 0));
    this.shocks.add(this.tmp, 0xe2e8f0, 60, 3400, 1.1, 0.15, new THREE.Vector3(0, 1, 0));
    // dust skirt rolling out along the ground
    for (let i = 0; i < 54; i++) {
      const a = (i / 54) * Math.PI * 2 + rand(-0.05, 0.05);
      const sp = rand(900, 1900);
      this.tmp.set(o.x + Math.cos(a) * 80, 40, o.z + Math.sin(a) * 80);
      this.tmp2.set(Math.cos(a) * sp, rand(30, 120), Math.sin(a) * sp);
      const g = rand(0.8, 0.9);
      this.cloud(this.tmp, this.tmp2, rand(2.4, 3.6), rand(120, 180), rand(520, 760), g, g + 0.01, g + 0.03, 0.62, 20, 1.3);
    }
  }

  update(dt: number, st: StadiumFx): void {
    if (this.t < 0) return;
    this.t += dt;
    const t = this.t;
    this.shocks.update(dt);

    // ---- the cloud's shape over time ----
    const move = easeOut(t / 1.3);
    const rise = easeOut((t - 0.45) / 3.4);
    const grow = easeOut((t - 0.2) / 3.0);
    const fire = easeOut(t / 0.55);
    const cx = THREE.MathUtils.lerp(this.start.x, this.base.x, move);
    const cz = THREE.MathUtils.lerp(this.start.z, this.base.z, move);
    const capY = THREE.MathUtils.lerp(this.start.y + 120, 1420, rise);
    const domeX = THREE.MathUtils.lerp(60, 330, fire) + 540 * grow;
    const domeY = THREE.MathUtils.lerp(60, 330, fire) + 40 * grow;
    this.cap.set(cx, capY, cz);

    const dissolve = smooth(4.6, 7.0, t);
    const heat = 1 - 0.82 * smooth(0.2, 2.8, t);
    const setBody = (b: Body, visible: boolean, c: THREE.Vector3, r: THREE.Vector3, amp: number) => {
      b.mesh.visible = visible && dissolve < 0.999;
      const u = b.mat.uniforms;
      u.uT.value = t;
      (u.uC.value as THREE.Vector3).copy(c);
      (u.uR.value as THREE.Vector3).copy(r);
      u.uAmp.value = amp;
      u.uHeat.value = heat;
      u.uDissolve.value = dissolve;
    };

    // dome: the fireball, flattening into the cap as it climbs
    setBody(this.dome, true, this.tmp.set(cx, capY + domeY * 0.12, cz), this.tmp2.set(domeX, domeY, domeX), 0.4);

    // ring: the rolling vortex under the cap
    const ringOn = smooth(0.55, 1.0, t);
    const major = domeX * 0.78;
    const minor = Math.max(30, domeY * 0.62 * ringOn);
    this.ring.mat.uniforms.uRoll.value = t * 1.5;
    setBody(this.ring, t > 0.55, this.tmp.set(cx, capY - domeY * 0.28, cz), this.tmp2.set(major, minor, 0), 0.38);

    // stem: from the ground up into the cap
    const stemOn = smooth(0.5, 1.1, t);
    const stemTop = Math.max(10, (capY - domeY * 0.35) * stemOn);
    const topR = 70 + 120 * grow;
    setBody(this.stem, t > 0.5, this.tmp.set(cx, 0, cz), this.tmp2.set(stemTop, topR, topR * 2.4 + 120), 0.42);

    // ---- condensation rings flashing out around the column ----
    const ringTimes = [0.85, 1.35, 2.0];
    while (this.rings < ringTimes.length && t >= ringTimes[this.rings]) {
      const k = this.rings++;
      const y = capY * (0.42 + 0.18 * k);
      this.tmp.set(cx, y, cz);
      this.shocks.add(this.tmp, 0xffffff, topR * 1.6, 1500 + 500 * k, 1.1, 0, new THREE.Vector3(0, 1, 0));
      for (let i = 0; i < 26; i++) {
        const a = (i / 26) * Math.PI * 2;
        this.tmp.set(cx + Math.cos(a) * topR * 2, y, cz + Math.sin(a) * topR * 2);
        this.tmp2.set(Math.cos(a) * rand(700, 1000), rand(-20, 30), Math.sin(a) * rand(700, 1000));
        this.cloud(this.tmp, this.tmp2, rand(1.0, 1.6), 50, rand(200, 320), 0.97, 0.98, 1.0, 0.45, 10, 2.2);
      }
    }

    // ---- billowing smoke that softens the cap and column ----
    this.puffAcc += dt * (t < 4.8 ? 34 : 6);
    while (this.puffAcc >= 1) {
      this.puffAcc -= 1;
      const a = Math.random() * Math.PI * 2;
      const onCap = Math.random() < 0.65;
      if (onCap) {
        this.tmp.set(cx + Math.cos(a) * major, capY - domeY * 0.2 + rand(-60, 80), cz + Math.sin(a) * major);
        this.tmp2.set(Math.cos(a) * rand(60, 180), rand(40, 160), Math.sin(a) * rand(60, 180));
      } else {
        const y = rand(0.1, 0.9) * stemTop;
        this.tmp.set(cx + Math.cos(a) * topR, y, cz + Math.sin(a) * topR);
        this.tmp2.set(Math.cos(a) * 40, rand(220, 420), Math.sin(a) * 40);
      }
      const g = rand(0.86, 0.97);
      this.cloud(this.tmp, this.tmp2, rand(1.6, 2.6), rand(90, 140), rand(300, 480), g, g + 0.01, g + 0.03, 0.5 * (1 - dissolve), 30, 1.0);
    }

    // glowing embers drifting down out of the cap while it still burns
    if (t > 0.8 && t < 4.0 && Math.random() < dt * 30) {
      const s = this.spec;
      const a = Math.random() * Math.PI * 2;
      s.set({ life: rand(1.2, 2.0), size0: 6, size1: 2, c0: 0xffffff, c1: 0xfef3c7, shape: PS.ember, alpha: 1, gravity: -260, drag: 1.0, turb: 30, twinkle: 0.6, gain: 1.6 });
      this.add.emit(s, cx + Math.cos(a) * major * 0.9, capY - domeY * 0.4, cz + Math.sin(a) * major * 0.9, Math.cos(a) * 120, -60, Math.sin(a) * 120);
    }

    // ---- what it does to the stadium ----
    const tail = 1 - smooth(5.0, 7.0, t);
    st.flash = 90 * Math.exp(-t * 3.2) + 22 * heat * smooth(0.3, 0.9, t) * tail;
    st.flashColor.setHex(0xf4f7ff);
    if (t < 0.4) st.flashPos.copy(this.start);
    else st.flashPos.copy(this.cap);
    st.shake = Math.max(st.shake, 46 * Math.exp(-t * 3.4) + 8 * smooth(0.4, 0.8, t) * (1 - smooth(2.2, 3.4, t)));
    st.dim = Math.max(st.dim, 0.3 * smooth(0.4, 1.2, t) * tail);
    st.tint.setRGB(1.06, 1.04, 1.0);
    st.tintAmt = 0.3 * (1 - smooth(0.2, 1.4, t)) + 0.12 * tail;
    st.lens = LENS.heat;
    st.lensAmt = Math.min(1, 0.85 * Math.exp(-t * 1.6) + 0.25 * heat * tail);
    st.beamOverride = true;
    st.beamColor.setRGB(0.95, 0.97, 1.0);
    if (t < 0.12) st.lensPulse = Math.max(st.lensPulse, 1);

    if (t > 7.2) {
      this.t = -1;
      this.group.visible = false;
      for (const b of [this.dome, this.ring, this.stem]) b.mesh.visible = false;
    }
  }

  clear(): void {
    this.t = -1;
    this.shocks.clear();
    this.group.visible = false;
    for (const b of [this.dome, this.ring, this.stem]) b.mesh.visible = false;
  }
}
