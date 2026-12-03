import * as THREE from 'three';
import {
  GoalFx, GoalFxFrame, StadiumFx, GpuParticles, ParticleSpec, PS, Shocks, NOISE_GLSL, Ribbon,
  LENS, smooth, clamp01, rand, toWorld,
} from './kit';
import type { CloudFn } from './tidalSplash';

/**
 * "Twin Dragons" (original design): two long serpentine dragons, one crimson and one gold, burst
 * out of the net in a double helix, sweep out over the stands breathing fire (the rim answers
 * with pillars of flame), then circle each other above the goal and duel with fire until the
 * streams meet and detonate into a stadium-sized fireball. Sky lanterns drift up from every
 * stand and fireworks bloom all around the roof before the dragons spiral away into embers.
 */

const RINGS = 84;
const SIDES = 18;
const BODY_LEN = 4600;
const TRAIL_MAX = 520;

interface DragonStyle {
  body: number;
  belly: number;
  glow: number;
  spine: number;
  horn: number;
  mane: number;
  fire0: number;
  fire1: number;
}

const CRIMSON: DragonStyle = { body: 0xa3141b, belly: 0xf6b73c, glow: 0xff6a1a, spine: 0xf5a524, horn: 0xffe7a8, mane: 0xffa21a, fire0: 0xfff2c4, fire1: 0xff5a14 };
const GOLDEN: DragonStyle = { body: 0xc8901a, belly: 0xfff0c8, glow: 0xffd75a, spine: 0xd61f26, horn: 0xfff7e6, mane: 0xff3b2a, fire0: 0xffffff, fire1: 0xffb21f };

/** tapered tube along a curve */
function taperTube(curve: THREE.Curve<THREE.Vector3>, segs: number, radial: number, r0: number, r1: number): THREE.BufferGeometry {
  const frames = curve.computeFrenetFrames(segs, false);
  const pos: number[] = [];
  const nrm: number[] = [];
  const idx: number[] = [];
  const n = new THREE.Vector3();
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const p = curve.getPointAt(t);
    const r = r0 + (r1 - r0) * Math.pow(t, 0.8);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      n.copy(frames.normals[i]).multiplyScalar(Math.cos(a)).addScaledVector(frames.binormals[i], Math.sin(a));
      pos.push(p.x + n.x * r, p.y + n.y * r, p.z + n.z * r);
      nrm.push(n.x, n.y, n.z);
    }
  }
  const row = radial + 1;
  for (let i = 0; i < segs; i++) {
    for (let j = 0; j < radial; j++) {
      const a = i * row + j;
      idx.push(a, a + row, a + 1, a + row, a + row + 1, a + 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nrm, 3));
  g.setIndex(idx);
  return g;
}

function ellipsoid(sx: number, sy: number, sz: number, w = 24, h = 16): THREE.BufferGeometry {
  return new THREE.SphereGeometry(1, w, h).scale(sx, sy, sz);
}

/** predict a GPU particle's position after t seconds (same integration as the shader) */
function predict(p: THREE.Vector3, v: THREE.Vector3, g: number, k: number, t: number, out: THREE.Vector3): THREE.Vector3 {
  const kk = Math.max(k, 0.001);
  const e = Math.exp(-kk * t);
  const gk = g / kk;
  return out.set(
    p.x + (v.x * (1 - e)) / kk,
    p.y + gk * t + ((v.y - gk) * (1 - e)) / kk,
    p.z + (v.z * (1 - e)) / kk
  );
}

class Dragon {
  readonly group = new THREE.Group();
  readonly head = new THREE.Group();
  private readonly jaw = new THREE.Group();
  private readonly body: THREE.Mesh;
  private readonly bodyPos: Float32Array;
  private readonly bodyNrm: Float32Array;
  private readonly spines: THREE.InstancedMesh;
  private readonly legs: THREE.Group[] = [];
  private readonly whiskers: Ribbon[] = [];
  private readonly whiskerPts: THREE.Vector3[][] = [[], []];
  private readonly uTime = { value: 0 };
  private readonly uFade = { value: 1 };
  private readonly uHot = { value: 0 };
  private readonly mats: THREE.Material[] = [];
  private readonly mouthMat: THREE.MeshBasicMaterial;
  private readonly trail: THREE.Vector3[] = [];
  readonly centers: THREE.Vector3[] = [];
  readonly tangents: THREE.Vector3[] = [];
  readonly normals: THREE.Vector3[] = [];
  readonly binormals: THREE.Vector3[] = [];
  readonly radii: number[] = [];
  readonly fwd = new THREE.Vector3(0, 0, 1);
  readonly up = new THREE.Vector3(0, 1, 0);
  readonly mouth = new THREE.Vector3();
  readonly vel = new THREE.Vector3();
  private readonly m4 = new THREE.Matrix4();
  private readonly q = new THREE.Quaternion();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly tmp3 = new THREE.Vector3();
  private readonly lastHead = new THREE.Vector3();
  private jawOpen = 0;

  constructor(readonly style: DragonStyle) {
    this.group.visible = false;
    for (let i = 0; i < RINGS; i++) {
      this.centers.push(new THREE.Vector3());
      this.tangents.push(new THREE.Vector3(0, 0, 1));
      this.normals.push(new THREE.Vector3(0, 1, 0));
      this.binormals.push(new THREE.Vector3(1, 0, 0));
      const u = i / (RINGS - 1);
      this.radii.push(u < 0.12 ? 115 + (u / 0.12) * 55 : 170 * Math.pow(1 - (u - 0.12) / 0.88, 0.85) + 9);
    }
    for (let i = 0; i < TRAIL_MAX; i++) this.trail.push(new THREE.Vector3());

    // ---- body ----
    const verts = RINGS * (SIDES + 1);
    this.bodyPos = new Float32Array(verts * 3);
    this.bodyNrm = new Float32Array(verts * 3);
    const uv = new Float32Array(verts * 2);
    const idx: number[] = [];
    for (let i = 0; i < RINGS; i++) {
      for (let j = 0; j <= SIDES; j++) {
        const k = i * (SIDES + 1) + j;
        uv[k * 2] = i / (RINGS - 1);
        uv[k * 2 + 1] = j / SIDES;
      }
    }
    const row = SIDES + 1;
    for (let i = 0; i < RINGS - 1; i++) {
      for (let j = 0; j < SIDES; j++) {
        const a = i * row + j;
        idx.push(a, a + 1, a + row, a + 1, a + row + 1, a + row);
      }
    }
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.BufferAttribute(this.bodyPos, 3).setUsage(THREE.DynamicDrawUsage));
    bg.setAttribute('normal', new THREE.BufferAttribute(this.bodyNrm, 3).setUsage(THREE.DynamicDrawUsage));
    bg.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    bg.setIndex(idx);
    const bodyMat = this.makeBodyMaterial();
    this.body = new THREE.Mesh(bg, bodyMat);
    this.body.frustumCulled = false;
    this.group.add(this.body);

