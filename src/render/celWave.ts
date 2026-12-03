import * as THREE from 'three';

/**
 * Shape Storm "toon wave": when the storm detonates, a wavefront rolls out from the goal and
 * everything it passes over flips into a blue, cel-shaded comic-book world: posterised tone bands,
 * ink outlines (Sobel on depth + luminance), halftone dots in the shadows and a glowing frontier.
 * The front is measured in world space (reconstructed from the depth buffer) so it climbs walls,
 * spills over the stands and races up the mountains naturally, with fbm-fingered, ink-spatter edges.
 * After a few seconds the wave drains back into the goal and colour returns.
 *
 * Only costs anything while active: the scene is rendered into an HDR target with a depth texture
 * and composited by one fullscreen pass that also performs tone mapping + output colour conversion,
 * so the untouched parts of the frame look exactly like the normal direct render.
 */

const DURATION = 7.0;
const RETREAT_START = 5.2;
const MAX_RADIUS = 42000;

/** front radius in uu: fast out of the net, accelerating as it reaches the mountains */
function frontRadius(t: number): number {
  if (t < RETREAT_START) return Math.min(MAX_RADIUS, 4400 * t + 1150 * t * t);
  const r0 = Math.min(MAX_RADIUS, 4400 * RETREAT_START + 1150 * RETREAT_START * RETREAT_START);
  const s = Math.min(1, (t - RETREAT_START) / (DURATION - RETREAT_START));
  // drains quickly off the far peaks, then slowly back through the arena into the goal
  return r0 * Math.pow(1 - s, 3);
}

const VERT = /* glsl */ `
  varying vec2 vUv;
  void main() {
    vUv = uv;
    gl_Position = vec4(position.xy, 0.0, 1.0);
  }
`;

