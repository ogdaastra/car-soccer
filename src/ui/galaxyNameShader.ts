/**
 * Live WebGL GLSL rippling galaxy shader for the `ogdaastra` account name.
 *
 * Uses a single shared offscreen WebGL context (falling back to a procedural Canvas 2D ripple
 * renderer if WebGL is unavailable) and composites the animated galaxy into the exact glyph mask
 * of each visible `.nk-galaxy-name` element. Automatically pauses requestAnimationFrame when no
 * galaxy name is visible in the DOM, keeping gameplay overhead at zero.
 */

const VERT_SRC = `
attribute vec2 aPos;
varying vec2 vUv;
void main() {
  vUv = aPos * 0.5 + 0.5;
  gl_Position = vec4(aPos, 0.0, 1.0);
}
`;

const FRAG_SRC = `
#ifdef GL_FRAGMENT_PRECISION_HIGH
precision highp float;
#else
precision mediump float;
#endif

varying vec2 vUv;
uniform float uTime;
uniform float uAspect;

float hash21(vec2 p) {
  p = fract(p * vec2(123.34, 456.21));
  p += dot(p, p + 45.32);
  return fract(p.x * p.y);
}

float noise(vec2 p) {
  vec2 i = floor(p);
  vec2 f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  float a = hash21(i);
  float b = hash21(i + vec2(1.0, 0.0));
  float c = hash21(i + vec2(0.0, 1.0));
  float d = hash21(i + vec2(1.0, 1.0));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y);
}

float fbm(vec2 p) {
  float v = 0.0;
  float amp = 0.52;
  mat2 rot = mat2(0.80, -0.60, 0.60, 0.80);
  for (int i = 0; i < 4; i++) {
    v += amp * noise(p);
    p = rot * p * 2.04 + vec2(13.7, 7.3);
    amp *= 0.5;
  }
  return v;
}

float starLayer(vec2 uv, float t) {
  vec2 gv = fract(uv) - 0.5;
  vec2 id = floor(uv);
  float rnd = hash21(id);
  float rnd2 = hash21(id + 31.7);
  vec2 off = vec2(rnd - 0.5, rnd2 - 0.5) * 0.68;
  float d = length(gv - off);
  float size = mix(0.045, 0.14, smoothstep(0.62, 1.0, rnd));
  float core = smoothstep(size, 0.0, d);
  float twinkle = 0.45 + 0.55 * sin(t * (2.6 + rnd * 5.2) + rnd2 * 6.2831);
  return core * core * twinkle * step(0.46, rnd);
}

void main() {
  float t = uTime;
  vec2 p = (vUv - 0.5) * vec2(max(uAspect, 1.0), 1.0);

  // Rippling cosmic interference waves that refract the nebula & stars underneath
  vec2 e1 = vec2(sin(t * 0.45) * 0.95, cos(t * 0.58) * 0.28);
  vec2 e2 = vec2(cos(t * 0.38) * -1.05, sin(t * 0.51) * 0.26);
  float d1 = length(p - e1);
  float d2 = length(p - e2);
  float w1 = sin(d1 * 18.0 - t * 3.8);
  float w2 = sin(d2 * 14.0 - t * 2.9 + 1.5);
  float w3 = sin((p.x * 5.8 + p.y * 3.6) - t * 2.6);

  vec2 dir1 = (p - e1) / (d1 + 0.09);
  vec2 dir2 = (p - e2) / (d2 + 0.09);
  vec2 ripple = dir1 * w1 * 0.10 + dir2 * w2 * 0.075 + vec2(0.04, 0.03) * w3;
  float crest = smoothstep(0.28, 1.0, 0.5 + 0.32 * w1 + 0.24 * w2 + 0.20 * w3);

  // Swirling galaxy arms + domain-warped nebula filaments
  vec2 gp = p + ripple;
  float gr = length(gp * vec2(0.54, 1.28));
  float ang = atan(gp.y, gp.x) + 0.78 / (gr + 0.36) - t * 0.20;
  vec2 spiral = vec2(cos(ang), sin(ang)) * gr;

  vec2 nUv = spiral * 1.45 + gp * 0.96 + vec2(t * 0.22, -t * 0.08);
  float f1 = fbm(nUv);
  float f2 = fbm(nUv * 1.4 + vec2(f1 * 1.7 + t * 0.16, -f1 * 1.3));
  float band = exp(-pow(gp.y * 2.15 + (f1 - 0.5) * 1.25, 2.0));

  // Luminous cosmic palette tuned for vivid nebula bands & rippling crests at scoreboard text sizes
  vec3 colIndigo  = vec3(0.26, 0.10, 0.66);
  vec3 colViolet  = vec3(0.64, 0.24, 1.00);
  vec3 colMagenta = vec3(1.00, 0.28, 0.82);
  vec3 colCyan    = vec3(0.16, 0.92, 1.00);
  vec3 colGold    = vec3(1.00, 0.88, 0.58);

  vec3 col = mix(colIndigo, colViolet, smoothstep(0.16, 0.68, f1));
  col = mix(col, colMagenta, smoothstep(0.38, 0.80, f2) * 0.88);
  float cyanMix = 0.5 + 0.5 * sin(f1 * 5.6 + f2 * 3.6 + t * 0.75);
  col = mix(col, colCyan, smoothstep(0.36, 0.86, cyanMix) * 0.72);

  // Luminous Milky Way dust ribbon + rippling caustic crests
  col += mix(colCyan, colGold, f2) * band * 0.32;
  col += mix(vec3(0.76, 0.56, 1.0), vec3(0.68, 0.98, 1.0), f1) * crest * 0.48;

  // Parallax twinkling stars refracted by the galaxy ripples
  float s1 = starLayer((gp + vec2(t * 0.09, 0.01)) * 7.0, t);
  float s2 = starLayer((gp * 1.45 - vec2(t * 0.06, t * 0.02)) * 11.2 + 17.1, t * 1.35);
  vec3 starCol = mix(vec3(0.90, 0.97, 1.0), vec3(1.0, 0.92, 0.74), fract(f2 * 7.3));
  col += starCol * (s1 * 1.15 + s2 * 0.90);

  // Gentle brightness floor so thin strokes stay crisp against dark scoreboards
  col = max(col, vec3(0.24, 0.14, 0.52));
  gl_FragColor = vec4(min(col, vec3(1.0)), 1.0);
}
`;

