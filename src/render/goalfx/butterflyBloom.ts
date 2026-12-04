import * as THREE from 'three';
import {
  GoalFx, GoalFxFrame, StadiumFx, GpuParticles, ParticleSpec, PS, Shocks, Ribbon, NOISE_GLSL, FRAG_TAIL,
  LENS, smooth, clamp01, rand, toWorld, easeOut,
} from './kit';
import type { CloudFn } from './tidalSplash';

/**
 * "Butterfly Bloom" (original design): the net bursts in a puff of petals and glowing roots race
 * out of the goal, branching across the whole pitch and climbing the side walls. Flowers pop open
 * all along them, vines spiral up round the goal and a colossal flower unfurls in the goal mouth.
 * When it opens, a swarm of hundreds of patterned, iridescent butterflies pours out and spirals
 * up into the stadium while auroras ripple across the sky, petals rain down and pollen sparkles
 * everywhere. Then the flowers fold away and the roots fade back into the turf.
 */

const MAX_ROOT_PTS = 9000;
const GIANT_OPEN = 0.45;
const SWARM_T = 1.6;

// ---------- shaders ----------

const ROOT_VERT = /* glsl */ `
  attribute float aArrive;
  attribute float aAcross;
  attribute float aDist;
  attribute float aSeed;
  varying float vArrive;
  varying float vAcross;
  varying float vDist;
  varying float vSeed;
  void main() {
    vArrive = aArrive;
    vAcross = aAcross;
    vDist = aDist;
    vSeed = aSeed;
    gl_Position = projectionMatrix * viewMatrix * vec4(position, 1.0);
  }
`;

const ROOT_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uFade;
  varying float vArrive;
  varying float vAcross;
  varying float vDist;
  varying float vSeed;
  void main() {
    float age = uTime - vArrive;
    if (age < 0.0) discard;
    float x = vAcross * 2.0 - 1.0;
    float ax = abs(x);
    float body = 1.0 - smoothstep(0.7, 1.0, ax);
    if (body < 0.01) discard;
    float round = sqrt(max(1.0 - x * x, 0.0));
    float fib = 0.55 + 0.45 * sin(vDist * 0.09 + x * 7.0 + vSeed * 31.0) * sin(vDist * 0.023 + vSeed * 7.0);
    vec3 bark = mix(vec3(0.02, 0.1, 0.035), vec3(0.1, 0.42, 0.12), fib) * (0.35 + 0.8 * round);
    // knobbly bark rings
    bark *= 0.75 + 0.25 * smoothstep(0.3, 0.7, sin(vDist * 0.06 + vSeed * 9.0));
    float vein = exp(-x * x * 40.0);
    vec3 veinCol = mix(vec3(1.0, 0.78, 0.25), vec3(1.0, 0.4, 0.8), step(0.6, fract(vSeed * 3.7))) * 2.2;
    float pulse = pow(0.5 + 0.5 * sin(vDist * 0.012 - uTime * 9.0), 6.0);
    float tip = exp(-age * 6.0);
    vec3 col = bark + veinCol * vein * (0.25 + 1.1 * pulse) + vec3(0.75, 1.0, 0.55) * tip * 2.4 * vein;
    // the leading edge of a growing root flares bright
    col += vec3(1.0, 0.95, 0.7) * smoothstep(0.06, 0.0, age) * 2.0 * body;
    gl_FragColor = vec4(col, body * uFade);
    ${FRAG_TAIL}
  }
`;

const FLOWER_VERT = /* glsl */ `
  attribute vec4 aPU;    // u across, v along, petal angle, 1 = centre
  attribute vec4 aRing;  // length, width, open tilt, closed tilt
  attribute vec4 iP;     // position, birth
  attribute vec4 iN;     // facing, size
  attribute vec4 iC;     // tint, seed
  uniform float uTime;
  uniform float uWither;
  varying vec2 vUV;
  varying vec3 vTint;
  varying float vCenter;
  varying float vSeed;
  varying float vA;
  varying vec3 vN;
  varying vec3 vW;
  void main() {
    float age = uTime - iP.w;
    if (age < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vA = 0.0; return; }
    float open = smoothstep(0.0, 0.75, age);
    open += sin(clamp(age, 0.0, 1.4) * 9.0) * exp(-age * 4.0) * 0.12;
    open *= 1.0 - uWither * 0.7;
    float pop = smoothstep(0.0, 0.22, age) * (1.0 + 0.3 * sin(min(age, 0.9) * 14.0) * exp(-age * 6.0));
    pop *= 1.0 - smoothstep(0.35, 1.0, uWither);
    vec3 up = normalize(iN.xyz);
    vec3 ref = abs(up.y) > 0.9 ? vec3(1.0, 0.0, 0.0) : vec3(0.0, 1.0, 0.0);
    vec3 ax = normalize(cross(ref, up));
    vec3 az = cross(up, ax);
    float spin = iC.w * 6.2831853 + age * 0.15;
    vec3 lp;
    vec3 ln;
    if (aPU.w > 0.5) {
      float r = aPU.y * 0.2;
      float ang = aPU.x * 3.14159265 + spin;
      lp = vec3(cos(ang) * r, 0.07 * (1.0 - aPU.y * aPU.y) * open + 0.02, sin(ang) * r);
      ln = vec3(0.0, 1.0, 0.0);
    } else {
      float phi = aPU.z + spin;
      float th = mix(aRing.w, aRing.z, open) + aPU.y * aPU.y * 0.55 * open;
      vec3 radial = vec3(cos(phi), 0.0, sin(phi));
      vec3 side = vec3(-sin(phi), 0.0, cos(phi));
      vec3 along = radial * sin(th) + vec3(0.0, cos(th), 0.0);
      vec3 inner = vec3(0.0, sin(th), 0.0) - radial * cos(th);
      float w = aRing.y * pow(max(sin(3.14159265 * pow(aPU.y, 0.75)), 0.0), 0.85);
      lp = along * aPU.y * aRing.x + side * aPU.x * w + inner * (aPU.x * aPU.x) * w * 0.35 + radial * 0.04;
      // a gentle flutter in the breeze
      lp += inner * sin(uTime * 3.0 + phi * 2.0 + iC.w * 20.0) * 0.03 * aPU.y;
      ln = inner;
    }
    lp *= iN.w * pop;
    vec3 wp = iP.xyz + ax * lp.x + up * lp.y + az * lp.z;
    vN = normalize(ax * ln.x + up * ln.y + az * ln.z);
    vW = wp;
    vUV = aPU.xy;
    vTint = iC.rgb;
    vCenter = aPU.w;
    vSeed = iC.w;
    vA = pop;
    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  }
`;

const FLOWER_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec2 vUV;
  varying vec3 vTint;
  varying float vCenter;
  varying float vSeed;
  varying float vA;
  varying vec3 vN;
  varying vec3 vW;
  float h21(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
  void main() {
    if (vA <= 0.001) discard;
    vec3 v = normalize(cameraPosition - vW);
    float nv = abs(dot(normalize(vN), v));
    vec3 col;
    if (vCenter > 0.5) {
      float r = vUV.y;
      vec2 cell = vec2(floor((vUV.x * 0.5 + 0.5) * 22.0), floor(r * 6.0));
      float dots = step(0.55, h21(cell + vSeed * 13.0));
      col = mix(vec3(1.0, 0.62, 0.16), vec3(1.0, 0.9, 0.45), r) * 1.5 + vec3(1.0, 0.95, 0.7) * dots * 1.2 * (0.6 + 0.4 * sin(uTime * 8.0 + cell.x));
    } else {
      float u = vUV.x;
      float t = vUV.y;
      // heart-notched tip
      if (t > 0.88 && abs(u) < (t - 0.88) * 1.6) discard;
      vec3 throat = vec3(1.0, 0.97, 0.9);
      col = mix(throat, vTint, smoothstep(0.04, 0.55, t));
      col = mix(col, vTint * vec3(0.6, 0.5, 0.75), smoothstep(0.7, 1.0, abs(u)) * 0.55);
      float vein = exp(-pow(u * 10.0, 2.0)) * 0.35 + (1.0 - smoothstep(0.0, 0.06, abs(fract(u * 2.5 + t * 0.4) - 0.5))) * 0.12;
      col *= 1.0 - vein * 0.35;
      col += vec3(1.0, 0.85, 0.95) * pow(1.0 - t, 5.0) * 0.7;
      // petals glow with light shining through them
      col *= 1.15 + 0.35 * (1.0 - nv);
      col += vTint * pow(1.0 - nv, 3.0) * 0.6;
      float glitter = step(0.985, h21(floor(vUV * vec2(24.0, 30.0)) + floor(uTime * 6.0) + vSeed * 50.0));
      col += vec3(1.0) * glitter * 1.5;
    }
    gl_FragColor = vec4(col, 1.0);
    ${FRAG_TAIL}
  }
`;

