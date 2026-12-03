import * as THREE from 'three';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { FxLevel } from './graphicsSettings';

const QUAD_VERT = /* glsl */ `
  varying vec2 vUv;
  void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;

/** Bright sky around the light source, masked by depth so the stadium blocks it. */
const MASK_FRAG = /* glsl */ `
  uniform sampler2D tColor;
  uniform sampler2D tDepth;
  uniform vec2 uLight;
  uniform float uAspect;
  uniform float uSkyDepth;
  varying vec2 vUv;
  void main() {
    float d = texture2D(tDepth, vUv).x;
    float sky = step(uSkyDepth, d);
    vec3 c = texture2D(tColor, vUv).rgb;
    float lum = dot(c, vec3(0.2126, 0.7152, 0.0722));
    vec2 dv = (vUv - uLight) * vec2(uAspect, 1.0);
    float r = length(dv);
    float glow = exp(-r * 5.5) * 1.6 + exp(-r * 22.0) * 3.0;
    vec3 src = c * smoothstep(0.35, 1.4, lum) * 0.6 + vec3(glow);
    gl_FragColor = vec4(src * sky, 1.0);
  }
`;

/** GPU Gems 3 ch.13 style radial blur towards the light. */
const RAYS_FRAG = /* glsl */ `
  uniform sampler2D tMask;
  uniform vec2 uLight;
  uniform float uSamples;
  uniform float uDensity;
  uniform float uDecay;
  varying vec2 vUv;
  float h12(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
  void main() {
    vec2 delta = (vUv - uLight) * (uDensity / uSamples);
    vec2 uv = vUv - delta * h12(gl_FragCoord.xy);
    float w = 1.0;
    vec3 acc = vec3(0.0);
    for (int i = 0; i < 96; i++) {
      if (float(i) >= uSamples) break;
      uv -= delta;
      acc += texture2D(tMask, uv).rgb * w;
      w *= uDecay;
    }
    gl_FragColor = vec4(acc / uSamples, 1.0);
  }
`;

const COMPOSITE_FRAG = /* glsl */ `
  uniform sampler2D tColor;
  uniform sampler2D tRays;
  uniform vec3 uRayColor;
  uniform float uRayStrength;
  varying vec2 vUv;
  void main() {
    vec3 c = texture2D(tColor, vUv).rgb;
    c += texture2D(tRays, vUv).rgb * uRayColor * uRayStrength;
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
  }
`;

/**
 * Optional post-processing: bloom and screen-space light rays (god rays). When either is on, the
 * scene renders into a linear HDR target and this composites it to the screen with tone mapping.
 */
export class PostFX {
  private bloomLevel: FxLevel = 'off';
  private raysLevel: FxLevel = 'off';
  private msaa = 4;
  private sceneRT: THREE.WebGLRenderTarget | null = null;
  private maskRT: THREE.WebGLRenderTarget | null = null;
  private raysRT: THREE.WebGLRenderTarget | null = null;
  private bloom: UnrealBloomPass | null = null;
  private readonly quadScene = new THREE.Scene();
  private readonly quadCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private readonly quad: THREE.Mesh;
  private readonly maskMat: THREE.ShaderMaterial;
  private readonly raysMat: THREE.ShaderMaterial;
  private readonly compMat: THREE.ShaderMaterial;
  private readonly size = new THREE.Vector2();
  private readonly tmp = new THREE.Vector3();
  private readonly camDir = new THREE.Vector3();
  private readonly black: THREE.DataTexture;
  /** world direction of the sky's light (sun, moon or neon glow) */
  readonly lightDir = new THREE.Vector3(-0.46, 0.54, -0.7).normalize();
  readonly rayColor = new THREE.Color(1, 0.96, 0.86);
  rayStrength = 0.5;
  bloomStrength = 0.45;
  bloomThreshold = 0.92;

  constructor() {
    this.black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1);
    this.black.needsUpdate = true;
    const mk = (frag: string, uniforms: Record<string, THREE.IUniform>, toneMapped = false) =>
      new THREE.ShaderMaterial({ vertexShader: QUAD_VERT, fragmentShader: frag, uniforms, depthTest: false, depthWrite: false, toneMapped });
    this.maskMat = mk(MASK_FRAG, {
      tColor: { value: null },
      tDepth: { value: null },
      uLight: { value: new THREE.Vector2(0.5, 0.5) },
      uAspect: { value: 1 },
      uSkyDepth: { value: 0.99997 },
    });
    this.raysMat = mk(RAYS_FRAG, {
      tMask: { value: null },
      uLight: { value: new THREE.Vector2(0.5, 0.5) },
      uSamples: { value: 48 },
      uDensity: { value: 0.9 },
      uDecay: { value: 0.975 },
    });
    this.compMat = mk(
      COMPOSITE_FRAG,
      {
        tColor: { value: null },
        tRays: { value: this.black },
        uRayColor: { value: this.rayColor },
        uRayStrength: { value: 0 },
      },
      true
    );
    this.quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.compMat);
    this.quad.frustumCulled = false;
    this.quadScene.add(this.quad);
  }

  get active(): boolean {
    return this.bloomLevel !== 'off' || this.raysLevel !== 'off';
  }

  configure(bloom: FxLevel, rays: FxLevel, msaa: boolean): void {
    const samples = msaa ? 4 : 0;
    if (samples !== this.msaa) {
      this.msaa = samples;
      this.sceneRT?.dispose();
      this.sceneRT = null;
    }
    if (bloom !== this.bloomLevel) {
      this.bloom?.dispose();
      this.bloom = null;
    }
    if (rays !== this.raysLevel) {
      this.maskRT?.dispose();
      this.raysRT?.dispose();
      this.maskRT = this.raysRT = null;
    }
    this.bloomLevel = bloom;
    this.raysLevel = rays;
    this.raysMat.uniforms.uSamples.value = rays === 'high' ? 80 : 40;
  }

  /** The target the frame should render into this frame (null = straight to screen). */
  begin(renderer: THREE.WebGLRenderer): THREE.WebGLRenderTarget | null {
    if (!this.active) return null;
    renderer.getDrawingBufferSize(this.size);
    const w = Math.max(1, Math.floor(this.size.x));
    const h = Math.max(1, Math.floor(this.size.y));
    if (!this.sceneRT) {
      const depth = new THREE.DepthTexture(w, h);
      depth.type = THREE.UnsignedIntType;
      this.sceneRT = new THREE.WebGLRenderTarget(w, h, { type: THREE.HalfFloatType, samples: this.msaa, depthTexture: depth, depthBuffer: true });
    } else if (this.sceneRT.width !== w || this.sceneRT.height !== h) this.sceneRT.setSize(w, h);
    return this.sceneRT;
  }

  private quadPass(renderer: THREE.WebGLRenderer, mat: THREE.ShaderMaterial, target: THREE.WebGLRenderTarget | null): void {
    this.quad.material = mat;
    renderer.setRenderTarget(target);
    renderer.render(this.quadScene, this.quadCam);
  }

  /**
   * Bloom + light rays + tone mapping to the screen. `raysAllowed` is false while another effect
   * has replaced the scene's depth (the Shape Storm cel wave).
   */
  finish(renderer: THREE.WebGLRenderer, camera: THREE.PerspectiveCamera, raysAllowed = true): void {
    const rt = this.sceneRT;
    if (!rt) return;
    const w = rt.width;
    const h = rt.height;
    const prevAuto = renderer.autoClear;
    renderer.autoClear = true;

    // light rays
    let rayStrength = 0;
    if (this.raysLevel !== 'off' && raysAllowed) {
      camera.getWorldDirection(this.camDir);
      const facing = this.camDir.dot(this.lightDir);
      this.tmp.copy(camera.position).addScaledVector(this.lightDir, 10000).project(camera);
      const lx = this.tmp.x * 0.5 + 0.5;
      const ly = this.tmp.y * 0.5 + 0.5;
      // fade as the light leaves the view
      const off = Math.max(Math.abs(this.tmp.x), Math.abs(this.tmp.y));
      const vis = THREE.MathUtils.smoothstep(facing, 0.05, 0.45) * (1 - THREE.MathUtils.smoothstep(off, 1.1, 2.2));
      if (vis > 0.002) {
        const div = this.raysLevel === 'high' ? 2 : 3;
        const rw = Math.max(1, Math.floor(w / div));
        const rh = Math.max(1, Math.floor(h / div));
        if (!this.maskRT) {
          const opts = { type: THREE.HalfFloatType, depthBuffer: false } as const;
          this.maskRT = new THREE.WebGLRenderTarget(rw, rh, opts);
          this.raysRT = new THREE.WebGLRenderTarget(rw, rh, opts);
        } else if (this.maskRT.width !== rw || this.maskRT.height !== rh) {
          this.maskRT.setSize(rw, rh);
          this.raysRT!.setSize(rw, rh);
        }
        const mu = this.maskMat.uniforms;
        mu.tColor.value = rt.texture;
        mu.tDepth.value = rt.depthTexture;
        mu.uLight.value.set(lx, ly);
        mu.uAspect.value = w / h;
        mu.uSkyDepth.value = camera.far > 30000 ? 0.99997 : 0.99999;
        this.quadPass(renderer, this.maskMat, this.maskRT);
        this.raysMat.uniforms.tMask.value = this.maskRT.texture;
        this.raysMat.uniforms.uLight.value.set(lx, ly);
        this.quadPass(renderer, this.raysMat, this.raysRT);
        rayStrength = this.rayStrength * vis;
      }
    }

    // bloom (blended additively back into the scene target)
    if (this.bloomLevel !== 'off') {
      const bw = this.bloomLevel === 'high' ? w : Math.floor(w / 2);
      const bh = this.bloomLevel === 'high' ? h : Math.floor(h / 2);
      if (!this.bloom) this.bloom = new UnrealBloomPass(new THREE.Vector2(bw, bh), this.bloomStrength, 0.55, this.bloomThreshold);
      else if (this.bloom.resolution.x !== bw || this.bloom.resolution.y !== bh) {
        this.bloom.resolution.set(bw, bh);
        this.bloom.setSize(bw, bh);
      }
      this.bloom.strength = this.bloomStrength * (this.bloomLevel === 'high' ? 1 : 0.85);
      this.bloom.threshold = this.bloomThreshold;
      this.bloom.radius = this.bloomLevel === 'high' ? 0.6 : 0.45;
      this.bloom.render(renderer, null as unknown as THREE.WebGLRenderTarget, rt, 0, false);
    }

    const cu = this.compMat.uniforms;
    cu.tColor.value = rt.texture;
    cu.tRays.value = rayStrength > 0 && this.raysRT ? this.raysRT.texture : this.black;
    cu.uRayStrength.value = rayStrength;
    this.quadPass(renderer, this.compMat, null);
    renderer.autoClear = prevAuto;
  }
}