    // ---- dorsal spines ----
    const spineGeo = new THREE.ConeGeometry(1, 1, 6).translate(0, 0.5, 0);
    const spineMat = this.track(new THREE.MeshStandardMaterial({
      color: style.spine, emissive: style.spine, emissiveIntensity: 0.55, metalness: 0.6, roughness: 0.3, transparent: true,
    }));
    this.spines = new THREE.InstancedMesh(spineGeo, spineMat, 44);
    this.spines.frustumCulled = false;
    this.group.add(this.spines);

    // ---- legs ----
    const clawMat = this.track(new THREE.MeshStandardMaterial({ color: style.horn, emissive: style.glow, emissiveIntensity: 0.25, metalness: 0.4, roughness: 0.35, transparent: true }));
    const legMat = this.track(new THREE.MeshStandardMaterial({ color: style.body, emissive: style.glow, emissiveIntensity: 0.12, metalness: 0.5, roughness: 0.4, transparent: true }));
    for (let l = 0; l < 4; l++) {
      const leg = new THREE.Group();
      const upper = new THREE.Mesh(new THREE.CapsuleGeometry(24, 120, 4, 10), legMat);
      upper.position.set(0, -70, -20);
      upper.rotation.x = 0.5;
      const lower = new THREE.Mesh(new THREE.CapsuleGeometry(18, 100, 4, 10), legMat);
      lower.position.set(0, -165, 30);
      lower.rotation.x = -0.6;
      leg.add(upper, lower);
      for (let c = 0; c < 4; c++) {
        const claw = new THREE.Mesh(new THREE.ConeGeometry(8, 54, 6), clawMat);
        const a = (c - 1.5) * 0.45;
        claw.position.set(Math.sin(a) * 26, -220, 60 + Math.cos(a) * 18);
        claw.rotation.set(1.9, a * 0.6, 0);
        leg.add(claw);
      }
      this.legs.push(leg);
      this.group.add(leg);
    }

    // ---- head ----
    this.mouthMat = new THREE.MeshBasicMaterial({ color: 0xff4a10, transparent: true });
    this.mats.push(this.mouthMat);
    this.buildHead();
    this.group.add(this.head);

