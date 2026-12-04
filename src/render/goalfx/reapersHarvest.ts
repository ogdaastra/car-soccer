import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  GoalFx, GoalFxFrame, StadiumFx, GpuParticles, ParticleSpec, PS, Shocks, Ribbon, NOISE_GLSL, FRAG_TAIL,
  LENS, smooth, clamp01, rand, toWorld, easeOut,
} from './kit';
import type { CloudFn } from './tidalSplash';

/**
 * "Reaper's Harvest" (original design): the stadium lights stutter and die, toxic green fog rolls
 * out across the pitch, gravestones push up through the turf and a giant hooded reaper rises out
 * of the goal under a huge green moon. It winds up and brings its scythe down so hard that a
 * glowing gash rips the whole pitch in two behind a crescent shockwave. Green lightning hammers
 * the arena, bats pour out of its robe and hundreds of souls stream into its hood while it
 * laughs, before it burns away into ash and a last swarm of bats.
 */

const SCALE = 1.15;
/** reaper stands just behind the goal line, so it towers over the goal frame */
const REAPER_D = -520;
const WAVE_SPEED = 7600;
const SLAM_T = 1.55;

interface Uni {
  uTime: { value: number };
  uFade: { value: number };
  uBaseY: { value: number };
  uGlow: { value: number };
  uEye: { value: number };
  uSlash: { value: number };
  uRim: { value: THREE.Color };
  uKeyDir: { value: THREE.Vector3 };
}

/** shared burn-away: the reaper dissolves from the hem up with a glowing green edge */
const BURN_GLSL = /* glsl */ `
  uniform float uTime;
  uniform float uFade;
  uniform float uBaseY;
  float reaperBurn(vec3 w) {
    if (w.y < -20.0) discard;
    if (uFade <= 0.0) return 0.0;
    float h = (w.y - uBaseY) / 4600.0;
    float n = gfxFbm(w * 0.0012 + vec3(0.0, -uTime * 0.5, 0.0));
    float dv = h * 0.8 + n * 0.5;
    float th = uFade * 1.45 - 0.15;
    if (dv < th) discard;
    return 1.0 - smoothstep(0.0, 0.07, dv - th);
  }
`;