const FRAG = /* glsl */ `
  uniform sampler2D tColor;
  uniform sampler2D tDepth;
  uniform mat4 uProjInv;
  uniform mat4 uCamWorld;
  uniform vec3 uOrigin;
  uniform float uRadius;
  uniform float uTime;
  uniform float uRetreat;
  uniform float uNear;
  uniform float uFar;
  uniform vec2 uTexel;
  uniform float uPx;
  varying vec2 vUv;

  float h21(vec2 p) { p = fract(p * vec2(234.34, 435.345)); p += dot(p, p + 34.23); return fract(p.x * p.y); }
  float vnoise(vec2 p) {
    vec2 i = floor(p); vec2 f = fract(p);
    vec2 u = f * f * (3.0 - 2.0 * f);
    return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), u.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), u.x), u.y);
  }
  float fbm(vec2 p) {
    float a = 0.5, s = 0.0;
    for (int i = 0; i < 4; i++) { s += vnoise(p) * a; p = p * 2.03 + vec2(17.1, 9.3); a *= 0.5; }
    return s;
  }
  float viewZ(float d) {
    float z = d * 2.0 - 1.0;
    return 2.0 * uNear * uFar / (uFar + uNear - z * (uFar - uNear));
  }
  vec3 worldAt(vec2 uv, float d) {
    vec4 v = uProjInv * vec4(uv * 2.0 - 1.0, d * 2.0 - 1.0, 1.0);
    v /= v.w;
    return (uCamWorld * v).xyz;
  }
  vec3 s2l(vec3 c) { return pow(c, vec3(2.2)); }
  float lumOf(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }

  void main() {
    float d = texture2D(tDepth, vUv).x;
    bool sky = d > 0.99995;
    vec3 wp = worldAt(vUv, sky ? 0.9999 : d);
    vec3 rel = wp - uOrigin;
    // the sky turns once the front has swept past the mountains
    float dist = sky ? 30000.0 + (normalize(rel).y) * 6000.0 : length(rel);

    // organic frontier: big lobes + fingers + fine fray, flowing outward with time
    vec2 np = (wp.xz + vec2(wp.y * 0.6, -wp.y * 0.4)) * 0.00042;
    float lobes = fbm(np + vec2(uTime * 0.35, -uTime * 0.2));
    float fingers = fbm(np * 4.3 - vec2(uTime * 0.9, uTime * 0.6));
    float fray = vnoise(wp.xz * 0.012 + wp.y * 0.01);
    float amp = clamp(uRadius / 2500.0, 0.25, 1.0);
    float edge = uRadius + ((lobes - 0.5) * 1700.0 + (fingers - 0.5) * 520.0 + (fray - 0.5) * 90.0) * amp;
    float pxW = max(30.0, viewZ(sky ? 0.9999 : d) * uTexel.y * 1.6);
    float inside = 1.0 - smoothstep(edge - pxW, edge + pxW, dist);
    // ink spatter racing ahead of the front
    float spat = step(0.8, vnoise(wp.xz * 0.006 + wp.y * 0.004 + 3.1)) * (1.0 - smoothstep(edge, edge + 520.0 * amp, dist));
    inside = max(inside, spat * (1.0 - uRetreat));

    float frontD = (dist - edge) / (180.0 + 120.0 * amp);
    float front = exp(-frontD * frontD) * step(0.01, uRadius);

    // heat-shimmer refraction right at the frontier
    vec2 shim = (vec2(vnoise(vUv * 60.0 + uTime * 3.0), vnoise(vUv * 60.0 - uTime * 3.0 + 7.0)) - 0.5) * 0.012 * front;
    vec3 hdr = texture2D(tColor, vUv + shim).rgb;

    gl_FragColor = vec4(hdr, 1.0);
    #include <tonemapping_fragment>
    vec3 orig = gl_FragColor.rgb;
    vec3 col = orig;

    if (inside > 0.001) {
      // ---- posterised blue tone bands ----
      float l = pow(clamp(lumOf(orig), 0.0, 1.0), 1.0 / 2.2);
      vec3 cInk = s2l(vec3(0.02, 0.035, 0.13));
      vec3 cDeep = s2l(vec3(0.05, 0.15, 0.48));
      vec3 cMid = s2l(vec3(0.12, 0.42, 0.92));
      vec3 cLight = s2l(vec3(0.45, 0.78, 1.0));
      vec3 cWhite = s2l(vec3(0.9, 0.97, 1.0));
      float aa = 0.012;
      vec3 band = cDeep;
      band = mix(band, cMid, smoothstep(0.28 - aa, 0.28 + aa, l));
      band = mix(band, cLight, smoothstep(0.52 - aa, 0.52 + aa, l));
      band = mix(band, cWhite, smoothstep(0.8 - aa, 0.8 + aa, l));

      // halftone dots in the shadows (45-degree screen grid, dot size grows with darkness)
      vec2 sp = gl_FragCoord.xy / (5.0 * uPx);
      sp = mat2(0.7071, -0.7071, 0.7071, 0.7071) * sp;
      float dotR = (1.0 - smoothstep(0.08, 0.4, l)) * 0.48;
      float dots = 1.0 - smoothstep(dotR - 0.08, dotR + 0.02, length(fract(sp) - 0.5));
      band = mix(band, cInk, dots * (1.0 - smoothstep(0.28, 0.32, l)) * 0.7 * (1.0 - smoothstep(3000.0, 9000.0, viewZ(d))));

      // ---- ink outlines: Laplacian of 1/z (exactly zero on any flat plane, so grazing floors stay clean,
      // spikes at silhouettes and creases) + Sobel on luminance for decals and panel lines ----
      vec2 o = uTexel * max(1.0, uPx);
      float zc = viewZ(d);
      float ic = 1.0 / zc;
      float iL = 1.0 / viewZ(texture2D(tDepth, vUv - vec2(o.x, 0.0)).x);
      float iR = 1.0 / viewZ(texture2D(tDepth, vUv + vec2(o.x, 0.0)).x);
      float iD = 1.0 / viewZ(texture2D(tDepth, vUv - vec2(0.0, o.y)).x);
      float iU = 1.0 / viewZ(texture2D(tDepth, vUv + vec2(0.0, o.y)).x);
      float lap = abs(iL + iR + iD + iU - 4.0 * ic) / ic;
      float edgeD = smoothstep(0.04, 0.12, lap);
      float l00 = lumOf(texture2D(tColor, vUv + vec2(-o.x, -o.y)).rgb);
      float l20 = lumOf(texture2D(tColor, vUv + vec2(o.x, -o.y)).rgb);
      float l02 = lumOf(texture2D(tColor, vUv + vec2(-o.x, o.y)).rgb);
      float l22 = lumOf(texture2D(tColor, vUv + vec2(o.x, o.y)).rgb);
      float lgx = (l20 + l22) - (l00 + l02);
      float lgy = (l02 + l22) - (l00 + l20);
      float edgeL = smoothstep(0.22, 0.5, length(vec2(lgx, lgy)) / (0.35 + lumOf(hdr)));
      // distant mountains keep only their silhouettes, so the horizon stays readable
      float far = smoothstep(3000.0, 9000.0, zc);
      float ink = clamp(max(edgeD, edgeL * 0.75 * (1.0 - far)), 0.0, 1.0);
      if (sky) ink = 0.0;

      vec3 toon = mix(band, cInk, ink);
      // fresh-paint glow just behind the frontier
      float rim = smoothstep(edge - 1100.0 * amp, edge, dist);
      toon += s2l(vec3(0.35, 0.75, 1.0)) * rim * 0.45 * (1.0 - uRetreat * 0.5);
      col = mix(orig, toon, inside);
    }

    // the frontier itself: a bright electric seam with crackling sparks
    float spark = step(0.86, vnoise(wp.xz * 0.02 + uTime * 4.0)) * front;
    col += (s2l(vec3(0.45, 0.85, 1.0)) * 1.1 + vec3(spark * 1.5)) * front * (1.0 - uRetreat * 0.4);

    gl_FragColor = vec4(col, 1.0);
    #include <colorspace_fragment>
  }
`;