    // ---- whiskers ----
    const whiskerMat = this.track(new THREE.MeshBasicMaterial({ color: style.mane, transparent: true, side: THREE.DoubleSide, blending: THREE.AdditiveBlending, depthWrite: false }));
    for (let w = 0; w < 2; w++) {
      const r = new Ribbon(16, whiskerMat);
      this.whiskers.push(r);
      for (let k = 0; k < 16; k++) this.whiskerPts[w].push(new THREE.Vector3());
      this.group.add(r.mesh);
    }
  }

  private track<T extends THREE.Material>(m: T): T {
    this.mats.push(m);
    return m;
  }

  private makeBodyMaterial(): THREE.MeshStandardMaterial {
    const st = this.style;
    const m = new THREE.MeshStandardMaterial({ color: 0xffffff, metalness: 0.55, roughness: 0.32, transparent: true });
    const uBody = { value: new THREE.Color(st.body) };
    const uBelly = { value: new THREE.Color(st.belly) };
    const uGlow = { value: new THREE.Color(st.glow) };
    m.onBeforeCompile = (shader) => {
      shader.uniforms.uBody = uBody;
      shader.uniforms.uBelly = uBelly;
      shader.uniforms.uGlow = uGlow;
      shader.uniforms.uTime = this.uTime;
      shader.uniforms.uFade = this.uFade;
      shader.uniforms.uHot = this.uHot;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vBUv;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBUv = uv;');
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec2 vBUv;
          uniform vec3 uBody; uniform vec3 uBelly; uniform vec3 uGlow;
          uniform float uTime; uniform float uFade; uniform float uHot;
          ${NOISE_GLSL}`
        )
        .replace(
          '#include <color_fragment>',
          `#include <color_fragment>
          float bScaleEdge;
          float bBelly;
          float bDissolve;
          {
            vec2 suv = vec2(vBUv.x * 150.0, vBUv.y * 20.0);
            suv.y += mod(floor(suv.x), 2.0) * 0.5;
            vec2 cell = fract(suv) - 0.5;
            float d = length(vec2(cell.x * 1.15 + 0.12, cell.y));
            bScaleEdge = smoothstep(0.34, 0.5, d);
            float side = abs(vBUv.y - 0.5);
            bBelly = 1.0 - smoothstep(0.17, 0.23, side);
            float plate = smoothstep(0.36, 0.5, abs(fract(vBUv.x * 70.0) - 0.5));
            vec3 scaleCol = uBody * (0.55 + 0.75 * (1.0 - d * 1.5)) * (0.85 + 0.3 * gfxNoise(vec3(vBUv * vec2(40.0, 6.0), 1.0)));
            // darker ridge line along the spine
            scaleCol *= 1.0 - 0.35 * (1.0 - smoothstep(0.0, 0.06, min(vBUv.y, 1.0 - vBUv.y)));
            vec3 bellyCol = uBelly * (0.75 + 0.25 * (1.0 - plate));
            diffuseColor.rgb = mix(scaleCol, bellyCol, bBelly);
            bDissolve = gfxFbm(vec3(vBUv * vec2(30.0, 4.0), 2.0));
            if (bDissolve > uFade + 0.02) discard;
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(0.22, 0.6, max(bScaleEdge, bBelly * 0.6));`
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          {
            float pulse = 0.55 + 0.45 * sin(vBUv.x * 46.0 - uTime * 9.0);
            totalEmissiveRadiance += uGlow * bScaleEdge * (1.0 - bBelly) * (0.35 + 0.9 * pulse) * (0.6 + uHot);
            totalEmissiveRadiance += uGlow * bBelly * 0.12;
            // burning edge when the dragon dissolves into embers
            totalEmissiveRadiance += vec3(1.0, 0.6, 0.2) * smoothstep(uFade - 0.12, uFade, bDissolve) * 4.0 * step(uFade, 0.999);
          }`
        );
    };
    m.customProgramCacheKey = () => 'dragon-body-v1';
    this.mats.push(m);
    return m;
  }

  private buildHead(): void {
    const st = this.style;
    const skin = this.track(new THREE.MeshStandardMaterial({ color: st.body, emissive: st.glow, emissiveIntensity: 0.1, metalness: 0.55, roughness: 0.35, transparent: true }));
    const gold = this.track(new THREE.MeshStandardMaterial({ color: st.spine, emissive: st.spine, emissiveIntensity: 0.35, metalness: 0.75, roughness: 0.28, transparent: true }));
    const horn = this.track(new THREE.MeshStandardMaterial({ color: st.horn, emissive: st.horn, emissiveIntensity: 0.12, metalness: 0.3, roughness: 0.42, transparent: true }));
    const tooth = this.track(new THREE.MeshStandardMaterial({ color: 0xfff8e8, roughness: 0.3, metalness: 0.1, transparent: true }));
    const eye = this.track(new THREE.MeshBasicMaterial({ color: new THREE.Color(1.0, 0.95, 0.55).multiplyScalar(3.0), transparent: true }));
    const dark = this.track(new THREE.MeshBasicMaterial({ color: 0x050200, transparent: true }));
    const mane = this.track(new THREE.MeshStandardMaterial({ color: st.mane, emissive: st.mane, emissiveIntensity: 0.9, roughness: 0.5, transparent: true, side: THREE.DoubleSide }));
    const H = this.head;
    const add = (g: THREE.BufferGeometry, m: THREE.Material, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0, parent: THREE.Object3D = H) => {
      const mesh = new THREE.Mesh(g, m);
      mesh.position.set(x, y, z);
      mesh.rotation.set(rx, ry, rz);
      parent.add(mesh);
      return mesh;
    };
    // skull, muzzle and nose
    add(ellipsoid(100, 78, 125), skin, 0, 22, 0);
    add(ellipsoid(72, 46, 140), skin, 0, 12, 150, -0.08);
    add(ellipsoid(52, 40, 46), skin, 0, 26, 270);
    add(ellipsoid(10, 8, 6), dark, 20, 44, 300);
    add(ellipsoid(10, 8, 6), dark, -20, 44, 300);
    // brows, cheeks, ridges
    for (const s of [-1, 1]) {
      add(ellipsoid(26, 20, 70), gold, s * 46, 72, 62, -0.25, s * 0.2);
      add(ellipsoid(40, 34, 60), skin, s * 66, -6, 40);
      add(ellipsoid(16, 12, 30), dark, s * 54, 56, 96, 0, s * 0.25);
      const e = add(ellipsoid(13, 13, 9), eye, s * 57, 56, 104, 0, s * 0.35);
      add(ellipsoid(2.5, 9, 2), dark, 0, 0, 8, 0, 0, 0, e);
      // cheek spikes sweeping back
      for (let k = 0; k < 3; k++) {
        add(new THREE.ConeGeometry(10, 90 - k * 18, 6).translate(0, 45, 0), gold, s * (88 + k * 6), -20 + k * 18, -10 - k * 22, -1.9 + k * 0.15, 0, s * -0.6);
      }
    }
    // teeth along the upper jaw
    for (const s of [-1, 1]) {
      for (let k = 0; k < 7; k++) {
        add(new THREE.ConeGeometry(6, 26, 5).rotateX(Math.PI), tooth, s * (52 - k * 3), -18, 110 + k * 24);
      }
    }
    add(new THREE.ConeGeometry(9, 40, 5).rotateX(Math.PI), tooth, 30, -22, 240);
    add(new THREE.ConeGeometry(9, 40, 5).rotateX(Math.PI), tooth, -30, -22, 240);
    // jaw (hinged)
    this.jaw.position.set(0, -8, 30);
    H.add(this.jaw);
    add(ellipsoid(62, 22, 150), skin, 0, -26, 110, 0, 0, 0, this.jaw);
    add(ellipsoid(50, 12, 130), this.mouthMat, 0, -10, 110, 0, 0, 0, this.jaw);
    for (const s of [-1, 1]) {
      for (let k = 0; k < 6; k++) add(new THREE.ConeGeometry(5.5, 22, 5), tooth, s * (44 - k * 3), -4, 90 + k * 26, 0, 0, 0, this.jaw);
    }
    // beard
    for (let k = 0; k < 5; k++) {
      add(new THREE.ConeGeometry(9, 110 + k * 10, 5).translate(0, -55, 0), mane, (k - 2) * 16, -40, 60 - Math.abs(k - 2) * 8, 0.5, 0, (k - 2) * 0.12, this.jaw);
    }
    // antler horns with tines
    for (const s of [-1, 1]) {
      const main = new THREE.CatmullRomCurve3([
        new THREE.Vector3(s * 38, 82, -10), new THREE.Vector3(s * 70, 150, -80), new THREE.Vector3(s * 92, 215, -190), new THREE.Vector3(s * 84, 262, -320),
      ]);
      H.add(new THREE.Mesh(taperTube(main, 18, 8, 17, 3), horn));
      for (const [at, len, out] of [[0.38, 80, 1], [0.66, 64, -0.4]] as const) {
        const b = main.getPointAt(at);
        const tine = new THREE.CatmullRomCurve3([
          b.clone(), b.clone().add(new THREE.Vector3(s * 20 * out, len * 0.6, len * 0.15)), b.clone().add(new THREE.Vector3(s * 34 * out, len, len * 0.1)),
        ]);
        H.add(new THREE.Mesh(taperTube(tine, 8, 6, 9, 2), horn));
      }
    }
    // flame mane around the back of the head
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      const len = 150 + (k % 3) * 50;
      add(new THREE.ConeGeometry(22, len, 5).translate(0, len / 2, 0), mane, Math.cos(a) * 80, 30 + Math.sin(a) * 70, -70, -1.9 + Math.sin(a) * 0.5, 0, -Math.cos(a) * 0.7);
    }
  }

  /** reset the body so it trails straight down into the floor beneath p */
  reset(p: THREE.Vector3): void {
    for (let i = 0; i < TRAIL_MAX; i++) this.trail[i].set(p.x, p.y - i * 14, p.z);
    this.lastHead.copy(p);
    this.vel.set(0, 0, 0);
    this.jawOpen = 0;
    this.uFade.value = 1;
    this.group.visible = true;
  }

  /** advance the dragon: head position for this frame plus where it should look */
  update(dt: number, time: number, headPos: THREE.Vector3, lookAt: THREE.Vector3 | null, lookW: number, breath: number, fade: number): void {
    this.uTime.value = time;
    this.uFade.value = fade;
    this.uHot.value = breath;
    for (const m of this.mats) {
      if ('opacity' in m && m !== this.body.material) (m as THREE.MeshStandardMaterial).opacity = Math.min(1, fade * 1.15);
    }
    if (dt > 0) this.vel.subVectors(headPos, this.lastHead).divideScalar(dt);
    this.lastHead.copy(headPos);

    // grow the trail
    const tr = this.trail;
    if (tr[0].distanceToSquared(headPos) > 12 * 12) {
      const last = tr.pop()!;
      last.copy(headPos);
      tr.unshift(last);
    } else tr[0].copy(headPos);

    // sample ring centres by arc length
    const step = BODY_LEN / (RINGS - 1);
    let seg = 0;
    let segStart = 0;
    let segLen = tr[0].distanceTo(tr[1]);
    for (let i = 0; i < RINGS; i++) {
      const s = i * step;
      while (segStart + segLen < s && seg < TRAIL_MAX - 2) {
        segStart += segLen;
        seg++;
        segLen = tr[seg].distanceTo(tr[seg + 1]);
      }
      const f = segLen > 1e-4 ? Math.min(1, (s - segStart) / segLen) : 0;
      this.centers[i].lerpVectors(tr[seg], tr[seg + 1], f);
    }
    // tangents (pointing toward the head) and parallel-transported frames
    for (let i = 0; i < RINGS; i++) {
      const a = this.centers[Math.max(0, i - 1)];
      const b = this.centers[Math.min(RINGS - 1, i + 1)];
      this.tangents[i].subVectors(a, b);
      if (this.tangents[i].lengthSq() < 1e-6) this.tangents[i].set(0, 1, 0);
      this.tangents[i].normalize();
    }
    const t0 = this.tangents[0];
    const n0 = this.normals[0].set(0, 1, 0).addScaledVector(t0, -t0.y);
    if (n0.lengthSq() < 1e-4) n0.set(1, 0, 0).addScaledVector(t0, -t0.x);
    n0.normalize();
    this.binormals[0].crossVectors(t0, n0).normalize();
    for (let i = 1; i < RINGS; i++) {
      const t = this.tangents[i];
      const n = this.normals[i].copy(this.normals[i - 1]).addScaledVector(t, -this.normals[i - 1].dot(t));
      if (n.lengthSq() < 1e-6) n.copy(this.binormals[i - 1]).cross(t);
      n.normalize();
      this.binormals[i].crossVectors(t, n).normalize();
    }
    // body vertices
    const P = this.bodyPos;
    const N = this.bodyNrm;
    for (let i = 0; i < RINGS; i++) {
      const c = this.centers[i];
      const n = this.normals[i];
      const b = this.binormals[i];
      const r = this.radii[i] * (1 + 0.06 * Math.sin(time * 7 - i * 0.5));
      for (let j = 0; j <= SIDES; j++) {
        const a = (j / SIDES) * Math.PI * 2;
        const ca = Math.cos(a);
        const sa = Math.sin(a);
        // flatter belly
        const rr = r * (ca < 0 ? 1 + ca * 0.18 : 1);
        const k = (i * (SIDES + 1) + j) * 3;
        const nx = n.x * ca + b.x * sa;
        const ny = n.y * ca + b.y * sa;
        const nz = n.z * ca + b.z * sa;
        P[k] = c.x + nx * rr;
        P[k + 1] = c.y + ny * rr;
        P[k + 2] = c.z + nz * rr;
        N[k] = nx;
        N[k + 1] = ny;
        N[k + 2] = nz;
      }
    }
    const geo = this.body.geometry;
    (geo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (geo.getAttribute('normal') as THREE.BufferAttribute).needsUpdate = true;

    // spines along the back
    for (let s = 0; s < 44; s++) {
      const i = 2 + s * 2;
      if (i >= RINGS) {
        this.m4.makeScale(0, 0, 0);
        this.spines.setMatrixAt(s, this.m4);
        continue;
      }
      const u = i / (RINGS - 1);
      const c = this.centers[i];
      const n = this.normals[i];
      const t = this.tangents[i];
      const r = this.radii[i];
      this.tmp.copy(n).multiplyScalar(0.85).addScaledVector(t, -0.55).normalize();
      this.q.setFromUnitVectors(this.tmp2.set(0, 1, 0), this.tmp);
      const h = (135 - u * 95) * (1 + 0.15 * Math.sin(time * 5 + i));
      const w = 22 * (1 - u * 0.6);
      this.tmp3.copy(c).addScaledVector(n, r * 0.9);
      this.m4.compose(this.tmp3, this.q, this.tmp2.set(w, h, w * 0.45));
      this.spines.setMatrixAt(s, this.m4);
    }
    this.spines.instanceMatrix.needsUpdate = true;

    // legs
    const legRings = [Math.round(RINGS * 0.15), Math.round(RINGS * 0.15), Math.round(RINGS * 0.5), Math.round(RINGS * 0.5)];
    this.legs.forEach((leg, l) => {
      const i = legRings[l];
      const side = l % 2 === 0 ? 1 : -1;
      const c = this.centers[i];
      const n = this.normals[i];
      const b = this.binormals[i];
      const t = this.tangents[i];
      const r = this.radii[i];
      leg.position.copy(c).addScaledVector(b, side * r * 0.82).addScaledVector(n, -r * 0.35);
      // basis: z = forward (tangent), y = body normal, x = n x t
      this.m4.makeBasis(this.tmp.copy(b).negate(), n, t);
      leg.quaternion.setFromRotationMatrix(this.m4);
      leg.rotateX(Math.sin(time * 6 + l * 1.7) * 0.45);
      leg.rotateZ(side * 0.35);
      const sc = r / 110;
      leg.scale.setScalar(sc * 1.1);
    });

    // head: sits at the front of the body, looks along the body (or at the target)
    this.fwd.copy(this.tangents[0]);
    if (lookAt && lookW > 0) {
      this.tmp.subVectors(lookAt, this.centers[0]).normalize();
      this.fwd.lerp(this.tmp, lookW).normalize();
    }
    this.up.copy(this.normals[0]).addScaledVector(this.fwd, -this.normals[0].dot(this.fwd)).normalize();
    const right = this.tmp2.crossVectors(this.up, this.fwd).normalize();
    this.m4.makeBasis(right, this.up, this.fwd);
    this.head.quaternion.setFromRotationMatrix(this.m4);
    this.head.position.copy(this.centers[0]).addScaledVector(this.fwd, 90);
    this.head.scale.setScalar(1.8);
    this.jawOpen += (breath * 0.75 + Math.max(0, Math.sin(time * 3.1)) * 0.12 - this.jawOpen) * Math.min(1, dt * 10);
    this.jaw.rotation.x = this.jawOpen;
    this.mouthMat.color.setRGB(1, 0.3 + breath * 0.5, 0.06).multiplyScalar(1 + breath * 4);
    this.mouth.copy(this.head.position).addScaledVector(this.fwd, 490).addScaledVector(this.up, -45);

    // whiskers stream back from the nose
    for (let w = 0; w < 2; w++) {
      const s = w === 0 ? 1 : -1;
      const pts = this.whiskerPts[w];
      for (let k = 0; k < pts.length; k++) {
        const lx = s * (40 + k * 16);
        const ly = 30 - k * 5 + Math.sin(time * 6 + k * 0.55 + w) * k * 4;
        const lz = 300 - k * 38;
        pts[k].set(lx, ly, lz).multiplyScalar(1.8).applyQuaternion(this.head.quaternion).add(this.head.position);
      }
      this.whiskers[w].setPoints(pts, (t) => 10 * (1 - t) + 2, this.up);
    }
  }

  hide(): void {
    this.group.visible = false;
  }
}