const BUTTERFLY_VERT = /* glsl */ `
  attribute vec3 aWing;   // side, x outward, z forward
  attribute vec4 bP;      // start xyz, birth
  attribute vec4 bV;      // velocity xyz, phase
  attribute vec4 bW;      // wander amp, wander freq, size, life
  attribute vec4 bC1;     // inner colour, seed
  attribute vec4 bC2;     // outer colour, tail
  uniform float uTime;
  uniform float uFade;
  varying vec3 vWing;
  varying vec3 vC1;
  varying vec3 vC2;
  varying float vSeed;
  varying float vTail;
  varying float vA;
  varying vec3 vN;
  varying vec3 vW;
  void main() {
    float age = uTime - bP.w;
    if (age < 0.0 || age > bW.w) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vA = 0.0; return; }
    float A = bW.x;
    float w = bW.y;
    float ph = bV.w;
    float k = 1.3;
    float e = exp(-k * age);
    vec3 wan = A * (vec3(sin(age * w + ph), 0.6 * sin(age * w * 1.6 + ph * 2.0), cos(age * w * 0.8 + ph)) - vec3(sin(ph), 0.6 * sin(ph * 2.0), cos(ph)));
    vec3 p = bP.xyz + bV.xyz * (1.0 - e) / k + vec3(0.0, 170.0 * age, 0.0) + wan;
    vec3 dv = bV.xyz * e + vec3(0.0, 170.0, 0.0) + A * w * vec3(cos(age * w + ph), 0.96 * cos(age * w * 1.6 + ph * 2.0), -0.8 * sin(age * w * 0.8 + ph));
    vec3 fwd = normalize(vec3(dv.x, dv.y * 0.35, dv.z) + vec3(0.0, 0.0, 0.001));
    vec3 right = normalize(cross(vec3(0.0, 1.0, 0.0), fwd) + vec3(0.001, 0.0, 0.0));
    vec3 up = cross(fwd, right);
    float fl = age * (13.0 + 7.0 * bC1.w) + ph * 3.0;
    float a = 0.12 + 1.15 * (0.5 + 0.5 * sin(fl));
    float s = aWing.x;
    vec3 lp = vec3(s * aWing.y * cos(a), aWing.y * sin(a), aWing.z);
    float grow = smoothstep(0.0, 0.25, age) * (1.0 - smoothstep(bW.w - 0.6, bW.w, age)) * uFade;
    lp *= bW.z * grow;
    vec3 wp = p + right * lp.x + up * lp.y + fwd * lp.z;
    vN = normalize(right * (-s * sin(a)) + up * cos(a));
    vW = wp;
    vWing = aWing;
    vC1 = bC1.rgb;
    vC2 = bC2.rgb;
    vSeed = bC1.w;
    vTail = bC2.w;
    vA = grow;
    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  }
`;

const BUTTERFLY_FRAG = /* glsl */ `
  uniform float uTime;
  varying vec3 vWing;
  varying vec3 vC1;
  varying vec3 vC2;
  varying float vSeed;
  varying float vTail;
  varying float vA;
  varying vec3 vN;
  varying vec3 vW;
  float ell(vec2 p, vec2 c, vec2 r, float rot) {
    vec2 d = p - c;
    float cs = cos(rot);
    float sn = sin(rot);
    d = vec2(cs * d.x + sn * d.y, -sn * d.x + cs * d.y);
    return length(d / r);
  }
  void main() {
    if (vA <= 0.0) discard;
    vec2 p = vec2(vWing.y, vWing.z);
    float fore = ell(p, vec2(0.47, 0.3), vec2(0.53, 0.27), 0.5);
    float hind = ell(p, vec2(0.32, -0.3), vec2(0.36, 0.42), -0.4);
    float tail = vTail > 0.5 ? ell(p, vec2(0.38, -0.78), vec2(0.055, 0.17), 0.25) : 9.0;
    float d = min(min(fore, hind), tail);
    float body = step(p.x, 0.045) * step(abs(p.y + 0.05), 0.55);
    if (d > 1.0 && body < 0.5) discard;
    vec3 col;
    if (body > 0.5 && d > 0.85) {
      col = vec3(0.05, 0.04, 0.05) + vec3(0.25, 0.2, 0.3) * smoothstep(0.045, 0.0, p.x);
    } else {
      float r = length(p);
      col = mix(vC1, vC2, smoothstep(0.15, 0.85, r));
      // veins fanning out from the body
      float ang = atan(p.y, p.x);
      float veins = smoothstep(0.93, 1.0, cos(ang * 13.0 + vSeed * 4.0)) * smoothstep(0.08, 0.3, r);
      col *= 1.0 - veins * 0.55;
      // dark border with a row of pale spots
      float edge = smoothstep(0.74, 0.9, d);
      col = mix(col, vec3(0.02, 0.015, 0.03), edge * 0.9);
      float spots = smoothstep(0.035, 0.0, abs(fract(ang * 3.2 + vSeed) - 0.5) * 0.25 + abs(d - 0.86) * 0.3 - 0.02);
      col += vec3(1.0, 0.97, 0.9) * spots * edge;
      // eye spot on the hind wing
      float e = length(p - vec2(0.36, -0.38)) / 0.1;
      col = mix(col, vec3(0.02), smoothstep(1.0, 0.9, e) * (1.0 - smoothstep(0.75, 0.65, e)));
      col = mix(col, vec3(1.0, 0.8, 0.25), smoothstep(0.75, 0.65, e) * (1.0 - smoothstep(0.45, 0.35, e)));
      col = mix(col, vec3(0.25, 0.55, 1.0) * 1.4, smoothstep(0.45, 0.35, e));
      // iridescent sheen that shifts with the angle
      vec3 v = normalize(cameraPosition - vW);
      float nv = abs(dot(normalize(vN), v));
      vec3 irid = 0.5 + 0.5 * cos(6.2831 * (nv * 1.3 + vSeed + vec3(0.0, 0.33, 0.67)));
      col = mix(col, col * 0.6 + irid * 0.55, 0.35 * (1.0 - edge));
      col *= 1.45;
      col += vC2 * pow(1.0 - nv, 2.0) * 0.5;
    }
    gl_FragColor = vec4(col, 1.0);
    ${FRAG_TAIL}
  }
`;

const AURORA_VERT = /* glsl */ `
  attribute float aU;
  attribute float aV;
  uniform float uTime;
  varying float vU;
  varying float vV;
  void main() {
    vU = aU;
    vV = aV;
    vec3 p = position;
    p.x += sin(aU * 12.0 + uTime * 0.8) * 260.0 * aV;
    p.z += cos(aU * 9.0 + uTime * 0.6) * 260.0 * aV;
    gl_Position = projectionMatrix * viewMatrix * vec4(p, 1.0);
  }
`;

const AURORA_FRAG = /* glsl */ `
  uniform float uTime;
  uniform float uAmt;
  uniform float uSeed;
  varying float vU;
  varying float vV;
  ${NOISE_GLSL}
  void main() {
    float rays = gfxFbm(vec3(vU * 46.0, uTime * 0.5, uSeed));
    rays = pow(rays, 2.0) * 2.6;
    float vert = smoothstep(0.0, 0.12, vV) * pow(1.0 - vV, 1.4);
    vec3 col = mix(vec3(0.2, 1.0, 0.7), vec3(1.0, 0.42, 0.85), smoothstep(0.15, 0.6, vV));
    col = mix(col, vec3(0.6, 0.4, 1.0), smoothstep(0.6, 1.0, vV));
    float ends = smoothstep(0.0, 0.12, vU) * (1.0 - smoothstep(0.88, 1.0, vU));
    gl_FragColor = vec4(col * rays * vert * ends * uAmt * 1.5, 1.0);
  }
`;

