import * as THREE from 'three';

/**
 * Supersonic wheel trail: a soft crossed ribbon (two planes, so it reads from any angle) that runs
 * white-cyan at the wheel, through electric blue, to purple at the tip, with streaks that shimmer
 * along it. Same push/clear API as the other ribbons.
 */
export class SupersonicTrail {
  public readonly mesh: THREE.Mesh;
  private readonly ring: THREE.Vector3[];
  private head = 0;
  private count = 0;
  private readonly maxPts: number;
  private readonly halfWidth: number;
  private positions: Float32Array;
  private readonly mat: THREE.ShaderMaterial;
  private tmpSide = new THREE.Vector3();
  private tmpUp = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  private upVec = new THREE.Vector3(0, 1, 0);
  private time = 0;
  private lastPush = 0;

  constructor(scene: THREE.Scene, maxPts = 40, halfWidth = 9) {
    this.maxPts = maxPts;
    this.halfWidth = halfWidth;
    this.ring = Array.from({ length: maxPts }, () => new THREE.Vector3());
    const vertCount = maxPts * 4;
    this.positions = new Float32Array(vertCount * 3);
    const along = new Float32Array(vertCount);
    const across = new Float32Array(vertCount);
    const indices: number[] = [];
    for (let i = 0; i < maxPts; i++) {
      for (let k = 0; k < 4; k++) {
        along[i * 4 + k] = i / (maxPts - 1);
        across[i * 4 + k] = k % 2;
      }
      if (i < maxPts - 1) {
        for (const o of [0, 2]) {
          const a = i * 4 + o;
          const b = a + 1;
          const c = a + 4;
          const d = c + 1;
          indices.push(a, b, c, b, d, c);
        }
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('aAlong', new THREE.BufferAttribute(along, 1));
    geo.setAttribute('aAcross', new THREE.BufferAttribute(across, 1));
    geo.setIndex(indices);

    this.mat = new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uFill: { value: 1 },
        uCore: { value: new THREE.Color(0xeafcff) },
        uMid: { value: new THREE.Color(0x38bdf8) },
        uTip: { value: new THREE.Color(0xb36bff) },
      },
      vertexShader: /* glsl */ `
        attribute float aAlong;
        attribute float aAcross;
        varying float vT;
        varying float vS;
        void main() {
          vT = aAlong;
          vS = aAcross;
          gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: /* glsl */ `
        uniform float uTime;
        uniform float uFill;
        uniform vec3 uCore;
        uniform vec3 uMid;
        uniform vec3 uTip;
        varying float vT;
        varying float vS;
        void main() {
          // vT: 0 = tip (oldest), 1 = at the wheel
          float t = clamp(vT / max(uFill, 1e-3), 0.0, 1.0);
          float across = 1.0 - abs(vS * 2.0 - 1.0);
          float soft = pow(across, 1.4);
          float core = pow(across, 6.0);
          vec3 col = mix(uTip, uMid, smoothstep(0.3, 0.72, t));
          col = mix(col, uCore, smoothstep(0.78, 1.0, t) * 0.8);
          // the purple tips burn a little brighter so they read at speed
          col *= 1.0 + (1.0 - smoothstep(0.15, 0.5, t)) * 0.6;
          col += uCore * core * 0.55 * t;
          float streak = 0.78 + 0.22 * sin(t * 46.0 - uTime * 24.0) * sin(t * 13.0 + uTime * 6.0);
          float fade = smoothstep(0.0, 0.22, t);
          float a = soft * fade * streak;
          gl_FragColor = vec4(col * a * 1.25, 1.0);
        }
      `,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
    });
    this.mesh = new THREE.Mesh(geo, this.mat);
    this.mesh.frustumCulled = false;
    this.mesh.visible = false;
    this.mesh.renderOrder = 4;
    scene.add(this.mesh);
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
    this.mesh.visible = false;
  }

  private getPoint(i: number): THREE.Vector3 {
    const start = (this.head - this.count + this.maxPts) % this.maxPts;
    return this.ring[(start + i) % this.maxPts];
  }

  push(point: THREE.Vector3, active: boolean, dt = 1 / 60): void {
    this.time += dt;
    this.mat.uniforms.uTime.value = this.time;
    if (active) {
      if (this.count === 0 || this.getPoint(this.count - 1).distanceToSquared(point) > 25) {
        this.ring[this.head].copy(point);
        this.head = (this.head + 1) % this.maxPts;
        if (this.count < this.maxPts) this.count++;
        this.lastPush = this.time;
      } else {
        // parked: keep the newest point glued to the wheel
        this.getPoint(this.count - 1).copy(point);
      }
    } else if (this.count > 0 && this.time - this.lastPush > 0.012) {
      this.count--;
      this.lastPush = this.time;
    }
    const n = this.count;
    if (n < 2) {
      this.mesh.visible = false;
      return;
    }
    this.mesh.visible = true;
    // the strip always spans the whole along-range; points past n collapse onto the newest one
    this.mat.uniforms.uFill.value = 1;
    for (let i = 0; i < this.maxPts; i++) {
      // map vertex row i onto the live points so the gradient always fills the trail
      const f = (i / (this.maxPts - 1)) * (n - 1);
      const i0 = Math.floor(f);
      const i1 = Math.min(n - 1, i0 + 1);
      const p0 = this.getPoint(i0);
      const p1 = this.getPoint(i1);
      const fr = f - i0;
      const px = p0.x + (p1.x - p0.x) * fr;
      const py = p0.y + (p1.y - p0.y) * fr;
      const pz = p0.z + (p1.z - p0.z) * fr;
      const pa = this.getPoint(Math.max(0, i0 - 1));
      const pb = this.getPoint(Math.min(n - 1, i0 + 2));
      this.tmpDir.subVectors(pb, pa);
      if (this.tmpDir.lengthSq() < 1e-4) this.tmpDir.set(0, 0, -1);
      else this.tmpDir.normalize();
      this.tmpSide.crossVectors(this.tmpDir, this.upVec);
      if (this.tmpSide.lengthSq() < 1e-4) this.tmpSide.set(1, 0, 0);
      else this.tmpSide.normalize();
      this.tmpUp.crossVectors(this.tmpSide, this.tmpDir).normalize();
      const t = i / (this.maxPts - 1);
      // full near the wheel, tapering to a fine purple tip
      const w = this.halfWidth * (0.18 + 0.82 * Math.pow(t, 0.55));
      const o = i * 12;
      const P = this.positions;
      P[o] = px - this.tmpSide.x * w;
      P[o + 1] = py - this.tmpSide.y * w;
      P[o + 2] = pz - this.tmpSide.z * w;
      P[o + 3] = px + this.tmpSide.x * w;
      P[o + 4] = py + this.tmpSide.y * w;
      P[o + 5] = pz + this.tmpSide.z * w;
      const wu = w * 0.7;
      P[o + 6] = px - this.tmpUp.x * wu;
      P[o + 7] = py - this.tmpUp.y * wu;
      P[o + 8] = pz - this.tmpUp.z * wu;
      P[o + 9] = px + this.tmpUp.x * wu;
      P[o + 10] = py + this.tmpUp.y * wu;
      P[o + 11] = pz + this.tmpUp.z * wu;
    }
    (this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
  }
}