const BASIC_VERT = /* glsl */ `
  varying vec3 vW;
  varying vec3 vN;
  varying vec3 vL;
  varying vec3 vLN;
  varying vec2 vUv;
  void main() {
    vUv = uv;
    vL = position;
    vLN = normal;
    mat4 m = modelMatrix;
    #ifdef USE_INSTANCING
      m = modelMatrix * instanceMatrix;
    #endif
    vec4 wp = m * vec4(position, 1.0);
    vW = wp.xyz;
    vN = normalize(mat3(m) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const ROBE_VERT = /* glsl */ `
  uniform float uTime;
  varying vec3 vW;
  varying vec3 vN;
  varying vec3 vL;
  ${NOISE_GLSL}
  void main() {
    vec3 p = position;
    #ifdef HEM
      // the hem billows and streams back in a wind that isn't there
      float low = 1.0 - smoothstep(0.0, 2300.0, p.y);
      float ang = atan(p.x, p.z);
      float w = gfxNoise(vec3(ang * 2.2, p.y * 0.0025 - uTime * 1.7, uTime * 0.35)) - 0.5;
      vec2 radial = p.xz / max(length(p.xz), 1.0);
      p.xz += radial * w * 320.0 * low * low;
      p.z -= low * low * (150.0 + 90.0 * sin(uTime * 2.3 + p.y * 0.004 + ang));
      p.x += low * low * 70.0 * sin(uTime * 1.7 + ang * 3.0);
    #endif
    vL = p;
    vec4 wp = modelMatrix * vec4(p, 1.0);
    vW = wp.xyz;
    vN = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const ROBE_FRAG = /* glsl */ `
  uniform vec3 uRim;
  uniform float uGlow;
  varying vec3 vW;
  varying vec3 vN;
  varying vec3 vL;
  ${NOISE_GLSL}
  ${BURN_GLSL}
  void main() {
    float burn = reaperBurn(vW);
    #ifdef SLEEVE
      float ang = atan(vL.x, vL.y);
    #else
      float ang = atan(vL.x, vL.z);
    #endif
    float hemGlow = 0.0;
    #ifdef HEM
      float rag = gfxNoise(vec3(ang * 8.0, 0.0, 1.3)) * 520.0 + gfxNoise(vec3(ang * 27.0, 2.0, 0.0)) * 220.0 + 40.0;
      float hem = vL.y - rag;
      if (hem < 0.0) discard;
      hemGlow = 1.0 - smoothstep(0.0, 120.0, hem);
    #endif
    vec3 n = normalize(vN);
    if (!gl_FrontFacing) n = -n;
    vec3 v = normalize(cameraPosition - vW);
    float nv = clamp(dot(n, v), 0.0, 1.0);
    float fold = 0.5 + 0.5 * sin(ang * 13.0 + gfxNoise(vec3(ang * 2.5, vL.y * 0.0012, 0.5)) * 5.0);
    float grain = gfxNoise(vL * 0.035);
    vec3 col = mix(vec3(0.004, 0.006, 0.006), vec3(0.03, 0.045, 0.04), fold) * (0.75 + 0.5 * grain);
    float rim = pow(1.0 - nv, 2.4);
    #ifdef SLEEVE
      rim = pow(1.0 - nv, 4.0) * 0.45;
    #endif
    col += uRim * rim * (0.35 + 0.65 * fold) * (1.0 + 0.45 * uGlow);
    // green light spilling up from the fog and the gash
    col += uRim * (0.05 + 0.12 * uGlow) * (1.0 - smoothstep(0.0, 1600.0, vW.y)) * (0.4 + 0.6 * fold);
    if (!gl_FrontFacing) col = vec3(0.0, 0.005, 0.003) + uRim * 0.03 * (1.0 + uGlow);
    col += uRim * hemGlow * 1.7;
    col += vec3(0.55, 1.6, 0.7) * burn * 3.0;
    gl_FragColor = vec4(col, 1.0);
    ${FRAG_TAIL}
  }
`;

const BONE_FRAG = /* glsl */ `
  uniform vec3 uRim;
  uniform float uGlow;
  uniform float uEye;
  uniform vec3 uKeyDir;
  varying vec3 vW;
  varying vec3 vN;
  varying vec3 vL;
  varying vec3 vLN;
  varying vec2 vUv;
  ${NOISE_GLSL}
  ${BURN_GLSL}
  void main() {
    float burn = reaperBurn(vW);
    vec3 n = normalize(vN);
    if (!gl_FrontFacing) n = -n;
    vec3 v = normalize(cameraPosition - vW);
    float nv = clamp(dot(n, v), 0.0, 1.0);
    vec3 q = vL * NOISE_K;
    vec3 bone = vec3(0.82, 0.79, 0.68) * (0.7 + 0.45 * gfxFbm(q * 4.0));
    float crack = 1.0 - smoothstep(0.0, 0.035, abs(gfxNoise(q * 6.0) - 0.5));
    bone *= 1.0 - crack * 0.55;
    float key = max(dot(n, normalize(uKeyDir)), 0.0);
    vec3 col = bone * (0.3 + 1.5 * key * (0.55 + 0.4 * uGlow)) * vec3(0.72, 1.12, 0.78);
    col += uRim * pow(1.0 - nv, 3.0) * 0.9;
    #ifdef SKULL
      vec3 d = normalize(vL);
      vec3 e1 = normalize(vec3(0.35, 0.05, 0.93));
      vec3 e2 = normalize(vec3(-0.35, 0.05, 0.93));
      float sock = max(exp(-dot(d - e1, d - e1) / 0.018), exp(-dot(d - e2, d - e2) / 0.018));
      float spill = max(exp(-dot(d - e1, d - e1) / 0.12), exp(-dot(d - e2, d - e2) / 0.12));
      float nose = exp(-(pow(d.x / 0.075, 2.0) + pow((d.y + 0.2) / 0.1, 2.0))) * smoothstep(0.6, 0.9, d.z);
      float ta = atan(d.x, d.z);
      float band = smoothstep(-0.66, -0.6, d.y) * (1.0 - smoothstep(-0.46, -0.4, d.y)) * smoothstep(0.45, 0.7, d.z);
      float gaps = smoothstep(0.38, 0.48, abs(fract(ta * 7.0) - 0.5));
      col += vec3(0.3, 1.2, 0.45) * spill * uEye * 0.7;
      col = mix(col, vec3(0.0), clamp(sock * 1.5, 0.0, 0.97));
      col = mix(col, vec3(0.0), nose * 0.92);
      col *= 1.0 - band * gaps * 0.92;
      col += vec3(0.45, 1.7, 0.6) * pow(sock, 3.0) * uEye * 3.5;
    #endif
    #ifdef JAW
      vec3 d = normalize(vL);
      float ta = atan(d.x, d.z);
      float band = smoothstep(-0.36, -0.3, d.y) * smoothstep(0.35, 0.6, d.z);
      float gaps = smoothstep(0.38, 0.48, abs(fract(ta * 7.0) - 0.5));
      col *= 1.0 - band * gaps * 0.92;
      if (!gl_FrontFacing) col = vec3(0.0);
    #endif
    col += vec3(0.55, 1.6, 0.7) * burn * 3.0;
    gl_FragColor = vec4(col, 1.0);
    ${FRAG_TAIL}
  }
`;

const WOOD_FRAG = /* glsl */ `
  uniform vec3 uRim;
  uniform float uGlow;
  varying vec3 vW;
  varying vec3 vN;
  varying vec3 vL;
  varying vec3 vLN;
  varying vec2 vUv;
  ${NOISE_GLSL}
  ${BURN_GLSL}
  void main() {
    float burn = reaperBurn(vW);
    vec3 n = normalize(vN);
    vec3 v = normalize(cameraPosition - vW);
    float nv = clamp(dot(n, v), 0.0, 1.0);
    float grain = gfxNoise(vec3(vUv.x * 14.0, vL.y * 0.02, 0.0));
    #ifdef IRON
      vec3 col = vec3(0.06, 0.07, 0.07) * (0.6 + 0.6 * grain);
      col += uRim * pow(1.0 - nv, 2.0) * 0.9;
    #else
      vec3 col = vec3(0.03, 0.02, 0.016) * (0.6 + 0.8 * grain);
      col += uRim * pow(1.0 - nv, 3.0) * 0.6;
      float band = fract(vL.y / 260.0);
      float rune = smoothstep(0.42, 0.46, band) * (1.0 - smoothstep(0.54, 0.58, band));
      float glyph = step(0.45, gfxNoise(vec3(vUv.x * 18.0, floor(vL.y / 260.0) * 3.0, 0.0)));
      col += vec3(0.35, 1.4, 0.5) * rune * (0.6 + 0.4 * glyph) * (1.4 + 1.5 * uGlow) * (0.75 + 0.25 * sin(uTime * 6.0 + vL.y * 0.01));
    #endif
    col += vec3(0.55, 1.6, 0.7) * burn * 3.0;
    gl_FragColor = vec4(col, 1.0);
    ${FRAG_TAIL}
  }
`;

const BLADE_VERT = /* glsl */ `
  attribute float aEdge;
  attribute float aAlong;
  varying vec3 vW;
  varying vec3 vN;
  varying float vE;
  varying float vS;
  void main() {
    vE = aEdge;
    vS = aAlong;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vW = wp.xyz;
    vN = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const BLADE_FRAG = /* glsl */ `
  uniform vec3 uRim;
  uniform float uGlow;
  uniform float uSlash;
  varying vec3 vW;
  varying vec3 vN;
  varying float vE;
  varying float vS;
  ${NOISE_GLSL}
  ${BURN_GLSL}
  void main() {
    float burn = reaperBurn(vW);
    vec3 n = normalize(vN);
    if (!gl_FrontFacing) n = -n;
    vec3 v = normalize(cameraPosition - vW);
    float nv = clamp(dot(n, v), 0.0, 1.0);
    float scratches = gfxNoise(vec3(vS * 80.0, vE * 3.0, 0.0));
    vec3 col = vec3(0.045, 0.055, 0.055) * (0.6 + 0.6 * scratches);
    // polished band near the edge catches the green light
    col += vec3(0.3, 0.8, 0.45) * smoothstep(0.5, 0.8, vE) * (0.35 + 0.65 * pow(1.0 - nv, 2.0)) * (0.8 + uGlow);
    col += uRim * pow(1.0 - nv, 3.0) * 0.5;
    // runes etched along the spine
    float id = floor(vS * 16.0);
    vec2 gp = vec2(fract(vS * 16.0), (vE - 0.2) / 0.25);
    float inBand = smoothstep(0.18, 0.22, vE) * (1.0 - smoothstep(0.42, 0.46, vE));
    float g1 = step(abs(gp.x - 0.5), 0.07) * step(gfxHash2(vec2(id, 1.0)), 0.8);
    float g2 = step(abs(gp.y - 0.3 - 0.4 * gfxHash2(vec2(id, 2.0))), 0.08) * step(abs(gp.x - 0.5), 0.3);
    float g3 = step(abs((gp.x - 0.5) - (gp.y - 0.5) * (gfxHash2(vec2(id, 3.0)) - 0.5) * 2.0), 0.06);
    float rune = clamp(g1 + g2 + g3 * step(0.5, gfxHash2(vec2(id, 4.0))), 0.0, 1.0) * inBand * step(0.06, vS) * step(vS, 0.9);
    col += vec3(0.35, 1.5, 0.55) * rune * (1.4 + uGlow * 1.5);
    // the cutting edge burns
    float edge = smoothstep(0.84, 1.0, vE);
    col += vec3(0.5, 1.6, 0.7) * edge * (2.0 + 3.5 * uSlash) + vec3(1.0) * pow(edge, 4.0) * uSlash * 2.5;
    col += vec3(0.55, 1.6, 0.7) * burn * 3.0;
    gl_FragColor = vec4(col, 1.0);
    ${FRAG_TAIL}
  }
`;

/** pitch floor: radial cracks round the goal, then the gash the scythe tears down the field */
const FLOOR_FRAG = /* glsl */ `
  uniform vec2 uOrigin;
  uniform float uCrackR;
  uniform float uCrackAmt;
  uniform vec2 uGashA;
  uniform vec2 uGashDir;
  uniform float uGashLen;
  uniform float uGashOpen;
  uniform float uGashCool;
  uniform float uAmt;
  uniform float uTime;
  uniform vec2 uHalf;
  varying vec3 vW;
  ${NOISE_GLSL}
  float gashJag(float s) {
    return 90.0 * sin(s * 0.0021) + 40.0 * sin(s * 0.0067 + 1.3) + 18.0 * sin(s * 0.019);
  }
  void main() {
    vec2 p = vW.xz;
    if (abs(p.x) > uHalf.x || abs(p.y) > uHalf.y) discard;
    // ---- radial cracks round the goal ----
    vec2 rp = p - uOrigin;
    float r = length(rp);
    float th = atan(rp.y, rp.x);
    float wob = gfxNoise(vec3(r * 0.003, th * 2.0, 0.0)) * 0.9 + gfxNoise(vec3(r * 0.011, th * 5.0, 3.0)) * 0.3;
    float cell = th * 11.0 / 6.2831853 + wob;
    float distC = (0.5 - abs(fract(cell) - 0.5)) * 6.2831853 * r / 11.0;
    float reveal = 1.0 - smoothstep(uCrackR - 300.0, uCrackR, r);
    float wC = mix(42.0, 7.0, smoothstep(0.0, 2600.0, r)) * reveal;
    float crack = (1.0 - smoothstep(wC * 0.4, wC + 0.01, distC)) * step(150.0, r) * uCrackAmt;
    float rr = r / 520.0 + wob * 0.3;
    float distR = (0.5 - abs(fract(rr) - 0.5)) * 520.0;
    float ringC = (1.0 - smoothstep(4.0, 13.0, distR)) * step(0.5, gfxNoise(vec3(th * 4.0, floor(rr) * 7.0, 1.0)))
      * reveal * uCrackAmt * (1.0 - smoothstep(700.0, 2500.0, r));
    float scorch = (1.0 - smoothstep(0.0, uCrackR * 0.9 + 1.0, r)) * uCrackAmt * 0.6;
    // ---- the gash ----
    vec2 g = p - uGashA;
    float along = dot(g, uGashDir);
    float across = dot(g, vec2(-uGashDir.y, uGashDir.x));
    float dx = abs(across - gashJag(along));
    float inGash = step(0.0, along) * (1.0 - smoothstep(uGashLen - 250.0, uGashLen, along));
    float W = uGashOpen * (150.0 + 80.0 * gfxNoise(vec3(along * 0.006, 2.0, 0.0))) * inGash * (0.35 + 0.65 * smoothstep(0.0, 600.0, along));
    float core = 1.0 - smoothstep(W * 0.75, W + 0.01, dx);
    float lip = (1.0 - smoothstep(W, W + 40.0 + 70.0 * uGashOpen, dx)) * inGash * step(0.001, uGashOpen);
    float scorchG = (1.0 - smoothstep(W, W + 750.0, dx)) * inGash * 0.65 * uGashOpen;
    float br = abs(gfxNoise(vec3(along * 0.008, across * 0.008, 5.0)) - 0.5);
    float hair = (1.0 - smoothstep(0.0, 0.025, br)) * (1.0 - smoothstep(W, W + 650.0, dx)) * inGash * uGashOpen;
    float flow = gfxFbm(vec3(along * 0.004 - uTime * 0.8, across * 0.01, uTime * 0.3));
    float cool = 1.0 - uGashCool;
    vec3 magma = mix(vec3(0.1, 0.9, 0.25), vec3(0.85, 1.0, 0.7), smoothstep(0.4, 0.8, flow)) * (2.2 + 2.2 * flow);
    vec3 cG = mix(magma * (1.0 - 0.5 * smoothstep(0.35, 1.0, 1.0 - dx / max(W, 1.0))) * cool, vec3(0.0, 0.02, 0.01), uGashCool * 0.8);
    vec3 cLip = vec3(0.6, 1.0, 0.65) * 2.8 * cool;
    vec3 cCrack = vec3(0.35, 1.0, 0.45) * 2.3 * cool;
    vec3 col = vec3(0.006, 0.012, 0.008);
    float a = max(scorch, scorchG);
    float glowA = max(max(crack, ringC), hair * 0.8);
    col = mix(col, cCrack, glowA);
    a = max(a, glowA);
    col = mix(col, cLip, lip * (1.0 - core));
    a = max(a, lip);
    col = mix(col, cG, core);
    a = max(a, core);
    a *= uAmt;
    if (a < 0.003) discard;
    gl_FragColor = vec4(col, a);
  }
`;

const FLAT_VERT = /* glsl */ `
  varying vec3 vW;
  void main() {
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vW = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const FOG_FRAG = /* glsl */ `
  uniform vec2 uOrigin;
  uniform float uFront;
  uniform float uAmt;
  uniform float uLayer;
  uniform float uTime;
  uniform vec2 uHalf;
  uniform vec3 uColor;
  varying vec3 vW;
  ${NOISE_GLSL}
  void main() {
    vec2 p = vW.xz;
    float d = distance(p, uOrigin);
    float n0 = gfxNoise(vec3(p * 0.0008, uLayer * 5.0));
    float spread = 1.0 - smoothstep(uFront - 1300.0, uFront, d + n0 * 900.0);
    vec2 q = p * 0.00042;
    float n = gfxFbm(vec3(q.x + uTime * 0.06, uLayer * 3.7 + uTime * 0.05, q.y - uTime * 0.05));
    float m = gfxFbm(vec3(q * 2.3 + vec2(-uTime * 0.11, uTime * 0.08), uLayer * 1.3 + 9.0));
    float dens = smoothstep(0.28, 0.72, n * 0.75 + m * 0.45);
    float edge = smoothstep(uHalf.x + 150.0, uHalf.x - 450.0, abs(p.x)) * smoothstep(uHalf.y + 150.0, uHalf.y - 450.0, abs(p.y));
    float near = 0.55 + 0.45 * (1.0 - smoothstep(0.0, 3500.0, d));
    float a = dens * spread * edge * near * uAmt;
    if (a < 0.003) discard;
    gl_FragColor = vec4(uColor * (0.55 + 0.9 * m), a);
  }
`;

const MOON_VERT = /* glsl */ `
  uniform vec3 uCenter;
  uniform float uSize;
  varying vec2 vUv;
  void main() {
    vUv = position.xy * 2.0;
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 wp = uCenter + (right * position.x + up * position.y) * uSize * 2.0 * 2.4;
    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  }
`;

const MOON_FRAG = /* glsl */ `
  uniform float uAmt;
  uniform float uTime;
  varying vec2 vUv;
  ${NOISE_GLSL}
  void main() {
    vec2 p = vUv * 2.4;
    float r = length(p);
    vec3 col = vec3(0.0);
    if (r < 1.0) {
      vec3 n = vec3(p, sqrt(1.0 - r * r));
      float c = gfxFbm(n * 3.0 + 4.0);
      float cr = 0.0;
      for (int i = 0; i < 9; i++) {
        float fi = float(i);
        vec2 cc = vec2(gfxHash2(vec2(fi, 1.3)), gfxHash2(vec2(fi, 7.1))) * 1.5 - 0.75;
        float rad = 0.07 + 0.16 * gfxHash2(vec2(fi, 3.7));
        float dd = length(p - cc) / rad;
        cr += (1.0 - smoothstep(0.6, 1.0, dd)) * 0.2;
        cr -= smoothstep(0.85, 1.0, dd) * (1.0 - smoothstep(1.0, 1.2, dd)) * 0.22;
      }
      float limb = pow(n.z, 0.45);
      vec3 base = mix(vec3(0.42, 0.85, 0.5), vec3(0.85, 1.0, 0.8), c);
      col = base * limb * (1.0 - clamp(cr, -0.3, 0.6)) * 2.1 * smoothstep(1.0, 0.985, r);
    }
    float halo = exp(-max(r - 1.0, 0.0) * 2.4) * 0.55 * step(0.97, r) + exp(-max(r - 1.0, 0.0) * 0.9) * 0.18;
    float cl = gfxFbm(vec3(p.x * 0.8 + uTime * 0.12, p.y * 2.4, 3.0));
    float cloud = smoothstep(0.45, 0.78, cl);
    col *= 1.0 - cloud * 0.8;
    col += vec3(0.25, 0.85, 0.38) * halo * (1.0 - cloud * 0.6);
    gl_FragColor = vec4(col * uAmt, 1.0);
  }
`;

const WAVE_VERT = /* glsl */ `
  attribute float aS;
  attribute float aT;
  varying float vS;
  varying float vT;
  void main() {
    vS = aS;
    vT = aT;
    gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
  }
`;

const WAVE_FRAG = /* glsl */ `
  uniform float uAmt;
  uniform float uTime;
  varying float vS;
  varying float vT;
  ${NOISE_GLSL}
  void main() {
    float across = vT;
    float lead = smoothstep(0.35, 0.95, across) * (1.0 - smoothstep(0.95, 1.0, across));
    float body = smoothstep(0.0, 0.6, across) * (1.0 - smoothstep(0.85, 1.0, across));
    float tips = smoothstep(0.0, 0.12, vS) * (1.0 - smoothstep(0.88, 1.0, vS));
    float streak = 0.6 + 0.4 * gfxNoise(vec3(vS * 40.0, across * 3.0 - uTime * 8.0, 0.0));
    vec3 col = vec3(0.25, 1.0, 0.4) * body * 1.6 * streak + vec3(0.9, 1.0, 0.9) * pow(lead, 2.0) * 2.4;
    gl_FragColor = vec4(col * tips * uAmt, 1.0);
  }
`;

const TRAIL_VERT = /* glsl */ `
  attribute float aAge;
  attribute float aSide;
  varying float vAge;
  varying float vSide;
  void main() {
    vAge = aAge;
    vSide = aSide;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }
`;

const TRAIL_FRAG = /* glsl */ `
  uniform float uAmt;
  varying float vAge;
  varying float vSide;
  void main() {
    float a = exp(-vAge * 5.5) * (0.12 + 0.88 * pow(vSide, 1.6));
    vec3 col = mix(vec3(0.2, 1.0, 0.4), vec3(0.95, 1.0, 0.95), pow(vSide, 5.0)) * 2.2;
    gl_FragColor = vec4(col * a * uAmt, 1.0);
  }
`;

const BOLT_FRAG = /* glsl */ `
  uniform float uAmt;
  varying float vA;
  varying float vS;
  void main() {
    float x = abs(vS * 2.0 - 1.0);
    vec3 col = vec3(0.35, 1.0, 0.5) * exp(-x * x * 3.0) * 1.4 + vec3(1.0) * exp(-x * x * 26.0) * 2.4;
    gl_FragColor = vec4(col * uAmt, 1.0);
  }
`;

const BOLT_VERT = /* glsl */ `
  attribute float aAlong;
  attribute float aAcross;
  varying float vA;
  varying float vS;
  void main() {
    vA = aAlong;
    vS = aAcross;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }
`;

const BAT_VERT = /* glsl */ `
  attribute vec3 aWing;   // x: 0 body / 1 wing, y: |x| from the spine, z: membrane
  attribute vec4 aB0;     // start xyz, birth
  attribute vec4 aB1;     // velocity xyz, phase
  attribute vec4 aB2;     // swirl amp, swirl freq, size, life
  uniform float uTime;
  uniform float uFade;
  varying float vMem;
  varying float vA;
  void main() {
    float age = uTime - aB0.w;
    if (age < 0.0 || age > aB2.w) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vA = 0.0; return; }
    float A = aB2.x;
    float w = aB2.y;
    float ph = aB1.w;
    vec3 sw = vec3(sin(age * w + ph) - sin(ph), 0.5 * (sin(age * w * 1.7 + ph) - sin(ph)), cos(age * w + ph) - cos(ph)) * A;
    vec3 p = aB0.xyz + aB1.xyz * age + vec3(0.0, 90.0 * age * age, 0.0) + sw;
    vec3 dv = aB1.xyz + vec3(0.0, 180.0 * age, 0.0) + A * w * vec3(cos(age * w + ph), 0.85 * cos(age * w * 1.7 + ph), -sin(age * w + ph));
    vec3 fwd = normalize(dv + vec3(0.0001));
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), fwd) + vec3(0.0001, 0.0, 0.0));
    vec3 up = cross(fwd, right);
    float flap = sin(age * 23.0 + ph * 3.0);
    vec3 lp = position;
    if (aWing.x > 0.5) {
      float s = sign(position.x);
      float r = aWing.y - 0.1;
      float ang = flap * 0.95 + (r > 0.45 ? flap * 0.35 : 0.0);
      lp.x = s * (0.1 + r * cos(ang));
      lp.y = r * sin(ang);
    }
    float grow = smoothstep(0.0, 0.18, age) * (1.0 - smoothstep(aB2.w - 0.4, aB2.w, age)) * uFade;
    lp *= aB2.z * grow;
    vec3 wp = p + right * lp.x + up * lp.y + fwd * lp.z;
    vMem = aWing.z;
    vA = grow;
    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  }
`;

const BAT_FRAG = /* glsl */ `
  varying float vMem;
  varying float vA;
  void main() {
    if (vA <= 0.0) discard;
    vec3 col = vec3(0.002, 0.004, 0.003) + vec3(0.04, 0.16, 0.07) * vMem * 0.3;
    gl_FragColor = vec4(col, 1.0);
  }
`;

const STONE_FRAG = /* glsl */ `
  uniform vec3 uRim;
  uniform float uGlow;
  uniform float uTime;
  varying vec3 vW;
  varying vec3 vN;
  varying vec3 vL;
  varying vec3 vLN;
  varying vec2 vUv;
  ${NOISE_GLSL}
  void main() {
    if (vW.y < -5.0) discard;
    vec3 n = normalize(vN);
    vec3 v = normalize(cameraPosition - vW);
    float nv = clamp(dot(n, v), 0.0, 1.0);
    float f = gfxFbm(vL * 0.02);
    vec3 stone = vec3(0.17, 0.18, 0.17) * (0.55 + 0.7 * f);
    float moss = smoothstep(0.55, 0.75, gfxFbm(vL * 0.015 + 3.0)) * (1.0 - smoothstep(0.0, 260.0, vL.y));
    stone = mix(stone, vec3(0.05, 0.16, 0.06), moss);
    float crack = 1.0 - smoothstep(0.0, 0.03, abs(gfxNoise(vL * 0.03) - 0.5));
    stone *= 1.0 - crack * 0.6;
    float below = 1.0 - smoothstep(0.0, 420.0, vW.y);
    vec3 col = stone * (0.25 + (0.9 + 0.5 * uGlow) * below) * vec3(0.7, 1.15, 0.78);
    col += uRim * pow(1.0 - nv, 3.0) * 0.8;
    // a carved, glowing cross on the face of each stone
    if (vLN.z > 0.5) {
      float gx = abs(vL.x);
      float glyph = max(step(gx, 9.0) * step(110.0, vL.y) * step(vL.y, 300.0), step(abs(vL.y - 235.0), 9.0) * step(gx, 52.0));
      float halo = exp(-pow(max(gx - 9.0, 0.0) / 20.0, 2.0)) * step(110.0, vL.y) * step(vL.y, 300.0) * 0.25;
      col += vec3(0.4, 1.5, 0.55) * (glyph + halo) * (0.8 + 0.3 * sin(uTime * 5.0 + vW.x * 0.01)) * (1.0 + uGlow);
    }
    gl_FragColor = vec4(col, 1.0);
    ${FRAG_TAIL}
  }
`;

// ---------- geometry ----------

function buildRobeGeo(): THREE.BufferGeometry {
  const prof: Array<[number, number]> = [
    [820, 0], [745, 260], [655, 650], [565, 1050], [505, 1450], [482, 1850], [522, 2150], [578, 2330],
    [470, 2500], [300, 2620], [150, 2690], [60, 2720],
  ];
  const g = new THREE.LatheGeometry(prof.map(([r, y]) => new THREE.Vector2(r, y)), 64);
  g.rotateY(Math.PI);
  g.scale(1.12, 1, 0.82);
  return g;
}

function buildHoodGeo(): THREE.BufferGeometry {
  const open = 0.85;
  const g = new THREE.SphereGeometry(400, 48, 32, Math.PI / 2 + open, Math.PI * 2 - open * 2, 0, Math.PI * 0.8);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i);
    let y = p.getY(i);
    let z = p.getZ(i) * 1.1;
    // pointed cowl that sweeps back
    if (y > 120) z -= (y - 120) * 0.85;
    y *= 1.14;
    // flare out over the shoulders
    if (y < -150) {
      const k = 1 + ((-y - 150) / 400) * 0.4;
      x *= k;
      z *= k;
    }
    p.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return g;
}

function buildSkullGeo(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 72, 56);
  g.rotateY(-Math.PI / 2);
  const p = g.getAttribute('position') as THREE.BufferAttribute;
  const e = [new THREE.Vector3(0.35, 0.05, 0.93).normalize(), new THREE.Vector3(-0.35, 0.05, 0.93).normalize()];
  const d = new THREE.Vector3();
  for (let i = 0; i < p.count; i++) {
    d.fromBufferAttribute(p, i).normalize();
    let r = 1;
    for (const s of e) r -= 0.2 * Math.exp(-d.distanceToSquared(s) / 0.02);
    if (d.z > 0.5) r += 0.05 * Math.exp(-Math.pow((d.y - 0.27) / 0.08, 2)) * smooth(0.5, 0.9, d.z);
    for (const sx of [-1, 1]) {
      const dx = d.x - 0.55 * sx;
      const dy = d.y + 0.16;
      const dz = d.z - 0.78;
      r += 0.07 * Math.exp(-(dx * dx + dy * dy + dz * dz) / 0.02);
    }
    r -= 0.14 * Math.exp(-(Math.pow(d.x / 0.08, 2) + Math.pow((d.y + 0.2) / 0.11, 2))) * smooth(0.7, 0.95, d.z);
    r -= 0.06 * Math.exp(-Math.pow((Math.abs(d.x) - 0.85) / 0.15, 2)) * Math.exp(-Math.pow((d.y - 0.05) / 0.2, 2)) * smooth(-0.2, 0.4, d.z);
    let x = d.x * r * 0.84;
    let y = d.y * r;
    let z = d.z * r * 0.98;
    if (y > 0) {
      const k = 1 + 0.1 * y;
      x *= k;
      z *= k;
      y *= 1.06;
    }
    if (y < -0.2) x *= 1 - 0.32 * (-y - 0.2);
    if (y < -0.25 && z < 0.3) y = -0.25 + (y + 0.25) * 0.45;
    if (z < -0.3) z *= 1.08;
    p.setXYZ(i, x, y, z);
  }
  g.computeVertexNormals();
  return g;
}