const BURST_VERT = /* glsl */ `
  uniform vec3 uCenter;
  uniform float uSize;
  varying vec2 vUv;
  void main() {
    vUv = position.xy * 2.0;
    vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
    vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
    vec3 wp = uCenter + (right * position.x + up * position.y) * uSize * 2.0;
    gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
  }
`;

const BURST_FRAG = /* glsl */ `
  uniform float uAmt;
  uniform float uTime;
  varying vec2 vUv;
  ${NOISE_GLSL}
  void main() {
    float r = length(vUv);
    float ang = atan(vUv.y, vUv.x);
    vec2 cs = vec2(cos(ang), sin(ang));
    float rays = pow(gfxNoise(vec3(cs * 3.5, uTime * 0.6)), 3.0) * 2.2 + pow(0.5 + 0.5 * sin(ang * 22.0 + uTime * 0.7), 10.0) * 0.6;
    float fall = exp(-r * 2.6) * (1.0 - smoothstep(0.7, 1.0, r));
    vec3 col = vec3(1.0, 0.86, 0.95) * rays * fall + vec3(1.0, 0.95, 0.85) * exp(-r * 11.0) * 2.2;
    gl_FragColor = vec4(col * uAmt, 1.0);
  }
`;

const VINE_VERT = /* glsl */ `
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

const VINE_FRAG = /* glsl */ `
  uniform float uFade;
  uniform float uTime;
  varying float vA;
  varying float vS;
  void main() {
    float x = vS * 2.0 - 1.0;
    float ax = abs(x);
    float body = 1.0 - smoothstep(0.7, 1.0, ax);
    float round = sqrt(max(1.0 - x * x, 0.0));
    vec3 col = mix(vec3(0.04, 0.22, 0.07), vec3(0.25, 0.85, 0.3), round);
    col += vec3(1.0, 0.82, 0.42) * exp(-x * x * 22.0) * (0.8 + 0.8 * pow(0.5 + 0.5 * sin(vA * 40.0 - uTime * 9.0), 4.0));
    col += vec3(1.0, 0.85, 0.95) * exp(-vA * vA * 900.0) * 3.0;
    gl_FragColor = vec4(col, body * uFade);
    ${FRAG_TAIL}
  }
