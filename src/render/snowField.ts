import * as THREE from 'three';

/**
 * Snowy pitch for the 'snow' map theme (original design).
 *
 * A layer of snow lies over the soccar floor. Every frame each tyre that touches the floor (and the
 * ball when it rolls) stamps a soft capsule from its previous contact point into a persistent GPU
 * "track mask". The snow shader reads that mask:
 *   - where it is high the snow is cut away and the frozen turf underneath shows through;
 *   - around the cut the snow is packed (greyer, glossier) and the surface normal is bent from the
 *     mask gradient so every track has lit berms on one side and shadowed walls on the other;
 *   - untouched snow gets drifts, a powdery micro-normal and view-dependent ice glitter.
 * Fresh snow keeps falling: the mask slowly fades so old tracks fill back in over a minute or two.
 *
 * three.js space: x = -RL x, y = up, z = -RL y. The mask spans x in [-HX, HX] and z in [-HZ, HZ].
 */
const HX = 4200;
const HZ = 6080;
const MASK_W = 2048;
const MASK_H = Math.round((MASK_W * HZ) / HX);
const MAX_STAMPS = 128;
/** Mask fade step (1/255 per step) and its interval: a fully cleared track starts to vanish after ~95 s */
const REFILL_INTERVAL = 1.0;
const FLAKES = 7000;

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
  float snowFbm(vec2 p) {
    float v = 0.0;
    float a = 0.5;
    for (int i = 0; i < 4; i++) {
      v += a * snowNoise(p);
      p = p * 2.03 + vec2(17.1, 9.2);
      a *= 0.5;
    }
    return v;
  }