function buildJawGeo(): THREE.BufferGeometry {
  const g = new THREE.SphereGeometry(1, 40, 18, 0, Math.PI * 2, Math.PI * 0.55, Math.PI * 0.45);
  g.rotateY(-Math.PI / 2);
  return g;
}

function capsule(parts: THREE.BufferGeometry[], a: THREE.Vector3, b: THREE.Vector3, r: number): void {
  const len = a.distanceTo(b);
  const g = new THREE.CapsuleGeometry(r, Math.max(1, len), 3, 8);
  const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), b.clone().sub(a).normalize());
  g.applyMatrix4(new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, new THREE.Vector3(1, 1, 1)));
  parts.push(g);
}

function knuckle(parts: THREE.BufferGeometry[], p: THREE.Vector3, r: number): void {
  const g = new THREE.SphereGeometry(r, 10, 8);
  g.translate(p.x, p.y, p.z);
  parts.push(g);
}

/** a skeletal hand clenched round a staff running along +y */
function buildHandGeo(): THREE.BufferGeometry {
  const parts: THREE.BufferGeometry[] = [];
  const R = 64;
  const at = (phi: number, y: number, r = R) => new THREE.Vector3(Math.cos(phi) * r, y, Math.sin(phi) * r);
  const wrist = new THREE.Vector3(-150, -10, -40);
  for (let f = 0; f < 4; f++) {
    const y = 52 - f * 34;
    const joints = [at(2.6, y + 6, R + 26), at(1.6, y, R + 6), at(0.55, y - 4), at(-0.45, y - 8, R - 4)];
    capsule(parts, wrist.clone().add(new THREE.Vector3(0, y * 0.3, 0)), joints[0], 15);
    for (let j = 0; j < 3; j++) capsule(parts, joints[j], joints[j + 1], 15 - j * 2);
    for (const k of joints) knuckle(parts, k, 19);
  }
  // thumb over the top of the fingers
  const t0 = at(2.9, 70, R + 40);
  const t1 = at(-2.4, 92, R + 8);
  const t2 = at(-1.5, 80, R);
  capsule(parts, wrist, t0, 17);
  capsule(parts, t0, t1, 15);
  capsule(parts, t1, t2, 13);
  knuckle(parts, t0, 20);
  knuckle(parts, t1, 18);
  // wrist bones disappearing into the sleeve
  capsule(parts, wrist, wrist.clone().add(new THREE.Vector3(-170, -60, -60)), 22);
  capsule(parts, wrist.clone().add(new THREE.Vector3(0, 30, 10)), wrist.clone().add(new THREE.Vector3(-170, -30, -40)), 18);
  const g = mergeGeometries(parts.map((p) => (p.index ? p.toNonIndexed() : p)));
  for (const p of parts) p.dispose();
  return g;
}