const FIREBALL_FRAG = /* glsl */ `
  uniform float uT;
  uniform float uFade;
  uniform float uBurst;
  varying vec3 vL;
  varying vec3 vW;
  varying vec3 vN;
  ${NOISE_GLSL}
  void main() {
    vec3 v = normalize(cameraPosition - vW);
    float nv = abs(dot(normalize(vN), v));
    vec3 d = normalize(vL);
    float n = gfxFbm(d * 3.0 + vec3(0.0, -uT * 2.0, uT * 0.7));
    float n2 = gfxFbm(d * 7.0 - vec3(uT * 1.3, uT * 2.2, 0.0));
    // billowing licks: the shell tears into tongues of flame as it expands
    float billow = n * 0.65 + n2 * 0.45;
    float heat = mix(nv * 0.9 + n * 0.6 - uT * 0.25, nv * 0.55 + billow * 0.9 - uBurst * 0.55, uBurst);
    vec3 col = mix(vec3(0.5, 0.05, 0.0), vec3(1.0, 0.45, 0.05), smoothstep(0.2, 0.6, heat));
    col = mix(col, vec3(1.0, 0.92, 0.6), smoothstep(0.6, 0.95, heat));
    col *= 2.2 + uBurst * 1.2;
    float a = smoothstep(0.15, 0.45, heat) * uFade;
    // erode from the rim inwards so there is never a clean glassy edge
    a *= mix(1.0, smoothstep(0.08, 0.5, nv) * smoothstep(0.35 + uBurst * 0.3, 0.55 + uBurst * 0.3, billow + nv * 0.4), uBurst);
    gl_FragColor = vec4(col, a);
  }
`;