`;

// ---------- geometry ----------

interface RingDef { n: number; len: number; width: number; open: number; closed: number; off: number }

function buildFlowerGeo(rings: RingDef[], gu: number, gv: number): THREE.InstancedBufferGeometry {
  const pu: number[] = [];
  const ring: number[] = [];
  const idx: number[] = [];
  let base = 0;
  for (const r of rings) {
    for (let k = 0; k < r.n; k++) {
      const phi = ((k + r.off) / r.n) * Math.PI * 2;
      for (let j = 0; j <= gv; j++) {
        for (let i = 0; i <= gu; i++) {
          pu.push((i / gu) * 2 - 1, j / gv, phi, 0);
          ring.push(r.len, r.width, r.open, r.closed);
        }
      }
      for (let j = 0; j < gv; j++) {
        for (let i = 0; i < gu; i++) {
          const a = base + j * (gu + 1) + i;
          const c = a + gu + 1;
          idx.push(a, c, a + 1, a + 1, c, c + 1);
        }
      }
      base += (gu + 1) * (gv + 1);
    }
  }
  const cs = 18;
  const cr = 3;
  for (let j = 0; j <= cr; j++) {
    for (let i = 0; i <= cs; i++) {
      pu.push((i / cs) * 2 - 1, j / cr, 0, 1);
      ring.push(0, 0, 0, 0);
    }
  }
  for (let j = 0; j < cr; j++) {
    for (let i = 0; i < cs; i++) {
      const a = base + j * (cs + 1) + i;
      const c = a + cs + 1;
      idx.push(a, c, a + 1, a + 1, c, c + 1);
    }
  }
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array((pu.length / 4) * 3), 3));
  g.setAttribute('aPU', new THREE.Float32BufferAttribute(pu, 4));
  g.setAttribute('aRing', new THREE.Float32BufferAttribute(ring, 4));
  g.setIndex(idx);
  return g;
}

function buildButterflyGeo(): { pos: number[]; wing: number[]; idx: number[] } {
  const pos: number[] = [];
  const wing: number[] = [];
  const idx: number[] = [];
  let b = 0;
  for (const s of [-1, 1]) {
    const G = 3;
    for (let j = 0; j <= G; j++) {
      for (let i = 0; i <= G; i++) {
        const x = i / G;
        const z = -0.98 + (j / G) * 1.84;
        pos.push(s * x, 0, z);
        wing.push(s, x, z);
      }
    }
    for (let j = 0; j < G; j++) {
      for (let i = 0; i < G; i++) {
        const a = b + j * (G + 1) + i;
        const c = a + G + 1;
        idx.push(a, c, a + 1, a + 1, c, c + 1);
      }
    }
    b += (G + 1) * (G + 1);
  }
  return { pos, wing, idx };
}

const FLOWER_TINTS = [0xff73bf, 0xf24ee6, 0xb38cff, 0xffcc4d, 0xfff0ff, 0xff8a73, 0x80c0ff, 0xff4f8b];
const WING_PALETTES: Array<[number, number]> = [
  [0x3aa0ff, 0x0a2fe6], // deep blue
  [0xff9a1a, 0xe0450a], // orange
  [0xff85cc, 0xe0308f], // pink
  [0xb98cff, 0x5a1fd1], // violet
  [0xffe066, 0xff9a1a], // gold
  [0x5cffa8, 0x0a9e6e], // emerald
  [0xe6f6ff, 0x7fd0ff], // glassy white
  [0x7af0ff, 0xd65cff], // cyan to magenta
];

interface Strand {
  pos: THREE.Vector3[];
  nrm: THREE.Vector3[];
  arrive: number[];
  dist: number[];
  w0: number;
  seed: number;
}

// ---------- the effect ----------

export class ButterflyBloom implements GoalFx {
  public readonly group = new THREE.Group();
  private t = -1;
  private fr!: GoalFxFrame;
  private readonly spec = new ParticleSpec();
  private readonly shocks = new Shocks();
  private readonly tmp = new THREE.Vector3();
  private readonly tmp2 = new THREE.Vector3();
  private readonly tmp3 = new THREE.Vector3();
  private readonly accs: Record<string, number> = {};

  private readonly rootMesh: THREE.Mesh;
  private readonly rootMat: THREE.ShaderMaterial;
  private readonly rootGeo: THREE.BufferGeometry;
  private readonly flowers: THREE.Mesh;
  private readonly flowerMat: THREE.ShaderMaterial;
  private readonly fP: Float32Array;
  private readonly fN: Float32Array;
  private readonly fC: Float32Array;
  private flowerCount = 0;
  private readonly giant: THREE.Mesh;
  private readonly giantMat: THREE.ShaderMaterial;
  private readonly bflies: THREE.Mesh;
  private readonly bflyMat: THREE.ShaderMaterial;
  private readonly bP: Float32Array;
  private readonly bV: Float32Array;
  private readonly bW: Float32Array;
  private readonly bC1: Float32Array;
  private readonly bC2: Float32Array;
  private readonly auroras: Array<{ mesh: THREE.Mesh; mat: THREE.ShaderMaterial }> = [];
  private readonly burst: THREE.Mesh;
  private readonly burstMat: THREE.ShaderMaterial;
  private readonly vines: Array<{ rib: Ribbon; base: THREE.Vector3; a0: number; r0: number; h: number; t0: number; turns: number }> = [];
  private readonly vineMat: THREE.ShaderMaterial;
  private readonly vinePts = Array.from({ length: 48 }, () => new THREE.Vector3());
  private readonly flowerSpots: Array<{ p: THREE.Vector3; t: number }> = [];
  private readonly giantPos = new THREE.Vector3();
  private readonly giantUp = new THREE.Vector3();
  private bloomed = false;
  private swarmed = false;

  constructor(private readonly add: GpuParticles, private readonly alpha: GpuParticles, private readonly cloud: CloudFn) {
    this.group.name = 'butterfly-bloom';
    this.group.visible = false;
    this.group.add(this.shocks.group);

    // ----- roots -----
    this.rootGeo = new THREE.BufferGeometry();
    const V = MAX_ROOT_PTS * 2;
    this.rootGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(V * 3), 3));
    this.rootGeo.setAttribute('aArrive', new THREE.BufferAttribute(new Float32Array(V), 1));
    this.rootGeo.setAttribute('aAcross', new THREE.BufferAttribute(new Float32Array(V), 1));
    this.rootGeo.setAttribute('aDist', new THREE.BufferAttribute(new Float32Array(V), 1));
    this.rootGeo.setAttribute('aSeed', new THREE.BufferAttribute(new Float32Array(V), 1));
    this.rootGeo.setIndex(new THREE.BufferAttribute(new Uint32Array(MAX_ROOT_PTS * 6), 1));
    this.rootMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uFade: { value: 1 } },
      vertexShader: ROOT_VERT,
      fragmentShader: ROOT_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -3,
      polygonOffsetUnits: -3,
      fog: false,
    });
    this.rootMesh = new THREE.Mesh(this.rootGeo, this.rootMat);
    this.rootMesh.frustumCulled = false;
    this.rootMesh.renderOrder = 2;
    this.group.add(this.rootMesh);

    // ----- flowers -----
    const NF = 360;
    const fg = buildFlowerGeo([
      { n: 6, len: 1.0, width: 0.42, open: 1.3, closed: 0.12, off: 0 },
      { n: 6, len: 0.72, width: 0.34, open: 0.85, closed: 0.06, off: 0.5 },
    ], 4, 7);
    this.fP = new Float32Array(NF * 4);
    this.fN = new Float32Array(NF * 4);
    this.fC = new Float32Array(NF * 4);
    fg.setAttribute('iP', new THREE.InstancedBufferAttribute(this.fP, 4));
    fg.setAttribute('iN', new THREE.InstancedBufferAttribute(this.fN, 4));
    fg.setAttribute('iC', new THREE.InstancedBufferAttribute(this.fC, 4));
    fg.instanceCount = 0;
    const flowerMat = () => new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uWither: { value: 0 } },
      vertexShader: FLOWER_VERT,
      fragmentShader: FLOWER_FRAG,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.flowerMat = flowerMat();
    this.flowers = new THREE.Mesh(fg, this.flowerMat);
    this.flowers.frustumCulled = false;
    this.group.add(this.flowers);

    const gg = buildFlowerGeo([
      { n: 9, len: 0.62, width: 0.3, open: 0.7, closed: 0.04, off: 0 },
      { n: 13, len: 0.84, width: 0.3, open: 1.02, closed: 0.12, off: 0.37 },
      { n: 18, len: 1.0, width: 0.26, open: 1.38, closed: 0.26, off: 0.71 },
    ], 6, 12);
    gg.setAttribute('iP', new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
    gg.setAttribute('iN', new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
    gg.setAttribute('iC', new THREE.InstancedBufferAttribute(new Float32Array(4), 4));
    gg.instanceCount = 1;
    this.giantMat = flowerMat();
    this.giant = new THREE.Mesh(gg, this.giantMat);
    this.giant.frustumCulled = false;
    this.group.add(this.giant);

    // ----- butterflies -----
    const NB = 720;
    const bt = buildButterflyGeo();
    const bg = new THREE.InstancedBufferGeometry();
    bg.setAttribute('position', new THREE.Float32BufferAttribute(bt.pos, 3));
    bg.setAttribute('aWing', new THREE.Float32BufferAttribute(bt.wing, 3));
    bg.setIndex(bt.idx);
    this.bP = new Float32Array(NB * 4);
    this.bV = new Float32Array(NB * 4);
    this.bW = new Float32Array(NB * 4);
    this.bC1 = new Float32Array(NB * 4);
    this.bC2 = new Float32Array(NB * 4);
    bg.setAttribute('bP', new THREE.InstancedBufferAttribute(this.bP, 4));
    bg.setAttribute('bV', new THREE.InstancedBufferAttribute(this.bV, 4));
    bg.setAttribute('bW', new THREE.InstancedBufferAttribute(this.bW, 4));
    bg.setAttribute('bC1', new THREE.InstancedBufferAttribute(this.bC1, 4));
    bg.setAttribute('bC2', new THREE.InstancedBufferAttribute(this.bC2, 4));
    bg.instanceCount = NB;
    this.bflyMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 }, uFade: { value: 1 } },
      vertexShader: BUTTERFLY_VERT,
      fragmentShader: BUTTERFLY_FRAG,
      side: THREE.DoubleSide,
      fog: false,
    });
    this.bflies = new THREE.Mesh(bg, this.bflyMat);
    this.bflies.frustumCulled = false;
    this.group.add(this.bflies);

    // ----- auroras -----
    for (let c = 0; c < 3; c++) {
      const N = 90;
      const pos = new Float32Array((N + 1) * 2 * 3);
      const au = new Float32Array((N + 1) * 2);
      const av = new Float32Array((N + 1) * 2);
      const idx: number[] = [];
      for (let i = 0; i <= N; i++) {
        au[i * 2] = au[i * 2 + 1] = i / N;
        av[i * 2] = 0;
        av[i * 2 + 1] = 1;
        if (i < N) {
          const a = i * 2;
          idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
        }
      }
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
      g.setAttribute('aU', new THREE.BufferAttribute(au, 1));
      g.setAttribute('aV', new THREE.BufferAttribute(av, 1));
      g.setIndex(idx);
      const mat = new THREE.ShaderMaterial({
        uniforms: { uTime: { value: 0 }, uAmt: { value: 0 }, uSeed: { value: c * 7.3 } },
        vertexShader: AURORA_VERT,
        fragmentShader: AURORA_FRAG,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        fog: false,
      });
      const mesh = new THREE.Mesh(g, mat);
      mesh.frustumCulled = false;
      mesh.renderOrder = -1;
      this.group.add(mesh);
      this.auroras.push({ mesh, mat });
    }

    // ----- light burst from the giant bloom -----
    this.burstMat = new THREE.ShaderMaterial({
      uniforms: { uCenter: { value: new THREE.Vector3() }, uSize: { value: 1900 }, uAmt: { value: 0 }, uTime: { value: 0 } },
      vertexShader: BURST_VERT,
      fragmentShader: BURST_FRAG,
      transparent: true,
      depthWrite: false,
      blending: THREE.AdditiveBlending,
      fog: false,
    });
    this.burst = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), this.burstMat);
    this.burst.frustumCulled = false;
    this.burst.renderOrder = 8;
    this.group.add(this.burst);

    // ----- vines spiralling up round the goal -----
    this.vineMat = new THREE.ShaderMaterial({
      uniforms: { uFade: { value: 1 }, uTime: { value: 0 } },
      vertexShader: VINE_VERT,
      fragmentShader: VINE_FRAG,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      fog: false,
    });
    for (let i = 0; i < 8; i++) {
      const rib = new Ribbon(48, this.vineMat);
      rib.mesh.renderOrder = 6;
      rib.mesh.visible = false;
      this.group.add(rib.mesh);
      this.vines.push({ rib, base: new THREE.Vector3(), a0: 0, r0: 0, h: 0, t0: 0, turns: 0 });
    }
  }

  get active(): boolean {
    return this.t >= 0;
  }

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
    this.bloomed = false;
    this.swarmed = false;
    this.group.visible = true;
    for (const k of Object.keys(this.accs)) delete this.accs[k];

    toWorld(fr, 0, 430, 260, this.giantPos);
    this.giantUp.set(0, 0.62, 0.78 * fr.f).normalize();
    const gp = this.giant.geometry.getAttribute('iP') as THREE.InstancedBufferAttribute;
    const gn = this.giant.geometry.getAttribute('iN') as THREE.InstancedBufferAttribute;
    const gc = this.giant.geometry.getAttribute('iC') as THREE.InstancedBufferAttribute;
    gp.setXYZW(0, this.giantPos.x, this.giantPos.y, this.giantPos.z, GIANT_OPEN);
    gn.setXYZW(0, this.giantUp.x, this.giantUp.y, this.giantUp.z, 1250);
    gc.setXYZW(0, 1.0, 0.45, 0.78, 0.13);
    gp.needsUpdate = gn.needsUpdate = gc.needsUpdate = true;
    this.giant.visible = true;

    this.flowerSpots.length = 0;
    this.flowerCount = 0;
    this.growRoots();
    this.placeVines();
    this.writeFlowers();
    this.scheduleButterflies();
    this.placeAuroras();
    this.opening();
    this.scheduleAmbient();
    this.burstMat.uniforms.uCenter.value.copy(this.giantPos);
    this.burstMat.uniforms.uAmt.value = 0;
    this.burst.visible = true;
    for (const m of [this.flowerMat, this.giantMat]) {
      m.uniforms.uTime.value = 0;
      m.uniforms.uWither.value = 0;
    }
    this.flowers.visible = true;
    this.bflies.visible = true;
    this.rootMesh.visible = true;
  }

  // ---------- roots ----------

  private growRoots(): void {
    const fr = this.fr;
    const strands: Strand[] = [];
    let budget = MAX_ROOT_PTS;
    const STEP = 110;
    const R = 300;
    const hx = fr.hx;
    const wallTop = fr.wallH * 0.93;
    const local = new THREE.Vector3();
    const grow = (x: number, d: number, heading: number, len: number, t0: number, speed: number, w0: number, level: number) => {
      if (budget < 8 || strands.length > 260) return;
      const st: Strand = { pos: [], nrm: [], arrive: [], dist: [], w0, seed: Math.random() };
      strands.push(st);
      let h = heading;
      let y = 0;
      let wall = 0;
      let climb = 0;
      let dist = 0;
      const seed = st.seed * 50;
      const push = () => {
        let lx = x;
        let ly = y;
        const n = new THREE.Vector3(0, 1, 0);
        if (wall !== 0) {
          if (y < R) {
            const cx = hx - R;
            const ox = Math.sqrt(Math.max(0, R * R - (R - y) * (R - y)));
            lx = wall * (cx + ox - 4);
            n.set(-wall * ox, R - y, 0).normalize();
          } else {
            lx = wall * (hx - 6);
            n.set(-wall, 0, 0);
          }
          ly = y + n.y * 4;
        } else ly = 4 + level;
        const p = toWorld(fr, lx, ly, d, new THREE.Vector3());
        n.x *= fr.f;
        st.pos.push(p);
        st.nrm.push(n);
        st.dist.push(dist);
        st.arrive.push(t0 + (dist / speed) * (1 + (dist / len) * 0.35));
        budget--;
      };
      push();
      let k = 0;
      while (dist < len && budget > 2) {
        k++;
        if (wall === 0) {
          h += rand(-0.2, 0.2) + 0.12 * Math.sin(dist * 0.002 + seed);
          x += Math.sin(h) * STEP;
          d += Math.cos(h) * STEP;
          if (d < 40) {
            d = 40;
            h = Math.PI - h;
          }
          if (d > fr.hz * 2 - 80) break;
          if (Math.abs(x) > hx - R) {
            wall = Math.sign(x);
            x = wall * (hx - R);
            climb = Math.cos(h) * rand(0.4, 0.9);
          }
        } else {
          climb = THREE.MathUtils.clamp(climb + rand(-0.25, 0.25), -1.1, 1.1);
          y += Math.cos(climb) * STEP;
          d += Math.sin(climb) * STEP;
          if (y > wallTop || d < 40 || d > fr.hz * 2 - 80) break;
        }
        dist += STEP;
        push();
        // branch off, more often near the goal
        if (level < 2 && k % 5 === 0 && Math.random() < (level === 0 ? 0.75 : 0.5)) {
          const side = Math.random() < 0.5 ? -1 : 1;
          const at = st.arrive[st.arrive.length - 1];
          if (wall === 0) grow(x, d, h + side * rand(0.5, 1.15), len * (level === 0 ? 0.3 : 0.4) * rand(0.6, 1.2), at, speed * 0.8, w0 * 0.58, level + 1);
        }
        // flowers along the way
        if ((level < 2 && k % 7 === 3) || (level === 2 && k % 4 === 2)) {
          this.flowerSpots.push({ p: st.pos[st.pos.length - 1].clone(), t: st.arrive[st.arrive.length - 1] + rand(0.05, 0.2) });
          this.flowerNormals.push(st.nrm[st.nrm.length - 1].clone());
        }
      }
      if (st.pos.length > 1) {
        this.flowerSpots.push({ p: st.pos[st.pos.length - 1].clone(), t: st.arrive[st.arrive.length - 1] + 0.05 });
        this.flowerNormals.push(st.nrm[st.nrm.length - 1].clone());
      }
      local.set(0, 0, 0);
    };
    this.flowerNormals.length = 0;
    const P = 18;
    for (let i = 0; i < P; i++) {
      const a = -1.45 + (i / (P - 1)) * 2.9 + rand(-0.06, 0.06);
      grow(rand(-700, 700), 60, a, rand(5200, 9500), 0.04 + rand(0, 0.12), rand(5200, 6400), rand(60, 85), 0);
    }
    this.writeRoots(strands);
  }
  private readonly flowerNormals: THREE.Vector3[] = [];

  private writeRoots(strands: Strand[]): void {
    const g = this.rootGeo;
    const P = g.getAttribute('position') as THREE.BufferAttribute;
    const A = g.getAttribute('aArrive') as THREE.BufferAttribute;
    const C = g.getAttribute('aAcross') as THREE.BufferAttribute;
    const D = g.getAttribute('aDist') as THREE.BufferAttribute;
    const S = g.getAttribute('aSeed') as THREE.BufferAttribute;
    const I = g.getIndex()!;
    const pa = P.array as Float32Array;
    const ia = I.array as Uint32Array;
    let v = 0;
    let ii = 0;
    const dir = new THREE.Vector3();
    const side = new THREE.Vector3();
    for (const st of strands) {
      const n = st.pos.length;
      if (n < 2) continue;
      const total = st.dist[n - 1] || 1;
      for (let i = 0; i < n; i++) {
        const a = st.pos[Math.max(0, i - 1)];
        const b = st.pos[Math.min(n - 1, i + 1)];
        dir.subVectors(b, a).normalize();
        side.crossVectors(dir, st.nrm[i]).normalize();
        const s = st.dist[i] / total;
        const w = st.w0 * Math.pow(1 - s, 0.55) + 5;
        const p = st.pos[i];
        for (const k of [0, 1]) {
          const sg = k === 0 ? -1 : 1;
          pa[v * 3] = p.x + side.x * w * sg;
          pa[v * 3 + 1] = p.y + side.y * w * sg;
          pa[v * 3 + 2] = p.z + side.z * w * sg;
          A.setX(v, st.arrive[i]);
          C.setX(v, k);
          D.setX(v, st.dist[i]);
          S.setX(v, st.seed);
          v++;
        }
        if (i < n - 1) {
          const b0 = v - 2;
          ia[ii++] = b0;
          ia[ii++] = b0 + 1;
          ia[ii++] = b0 + 2;
          ia[ii++] = b0 + 1;
          ia[ii++] = b0 + 3;
          ia[ii++] = b0 + 2;
        }
      }
    }
    g.setDrawRange(0, ii);
    for (const at of [P, A, C, D, S]) at.needsUpdate = true;
    I.needsUpdate = true;
    this.rootMat.uniforms.uTime.value = 0;
    this.rootMat.uniforms.uFade.value = 1;
  }

  private placeVines(): void {
    const fr = this.fr;
    this.vines.forEach((vn, i) => {
      const a = (i / this.vines.length) * Math.PI * 2 + rand(-0.2, 0.2);
      vn.a0 = a;
      vn.r0 = rand(900, 1300);
      toWorld(fr, Math.cos(a) * vn.r0, 0, 260 + Math.sin(a) * vn.r0 * 0.6, vn.base);
      vn.h = rand(1900, 2900);
      vn.t0 = 0.15 + rand(0, 0.35);
      vn.turns = rand(1.0, 1.6) * (i % 2 ? 1 : -1);
      vn.rib.mesh.visible = false;
      // a flower opens at the top of each vine
      const top = this.vinePoint(vn, 1, this.tmp);
      this.flowerSpots.push({ p: top.clone(), t: vn.t0 + 1.1 });
      this.flowerNormals.push(new THREE.Vector3(rand(-0.3, 0.3), 0.6, 0.6 * fr.f).normalize());
    });
  }

  private vinePoint(vn: { base: THREE.Vector3; a0: number; r0: number; h: number; turns: number }, s: number, out: THREE.Vector3): THREE.Vector3 {
    const fr = this.fr;
    const a = vn.a0 + vn.turns * Math.PI * 2 * s;
    const r = vn.r0 * (1 - 0.55 * s);
    const lx = Math.cos(a) * r;
    const ld = 260 + Math.sin(a) * r * 0.6;
    return toWorld(fr, lx, vn.h * Math.pow(s, 0.9), ld, out);
  }

  private writeFlowers(): void {
    const cap = this.fP.length / 4;
    const spots = this.flowerSpots;
    // too many spots? keep an even spread
    const stride = Math.max(1, spots.length / cap);
    let n = 0;
    for (let f = 0; f < spots.length && n < cap; f += stride) {
      const i = Math.floor(f);
      const s = spots[i];
      const nrm = this.flowerNormals[i] ?? this.tmp.set(0, 1, 0);
      const o = n * 4;
      const size = rand(85, 165);
      this.fP[o] = s.p.x + nrm.x * 6;
      this.fP[o + 1] = s.p.y + nrm.y * 6;
      this.fP[o + 2] = s.p.z + nrm.z * 6;
      this.fP[o + 3] = s.t;
      this.fN[o] = nrm.x + rand(-0.15, 0.15);
      this.fN[o + 1] = nrm.y + rand(-0.1, 0.1);
      this.fN[o + 2] = nrm.z + rand(-0.15, 0.15);
      this.fN[o + 3] = size;
      const c = new THREE.Color(FLOWER_TINTS[Math.floor(Math.random() * FLOWER_TINTS.length)]);
      this.fC[o] = c.r;
      this.fC[o + 1] = c.g;
      this.fC[o + 2] = c.b;
      this.fC[o + 3] = Math.random();
      n++;
    }
    this.flowerCount = n;
    const g = this.flowers.geometry as THREE.InstancedBufferGeometry;
    g.instanceCount = n;
    for (const k of ['iP', 'iN', 'iC']) (g.getAttribute(k) as THREE.InstancedBufferAttribute).needsUpdate = true;
  }

  // ---------- butterflies ----------

  /** same flight path as the vertex shader */
  private bflyPos(i: number, age: number, out: THREE.Vector3): THREE.Vector3 {
    const o = i * 4;
    const A = this.bW[o];
    const w = this.bW[o + 1];
    const ph = this.bV[o + 3];
    const k = 1.3;
    const e = Math.exp(-k * age);
    const f = (1 - e) / k;
    return out.set(
      this.bP[o] + this.bV[o] * f + A * (Math.sin(age * w + ph) - Math.sin(ph)),
      this.bP[o + 1] + this.bV[o + 1] * f + 170 * age + A * 0.6 * (Math.sin(age * w * 1.6 + ph * 2) - Math.sin(ph * 2)),
      this.bP[o + 2] + this.bV[o + 2] * f + A * (Math.cos(age * w * 0.8 + ph) - Math.cos(ph)),
    );
  }

  private scheduleButterflies(): void {
    const fr = this.fr;
    const n = this.bP.length / 4;
    const c1 = new THREE.Color();
    const c2 = new THREE.Color();
    const spots = this.flowerSpots;
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      let birth: number;
      let size = rand(95, 170);
      const p = this.tmp;
      const v = this.tmp2;
      if (i < 380) {
        // the swarm pours out of the giant bloom
        birth = SWARM_T + Math.pow(Math.random(), 1.6) * 0.9;
        p.copy(this.giantPos).addScaledVector(this.giantUp, rand(40, 300));
        p.x += rand(-350, 350);
        p.y += rand(-200, 250);
        const a = rand(0, Math.PI * 2);
        v.set(Math.cos(a) * rand(500, 1900), rand(700, 2400), 0);
        v.z = (rand(900, 3000) + Math.sin(a) * 600) * fr.f;
        if (i < 8) size = rand(480, 640);
      } else if (i < 560) {
        // early fliers lifting off the first flowers
        birth = rand(0.85, 1.7);
        const s = spots[Math.floor(Math.random() * Math.max(1, spots.length * 0.4))];
        if (s) p.copy(s.p);
        else toWorld(fr, rand(-2000, 2000), 20, rand(300, 2400), p);
        p.y += 40;
        v.set(rand(-700, 700), rand(500, 1300), rand(-700, 700));
      } else {
        // later fliers from flowers everywhere across the pitch
        const s = spots[Math.floor(Math.random() * spots.length)];
        birth = s ? Math.max(1.2, s.t + rand(0.2, 0.9)) : rand(1.2, 3.0);
        if (s) p.copy(s.p);
        else toWorld(fr, rand(-3000, 3000), 20, rand(300, 7000), p);
        p.y += 40;
        v.set(rand(-600, 600), rand(500, 1200), rand(-600, 600));
      }
      this.bP[o] = p.x;
      this.bP[o + 1] = p.y;
      this.bP[o + 2] = p.z;
      this.bP[o + 3] = birth;
      this.bV[o] = v.x;
      this.bV[o + 1] = v.y;
      this.bV[o + 2] = v.z;
      this.bV[o + 3] = rand(0, 6.28);
      this.bW[o] = rand(120, 380);
      this.bW[o + 1] = rand(0.9, 2.4);
      this.bW[o + 2] = size;
      this.bW[o + 3] = rand(4.6, 6.2);
      const pal = WING_PALETTES[Math.floor(Math.random() * WING_PALETTES.length)];
      c1.setHex(pal[0]);
      c2.setHex(pal[1]);
      this.bC1[o] = c1.r;
      this.bC1[o + 1] = c1.g;
      this.bC1[o + 2] = c1.b;
      this.bC1[o + 3] = Math.random();
      this.bC2[o] = c2.r;
      this.bC2[o + 1] = c2.g;
      this.bC2[o + 2] = c2.b;
      this.bC2[o + 3] = Math.random() < 0.35 ? 1 : 0;
    }
    const g = this.bflies.geometry;
    for (const k of ['bP', 'bV', 'bW', 'bC1', 'bC2']) (g.getAttribute(k) as THREE.InstancedBufferAttribute).needsUpdate = true;
    this.bflyMat.uniforms.uTime.value = 0;
    this.bflyMat.uniforms.uFade.value = 1;
  }

  private placeAuroras(): void {
    const fr = this.fr;
    this.auroras.forEach((a, c) => {
      const pos = (a.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).array as Float32Array;
      const N = pos.length / 6 - 1;
      const y0 = 3800 + c * 700;
      const H = 2600 + c * 500;
      const dBase = -2500 - c * 2200;
      for (let i = 0; i <= N; i++) {
        const u = i / N;
        const x = -9500 + u * 19000;
        const d = dBase + Math.sin(u * 5 + c * 2) * 1500 + Math.sin(u * 13 + c) * 400;
        const p0 = toWorld(fr, x, y0, d, this.tmp);
        pos[i * 6] = p0.x;
        pos[i * 6 + 1] = p0.y;
        pos[i * 6 + 2] = p0.z;
        const p1 = toWorld(fr, x, y0 + H, d - 600, this.tmp);
        pos[i * 6 + 3] = p1.x;
        pos[i * 6 + 4] = p1.y;
        pos[i * 6 + 5] = p1.z;
      }
      (a.mesh.geometry.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
      a.mat.uniforms.uAmt.value = 0;
      a.mesh.visible = true;
    });
  }

  // ---------- set pieces ----------

  private opening(): void {
    const fr = this.fr;
    const o = fr.origin;
    const s = this.spec;
    s.set({ life: 0.5, size0: 500, size1: 1500, c0: 0xfff2fb, c1: 0xff7ac8, shape: PS.glow, alpha: 0.85, gravity: 0, drag: 0, stretch: 0, turb: 0, twinkle: 0, spin: 0, delay: 0, gain: 1.5 });
    this.add.emit(s, o.x, o.y, o.z, 0, 0, 0);
    s.set({ life: 2.6, size0: 30, size1: 26, c0: 0xffc6e6, c1: 0xff6fb5, shape: PS.petal, alpha: 1, gravity: -300, drag: 1.4, stretch: 0, turb: 90, spin: 4 });
    this.alpha.burst(s, 260, o, 600, 2400, this.tmp.set(0, 0.5, fr.f), 0.8);
    s.set({ life: 2.6, size0: 26, size1: 22, c0: 0xffffff, c1: 0xffe3f3, shape: PS.petal, alpha: 1, gravity: -300, drag: 1.4, stretch: 0, turb: 90, spin: 3 });
    this.alpha.burst(s, 140, o, 600, 2200, this.tmp.set(0, 0.5, fr.f), 0.8);
    s.set({ life: 1.6, size0: 22, size1: 6, c0: 0xfff6c2, c1: 0xffb347, shape: PS.star, alpha: 1, gravity: -200, drag: 1.0, stretch: 0, turb: 30, twinkle: 0.6, spin: 0, gain: 2 });
    this.add.burst(s, 260, o, 400, 2600, this.tmp.set(0, 0.5, fr.f), 0.6);
    this.tmp.set(o.x, 10, o.z);
    this.shocks.add(this.tmp, 0xff9ad5, 60, 2600, 0.9, 0, new THREE.Vector3(0, 1, 0));
    this.shocks.add(this.tmp, 0xffe08a, 40, 1800, 0.8, 0.08, new THREE.Vector3(0, 1, 0));
  }

  private bloom(st: StadiumFx): void {
    this.bloomed = true;
    const s = this.spec;
    const c = this.giantPos;
    s.set({ life: 0.7, size0: 900, size1: 2600, c0: 0xffffff, c1: 0xff8fd0, shape: PS.glow, alpha: 0.9, gravity: 0, drag: 0, stretch: 0, turb: 0, twinkle: 0, spin: 0, delay: 0, gain: 1.6 });
    this.add.emit(s, c.x, c.y, c.z, 0, 0, 0);
    for (const col of [0xff9ad5, 0xffffff, 0xd8a6ff, 0xffd27a]) {
      s.set({ life: rand(2.6, 3.4), size0: 36, size1: 30, c0: col, shape: PS.petal, alpha: 1, gravity: -260, drag: 1.2, stretch: 0, turb: 110, spin: 4 });
      this.alpha.burst(s, 130, c, 900, 3400, this.giantUp, 0.6);
    }
    s.set({ life: 2.0, size0: 18, size1: 4, c0: 0xffffff, c1: 0xff9ad5, shape: PS.star, alpha: 1, gravity: -150, drag: 0.9, stretch: 0, turb: 40, twinkle: 0.5, spin: 0, gain: 2.2 });
    this.add.burst(s, 420, c, 800, 3600, this.giantUp, 0.5);
    this.tmp.set(c.x, 12, c.z);
    this.shocks.add(this.tmp, 0xffb3e0, 200, 4800, 1.2, 0, new THREE.Vector3(0, 1, 0));
    this.shocks.add(this.tmp, 0xfff0a8, 120, 3600, 1.0, 0.1, new THREE.Vector3(0, 1, 0));
    this.shocks.add(c, 0xffd1ef, 100, 1700, 0.55);
    st.lensPulse = Math.max(st.lensPulse, 0.8);
  }

  private swarm(st: StadiumFx): void {
    this.swarmed = true;
    const s = this.spec;
    const c = this.giantPos;
    s.set({ life: 0.6, size0: 700, size1: 2000, c0: 0xfff8dc, c1: 0xffb347, shape: PS.glow, alpha: 0.85, gravity: 0, drag: 0, stretch: 0, turb: 0, twinkle: 0, spin: 0, delay: 0, gain: 1.5 });
    this.add.emit(s, c.x, c.y, c.z, 0, 0, 0);
    s.set({ life: 2.4, size0: 16, size1: 4, c0: 0xfff6c2, c1: 0xffa8dc, shape: PS.star, alpha: 1, gravity: 120, drag: 0.8, stretch: 0, turb: 70, twinkle: 0.6, spin: 0, gain: 2.2 });
    this.add.burst(s, 500, c, 300, 2600, this.giantUp, 0.9);
    this.shocks.add(c, 0xffe9a8, 120, 3000, 0.8);
    st.lensPulse = Math.max(st.lensPulse, 0.6);
  }

  private scheduleAmbient(): void {
    const fr = this.fr;
    const s = this.spec;
    // petals raining down over the stadium
    for (let i = 0; i < 1300; i++) {
      const col = FLOWER_TINTS[i % FLOWER_TINTS.length];
      s.set({ life: rand(4, 5.5), size0: rand(22, 38), size1: 20, c0: col, shape: PS.petal, alpha: 0.95, gravity: -520, drag: 1.25, stretch: 0, turb: 140, spin: rand(1, 4), delay: rand(1.0, 4.2) });
      const p = toWorld(fr, rand(-fr.hx - 800, fr.hx + 800), rand(2200, 4200), rand(-1200, Math.min(7000, fr.hz * 1.4)), this.tmp);
      this.alpha.emit(s, p.x, p.y, p.z, rand(-150, 150), rand(-60, 60), rand(-150, 150));
    }
    // fireflies drifting through the air
    for (let i = 0; i < 360; i++) {
      s.set({ life: rand(2.5, 4.5), size0: rand(28, 52), size1: 10, c0: i % 3 ? 0xfff2a8 : 0xffb3e6, shape: PS.glow, alpha: 0.9, gravity: 60, drag: 0.8, stretch: 0, turb: 160, twinkle: 0.7, spin: 0, delay: rand(0.6, 3.6), gain: 2 });
      const p = toWorld(fr, rand(-fr.hx, fr.hx), rand(100, 1600), rand(0, Math.min(6000, fr.hz * 1.2)), this.tmp);
      this.add.emit(s, p.x, p.y, p.z, rand(-80, 80), rand(0, 120), rand(-80, 80));
    }
    // every flower puffs a little cloud of pollen as it opens
    const n = Math.min(this.flowerCount, this.flowerSpots.length);
    for (let i = 0; i < n; i++) {
      const o = i * 4;
      s.set({ life: rand(1.2, 2.0), size0: 14, size1: 4, c0: 0xffe9a0, c1: 0xffb347, shape: PS.star, alpha: 1, gravity: 160, drag: 1.2, stretch: 0, turb: 50, twinkle: 0.6, spin: 0, delay: this.fP[o + 3] + 0.1, gain: 2 });
      for (let k = 0; k < 5; k++) this.add.emit(s, this.fP[o], this.fP[o + 1] + 30, this.fP[o + 2], rand(-160, 160), rand(150, 420), rand(-160, 160));
    }
  }

  update(dt: number, st: StadiumFx): void {
    if (this.t < 0) return;
    this.t += dt;
    const t = this.t;
    const fr = this.fr;
    this.shocks.update(dt);
    this.rootMat.uniforms.uTime.value = t;
    this.rootMat.uniforms.uFade.value = 1 - smooth(5.2, 6.8, t);
    const wither = smooth(4.8, 6.2, t);
    for (const m of [this.flowerMat, this.giantMat]) {
      m.uniforms.uTime.value = t;
      m.uniforms.uWither.value = wither;
    }
    this.bflyMat.uniforms.uTime.value = t;
    this.bflyMat.uniforms.uFade.value = 1 - smooth(6.2, 7.3, t);
    this.vineMat.uniforms.uTime.value = t;
    this.vineMat.uniforms.uFade.value = 1 - smooth(5.0, 6.4, t);
    this.burstMat.uniforms.uTime.value = t;
    this.burstMat.uniforms.uAmt.value = smooth(0.95, 1.1, t) * (1 - smooth(1.6, 3.2, t)) * 0.8 + smooth(SWARM_T, SWARM_T + 0.1, t) * (1 - smooth(SWARM_T + 0.2, SWARM_T + 1.2, t)) * 0.6;
    for (const a of this.auroras) {
      a.mat.uniforms.uTime.value = t;
      a.mat.uniforms.uAmt.value = smooth(0.8, 2.2, t) * (1 - smooth(5.8, 7.2, t));
    }

    if (!this.bloomed && t >= 1.0) this.bloom(st);
    if (!this.swarmed && t >= SWARM_T) this.swarm(st);

    // vines
    for (const vn of this.vines) {
      const g = easeOut(smooth(vn.t0, vn.t0 + 1.1, t));
      if (g <= 0.01) {
        vn.rib.mesh.visible = false;
        continue;
      }
      vn.rib.mesh.visible = true;
      const n = this.vinePts.length;
      for (let i = 0; i < n; i++) this.vinePoint(vn, g * (1 - i / (n - 1)), this.vinePts[i]);
      vn.rib.setPoints(this.vinePts, (u) => 8 + 30 * Math.pow(u, 0.7) * g, this.tmp3.set(0, 0, fr.f));
      if (dt > 0 && g < 0.98 && this.rate('vine' + vn.a0, 40, dt) > 0) {
        const s = this.spec;
        s.set({ life: 0.8, size0: 40, size1: 8, c0: 0xfff2c2, c1: 0x9dff9d, shape: PS.star, alpha: 1, gravity: -100, drag: 1, stretch: 0, turb: 30, twinkle: 0.5, spin: 0, delay: 0, gain: 2.2 });
        const p = this.vinePts[0];
        this.add.emit(s, p.x, p.y, p.z, rand(-120, 120), rand(-60, 120), rand(-120, 120));
      }
    }

    if (dt > 0) this.particles(t, dt);

    // stadium: a dreamy pink dusk
    const tail = 1 - smooth(5.8, 7.4, t);
    st.dim = Math.max(st.dim, 0.58 * smooth(0, 0.6, t) * tail);
    st.tint.setRGB(1.12, 0.9, 1.1);
    st.tintAmt = 0.42 * smooth(0, 0.6, t) * tail;
    st.lens = LENS.dream;
    st.lensAmt = 0.85 * smooth(0.1, 1.0, t) * tail;
    const bloomK = this.bloomed ? Math.exp(-(t - 1.0) * 3.0) : 0;
    const swarmK = this.swarmed ? Math.exp(-(t - SWARM_T) * 3.0) : 0;
    st.shake = Math.max(st.shake, 12 * Math.exp(-t * 5) + 14 * bloomK + 6 * swarmK + 3 * smooth(0, 0.3, t) * (1 - smooth(1.2, 1.8, t)));
    st.flash = 16 * smooth(0, 0.3, t) * tail + 34 * bloomK + 22 * swarmK;
    st.flashPos.copy(this.giantPos);
    st.flashColor.setHex(swarmK > bloomK ? 0xffd27a : 0xff9ad5);
    st.beamOverride = true;
    const k = 0.5 + 0.5 * Math.sin(t * 2.4);
    st.beamColor.setRGB(1.0, 0.55 + 0.3 * k, 0.85 - 0.45 * k);

    if (t > 7.6) this.clear();
  }

  private particles(t: number, dt: number): void {
    const s = this.spec;
    // pollen streaming out of the giant bloom
    if (t > GIANT_OPEN + 0.3 && t < 5.2) {
      const n = this.rate('giantPollen', 160, dt);
      s.set({ life: rand(1.4, 2.2), size0: 22, size1: 6, c0: 0xfff2b0, c1: 0xffa8dc, shape: PS.star, alpha: 1, gravity: 140, drag: 0.9, stretch: 0, turb: 80, twinkle: 0.6, spin: 0, delay: 0, gain: 2.1 });
      for (let i = 0; i < n; i++) {
        const p = this.tmp.copy(this.giantPos).addScaledVector(this.giantUp, 120);
        this.add.emit(s, p.x + rand(-150, 150), p.y + rand(-100, 100), p.z + rand(-150, 150), this.giantUp.x * rand(300, 900) + rand(-300, 300), this.giantUp.y * rand(300, 900) + rand(0, 300), this.giantUp.z * rand(300, 900) + rand(-300, 300));
      }
    }
    // sparkle trails behind the lead butterflies
    if (t > 0.9 && t < 6.6) {
      const n = this.rate('trails', 900, dt);
      s.set({ life: 0.7, size0: 24, size1: 4, c0: 0xffffff, c1: 0xffb3e6, shape: PS.star, alpha: 0.9, gravity: -60, drag: 1.4, stretch: 0, turb: 15, twinkle: 0.5, spin: 0, delay: 0, gain: 2 });
      for (let k = 0; k < n; k++) {
        const i = Math.floor(Math.random() * 120);
        const age = t - this.bP[i * 4 + 3];
        if (age < 0.05 || age > this.bW[i * 4 + 3] - 0.5) continue;
        const p = this.bflyPos(i, age, this.tmp);
        this.add.emit(s, p.x, p.y, p.z, rand(-40, 40), rand(-40, 40), rand(-40, 40));
      }
    }
    // the roots' growing tips throw sparks
    if (t < 1.8) {
      const n = this.rate('rootSparks', 260, dt);
      s.set({ life: 0.6, size0: 26, size1: 4, c0: 0xfff6d8, c1: 0x7dffa8, shape: PS.star, alpha: 1, gravity: -200, drag: 1, stretch: 0, turb: 20, twinkle: 0.4, spin: 0, delay: 0, gain: 2.2 });
      for (let k = 0; k < n; k++) {
        const f = this.flowerSpots[Math.floor(Math.random() * this.flowerSpots.length)];
        if (!f || Math.abs(f.t - t) > 0.12) continue;
        this.add.emit(s, f.p.x, f.p.y + 10, f.p.z, rand(-200, 200), rand(100, 500), rand(-200, 200));
      }
    }
    // withering: flowers dissolve into glitter
    if (t > 4.9 && t < 6.2) {
      const n = this.rate('wither', 300, dt);
      s.set({ life: rand(1.0, 1.6), size0: 20, size1: 4, c0: 0xffe0f2, c1: 0xb38cff, shape: PS.star, alpha: 1, gravity: 260, drag: 1, stretch: 0, turb: 60, twinkle: 0.6, spin: 0, delay: 0, gain: 2 });
      for (let k = 0; k < n; k++) {
        const i = Math.floor(Math.random() * Math.max(1, this.flowerCount)) * 4;
        this.add.emit(s, this.fP[i] + rand(-60, 60), this.fP[i + 1] + rand(0, 60), this.fP[i + 2] + rand(-60, 60), rand(-60, 60), rand(200, 500), rand(-60, 60));
      }
    }
    // soft pink mist rolling off the bloom
    if (t > 0.3 && t < 4.0 && this.rate('mist', 10, dt) > 0) {
      this.tmp2.set(rand(-500, 500), rand(50, 250), rand(-500, 500));
      this.tmp3.copy(this.giantPos);
      this.tmp3.y = 120;
      this.cloud(this.tmp3, this.tmp2, rand(2.5, 3.5), rand(250, 350), rand(900, 1300), 0.95, 0.72, 0.88, 0.22, 40, 0.8);
    }
    void clamp01;
  }

  clear(): void {
    this.t = -1;
    this.group.visible = false;
    this.shocks.clear();
    this.rootMesh.visible = false;
    this.flowers.visible = false;
    this.giant.visible = false;
    this.bflies.visible = false;
    this.burst.visible = false;
    for (const a of this.auroras) a.mesh.visible = false;
    for (const v of this.vines) v.rib.mesh.visible = false;
  }
}