/** crescent blade at the top of the staff (scythe-local, staff top at y = 1900), edge on the concave side */
function buildBladeGeo(): THREE.BufferGeometry {
  const N = 48;
  const L = 1950;
  const pos: number[] = [];
  const edge: number[] = [];
  const along: number[] = [];
  const idx: number[] = [];
  const c = (s: number): [number, number] => [L * s, 1900 + 300 * s - 760 * Math.pow(s, 2.1)];
  for (let i = 0; i <= N; i++) {
    const s = i / N;
    const [x, y] = c(s);
    const [x2, y2] = c(Math.min(1, s + 0.01));
    const [x1, y1] = c(Math.max(0, s - 0.01));
    let tx = x2 - x1;
    let ty = y2 - y1;
    const tl = Math.hypot(tx, ty) || 1;
    tx /= tl;
    ty /= tl;
    const nx = ty;
    const ny = -tx;
    const h = 300 * Math.pow(1 - s, 0.75) + 6;
    pos.push(x - nx * h * 0.25, y - ny * h * 0.25, 0, x + nx * h * 0.75, y + ny * h * 0.75, 0);
    edge.push(0, 1);
    along.push(s, s);
    if (i < N) {
      const a = i * 2;
      idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aEdge', new THREE.Float32BufferAttribute(edge, 1));
  g.setAttribute('aAlong', new THREE.Float32BufferAttribute(along, 1));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

/** points along the blade's cutting edge in scythe-local space (for impact and trail tracking) */
const BLADE_SAMPLES: THREE.Vector3[] = (() => {
  const out: THREE.Vector3[] = [];
  for (let i = 0; i <= 10; i++) {
    const s = i / 10;
    out.push(new THREE.Vector3(1950 * s, 1900 + 300 * s - 760 * Math.pow(s, 2.1) - 220 * Math.pow(1 - s, 0.75), 0));
  }
  return out;
})();

function buildBatGeo(): THREE.BufferGeometry {
  const pos: number[] = [];
  const wing: number[] = [];
  const tri = (a: number[], b: number[], c: number[], w: number, mem: number) => {
    for (const v of [a, b, c]) {
      pos.push(v[0], 0, v[1]);
      wing.push(w, Math.abs(v[0]), mem);
    }
  };
  // body + head + ears (x across, z forward)
  tri([0, 0.42], [-0.1, 0.05], [0.1, 0.05], 0, 0);
  tri([-0.1, 0.05], [0, -0.4], [0.1, 0.05], 0, 0);
  tri([-0.07, 0.36], [-0.1, 0.52], [-0.02, 0.4], 0, 0);
  tri([0.07, 0.36], [0.1, 0.52], [0.02, 0.4], 0, 0);
  // wings: fan from the shoulder with scalloped trailing edge
  for (const s of [-1, 1]) {
    const pts = [[0.55, 0.26], [1.0, 0.02], [0.82, -0.12], [0.66, -0.34], [0.5, -0.2], [0.33, -0.38], [0.1, -0.2]];
    const sh = [0.1 * s, 0.14];
    for (let i = 0; i < pts.length - 1; i++) {
      const a = [pts[i][0] * s, pts[i][1]];
      const b = [pts[i + 1][0] * s, pts[i + 1][1]];
      if (s > 0) tri(sh, b, a, 1, 1);
      else tri(sh, a, b, 1, 1);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aWing', new THREE.Float32BufferAttribute(wing, 3));
  // shoulder vertices count as body so the wing hinges there
  const w = g.getAttribute('aWing') as THREE.BufferAttribute;
  for (let i = 0; i < w.count; i++) if (w.getY(i) <= 0.1001) w.setX(i, 0);
  return g;
}

function buildCrescentGeo(R: number, H: number, a0: number, a1: number): THREE.BufferGeometry {
  const N = 64;
  const pos: number[] = [];
  const s: number[] = [];
  const tt: number[] = [];
  const idx: number[] = [];
  for (let i = 0; i <= N; i++) {
    const u = i / N;
    const a = a0 + (a1 - a0) * u;
    const h = H * Math.pow(Math.sin(Math.PI * u), 0.8);
    for (const k of [0, 1]) {
      const r = R - h * 0.35 + h * k;
      pos.push(Math.cos(a) * r, Math.sin(a) * r, 0);
      s.push(u);
      tt.push(k);
    }
    if (i < N) {
      const b = i * 2;
      idx.push(b, b + 1, b + 2, b + 1, b + 3, b + 2);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('aS', new THREE.Float32BufferAttribute(s, 1));
  g.setAttribute('aT', new THREE.Float32BufferAttribute(tt, 1));
  g.setIndex(idx);
  return g;
}

function buildStoneGeo(): THREE.BufferGeometry {
  const sh = new THREE.Shape();
  sh.moveTo(-110, 0);
  sh.lineTo(-110, 230);
  sh.absarc(0, 230, 110, Math.PI, 0, true);
  sh.lineTo(110, 0);
  sh.lineTo(-110, 0);
  const g = new THREE.ExtrudeGeometry(sh, { depth: 55, bevelEnabled: true, bevelThickness: 8, bevelSize: 8, bevelSegments: 2, curveSegments: 12 });
  g.translate(0, 0, -27.5);
  return g;
}

function buildCrossGeo(): THREE.BufferGeometry {
  const a = new THREE.BoxGeometry(60, 400, 50).translate(0, 200, 0).toNonIndexed();
  const b = new THREE.BoxGeometry(240, 60, 50).translate(0, 285, 0).toNonIndexed();
  const g = mergeGeometries([a, b]);
  a.dispose();
  b.dispose();
  return g;
}

// ---------- lightning ----------

class Bolt {
  public readonly main: Ribbon;
  public readonly branch: Ribbon;
  public readonly mat: THREE.ShaderMaterial;
  public age = 1;
  public life = 0.24;
  public readonly a = new THREE.Vector3();
  public readonly b = new THREE.Vector3();
  private readonly pts = Array.from({ length: 33 }, () => new THREE.Vector3());
  private readonly bpts = Array.from({ length: 17 }, () => new THREE.Vector3());
  private regen = 0;
  private readonly up = new THREE.Vector3(0, 0, 1);

  constructor() {
    this.mat = new THREE.ShaderMaterial({
      uniforms: { uAmt: { value: 0 } },
      vertexShader: BOLT_VERT,
      fragmentShader: BOLT_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.main = new Ribbon(33, this.mat);
    this.branch = new Ribbon(17, this.mat);
    this.main.mesh.renderOrder = 9;
    this.branch.mesh.renderOrder = 9;
    this.main.mesh.visible = false;
    this.branch.mesh.visible = false;
  }

  strike(a: THREE.Vector3, b: THREE.Vector3, fieldDir: number): void {
    this.a.copy(a);
    this.b.copy(b);
    this.age = 0;
    this.regen = 0;
    this.up.set(0, 0, fieldDir);
    this.shape();
  }

  private zig(pts: THREE.Vector3[], a: THREE.Vector3, b: THREE.Vector3, amp: number): void {
    const n = pts.length - 1;
    pts[0].copy(a);
    pts[n].copy(b);
    for (let step = n; step > 1; step >>= 1) {
      const h = step >> 1;
      for (let i = h; i < n; i += step) {
        const p = pts[i];
        p.copy(pts[i - h]).add(pts[i + h]).multiplyScalar(0.5);
        const len = pts[i - h].distanceTo(pts[i + h]);
        p.x += rand(-1, 1) * len * amp;
        p.z += rand(-1, 1) * len * amp * 0.5;
        p.y += rand(-1, 1) * len * amp * 0.2;
      }
    }
  }

  private shape(): void {
    this.zig(this.pts, this.a, this.b, 0.28);
    const k = 8 + Math.floor(Math.random() * 10);
    const bs = this.pts[k];
    const be = this.tmpEnd.copy(bs).lerp(this.b, 0.45);
    be.x += rand(-1, 1) * 900;
    be.y = Math.max(200, be.y - rand(200, 900));
    this.zig(this.bpts, bs, be, 0.3);
    this.main.setPoints(this.pts, (t) => 34 + 26 * (1 - t), this.up);
    this.branch.setPoints(this.bpts, (t) => 20 * (1 - t) + 6, this.up);
  }
  private readonly tmpEnd = new THREE.Vector3();

  update(dt: number): number {
    if (this.age >= this.life) {
      this.main.mesh.visible = false;
      this.branch.mesh.visible = false;
      return 0;
    }
    this.age += dt;
    this.regen += dt;
    if (this.regen > 0.05) {
      this.regen = 0;
      this.shape();
    }
    const u = this.age / this.life;
    const flick = (Math.sin(this.age * 90) > -0.3 ? 1 : 0.25) * (1 - u * u);
    this.mat.uniforms.uAmt.value = flick;
    this.main.mesh.visible = u < 1;
    this.branch.mesh.visible = u < 1 && u < 0.7;
    return u < 1 ? flick : 0;
  }

  hide(): void {
    this.age = this.life;
    this.main.mesh.visible = false;
    this.branch.mesh.visible = false;
  }
}

// ---------- the effect ----------

export class ReapersHarvest implements GoalFx {
  public readonly group = new THREE.Group();
  private t = -1;
  private fr!: GoalFxFrame;
  private readonly spec = new ParticleSpec();
  private readonly shocks = new Shocks();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly tmp3 = new THREE.Vector3();
  private readonly u: Uni;

  // reaper rig
  private readonly root = new THREE.Group();
  private readonly body = new THREE.Group();
  private readonly hood = new THREE.Group();
  private readonly skull: THREE.Mesh;
  private readonly jawPivot = new THREE.Group();
  private readonly scythe = new THREE.Group();
  private readonly sleeves: Array<{ g: THREE.Group; tube: THREE.Mesh; shoulder: THREE.Vector3; gripY: number }> = [];
  private readonly mats: THREE.ShaderMaterial[] = [];
  private readonly K = {
    p: [new THREE.Vector3(-470, 1650, 480), new THREE.Vector3(-650, 2500, 200), new THREE.Vector3(480, 1150, 800), new THREE.Vector3(-380, 1750, 520)],
    q: [
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0.12, 0, 0.08)),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(-0.5, 0.2, 0.85)),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0.5, -0.15, -2.1)),
      new THREE.Quaternion().setFromEuler(new THREE.Euler(0.15, 0, 0.35)),
    ],
  };

  // set pieces
  private readonly floor: THREE.Mesh;
  private readonly floorMat: THREE.ShaderMaterial;
  private readonly fogs: Array<{ mesh: THREE.Mesh; mat: THREE.ShaderMaterial }> = [];
  private readonly moon: THREE.Mesh;
  private readonly moonMat: THREE.ShaderMaterial;
  private readonly wave: THREE.Mesh;
  private readonly waveGroup = new THREE.Group();
  private readonly waveMat: THREE.ShaderMaterial;
  private readonly trail: THREE.Mesh;
  private readonly trailMat: THREE.ShaderMaterial;
  private readonly trailPos: Float32Array;
  private readonly trailAge: Float32Array;
  private readonly trailHist: Array<{ root: THREE.Vector3; tip: THREE.Vector3; t: number }> = [];
  private readonly bats: THREE.Mesh;
  private readonly batMat: THREE.ShaderMaterial;
  private readonly batB0: Float32Array;
  private readonly batB1: Float32Array;
  private readonly batB2: Float32Array;
  private readonly stones: THREE.InstancedMesh[];
  private readonly stoneMat: THREE.ShaderMaterial;
  private stoneData: Array<{ mesh: number; idx: number; x: number; z: number; yaw: number; tilt: number; roll: number; t0: number; s: number }> = [];
  private readonly bolts: Bolt[] = [];
  private boltQueue: Array<{ t: number; kind: number }> = [];

  // state
  private slammed = false;
  private readonly impact = new THREE.Vector3();
  private readonly gashDir = new THREE.Vector3();
  private gashMax = 0;
  private readonly hoodTarget = new THREE.Vector3();
  private readonly accs: Record<string, number> = {};
  private boltFlash = 0;
  private readonly boltPos = new THREE.Vector3();

  constructor(private readonly add: GpuParticles, private readonly alpha: GpuParticles, private readonly cloud: CloudFn) {
    this.group.name = 'reapers-harvest';
    this.group.visible = false;
    this.group.add(this.shocks.group);

    this.u = {
      uTime: { value: 0 },
      uFade: { value: 0 },
      uBaseY: { value: 0 },
      uGlow: { value: 0 },
      uEye: { value: 1 },
      uSlash: { value: 0 },
      uRim: { value: new THREE.Color(0.32, 1.45, 0.52) },
      uKeyDir: { value: new THREE.Vector3(0, -0.45, 1) },
    };
    const u = this.u;
    const mk = (vert: string, frag: string, defines: Record<string, string>, side: THREE.Side = THREE.FrontSide) => {
      const m = new THREE.ShaderMaterial({
        uniforms: {
          uTime: u.uTime, uFade: u.uFade, uBaseY: u.uBaseY, uGlow: u.uGlow, uEye: u.uEye, uSlash: u.uSlash,
          uRim: u.uRim, uKeyDir: u.uKeyDir,
        },
        vertexShader: vert,
        fragmentShader: frag,
        defines,
        side,
        fog: false,
      });
      this.mats.push(m);
      return m;
    };

    // ----- reaper -----
    this.root.add(this.body);
    this.group.add(this.root);
    const robe = new THREE.Mesh(buildRobeGeo(), mk(ROBE_VERT, ROBE_FRAG, { HEM: '' }, THREE.DoubleSide));
    this.body.add(robe);

    this.hood.position.set(0, 2700, 40);
    this.body.add(this.hood);
    const hoodMesh = new THREE.Mesh(buildHoodGeo(), mk(ROBE_VERT, ROBE_FRAG, {}, THREE.DoubleSide));
    hoodMesh.position.set(0, 170, -10);
    this.hood.add(hoodMesh);
    this.skull = new THREE.Mesh(buildSkullGeo(), mk(BASIC_VERT, BONE_FRAG, { SKULL: '', NOISE_K: '1.0' }));
    this.skull.position.set(0, 130, 150);
    this.skull.scale.setScalar(225);
    this.hood.add(this.skull);
    this.jawPivot.position.set(0, -0.36, -0.05);
    this.skull.add(this.jawPivot);
    const jaw = new THREE.Mesh(buildJawGeo(), mk(BASIC_VERT, BONE_FRAG, { JAW: '', NOISE_K: '1.0' }, THREE.DoubleSide));
    jaw.position.set(0, -0.08, 0.17);
    jaw.scale.set(0.6, 0.42, 0.7);
    this.jawPivot.add(jaw);

    // scythe: staff along +y, blade at the top pointing +x
    this.body.add(this.scythe);
    const staffGeo = new THREE.CylinderGeometry(36, 44, 3000, 12, 1).translate(0, 400, 0);
    this.scythe.add(new THREE.Mesh(staffGeo, mk(BASIC_VERT, WOOD_FRAG, {})));
    const iron = mergeGeometries([
      new THREE.CylinderGeometry(64, 64, 150, 12).translate(0, 1880, 0).toNonIndexed(),
      new THREE.ConeGeometry(44, 320, 10).translate(0, 2110, 0).toNonIndexed(),
      new THREE.ConeGeometry(46, 240, 10).rotateX(Math.PI).translate(0, -1220, 0).toNonIndexed(),
      new THREE.CylinderGeometry(56, 56, 70, 12).translate(0, -560 + 140, 0).toNonIndexed(),
    ]);
    this.scythe.add(new THREE.Mesh(iron, mk(BASIC_VERT, WOOD_FRAG, { IRON: '' })));
    this.scythe.add(new THREE.Mesh(buildBladeGeo(), mk(BLADE_VERT, BLADE_FRAG, {}, THREE.DoubleSide)));
    const handGeo = buildHandGeo();
    const handMat = mk(BASIC_VERT, BONE_FRAG, { NOISE_K: '0.02' });
    const h1 = new THREE.Mesh(handGeo, handMat);
    this.scythe.add(h1);
    const h2 = new THREE.Mesh(handGeo, handMat);
    h2.position.set(0, -560, 0);
    h2.rotation.y = Math.PI;
    this.scythe.add(h2);

    // sleeves: flared tubes from each shoulder to its hand, re-aimed every frame
    const sleeveGeo = new THREE.CylinderGeometry(195, 120, 1, 18, 6, true).rotateX(Math.PI / 2).translate(0, 0, 0.5);
    const sleeveMat = mk(ROBE_VERT, ROBE_FRAG, { SLEEVE: '' }, THREE.DoubleSide);
    for (const [sx, gripY] of [[-1, -560], [1, 0]] as Array<[number, number]>) {
      const g = new THREE.Group();
      const tube = new THREE.Mesh(sleeveGeo, sleeveMat);
      g.add(tube);
      this.body.add(g);
      this.sleeves.push({ g, tube, shoulder: new THREE.Vector3(sx * 560, 2330, 30), gripY });
    }
    this.root.traverse((o) => {
      o.frustumCulled = false;
    });

    // ----- floor scar -----
    this.floorMat = new THREE.ShaderMaterial({
      uniforms: {
        uOrigin: { value: new THREE.Vector2() },
        uCrackR: { value: 0 },
        uCrackAmt: { value: 0 },
        uGashA: { value: new THREE.Vector2() },
        uGashDir: { value: new THREE.Vector2(0, 1) },
        uGashLen: { value: 0 },
        uGashOpen: { value: 0 },
        uGashCool: { value: 0 },
        uAmt: { value: 1 },
        uTime: u.uTime,
        uHalf: { value: new THREE.Vector2(4096, 5120) },
      },
      vertexShader: FLAT_VERT,
      fragmentShader: FLOOR_FRAG,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -2,
      polygonOffsetUnits: -2,
      fog: false,
    });
    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), this.floorMat);
    this.floor.position.y = 3;
    this.floor.renderOrder = 2;
    this.floor.frustumCulled = false;
    this.group.add(this.floor);

    // ----- fog layers -----
    const fogDefs: Array<[number, number, THREE.Blending, number]> = [
      [35, 0, THREE.AdditiveBlending, 0x2fbf55],
      [150, 1, THREE.NormalBlending, 0x0b1f12],
      [330, 2, THREE.AdditiveBlending, 0x22a046],
    ];
    for (const [y, layer, blending, col] of fogDefs) {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uOrigin: { value: new THREE.Vector2() },
          uFront: { value: 0 },
          uAmt: { value: 0 },
          uLayer: { value: layer },
          uTime: u.uTime,
          uHalf: { value: new THREE.Vector2(4096, 5120) },
          uColor: { value: new THREE.Color(col) },
        },
        vertexShader: FLAT_VERT,
        fragmentShader: FOG_FRAG,
        transparent: true,
        depthWrite: false,
        blending,
        side: THREE.DoubleSide,
        fog: false,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mat);
      mesh.position.y = y;
      mesh.renderOrder = 3 + layer;
      mesh.frustumCulled = false;
      this.group.add(mesh);
      this.fogs.push({ mesh, mat });
    }

    // ----- moon -----
    this.moonMat = new THREE.ShaderMaterial({
      uniforms: { uCenter: { value: new THREE.Vector3() }, uSize: { value: 1700 }, uAmt: { value: 0 }, uTime: u.uTime },
      vertexShader: MOON_VERT,
      fragmentShader: MOON_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.moon = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.moonMat);
    this.moon.frustumCulled = false;
    this.moon.renderOrder = -1;
    this.group.add(this.moon);

    // ----- slash wave + trail -----
    this.waveMat = new THREE.ShaderMaterial({
      uniforms: { uAmt: { value: 0 }, uTime: u.uTime },
      vertexShader: WAVE_VERT,
      fragmentShader: WAVE_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.wave = new THREE.Mesh(buildCrescentGeo(2600, 560, Math.PI * 0.12, Math.PI * 0.88), this.waveMat);
    this.wave.frustumCulled = false;
    this.wave.renderOrder = 9;
    // tilt the crescent into a diagonal slash and sit its low tip on the turf at the group origin
    const roll = -0.55;
    const aLow = Math.PI * 0.12 + roll;
    this.wave.rotation.z = roll;
    this.wave.position.set(-2600 * Math.cos(aLow), -2600 * Math.sin(aLow) + 110, 0);
    this.waveGroup.add(this.wave);
    this.waveGroup.visible = false;
    this.group.add(this.waveGroup);

    const TN = 40;
    this.trailPos = new Float32Array(TN * 2 * 3);
    this.trailAge = new Float32Array(TN * 2).fill(99);
    const side = new Float32Array(TN * 2);
    const tIdx: number[] = [];
    for (let i = 0; i < TN; i++) {
      side[i * 2] = 0;
      side[i * 2 + 1] = 1;
      if (i < TN - 1) {
        const a = i * 2;
        tIdx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
    }
    const tg = new THREE.BufferGeometry();
    tg.setAttribute('position', new THREE.BufferAttribute(this.trailPos, 3).setUsage(THREE.DynamicDrawUsage));
    tg.setAttribute('aAge', new THREE.BufferAttribute(this.trailAge, 1).setUsage(THREE.DynamicDrawUsage));
    tg.setAttribute('aSide', new THREE.BufferAttribute(side, 1));
    tg.setIndex(tIdx);
    this.trailMat = new THREE.ShaderMaterial({
      uniforms: { uAmt: { value: 1 } },
      vertexShader: TRAIL_VERT,
      fragmentShader: TRAIL_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.trail = new THREE.Mesh(tg, this.trailMat);
    this.trail.frustumCulled = false;
    this.trail.renderOrder = 9;
    this.trail.visible = false;
    this.group.add(this.trail);

    // ----- bats -----
    const BATS = 460;
    const bg = new THREE.InstancedBufferGeometry();
    const base = buildBatGeo();
    bg.setAttribute('position', base.getAttribute('position'));
    bg.setAttribute('aWing', base.getAttribute('aWing'));
    this.batB0 = new Float32Array(BATS * 4);
    this.batB1 = new Float32Array(BATS * 4);
    this.batB2 = new Float32Array(BATS * 4);
    bg.setAttribute('aB0', new THREE.InstancedBufferAttribute(this.batB0, 4));
    bg.setAttribute('aB1', new THREE.InstancedBufferAttribute(this.batB1, 4));
    bg.setAttribute('aB2', new THREE.InstancedBufferAttribute(this.batB2, 4));
    bg.instanceCount = BATS;
    this.batMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uFade: { value: 1 } },
      vertexShader: BAT_VERT,
      fragmentShader: BAT_FRAG,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.bats = new THREE.Mesh(bg, this.batMat);
    this.bats.frustumCulled = false;
    this.group.add(this.bats);

    // ----- gravestones -----
    this.stoneMat = new THREE.ShaderMaterial({
      uniforms: { uRim: u.uRim, uGlow: u.uGlow, uTime: u.uTime },
      vertexShader: BASIC_VERT,
      fragmentShader: STONE_FRAG,
      fog: false,
    });
    this.stones = [new THREE.InstancedMesh(buildStoneGeo(), this.stoneMat, 30), new THREE.InstancedMesh(buildCrossGeo(), this.stoneMat, 14)];
    for (const s of this.stones) {
      s.frustumCulled = false;
      s.count = 0;
      this.group.add(s);
    }

    for (let i = 0; i < 4; i++) {
      const b = new Bolt();
      this.bolts.push(b);
      this.group.add(b.main.mesh, b.branch.mesh);
    }
  }

  get active(): boolean {
    return this.t >= 0;
  }

  /** fractional per-frame emission counts that stay correct at any frame rate */
  private rate(key: string, perSec: number, dt: number): number {
    const v = (this.accs[key] ?? 0) + perSec * dt;
    const n = Math.floor(v);
    this.accs[key] = v - n;
    return n;
  }

  trigger(fr: GoalFxFrame): void {
    this.clear();
    this.fr = fr;
    this.t = 0;
    this.slammed = false;
    this.group.visible = true;
    for (const k of Object.keys(this.accs)) delete this.accs[k];

    this.root.rotation.set(0, fr.f > 0 ? 0 : Math.PI, 0);
    this.root.scale.setScalar(SCALE);
    this.u.uKeyDir.value.set(0, -0.45, fr.f);
    this.u.uFade.value = 0;
    this.u.uSlash.value = 0;
    this.u.uGlow.value = 0;

    const half = new THREE.Vector2(fr.hx, fr.hz);
    this.floor.scale.set(fr.hx * 2, 1, fr.hz * 2);
    this.floor.position.set(0, 3, 0);
    const fm = this.floorMat.uniforms;
    fm.uHalf.value.copy(half);
    fm.uOrigin.value.set(fr.origin.x, fr.origin.z);
    fm.uCrackR.value = 0;
    fm.uCrackAmt.value = 0;
    fm.uGashLen.value = 0;
    fm.uGashOpen.value = 0;
    fm.uGashCool.value = 0;
    fm.uAmt.value = 1;
    this.floor.visible = true;
    for (const f of this.fogs) {
      f.mesh.scale.set(fr.hx * 2 + 1200, 1, fr.hz * 2 + 1200);
      f.mat.uniforms.uHalf.value.copy(half);
      f.mat.uniforms.uOrigin.value.set(fr.origin.x, fr.origin.z);
      f.mat.uniforms.uAmt.value = 0;
      f.mesh.visible = true;
    }
    toWorld(fr, 0, 5600, -7600, this.moonMat.uniforms.uCenter.value);
    this.moonMat.uniforms.uAmt.value = 0;
    this.moon.visible = true;
    toWorld(fr, 0, -200 + 2950 * SCALE, REAPER_D + 260, this.hoodTarget);

    this.trailHist.length = 0;
    this.trailAge.fill(99);
    this.trail.visible = false;
    this.waveGroup.visible = false;

    this.root.visible = true;
    this.pose(0);
    this.eruption();
    this.scheduleBats();
    this.scheduleStones();
    this.scheduleSouls();
    this.boltQueue = [
      { t: 1.78, kind: 0 }, { t: 1.86, kind: 1 }, { t: 1.95, kind: 2 }, { t: 2.18, kind: 3 }, { t: 2.42, kind: 2 },
      { t: 2.75, kind: 3 }, { t: 3.05, kind: 2 }, { t: 3.4, kind: 1 }, { t: 3.9, kind: 3 },
    ];
  }

  // ---------- choreography ----------

  private pose(t: number): void {
    const { p, q } = this.K;
    const P = this.scythe.position;
    const Q = this.scythe.quaternion;
    if (t < 0.85) {
      P.copy(p[0]);
      Q.copy(q[0]);
      P.y += Math.sin(t * 3) * 30;
    } else if (t < 1.18) {
      const k = smooth(0.85, 1.18, t);
      P.lerpVectors(p[0], p[1], k);
      Q.slerpQuaternions(q[0], q[1], k);
    } else if (t < SLAM_T) {
      const k = Math.pow(clamp01((t - 1.18) / (SLAM_T - 1.18)), 2.2);
      P.lerpVectors(p[1], p[2], k);
      Q.slerpQuaternions(q[1], q[2], k);
    } else if (t < 2.3) {
      const k = t - SLAM_T;
      P.copy(p[2]);
      P.y += 70 * Math.exp(-k * 6) * Math.sin(k * 32);
      Q.copy(q[2]);
    } else {
      const k = smooth(2.3, 2.95, t);
      P.lerpVectors(p[2], p[3], k);
      Q.slerpQuaternions(q[2], q[3], k);
    }
    const lean = -0.1 * smooth(0.85, 1.18, t) + 0.34 * smooth(1.2, SLAM_T, t) - 0.29 * smooth(1.9, 2.7, t);
    const twist = 0.18 * smooth(0.85, 1.18, t) - 0.4 * smooth(1.2, SLAM_T, t) + 0.22 * smooth(1.9, 2.7, t);
    this.body.rotation.set(lean, twist + Math.sin(t * 1.3) * 0.03, Math.sin(t * 0.9) * 0.02);
    const laugh = smooth(2.25, 2.5, t) * (1 - smooth(3.1, 3.5, t));
    this.hood.rotation.set(0.14 + 0.22 * smooth(1.3, SLAM_T, t) * (1 - smooth(1.9, 2.3, t)) - 0.5 * laugh + Math.sin(t * 19) * 0.04 * laugh, -twist * 0.4, Math.sin(t * 13) * 0.05 * laugh);
    const roar = smooth(1.35, 1.5, t) * (1 - smooth(1.75, 2.0, t));
    this.jawPivot.rotation.x = 0.42 * roar + laugh * (0.15 + 0.2 * (0.5 + 0.5 * Math.sin(t * 30)));
    // sleeves follow the hands
    for (const s of this.sleeves) {
      const hand = this.tmp.set(0, s.gripY, 0).applyQuaternion(Q).add(P);
      const dir = this.tmp2.subVectors(hand, s.shoulder);
      const len = Math.max(10, dir.length() - 60);
      dir.normalize();
      s.g.position.copy(s.shoulder);
      s.g.quaternion.setFromUnitVectors(this.tmp3.set(0, 0, 1), dir);
      s.tube.scale.set(1, 1, len);
    }
  }

  private baseY(t: number): number {
    return -4300 + 4100 * easeOut(smooth(0.06, 1.05, t)) + Math.sin(t * 1.7) * 35;
  }

  private ground(x: number, d: number, out: THREE.Vector3): THREE.Vector3 {
    return toWorld(this.fr, x, 0, d, out);
  }

  private eruption(): void {
    const fr = this.fr;
    const o = fr.origin;
    const s = this.spec;
    s.set({ life: 0.5, size0: 600, size1: 1700, c0: 0xd9ffd0, c1: 0x14532d, shape: PS.glow, alpha: 0.9, gravity: 0, drag: 0, stretch: 0, turb: 0, twinkle: 0, spin: 0, delay: 0, gain: 1.6 });
    this.add.emit(s, o.x, o.y, o.z, 0, 0, 0);
    s.set({ life: 1.2, size0: 26, size1: 4, c0: 0xeaffd8, c1: 0x22c55e, shape: PS.spark, alpha: 1, gravity: -700, drag: 0.8, stretch: 0.03, gain: 2.2 });
    this.add.burst(s, 360, o, 900, 3600, this.tmp.set(0, 0.5, fr.f), 0.7);
    // a ring of screaming faces bursting outward
    s.set({ life: 1.6, size0: 110, size1: 190, c0: 0xd8ffe0, c1: 0x34d399, shape: PS.ghost, alpha: 0.8, gravity: 120, drag: 1.2, stretch: 0.02, turb: 60, gain: 1.5 });
    for (let i = 0; i < 48; i++) {
      const a = (i / 48) * Math.PI * 2;
      const sp = rand(1300, 2200);
      this.add.emit(s, o.x, o.y, o.z, Math.cos(a) * sp, rand(200, 900), Math.sin(a) * sp);
    }
    for (let i = 0; i < 24; i++) {
      this.tmp.set(rand(-1, 1), rand(0.1, 0.8), rand(-0.3, 1) * fr.f).normalize().multiplyScalar(rand(250, 900));
      this.cloud(o, this.tmp, rand(2.2, 3.4), rand(160, 260), rand(700, 1100), 0.03, 0.09, 0.05, 0.75, 60, 1.3);
    }
    this.shocks.add(o, 0x5dff7a, 60, 2000, 0.7);
    this.tmp.set(o.x, 12, o.z);
    this.shocks.add(this.tmp, 0x7dff6a, 80, 3400, 1.0, 0.05, new THREE.Vector3(0, 1, 0));
    // portal ring where the reaper climbs out
    this.ground(0, REAPER_D, this.tmp);
    this.tmp.y = 14;
    this.shocks.add(this.tmp, 0x39ff14, 200, 1500, 1.3, 0.08, new THREE.Vector3(0, 1, 0));
    this.shocks.add(this.tmp, 0x86efac, 100, 1100, 1.1, 0.35, new THREE.Vector3(0, 1, 0));
  }

  private scheduleBats(): void {
    const fr = this.fr;
    const n = this.batB0.length / 4;
    const S = SCALE;
    for (let i = 0; i < n; i++) {
      const late = i >= 330;
      const p = toWorld(fr, rand(-600, 600) * S, late ? rand(1000, 3000) : rand(1400, 3200), REAPER_D + rand(-300, 200), this.tmp);
      const v = late
        ? this.tmp2.set(rand(-1500, 1500), rand(800, 2100), rand(-400, 1600))
        : this.tmp2.set(rand(-1700, 1700), rand(100, 1300), rand(1500, 3400));
      const o = i * 4;
      this.batB0[o] = p.x;
      this.batB0[o + 1] = p.y;
      this.batB0[o + 2] = p.z;
      this.batB0[o + 3] = late ? rand(3.6, 4.5) : 0.3 + Math.pow(Math.random(), 1.4) * 1.2;
      this.batB1[o] = v.x * fr.f;
      this.batB1[o + 1] = v.y;
      this.batB1[o + 2] = v.z * fr.f;
      this.batB1[o + 3] = rand(0, 6.28);
      this.batB2[o] = rand(140, 420);
      this.batB2[o + 1] = rand(1.8, 4.2);
      this.batB2[o + 2] = rand(130, 220);
      this.batB2[o + 3] = rand(3.5, 5.5);
    }
    const g = this.bats.geometry;
    for (const k of ['aB0', 'aB1', 'aB2']) (g.getAttribute(k) as THREE.InstancedBufferAttribute).needsUpdate = true;
    this.batMat.uniforms.uTime.value = 0;
    this.batMat.uniforms.uFade.value = 1;
    this.bats.visible = true;
  }

  private scheduleStones(): void {
    const fr = this.fr;
    this.stoneData = [];
    const counts = [0, 0];
    const caps = [30, 14];
    let tries = 0;
    while (counts[0] + counts[1] < 44 && tries++ < 400) {
      // a crooked graveyard round the goal mouth and up both sides
      const x = rand(-fr.hx + 300, fr.hx - 300);
      const d = rand(450, Math.min(2900, fr.hz * 0.6));
      if (Math.abs(x) < 900 && d < 1500) continue;
      if (this.stoneData.some((s) => Math.hypot(s.x - x, s.z - d) < 380)) continue;
      const mesh = Math.random() < 0.3 ? 1 : 0;
      if (counts[mesh] >= caps[mesh]) continue;
      this.stoneData.push({
        mesh, idx: counts[mesh]++, x, z: d,
        yaw: rand(-0.35, 0.35), tilt: rand(-0.16, 0.16), roll: rand(-0.12, 0.12),
        t0: 0.25 + (d / 2900) * 0.6 + rand(0, 0.35), s: rand(0.85, 1.3),
      });
    }
    this.stones[0].count = counts[0];
    this.stones[1].count = counts[1];
    for (const s of this.stones) s.visible = true;
    this.updateStones(0, 0);
  }

  private readonly m4 = new THREE.Matrix4();
  private readonly q4 = new THREE.Quaternion();
  private readonly e4 = new THREE.Euler();
  private readonly s4 = new THREE.Vector3();

  private updateStones(t: number, dt: number): void {
    const fr = this.fr;
    const sink = smooth(4.9, 5.9, t);
    for (const st of this.stoneData) {
      const k = easeOut(smooth(st.t0, st.t0 + 0.5, t));
      const y = -460 * st.s * (1 - k) - 460 * st.s * sink;
      toWorld(fr, st.x, y, st.z, this.tmp);
      // stones face the field (toward the camera end)
      this.e4.set(st.tilt, st.yaw + (fr.f > 0 ? 0 : Math.PI), st.roll + Math.sin(t * 40 + st.x) * 0.02 * (k > 0 && k < 1 ? 1 : 0));
      this.q4.setFromEuler(this.e4);
      this.s4.setScalar(st.s);
      this.m4.compose(this.tmp, this.q4, this.s4);
      this.stones[st.mesh].setMatrixAt(st.idx, this.m4);
      // dirt flies as each stone breaks through
      if (dt > 0 && k > 0.02 && k < 0.7) {
        const n = this.rate('stone' + st.mesh + '_' + st.idx, 70, dt);
        if (n > 0) {
          const s = this.spec;
          s.set({ life: 0.9, size0: 26, size1: 10, c0: 0x2b2f22, c1: 0x0f140c, shape: PS.smoke, alpha: 0.9, gravity: -1600, drag: 0.6, stretch: 0, delay: 0 });
          this.ground(st.x, st.z, this.tmp);
          this.alpha.burst(s, n, this.tmp, 250, 650, this.tmp2.set(0, 1, 0), 1.2);
        }
      }
    }
    for (const s of this.stones) s.instanceMatrix.needsUpdate = true;
  }

  private scheduleSouls(): void {
    const fr = this.fr;
    const s = this.spec;
    // souls clawing up out of the turf all over the near half
    s.set({ life: 2.2, size0: 80, size1: 140, c0: 0xe0fff0, c1: 0x34d399, shape: PS.ghost, alpha: 0.7, gravity: 70, drag: 0.35, stretch: 0.02, turb: 80, gain: 1.4 });
    for (let i = 0; i < 170; i++) {
      s.delay = rand(0.6, 2.2);
      s.life = rand(1.7, 2.6);
      const p = toWorld(fr, rand(-fr.hx + 200, fr.hx - 200), 30, rand(100, Math.min(2800, fr.hz * 0.6)), this.tmp);
      this.add.emit(s, p.x, p.y, p.z, rand(-120, 120), rand(260, 560), rand(-120, 120));
    }
    // and then the harvest: souls drawn into the reaper's hood
    s.set({ life: 1.2, size0: 70, size1: 30, c0: 0xf0fff5, c1: 0x4ade80, shape: PS.ghost, alpha: 0.85, gravity: -300, drag: 0, stretch: 0.03, turb: 40, gain: 1.6 });
    const T = this.hoodTarget;
    for (let i = 0; i < 280; i++) {
      const L = rand(0.9, 1.5);
      s.delay = rand(1.95, 3.3);
      s.life = L;
      const p = toWorld(fr, rand(-fr.hx, fr.hx), rand(30, 900), rand(300, Math.min(3600, fr.hz * 0.7)), this.tmp);
      const g = -300;
      this.add.emit(s, p.x, p.y, p.z, (T.x - p.x) / L, (T.y - p.y - 0.5 * g * L * L) / L, (T.z - p.z) / L);
    }
  }

  private lightning(kind: number): void {
    const fr = this.fr;
    const bolt = this.bolts.find((b) => b.age >= b.life) ?? this.bolts[0];
    const end = this.tmp2;
    if (kind === 0 && this.slammed) end.copy(this.impact);
    else if (kind === 1) end.set(0, 0, 0).applyMatrix4(this.tipMatrix());
    else if (kind === 2 && this.slammed) {
      const along = rand(600, Math.min(this.gashLen(this.t), this.gashMax));
      end.copy(this.impact).addScaledVector(this.gashDir, along);
      end.y = 0;
    } else {
      const st = this.stoneData[Math.floor(Math.random() * Math.max(1, this.stoneData.length))];
      if (st) this.ground(st.x, st.z, end);
      else this.ground(rand(-2000, 2000), rand(500, 3000), end);
      end.y = 260;
    }
    const start = this.tmp3.set(end.x + rand(-1400, 1400), 7200, end.z + rand(-1400, 1400) * 0.5);
    bolt.strike(start, end, fr.f);
    this.boltPos.copy(end);
    const s = this.spec;
    s.set({ life: 0.6, size0: 22, size1: 4, c0: 0xffffff, c1: 0x4ade80, shape: PS.spark, alpha: 1, gravity: -1400, drag: 0.6, stretch: 0.03, delay: 0, gain: 2.4 });
    this.add.burst(s, 90, end, 500, 2200, this.tmp.set(0, 1, 0), 0.6);
    s.set({ life: 0.35, size0: 320, size1: 900, c0: 0xeafff0, c1: 0x22c55e, shape: PS.glow, alpha: 0.8, gravity: 0, drag: 0, stretch: 0, gain: 1.8 });
    this.add.emit(s, end.x, end.y + 40, end.z, 0, 0, 0);
  }

  private readonly tipM = new THREE.Matrix4();
  private tipMatrix(): THREE.Matrix4 {
    this.scythe.updateWorldMatrix(true, false);
    return this.tipM.copy(this.scythe.matrixWorld).multiply(new THREE.Matrix4().makeTranslation(1950, 1440, 0));
  }

  private gashLen(t: number): number {
    return Math.max(0, Math.min(this.gashMax, (t - SLAM_T - 0.01) * WAVE_SPEED));
  }

  private slam(st: StadiumFx): void {
    this.slammed = true;
    const fr = this.fr;
    // where does the blade bite? lowest point along its edge
    this.scythe.updateWorldMatrix(true, false);
    let best = Infinity;
    for (const b of BLADE_SAMPLES) {
      const w = this.tmp.copy(b).applyMatrix4(this.scythe.matrixWorld);
      if (w.y < best) {
        best = w.y;
        this.impact.copy(w);
      }
    }
    this.impact.y = 0;
    // keep the bite on the pitch
    this.impact.x = THREE.MathUtils.clamp(this.impact.x, -fr.hx + 400, fr.hx - 400);
    const dImpact = (this.impact.z - fr.goalZ) * fr.f;
    if (dImpact < 250) this.impact.z = fr.goalZ + 250 * fr.f;
    // the gash runs down the field, drifting toward the centre line
    const lx = this.impact.x * fr.f;
    const target = toWorld(fr, -lx * 0.25, 0, fr.hz * 2, this.tmp2);
    this.gashDir.subVectors(target, this.impact).setY(0).normalize();
    this.gashMax = this.impact.distanceTo(target) - 250;
    const fm = this.floorMat.uniforms;
    fm.uGashA.value.set(this.impact.x, this.impact.z);
    fm.uGashDir.value.set(this.gashDir.x, this.gashDir.z);

    const s = this.spec;
    const o = this.impact;
    s.set({ life: 0.55, size0: 700, size1: 2200, c0: 0xf0fff0, c1: 0x16a34a, shape: PS.glow, alpha: 0.95, gravity: 0, drag: 0, stretch: 0, turb: 0, delay: 0, gain: 2 });
    this.add.emit(s, o.x, 120, o.z, 0, 0, 0);
    s.set({ life: 1.3, size0: 30, size1: 5, c0: 0xffffff, c1: 0x4ade80, shape: PS.spark, alpha: 1, gravity: -1600, drag: 0.5, stretch: 0.035, gain: 2.5 });
    this.add.burst(s, 500, o, 1200, 4800, this.tmp.set(0, 1, 0), 0.9);
    s.set({ life: 1.6, size0: 46, size1: 18, c0: 0x1f2a1c, c1: 0x0b0f09, shape: PS.smoke, alpha: 1, gravity: -2600, drag: 0.3, stretch: 0, gain: 1 });
    this.alpha.burst(s, 220, o, 900, 3000, this.tmp.set(0, 1, 0), 1.3);
    for (let i = 0; i < 26; i++) {
      this.tmp.set(rand(-1, 1), rand(0.2, 1), rand(-1, 1)).normalize().multiplyScalar(rand(300, 1100));
      this.cloud(o, this.tmp, rand(2.4, 3.6), rand(200, 300), rand(800, 1300), 0.05, 0.1, 0.06, 0.7, 80, 1.4);
    }
    this.tmp.set(o.x, 16, o.z);
    this.shocks.add(this.tmp, 0x86efac, 100, 4200, 0.9, 0, new THREE.Vector3(0, 1, 0));
    this.shocks.add(this.tmp, 0x39ff14, 60, 2600, 0.7, 0.08, new THREE.Vector3(0, 1, 0));
    this.shocks.add(o, 0x7dff6a, 80, 2400, 0.55);
    st.lensPulse = Math.max(st.lensPulse, 0.75);
    this.scheduleRimFire();
  }

  private scheduleRimFire(): void {
    const fr = this.fr;
    const s = this.spec;
    const top = fr.wallH;
    const pts: Array<[number, number]> = [];
    for (let i = 0; i < 10; i++) pts.push([-fr.hx + (i / 9) * fr.hx * 2, -60]);
    for (let i = 0; i < 9; i++) {
      pts.push([-fr.hx - 60, 400 + (i / 8) * (fr.hz * 2 - 800)]);
      pts.push([fr.hx + 60, 400 + (i / 8) * (fr.hz * 2 - 800)]);
    }
    for (const [x, d] of pts) {
      const p = toWorld(fr, x, top, d, this.tmp);
      const delay = 0.02 + (d / (fr.hz * 2)) * 1.2;
      for (let k = 0; k < 22; k++) {
        s.set({ life: rand(0.6, 1.0), size0: rand(110, 190), size1: 20, c0: 0xeaffc8, c1: 0x16a34a, shape: PS.glow, alpha: 0.85, gravity: 300, drag: 1.6, stretch: 0, turb: 40, delay: delay + k * 0.022, gain: 2.1 });
        this.add.emit(s, p.x + rand(-40, 40), p.y, p.z + rand(-40, 40), rand(-120, 120), rand(1300, 2400), rand(-120, 120));
      }
      s.set({ life: 1.4, size0: 10, size1: 3, c0: 0xf7fee7, c1: 0x4ade80, shape: PS.ember, alpha: 1, gravity: 200, drag: 0.8, stretch: 0, turb: 80, delay, gain: 2.2 });
      for (let k = 0; k < 14; k++) this.add.emit(s, p.x, p.y, p.z, rand(-300, 300), rand(900, 2200), rand(-300, 300));
    }
  }

  update(dt: number, st: StadiumFx): void {
    if (this.t < 0) return;
    this.t += dt;
    const t = this.t;
    const fr = this.fr;
    const u = this.u;
    u.uTime.value = t;
    this.shocks.update(dt);
    this.batMat.uniforms.uTime.value = t;

    // ----- reaper -----
    const by = this.baseY(t);
    toWorld(fr, 0, by, REAPER_D, this.root.position);
    u.uBaseY.value = by;
    this.pose(t);
    this.root.updateMatrixWorld(true);
    if (!this.slammed && t >= SLAM_T) this.slam(st);
    u.uFade.value = smooth(3.55, 4.9, t);
    u.uSlash.value = smooth(1.15, 1.4, t) * (1 - smooth(1.8, 2.5, t)) + 0.4 * smooth(2.4, 3.0, t);
    u.uEye.value = 0.8 + 0.7 * smooth(1.3, SLAM_T, t) * (1 - smooth(2.0, 2.6, t)) + 0.3 * Math.sin(t * 11) * 0.5;
    const rising = smooth(0.06, 0.3, t) * (1 - smooth(0.95, 1.2, t));

    if (dt > 0) this.reaperParticles(t, dt, rising);

    // ----- slash trail -----
    if (t > 1.0 && t < 2.4) this.updateTrail(t);
    else this.trail.visible = false;

    // ----- wave + gash -----
    const fm = this.floorMat.uniforms;
    fm.uCrackR.value = 3000 * easeOut(clamp01(t / 0.9));
    fm.uCrackAmt.value = smooth(0, 0.12, t) * (1 - smooth(5.2, 6.6, t));
    if (this.slammed) {
      const gl = this.gashLen(t);
      fm.uGashLen.value = gl + 250;
      fm.uGashOpen.value = smooth(SLAM_T, SLAM_T + 0.25, t);
      fm.uGashCool.value = smooth(4.6, 6.4, t);
      fm.uAmt.value = 1 - smooth(6.4, 7.4, t);
      const wt = t - SLAM_T;
      if (wt < 1.6 && gl < this.gashMax) {
        this.waveGroup.visible = true;
        const wp = this.gashPoint(gl, this.tmp);
        this.waveGroup.position.set(wp.x, 0, wp.z);
        this.tmp2.copy(this.waveGroup.position).add(this.gashDir);
        this.waveGroup.lookAt(this.tmp2);
        this.waveMat.uniforms.uAmt.value = smooth(0, 0.06, wt) * (1 - smooth(1.1, 1.6, wt));
        if (dt > 0) this.gashFront(wp, dt);
      } else this.waveGroup.visible = false;
      if (dt > 0) this.gashFire(t, dt);
    }

    // ----- stones, fog, moon -----
    this.updateStones(t, dt);
    const fogFront = 11000 * easeOut(clamp01(t / 2.4));
    const fogAmt = smooth(0.05, 0.6, t) * (1 - smooth(4.8, 7.0, t));
    this.fogs.forEach((f, i) => {
      f.mat.uniforms.uFront.value = fogFront * (1 - i * 0.08);
      f.mat.uniforms.uAmt.value = fogAmt * [1.5, 1.0, 1.1][i] * (1 + this.boltFlash * 0.6);
    });
    this.moonMat.uniforms.uAmt.value = smooth(0.1, 0.9, t) * (1 - smooth(4.6, 6.2, t)) * (1 + this.boltFlash * 0.3);
    this.batMat.uniforms.uFade.value = 1 - smooth(5.6, 6.6, t);

    // ----- lightning -----
    while (this.boltQueue.length && t >= this.boltQueue[0].t) {
      const b = this.boltQueue.shift()!;
      this.lightning(b.kind);
    }
    let flash = 0;
    for (const b of this.bolts) flash = Math.max(flash, b.update(dt));
    this.boltFlash = flash;
    u.uGlow.value = flash * 0.7 + (this.slammed ? 0.8 * Math.exp(-(t - SLAM_T) * 2.5) : 0) + 0.25 * smooth(SLAM_T, SLAM_T + 0.3, t) * (1 - smooth(4.6, 6.0, t));

    // ----- stadium -----
    const tail = 1 - smooth(5.6, 7.2, t);
    let dim = 0.93;
    if (t < 0.5) {
      // the lights stutter and die
      const on = Math.sin(t * 61) * Math.sin(t * 23 + 1) > 0.1;
      dim = t < 0.05 ? 0.93 * smooth(0, 0.05, t) : on ? 0.35 : 0.93;
    }
    st.dim = Math.max(st.dim, (dim - flash * 0.18) * tail);
    st.tint.setRGB(0.62, 1.14, 0.7);
    st.tintAmt = 0.55 * smooth(0, 0.4, t) * tail;
    st.lens = LENS.reaper;
    st.lensAmt = 0.9 * smooth(0, 0.6, t) * tail;
    if (flash > 0.5) st.lensPulse = Math.max(st.lensPulse, 0.4);
    const slamK = this.slammed ? Math.exp(-(t - SLAM_T) * 3.2) : 0;
    st.shake = Math.max(st.shake, 9 * rising + 46 * slamK + 10 * flash + 4 * Math.exp(-t * 5));
    if (flash > 0.05) {
      st.flash = 24 * flash;
      st.flashPos.copy(this.boltPos);
      st.flashColor.setHex(0xd9ffe0);
    } else if (slamK > 0.02) {
      st.flash = 26 * slamK;
      st.flashPos.copy(this.impact);
      st.flashPos.y = 300;
      st.flashColor.setHex(0x4ade80);
    } else {
      st.flash = 16 * smooth(0, 0.2, t) * tail;
      toWorld(fr, 0, 800, REAPER_D + 600, st.flashPos);
      st.flashColor.setHex(0x22c55e);
    }
    st.beamOverride = true;
    const beamOn = t < 0.5 ? (dim > 0.5 ? 0.15 : 1) : 0.75 + 0.25 * Math.sin(t * 7);
    st.beamColor.setRGB(0.3 * beamOn + flash * 0.6, 1.0 * beamOn + flash * 0.4, 0.42 * beamOn + flash * 0.6);

    if (t > 7.6) this.clear();
  }

  private reaperParticles(t: number, dt: number, rising: number): void {
    const fr = this.fr;
    const s = this.spec;
    // green fire spiralling round the robe as it climbs out
    if (rising > 0.01) {
      const n = this.rate('spiral', 260 * rising, dt);
      s.set({ life: 0.9, size0: 130, size1: 30, c0: 0xeaffc8, c1: 0x15803d, shape: PS.glow, alpha: 0.85, gravity: 500, drag: 1.4, stretch: 0, turb: 30, delay: 0, gain: 2 });
      for (let i = 0; i < n; i++) {
        const a = t * 9 + (i % 3) * 2.094 + rand(-0.2, 0.2);
        const r = 950 * SCALE;
        const p = toWorld(fr, Math.cos(a) * r, rand(0, 300), REAPER_D + Math.sin(a) * r * 0.8, this.tmp);
        this.add.emit(s, p.x, p.y, p.z, -Math.sin(a) * 900 * fr.f, rand(900, 1700), Math.cos(a) * 900 * fr.f);
      }
      const nc = this.rate('riseSmoke', 22 * rising, dt);
      for (let i = 0; i < nc; i++) {
        const a = rand(0, 6.28);
        const p = toWorld(fr, Math.cos(a) * 900, 60, REAPER_D + Math.sin(a) * 700, this.tmp3);
        this.tmp2.set(Math.cos(a) * rand(200, 600), rand(100, 400), Math.sin(a) * rand(200, 600));
        this.cloud(p, this.tmp2, rand(2.0, 3.0), rand(200, 300), rand(700, 1000), 0.03, 0.08, 0.045, 0.7, 70, 1.2);
      }
    }
    // burning eyes
    if (this.u.uFade.value < 0.6 && this.root.position.y > -3000) {
      const n = this.rate('eyes', 120, dt);
      s.set({ life: 0.32, size0: 70, size1: 12, c0: 0xf0fff0, c1: 0x22c55e, shape: PS.glow, alpha: 0.9, gravity: 700, drag: 1, stretch: 0, turb: 10, delay: 0, gain: 2.4 });
      for (let i = 0; i < n; i++) {
        const e = this.tmp.set(i % 2 ? 0.34 : -0.34, 0.05, 0.86);
        this.skull.localToWorld(e);
        this.add.emit(s, e.x, e.y, e.z, rand(-40, 40), rand(100, 260), rand(-40, 40));
      }
    }
    // the blade's edge sheds sparks once it's charged
    if (this.u.uSlash.value > 0.3 && this.u.uFade.value < 0.5) {
      const n = this.rate('bladeSparks', 90 * this.u.uSlash.value, dt);
      if (n > 0) {
        this.scythe.updateWorldMatrix(true, false);
        s.set({ life: 0.6, size0: 16, size1: 3, c0: 0xffffff, c1: 0x4ade80, shape: PS.ember, alpha: 1, gravity: -500, drag: 0.6, stretch: 0, turb: 40, delay: 0, gain: 2.3 });
        for (let i = 0; i < n; i++) {
          const b = BLADE_SAMPLES[Math.floor(Math.random() * BLADE_SAMPLES.length)];
          const w = this.tmp.copy(b).applyMatrix4(this.scythe.matrixWorld);
          this.add.emit(s, w.x, w.y, w.z, rand(-200, 200), rand(-100, 300), rand(-200, 200));
        }
      }
    }
    // burning away into ash and embers
    const fade = this.u.uFade.value;
    if (fade > 0.01 && fade < 0.99) {
      const n = this.rate('ash', 1400 * (1 - Math.abs(fade - 0.5)), dt);
      const hBurn = this.root.position.y + ((fade * 1.45 - 0.15 - 0.25) / 0.8) * 4600;
      for (let i = 0; i < n; i++) {
        const y = THREE.MathUtils.clamp(hBurn + rand(-300, 300), 0, 3400 * SCALE + this.root.position.y);
        const a = rand(0, 6.28);
        const r = (y - this.root.position.y < 2400 * SCALE ? rand(300, 800) : rand(80, 420)) * SCALE;
        const p = toWorld(fr, Math.cos(a) * r, y, REAPER_D + Math.sin(a) * r * 0.8, this.tmp);
        if (i % 3 === 0) {
          s.set({ life: rand(1.6, 2.6), size0: rand(18, 34), size1: 6, c0: 0x161b16, c1: 0x0a0d0a, shape: PS.smoke, alpha: 0.9, gravity: 260, drag: 0.9, stretch: 0, turb: 120, delay: 0 });
          this.alpha.emit(s, p.x, p.y, p.z, rand(-200, 200), rand(300, 700), rand(-200, 200));
        } else {
          s.set({ life: rand(0.8, 1.6), size0: rand(14, 26), size1: 4, c0: 0xf7fee7, c1: 0x22c55e, shape: PS.ember, alpha: 1, gravity: 420, drag: 0.8, stretch: 0, turb: 90, delay: 0, gain: 2.3 });
          this.add.emit(s, p.x, p.y, p.z, rand(-250, 250), rand(400, 1000), rand(-250, 250));
        }
      }
    }
  }

  private updateTrail(t: number): void {
    const sw = t > 1.12 && t < SLAM_T + 0.08;
    if (sw) {
      this.scythe.updateWorldMatrix(true, false);
      const m = this.scythe.matrixWorld;
      this.trailHist.unshift({
        root: new THREE.Vector3(500, 1950, 0).applyMatrix4(m),
        tip: new THREE.Vector3(1950, 1440, 0).applyMatrix4(m),
        t,
      });
      if (this.trailHist.length > 40) this.trailHist.length = 40;
    }
    const h = this.trailHist;
    if (h.length < 2) {
      this.trail.visible = false;
      return;
    }
    this.trail.visible = true;
    const n = this.trailAge.length / 2;
    for (let i = 0; i < n; i++) {
      const e = h[Math.min(i, h.length - 1)];
      const o = i * 6;
      this.trailPos[o] = e.root.x;
      this.trailPos[o + 1] = e.root.y;
      this.trailPos[o + 2] = e.root.z;
      this.trailPos[o + 3] = e.tip.x;
      this.trailPos[o + 4] = e.tip.y;
      this.trailPos[o + 5] = e.tip.z;
      const age = i < h.length ? t - e.t : 99;
      this.trailAge[i * 2] = age;
      this.trailAge[i * 2 + 1] = age;
    }
    const g = this.trail.geometry;
    (g.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (g.getAttribute('aAge') as THREE.BufferAttribute).needsUpdate = true;
    this.trailMat.uniforms.uAmt.value = 1 - smooth(1.9, 2.4, t);
  }

  private gashPoint(along: number, out: THREE.Vector3): THREE.Vector3 {
    const jag = 90 * Math.sin(along * 0.0021) + 40 * Math.sin(along * 0.0067 + 1.3) + 18 * Math.sin(along * 0.019);
    out.copy(this.impact).addScaledVector(this.gashDir, along);
    out.x += -this.gashDir.z * jag;
    out.z += this.gashDir.x * jag;
    out.y = 10;
    return out;
  }

  /** the travelling front of the gash: rock and green fire thrown up as the ground splits */
  private gashFront(_wp: THREE.Vector3, dt: number): void {
    const s = this.spec;
    const gl = this.gashLen(this.t);
    const n = this.rate('front', 900, dt);
    for (let i = 0; i < n; i++) {
      const p = this.gashPoint(Math.max(0, gl - rand(0, 250)), this.tmp);
      if (i % 3 === 0) {
        s.set({ life: rand(0.9, 1.4), size0: rand(24, 44), size1: 12, c0: 0x232a1f, c1: 0x0c100a, shape: PS.smoke, alpha: 1, gravity: -2600, drag: 0.4, stretch: 0, turb: 0, delay: 0 });
        this.alpha.emit(s, p.x, p.y, p.z, rand(-500, 500), rand(900, 2200), rand(-500, 500));
      } else {
        s.set({ life: rand(0.5, 0.9), size0: rand(120, 220), size1: 30, c0: 0xf0ffd8, c1: 0x15803d, shape: PS.glow, alpha: 0.9, gravity: 600, drag: 1.5, stretch: 0, turb: 30, delay: 0, gain: 2.2 });
        this.add.emit(s, p.x, p.y, p.z, rand(-200, 200), rand(700, 1700), rand(-200, 200));
      }
    }
    if (this.rate('frontCloud', 16, dt) > 0) {
      const p = this.gashPoint(gl, this.tmp3);
      this.tmp2.set(rand(-300, 300), rand(200, 500), rand(-300, 300));
      this.cloud(p, this.tmp2, rand(2, 3), rand(200, 280), rand(700, 1000), 0.04, 0.09, 0.05, 0.65, 60, 1.3);
    }
  }

  /** lingering green fire along the whole open gash */
  private gashFire(t: number, dt: number): void {
    const gl = this.gashLen(t);
    if (gl < 50) return;
    const heat = 1 - smooth(4.4, 6.0, t);
    if (heat <= 0) return;
    const s = this.spec;
    const n = this.rate('gashFire', 520 * heat, dt);
    for (let i = 0; i < n; i++) {
      const p = this.gashPoint(rand(0, gl), this.tmp);
      p.x += rand(-90, 90);
      p.z += rand(-90, 90);
      if (i % 4 === 0) {
        s.set({ life: rand(0.8, 1.5), size0: rand(10, 18), size1: 3, c0: 0xf7fee7, c1: 0x4ade80, shape: PS.ember, alpha: 1, gravity: 500, drag: 0.7, stretch: 0, turb: 70, delay: 0, gain: 2.3 });
        this.add.emit(s, p.x, p.y, p.z, rand(-120, 120), rand(500, 1200), rand(-120, 120));
      } else {
        s.set({ life: rand(0.45, 0.8), size0: rand(90, 170), size1: 24, c0: 0xdcffc4, c1: 0x166534, shape: PS.glow, alpha: 0.75, gravity: 700, drag: 1.8, stretch: 0, turb: 25, delay: 0, gain: 1.9 });
        this.add.emit(s, p.x, p.y, p.z, rand(-60, 60), rand(300, 800), rand(-60, 60));
      }
    }
  }

  clear(): void {
    this.t = -1;
    this.group.visible = false;
    this.shocks.clear();
    for (const b of this.bolts) b.hide();
    this.trail.visible = false;
    this.waveGroup.visible = false;
    this.root.visible = false;
    this.bats.visible = false;
    for (const s of this.stones) s.visible = false;
    for (const f of this.fogs) f.mesh.visible = false;
    this.floor.visible = false;
    this.moon.visible = false;
  }
}