const LANTERN_VERT = /* glsl */ `
  attribute vec4 aL;   // start xyz, birth
  attribute vec4 aL2;  // rise speed, sway phase, hue, size
  uniform float uTime;
  uniform float uFade;
  varying vec3 vLocal;
  varying float vHue;
  varying float vA;
  void main() {
    float age = uTime - aL.w;
    if (age < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vA = 0.0; return; }
    float grow = smoothstep(0.0, 0.5, age);
    vec3 p = aL.xyz + vec3(sin(age * 1.3 + aL2.y) * 50.0, age * aL2.x, cos(age * 1.1 + aL2.y) * 50.0);
    vec3 lp = position * aL2.w * grow;
    float sw = sin(age * 2.0 + aL2.y) * 0.12;
    lp.xy = mat2(cos(sw), -sin(sw), sin(sw), cos(sw)) * lp.xy;
    vLocal = position;
    vHue = aL2.z;
    vA = uFade * grow;
    gl_Position = projectionMatrix * viewMatrix * vec4(p + lp, 1.0);
  }
`;

const LANTERN_FRAG = /* glsl */ `
  varying vec3 vLocal;
  varying float vHue;
  varying float vA;
  void main() {
    if (vA <= 0.01) discard;
    float y = vLocal.y;
    float ang = atan(vLocal.z, vLocal.x);
    float ribs = smoothstep(0.88, 1.0, abs(sin(ang * 4.0)));
    float bands = smoothstep(0.9, 1.0, abs(sin(y * 0.09)));
    vec3 paper = mix(vec3(1.0, 0.32, 0.06), vec3(1.0, 0.12, 0.08), vHue);
    float core = exp(-pow(y + 6.0, 2.0) / 900.0);
    vec3 col = paper * (2.0 + core * 5.0);
    col = mix(col, paper * 0.25, max(ribs, bands) * 0.7);
    // gold trim top and bottom
    col = mix(col, vec3(1.0, 0.75, 0.25) * 1.5, step(32.0, abs(y)));
    gl_FragColor = vec4(col * vA, 1.0);
  }
`;

export class TwinDragons implements GoalFx {
  public readonly group = new THREE.Group();
  private t = -1;
  private fr!: GoalFxFrame;
  private readonly dragons: [Dragon, Dragon];
  private readonly shocks = new Shocks();
  private readonly spec = new ParticleSpec();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly hp = [new THREE.Vector3(), new THREE.Vector3()];
  private readonly curves: THREE.CatmullRomCurve3[] = [];
  private readonly fireball: THREE.Mesh;
  private readonly fireMat: THREE.ShaderMaterial;
  private readonly lanterns: THREE.Mesh;
  private readonly lanternMat: THREE.ShaderMaterial;
  private readonly lanternData: Float32Array;
  private readonly lanternData2: Float32Array;
  private clashed = false;
  private readonly center = new THREE.Vector3();