export class CelWave {
  private active = false;
  private t = 0;
  private readonly origin = new THREE.Vector3();
  private rt: THREE.WebGLRenderTarget | null = null;
  private readonly mat: THREE.ShaderMaterial;
  private readonly quad: THREE.Mesh;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly size = new THREE.Vector2();
  private highQuality = true;

  constructor() {
    this.mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      uniforms: {
        tColor: { value: null },
        tDepth: { value: null },
        uProjInv: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
        uOrigin: { value: new THREE.Vector3() },
        uRadius: { value: 0 },
        uTime: { value: 0 },
        uRetreat: { value: 0 },
        uNear: { value: 1 },
        uFar: { value: 1000 },
        uTexel: { value: new THREE.Vector2(1 / 1280, 1 / 720) },
        uPx: { value: 1 },
      },
      depthTest: false,
      depthWrite: false,
    });
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.mat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  get isActive(): boolean {
    return this.active;
  }

  trigger(origin: THREE.Vector3): void {
    this.origin.copy(origin);
    this.t = 0;
    this.active = true;
  }

  stop(): void {
    this.active = false;
  }

  /** Performance mode drops MSAA on the offscreen target. */
  setQuality(high: boolean): void {
    if (high === this.highQuality) return;
    this.highQuality = high;
    this.rt?.dispose();
    this.rt = null;
  }

  update(dt: number): void {
    if (!this.active) return;
    this.t += dt;
    if (this.t >= DURATION) this.active = false;
  }

  private ensureTarget(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget {
    renderer.getDrawingBufferSize(this.size);
    const w = Math.max(1, Math.floor(this.size.x));
    const h = Math.max(1, Math.floor(this.size.y));
    if (!this.rt) {
      const depth = new THREE.DepthTexture(w, h);
      depth.type = THREE.UnsignedIntType;
      this.rt = new THREE.WebGLRenderTarget(w, h, {
        type: THREE.HalfFloatType,
        samples: this.highQuality ? 4 : 0,
        depthTexture: depth,
        depthBuffer: true,
      });
    } else if (this.rt.width !== w || this.rt.height !== h) {
      this.rt.setSize(w, h);
    }
    return this.rt;
  }

  /**
   * Renders the frame through the toon pass while the wave is alive.
   * Returns false when inactive so the caller does its normal direct render.
   */
  render(
    renderer: THREE.WebGLRenderer,
    scene: THREE.Scene,
    camera: THREE.PerspectiveCamera,
    output: THREE.WebGLRenderTarget | null = null
  ): boolean {
    if (!this.active) return false;
    const rt = this.ensureTarget(renderer);
    renderer.setRenderTarget(rt);
    renderer.render(scene, camera);
    renderer.setRenderTarget(null);

    const u = this.mat.uniforms;
    u.tColor.value = rt.texture;
    u.tDepth.value = rt.depthTexture;
    u.uProjInv.value.copy(camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(camera.matrixWorld);
    u.uOrigin.value.copy(this.origin);
    u.uRadius.value = frontRadius(this.t);
    u.uTime.value = this.t;
    u.uRetreat.value = THREE.MathUtils.smoothstep(this.t, RETREAT_START, RETREAT_START + 0.4);
    u.uNear.value = camera.near;
    u.uFar.value = camera.far;
    u.uTexel.value.set(1 / rt.width, 1 / rt.height);
    u.uPx.value = renderer.getPixelRatio();
    const prevAuto = renderer.autoClear;
    renderer.autoClear = false;
    renderer.setRenderTarget(output);
    renderer.render(this.quadScene, this.quadCam);
    renderer.setRenderTarget(null);
    renderer.autoClear = prevAuto;
    return true;
  }
}