`;

export class SnowField {
  public readonly group = new THREE.Group();
  private enabled = false;
  private readonly mask: THREE.WebGLRenderTarget;
  private readonly stampScene = new THREE.Scene();
  private readonly stampCam = new THREE.Camera();
  private readonly stampGeo: THREE.InstancedBufferGeometry;
  private readonly segAttr: THREE.InstancedBufferAttribute;
  private readonly paramAttr: THREE.InstancedBufferAttribute;
  private readonly fadeMesh: THREE.Mesh;
  private stampCount = 0;
  /** previous contact per key (x, z, valid) so stamps join up into continuous tracks */
  private readonly prev = new Map<number, { x: number; z: number; seen: number }>();
  private frame = 0;
  private refillT = 0;
  private needsClear = true;
  private readonly snowMat: THREE.MeshStandardMaterial;
  private readonly flakeMat: THREE.ShaderMaterial;
  private readonly uniforms = {
    uMask: { value: null as THREE.Texture | null },
    uHalf: { value: new THREE.Vector2(HX, HZ) },
    uTexel: { value: new THREE.Vector2(1 / MASK_W, 1 / MASK_H) },
  };
  private readonly tmpColor = new THREE.Color();

  constructor() {
    this.group.name = 'snow-field';
    this.group.visible = false;

    this.mask = new THREE.WebGLRenderTarget(MASK_W, MASK_H, {
      format: THREE.RedFormat,
      type: THREE.UnsignedByteType,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
      depthBuffer: false,
      stencilBuffer: false,
    });
    this.uniforms.uMask.value = this.mask.texture;

    // ---- Stamp pass: instanced capsules drawn straight into mask clip space ----
    this.stampGeo = new THREE.InstancedBufferGeometry();
    this.stampGeo.setAttribute(
      'position',
      new THREE.Float32BufferAttribute([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0], 3)
    );
    this.stampGeo.setIndex([0, 1, 2, 0, 2, 3]);
    this.segAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 4), 4);
    this.paramAttr = new THREE.InstancedBufferAttribute(new Float32Array(MAX_STAMPS * 2), 2);
    this.segAttr.setUsage(THREE.DynamicDrawUsage);
    this.paramAttr.setUsage(THREE.DynamicDrawUsage);
    this.stampGeo.setAttribute('aSeg', this.segAttr);
    this.stampGeo.setAttribute('aParam', this.paramAttr);
    this.stampGeo.instanceCount = 0;
    const stampMat = new THREE.ShaderMaterial({
      uniforms: { uHalf: this.uniforms.uHalf },
      vertexShader: /* glsl */ `
        attribute vec4 aSeg;   // x0, z0, x1, z1 (world)
        attribute vec2 aParam; // radius, strength
        uniform vec2 uHalf;
        varying vec2 vW;
        varying vec4 vSeg;
        varying vec2 vParam;
        void main() {
          vec2 p0 = aSeg.xy;
          vec2 p1 = aSeg.zw;
          vec2 d = p1 - p0;
          float l = length(d);
          vec2 dir = l > 0.001 ? d / l : vec2(1.0, 0.0);
          vec2 nrm = vec2(-dir.y, dir.x);
          float r = aParam.x;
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
        varying vec2 vParam;
        void main() {
          vec2 a = vSeg.xy;
          vec2 b = vSeg.zw;
          vec2 ab = b - a;
          float t = clamp(dot(vW - a, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
          float d = length(vW - (a + ab * t));
          float r = vParam.x;
          float v = (1.0 - smoothstep(r * 0.45, r, d)) * vParam.y;
          gl_FragColor = vec4(v, v, v, v);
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

    // ---- Refill pass: subtract one 8-bit step from the whole mask ----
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

    // ---- Snow surface ----
    this.snowMat = new THREE.MeshStandardMaterial({
      color: 0xe9eff7,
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
        .replace(
          '#include <project_vertex>',
          '#include <project_vertex>\nvSnowW = (modelMatrix * vec4(transformed, 1.0)).xyz;'
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
          varying vec3 vSnowW;
          uniform sampler2D uMask;
          uniform vec2 uHalf;
          uniform vec2 uTexel;
          ${NOISE_GLSL}
          float snowPacked = 0.0;
          float snowFresh = 1.0;`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
          {
            vec2 w = vSnowW.xz;
            float ax = abs(w.x);
            float az = abs(w.y);
            // soccar floor outline: field, chamfered corners, and the goal floors
            bool inGoal = ax < 893.0 && az < 6000.0;
            if (!inGoal && (az > 5120.0 || ax > 4096.0 || ax + az > 8064.0)) discard;
            vec2 suv = w / (2.0 * uHalf) + 0.5;
            float m = texture2D(uMask, suv).r;
            float ragged = snowNoise(w * 0.035) * 0.65 + snowNoise(w * 0.12) * 0.35;
            // tyre centre lines cut right down to the frozen turf; around them is wet slush, then packed berms
            float thr = 0.86 + (ragged - 0.5) * 0.16;
            if (m > thr) discard;
            snowPacked = smoothstep(0.03, 0.5, m);
            float slush = smoothstep(0.45, thr, m);
            snowFresh = 1.0 - snowPacked;
            // drifts: broad soft brightness waves plus fine powder grain
            float drift = snowFbm(w * 0.0016);
            float grain = snowNoise(w * 0.55);
            vec3 powder = mix(vec3(0.84, 0.89, 0.97), vec3(1.02, 1.02, 1.03), drift);
            powder *= 0.94 + grain * 0.08;
            // packed snow at the track edges: compressed, slightly blue-grey and dirtier deep inside
            vec3 packed = vec3(0.74, 0.80, 0.89) * (0.92 + grain * 0.1);
            vec3 slushCol = mix(vec3(0.55, 0.60, 0.68), vec3(0.36, 0.40, 0.44), smoothstep(0.6, 1.0, slush)) * (0.9 + ragged * 0.2);
            vec3 col = mix(powder, packed, snowPacked);
            col = mix(col, slushCol, slush);
            diffuseColor.rgb *= col;
          }`
        )
        .replace(
          '#include <roughnessmap_fragment>',
          `#include <roughnessmap_fragment>
          roughnessFactor = mix(roughnessFactor, 0.5, snowPacked);`
        )
        .replace(
          '#include <normal_fragment_maps>',
          `#include <normal_fragment_maps>
          {
            vec2 w = vSnowW.xz;
            vec2 suv = w / (2.0 * uHalf) + 0.5;
            vec2 o = uTexel * 2.5;
            float mx = texture2D(uMask, suv + vec2(o.x, 0.0)).r - texture2D(uMask, suv - vec2(o.x, 0.0)).r;
            float mz = texture2D(uMask, suv + vec2(0.0, o.y)).r - texture2D(uMask, suv - vec2(0.0, o.y)).r;
            // powder micro-relief from the noise gradient
            float e = 2.0;
            float n0 = snowNoise(w * 0.2);
            float nx = snowNoise((w + vec2(e, 0.0)) * 0.2) - n0;
            float nz = snowNoise((w + vec2(0.0, e)) * 0.2) - n0;
            float dx2 = snowFbm(w * 0.0016 + vec2(0.01, 0.0)) - snowFbm(w * 0.0016);
            vec3 gW = vec3(mx, 0.0, mz) * 3.4 + vec3(nx, 0.0, nz) * 0.22 * snowFresh + vec3(dx2 * 30.0, 0.0, 0.0);
            normal = normalize(normal + (viewMatrix * vec4(gW, 0.0)).xyz);
          }`
        )
        .replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
          {
            // ice glitter: sparse cells that flash when the view lines up with their facet
            vec2 w = vSnowW.xz;
            vec2 cell = floor(w * 0.42);
            float h = snowHash(cell);
            if (h > 0.93) {
              vec2 f = fract(w * 0.42) - 0.5;
              float dotMask = 1.0 - smoothstep(0.05, 0.22, length(f));
              vec3 facet = normalize(vec3(snowHash(cell + 3.1) - 0.5, 1.6, snowHash(cell + 7.7) - 0.5));
              vec3 V = normalize(cameraPosition - vSnowW);
              float glint = pow(max(dot(reflect(-V, facet), normalize(vec3(-0.4, 0.75, -0.5))), 0.0), 60.0);
              float twinkle = pow(max(dot(V, facet), 0.0), 18.0);
              float dist = length(cameraPosition - vSnowW);
              float fade = 1.0 - smoothstep(1800.0, 5200.0, dist);
              totalEmissiveRadiance += vec3(0.85, 0.93, 1.0) * dotMask * (glint * 2.4 + twinkle * 0.5) * fade * snowFresh;
            }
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
          // wrap the box around the camera so flakes are always near the view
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

  setEnabled(on: boolean): void {
    if (on && !this.enabled) this.needsClear = true;
    this.enabled = on;
    this.group.visible = on;
    if (!on) this.prev.clear();
  }

  /** Wipe all tracks (new match / map switch). */
  clearTracks(): void {
    this.needsClear = true;
    this.prev.clear();
  }

  /**
   * Record one contact this frame. `key` identifies the wheel (or ball) so consecutive frames join up.
   * y is the contact height: only contacts on (or pressed into) the floor leave a track.
   */
  stamp(key: number, x: number, y: number, z: number, radius: number, strength = 1): void {
    if (!this.enabled) return;
    const p = this.prev.get(key);
    if (y > 9) {
      if (p) p.seen = -1;
      return;
    }
    if (this.stampCount >= MAX_STAMPS) return;
    let x0 = x;
    let z0 = z;
    if (p && p.seen === this.frame - 1) {
      const jump = Math.hypot(x - p.x, z - p.z);
      if (jump < 400) {
        x0 = p.x;
        z0 = p.z;
      }
    }
    const i = this.stampCount++;
    this.segAttr.setXYZW(i, x0, z0, x, z);
    this.paramAttr.setXY(i, radius, strength);
    if (p) {
      p.x = x;
      p.z = z;
      p.seen = this.frame;
    } else {
      this.prev.set(key, { x, z, seen: this.frame });
    }
  }

  /** Stamp a packed buffer of (x, y, z, width) contacts written by CarRenderer.getWheelContacts. */
  stampBuffer(baseKey: number, buf: Float32Array, count: number): void {
    for (let i = 0; i < count; i++) {
      const o = i * 4;
      this.stamp(baseKey + i, buf[o], buf[o + 1], buf[o + 2], buf[o + 3]);
    }
  }

  /** Draw this frame's stamps into the mask and animate the snowfall. Call once per rendered frame. */
  flush(renderer: THREE.WebGLRenderer, camera: THREE.Camera, dt: number, timeSec: number): void {
    if (!this.enabled) {
      this.stampCount = 0;
      return;
    }
    const prevTarget = renderer.getRenderTarget();
    const prevAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    if (this.needsClear) {
      renderer.getClearColor(this.tmpColor);
      const prevAlpha = renderer.getClearAlpha();
      renderer.setRenderTarget(this.mask);
      renderer.setClearColor(0x000000, 0);
      renderer.clear(true, false, false);
      renderer.setClearColor(this.tmpColor, prevAlpha);
      this.needsClear = false;
    }
    this.refillT += dt;
    if (this.refillT >= REFILL_INTERVAL) {
      this.refillT = 0;
      renderer.setRenderTarget(this.mask);
      renderer.render(this.fadeMesh, this.stampCam);
    }
    if (this.stampCount > 0) {
      this.segAttr.needsUpdate = true;
      this.paramAttr.needsUpdate = true;
      this.segAttr.addUpdateRange(0, this.stampCount * 4);
      this.paramAttr.addUpdateRange(0, this.stampCount * 2);
      this.stampGeo.instanceCount = this.stampCount;
      renderer.setRenderTarget(this.mask);
      renderer.render(this.stampScene, this.stampCam);
    }
    renderer.setRenderTarget(prevTarget);
    renderer.autoClear = prevAutoClear;
    this.stampCount = 0;
    this.frame++;

    const u = this.flakeMat.uniforms;
    u.uTime.value = timeSec;
    u.uCam.value.setFromMatrixPosition(camera.matrixWorld);
    u.uPixel.value = renderer.getPixelRatio();
  }

  dispose(): void {
    this.mask.dispose();
    this.stampGeo.dispose();
  }
}