  constructor(private readonly add: GpuParticles, private readonly alpha: GpuParticles, private readonly cloud: CloudFn) {
    this.group.name = 'twin-dragons';
    this.group.visible = false;
    this.dragons = [new Dragon(CRIMSON), new Dragon(GOLDEN)];
    for (const d of this.dragons) this.group.add(d.group);
    this.group.add(this.shocks.group);

    this.fireMat = new THREE.ShaderMaterial({
      uniforms: { uT: { value: 0 }, uFade: { value: 0 }, uBurst: { value: 0 } },
      vertexShader: /* glsl */ `
        varying vec3 vL; varying vec3 vW; varying vec3 vN;
        void main() {
          vL = position;
          vec4 wp = modelMatrix * vec4(position, 1.0);
          vW = wp.xyz;
          vN = normalize(mat3(modelMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }
      `,
      fragmentShader: FIREBALL_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.fireball = new THREE.Mesh(new THREE.IcosahedronGeometry(1, 5), this.fireMat);
    this.fireball.frustumCulled = false;
    this.fireball.renderOrder = 7;
    this.group.add(this.fireball);

    // sky lanterns
    const N = 170;
    const lantGeo = new THREE.InstancedBufferGeometry();
    const lathe = new THREE.LatheGeometry(
      [[0, -40], [22, -40], [34, -26], [40, 0], [36, 26], [24, 40], [0, 40]].map(([x, y]) => new THREE.Vector2(x, y)),
      12
    );
    lantGeo.index = lathe.index;
    lantGeo.setAttribute('position', lathe.getAttribute('position'));
    this.lanternData = new Float32Array(N * 4);
    this.lanternData2 = new Float32Array(N * 4);
    lantGeo.setAttribute('aL', new THREE.InstancedBufferAttribute(this.lanternData, 4));
    lantGeo.setAttribute('aL2', new THREE.InstancedBufferAttribute(this.lanternData2, 4));
    lantGeo.instanceCount = N;
    this.lanternMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uFade: { value: 1 } },
      vertexShader: LANTERN_VERT,
      fragmentShader: LANTERN_FRAG,
      fog: false,
    });
    this.lanterns = new THREE.Mesh(lantGeo, this.lanternMat);
    this.lanterns.frustumCulled = false;
    this.group.add(this.lanterns);
  }

  get active(): boolean {
    return this.t >= 0;
  }

  // ---------- choreography (local frame: x across, y up, d from the goal line) ----------
  private p1(t: number, sg: number, out: THREE.Vector3): THREE.Vector3 {
    const u = t / 1.1;
    const th = (sg > 0 ? 0 : Math.PI) + sg * Math.PI * 2 * 1.15 * u;
    const r = 260 + 260 * u;
    return out.set(r * Math.cos(th), 300 + 1250 * u, -350 + 2100 * Math.pow(Math.max(u, 0), 0.85));
  }
  private p2(t: number, i: number, out: THREE.Vector3): THREE.Vector3 {
    const u = clamp01((t - 1.1) / 1.2);
    return out.copy(this.curves[i].getPoint(u));
  }
  private p3(t: number, sg: number, out: THREE.Vector3): THREE.Vector3 {
    const u = (t - 2.3) / 0.8;
    const th = (sg > 0 ? -0.18 : Math.PI + 0.18) + 2.6 * (t - 2.3);
    const R = 1250 - 550 * clamp01(u);
    return out.set(R * Math.cos(th), 1750 + 200 * clamp01(u) + 120 * Math.sin(6 * u), -350 + R * Math.sin(th) * 0.6);
  }
  private p4(t: number, sg: number, out: THREE.Vector3): THREE.Vector3 {
    const u = Math.max(0, (t - 3.1) / 1.7);
    const th = (sg > 0 ? -0.18 : Math.PI + 0.18) + 2.6 * 0.8 + 2.6 * (t - 3.1) * (1 + 0.6 * u);
    const R = 700 + 1500 * u;
    return out.set(R * Math.cos(th), 1950 + 3600 * Math.pow(u, 1.4), -350 + R * Math.sin(th) * 0.6 - 400 * u);
  }

  private readonly hv1 = new THREE.Vector3();
  private readonly hv2 = new THREE.Vector3();
  private readonly hv3 = new THREE.Vector3();
  private readonly lp = new THREE.Vector3();

  private headLocal(t: number, i: number, out: THREE.Vector3): THREE.Vector3 {
    const sg = i === 0 ? 1 : -1;
    const a = this.p1(t, sg, this.hv1);
    const b = this.p2(t, i, this.hv2);
    out.copy(a).lerp(b, smooth(0.95, 1.25, t));
    if (t > 2.15) out.lerp(this.p3(t, sg, this.hv3), smooth(2.15, 2.45, t));
    if (t > 2.95) out.lerp(this.p4(t, sg, this.hv3), smooth(2.95, 3.25, t));
    return out;
  }

  trigger(fr: GoalFxFrame): void {
    this.clear();
    this.fr = fr;
    this.t = 0;
    this.clashed = false;
    this.group.visible = true;
    // per-dragon sweep curves (mirrored)
    this.curves.length = 0;
    for (let i = 0; i < 2; i++) {
      const sg = i === 0 ? 1 : -1;
      const start = this.p1(1.1, sg, new THREE.Vector3());
      this.curves.push(new THREE.CatmullRomCurve3([
        start,
        new THREE.Vector3(sg * 2400, 1500, 2300),
        new THREE.Vector3(sg * 3400, 1900, 900),
        new THREE.Vector3(sg * 2700, 2150, -500),
        new THREE.Vector3(sg * 1250, 1800, -450),
      ], false, 'centripetal'));
    }
    toWorld(fr, 0, 1850, -350, this.center);
    for (let i = 0; i < 2; i++) {
      const lp = this.headLocal(0, i, this.lp);
      toWorld(fr, lp.x, lp.y, lp.z, this.hp[i]);
      this.dragons[i].reset(this.hp[i]);
    }
    this.fireball.visible = false;
    this.eruption();
    this.scheduleLanterns();
    this.scheduleFireworks();
    this.scheduleRimJets();
  }

  private eruption(): void {
    const fr = this.fr;
    const o = fr.origin;
    const s = this.spec;
    s.set({ life: 0.45, size0: 700, size1: 1500, c0: 0xfff1c4, c1: 0xff4d00, shape: PS.glow, alpha: 0.9, gravity: 0, drag: 0, stretch: 0, turb: 0, twinkle: 0, spin: 0, delay: 0 });
    this.add.emit(s, o.x, o.y, o.z, 0, 0, 0);
    s.set({ life: 1.1, size0: 160, size1: 420, c0: 0xffe08a, c1: 0xb91c1c, shape: PS.glow, alpha: 0.75, gravity: 300, drag: 1.4, gain: 2 });
    this.add.burst(s, 160, o, 600, 2200, this.tmp.set(0, 0.4, fr.f), 0.8);
    s.set({ life: 1.4, size0: 14, size1: 3, c0: 0xfff7d6, c1: 0xff7a1a, shape: PS.spark, alpha: 1, gravity: -900, drag: 0.7, stretch: 0.03, gain: 2.2 });
    this.add.burst(s, 420, o, 1200, 4200, this.tmp.set(0, 0.5, fr.f), 0.7);
    for (let i = 0; i < 18; i++) {
      this.tmp.set(rand(-1, 1), rand(0.2, 1), rand(-0.2, 1) * fr.f).normalize().multiplyScalar(rand(200, 700));
      this.cloud(o, this.tmp, rand(1.6, 2.6), rand(120, 200), rand(500, 800), 0.28, 0.16, 0.12, 0.6, 90, 1.5);
    }
    this.shocks.add(o, 0xff9a3c, 50, 1800, 0.6);
    this.tmp.set(o.x, 14, o.z);
    this.shocks.add(this.tmp, 0xffb347, 60, 2800, 0.8, 0.05, new THREE.Vector3(0, 1, 0));
  }

  private scheduleLanterns(): void {
    const fr = this.fr;
    const n = this.lanternData.length / 4;
    for (let i = 0; i < n; i++) {
      // ring of stands around the arena, weighted toward the scoring end
      const a = Math.random() * Math.PI * 2;
      const rx = fr.hx + rand(500, 2100);
      const rz = fr.hz + rand(500, 2100);
      let x = Math.cos(a) * rx;
      let z = Math.sin(a) * rz;
      if (Math.random() < 0.45) {
        x = rand(-fr.hx - 1500, fr.hx + 1500);
        z = fr.goalZ - fr.f * rand(600, 2200);
      }
      this.lanternData[i * 4] = x;
      this.lanternData[i * 4 + 1] = rand(900, 1900);
      this.lanternData[i * 4 + 2] = z;
      this.lanternData[i * 4 + 3] = rand(0.5, 3.2);
      this.lanternData2[i * 4] = rand(240, 460);
      this.lanternData2[i * 4 + 1] = rand(0, 6.28);
      this.lanternData2[i * 4 + 2] = Math.random();
      this.lanternData2[i * 4 + 3] = rand(1.9, 3.0);
    }
    const g = this.lanterns.geometry;
    (g.getAttribute('aL') as THREE.InstancedBufferAttribute).needsUpdate = true;
    (g.getAttribute('aL2') as THREE.InstancedBufferAttribute).needsUpdate = true;
    this.lanternMat.uniforms.uTime.value = 0;
  }

  private scheduleFireworks(): void {
    const fr = this.fr;
    const s = this.spec;
    const palettes: Array<[number, number]> = [
      [0xffd76a, 0xff5a14], [0xff3b3b, 0x7f1d1d], [0xffffff, 0xffc14d], [0xff8a1f, 0xb91c1c], [0xfff2a8, 0xff3d7f], [0xffb3e0, 0xff4d4d],
    ];
    const bursts = 30;
    for (let k = 0; k < bursts; k++) {
      // most go off right after the clash, the rest build up to it
      const tb = k < 12 ? 1.0 + k * 0.17 : 3.15 + (k - 12) * 0.11 + rand(0, 0.08);
      const x = rand(-fr.hx * 1.25, fr.hx * 1.25);
      const d = rand(-2600, 2600);
      toWorld(fr, x, rand(3000, 4800), d, this.tmp);
      const [c0, c1] = palettes[k % palettes.length];
      // rising shell
      toWorld(fr, x * 1.05, 1900, d - 700, this.tmp2);
      const rise = 0.6;
      const g = -400;
      const vx = (this.tmp.x - this.tmp2.x) / rise;
      const vz = (this.tmp.z - this.tmp2.z) / rise;
      const vy = (this.tmp.y - this.tmp2.y - 0.5 * g * rise * rise) / rise;
      s.set({ life: rise, size0: 22, size1: 14, c0: 0xfff2c4, shape: PS.streak, alpha: 1, gravity: g, drag: 0, stretch: 0.05, twinkle: 0, delay: tb - rise });
      this.add.emit(s, this.tmp2.x, this.tmp2.y, this.tmp2.z, vx, vy, vz);
      // burst
      s.set({ life: 0.35, size0: 700, size1: 1300, c0, shape: PS.glow, alpha: 0.85, gravity: 0, drag: 0, stretch: 0, delay: tb, gain: 1.8 });
      this.add.emit(s, this.tmp.x, this.tmp.y, this.tmp.z, 0, 0, 0);
      const count = 150;
      for (let j = 0; j < count; j++) {
        let x2 = Math.random() * 2 - 1;
        let y2 = Math.random() * 2 - 1;
        let z2 = Math.random() * 2 - 1;
        const l = Math.hypot(x2, y2, z2) || 1;
        x2 /= l; y2 /= l; z2 /= l;
        const sp = rand(700, 1000);
        s.set({ life: rand(1.4, 2.1), size0: 20, size1: 6, c0, c1, shape: PS.spark, alpha: 1, gravity: -420, drag: 1.3, stretch: 0.045, twinkle: j % 3 === 0 ? 0.7 : 0, delay: tb, gain: 2.4 });
        this.add.emit(s, this.tmp.x, this.tmp.y, this.tmp.z, x2 * sp, y2 * sp, z2 * sp);
      }
    }
    s.twinkle = 0;
    s.delay = 0;
  }

  private scheduleRimJets(): void {
    const fr = this.fr;
    const s = this.spec;
    const jets: Array<[number, number]> = [];
    for (let i = 0; i < 9; i++) jets.push([-fr.hx * 1.05 + (i / 8) * fr.hx * 2.1, -1000]);
    for (let i = 0; i < 5; i++) {
      jets.push([-fr.hx - 420, 400 + i * 1500]);
      jets.push([fr.hx + 420, 400 + i * 1500]);
    }
    jets.forEach(([x, d], i) => {
      toWorld(fr, x, 2150, d, this.tmp);
      for (const t0 of [1.3 + i * 0.045, 3.12]) {
        for (let k = 0; k < 46; k++) {
          s.set({ life: rand(0.55, 0.85), size0: rand(80, 120), size1: rand(260, 380), c0: 0xfff0b8, c1: 0xc2280f, shape: PS.glow, alpha: 0.75, gravity: 500, drag: 1.1, stretch: 0, delay: t0 + (k / 46) * 0.55, gain: 2.2 });
          this.add.emit(s, this.tmp.x + rand(-30, 30), this.tmp.y, this.tmp.z + rand(-30, 30), rand(-140, 140), rand(1500, 2300), rand(-140, 140));
        }
        s.set({ life: 0.9, size0: 18, size1: 4, c0: 0xffe6a0, c1: 0xff5a14, shape: PS.spark, alpha: 1, gravity: -700, drag: 0.6, stretch: 0.03, delay: t0 });
        for (let k = 0; k < 18; k++) this.add.emit(s, this.tmp.x, this.tmp.y, this.tmp.z, rand(-500, 500), rand(900, 1900), rand(-500, 500));
      }
    });
    s.delay = 0;
  }

  private breathe(dr: Dragon, amount: number, dt: number): void {
    if (amount <= 0.01) return;
    const s = this.spec;
    const n = Math.round(34 * amount * Math.min(1, dt * 60));
    const m = dr.mouth;
    for (let k = 0; k < n; k++) {
      const sp = rand(2600, 3400);
      this.tmp.copy(dr.fwd).multiplyScalar(sp);
      this.tmp.x += rand(-1, 1) * 380;
      this.tmp.y += rand(-1, 1) * 380;
      this.tmp.z += rand(-1, 1) * 380;
      this.tmp.addScaledVector(dr.vel, 0.6);
      s.set({ life: rand(0.65, 0.95), size0: rand(60, 90), size1: rand(340, 480), c0: dr.style.fire0, c1: dr.style.fire1, shape: PS.glow, alpha: 0.8, gravity: 260, drag: 1.25, stretch: 0, delay: 0, gain: 2.6 });
      this.add.emit(s, m.x, m.y, m.z, this.tmp.x, this.tmp.y, this.tmp.z);
      if (k % 4 === 0) {
        // smoke where the flame burns out
        predict(m, this.tmp, 260, 1.25, 0.6, this.tmp2);
        s.set({ life: rand(0.9, 1.4), size0: 140, size1: 420, c0: 0x3a2a22, c1: 0x15100e, shape: PS.smoke, alpha: 0.45, gravity: 160, drag: 1.2, delay: 0.6 });
        this.alpha.emit(s, this.tmp2.x, this.tmp2.y, this.tmp2.z, this.tmp.x * 0.08, 60, this.tmp.z * 0.08);
      }
      if (k % 3 === 0) {
        s.set({ life: rand(0.6, 1.0), size0: 9, size1: 2, c0: 0xfff2c4, c1: dr.style.fire1, shape: PS.spark, alpha: 1, gravity: -600, drag: 0.5, stretch: 0.03, delay: 0 });
        this.add.emit(s, m.x, m.y, m.z, this.tmp.x * rand(0.6, 1.1), this.tmp.y * rand(0.6, 1.1) + 300, this.tmp.z * rand(0.6, 1.1));
      }
    }
  }

  private embers(dr: Dragon, dt: number, fade: number): void {
    const s = this.spec;
    const n = Math.round(10 * Math.min(1, dt * 60) * (fade < 1 ? 3 : 1));
    for (let k = 0; k < n; k++) {
      const i = Math.floor(Math.random() * RINGS);
      const c = dr.centers[i];
      const nn = dr.normals[i];
      const r = dr.radii[i];
      this.tmp.copy(c).addScaledVector(nn, r * rand(0.6, 1.1));
      this.tmp2.copy(dr.tangents[i]).multiplyScalar(-rand(100, 300)).addScaledVector(nn, rand(60, 220));
      s.set({ life: rand(0.5, 1.1), size0: rand(20, 40), size1: 5, c0: 0xffd27a, c1: 0xff3a0a, shape: PS.ember, alpha: 1, gravity: 120, drag: 1.2, stretch: 0, turb: 30, delay: 0, gain: 2.2 });
      this.add.emit(s, this.tmp.x, this.tmp.y, this.tmp.z, this.tmp2.x, this.tmp2.y, this.tmp2.z);
    }
    // flaming tail tuft
    const tail = dr.centers[RINGS - 2];
    s.set({ life: 0.5, size0: 100, size1: 230, c0: dr.style.fire0, c1: dr.style.fire1, shape: PS.glow, alpha: 0.6, gravity: 300, drag: 1.4, turb: 0, gain: 2 });
    if (Math.random() < Math.min(1, dt * 60)) this.add.emit(s, tail.x, tail.y, tail.z, rand(-100, 100), rand(50, 200), rand(-100, 100));
    s.turb = 0;
  }

  private clash(st: StadiumFx): void {
    const c = this.center;
    const s = this.spec;
    s.set({ life: 0.5, size0: 1600, size1: 3600, c0: 0xffffff, c1: 0xff6a00, shape: PS.glow, alpha: 0.95, gravity: 0, drag: 0, stretch: 0, delay: 0, turb: 0, twinkle: 0 });
    this.add.emit(s, c.x, c.y, c.z, 0, 0, 0);
    s.set({ life: 1.8, size0: 20, size1: 5, c0: 0xfff2c4, c1: 0xff4d00, shape: PS.spark, alpha: 1, gravity: -900, drag: 0.7, stretch: 0.04, gain: 2.4 });
    this.add.burst(s, 1400, c, 1500, 5600);
    s.set({ life: 1.6, size0: 220, size1: 700, c0: 0xffe08a, c1: 0x9a1c08, shape: PS.glow, alpha: 0.65, gravity: 200, drag: 1.8, gain: 2 });
    this.add.burst(s, 260, c, 400, 2600);
    s.set({ life: 3.2, size0: 32, size1: 10, c0: 0xffc85a, c1: 0xff3a0a, shape: PS.ember, alpha: 1, gravity: -260, drag: 1.0, turb: 60, gain: 2.2 });
    this.add.burst(s, 500, c, 300, 2400);
    s.turb = 0;
    for (let i = 0; i < 30; i++) {
      this.tmp.set(rand(-1, 1), rand(-0.6, 1), rand(-1, 1)).normalize().multiplyScalar(rand(400, 1400));
      this.cloud(c, this.tmp, rand(2.0, 3.0), rand(240, 360), rand(900, 1500), 0.32, 0.17, 0.1, 0.55, 80, 1.3);
    }
    this.shocks.add(c, 0xffb347, 200, 5000, 0.9);
    this.shocks.add(c, 0xff7a1a, 200, 9000, 1.4, 0.0, new THREE.Vector3(0, 1, 0));
    this.fireball.position.copy(c);
    this.fireball.visible = true;
    st.lensPulse = Math.max(st.lensPulse, 1);
  }

  update(dt: number, st: StadiumFx): void {
    if (this.t < 0) return;
    this.t += dt;
    const t = this.t;
    const fr = this.fr;
    this.shocks.update(dt);
    this.lanternMat.uniforms.uTime.value = t;
    this.lanternMat.uniforms.uFade.value = 1 - smooth(6.0, 7.4, t);

    const fade = 1 - smooth(3.9, 4.9, t);
    const duel = smooth(2.3, 2.55, t) * (1 - smooth(3.0, 3.15, t));
    let breathAmt = 0;
    for (let i = 0; i < 2; i++) {
      const lp = this.headLocal(t, i, this.lp);
      toWorld(fr, lp.x, lp.y, lp.z, this.hp[i]);
    }
    for (let i = 0; i < 2; i++) {
      const dr = this.dragons[i];
      const other = this.hp[1 - i];
      // fire down onto the stands on the sweep, then at each other in the duel
      const sweepBreath = smooth(1.45, 1.6, t) * (1 - smooth(2.05, 2.2, t));
      const duelBreath = smooth(2.5, 2.6, t) * (1 - smooth(3.05, 3.12, t));
      const breath = Math.max(sweepBreath, duelBreath);
      breathAmt = Math.max(breathAmt, breath);
      if (fade > 0.001) dr.update(dt, t, this.hp[i], duel > 0 ? other : null, duel * 0.9, breath, fade);
      else dr.hide();
      if (dt > 0 && fade > 0.001) {
        this.breathe(dr, breath * fade, dt);
        this.embers(dr, dt, fade);
      }
    }

    // fire streams meet: a growing orb between them, then the clash
    const orb = smooth(2.6, 3.1, t);
    if (!this.clashed && t >= 3.1) {
      this.clashed = true;
      this.clash(st);
    }
    if (!this.clashed && orb > 0) {
      this.fireball.visible = true;
      this.fireball.position.copy(this.center);
      this.fireball.scale.setScalar(120 + orb * 420 + Math.sin(t * 40) * 20);
      this.fireMat.uniforms.uT.value = t;
      this.fireMat.uniforms.uFade.value = orb;
      this.fireMat.uniforms.uBurst.value = 0;
      if (dt > 0) {
        const s = this.spec;
        s.set({ life: 0.6, size0: 12, size1: 3, c0: 0xffffff, c1: 0xff7a1a, shape: PS.spark, alpha: 1, gravity: -500, drag: 0.8, stretch: 0.04, delay: 0 });
        this.add.burst(s, Math.round(14 * Math.min(1, dt * 60)), this.center, 600, 1800);
      }
    } else if (this.clashed) {
      const u = (t - 3.1) / 1.1;
      this.fireball.visible = u < 1;
      this.fireball.scale.setScalar(540 + 2600 * (1 - Math.pow(1 - clamp01(u), 3)));
      this.fireMat.uniforms.uT.value = t;
      this.fireMat.uniforms.uFade.value = (1 - clamp01(u)) * 1.2;
      this.fireMat.uniforms.uBurst.value = smooth(0, 0.35, u);
    } else this.fireball.visible = false;

    // stadium
    const tail = 1 - smooth(5.6, 7.0, t);
    st.dim = Math.max(st.dim, 0.5 * smooth(0, 0.35, t) * tail);
    st.tint.setRGB(1.18, 0.86, 0.62);
    st.tintAmt = 0.42 * smooth(0, 0.4, t) * tail;
    st.lens = LENS.heat;
    st.lensAmt = Math.min(1, 0.35 * smooth(0, 0.5, t) * tail + breathAmt * 0.5 + (this.clashed ? Math.exp(-(t - 3.1) * 1.5) * 0.8 : 0));
    st.shake = Math.max(st.shake, 20 * Math.exp(-t * 4) + breathAmt * 4 + (this.clashed ? 34 * Math.exp(-(t - 3.1) * 3.2) : 0));
    if (this.clashed && t < 4.6) {
      st.flash = 70 * Math.exp(-(t - 3.1) * 2.2);
      st.flashPos.copy(this.center);
    } else if (breathAmt > 0.05) {
      st.flash = 26 * breathAmt;
      st.flashPos.copy(this.dragons[0].mouth).lerp(this.dragons[1].mouth, 0.5);
    } else {
      st.flash = 30 * Math.exp(-t * 2.5);
      st.flashPos.copy(fr.origin);
    }
    st.flashColor.setHex(0xff8a2a);
    st.beamOverride = true;
    st.beamColor.setHex(0xffc56a);

    if (t > 7.6) this.clear();
  }

  clear(): void {
    this.t = -1;
    this.group.visible = false;
    this.shocks.clear();
    for (const d of this.dragons) d.hide();
    this.fireball.visible = false;
  }
}