const GL_W = 320;
const GL_H = 80;
const PAD_X = 8;
const PAD_Y = 6;

const reducedMotion = (): boolean => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;

interface WebGLShaderState {
  canvas: HTMLCanvasElement;
  gl: WebGLRenderingContext;
  uTime: WebGLUniformLocation | null;
  uAspect: WebGLUniformLocation | null;
  lost: boolean;
}

class GalaxyNameRenderer {
  private elements = new Set<HTMLElement>();
  private glState: WebGLShaderState | null | undefined = undefined;
  private fallbackCanvas: HTMLCanvasElement | null = null;
  private rafId = 0;
  private startMs = performance.now();
  private lastDrawMs = 0;

  /** Scans `root` for `.nk-galaxy-name` nodes, paints them synchronously, and starts animation if visible. */
  sync(root: ParentNode = document): void {
    const found = root.querySelectorAll<HTMLElement>('.nk-galaxy-name');
    for (const el of found) {
      this.elements.add(el);
    }
    this.prune();
    if (this.hasVisibleElement()) {
      this.drawAll(performance.now());
      this.ensureLoop();
    } else {
      this.stopLoop();
    }
  }

  /** Re-checks whether any tracked galaxy name is currently visible and starts/stops the loop. */
  notifyVisibility(): void {
    this.prune();
    if (this.hasVisibleElement()) {
      this.drawAll(performance.now());
      this.ensureLoop();
    } else {
      this.stopLoop();
    }
  }

  private prune(): void {
    for (const el of this.elements) {
      if (!el.isConnected) this.elements.delete(el);
    }
  }

  private hasVisibleElement(): boolean {
    for (const el of this.elements) {
      if (el.isConnected && el.offsetParent !== null) return true;
    }
    return false;
  }

  private ensureLoop(): void {
    if (this.rafId || reducedMotion()) return;
    const step = (now: number) => {
      this.rafId = 0;
      this.prune();
      if (!this.hasVisibleElement()) return;
      // Smooth ~60fps (or throttled gently if tab hidden)
      if (now - this.lastDrawMs >= 15) {
        this.drawAll(now);
      }
      if (!reducedMotion()) {
        this.rafId = window.requestAnimationFrame(step);
      }
    };
    this.rafId = window.requestAnimationFrame(step);
  }

