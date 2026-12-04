import * as THREE from 'three';

/**
 * Makes every custom ShaderMaterial safe to render into the HDR (half-float) target that High
 * graphics uses.
 *
 * Into the 8-bit screen buffer the GPU clamps each fragment to 0..1, so a shader that slips a
 * negative colour, an alpha above 1, a NaN or a huge value just loses a pixel. Into a half-float
 * target nothing is clamped:
 *  - an alpha above 1 with normal or premultiplied blending turns the colour already there
 *    negative, which shows as black streaks;
 *  - a NaN, or many very bright additive layers overflowing past 65504 to Inf, turns black after
 *    tone mapping, and the bloom blur smears it into huge black blocks across the screen.
 *
 * This wraps each shader's `main` so its output is cleaned (NaN to 0, colour clamped to 0..CAP,
 * alpha to 0..1 when the material blends) and swaps `pow` for a version that never takes a
 * negative base, which is undefined in GLSL and gives NaN on most GPUs.
 */

/** Per-fragment ceiling; low enough that dozens of stacked additive layers can't reach Inf. */
const CAP = '2048.0';

const POW_DEFS = /* glsl */ `
float spow(float x, float y) { return pow(max(x, 0.0), y); }
vec2 spow(vec2 x, vec2 y) { return pow(max(x, vec2(0.0)), y); }
vec3 spow(vec3 x, vec3 y) { return pow(max(x, vec3(0.0)), y); }
vec4 spow(vec4 x, vec4 y) { return pow(max(x, vec4(0.0)), y); }
vec2 spow(vec2 x, float y) { return pow(max(x, vec2(0.0)), vec2(y)); }
vec3 spow(vec3 x, float y) { return pow(max(x, vec3(0.0)), vec3(y)); }
vec4 spow(vec4 x, float y) { return pow(max(x, vec4(0.0)), vec4(y)); }
`;

/** Cleans an HDR colour read back from a target: NaN to 0, Inf and overflow to a bright cap. */
export const SAFE_HDR = /* glsl */ `
vec3 safeHdr(vec3 c) {
  c = vec3(isnan(c.r) ? 0.0 : c.r, isnan(c.g) ? 0.0 : c.g, isnan(c.b) ? 0.0 : c.b);
  return clamp(c, vec3(0.0), vec3(64.0));
}
vec4 safeHdr(vec4 c) { return vec4(safeHdr(c.rgb), isnan(c.a) ? 1.0 : clamp(c.a, 0.0, 1.0)); }
`;

const MAIN_RE = /\bvoid\s+main\s*\(\s*(?:void)?\s*\)/;

function swapPow(src: string): string {
  return src.replace(/\bpow\s*\(/g, 'spow(');
}

/**
 * @param clampAlpha clamp alpha to 0..1. Only for materials that blend: a pass that writes its
 * result straight into a target (bloom's composite) may use alpha above 1 on purpose.
 */
export function sanitizeFragment(src: string, clampAlpha = true): string {
  if (src.includes('fxSafeMainImpl') || !MAIN_RE.test(src) || !src.includes('gl_FragColor')) return src;
  const body = swapPow(src).replace(MAIN_RE, 'void fxSafeMainImpl()');
  return (
    POW_DEFS +
    body +
    /* glsl */ `
void main() {
  fxSafeMainImpl();
  vec4 c = gl_FragColor;
  c = vec4(isnan(c.r) ? 0.0 : c.r, isnan(c.g) ? 0.0 : c.g, isnan(c.b) ? 0.0 : c.b, isnan(c.a) ? 0.0 : c.a);
  gl_FragColor = vec4(clamp(c.rgb, vec3(0.0), vec3(${CAP})), ${clampAlpha ? 'clamp(c.a, 0.0, 1.0)' : 'clamp(c.a, 0.0, 64.0)'});
}
`
  );
}

export function sanitizeVertex(src: string): string {
  if (src.includes('float spow(') || !/\bpow\s*\(/.test(src) || !MAIN_RE.test(src)) return src;
  return POW_DEFS + swapPow(src);
}

/** Whether the GPU will actually blend this material's output with what's already there. */
function blends(m: THREE.Material): boolean {
  if (m.blending === THREE.NoBlending) return false;
  if (m.blending === THREE.NormalBlending && !m.transparent) return false;
  return true;
}

let installed = false;

/** Applies the clean-up to every ShaderMaterial that doesn't bring its own onBeforeCompile. */
export function installShaderSafety(): void {
  if (installed) return;
  installed = true;
  const proto = THREE.ShaderMaterial.prototype;
  proto.onBeforeCompile = function (this: THREE.ShaderMaterial, shader: THREE.WebGLProgramParametersWithUniforms) {
    if ((this as { isRawShaderMaterial?: boolean }).isRawShaderMaterial) return;
    shader.fragmentShader = sanitizeFragment(shader.fragmentShader, blends(this));
    shader.vertexShader = sanitizeVertex(shader.vertexShader);
  };
  // the program cache doesn't look at blending, so keep the two variants apart
  proto.customProgramCacheKey = function (this: THREE.ShaderMaterial) {
    return blends(this) ? 'fxsafe-b' : 'fxsafe-n';
  };
}