  private stopLoop(): void {
    if (this.rafId) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = 0;
    }
  }

  private initWebGL(): WebGLShaderState | null {
    if (this.glState !== undefined) {
      if (this.glState && this.glState.lost) return null;
      return this.glState;
    }
    try {
      const canvas = document.createElement('canvas');
      canvas.width = GL_W;
      canvas.height = GL_H;
      const gl = (canvas.getContext('webgl', {
        alpha: true,
        antialias: false,
        depth: false,
        stencil: false,
        premultipliedAlpha: false,
        powerPreference: 'default',
      }) ??
        canvas.getContext('experimental-webgl')) as WebGLRenderingContext | null;
      if (!gl) {
        this.glState = null;
        return null;
      }

      const compile = (type: number, src: string): WebGLShader | null => {
        const sh = gl.createShader(type);
        if (!sh) return null;
        gl.shaderSource(sh, src);
        gl.compileShader(sh);
        if (!gl.getShaderParameter(sh, gl.COMPILE_STATUS)) {
          gl.deleteShader(sh);
          return null;
        }
        return sh;
      };

      const vs = compile(gl.VERTEX_SHADER, VERT_SRC);
      const fs = compile(gl.FRAGMENT_SHADER, FRAG_SRC);
      if (!vs || !fs) {
        if (vs) gl.deleteShader(vs);
        if (fs) gl.deleteShader(fs);
        this.glState = null;
        return null;
      }

      const prog = gl.createProgram();
      if (!prog) {
        gl.deleteShader(vs);
        gl.deleteShader(fs);
        this.glState = null;
        return null;
      }
      gl.attachShader(prog, vs);
      gl.attachShader(prog, fs);
      gl.linkProgram(prog);
      gl.deleteShader(vs);
      gl.deleteShader(fs);
      if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) {
        gl.deleteProgram(prog);
        this.glState = null;
        return null;
      }

      const buf = gl.createBuffer();
      gl.bindBuffer(gl.ARRAY_BUFFER, buf);
      gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 1, -1, -1, 1, -1, 1, 1, -1, 1, 1]), gl.STATIC_DRAW);
      gl.useProgram(prog);
      const posLoc = gl.getAttribLocation(prog, 'aPos');
      gl.enableVertexAttribArray(posLoc);
      gl.vertexAttribPointer(posLoc, 2, gl.FLOAT, false, 0, 0);
      gl.viewport(0, 0, GL_W, GL_H);

      const state: WebGLShaderState = {
        canvas,
        gl,
        uTime: gl.getUniformLocation(prog, 'uTime'),
        uAspect: gl.getUniformLocation(prog, 'uAspect'),
        lost: false,
      };
      canvas.addEventListener('webglcontextlost', (e) => {
        e.preventDefault();
        state.lost = true;
      });
      this.glState = state;
      return state;
    } catch {
      this.glState = null;
      return null;
    }
  }

  /** Procedural 2D Canvas rippling galaxy fallback when WebGL is unavailable. */
  private renderFallbackSource(t: number): HTMLCanvasElement {
    if (!this.fallbackCanvas) {
      this.fallbackCanvas = document.createElement('canvas');
      this.fallbackCanvas.width = GL_W;
      this.fallbackCanvas.height = GL_H;
    }
    const c = this.fallbackCanvas;
    const ctx = c.getContext('2d');
    if (!ctx) return c;

    const shift = (t * 36) % GL_W;
    const grad = ctx.createLinearGradient(-shift, 0, GL_W * 1.4 - shift, GL_H);
    grad.addColorStop(0, '#5b21b6');
    grad.addColorStop(0.25, '#ec4899');
    grad.addColorStop(0.5, '#22d3ee');
    grad.addColorStop(0.75, '#8b5cf6');
    grad.addColorStop(1, '#5b21b6');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, GL_W, GL_H);

    // Rippling cosmic rings
    for (let i = 0; i < 4; i++) {
      const cx = GL_W * (0.25 + 0.5 * ((Math.sin(t * 0.6 + i * 1.7) + 1) * 0.5));
      const cy = GL_H * (0.3 + 0.4 * ((Math.cos(t * 0.7 + i * 1.3) + 1) * 0.5));
      const r = ((t * 48 + i * 32) % 140) + 12;
      const rg = ctx.createRadialGradient(cx, cy, Math.max(1, r - 12), cx, cy, r + 10);
      rg.addColorStop(0, 'rgba(34, 211, 238, 0)');
      rg.addColorStop(0.5, 'rgba(240, 171, 252, 0.42)');
      rg.addColorStop(1, 'rgba(34, 211, 238, 0)');
      ctx.fillStyle = rg;
      ctx.fillRect(0, 0, GL_W, GL_H);
    }

    // Twinkling star pinpoints
    for (let i = 0; i < 28; i++) {
      const x = ((i * 73.1 + t * (8 + (i % 5) * 3)) % GL_W);
      const y = ((i * 29.7 + Math.sin(t * 2 + i) * 6 + GL_H) % GL_H);
      const a = 0.35 + 0.65 * Math.pow(0.5 + 0.5 * Math.sin(t * (3 + (i % 4)) + i * 2.1), 3);
      ctx.fillStyle = i % 3 === 0 ? `rgba(254, 240, 138, ${a})` : `rgba(255, 255, 255, ${a})`;
      ctx.beginPath();
      ctx.arc(x, y, i % 4 === 0 ? 2.1 : 1.3, 0, Math.PI * 2);
      ctx.fill();
    }
    return c;
  }

  private renderShaderSource(t: number, aspect: number): HTMLCanvasElement {
    const glState = this.initWebGL();
    if (glState) {
      const { gl, uTime, uAspect, canvas } = glState;
      gl.uniform1f(uTime, t);
      gl.uniform1f(uAspect, aspect);
      gl.drawArrays(gl.TRIANGLES, 0, 6);
      return canvas;
    }
    return this.renderFallbackSource(t);
  }

  private drawAll(now: number): void {
    this.lastDrawMs = now;
    const t = (now - this.startMs) * 0.001;
    const dpr = Math.min(window.devicePixelRatio || 1, 2.5);

    for (const el of this.elements) {
      if (!el.isConnected || el.offsetParent === null) continue;
      const fallback = el.querySelector<HTMLElement>('.nk-galaxy-fallback');
      const canvas = el.querySelector<HTMLCanvasElement>('.nk-galaxy-canvas');
      if (!fallback || !canvas) continue;
      const text = el.dataset.galaxyName ?? fallback.textContent ?? '';
      if (!text) continue;

      const rect = fallback.getBoundingClientRect();
      if (rect.width < 2 || rect.height < 2) continue;

      const cssW = Math.ceil(rect.width) + PAD_X * 2;
      const cssH = Math.ceil(rect.height) + PAD_Y * 2;
      const pxW = Math.max(1, Math.round(cssW * dpr));
      const pxH = Math.max(1, Math.round(cssH * dpr));
      if (canvas.width !== pxW || canvas.height !== pxH) {
        canvas.width = pxW;
        canvas.height = pxH;
        canvas.style.width = `${cssW}px`;
        canvas.style.height = `${cssH}px`;
      }

      const ctx = canvas.getContext('2d');
      if (!ctx) continue;

      const cs = window.getComputedStyle(fallback);
      const font = `${cs.fontStyle} ${cs.fontWeight} ${cs.fontSize} ${cs.fontFamily}`;
      const aspect = Math.max(1.5, rect.width / Math.max(rect.height, 1));
      const src = this.renderShaderSource(t, aspect);

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, cssW, cssH);
      ctx.font = font;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      if ('letterSpacing' in ctx && cs.letterSpacing && cs.letterSpacing !== 'normal') {
        (ctx as CanvasRenderingContext2D & { letterSpacing: string }).letterSpacing = cs.letterSpacing;
      }

      const cx = cssW * 0.5;
      const cy = cssH * 0.5 + 0.5;

      // 1. Crisp text mask filled with the live rippling galaxy shader
      ctx.globalCompositeOperation = 'source-over';
      ctx.fillStyle = '#ffffff';
      ctx.fillText(text, cx, cy);

      ctx.globalCompositeOperation = 'source-in';
      ctx.drawImage(src, 0, 0, cssW, cssH);

      // 2. Soft breathing cosmic halo behind the glyphs
      const pulse = 0.58 + 0.24 * Math.sin(t * 2.1);
      ctx.globalCompositeOperation = 'destination-over';
      ctx.shadowColor = `rgba(139, 92, 246, ${pulse.toFixed(2)})`;
      ctx.shadowBlur = 9;
      ctx.fillStyle = 'rgba(124, 58, 237, 0.22)';
      ctx.fillText(text, cx, cy);

      ctx.shadowColor = `rgba(34, 211, 238, ${(pulse * 0.55).toFixed(2)})`;
      ctx.shadowBlur = 4;
      ctx.fillStyle = 'rgba(56, 189, 248, 0.14)';
      ctx.fillText(text, cx, cy);

      ctx.restore();
      el.classList.add('has-shader');
    }
  }
}

const renderer = new GalaxyNameRenderer();

export function syncGalaxyNames(root?: ParentNode): void {
  renderer.sync(root);
}

export function notifyGalaxyVisibility(): void {
  renderer.notifyVisibility();
}
