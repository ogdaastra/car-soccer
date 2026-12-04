import * as THREE from 'three';
import { nativeTimeOfDay, type TimeOfDay } from './graphicsSettings';

/** Sky palettes for times of day a map doesn't natively have. */
export const TOD_SKY: Record<TimeOfDay, { zenith: number; mid: number; horizon: number; glow: number; ground: number; sun: [number, number, number]; haze: number }> = {
  dawn: { zenith: 0x34507e, mid: 0x8f8fb8, horizon: 0xffc29e, glow: 0xffd2a0, ground: 0x5a5560, sun: [0.72, 0.1, -0.68], haze: 0xd9c4c4 },
  day: { zenith: 0x2f6ad6, mid: 0x7ab8f2, horizon: 0xe4f1fb, glow: 0xfff4d8, ground: 0x56667a, sun: [-0.46, 0.56, -0.7], haze: 0xd5dfeb },
  sunset: { zenith: 0x26306a, mid: 0xb4587a, horizon: 0xff9442, glow: 0xffa652, ground: 0x3d2c34, sun: [-0.74, 0.07, 0.67], haze: 0xc99a8e },
  night: { zenith: 0x040a18, mid: 0x101d38, horizon: 0x2f4569, glow: 0xcfe0ff, ground: 0x1a2233, sun: [-0.5, 0.32, -0.8], haze: 0x1c2740 },
};
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import {
  ArenaBundleData,
  ArenaGeometryData,
  BoostPadSnapshot,
  rlPosToThree,
} from '../physics/simClient';
import { GameModeId, MapLightingTheme, RL_CONST } from '../physics/constants';
import { SnowField } from './snowField';
import { WinterScenery, WINTER_HAZE_UNIFORM } from './winterScenery';
import { PAD_TIME, createBeamMaterial, createOrbMaterial, createPadBaseMaterial, createRingMaterial } from './boostPadVisuals';
import { NeonSkyline } from './neonSkyline';
import { buildHoopsArena } from './hoopsArena';

/**
 * Normalizes and merges a batch of static geometries into a single draw call,
 * disposing all intermediate geometries immediately.
 */
function mergeStaticGeos(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
  if (geos.length === 0) return null;
  const normalized: THREE.BufferGeometry[] = [];
  for (const raw of geos) {
    const g = raw.index ? raw.toNonIndexed() : raw;
    if (g.hasAttribute('uv')) g.deleteAttribute('uv');
    if (!g.hasAttribute('normal')) g.computeVertexNormals();
    normalized.push(g);
    if (g !== raw) raw.dispose();
  }
  const merged = mergeGeometries(normalized, false);
  for (const g of normalized) g.dispose();
  return merged;
}

/** Straight segments between points, parameterised by arc length (for tubes along baked paths). */
class PolylineCurve extends THREE.Curve<THREE.Vector3> {
  private readonly cum: number[] = [0];
  private readonly total: number;
  constructor(private readonly pts: THREE.Vector3[]) {
    super();
    for (let i = 1; i < pts.length; i++) this.cum.push(this.cum[i - 1] + pts[i].distanceTo(pts[i - 1]));
    this.total = this.cum[this.cum.length - 1] || 1;
  }
  override getPoint(t: number, target = new THREE.Vector3()): THREE.Vector3 {
    const d = THREE.MathUtils.clamp(t, 0, 1) * this.total;
    let i = 1;
    while (i < this.cum.length - 1 && this.cum[i] < d) i++;
    const seg = this.cum[i] - this.cum[i - 1];
    const k = seg > 0 ? (d - this.cum[i - 1]) / seg : 0;
    return target.copy(this.pts[i - 1]).lerp(this.pts[i], k);
  }
}

/**
 * Generates a studio/stadium PMREM environment map tailored to either Day or Night lighting.
 * Applied ONLY to Car & Ball metallic materials so 96% of screen pixels skip cubemap lookups.
 */
export function buildStadiumEnvironmentMap(
  renderer: THREE.WebGLRenderer,
  theme: MapLightingTheme = 'day'
): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();
  const isSnow = theme === 'snow';
  const isDay = theme === 'day' || isSnow;

  const skyGeo = new THREE.SphereGeometry(50, 20, 14);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      topColor: { value: new THREE.Color(isSnow ? 0x8ea2bb : isDay ? 0x256be0 : 0x0a1a35) },
      midColor: { value: new THREE.Color(isSnow ? 0xb9c7d8 : isDay ? 0x7bc2fa : 0x1e3c66) },
      horizonColor: { value: new THREE.Color(isSnow ? 0xeef3f8 : isDay ? 0xeef8ff : theme === 'neon' ? 0xd06ad8 : 0x86a8cc) },
      groundColor: { value: new THREE.Color(isSnow ? 0xe2e9f2 : isDay ? 0x2e7d4b : 0x163526) },
    },
    vertexShader: `
      varying vec3 vPos;
      void main() {
        vPos = normalize(position);
        gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
      }
    `,
    fragmentShader: `
      uniform vec3 topColor;
      uniform vec3 midColor;
      uniform vec3 horizonColor;
      uniform vec3 groundColor;
      varying vec3 vPos;
      void main() {
        float y = vPos.y;
        vec3 col;
        if (y >= 0.0) {
          float h = pow(1.0 - clamp(y, 0.0, 1.0), 3.2);
          col = mix(midColor, topColor, smoothstep(0.10, 0.85, y));
          col = mix(col, horizonColor, h * 0.78);
        } else {
          col = mix(horizonColor * 0.52, groundColor, smoothstep(0.0, -0.35, y));
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(skyGeo, skyMat));

  const lightPanelGeo = new THREE.PlaneGeometry(14, 3.4);
  const warmLampMat = new THREE.MeshBasicMaterial({
    color: isDay ? new THREE.Color(3.6, 3.4, 3.0) : new THREE.Color(4.2, 4.0, 3.7),
    side: THREE.DoubleSide,
  });
  const coolLampMat = new THREE.MeshBasicMaterial({
    color: isDay ? new THREE.Color(2.6, 3.2, 3.8) : new THREE.Color(3.2, 4.0, 4.8),
    side: THREE.DoubleSide,
  });
  const blueRibbonMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(0.35, 1.4, 2.5),
    side: THREE.DoubleSide,
  });
  const orangeRibbonMat = new THREE.MeshBasicMaterial({
    color: new THREE.Color(2.4, 1.0, 0.25),
    side: THREE.DoubleSide,
  });

  const bankPositions: Array<[number, number, number, boolean]> = isDay
    ? [
        [-18, 28, -22, true],
        [22, 24, 16, false],
        [0, 34, 0, true],
      ]
    : [
        [-22, 24, -18, true],
        [22, 24, -18, true],
        [-22, 26, 0, false],
        [22, 26, 0, false],
        [-22, 24, 18, true],
        [22, 24, 18, true],
        [0, 32, 0, false],
      ];
  for (const [x, y, z, warm] of bankPositions) {
    const m = new THREE.Mesh(lightPanelGeo, warm ? warmLampMat : coolLampMat);
    m.position.set(x, y, z);
    m.lookAt(0, 0, 0);
    envScene.add(m);
  }

  const ribbonGeo = new THREE.PlaneGeometry(24, 3);
  const blueRibbon = new THREE.Mesh(ribbonGeo, blueRibbonMat);
  blueRibbon.position.set(0, 5, 28);
  blueRibbon.lookAt(0, 2, 0);
  envScene.add(blueRibbon);

  const orangeRibbon = new THREE.Mesh(ribbonGeo, orangeRibbonMat);
  orangeRibbon.position.set(0, 5, -28);
  orangeRibbon.lookAt(0, 2, 0);
  envScene.add(orangeRibbon);

  const envRT = pmrem.fromScene(envScene, 0.035);
  pmrem.dispose();
  skyGeo.dispose();
  skyMat.dispose();
  lightPanelGeo.dispose();
  ribbonGeo.dispose();
  warmLampMat.dispose();
  coolLampMat.dispose();
  blueRibbonMat.dispose();
  orangeRibbonMat.dispose();
  return envRT.texture;
}

/** Street asphalt for the Neon City theme: aggregate speckle, patch repairs, tyre marks and faint wet sheen. */
/** Tileable close-up detail: individual grass blades (turf) or ultra-crisp multi-scale asphalt aggregate grain (tarmac). */
function createGroundDetailTexture(kind: 'grass' | 'asphalt'): THREE.CanvasTexture {
  const size = kind === 'asphalt' ? 1024 : 256;
  const cv = document.createElement('canvas');
  cv.width = size;
  cv.height = size;
  const g = cv.getContext('2d')!;
  g.fillStyle = 'rgb(128,128,128)';
  g.fillRect(0, 0, size, size);
  let seed = kind === 'grass' ? 31337 : 8086;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  // draw with wrap-around so the tile is seamless
  const wrap = (fn: (ox: number, oy: number) => void) => {
    for (const ox of [-size, 0, size]) for (const oy of [-size, 0, size]) fn(ox, oy);
  };
  if (kind === 'grass') {
    g.lineCap = 'round';
    for (let i = 0; i < 2600; i++) {
      const x = rnd() * size;
      const y = rnd() * size;
      const len = 5 + rnd() * 9;
      const lean = (rnd() - 0.5) * 5;
      const v = 70 + rnd() * 120;
      g.strokeStyle = `rgb(${v * 0.9},${v * 1.05},${v * 0.85})`;
      g.lineWidth = 0.8 + rnd() * 1.3;
      wrap((ox, oy) => {
        g.beginPath();
        g.moveTo(x + ox, y + oy);
        g.quadraticCurveTo(x + ox + lean * 0.4, y + oy - len * 0.6, x + ox + lean, y + oy - len);
        g.stroke();
      });
    }
  } else {
    // Tightly rolled damp urban tarmac at 1024x1024: subtle bitumen sheen mottling + fine binder micro-grain + tiny wet quartz glints
    for (let i = 0; i < 650; i++) {
      const x = rnd() * size;
      const y = rnd() * size;
      const r = 6 + rnd() * 18;
      const v = rnd() < 0.5 ? 116 : 140;
      g.fillStyle = `rgba(${v},${v},${v + 3},0.10)`;
      wrap((ox, oy) => {
        g.beginPath();
        g.arc(x + ox, y + oy, r, 0, Math.PI * 2);
        g.fill();
      });
    }
    const img = g.getImageData(0, 0, size, size);
    const data = img.data;
    let s = 0x51a7c3d1;
    for (let i = 0; i < data.length; i += 4) {
      s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
      const u = (s >>> 8) / 16777216;
      const delta =
        u < 0.16 ? -22 + u * 75 : u < 0.88 ? (u - 0.5) * 24 : u < 0.975 ? 16 + (u - 0.88) * 140 : 48 + (u - 0.975) * 900;
      const base = data[i];
      const v = Math.max(48, Math.min(242, (base + delta) | 0));
      data[i] = v;
      data[i + 1] = v;
      data[i + 2] = Math.min(255, v + 3);
      data[i + 3] = 255;
    }
    g.putImageData(img, 0, 0);
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 16;
  tex.colorSpace = THREE.NoColorSpace;
  return tex;
}

/**
 * Super high-resolution (3200x4000, 2.56 UU/px exact isotropic) Neo Tokyo urban tarmac floor for Neon City:
 * sleek rolled damp charcoal-slate tarmac slabs, expansion joints, repaired bitumen patches, branching tar cracks,
 * curved tire drift scrub, storm drain grates & cast-iron Tokyo manhole covers, yellow diagonal corner hazard
 * gore zones (導流帯), double-yellow expressway shoulders & center spine, 4-lane dashed white highway dividers
 * with road studs, Shibuya-style zebra crosswalks (横断歩道) with stop bars (停止線) & Japanese diamond
 * crosswalk-ahead markers (◇), painted lane arrows, authentic Japanese street stencils (止まれ / 注意 / 40 /
 * NEO TOKYO / ネオ東京), big boost-pad technical target rings, team-hatched goal creases, and the Neo Tokyo
 * center intersection crest.
 * Texture y = 0 is the orange end (z = -5120), y = h is the blue end (z = +5120).
 */
function drawNeoTokyoFloor(ctx: CanvasRenderingContext2D, w: number, h: number): void {
  const tx = (xUU: number) => ((xUU + RL_CONST.ARENA_EXTENT_X) / (RL_CONST.ARENA_EXTENT_X * 2)) * w;
  const ty = (zUU: number) => ((zUU + RL_CONST.ARENA_EXTENT_Y) / (RL_CONST.ARENA_EXTENT_Y * 2)) * h;
  const sc = w / (RL_CONST.ARENA_EXTENT_X * 2); // exact isotropic px per UU (0.390625 at 3200x4000)
  const px = sc / 0.25; // resolution multiplier relative to 2048px baseline

  let seed = 90210;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };

  // ---- 1. Sleek Rolled Damp Charcoal-Slate Tokyo Tarmac Base + Fine Binder Grain + Paving Strips ----
  ctx.fillStyle = '#2f3440';
  ctx.fillRect(0, 0, w, h);

  // Fast pixel-crisp 512x512 fine bitumen-bound tarmac tile stamped across the entire 3200x4000 canvas
  const grainSize = 512;
  const grainCv = document.createElement('canvas');
  grainCv.width = grainSize;
  grainCv.height = grainSize;
  const gCtx = grainCv.getContext('2d')!;
  const gImg = gCtx.createImageData(grainSize, grainSize);
  const gData = gImg.data;
  let gs = 0x2f6e2b1;
  for (let i = 0; i < gData.length; i += 4) {
    gs = (Math.imul(gs, 1664525) + 1013904223) >>> 0;
    const u = (gs >>> 8) / 16777216;
    // Tightly rolled tar-bound mineral texture with occasional tiny wet quartz glints
    const n = u < 0.18 ? -9 + u * 30 : u < 0.92 ? (u - 0.5) * 11 : 10 + (u - 0.92) * 160;
    gData[i] = Math.max(24, Math.min(165, (47 + n) | 0));
    gData[i + 1] = Math.max(28, Math.min(172, (52 + n) | 0));
    gData[i + 2] = Math.max(36, Math.min(190, (64 + n * 1.08) | 0));
    gData[i + 3] = 255;
  }
  gCtx.putImageData(gImg, 0, 0);
  const grainPat = ctx.createPattern(grainCv, 'repeat');
  if (grainPat) {
    ctx.fillStyle = grainPat;
    ctx.fillRect(0, 0, w, h);
  }

  // Subtle longitudinal asphalt paving-machine strips (8 passes across width)
  const paveCols = ['rgba(255,255,255,0.028)', 'rgba(12,14,22,0.055)'];
  const paveStrips = 8;
  for (let i = 0; i < paveStrips; i++) {
    ctx.fillStyle = paveCols[i % 2];
    ctx.fillRect((i * w) / paveStrips, 0, w / paveStrips, h);
    if (i > 0) {
      ctx.fillStyle = 'rgba(10,12,18,0.44)';
      ctx.fillRect((i * w) / paveStrips - 1.2 * px, 0, 2.4 * px, h);
      ctx.fillStyle = 'rgba(165,178,205,0.06)';
      ctx.fillRect((i * w) / paveStrips + 1.2 * px, 0, 1.2 * px, h);
    }
  }

  // Transverse highway concrete-deck expansion joints every 1024 UU (sharp speed & distance perception)
  for (let z = -4096; z <= 4096; z += 1024) {
    const y = ty(z);
    ctx.fillStyle = 'rgba(9,11,16,0.42)';
    ctx.fillRect(0, y - 1.8 * px, w, 3.6 * px);
    ctx.fillStyle = 'rgba(170,184,212,0.08)';
    ctx.fillRect(0, y + 1.8 * px, w, 1.6 * px);
  }

  // Subtle worn tire-polished driving corridors down the center lanes (keeps asphalt legible)
  const wearCorridor = ctx.createLinearGradient(tx(-2600), 0, tx(2600), 0);
  wearCorridor.addColorStop(0, 'rgba(12,14,22,0)');
  wearCorridor.addColorStop(0.22, 'rgba(12,14,22,0.08)');
  wearCorridor.addColorStop(0.5, 'rgba(14,16,24,0.10)');
  wearCorridor.addColorStop(0.78, 'rgba(12,14,22,0.08)');
  wearCorridor.addColorStop(1, 'rgba(12,14,22,0)');
  ctx.fillStyle = wearCorridor;
  ctx.fillRect(tx(-2600), 0, 5200 * sc, h);

  // Broad subtle tonal weathering patches across the avenue
  for (let i = 0; i < 95; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    const r = (100 + rnd() * 300) * px;
    const g = ctx.createRadialGradient(x, y, 0, x, y, r);
    const dark = rnd() < 0.52;
    g.addColorStop(0, dark ? 'rgba(14,16,24,0.20)' : 'rgba(120,132,158,0.12)');
    g.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = g;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }

  // Repaired rectangular Tokyo street asphalt patches with dark tar-sealed perimeters
  for (let i = 0; i < 20; i++) {
    const px0 = tx(-3450 + rnd() * 6900);
    const py0 = ty(-4450 + rnd() * 8900);
    const pw = (180 + rnd() * 460) * sc;
    const ph = (140 + rnd() * 380) * sc;
    ctx.fillStyle = `rgba(22,25,34,${0.26 + rnd() * 0.16})`;
    ctx.fillRect(px0, py0, pw, ph);
    ctx.strokeStyle = 'rgba(8,10,14,0.68)';
    ctx.lineWidth = 2.4 * px;
    ctx.strokeRect(px0, py0, pw, ph);
  }

  // Branching tar-sealed bitumen cracks across the road deck
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  for (let i = 0; i < 42; i++) {
    let x = rnd() * w;
    let y = rnd() * h;
    ctx.strokeStyle = `rgba(10,12,18,${0.46 + rnd() * 0.26})`;
    ctx.lineWidth = (1.5 + rnd() * 1.4) * px;
    ctx.beginPath();
    ctx.moveTo(x, y);
    for (let k = 0; k < 8; k++) {
      x += (rnd() - 0.5) * 95 * px;
      y += (rnd() - 0.5) * 95 * px;
      ctx.lineTo(x, y);
    }
    ctx.stroke();
  }

  // Curved drift tire skid marks across corners and midfield lanes
  for (let i = 0; i < 26; i++) {
    const x = tx(-3200 + rnd() * 6400);
    const y = ty(-4200 + rnd() * 8400);
    const a = rnd() * Math.PI * 2;
    const len = (260 + rnd() * 680) * sc;
    const curve = (rnd() - 0.5) * 260 * sc;
    ctx.strokeStyle = `rgba(10,11,16,${0.18 + rnd() * 0.16})`;
    ctx.lineWidth = 15 * sc;
    for (const off of [-28 * sc, 28 * sc]) {
      ctx.beginPath();
      const ox = Math.cos(a + Math.PI / 2) * off;
      const oy = Math.sin(a + Math.PI / 2) * off;
      ctx.moveTo(x + ox, y + oy);
      ctx.quadraticCurveTo(
        x + ox + Math.cos(a) * len * 0.5 + curve,
        y + oy + Math.sin(a) * len * 0.5,
        x + ox + Math.cos(a) * len,
        y + oy + Math.sin(a) * len
      );
      ctx.stroke();
    }
  }

  // ---- 2. Darkened Wall-Curb Gutter Apron, Storm Drain Grates & Cast-Iron Tokyo Manhole Covers ----
  const addEdgeShade = (x0: number, y0: number, x1: number, y1: number, rx: number, ry: number, rw: number, rh: number) => {
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, 'rgba(8,10,18,0.52)');
    g.addColorStop(1, 'rgba(8,10,18,0)');
    ctx.fillStyle = g;
    ctx.fillRect(rx, ry, rw, rh);
  };
  const apronX = 360 * sc;
  const apronY = 260 * sc;
  addEdgeShade(0, 0, apronX, 0, 0, 0, apronX, h);
  addEdgeShade(w, 0, w - apronX, 0, w - apronX, 0, apronX, h);
  addEdgeShade(0, 0, 0, apronY, 0, 0, w, apronY);
  addEdgeShade(0, h, 0, h - apronY, 0, h - apronY, w, apronY);

  // Slotted cast-iron storm drain grates along outer sidewall gutters
  const drawStormDrain = (xUU: number, zUU: number) => {
    const cx = tx(xUU);
    const cy = ty(zUU);
    const dw = 116 * sc;
    const dh = 240 * sc;
    ctx.save();
    ctx.fillStyle = '#12151d';
    ctx.fillRect(cx - dw / 2, cy - dh / 2, dw, dh);
    ctx.strokeStyle = '#5c667a';
    ctx.lineWidth = 2.6 * px;
    ctx.strokeRect(cx - dw / 2, cy - dh / 2, dw, dh);
    ctx.fillStyle = '#384052';
    const slots = 10;
    for (let s = 0; s < slots; s++) {
      const sy = cy - dh / 2 + 5 * px + (s * (dh - 10 * px)) / slots;
      ctx.fillRect(cx - dw / 2 + 4 * px, sy, dw - 8 * px, 3.2 * px);
    }
    ctx.fillRect(cx - 2 * px, cy - dh / 2 + 3 * px, 4 * px, dh - 6 * px);
    ctx.restore();
  };
  for (const side of [-1, 1]) {
    for (const zUU of [-3072, -1536, 1536, 3072]) {
      drawStormDrain(side * 3920, zUU);
    }
  }

  // Detailed circular Tokyo cast-iron manhole covers (concentric geometric rings + radial ribs)
  const drawManhole = (xUU: number, zUU: number) => {
    const cx = tx(xUU);
    const cy = ty(zUU);
    const r = 114 * sc;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = '#181c26';
    ctx.beginPath();
    ctx.arc(0, 0, r + 4 * px, 0, Math.PI * 2);
    ctx.fill();
    ctx.fillStyle = '#40485a';
    ctx.beginPath();
    ctx.arc(0, 0, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = '#737f99';
    ctx.lineWidth = 2.4 * px;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.9, 0, Math.PI * 2);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(18,22,32,0.78)';
    ctx.lineWidth = 1.8 * px;
    for (let k = 0; k < 16; k++) {
      const a = (k / 16) * Math.PI * 2;
      ctx.beginPath();
      ctx.moveTo(Math.cos(a) * r * 0.34, Math.sin(a) * r * 0.34);
      ctx.lineTo(Math.cos(a) * r * 0.86, Math.sin(a) * r * 0.86);
      ctx.stroke();
    }
    ctx.strokeStyle = '#68748c';
    ctx.lineWidth = 2.2 * px;
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.62, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.36, 0, Math.PI * 2);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.14, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  };
  for (const [mx, mz] of [
    [-2580, -2450],
    [2580, 2450],
    [-2640, 1780],
    [2640, -1780],
    [-1980, -3560],
    [1980, 3560],
  ] as Array<[number, number]>) {
    drawManhole(mx, mz);
  }

  // ---- 3. Neo Tokyo Corner Hazard Gore Zones (導流帯 — bold yellow diagonal hatching in all 4 corners) ----
  const ROAD_WHITE = 'rgba(244, 248, 255, 0.94)';
  const ROAD_WHITE_SOFT = 'rgba(232, 240, 252, 0.72)';
  const ROAD_YELLOW = 'rgba(248, 192, 46, 0.92)';
  const ROAD_YELLOW_SOFT = 'rgba(246, 186, 42, 0.72)';
  const ORANGE_NEON = 'rgba(255, 126, 36, 0.92)';
  const ORANGE_SOFT = 'rgba(255, 126, 36, 0.40)';
  const BLUE_NEON = 'rgba(42, 178, 255, 0.92)';
  const BLUE_SOFT = 'rgba(42, 178, 255, 0.40)';

  const drawCornerGore = (sx: number, sz: number) => {
    ctx.save();
    ctx.beginPath();
    ctx.moveTo(tx(sx * 2944), ty(sz * 4960));
    ctx.lineTo(tx(sx * 3840), ty(sz * 3968));
    ctx.lineTo(tx(sx * 3420), ty(sz * 3460));
    ctx.lineTo(tx(sx * 2380), ty(sz * 4520));
    ctx.closePath();
    ctx.fillStyle = 'rgba(18, 21, 30, 0.42)';
    ctx.fill();
    ctx.save();
    ctx.clip();
    ctx.strokeStyle = ROAD_YELLOW_SOFT;
    ctx.lineWidth = 36 * sc;
    const step = 128 * sc;
    const xMin = Math.min(tx(sx * 2200), tx(sx * 4000));
    const yMin = Math.min(ty(sz * 3300), ty(sz * 5100));
    const yMax = Math.max(ty(sz * 3300), ty(sz * 5100));
    const span = yMax - yMin;
    for (let d = -span; d < span * 2.2; d += step) {
      ctx.beginPath();
      if (sx * sz > 0) {
        ctx.moveTo(xMin + d, yMin);
        ctx.lineTo(xMin + d - span, yMax);
      } else {
        ctx.moveTo(xMin + d, yMin);
        ctx.lineTo(xMin + d + span, yMax);
      }
      ctx.stroke();
    }
    ctx.restore();
    ctx.strokeStyle = ROAD_YELLOW;
    ctx.lineWidth = 12 * sc;
    ctx.stroke();
    ctx.restore();
  };
  for (const sx of [-1, 1]) {
    for (const sz of [-1, 1]) {
      drawCornerGore(sx, sz);
    }
  }

  // ---- 4. Neo Tokyo Team-Colored Urban Expressway Curb Strips, Lane Chevrons & Goal Crease Hatching ----
  const boxW = 3200;
  const boxH = 1280;
  const innerW = RL_CONST.GOAL_HALF_WIDTH * 2;
  const innerH = 560;

  for (const [isOrange, softCol, strongCol] of [
    [true, ORANGE_SOFT, ORANGE_NEON],
    [false, BLUE_SOFT, BLUE_NEON],
  ] as Array<[boolean, string, string]>) {
    const dir = isOrange ? 1 : -1; // +1 going from orange end toward midfield
    const zEnd = isOrange ? -5120 : 5120;

    // Subtle team glow wash right inside the goal mouth & penalty approach
    const gMouth = ctx.createLinearGradient(0, ty(zEnd), 0, ty(zEnd + dir * 1450));
    gMouth.addColorStop(0, isOrange ? 'rgba(255, 122, 32, 0.34)' : 'rgba(38, 174, 255, 0.34)');
    gMouth.addColorStop(0.55, isOrange ? 'rgba(255, 122, 32, 0.09)' : 'rgba(38, 174, 255, 0.09)');
    gMouth.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = gMouth;
    ctx.fillRect(tx(-2200), Math.min(ty(zEnd), ty(zEnd + dir * 1450)), 4400 * sc, 1450 * sc);

    // Crisp team-colored expressway lane accent bars along outer road shoulders
    for (const sx of [-1, 1]) {
      ctx.fillStyle = softCol;
      const y0 = ty(zEnd + dir * 1260);
      const y1 = ty(zEnd + dir * 4620);
      ctx.fillRect(tx(sx * 3200) - 24 * sc, Math.min(y0, y1), 48 * sc, Math.abs(y1 - y0));
      ctx.fillStyle = strongCol;
      ctx.fillRect(tx(sx * 3200) - 6 * sc, Math.min(y0, y1), 12 * sc, Math.abs(y1 - y0));
    }

    // Subtle painted team-accented chevron ticks along the central approach corridor
    ctx.strokeStyle = softCol;
    ctx.lineWidth = 14 * sc;
    for (const zOff of [1620, 1820, 2020]) {
      const zy = ty(zEnd + dir * zOff);
      ctx.beginPath();
      ctx.moveTo(tx(-310), zy - dir * 75 * sc);
      ctx.lineTo(tx(0), zy + dir * 40 * sc);
      ctx.lineTo(tx(310), zy - dir * 75 * sc);
      ctx.stroke();
    }

    // Inner goal crease diagonal urban "KEEP CLEAR" hatching
    const gx0 = tx(-innerW / 2);
    const gy0 = Math.min(ty(zEnd), ty(zEnd + dir * innerH));
    const gw = innerW * sc;
    const gh = innerH * sc;
    ctx.save();
    ctx.beginPath();
    ctx.rect(gx0, gy0, gw, gh);
    ctx.clip();
    ctx.fillStyle = isOrange ? 'rgba(255, 122, 32, 0.16)' : 'rgba(38, 174, 255, 0.16)';
    ctx.fillRect(gx0, gy0, gw, gh);
    ctx.strokeStyle = softCol;
    ctx.lineWidth = 24 * sc;
    for (let d = -gh; d < gw + gh; d += 86 * sc) {
      ctx.beginPath();
      ctx.moveTo(gx0 + d, gy0);
      ctx.lineTo(gx0 + d - gh, gy0 + gh);
      ctx.stroke();
    }
    ctx.restore();

    // Outer penalty box corner brackets (team-accented)
    ctx.strokeStyle = strongCol;
    ctx.lineWidth = 12 * sc;
    const pyBox = ty(zEnd + dir * boxH);
    for (const sx of [-1, 1]) {
      const pxBox = tx(sx * (boxW / 2));
      ctx.beginPath();
      ctx.moveTo(pxBox - sx * 230 * sc, pyBox - dir * 28 * sc);
      ctx.lineTo(pxBox - sx * 28 * sc, pyBox - dir * 28 * sc);
      ctx.lineTo(pxBox - sx * 28 * sc, pyBox - dir * 230 * sc);
      ctx.stroke();
    }
  }

  // ---- 5. Multi-Lane Japanese Expressway Lines (Double Yellow Shoulders + Dashed White Lanes + Road Studs) ----
  // Double solid yellow outer expressway lines separating main roadway from curb shoulders
  for (const sx of [-1, 1]) {
    const xInner = sx * 3040;
    const xOuter = sx * 3098;
    ctx.strokeStyle = ROAD_YELLOW;
    ctx.lineWidth = 15 * sc;
    for (const lx of [xInner, xOuter]) {
      ctx.beginPath();
      ctx.moveTo(tx(lx), ty(-3980));
      ctx.lineTo(tx(lx), ty(-640));
      ctx.moveTo(tx(lx), ty(640));
      ctx.lineTo(tx(lx), ty(3980));
      ctx.stroke();
    }
  }

  // Crisp dashed white lane dividers running lengthwise (4-lane Tokyo avenue at x = ±1024 and ±2048)
  for (const lx of [-2048, -1024, 1024, 2048]) {
    const dashLen = 280;
    const gapLen = 240;
    for (let z = -3760; z < 3680; z += dashLen + gapLen) {
      const zMid = z + dashLen * 0.5;
      if (Math.abs(zMid) < 1520) continue;
      if (Math.abs(lx) <= 1650 && Math.abs(zMid) > 3720) continue;
      ctx.fillStyle = ROAD_WHITE_SOFT;
      ctx.fillRect(tx(lx) - 9 * sc, ty(z), 18 * sc, dashLen * sc);
      // Reflective cat's-eye road stud centered in the gap between dashes
      const zStud = z + dashLen + gapLen * 0.5;
      if (Math.abs(zStud) > 1520 && Math.abs(zStud) < 3700) {
        ctx.fillStyle = 'rgba(255, 245, 210, 0.78)';
        ctx.fillRect(tx(lx) - 10 * sc, ty(zStud) - 10 * sc, 20 * sc, 20 * sc);
      }
    }
  }

  // Double-yellow center road spine divider between penalty box and midfield crosswalk
  ctx.fillStyle = ROAD_YELLOW_SOFT;
  for (const [zStart, zEnd] of [
    [-3560, -1620],
    [1620, 3560],
  ] as Array<[number, number]>) {
    for (let z = zStart; z < zEnd - 120; z += 420) {
      for (const ox of [-20, 20]) {
        ctx.fillRect(tx(ox) - 7 * sc, ty(z), 14 * sc, 230 * sc);
      }
    }
  }

  // ---- 6. Shibuya-Style Zebra Crosswalks (横断歩道), Stop Lines (停止線) & Diamond Warning Markers (◇) ----
  const drawHorizontalCrosswalk = (zCenter: number) => {
    const barW = 94;
    const stepX = 198;
    const barH = 330;
    ctx.fillStyle = ROAD_WHITE;
    for (let x = -2860; x <= 2860 - barW; x += stepX) {
      ctx.fillRect(tx(x), ty(zCenter - barH / 2), barW * sc, barH * sc);
    }
    // Bold white stop bar (停止線) on the approaching side of each crosswalk
    const stopZ = zCenter > 0 ? zCenter + 275 : zCenter - 275;
    ctx.fillStyle = ROAD_WHITE;
    ctx.fillRect(tx(-2940), ty(stopZ) - 16 * sc, 5880 * sc, 32 * sc);
  };
  drawHorizontalCrosswalk(-1240);
  drawHorizontalCrosswalk(1240);

  // Side-avenue vertical crosswalks at midfield (flanking the center circle left & right)
  const drawVerticalCrosswalk = (xCenter: number) => {
    const barH = 76;
    const stepZ = 160;
    const barW = 248;
    ctx.fillStyle = ROAD_WHITE_SOFT;
    for (let z = -880; z <= 880 - barH; z += stepZ) {
      if (Math.abs(z + barH / 2) < 62) continue; // keep midfield line crisp
      ctx.fillRect(tx(xCenter - barW / 2), ty(z), barW * sc, barH * sc);
    }
  };
  drawVerticalCrosswalk(-2480);
  drawVerticalCrosswalk(2480);

  // Authentic Japanese crosswalk-ahead diamond road markings (◇) painted before each crossing
  const drawCrosswalkDiamond = (xUU: number, zUU: number) => {
    const cx = tx(xUU);
    const cy = ty(zUU);
    const rx = 64 * sc;
    const ry = 138 * sc;
    ctx.save();
    ctx.strokeStyle = ROAD_WHITE_SOFT;
    ctx.lineWidth = 18 * sc;
    ctx.beginPath();
    ctx.moveTo(cx, cy - ry);
    ctx.lineTo(cx + rx, cy);
    ctx.lineTo(cx, cy + ry);
    ctx.lineTo(cx - rx, cy);
    ctx.closePath();
    ctx.stroke();
    ctx.restore();
  };
  for (const dz of [-1, 1]) {
    drawCrosswalkDiamond(-512, dz * 2220);
    drawCrosswalkDiamond(512, dz * 2220);
  }

  // ---- 7. Painted Japanese Road Lane Arrows & Authentic Street Stencils ----
  const drawRoadArrow = (xUU: number, zUU: number, dirZ: number, turnDir: -1 | 0 | 1 = 0) => {
    ctx.save();
    ctx.translate(tx(xUU), ty(zUU));
    if (dirZ < 0) ctx.rotate(Math.PI);
    ctx.fillStyle = ROAD_WHITE;
    ctx.beginPath();
    ctx.moveTo(-28 * sc, -188 * sc);
    ctx.lineTo(28 * sc, -188 * sc);
    ctx.lineTo(28 * sc, 56 * sc);
    ctx.lineTo(88 * sc, 56 * sc);
    ctx.lineTo(0, 208 * sc);
    ctx.lineTo(-88 * sc, 56 * sc);
    ctx.lineTo(-28 * sc, 56 * sc);
    ctx.closePath();
    ctx.fill();
    if (turnDir !== 0) {
      // Classic Japanese combined straight + turn lane arrow
      ctx.beginPath();
      ctx.moveTo(turnDir * 24 * sc, -62 * sc);
      ctx.lineTo(turnDir * 100 * sc, -62 * sc);
      ctx.lineTo(turnDir * 100 * sc, -98 * sc);
      ctx.lineTo(turnDir * 174 * sc, -30 * sc);
      ctx.lineTo(turnDir * 100 * sc, 38 * sc);
      ctx.lineTo(turnDir * 100 * sc, 2 * sc);
      ctx.lineTo(turnDir * 24 * sc, 2 * sc);
      ctx.closePath();
      ctx.fill();
    }
    ctx.restore();
  };

  for (const dirZ of [1, -1]) {
    const zNear = dirZ > 0 ? -2580 : 2580;
    drawRoadArrow(-1536, zNear, dirZ, 0);
    drawRoadArrow(1536, zNear, dirZ, 0);
    drawRoadArrow(-512, dirZ > 0 ? -3120 : 3120, dirZ, 0);
    drawRoadArrow(512, dirZ > 0 ? -3120 : 3120, dirZ, 0);
    drawRoadArrow(-2560, dirZ > 0 ? -2960 : 2960, dirZ, 1);
    drawRoadArrow(2560, dirZ > 0 ? -2960 : 2960, dirZ, -1);
  }

  // Painted Japanese road stencils (止まれ = STOP, 注意 = CAUTION, 40 speed oval, NEO TOKYO / ネオ東京)
  const drawRoadText = (
    text: string,
    xUU: number,
    zUU: number,
    rotRad: number,
    fontPxUU: number,
    color: string,
    stretchY = 1.35
  ) => {
    ctx.save();
    ctx.translate(tx(xUU), ty(zUU));
    ctx.rotate(rotRad);
    ctx.scale(1, stretchY);
    ctx.font = `900 ${Math.round(fontPxUU * sc)}px "Noto Sans JP", "Hiragino Kaku Gothic ProN", "Yu Gothic", "Inter", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = color;
    ctx.fillText(text, 0, 0);
    ctx.restore();
  };

  // "止まれ" (STOP) stenciled crisply before the crosswalk stop bars in both halves
  drawRoadText('止まれ', -1536, -1870, Math.PI, 162, ROAD_WHITE_SOFT, 1.32);
  drawRoadText('止まれ', 1536, -1870, Math.PI, 162, ROAD_WHITE_SOFT, 1.32);
  drawRoadText('止まれ', -1536, 1870, 0, 162, ROAD_WHITE_SOFT, 1.32);
  drawRoadText('止まれ', 1536, 1870, 0, 162, ROAD_WHITE_SOFT, 1.32);

  // Amber "注意" (CAUTION) stenciled on outer corner approaches
  drawRoadText('注意', -2560, 1870, 0, 140, ROAD_YELLOW_SOFT, 1.25);
  drawRoadText('注意', 2560, -1870, Math.PI, 140, ROAD_YELLOW_SOFT, 1.25);

  // "40" Tokyo yellow-ringed speed-limit oval stencils in opposite outer lanes
  const drawSpeedOval = (xUU: number, zUU: number, rotRad: number) => {
    ctx.save();
    ctx.translate(tx(xUU), ty(zUU));
    ctx.rotate(rotRad);
    ctx.strokeStyle = ROAD_YELLOW;
    ctx.lineWidth = 15 * sc;
    ctx.beginPath();
    ctx.ellipse(0, 0, 160 * sc, 236 * sc, 0, 0, Math.PI * 2);
    ctx.stroke();
    ctx.font = `900 ${Math.round(176 * sc)}px "Chakra Petch", "Inter", sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = ROAD_WHITE;
    ctx.fillText('40', 0, 8 * sc);
    ctx.restore();
  };
  drawSpeedOval(-2560, -1880, Math.PI);
  drawSpeedOval(2560, 1880, 0);

  // Sleek "NEO TOKYO" & "ネオ東京" curb-side road branding along outer shoulders
  drawRoadText('NEO TOKYO', -3540, -2100, -Math.PI / 2, 132, 'rgba(255, 144, 62, 0.58)', 1.05);
  drawRoadText('ネオ東京', 3540, -2100, Math.PI / 2, 138, 'rgba(255, 144, 62, 0.58)', 1.05);
  drawRoadText('ネオ東京', -3540, 2100, -Math.PI / 2, 138, 'rgba(64, 194, 255, 0.58)', 1.05);
  drawRoadText('NEO TOKYO', 3540, 2100, Math.PI / 2, 132, 'rgba(64, 194, 255, 0.58)', 1.05);

  // ---- 8. Big Boost Pad Technical Target Rings (exact RocketSim coordinates) ----
  const drawBoostRing = (xUU: number, zUU: number, accent: string) => {
    const cx = tx(xUU);
    const cy = ty(zUU);
    const rOuter = 236 * sc;
    const rInner = 170 * sc;
    ctx.save();
    ctx.translate(cx, cy);
    ctx.fillStyle = 'rgba(14, 17, 26, 0.48)';
    ctx.beginPath();
    ctx.arc(0, 0, rOuter, 0, Math.PI * 2);
    ctx.fill();
    ctx.strokeStyle = accent;
    ctx.lineWidth = 12 * sc;
    for (let k = 0; k < 4; k++) {
      const a0 = (k * Math.PI) / 2 + 0.22;
      const a1 = ((k + 1) * Math.PI) / 2 - 0.22;
      ctx.beginPath();
      ctx.arc(0, 0, rOuter, a0, a1);
      ctx.stroke();
    }
    ctx.strokeStyle = ROAD_WHITE_SOFT;
    ctx.lineWidth = 7 * sc;
    ctx.beginPath();
    ctx.arc(0, 0, rInner, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  };
  drawBoostRing(-3072, -4096, ORANGE_NEON);
  drawBoostRing(3072, -4096, ORANGE_NEON);
  drawBoostRing(-3072, 4096, BLUE_NEON);
  drawBoostRing(3072, 4096, BLUE_NEON);
  drawBoostRing(-3584, 0, ROAD_YELLOW);
  drawBoostRing(3584, 0, ROAD_YELLOW);

  // ---- 9. Neo Tokyo Center Intersection Crest + Regulation Pitch Markings ----
  const centerR = 1024 * sc;
  const cxMid = w / 2;
  const cyMid = h / 2;

  ctx.save();
  ctx.translate(cxMid, cyMid);
  // Subtle darker tarmac roundabout pad inside center circle
  ctx.fillStyle = 'rgba(16, 20, 30, 0.34)';
  ctx.beginPath();
  ctx.arc(0, 0, centerR, 0, Math.PI * 2);
  ctx.fill();

  // Team-split inner cyber-urban semi-arcs (Orange top half, Blue bottom half)
  ctx.lineWidth = 24 * sc;
  ctx.strokeStyle = ORANGE_NEON;
  ctx.beginPath();
  ctx.arc(0, 0, centerR * 0.84, Math.PI + 0.14, Math.PI * 2 - 0.14);
  ctx.stroke();
  ctx.strokeStyle = BLUE_NEON;
  ctx.beginPath();
  ctx.arc(0, 0, centerR * 0.84, 0.14, Math.PI - 0.14);
  ctx.stroke();

  // Technical segmented inner ring + 24 amber compass ticks
  ctx.strokeStyle = ROAD_WHITE_SOFT;
  ctx.lineWidth = 9 * sc;
  ctx.setLineDash([44 * sc, 28 * sc]);
  ctx.beginPath();
  ctx.arc(0, 0, centerR * 0.62, 0, Math.PI * 2);
  ctx.stroke();
  ctx.setLineDash([]);

  ctx.strokeStyle = ROAD_YELLOW;
  ctx.lineWidth = 8 * sc;
  for (let k = 0; k < 24; k++) {
    const a = (k / 24) * Math.PI * 2;
    const r0 = centerR * (k % 3 === 0 ? 0.67 : 0.72);
    const r1 = centerR * 0.78;
    ctx.beginPath();
    ctx.moveTo(Math.cos(a) * r0, Math.sin(a) * r0);
    ctx.lineTo(Math.cos(a) * r1, Math.sin(a) * r1);
    ctx.stroke();
  }

  // Chamfered octagon Tokyo intersection core emblem
  ctx.beginPath();
  for (let k = 0; k < 8; k++) {
    const a = (k * Math.PI) / 4 + Math.PI / 8;
    const ox = Math.cos(a) * centerR * 0.34;
    const oy = Math.sin(a) * centerR * 0.34;
    if (k === 0) ctx.moveTo(ox, oy);
    else ctx.lineTo(ox, oy);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.fill();
  ctx.strokeStyle = ROAD_WHITE_SOFT;
  ctx.lineWidth = 9 * sc;
  ctx.stroke();
  ctx.restore();

  // Crisp regulation white pitch boundary, midfield line, center circle & penalty boxes
  const padX = 256 * sc;
  const padY = 160 * sc;
  const cornerX = 2944 * sc;
  const cornerY = 3968 * sc;

  ctx.strokeStyle = 'rgba(246, 250, 255, 0.96)';
  ctx.lineWidth = 15 * sc;
  ctx.beginPath();
  ctx.moveTo(cxMid - cornerX + 24 * sc, padY);
  ctx.lineTo(cxMid + cornerX - 24 * sc, padY);
  ctx.lineTo(w - padX, cyMid - cornerY + 24 * sc);
  ctx.lineTo(w - padX, cyMid + cornerY - 24 * sc);
  ctx.lineTo(cxMid + cornerX - 24 * sc, h - padY);
  ctx.lineTo(cxMid - cornerX + 24 * sc, h - padY);
  ctx.lineTo(padX, cyMid + cornerY - 24 * sc);
  ctx.lineTo(padX, cyMid - cornerY + 24 * sc);
  ctx.closePath();
  ctx.stroke();

  // Midfield line (crisp white + amber flanking stripes outside the center circle)
  ctx.strokeStyle = ROAD_YELLOW_SOFT;
  ctx.lineWidth = 8 * sc;
  for (const oz of [-42, 42]) {
    ctx.beginPath();
    ctx.moveTo(padX, ty(oz));
    ctx.lineTo(cxMid - centerR - 20 * sc, ty(oz));
    ctx.moveTo(cxMid + centerR + 20 * sc, ty(oz));
    ctx.lineTo(w - padX, ty(oz));
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(246, 250, 255, 0.96)';
  ctx.lineWidth = 15 * sc;
  ctx.beginPath();
  ctx.moveTo(padX, cyMid);
  ctx.lineTo(w - padX, cyMid);
  ctx.stroke();

  // Center circle & crisp kickoff spot
  ctx.beginPath();
  ctx.arc(cxMid, cyMid, centerR, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(cxMid, cyMid, 50 * sc, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
  ctx.beginPath();
  ctx.arc(cxMid, cyMid, 22 * sc, 0, Math.PI * 2);
  ctx.fill();

  // Penalty boxes, inner goal creases & penalty arcs
  const boxWpx = boxW * sc;
  const boxHpx = boxH * sc;
  const innerWpx = innerW * sc;
  const innerHpx = innerH * sc;
  ctx.strokeStyle = 'rgba(246, 250, 255, 0.94)';
  ctx.lineWidth = 14 * sc;
  ctx.strokeRect((w - boxWpx) / 2, 0, boxWpx, boxHpx);
  ctx.strokeRect((w - innerWpx) / 2, 0, innerWpx, innerHpx);
  ctx.strokeRect((w - boxWpx) / 2, h - boxHpx, boxWpx, boxHpx);
  ctx.strokeRect((w - innerWpx) / 2, h - innerHpx, innerWpx, innerHpx);

  ctx.beginPath();
  ctx.arc(cxMid, boxHpx, 296 * sc, 0, Math.PI);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(cxMid, h - boxHpx, 296 * sc, Math.PI, Math.PI * 2);
  ctx.stroke();

  // ---- 10. Subtle Paint Micro-Scuff Pass (blends crisp vector paint naturally onto real wet tarmac) ----
  for (let i = 0; i < 22000; i++) {
    const x = rnd() * w;
    const y = rnd() * h;
    ctx.fillStyle = `rgba(52, 57, 68, ${0.18 + rnd() * 0.26})`;
    const r = (1 + rnd() * 2.0) * px;
    ctx.fillRect(x, y, r, r);
  }

  // ---- 11. Bright Illuminated Team Goal-Line Thresholds (drawn clean on top) ----
  ctx.strokeStyle = '#ff8a2b';
  ctx.lineWidth = 24 * sc;
  ctx.beginPath();
  ctx.moveTo((w - innerWpx) / 2, 9 * sc);
  ctx.lineTo((w + innerWpx) / 2, 9 * sc);
  ctx.stroke();

  ctx.strokeStyle = '#38bdf8';
  ctx.beginPath();
  ctx.moveTo((w - innerWpx) / 2, h - 9 * sc);
  ctx.lineTo((w + innerWpx) / 2, h - 9 * sc);
  ctx.stroke();
}

function createPitchTexture(surface: 'turf' | 'tarmac' = 'turf'): THREE.CanvasTexture {
  const w = surface === 'tarmac' ? 3200 : 1024;
  const h = surface === 'tarmac' ? 4000 : 1280;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  if (surface === 'tarmac') {
    drawNeoTokyoFloor(ctx, w, h);
    const map = new THREE.CanvasTexture(canvas);
    map.flipY = false;
    map.anisotropy = 16;
    map.colorSpace = THREE.SRGBColorSpace;
    return map;
  }

  // Mowed grass: alternating light/dark bands with natural colour variation
  const stripeCount = 20;
  const stripeH = h / stripeCount;
  for (let i = 0; i < stripeCount; i++) {
    const g = ctx.createLinearGradient(0, i * stripeH, 0, (i + 1) * stripeH);
    if (i % 2 === 0) {
      g.addColorStop(0, '#22773f');
      g.addColorStop(1, '#1f6f3b');
    } else {
      g.addColorStop(0, '#34a058');
      g.addColorStop(1, '#2f9653');
    }
    ctx.fillStyle = g;
    ctx.fillRect(0, i * stripeH, w, stripeH + 1);
  }
  // Large soft patches of lighter/darker/yellower grass so it doesn't look flat
  {
    let seed = 777;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    for (let i = 0; i < 90; i++) {
      const x = rnd() * w;
      const y = rnd() * h;
      const r = 40 + rnd() * 160;
      const gr = ctx.createRadialGradient(x, y, 0, x, y, r);
      const kind = rnd();
      const col = kind < 0.4 ? '10, 50, 20' : kind < 0.75 ? '120, 200, 110' : '170, 175, 80';
      gr.addColorStop(0, `rgba(${col}, ${0.06 + rnd() * 0.07})`);
      gr.addColorStop(1, `rgba(${col}, 0)`);
      ctx.fillStyle = gr;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
  }

  // Subtle cross-mowed longitudinal checker lanes (16 lanes) for clear lateral speed & depth cues
  const laneCount = 16;
  for (let i = 0; i < laneCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255, 255, 255, 0.048)' : 'rgba(6, 30, 14, 0.042)';
    ctx.fillRect((i * w) / laneCount, 0, w / laneCount, h);
  }

  // Organic grass-blade micro-detail for close-up ground speed sensation
  for (let i = 0; i < 24000; i++) {
    const x = (i * 2657 + (i % 7) * 13) % w;
    const y = (i * 4423 + (i % 11) * 17) % h;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(245,255,235,0.052)' : 'rgba(6, 28, 14, 0.068)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Subtle darkened ramp-transition apron along pitch edge right before the opaque kickboard lip
  const rampApronX = (280 / 8192) * w;
  const rampApronY = (200 / 10240) * h;
  const addEdgeShade = (x0: number, y0: number, x1: number, y1: number, rx: number, ry: number, rw: number, rh: number) => {
    const g = ctx.createLinearGradient(x0, y0, x1, y1);
    g.addColorStop(0, 'rgba(6, 22, 14, 0.30)');
    g.addColorStop(1, 'rgba(6, 22, 14, 0)');
    ctx.fillStyle = g;
    ctx.fillRect(rx, ry, rw, rh);
  };
  addEdgeShade(0, 0, rampApronX * 1.4, 0, 0, 0, rampApronX * 1.4, h);
  addEdgeShade(w, 0, w - rampApronX * 1.4, 0, w - rampApronX * 1.4, 0, rampApronX * 1.4, h);
  addEdgeShade(0, 0, 0, rampApronY * 1.5, 0, 0, w, rampApronY * 1.5);
  addEdgeShade(0, h, 0, h - rampApronY * 1.5, 0, h - rampApronY * 1.5, w, rampApronY * 1.5);

  // Authentic subtle turf wear around kickoff circle & goal creases
  const wearSpots: Array<[number, number, number]> = [
    [w / 2, h / 2, 68],
    [w / 2, 62, 118],
    [w / 2, h - 62, 118],
  ];
  for (const [cx, cy, r] of wearSpots) {
    const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
    g.addColorStop(0, 'rgba(150, 152, 92, 0.16)');
    g.addColorStop(1, 'rgba(150, 152, 92, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Subtle team-zone color washes near each goal mouth
  const orangeGrad = ctx.createLinearGradient(0, 0, 0, h * 0.22);
  orangeGrad.addColorStop(0, 'rgba(249, 115, 22, 0.24)');
  orangeGrad.addColorStop(0.55, 'rgba(249, 115, 22, 0.06)');
  orangeGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');
  ctx.fillStyle = orangeGrad;
  ctx.fillRect(0, 0, w, h * 0.22);

  const blueGrad = ctx.createLinearGradient(0, h, 0, h * 0.78);
  blueGrad.addColorStop(0, 'rgba(14, 165, 233, 0.26)');
  blueGrad.addColorStop(0.55, 'rgba(14, 165, 233, 0.06)');
  blueGrad.addColorStop(1, 'rgba(14, 165, 233, 0)');
  ctx.fillStyle = blueGrad;
  ctx.fillRect(0, h * 0.78, w, h * 0.22);

  // Subtle quarter-field & sideline depth ticks
  const padX = (256 / 8192) * w;
  const padY = (160 / 10240) * h;
  ctx.strokeStyle = 'rgba(240, 255, 246, 0.18)';
  ctx.lineWidth = 2.5;
  for (const frac of [0.25, 0.75]) {
    const y = h * frac;
    ctx.beginPath();
    ctx.moveTo(padX + 18, y);
    ctx.lineTo(w - padX - 18, y);
    ctx.stroke();
  }
  ctx.strokeStyle = 'rgba(240, 255, 246, 0.30)';
  ctx.lineWidth = 3;
  for (let i = 1; i < 8; i++) {
    if (i === 4) continue;
    const y = (h * i) / 8;
    ctx.beginPath();
    ctx.moveTo(padX + 4, y);
    ctx.lineTo(padX + 26, y);
    ctx.moveTo(w - padX - 26, y);
    ctx.lineTo(w - padX - 4, y);
    ctx.stroke();
  }

  // Subtle geometric center-pitch stadium crest
  const centerR = (1024 / 8192) * w;
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.18)';
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.arc(0, 0, centerR * 0.62, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3 - Math.PI / 6;
    const px = Math.cos(a) * centerR * 0.42;
    const py = Math.sin(a) * centerR * 0.42;
    if (k === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.06)';
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Crisp regulation white pitch lines
  ctx.strokeStyle = 'rgba(248, 254, 250, 0.94)';
  ctx.lineWidth = 6.5;

  const cornerX = (2944 / 4096) * (w / 2);
  const cornerY = (3968 / 5120) * (h / 2);
  ctx.beginPath();
  ctx.moveTo(w / 2 - cornerX + 12, padY);
  ctx.lineTo(w / 2 + cornerX - 12, padY);
  ctx.lineTo(w - padX, h / 2 - cornerY + 12);
  ctx.lineTo(w - padX, h / 2 + cornerY - 12);
  ctx.lineTo(w / 2 + cornerX - 12, h - padY);
  ctx.lineTo(w / 2 - cornerX + 12, h - padY);
  ctx.lineTo(padX, h / 2 + cornerY - 12);
  ctx.lineTo(padX, h / 2 - cornerY + 12);
  ctx.closePath();
  ctx.stroke();

  ctx.beginPath();
  ctx.moveTo(padX, h / 2);
  ctx.lineTo(w - padX, h / 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(w / 2, h / 2, centerR, 0, Math.PI * 2);
  ctx.stroke();

  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 15, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.98)';
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 7.5, 0, Math.PI * 2);
  ctx.fill();

  // Penalty boxes & goal creases
  const boxW = (3200 / 8192) * w;
  const boxH = (1280 / 10240) * h;
  const innerW = ((RL_CONST.GOAL_HALF_WIDTH * 2) / 8192) * w;
  const innerH = (560 / 10240) * h;

  ctx.strokeRect((w - boxW) / 2, 0, boxW, boxH);
  ctx.strokeRect((w - innerW) / 2, 0, innerW, innerH);
  ctx.strokeRect((w - boxW) / 2, h - boxH, boxW, boxH);
  ctx.strokeRect((w - innerW) / 2, h - innerH, innerW, innerH);

  ctx.beginPath();
  ctx.arc(w / 2, boxH, 74, 0, Math.PI);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(w / 2, h - boxH, 74, Math.PI, Math.PI * 2);
  ctx.stroke();

  // Illuminated team goal-line thresholds
  ctx.strokeStyle = '#fb923c';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo((w - innerW) / 2, 4);
  ctx.lineTo((w + innerW) / 2, 4);
  ctx.stroke();

  ctx.strokeStyle = '#38bdf8';
  ctx.beginPath();
  ctx.moveTo((w - innerW) / 2, h - 4);
  ctx.lineTo((w + innerW) / 2, h - 4);
  ctx.stroke();

  const map = new THREE.CanvasTexture(canvas);
  map.flipY = false;
  map.anisotropy = 4;
  map.colorSpace = THREE.SRGBColorSpace;
  return map;
}

/**
 * Opaque lower curved kickboard / pitch-wall transition lip texture (tag 5).
 * Gives a crisp solid architectural base where the arena wall meets the grass!
 */
function createOpaqueWallLipTexture(): THREE.CanvasTexture {
  const w = 256;
  const h = 128;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Solid composite stadium dasher-board / brushed architectural steel gradient
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0.0, '#1e2c3f');
  grad.addColorStop(0.22, '#2d3f57');
  grad.addColorStop(0.75, '#3b4f69');
  grad.addColorStop(1.0, '#28384e');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Fine brushed metallic panel texture
  for (let i = 0; i < 1800; i++) {
    const x = (i * 977) % w;
    const y = (i * 541) % h;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.04)' : 'rgba(6,12,22,0.06)';
    ctx.fillRect(x, y, 6, 1);
  }

  // Crisp vertical armor-panel expansion joints (enhances ground speed parallax!)
  ctx.strokeStyle = 'rgba(15, 23, 38, 0.72)';
  ctx.lineWidth = 3;
  for (let x = 0; x <= w; x += 64) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(203, 224, 245, 0.18)';
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(x + 2.5, 0);
    ctx.lineTo(x + 2.5, h);
    ctx.stroke();
    ctx.strokeStyle = 'rgba(15, 23, 38, 0.72)';
    ctx.lineWidth = 3;
  }

  // Horizontal structural ribs + subtle upper cap trim right below the hex glass wall
  ctx.fillStyle = 'rgba(12, 20, 32, 0.55)';
  ctx.fillRect(0, 0, w, 8);
  ctx.fillStyle = 'rgba(226, 238, 250, 0.28)';
  ctx.fillRect(0, h - 10, w, 4);
  ctx.fillStyle = 'rgba(148, 178, 210, 0.16)';
  ctx.fillRect(0, h * 0.48, w, 5);

  // Subtle recessed fasteners
  ctx.fillStyle = 'rgba(15, 23, 38, 0.65)';
  for (let x = 12; x < w; x += 64) {
    ctx.fillRect(x, 22, 4, 4);
    ctx.fillRect(x + 40, 22, 4, 4);
    ctx.fillRect(x, h - 26, 4, 4);
    ctx.fillRect(x + 40, h - 26, 4, 4);
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Iconic Rocket League hexagonal glass upper stadium wall texture.
 */
function createHexGlassWallTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = 'rgba(24, 52, 88, 0.24)';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(196, 230, 255, 0.46)';
  ctx.lineWidth = 2.4;
  const r = 32;
  const dx = r * 1.5;
  const dy = r * Math.sqrt(3);

  for (let row = -1; row <= Math.ceil(size / dy) + 1; row++) {
    for (let col = -1; col <= Math.ceil(size / dx) + 1; col++) {
      const cx = col * dx;
      const cy = row * dy + (col % 2 === 0 ? 0 : dy / 2);
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3;
        const px = cx + r * Math.cos(a);
        const py = cy + r * Math.sin(a);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }

  ctx.strokeStyle = 'rgba(222, 242, 255, 0.62)';
  ctx.lineWidth = 5.0;
  ctx.strokeRect(2.5, 2.5, size - 5.0, size - 5.0);

  ctx.strokeStyle = 'rgba(206, 234, 255, 0.22)';
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.moveTo(0, size * 0.5);
  ctx.lineTo(size, size * 0.5);
  ctx.stroke();

  const sheen = ctx.createLinearGradient(0, 0, 0, size);
  sheen.addColorStop(0, 'rgba(255,255,255,0.10)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.0)');
  sheen.addColorStop(1, 'rgba(160,210,255,0.08)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/**
 * Clearly legible Rocket League ceiling glass grid texture so ceiling height reads cleanly in aerials!
 */
function createCeilingHexTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = 'rgba(56, 128, 204, 0.20)';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(218, 244, 255, 0.78)';
  ctx.lineWidth = 3.2;
  const r = 32;
  const dx = r * 1.5;
  const dy = r * Math.sqrt(3);

  for (let row = -1; row <= Math.ceil(size / dy) + 1; row++) {
    for (let col = -1; col <= Math.ceil(size / dx) + 1; col++) {
      const cx = col * dx;
      const cy = row * dy + (col % 2 === 0 ? 0 : dy / 2);
      ctx.beginPath();
      for (let k = 0; k < 6; k++) {
        const a = (k * Math.PI) / 3;
        const px = cx + r * Math.cos(a);
        const py = cy + r * Math.sin(a);
        if (k === 0) ctx.moveTo(px, py);
        else ctx.lineTo(px, py);
      }
      ctx.closePath();
      ctx.stroke();
    }
  }

  ctx.strokeStyle = 'rgba(236, 250, 255, 0.92)';
  ctx.lineWidth = 6.0;
  ctx.strokeRect(3, 3, size - 6, size - 6);

  ctx.fillStyle = 'rgba(244, 252, 255, 0.95)';
  for (const [nx, ny] of [
    [6, 6],
    [size - 6, 6],
    [6, size - 6],
    [size - 6, size - 6],
  ]) {
    ctx.beginPath();
    ctx.arc(nx, ny, 5.5, 0, Math.PI * 2);
    ctx.fill();
  }

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Real netting: thin knotted cords on a fully transparent background (alpha-cutout, see-through). */
function createGoalNetTexture(cordColor: string): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  ctx.clearRect(0, 0, size, size);
  ctx.strokeStyle = cordColor;
  ctx.lineCap = 'round';
  ctx.lineWidth = 5;
  // Square mesh rotated 45deg (diamond), the classic goal-net weave
  const step = 64;
  for (let i = -size; i <= size * 2; i += step) {
    ctx.beginPath();
    ctx.moveTo(i, 0);
    ctx.lineTo(i + size, size);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(i, size);
    ctx.lineTo(i + size, 0);
    ctx.stroke();
  }
  // Knots where the cords cross
  ctx.fillStyle = cordColor;
  for (let x = 0; x <= size; x += step / 2) {
    for (let y = (x / (step / 2)) % 2 === 0 ? 0 : step / 2; y <= size; y += step) {
      ctx.beginPath();
      ctx.arc(x, y, 4.2, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createDropshotTileTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Clean dark metallic outer chamfer base (eliminates black gaps AND grazing-angle flicker!)
  ctx.fillStyle = '#0c1320';
  ctx.fillRect(0, 0, size, size);

  const cx = size * 0.5;
  const cy = size * 0.5;
  const drawHex = (r: number) => {
    ctx.beginPath();
    for (let k = 0; k < 6; k++) {
      // Pointy-top hex aligned with U = 0.5 + vx/(2*R), V = 0.5 + vz/(2*R) (angles 90, 30, -30...)
      const a = Math.PI * 0.5 - (k * Math.PI) / 3;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (k === 0) ctx.moveTo(px, py);
      else ctx.lineTo(px, py);
    }
    ctx.closePath();
  };

  // Bright bevel rim inside outer seam (tinted smoothly by per-instance Blue/Orange color!)
  drawHex(size * 0.488);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  // Inner armored Core 707 deck plate (slightly darker than the crisp glowing rim!)
  drawHex(size * 0.442);
  const grad = ctx.createRadialGradient(cx, cy, 8, cx, cy, size * 0.44);
  grad.addColorStop(0, '#c8d4e3');
  grad.addColorStop(0.78, '#9eb0c6');
  grad.addColorStop(1, '#7a8da6');
  ctx.fillStyle = grad;
  ctx.fill();

  // Subtle recessed inner hex seam & center reactor rivet
  drawHex(size * 0.30);
  ctx.strokeStyle = 'rgba(12, 20, 34, 0.36)';
  ctx.lineWidth = 4;
  ctx.stroke();

  ctx.strokeStyle = 'rgba(255, 255, 255, 0.24)';
  ctx.lineWidth = 2.5;
  ctx.beginPath();
  ctx.arc(cx, cy, size * 0.11, 0, Math.PI * 2);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  tex.generateMipmaps = true;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  return tex;
}

function createGlowSpriteTexture(innerColor: string, midColor: string): THREE.CanvasTexture {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 2, size / 2, size / 2, size / 2);
  g.addColorStop(0, innerColor);
  g.addColorStop(0.32, midColor);
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class ArenaRenderer {
  public readonly group = new THREE.Group();
  private soccarGroup = new THREE.Group();
  private dropshotGroup = new THREE.Group();
  private padGroup = new THREE.Group();
  private hoopsGroup = buildHoopsArena();

  private wireframeOverlay: THREE.LineSegments | null = null;
  private dsWireframeOverlay: THREE.LineSegments | null = null;
  private crowdPoints: THREE.Points | null = null;
  private ceilMesh: THREE.Mesh | null = null;
  private pylonHalos: THREE.Sprite[] = [];
  private pulseTime = 0;
  private currentTheme: MapLightingTheme = 'day';
  /** Original neon city backdrop shown only in the 'neon' theme */
  public readonly neonSkyline = new NeonSkyline();
  /** Snow layer with drivable tracks, shown in the 'snow' theme on soccar-shaped arenas */
  public readonly snow = new SnowField();
  /** Alpine valley backdrop (mountains, forests, village, ski area...) for the 'snow' theme */
  public readonly winter = new WinterScenery();
  private turfTex: THREE.CanvasTexture | null = null;
  private tarmacTex: THREE.CanvasTexture | null = null;
  private groundDetail: { value: THREE.Texture | null } = { value: null };
  private groundDetailStrength = { value: 0.55 };
  private tarmacGloss = { value: 0.0 };
  private grassDetailTex: THREE.Texture | null = null;
  private asphaltDetailTex: THREE.Texture | null = null;
  private currentMode: GameModeId = 'soccar';

  // Theme-controlled materials & sky shader uniforms (switched in O(1) without rebuilding!)
  private skyMat!: THREE.ShaderMaterial;
  private pitchMat!: THREE.MeshLambertMaterial;
  private wallMat!: THREE.MeshBasicMaterial;
  private lipMat!: THREE.MeshLambertMaterial;
  private ceilingMat!: THREE.MeshBasicMaterial;
  private concreteMat!: THREE.MeshLambertMaterial;
  private standTierMat!: THREE.MeshLambertMaterial;
  private steelMat!: THREE.MeshLambertMaterial;
  private pylonGlowMat!: THREE.SpriteMaterial;
  private cueMat!: THREE.MeshBasicMaterial;

  // Instanced boost pad visuals (7 draw calls total for all 34 pads)
  private bigBaseInst!: THREE.InstancedMesh;
  private smallBaseInst!: THREE.InstancedMesh;
  private bigOrbInst!: THREE.InstancedMesh;
  private smallOrbInst!: THREE.InstancedMesh;
  private bigRingInst!: THREE.InstancedMesh;
  private smallRingInst!: THREE.InstancedMesh;
  private haloInst!: THREE.InstancedMesh;
  private beamInst!: THREE.InstancedMesh;

  // Dropshot Core 707 exact instanced tiles:
  // 114 full-hex prisms (rows 1..6) + 26 clipped Row-0 half-hex prisms + broken-hole outline rims (4 draw calls total!)
  private dsLipMat: THREE.MeshLambertMaterial | null = null;
  private dsWallMat: THREE.MeshBasicMaterial | null = null;
  private dsFullTileInst: THREE.InstancedMesh | null = null;
  private dsHalfTileInst: THREE.InstancedMesh | null = null;
  private dsFullHoleRimInst: THREE.InstancedMesh | null = null;
  private dsHalfHoleRimInst: THREE.InstancedMesh | null = null;
  private dsTileCoordsThree = new Float32Array(140 * 2); // [x, z]
  private dsTileSlotMap = new Int16Array(140); // index inside full (0..113) or half (0..25) instanced mesh
  private dsTileIsHalf = new Uint8Array(140); // 1 for Row-0 clipped half-hexes (0..12, 70..82), 0 for full hexes
  private dsTileStateCache = new Uint8Array(140);
  private dsTileDirtyTheme = true;

  private padsInitialized = false;
  private padCoordsThree = new Float32Array(34 * 2); // [x, z]
  private padActiveCache = new Uint8Array(34);
  private padUnused = new Uint8Array(34);
  private dummy = new THREE.Object3D();
  private tmpPos = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private activeRingColor = new THREE.Color(0xfbbf24);
  private inactiveRingColor = new THREE.Color(0x334155);
  private tmpRingColor = new THREE.Color();

  constructor(bundle: ArenaBundleData, initialTheme: MapLightingTheme = 'day') {
    this.group.add(this.soccarGroup);
    this.group.add(this.dropshotGroup);
    this.group.add(this.padGroup);
    this.group.add(this.hoopsGroup);
    this.group.add(this.snow.group);
    this.group.add(this.winter.group);
    this.dropshotGroup.visible = false;

    this.buildSkyDome();
    this.buildExactSoccarMeshes(bundle.soccar);
    this.buildOuterStadiumArchitecture();
    this.buildPerimeterNeonTrim();
    this.buildGoalFrames();
    this.buildBoostPads();

    if (bundle.dropshot) {
      this.buildDropshotArena(bundle.dropshot, bundle.dropshotTilePositions);
    }

    this.setTheme(initialTheme);
  }

  public setGameMode(mode: GameModeId): void {
    this.currentMode = mode;
    const isDropshot = mode === 'dropshot';
    const isHoops = mode === 'hoops';
    this.soccarGroup.visible = !isDropshot && !isHoops;
    this.dropshotGroup.visible = isDropshot;
    this.hoopsGroup.visible = isHoops;
    this.padGroup.visible = !isDropshot;
    // pad layout differs per arena (Hoops has 20 pads), so re-place them on the next update
    this.padsInitialized = false;
    this.neonSkyline.setFloorDecorVisible(!isDropshot && !isHoops);
    this.syncSnow();
    this.snow.clearTracks();
    this.applySkyTheme();
  }

  private syncSnow(): void {
    this.snow.setEnabled(this.currentTheme === 'snow' && this.currentMode !== 'dropshot' && this.currentMode !== 'hoops');
  }

  public setTheme(theme: MapLightingTheme): void {
    this.currentTheme = theme;
    const isDay = theme === 'day' || theme === 'snow';
    this.syncSnow();

    this.applySkyTheme();
    this.winter.setVisible(theme === 'snow');
    if (this.skyMat) this.skyMat.uniforms.pinFar.value = theme === 'snow' ? 1 : 0;
    this.setStadiumSnowCover(theme === 'snow');
    if (!this.neonSkyline.group.parent) this.group.add(this.neonSkyline.group);
    this.neonSkyline.setVisible(theme === 'neon');

    // Pitch & opaque lower wall-pitch lip
    this.pitchMat.color.setHex(isDay ? 0xffffff : 0xddebe4);
    this.lipMat.color.setHex(isDay ? 0xe6eff8 : 0x9cb3cc);

    // Translucent upper hex glass walls & ceiling
    this.wallMat.color.setHex(isDay ? 0xeaf6ff : 0xd0e8ff);
    this.wallMat.opacity = isDay ? 0.62 : 0.78;
    this.ceilingMat.color.setHex(isDay ? 0xe6f4ff : 0xdbeafe);
    this.ceilingMat.opacity = isDay ? 0.44 : 0.50;
    if (this.cueMat) {
      this.cueMat.color.setHex(isDay ? 0xffffff : 0xcbe9ff);
      this.cueMat.opacity = isDay ? 0.42 : 0.36;
    }

    // Stadium concrete bowl, grandstands, steel rafters & floodlight halos
    this.concreteMat.color.setHex(isDay ? 0x4b5c6e : 0x131d2d);
    this.standTierMat.color.setHex(isDay ? 0x62748a : 0x1b2a40);
    this.steelMat.color.setHex(isDay ? 0x8ea1b7 : 0x2c4059);
    this.pylonGlowMat.opacity = isDay ? 0.24 : 0.80;

    // Dropshot materials
    if (this.dsLipMat) this.dsLipMat.color.setHex(isDay ? 0x9cb0c6 : 0x647a94);
    if (this.dsWallMat) {
      this.dsWallMat.color.setHex(isDay ? 0xe2f2ff : 0xbce0ff);
      this.dsWallMat.opacity = isDay ? 0.58 : 0.74;
    }
    this.dsTileDirtyTheme = true;

    // Neon City plays on street tarmac; other themes on turf
    const wantTex = theme === 'neon' ? (this.tarmacTex ??= createPitchTexture('tarmac')) : this.turfTex;
    if (wantTex && this.pitchMat.map !== wantTex) {
      this.pitchMat.map = wantTex;
      this.pitchMat.needsUpdate = true;
    }
    this.grassDetailTex ??= this.groundDetail.value;
    if (theme === 'neon') {
      this.asphaltDetailTex ??= createGroundDetailTexture('asphalt');
      this.groundDetail.value = this.asphaltDetailTex;
      this.groundDetailStrength.value = 0.22;
      this.tarmacGloss.value = 1.0;
    } else {
      this.groundDetail.value = this.grassDetailTex;
      this.groundDetailStrength.value = 0.55;
      this.tarmacGloss.value = 0.0;
    }
    if (theme === 'neon') {
      this.pitchMat.color.setHex(0xf4f0ff);
      // Neon city: magenta-tinted glass and cue lines over the night palette
      this.wallMat.color.setHex(0xf2dcff);
      this.ceilingMat.color.setHex(0xe9d5ff);
      if (this.cueMat) this.cueMat.color.setHex(0xffc4ee);
      this.lipMat.color.setHex(0xb39ad6);
      this.concreteMat.color.setHex(0x150f26);
      this.standTierMat.color.setHex(0x22163d);
      this.steelMat.color.setHex(0x3a2a5c);
    }
    // Snow: the stadium sits further back and is washed into the valley haze
    const archScale = theme === 'snow' ? 1.14 : 1;
    this.stadiumArch?.scale.set(archScale, 1, archScale);
    this.icicles?.scale.set(archScale, 1, archScale);
    this.bannerMats[0]?.color.setHex(theme === 'snow' ? 0x6aa3c8 : 0x0ea5e9);
    this.bannerMats[1]?.color.setHex(theme === 'snow' ? 0xcf9a74 : 0xf97316);
    if (theme === 'snow') {
      // frozen turf shows through the tracks; frosted glass and pale winter concrete around it
      this.pitchMat.color.setHex(0x66756d);
      this.wallMat.color.setHex(0xf1f7ff);
      this.wallMat.opacity = 0.7;
      this.ceilingMat.color.setHex(0xf3f8ff);
      this.lipMat.color.setHex(0xe9f0f8);
      this.concreteMat.color.setHex(0x93a1b0);
      this.standTierMat.color.setHex(0xa3b1c1);
      this.steelMat.color.setHex(0xbfcad6);
      this.pylonGlowMat.opacity = 0.32;
      if (this.cueMat) this.cueMat.color.setHex(0xffffff);
    }
  }

  /** Per-frame snow upkeep: paint this frame's tyre/ball stamps into the track mask. */
  public updateSnow(renderer: THREE.WebGLRenderer, camera: THREE.Camera, dt: number): void {
    this.pulseSnowT += dt;
    this.snow.flush(renderer, camera, dt, this.pulseSnowT);
  }
  private pulseSnowT = 0;

  /** Animate the winter valley (trains, lifts, skaters...) while the snow theme is shown. */
  public updateWinter(dt: number): void {
    this.winter.update(dt);
    if (this.icicles) this.icicles.visible = this.currentTheme === 'snow';
  }

  private icicles: THREE.InstancedMesh | null = null;
  private stadiumArch: THREE.Group | null = null;
  private bannerMats: THREE.MeshBasicMaterial[] = [];
  private readonly snowCover = { value: 0 };
  private snowCoverPatched = false;

  /**
   * Snow theme: upward-facing stadium surfaces (stand tiers, roof decks, rafters) get a snow cap in
   * their shaders, and icicles hang from the roof fascias.
   */
  private setStadiumSnowCover(on: boolean): void {
    this.snowCover.value = on ? 1 : 0;
    if (!this.snowCoverPatched) {
      this.snowCoverPatched = true;
      for (const m of [this.concreteMat, this.standTierMat, this.steelMat]) {
        if (!m) continue;
        m.onBeforeCompile = (shader) => {
          shader.uniforms.uSnowCover = this.snowCover;
          shader.uniforms.uStandHaze = WINTER_HAZE_UNIFORM;
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nvarying vec3 vSnowNW;\nvarying vec3 vSnowPW;')
            .replace(
              '#include <project_vertex>',
              '#include <project_vertex>\nvSnowNW = normalize(mat3(modelMatrix) * objectNormal);\nvSnowPW = (modelMatrix * vec4(transformed, 1.0)).xyz;'
            );
          shader.fragmentShader = shader.fragmentShader
            .replace(
              '#include <common>',
              '#include <common>\nuniform float uSnowCover;\nuniform vec3 uStandHaze;\nvarying vec3 vSnowNW;\nvarying vec3 vSnowPW;\nfloat scH(vec2 p){p=fract(p*vec2(123.34,456.21));p+=dot(p,p+45.32);return fract(p.x*p.y);}'
            )
            .replace(
              '#include <color_fragment>',
              `#include <color_fragment>
              if (uSnowCover > 0.5) {
                float n = scH(floor(vSnowPW.xz / 40.0)) * 0.25;
                float cap = smoothstep(0.55, 0.8, vSnowNW.y + n - 0.1);
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.93, 0.96, 1.0), cap * 0.92);
                // frosty rime on the vertical faces
                diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.8, 0.86, 0.93), (1.0 - cap) * 0.18);
              }`
            )
            .replace(
              '#include <dithering_fragment>',
              `#include <dithering_fragment>
              if (uSnowCover > 0.5) {
                // fade the stands into the same cold air as the valley, more with height and distance
                float hd = length(vSnowPW - cameraPosition);
                float hz = smoothstep(1500.0, 14000.0, hd) * 0.62 + smoothstep(600.0, 2600.0, vSnowPW.y) * 0.12;
                gl_FragColor.rgb = mix(gl_FragColor.rgb, uStandHaze, clamp(hz, 0.0, 0.7));
              }`
            );
        };
        m.needsUpdate = true;
      }
    }
    if (on && !this.icicles) this.buildIcicles();
    if (this.icicles) this.icicles.visible = on;
  }

  private buildIcicles(): void {
    const geo = new THREE.ConeGeometry(1, 1, 5, 1);
    geo.rotateX(Math.PI); // point down
    geo.translate(0, -0.5, 0);
    const mat = new THREE.MeshLambertMaterial({ color: 0xdff1ff, emissive: 0x1e3a5f, emissiveIntensity: 0.25, transparent: true, opacity: 0.88 });
    const spots: Array<[number, number, number, number]> = []; // x, y, z, rotY of each fascia
    // roof deck fascias of the four stands (front lip faces the pitch)
    const banks: Array<[number, number, number, number]> = [
      [8400, -4860, 0, -Math.PI / 2],
      [8400, 4860, 0, Math.PI / 2],
      [6600, 0, -6380, Math.PI],
      [6600, 0, 6380, 0],
    ];
    for (const [len, bx, bz, ry] of banks) {
      const n = Math.floor(len / 34);
      for (let i = 0; i < n; i++) {
        const along = -len / 2 + (i + 0.5) * (len / n);
        // front lip of the cantilever (local z = 840 - 480 = 360 toward the pitch)
        const lx = along;
        const lz = 360;
        const x = bx + Math.cos(ry) * lx + Math.sin(ry) * lz;
        const z = bz - Math.sin(ry) * lx + Math.cos(ry) * lz;
        spots.push([x, 1616, z, ry]);
      }
    }
    const mesh = new THREE.InstancedMesh(geo, mat, spots.length);
    const d = new THREE.Object3D();
    let seed = 99;
    const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
    spots.forEach(([x, y, z], i) => {
      const len = 20 + Math.pow(rnd(), 2.2) * 120;
      d.position.set(x + (rnd() - 0.5) * 14, y, z + (rnd() - 0.5) * 14);
      d.rotation.set((rnd() - 0.5) * 0.08, rnd() * 6.28, (rnd() - 0.5) * 0.08);
      d.scale.set(3 + rnd() * 4, len, 3 + rnd() * 4);
      d.updateMatrix();
      mesh.setMatrixAt(i, d.matrix);
    });
    mesh.frustumCulled = false;
    this.icicles = mesh;
    this.group.add(mesh);
  }

  private timeOfDay: TimeOfDay = 'day';

  /** Sky light direction (sun, moon or neon glow), for light rays. */
  /** Multiply the sky by a colour (white = normal). Used by stadium-wide goal explosions. */
  public setSkyMood(c: THREE.Color): void {
    if (this.skyMat) (this.skyMat.uniforms.mood.value as THREE.Color).copy(c);
  }

  public get skySunDir(): THREE.Vector3 {
    return this.skyMat.uniforms.sunDir.value as THREE.Vector3;
  }

  /** Re-grade the sky for a time of day that isn't the map's own (dawn / sunset / night...). */
  public setTimeOfDay(tod: TimeOfDay): void {
    this.timeOfDay = tod;
    this.applySkyTheme();
  }

  private applySkyTheme(): void {
    this.applyBaseSky();
    const tod = this.timeOfDay;
    if (tod === nativeTimeOfDay(this.currentTheme)) {
      this.winter.setHazeColor(0xd5dfeb);
      this.snow.setSunDirection(new THREE.Vector3(-0.42, 0.72, -0.55));
      return;
    }
    const g = TOD_SKY[tod];
    const u = this.skyMat.uniforms;
    // keep a little of each map's own character in the sky
    const keep = this.currentTheme === 'neon' ? 0.25 : this.currentTheme === 'snow' ? 0.18 : 0.0;
    const mix = (key: string, hex: number) => (u[key].value as THREE.Color).lerp(new THREE.Color(hex), 1 - keep);
    mix('zenithColor', g.zenith);
    mix('midSkyColor', g.mid);
    mix('horizonColor', g.horizon);
    mix('sunGlowColor', g.glow);
    mix('groundColor', g.ground);
    (u.sunDir.value as THREE.Vector3).set(g.sun[0], g.sun[1], g.sun[2]).normalize();
    u.isDay.value = tod === 'night' ? 0.0 : 1.0;
    this.snow.setSunDirection(u.sunDir.value as THREE.Vector3);
    this.winter.setHazeColor(g.haze);
  }

  private applyBaseSky(): void {
    const isDay = this.currentTheme === 'day';
    const u = this.skyMat.uniforms;
    if (this.currentTheme === 'snow') {
      u.zenithColor.value.setHex(0x8397b0);
      u.midSkyColor.value.setHex(0xb3c2d4);
      u.horizonColor.value.setHex(0xe9eff6);
      u.sunGlowColor.value.setHex(0xfffaf0);
      u.groundColor.value.setHex(0xc9d3de);
      u.sunDir.value.set(-0.46, 0.38, -0.80).normalize();
      u.isDay.value = 1.0;
    } else if (isDay) {
      u.zenithColor.value.setHex(this.currentMode === 'dropshot' ? 0x1856c8 : 0x1b64dc);
      u.midSkyColor.value.setHex(this.currentMode === 'dropshot' ? 0x5ea8f5 : 0x67b6f8);
      u.horizonColor.value.setHex(0xdff3ff);
      u.sunGlowColor.value.setHex(0xfff4d2);
      u.groundColor.value.setHex(0x4b6376);
      u.sunDir.value.set(-0.46, 0.54, -0.70).normalize();
      u.isDay.value = 1.0;
    } else if (this.currentTheme === 'neon') {
      u.zenithColor.value.setHex(0x07031a);
      u.midSkyColor.value.setHex(0x2a0b4f);
      u.horizonColor.value.setHex(0xff3d9a);
      u.sunGlowColor.value.setHex(0x8b5cf6);
      u.groundColor.value.setHex(0x0a0618);
      u.sunDir.value.set(0.3, 0.12, 0.95).normalize();
      u.isDay.value = 0.0;
    } else {
      u.zenithColor.value.setHex(0x071226);
      u.midSkyColor.value.setHex(0x132b4f);
      u.horizonColor.value.setHex(this.currentMode === 'dropshot' ? 0x2a4f7c : 0x3f618a);
      u.sunGlowColor.value.setHex(0x93c5fd);
      u.groundColor.value.setHex(0x09111f);
      u.sunDir.value.set(-0.62, 0.22, -0.75).normalize();
      u.isDay.value = 0.0;
    }
  }

  public setPerformanceMode(fast: boolean): void {
    if (this.ceilMesh) this.ceilMesh.visible = true;
    if (this.crowdPoints) this.crowdPoints.visible = !fast;
    for (const h of this.pylonHalos) h.visible = !fast;
    if (this.haloInst) this.haloInst.visible = !fast;
    if (this.beamInst) this.beamInst.visible = !fast;
    this.snow.setQuality(!fast);
    this.winter.setDetail(!fast);
    this.neonSkyline.setReflections(!fast);
  }

  private buildSkyDome(): void {
    const skyGeo = new THREE.SphereGeometry(17500, 24, 16);
    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthTest: true,
      depthWrite: false,
      uniforms: {
        zenithColor: { value: new THREE.Color(0x1b64dc) },
        midSkyColor: { value: new THREE.Color(0x67b6f8) },
        horizonColor: { value: new THREE.Color(0xdff3ff) },
        sunGlowColor: { value: new THREE.Color(0xfff4d2) },
        groundColor: { value: new THREE.Color(0x4b6376) },
        sunDir: { value: new THREE.Vector3(-0.46, 0.54, -0.70).normalize() },
        isDay: { value: 1.0 },
        // 1 = sky sits on the far plane, so scenery beyond the dome radius (winter mountains) still shows
        pinFar: { value: 0.0 },
        // goal explosions darken and tint the whole sky (lights-out moments)
        mood: { value: new THREE.Color(1, 1, 1) },
      },
      vertexShader: `
        uniform float pinFar;
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
          gl_Position.z = mix(gl_Position.z, gl_Position.w * 0.99999, pinFar);
        }
      `,
      fragmentShader: `
        uniform vec3 zenithColor;
        uniform vec3 midSkyColor;
        uniform vec3 horizonColor;
        uniform vec3 sunGlowColor;
        uniform vec3 groundColor;
        uniform vec3 sunDir;
        uniform float isDay;
        uniform vec3 mood;
        varying vec3 vDir;

        // Lightweight procedural cumulus cloud bands for crisp sunlit Day sky (0 texture reads!)
        float hash21(vec2 p) {
          p = fract(p * vec2(123.34, 456.21));
          p += dot(p, p + 45.32);
          return fract(p.x * p.y);
        }
        float vnoise(vec2 p) {
          vec2 i = floor(p);
          vec2 f = fract(p);
          f = f * f * (3.0 - 2.0 * f);
          float a = hash21(i);
          float b = hash21(i + vec2(1.0, 0.0));
          float c = hash21(i + vec2(0.0, 1.0));
          float d = hash21(i + vec2(1.0, 1.0));
          return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
        }

        void main() {
          float y = vDir.y;
          vec3 col;
          if (y >= 0.0) {
            col = mix(midSkyColor, zenithColor, pow(clamp(y, 0.0, 1.0), 0.62));
            float horizonBand = pow(1.0 - clamp(y, 0.0, 1.0), 3.6);
            col = mix(col, horizonColor, horizonBand * (isDay > 0.5 ? 0.86 : 0.62));

            if (isDay > 0.5) {
              // Soft bright stadium clouds high above the horizon
              vec2 uv = vDir.xz / (y + 0.24) * 1.45;
              float n = vnoise(uv) * 0.62 + vnoise(uv * 2.15 + 3.1) * 0.38;
              float cloud = smoothstep(0.56, 0.80, n) * smoothstep(0.04, 0.22, y) * (1.0 - smoothstep(0.65, 0.96, y));
              col = mix(col, vec3(0.98, 0.99, 1.0), cloud * 0.56);

              float sunAmt = max(dot(vDir, sunDir), 0.0);
              col += sunGlowColor * pow(sunAmt, 10.0) * 0.32;
              col += vec3(1.0, 0.98, 0.92) * pow(sunAmt, 240.0) * 0.95;
            } else {
              // Subtle atmospheric floodlight dome scatter + crisp moon/horizon glow
              float sunAmt = max(dot(vDir, sunDir), 0.0);
              col += sunGlowColor * pow(sunAmt, 18.0) * 0.28;
            }
          } else {
            col = mix(horizonColor * (isDay > 0.5 ? 0.62 : 0.36), groundColor, smoothstep(0.0, -0.22, y));
          }
          gl_FragColor = vec4(col * mood, 1.0);
        }
      `,
    });
    const skyMesh = new THREE.Mesh(skyGeo, this.skyMat);
    skyMesh.renderOrder = 1;
    this.group.add(skyMesh);
  }

  private buildOuterStadiumArchitecture(): void {
    const archGroup = new THREE.Group();

    this.concreteMat = new THREE.MeshLambertMaterial({ color: 0x4b5c6e });
    this.standTierMat = new THREE.MeshLambertMaterial({ color: 0x62748a });
    this.steelMat = new THREE.MeshLambertMaterial({ color: 0x8ea1b7 });
    const blueBannerMat = new THREE.MeshBasicMaterial({ color: 0x0ea5e9 });
    const orangeBannerMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
    this.bannerMats = [blueBannerMat, orangeBannerMat];
    const ledBarMat = new THREE.MeshBasicMaterial({ color: 0xf0f9ff });
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xfffbeb, side: THREE.DoubleSide });

    const standGeos: THREE.BufferGeometry[] = [];
    const steelGeos: THREE.BufferGeometry[] = [];
    const blueGeos: THREE.BufferGeometry[] = [];
    const orangeGeos: THREE.BufferGeometry[] = [];
    const ledGeos: THREE.BufferGeometry[] = [];
    const lampGeos: THREE.BufferGeometry[] = [];

    const mat4 = new THREE.Matrix4();
    const pos = new THREE.Vector3();
    const quat = new THREE.Quaternion();
    const scl = new THREE.Vector3(1, 1, 1);
    const eul = new THREE.Euler();

    const pushBox = (
      bucket: THREE.BufferGeometry[],
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number,
      rx = 0,
      ry = 0,
      rz = 0,
      parentMat?: THREE.Matrix4
    ) => {
      const g = new THREE.BoxGeometry(w, h, d);
      eul.set(rx, ry, rz);
      quat.setFromEuler(eul);
      pos.set(x, y, z);
      mat4.compose(pos, quat, scl);
      if (parentMat) mat4.premultiply(parentMat);
      g.applyMatrix4(mat4);
      bucket.push(g);
    };

    // Outer stadium apron ground plane beneath the bowl (1 draw call)
    const apronGeo = new THREE.PlaneGeometry(25000, 27000);
    apronGeo.rotateX(-Math.PI / 2);
    const apron = new THREE.Mesh(apronGeo, this.concreteMat);
    apron.position.y = -24;
    archGroup.add(apron);

    // Tiered spectator grandstands + upper deck fascia + roof trusses along all 4 sides
    const bankMat = new THREE.Matrix4();
    const addStandBank = (
      length: number,
      xPos: number,
      zPos: number,
      rotY: number,
      isBlueSide: boolean | null
    ) => {
      eul.set(0, rotY, 0);
      quat.setFromEuler(eul);
      pos.set(xPos, 0, zPos);
      bankMat.compose(pos, quat, scl);

      for (let tier = 0; tier < 6; tier++) {
        pushBox(standGeos, length, 210, 240, 0, tier * 215 + 105, tier * 225, 0, 0, 0, bankMat);
      }
      // Cantilevered upper stadium roof deck & fascia lip
      pushBox(steelGeos, length + 260, 88, 960, 0, 1660, 840, 0, 0, 0, bankMat);
      pushBox(ledGeos, length, 20, 22, 0, 1600, 360, 0, 0, 0, bankMat);

      // End-wall stadium Jumbotron frames
      if (isBlueSide !== null) {
        pushBox(steelGeos, 1800, 480, 110, 0, 1980, 320, 0, 0, 0, bankMat);
        pushBox(isBlueSide ? blueGeos : orangeGeos, 1640, 340, 22, 0, 1980, 260, 0, 0, 0, bankMat);
        pushBox(ledGeos, 1720, 22, 26, 0, 2190, 265, 0, 0, 0, bankMat);
        pushBox(ledGeos, 1720, 22, 26, 0, 1770, 265, 0, 0, 0, bankMat);
      }

      if (isBlueSide === null) {
        const halfLen = length * 0.48;
        pushBox(blueGeos, halfLen, 54, 18, rotY > 0 ? -halfLen * 0.52 : halfLen * 0.52, 560, 195, 0, 0, 0, bankMat);
        pushBox(orangeGeos, halfLen, 54, 18, rotY > 0 ? halfLen * 0.52 : -halfLen * 0.52, 560, 195, 0, 0, 0, bankMat);
      } else {
        pushBox(isBlueSide ? blueGeos : orangeGeos, length * 0.92, 62, 18, 0, 820, 205, 0, 0, 0, bankMat);
      }
    };

    addStandBank(8400, -4860, 0, -Math.PI / 2, null);
    addStandBank(8400, 4860, 0, Math.PI / 2, null);
    addStandBank(6600, 0, -6380, Math.PI, false);
    addStandBank(6600, 0, 6380, 0, true);

    // Open-sky DFH Stadium cantilever outer steel columns & LED downlight strips
    const ribZs = [-3550, -2360, -1180, 0, 1180, 2360, 3550];
    for (const z of ribZs) {
      for (const side of [-1, 1]) {
        pushBox(steelGeos, 74, 2120, 78, side * 4620, 1050, z);
        pushBox(steelGeos, 940, 44, 64, side * 4880, 2090, z, 0, 0, side * -0.18);
        pushBox(ledGeos, 640, 14, 24, side * 4620, 2015, z, 0, 0, side * -0.18);
      }
    }

    // 6 Towering Stadium Floodlight Pylons aimed squarely at the pitch + additive halos
    const glowTex = createGlowSpriteTexture('rgba(255,252,240,0.96)', 'rgba(186,230,253,0.34)');
    this.pylonGlowMat = new THREE.SpriteMaterial({
      map: glowTex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.24,
    });

    const pylonPositions: Array<[number, number]> = [
      [-5150, -3550],
      [5150, -3550],
      [-5350, 0],
      [5350, 0],
      [-5150, 3550],
      [5150, 3550],
    ];
    const headHelper = new THREE.Object3D();
    for (const [px, pz] of pylonPositions) {
      pushBox(steelGeos, 115, 3150, 115, px, 1575, pz);

      headHelper.position.set(px, 3080, pz);
      headHelper.lookAt(0, 220, pz * 0.35);
      headHelper.updateMatrix();

      pushBox(steelGeos, 680, 290, 70, 0, 0, 0, 0, 0, 0, headHelper.matrix);

      const bulb = new THREE.PlaneGeometry(620, 230);
      bulb.translate(0, 0, 39);
      bulb.applyMatrix4(headHelper.matrix);
      lampGeos.push(bulb);

      const haloPos = new THREE.Vector3(0, 0, 90).applyMatrix4(headHelper.matrix);
      const halo = new THREE.Sprite(this.pylonGlowMat);
      halo.position.copy(haloPos);
      halo.scale.set(2000, 1300, 1);
      archGroup.add(halo);
      this.pylonHalos.push(halo);
    }

    const addMerged = (geos: THREE.BufferGeometry[], mat: THREE.Material) => {
      const m = mergeStaticGeos(geos);
      if (m) archGroup.add(new THREE.Mesh(m, mat));
    };
    addMerged(standGeos, this.standTierMat);
    addMerged(steelGeos, this.steelMat);
    addMerged(blueGeos, blueBannerMat);
    addMerged(orangeGeos, orangeBannerMat);
    addMerged(ledGeos, ledBarMat);
    addMerged(lampGeos, lampMat);

    // Stadium egg-crowd dots (1 single Points draw call)
    const crowdCount = 720;
    const crowdPos = new Float32Array(crowdCount * 3);
    const crowdCol = new Float32Array(crowdCount * 3);
    const palette = [
      new THREE.Color(0x38bdf8),
      new THREE.Color(0xf97316),
      new THREE.Color(0xf8fafc),
    ];
    for (let i = 0; i < crowdCount; i++) {
      const side = i % 4;
      const tier = i % 6;
      const y = 240 + tier * 215 + ((i * 37) % 52);
      let x = 0;
      let z = 0;
      if (side === 0) {
        x = -4600 - tier * 225;
        z = ((i * 7919) % 8000) - 4000;
      } else if (side === 1) {
        x = 4600 + tier * 225;
        z = ((i * 6337) % 8000) - 4000;
      } else if (side === 2) {
        x = ((i * 5113) % 6200) - 3100;
        z = -6360 - tier * 225;
      } else {
        x = ((i * 4219) % 6200) - 3100;
        z = 6360 + tier * 225;
      }
      crowdPos[i * 3 + 0] = x;
      crowdPos[i * 3 + 1] = y;
      crowdPos[i * 3 + 2] = z;

      const c =
        side === 2
          ? palette[i % 3 === 0 ? 2 : 1]
          : side === 3
            ? palette[i % 3 === 0 ? 2 : 0]
            : z < 0
              ? palette[i % 3 === 0 ? 2 : 1]
              : palette[i % 3 === 0 ? 2 : 0];
      crowdCol[i * 3 + 0] = c.r;
      crowdCol[i * 3 + 1] = c.g;
      crowdCol[i * 3 + 2] = c.b;
    }
    const crowdGeo = new THREE.BufferGeometry();
    crowdGeo.setAttribute('position', new THREE.BufferAttribute(crowdPos, 3));
    crowdGeo.setAttribute('color', new THREE.BufferAttribute(crowdCol, 3));
    const crowdMat = new THREE.PointsMaterial({
      size: 36,
      vertexColors: true,
      transparent: true,
      opacity: 0.78,
      sizeAttenuation: true,
    });
    this.crowdPoints = new THREE.Points(crowdGeo, crowdMat);
    archGroup.add(this.crowdPoints);

    this.soccarGroup.add(archGroup);
    this.stadiumArch = archGroup;
  }

  private buildExactSoccarMeshes(geomData: ArenaGeometryData): void {
    const { verticesUU, indices, surfaceTags } = geomData;
    const triCount = indices.length / 3;

    // 0 = pitch, 1 = upper glass wall, 2 = ceiling, 3 = blue goal, 4 = orange goal, 5 = opaque lower pitch-wall lip!
    const buckets: Record<number, number[]> = { 0: [], 1: [], 2: [], 3: [], 4: [], 5: [] };
    for (let t = 0; t < triCount; t++) {
      const tag = surfaceTags[t] ?? 1;
      const arr = buckets[tag] ?? buckets[1];
      arr.push(indices[t * 3 + 0], indices[t * 3 + 2], indices[t * 3 + 1]);
    }

    const vertCount = verticesUU.length / 3;
    const posThree = new Float32Array(verticesUU.length);
    const floorUvs = new Float32Array(vertCount * 2);
    const wallUvs = new Float32Array(vertCount * 2);
    const lipUvs = new Float32Array(vertCount * 2);
    const ceilUvs = new Float32Array(vertCount * 2);

    const SQRT2 = Math.SQRT2;
    const R_HORIZ = 256 * (2 + SQRT2);
    const T_HORIZ = 256 * SQRT2;
    const backArcStartX = 2944 - T_HORIZ;
    const sideArcEndZ = 3968 - T_HORIZ;
    const arcLen45 = R_HORIZ * (Math.PI * 0.25);
    const diagLen = 640 * SQRT2;
    const quadrantLen = backArcStartX + arcLen45 * 2 + diagLen + sideArcEndZ;

    const perimeterArcU = (x: number, z: number): number => {
      const ax = Math.abs(x);
      const az = Math.abs(z);
      let s: number;
      if (ax <= backArcStartX) {
        s = ax;
      } else if (ax < 3200) {
        const ang = Math.atan2(az - (RL_CONST.ARENA_EXTENT_Y - R_HORIZ), ax - backArcStartX);
        const clamped = Math.max(Math.PI * 0.25, Math.min(Math.PI * 0.5, ang));
        s = backArcStartX + R_HORIZ * (Math.PI * 0.5 - clamped);
      } else if (ax <= 3840) {
        s = backArcStartX + arcLen45 + (ax - 3200) * SQRT2;
      } else if (az > sideArcEndZ) {
        const ang = Math.atan2(az - sideArcEndZ, ax - (RL_CONST.ARENA_EXTENT_X - R_HORIZ));
        const clamped = Math.max(0, Math.min(Math.PI * 0.25, ang));
        s = backArcStartX + arcLen45 + diagLen + R_HORIZ * (Math.PI * 0.25 - clamped);
      } else {
        s = backArcStartX + arcLen45 * 2 + diagLen + (sideArcEndZ - az);
      }
      return (z >= 0 ? s : quadrantLen * 2 - s) / 512;
    };

    const tmp = new THREE.Vector3();
    for (let i = 0; i < vertCount; i++) {
      rlPosToThree(verticesUU[i * 3 + 0], verticesUU[i * 3 + 1], verticesUU[i * 3 + 2], tmp);
      posThree[i * 3 + 0] = tmp.x;
      posThree[i * 3 + 1] = tmp.y;
      posThree[i * 3 + 2] = tmp.z;

      floorUvs[i * 2 + 0] = (tmp.x + RL_CONST.ARENA_EXTENT_X) / (RL_CONST.ARENA_EXTENT_X * 2);
      floorUvs[i * 2 + 1] = (tmp.z + RL_CONST.ARENA_EXTENT_Y) / (RL_CONST.ARENA_EXTENT_Y * 2);

      const uPerim = perimeterArcU(tmp.x, tmp.z);
      wallUvs[i * 2 + 0] = uPerim;
      wallUvs[i * 2 + 1] = tmp.y / 512;

      lipUvs[i * 2 + 0] = uPerim * 1.15;
      lipUvs[i * 2 + 1] = Math.min(1, tmp.y / 256);

      ceilUvs[i * 2 + 0] = tmp.x / 512;
      ceilUvs[i * 2 + 1] = tmp.z / 512;
    }

    const makeMesh = (
      tag: number,
      material: THREE.Material,
      uvs: Float32Array,
      receiveShadow = false
    ): THREE.Mesh | null => {
      const idxArr = buckets[tag];
      if (!idxArr || idxArr.length === 0) return null;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(posThree, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setIndex(idxArr);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, material);
      mesh.receiveShadow = receiveShadow;
      this.soccarGroup.add(mesh);
      return mesh;
    };

    // Fast Lambert turf (zero bump-map derivatives, zero PMREM IBL)
    this.turfTex = createPitchTexture('turf');
    this.pitchMat = new THREE.MeshLambertMaterial({
      map: this.turfTex,
    });
    // Close-up detail layer (grass blades / asphalt grain) tiled many times across the pitch,
    // fading out with distance so it never shimmers
    this.groundDetail.value = createGroundDetailTexture('grass');
    const detailUniform = this.groundDetail;
    const detailStrength = this.groundDetailStrength;
    const tarmacGlossUniform = this.tarmacGloss;
    this.pitchMat.onBeforeCompile = (shader) => {
      shader.uniforms.uDetail = detailUniform;
      shader.uniforms.uDetailStrength = detailStrength;
      shader.uniforms.uTarmacGloss = tarmacGlossUniform;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vPitchWorldPos;')
        .replace(
          '#include <worldpos_vertex>',
          `#include <worldpos_vertex>
vPitchWorldPos = (modelMatrix * vec4(transformed, 1.0)).xyz;`
        );
      shader.fragmentShader = shader.fragmentShader
        .replace(
          '#include <common>',
          `#include <common>
uniform sampler2D uDetail;
uniform float uDetailStrength;
uniform float uTarmacGloss;
varying vec3 vPitchWorldPos;`
        )
        .replace(
          '#include <map_fragment>',
          `#include <map_fragment>
float tarmacWetPatch = 0.0;
float tarmacMicroD = 0.0;
float tarmacDetailFade = 0.0;
{
  vec2 duv = vMapUv * mix(vec2(96.0, 120.0), vec2(116.0, 145.0), uTarmacGloss);
  tarmacDetailFade = 1.0 - smoothstep(0.02, 0.35, length(fwidth(duv)));
  tarmacMicroD = texture2D(uDetail, duv).r * 2.0 - 1.0;
  float d2 = texture2D(uDetail, duv * 0.27 + 0.31).r * 2.0 - 1.0;
  diffuseColor.rgb *= 1.0 + (tarmacMicroD * 0.55 + d2 * 0.25) * uDetailStrength * mix(0.25, 1.0, tarmacDetailFade);
  if (uTarmacGloss > 0.01) {
    // Fast organic damp/wet tarmac patches (slightly darker wet bitumen + glossier finish)
    vec2 wp = vPitchWorldPos.xz * 0.0014;
    float w = sin(wp.x * 1.7 + sin(wp.y * 1.3 + 0.8)) * cos(wp.y * 1.5 - sin(wp.x * 1.2))
            + 0.48 * sin(wp.x * 3.4 - wp.y * 2.9 + 1.4)
            + 0.24 * cos(wp.x * 6.1 + wp.y * 5.3 - 0.6);
    tarmacWetPatch = smoothstep(-0.05, 0.85, w + d2 * 0.25);
    diffuseColor.rgb *= mix(1.0, 0.78, tarmacWetPatch * uTarmacGloss);
  }
}`
        )
        .replace(
          '#include <opaque_fragment>',
          `if (uTarmacGloss > 0.01) {
  vec3 V = normalize(cameraPosition - vPitchWorldPos);
  // Cheap screen-space micro-slope from already-sampled tarmac grain (smoother in wet bits)
  float bumpAmt = mix(0.16, 0.05, tarmacWetPatch) * tarmacDetailFade;
  vec3 N = normalize(vec3(tarmacMicroD * bumpAmt, 1.0, -tarmacMicroD * bumpAmt * 0.7));
  float ndv = clamp(dot(N, V), 0.0, 1.0);
  float om = 1.0 - ndv;
  float om4 = (om * om) * (om * om);
  // Subtle glossy tarmac Fresnel across the entire floor, stronger in damp wet bits
  float fresnel = mix(0.03, 0.10, tarmacWetPatch) + mix(0.22, 0.44, tarmacWetPatch) * om4;

  // Overhead stadium key + cyan/magenta floodlight Blinn-Phong specular sheen
  vec3 L1 = normalize(vec3(-2600.0, 3900.0, -2400.0) - vPitchWorldPos);
  vec3 L2 = normalize(vec3(2600.0, 3400.0, 2400.0) - vPitchWorldPos);
  float h1 = max(dot(N, normalize(L1 + V)), 0.0);
  float h2 = max(dot(N, normalize(L2 + V)), 0.0);
  float specExp = mix(22.0, 64.0, tarmacWetPatch);
  vec3 specLights =
    vec3(0.95, 0.86, 1.0) * pow(h1, specExp) * mix(0.15, 0.34, tarmacWetPatch) +
    vec3(0.42, 0.84, 1.0) * pow(h2, specExp * 0.85) * mix(0.09, 0.24, tarmacWetPatch);

  // Grazing Neon City skyline & dome glossy reflection sheen across the whole tarmac
  vec3 R = reflect(-V, N);
  float horizon = smoothstep(0.65, 0.02, R.y) * smoothstep(-0.04, 0.10, R.y);
  float sPink = 0.5 + 0.5 * sin(R.x * 9.0 + R.z * 6.0);
  float sCyan = 0.5 + 0.5 * sin(R.x * 13.0 - R.z * 11.0 + 1.5);
  vec3 neonEnv = vec3(0.15, 0.12, 0.26)
    + (vec3(0.92, 0.22, 0.64) * (sPink * sPink) * 0.42
     + vec3(0.16, 0.78, 1.0) * (sCyan * sCyan) * 0.42) * horizon;

  // Subtle close-up wet quartz micro-glint
  float g = max(tarmacMicroD, 0.0);
  float glint = (g * g) * (g * g) * tarmacDetailFade * mix(0.05, 0.14, tarmacWetPatch) * (0.35 + 0.65 * om);

  outgoingLight += (neonEnv * fresnel * mix(0.55, 1.0, tarmacWetPatch) + specLights + vec3(0.88, 0.92, 1.0) * glint) * uTarmacGloss;
}
#include <opaque_fragment>`
        );
    };
    this.pitchMat.customProgramCacheKey = () => 'pitch-detail-v3';

    // OPAQUE lower wall-pitch transition lip (0..256 side / 0..160 back): solid, crisp & shadowed!
    this.lipMat = new THREE.MeshLambertMaterial({
      map: createOpaqueWallLipTexture(),
      color: 0xe6eff8,
      transparent: false,
      depthWrite: true,
    });

    // Translucent upper hex glass walls & clearly legible RL ceiling
    this.wallMat = new THREE.MeshBasicMaterial({
      map: createHexGlassWallTexture(),
      color: 0xeaf6ff,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
    });

    this.ceilingMat = new THREE.MeshBasicMaterial({
      map: createCeilingHexTexture(),
      color: 0xe6f4ff,
      transparent: true,
      opacity: 0.44,
      side: THREE.FrontSide,
      depthWrite: false,
    });

    // See-through netting: alpha-cutout cords (no sorting with the glass), faint team tint
    const makeNetMat = (tint: number) =>
      new THREE.MeshLambertMaterial({
        map: createGoalNetTexture('#f4f7fb'),
        color: tint,
        alphaTest: 0.45,
        side: THREE.DoubleSide,
      });
    const blueGoalMat = makeNetMat(0xd6ecff);
    const orangeGoalMat = makeNetMat(0xffe4cc);

    const pitchMesh = makeMesh(0, this.pitchMat, floorUvs, true);
    if (pitchMesh) pitchMesh.renderOrder = -4;

    const lipMesh = makeMesh(5, this.lipMat, lipUvs, true);
    if (lipMesh) lipMesh.renderOrder = -3;

    const wallMesh = makeMesh(1, this.wallMat, wallUvs, false);
    if (wallMesh) wallMesh.renderOrder = 2;

    this.ceilMesh = makeMesh(2, this.ceilingMat, ceilUvs, false);
    if (this.ceilMesh) this.ceilMesh.renderOrder = 2;

    makeMesh(3, blueGoalMat, wallUvs, false);
    makeMesh(4, orangeGoalMat, wallUvs, false);

    // Toggleable Bullet collision wireframe overlay
    const fullGeo = new THREE.BufferGeometry();
    fullGeo.setAttribute('position', new THREE.BufferAttribute(posThree, 3));
    const wallIndices = [...buckets[1], ...buckets[5], ...buckets[3], ...buckets[4]];
    fullGeo.setIndex(wallIndices);
    const wireGeo = new THREE.WireframeGeometry(fullGeo);
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.45,
    });
    this.wireframeOverlay = new THREE.LineSegments(wireGeo, wireMat);
    this.wireframeOverlay.visible = false;
    this.soccarGroup.add(this.wireframeOverlay);
  }

  /**
   * Builds Core 707 Dropshot hexagonal arena + 140 instanced breakable floor tiles + sub-floor reactor pit!
   */
  private buildDropshotArena(geomData: ArenaGeometryData, tilePositionsXY: Float32Array): void {
    const { verticesUU, indices, surfaceTags } = geomData;
    const triCount = indices.length / 3;

    const buckets: Record<number, number[]> = { 1: [], 2: [], 5: [] };
    for (let t = 0; t < triCount; t++) {
      const tag = surfaceTags[t] ?? 1;
      const arr = buckets[tag] ?? buckets[1];
      arr.push(indices[t * 3 + 0], indices[t * 3 + 2], indices[t * 3 + 1]);
    }

    const vertCount = verticesUU.length / 3;
    const posThree = new Float32Array(verticesUU.length);
    const wallUvs = new Float32Array(vertCount * 2);
    const ceilUvs = new Float32Array(vertCount * 2);

    const tmp = new THREE.Vector3();
    for (let i = 0; i < vertCount; i++) {
      rlPosToThree(verticesUU[i * 3 + 0], verticesUU[i * 3 + 1], verticesUU[i * 3 + 2], tmp);
      posThree[i * 3 + 0] = tmp.x;
      posThree[i * 3 + 1] = tmp.y;
      posThree[i * 3 + 2] = tmp.z;

      const ang = Math.atan2(tmp.z, tmp.x);
      wallUvs[i * 2 + 0] = (ang / (Math.PI * 2)) * 42;
      wallUvs[i * 2 + 1] = tmp.y / 512;

      ceilUvs[i * 2 + 0] = tmp.x / 512;
      ceilUvs[i * 2 + 1] = tmp.z / 512;
    }

    const makeDsMesh = (
      tag: number,
      material: THREE.Material,
      uvs: Float32Array,
      receiveShadow = false
    ): THREE.Mesh | null => {
      const idxArr = buckets[tag];
      if (!idxArr || idxArr.length === 0) return null;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(posThree, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
      geo.setIndex(idxArr);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, material);
      mesh.receiveShadow = receiveShadow;
      this.dropshotGroup.add(mesh);
      return mesh;
    };

    // Opaque metallic bottom cove, outer floor apron, & center divider beam
    this.dsLipMat = new THREE.MeshLambertMaterial({
      map: createOpaqueWallLipTexture(),
      color: 0x9cb0c6,
      transparent: false,
      depthWrite: true,
    });
    const dsLip = makeDsMesh(5, this.dsLipMat, wallUvs, true);
    if (dsLip) dsLip.renderOrder = -3;

    this.dsWallMat = new THREE.MeshBasicMaterial({
      map: createHexGlassWallTexture(),
      color: 0xe2f2ff,
      transparent: true,
      opacity: 0.58,
      depthWrite: false,
    });
    const dsWall = makeDsMesh(1, this.dsWallMat, wallUvs, false);
    if (dsWall) dsWall.renderOrder = 2;

    const dsCeil = makeDsMesh(2, this.ceilingMat, ceilUvs, false);
    if (dsCeil) dsCeil.renderOrder = 2;

    // Deep sub-floor reactor pit underneath the breakable hex tiles (visible when tiles break open!)
    const pitGeo = new THREE.CylinderGeometry(5800, 5800, 20, 6);
    pitGeo.rotateY(Math.PI / 6);
    const pitMesh = new THREE.Mesh(
      pitGeo,
      new THREE.MeshBasicMaterial({ color: 0x050b16 })
    );
    pitMesh.position.y = -440;
    this.dropshotGroup.add(pitMesh);

    // Subtle glowing Blue & Orange core reactor grids deep under each half so holes read dramatically!
    const coreRingGeo = new THREE.RingGeometry(900, 1450, 6);
    coreRingGeo.rotateX(-Math.PI / 2);
    const blueCore = new THREE.Mesh(
      coreRingGeo,
      new THREE.MeshBasicMaterial({ color: 0x0ea5e9, transparent: true, opacity: 0.34, side: THREE.DoubleSide })
    );
    blueCore.position.set(0, -410, 2200);
    const orangeCore = new THREE.Mesh(
      coreRingGeo,
      new THREE.MeshBasicMaterial({ color: 0xf97316, transparent: true, opacity: 0.34, side: THREE.DoubleSide })
    );
    orangeCore.position.set(0, -410, -2200);
    this.dropshotGroup.add(blueCore, orangeCore);

    // Solid glowing Core 707 midline divider bar (cleanly fills |z| <= 127.368 UU, ZERO overlap with Row-0 half-hexes!)
    const midDeckGeo = new THREE.BoxGeometry(9964, 4, 254.0);
    const midDeck = new THREE.Mesh(
      midDeckGeo,
      new THREE.MeshLambertMaterial({ color: 0x223044 })
    );
    midDeck.position.set(0, -1.6, 0);
    midDeck.receiveShadow = true;
    this.dropshotGroup.add(midDeck);

    const midStripeGeo = new THREE.BoxGeometry(9920, 1.4, 22);
    const midStripe = new THREE.Mesh(
      midStripeGeo,
      new THREE.MeshBasicMaterial({ color: 0xf8fafc })
    );
    midStripe.position.set(0, 0.9, 0);
    this.dropshotGroup.add(midStripe);

    // Glowing hexagonal wall elevation neon bands (225 UU, 1024 UU, 1564 UU)
    const hexBlueGeos: THREE.BufferGeometry[] = [];
    const hexOrangeGeos: THREE.BufferGeometry[] = [];
    const R_HEX = (4800 * 2) / Math.sqrt(3) - 18;
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3(1, 1, 1);
    const e = new THREE.Euler();
    for (const bandY of [224, 1024, 1564]) {
      for (let k = 0; k < 6; k++) {
        const a0 = (k * Math.PI) / 3;
        const a1 = ((k + 1) * Math.PI) / 3;
        const x0 = R_HEX * Math.cos(a0);
        const z0 = -R_HEX * Math.sin(a0);
        const x1 = R_HEX * Math.cos(a1);
        const z1 = -R_HEX * Math.sin(a1);
        const len = Math.hypot(x1 - x0, z1 - z0);
        const g = new THREE.BoxGeometry(len, 14, 14);
        e.set(0, -Math.atan2(z1 - z0, x1 - x0), 0);
        q.setFromEuler(e);
        p.set((x0 + x1) * 0.5, bandY, (z0 + z1) * 0.5);
        m4.compose(p, q, s);
        g.applyMatrix4(m4);
        // +Z_three = Blue half (-Y_rl), -Z_three = Orange half (+Y_rl)
        if ((z0 + z1) * 0.5 >= 0) hexBlueGeos.push(g);
        else hexOrangeGeos.push(g);
      }
    }
    const hb = mergeStaticGeos(hexBlueGeos);
    if (hb) this.dropshotGroup.add(new THREE.Mesh(hb, new THREE.MeshBasicMaterial({ color: 0x38bdf8 })));
    const ho = mergeStaticGeos(hexOrangeGeos);
    if (ho) this.dropshotGroup.add(new THREE.Mesh(ho, new THREE.MeshBasicMaterial({ color: 0xf97316 })));

    // 140 Exact RocketSim Core 707 Hexagonal Floor Tiles (ONLY 4 draw calls total, ZERO gaps, ZERO midline overlap!)
    // Exact RLConst::Dropshot dimensions: R = 442.5 UU, halfW = 383.215 UU, halfR = 221.25 UU.
    // Build a 3D prism with top face at y=0 and 62 UU deep side walls so broken holes show real recessed walls!
    const buildTilePrismGeo = (polyXZ: Array<[number, number]>, depth = 62): THREE.BufferGeometry => {
      const n = polyXZ.length;
      const positions: number[] = [];
      const normals: number[] = [];
      const uvs: number[] = [];
      const indicesOut: number[] = [];

      let cx = 0;
      let cz = 0;
      for (const [vx, vz] of polyXZ) {
        cx += vx;
        cz += vz;
      }
      cx /= n;
      cz /= n;

      const R_UV = 442.5;
      const pushV = (x: number, y: number, z: number, nx: number, ny: number, nz: number, u: number, v: number) => {
        const idx = positions.length / 3;
        positions.push(x, y, z);
        normals.push(nx, ny, nz);
        uvs.push(u, v);
        return idx;
      };

      // Top face fan (normal = +Y; polyXZ ordered (0,+R) -> (+W,+H) -> ... gives +Y via (p_i - c) x (p_{i+1} - c))
      const cIdx = pushV(cx, 0, cz, 0, 1, 0, 0.5 + cx / (2 * R_UV), 0.5 + cz / (2 * R_UV));
      const topIdx: number[] = [];
      for (let i = 0; i < n; i++) {
        const [vx, vz] = polyXZ[i];
        topIdx.push(pushV(vx, 0, vz, 0, 1, 0, 0.5 + vx / (2 * R_UV), 0.5 + vz / (2 * R_UV)));
      }
      for (let i = 0; i < n; i++) {
        indicesOut.push(cIdx, topIdx[i], topIdx[(i + 1) % n]);
      }

      // Recessed 3D outer side walls (visible when an adjacent tile breaks open!)
      for (let i = 0; i < n; i++) {
        const [x0, z0] = polyXZ[i];
        const [x1, z1] = polyXZ[(i + 1) % n];
        const dx = x1 - x0;
        const dz = z1 - z0;
        const len = Math.hypot(dx, dz) || 1;
        // Outward normal for our (0,+R)->(+W,+H) ordering is (-dz, 0, +dx) / len
        const nx = -dz / len;
        const nz = dx / len;
        const t0 = pushV(x0, 0, z0, nx, 0, nz, 0.04, 0.04);
        const t1 = pushV(x1, 0, z1, nx, 0, nz, 0.04, 0.04);
        const b1 = pushV(x1, -depth, z1, nx, 0, nz, 0.02, 0.02);
        const b0 = pushV(x0, -depth, z0, nx, 0, nz, 0.02, 0.02);
        indicesOut.push(t0, b0, b1, t0, b1, t1);
      }

      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setAttribute('normal', new THREE.Float32BufferAttribute(normals, 3));
      geo.setAttribute('uv', new THREE.Float32BufferAttribute(uvs, 2));
      geo.setIndex(indicesOut);
      return geo;
    };

    // Thin glowing outline rim shown ONLY around open broken holes (st === 2)!
    const buildHoleRimGeo = (polyXZ: Array<[number, number]>, rimFrac = 0.89): THREE.BufferGeometry => {
      const n = polyXZ.length;
      const positions: number[] = [];
      const indicesOut: number[] = [];
      let cx = 0;
      let cz = 0;
      for (const [vx, vz] of polyXZ) {
        cx += vx;
        cz += vz;
      }
      cx /= n;
      cz /= n;

      for (let i = 0; i < n; i++) {
        const [ox, oz] = polyXZ[i];
        const ix = cx + (ox - cx) * rimFrac;
        const iz = cz + (oz - cz) * rimFrac;
        positions.push(ox, 0, oz);
        positions.push(ix, 0, iz);
      }
      for (let i = 0; i < n; i++) {
        const a = i * 2;
        const b = a + 1;
        const c = ((i + 1) % n) * 2;
        const d = c + 1;
        indicesOut.push(a, c, b, b, c, d);
      }
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
      geo.setIndex(indicesOut);
      return geo;
    };

    const FULL_R = 442.4;
    const FULL_W = 383.15;
    const FULL_H = 221.2;
    const fullHexPoly: Array<[number, number]> = [
      [0, FULL_R],
      [FULL_W, FULL_H],
      [FULL_W, -FULL_H],
      [0, -FULL_R],
      [-FULL_W, -FULL_H],
      [-FULL_W, FULL_H],
    ];

    // Exact RocketSim Row-0 clipped half-hex (Blue half z >= +1.5 relative to center at z = +127.368;
    // Orange Row-0 uses the same geometry rotated 180 deg around Y -> z <= -1.5 relative to z = -127.368!)
    const halfHexPoly: Array<[number, number]> = [
      [0, FULL_R],
      [FULL_W, FULL_H],
      [FULL_W, 1.5],
      [-FULL_W, 1.5],
      [-FULL_W, FULL_H],
    ];

    const tileTopTex = createDropshotTileTexture();
    const tileMat = new THREE.MeshLambertMaterial({
      map: tileTopTex,
      color: 0xffffff,
    });
    const holeRimMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -1,
      polygonOffsetUnits: -2,
    });

    this.dsFullTileInst = new THREE.InstancedMesh(buildTilePrismGeo(fullHexPoly, 62), tileMat, 114);
    this.dsHalfTileInst = new THREE.InstancedMesh(buildTilePrismGeo(halfHexPoly, 62), tileMat, 26);
    this.dsFullHoleRimInst = new THREE.InstancedMesh(buildHoleRimGeo(fullHexPoly, 0.89), holeRimMat, 114);
    this.dsHalfHoleRimInst = new THREE.InstancedMesh(buildHoleRimGeo(halfHexPoly, 0.88), holeRimMat, 26);

    for (const inst of [this.dsFullTileInst, this.dsHalfTileInst]) {
      inst.receiveShadow = true;
      inst.frustumCulled = false;
    }
    for (const inst of [this.dsFullHoleRimInst, this.dsHalfHoleRimInst]) {
      inst.frustumCulled = false;
    }

    let fullCursor = 0;
    let halfCursor = 0;
    for (let i = 0; i < 140; i++) {
      const rlX = tilePositionsXY[i * 2 + 0];
      const rlY = tilePositionsXY[i * 2 + 1];
      rlPosToThree(rlX, rlY, 0, this.tmpPos);
      this.dsTileCoordsThree[i * 2 + 0] = this.tmpPos.x;
      this.dsTileCoordsThree[i * 2 + 1] = this.tmpPos.z;

      const localIdx = i % 70;
      const isRow0Half = localIdx < 13; // First row along midline has 13 half-hex tiles per team!
      this.dsTileIsHalf[i] = isRow0Half ? 1 : 0;
      this.dsTileSlotMap[i] = isRow0Half ? halfCursor++ : fullCursor++;
    }

    this.dropshotGroup.add(
      this.dsFullTileInst,
      this.dsHalfTileInst,
      this.dsFullHoleRimInst,
      this.dsHalfHoleRimInst
    );
    this.dsTileStateCache.fill(255); // Force initial sync

    // Debug collision wireframe for Dropshot
    const dsWireSource = new THREE.BufferGeometry();
    dsWireSource.setAttribute('position', new THREE.BufferAttribute(posThree, 3));
    dsWireSource.setIndex([...buckets[1], ...buckets[5]]);
    this.dsWireframeOverlay = new THREE.LineSegments(
      new THREE.WireframeGeometry(dsWireSource),
      new THREE.LineBasicMaterial({ color: 0x38bdf8, transparent: true, opacity: 0.42 })
    );
    this.dsWireframeOverlay.visible = false;
    this.dropshotGroup.add(this.dsWireframeOverlay);
  }

  public updateDropshotTiles(tileStates: Uint8Array): void {
    if (!this.dsFullTileInst || !this.dsHalfTileInst || !this.dsFullHoleRimInst || !this.dsHalfHoleRimInst) {
      return;
    }
    const isDay = this.currentTheme === 'day';

    let fullDirty = false;
    let halfDirty = false;
    let fullColorDirty = false;
    let halfColorDirty = false;
    let fullRimDirty = false;
    let halfRimDirty = false;
    let fullRimColorDirty = false;
    let halfRimColorDirty = false;

    for (let i = 0; i < 140; i++) {
      const st = tileStates[i] ?? 0;
      if (!this.dsTileDirtyTheme && st === this.dsTileStateCache[i]) continue;
      this.dsTileStateCache[i] = st;

      const isOrange = i >= 70;
      const isHalf = this.dsTileIsHalf[i] === 1;
      const slot = this.dsTileSlotMap[i];
      const x = this.dsTileCoordsThree[i * 2 + 0];
      const z = this.dsTileCoordsThree[i * 2 + 1];
      const rotY = isHalf && isOrange ? Math.PI : 0;

      const tileInst = isHalf ? this.dsHalfTileInst : this.dsFullTileInst;
      const rimInst = isHalf ? this.dsHalfHoleRimInst : this.dsFullHoleRimInst;

      if (st === 2) {
        // Broken tile: hide plate completely -> opens straight down into the deep reactor pit!
        this.dummy.position.set(x, -80, z);
        this.dummy.rotation.set(0, rotY, 0);
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        tileInst.setMatrixAt(slot, this.dummy.matrix);
        if (isHalf) halfDirty = true;
        else fullDirty = true;

        // Bright glowing hex outline highlighting the open scoring hole
        this.dummy.position.set(x, 1.4, z);
        this.dummy.rotation.set(0, rotY, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        rimInst.setMatrixAt(slot, this.dummy.matrix);
        this.tmpColor.setHex(isOrange ? 0xff7b1a : 0x22d3ee);
        rimInst.setColorAt(slot, this.tmpColor);
        if (isHalf) {
          halfRimDirty = true;
          halfRimColorDirty = true;
        } else {
          fullRimDirty = true;
          fullRimColorDirty = true;
        }
      } else if (st === 1) {
        // Damaged tile (1 hit from breaking!): recessed -8 UU and glowing bright vibrant Blue / Orange!
        this.dummy.position.set(x, -8.0, z);
        this.dummy.rotation.set(0, rotY, 0);
        this.dummy.scale.set(0.992, 1, 0.992);
        this.dummy.updateMatrix();
        tileInst.setMatrixAt(slot, this.dummy.matrix);
        this.tmpColor.setHex(isOrange ? 0xff8a1f : 0x22c7ff);
        tileInst.setColorAt(slot, this.tmpColor);

        // Hide broken-hole rim
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        rimInst.setMatrixAt(slot, this.dummy.matrix);

        if (isHalf) {
          halfDirty = true;
          halfColorDirty = true;
          halfRimDirty = true;
        } else {
          fullDirty = true;
          fullColorDirty = true;
          fullRimDirty = true;
        }
      } else {
        // Intact tile: crisp flush Core 707 armored deck at y=0 with clean subtle team tint!
        this.dummy.position.set(x, 0.0, z);
        this.dummy.rotation.set(0, rotY, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.updateMatrix();
        tileInst.setMatrixAt(slot, this.dummy.matrix);
        if (isDay) {
          this.tmpColor.setHex(isOrange ? 0x7c5d4c : 0x4c6e91);
        } else {
          this.tmpColor.setHex(isOrange ? 0x5c4032 : 0x2f5173);
        }
        tileInst.setColorAt(slot, this.tmpColor);

        // Hide broken-hole rim on intact tiles (eliminates ALL grazing-angle flicker!)
        this.dummy.scale.set(0, 0, 0);
        this.dummy.updateMatrix();
        rimInst.setMatrixAt(slot, this.dummy.matrix);

        if (isHalf) {
          halfDirty = true;
          halfColorDirty = true;
          halfRimDirty = true;
        } else {
          fullDirty = true;
          fullColorDirty = true;
          fullRimDirty = true;
        }
      }
    }

    this.dsTileDirtyTheme = false;
    if (fullDirty) this.dsFullTileInst.instanceMatrix.needsUpdate = true;
    if (halfDirty) this.dsHalfTileInst.instanceMatrix.needsUpdate = true;
    if (fullColorDirty && this.dsFullTileInst.instanceColor) this.dsFullTileInst.instanceColor.needsUpdate = true;
    if (halfColorDirty && this.dsHalfTileInst.instanceColor) this.dsHalfTileInst.instanceColor.needsUpdate = true;
    if (fullRimDirty) this.dsFullHoleRimInst.instanceMatrix.needsUpdate = true;
    if (halfRimDirty) this.dsHalfHoleRimInst.instanceMatrix.needsUpdate = true;
    if (fullRimColorDirty && this.dsFullHoleRimInst.instanceColor) this.dsFullHoleRimInst.instanceColor.needsUpdate = true;
    if (halfRimColorDirty && this.dsHalfHoleRimInst.instanceColor) this.dsHalfHoleRimInst.instanceColor.needsUpdate = true;
  }

  /**
   * Builds circular-filleted illuminated perimeter speed-bands, subtle crossbar/wall depth cues,
   * and crisp overhead ceiling ribs & perimeter frame (only 3 static draw calls total!).
   */
  private buildPerimeterNeonTrim(): void {
    const EXT_X = RL_CONST.ARENA_EXTENT_X;
    const EXT_Y = RL_CONST.ARENA_EXTENT_Y;
    const GW = RL_CONST.GOAL_HALF_WIDTH;
    const SQRT2 = Math.SQRT2;
    const R_HORIZ = 256 * (2 + SQRT2);
    const T_HORIZ = 256 * SQRT2;
    const backArcStartX = 2944 - T_HORIZ;
    const sideArcEndZ = 3968 - T_HORIZ;
    const inset = 5;

    const buildQuadrantPts = (startX: number): Array<[number, number]> => {
      const pts: Array<[number, number]> = [];
      pts.push([startX, EXT_Y - inset]);
      pts.push([backArcStartX, EXT_Y - inset]);

      const c1x = backArcStartX;
      const c1z = EXT_Y - R_HORIZ;
      const rIn = R_HORIZ - inset;
      for (let i = 1; i <= 8; i++) {
        const ang = Math.PI * 0.5 - (Math.PI * 0.25 * i) / 8;
        pts.push([c1x + rIn * Math.cos(ang), c1z + rIn * Math.sin(ang)]);
      }

      const invS2 = inset / SQRT2;
      pts.push([3840 - invS2, 4224 - invS2]);

      const c2x = EXT_X - R_HORIZ;
      const c2z = sideArcEndZ;
      for (let i = 1; i <= 8; i++) {
        const ang = Math.PI * 0.25 - (Math.PI * 0.25 * i) / 8;
        pts.push([c2x + rIn * Math.cos(ang), c2z + rIn * Math.sin(ang)]);
      }

      pts.push([EXT_X - inset, 0]);
      return pts;
    };

    const blueGeos: THREE.BufferGeometry[] = [];
    const orangeGeos: THREE.BufferGeometry[] = [];
    const cueGeos: THREE.BufferGeometry[] = [];
    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const s = new THREE.Vector3(1, 1, 1);
    const e = new THREE.Euler();

    const addBand = (
      yHeight: number,
      thickness: number,
      skipGoal: boolean,
      neutralTarget?: THREE.BufferGeometry[]
    ) => {
      const qPts = buildQuadrantPts(skipGoal ? GW : 0);
      const pushPolyline = (sx: number, sz: number, bucket: THREE.BufferGeometry[]) => {
        for (let i = 0; i < qPts.length - 1; i++) {
          const x1 = qPts[i][0] * sx;
          const z1 = qPts[i][1] * sz;
          const x2 = qPts[i + 1][0] * sx;
          const z2 = qPts[i + 1][1] * sz;
          const len = Math.hypot(x2 - x1, z2 - z1) + thickness * 0.35;
          const g = new THREE.BoxGeometry(len, thickness, thickness);
          e.set(0, -Math.atan2(z2 - z1, x2 - x1), 0);
          q.setFromEuler(e);
          p.set((x1 + x2) * 0.5, yHeight, (z1 + z2) * 0.5);
          m4.compose(p, q, s);
          g.applyMatrix4(m4);
          bucket.push(g);
        }
      };
      pushPolyline(1, 1, neutralTarget ?? blueGeos);
      pushPolyline(-1, 1, neutralTarget ?? blueGeos);
      pushPolyline(1, -1, neutralTarget ?? orangeGeos);
      pushPolyline(-1, -1, neutralTarget ?? orangeGeos);
    };

    // Team-colored wall elevation bands (caps the opaque lower lip cleanly at 258, mid-wall 1024, top curve 1536)
    addBand(258, 12, true);
    addBand(1024, 8, false);
    addBand(1536, 10, false);

    // Subtle crossbar-height altitude reference hairline (643 UU)
    addBand(RL_CONST.GOAL_HEIGHT, 5.5, true, cueGeos);

    const pushAxisBox = (
      bucket: THREE.BufferGeometry[],
      w: number,
      h: number,
      d: number,
      x: number,
      y: number,
      z: number
    ) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      bucket.push(g);
    };

    for (const side of [-1, 1]) {
      for (const zMark of [-2560, 0, 2560]) {
        const thick = zMark === 0 ? 12 : 7;
        pushAxisBox(cueGeos, thick, 1272, thick, side * (EXT_X - 7), 896, zMark);
      }
    }

    const ceilY = RL_CONST.ARENA_HEIGHT - 6;
    const flatX = EXT_X - 524;
    const flatZ = EXT_Y - 524;
    const cornerZ = 3740;
    const cornerX = 2716;
    for (const zRib of [-3840, -2560, -1280, 0, 1280, 2560, 3840]) {
      const halfSpan = Math.abs(zRib) > cornerZ ? flatX - (Math.abs(zRib) - cornerZ) : flatX;
      const wThick = zRib === 0 ? 18 : 11;
      pushAxisBox(cueGeos, halfSpan * 2, 8, wThick, 0, ceilY, zRib);
    }
    for (const xRib of [-2560, -1280, 0, 1280, 2560]) {
      const halfLen = Math.abs(xRib) > cornerX ? flatZ - (Math.abs(xRib) - cornerX) : flatZ;
      const wThick = xRib === 0 ? 16 : 10;
      pushAxisBox(cueGeos, wThick, 8, halfLen * 2, xRib, ceilY, 0);
    }
    const borderThick = 14;
    pushAxisBox(cueGeos, borderThick, 10, cornerZ * 2, -flatX, ceilY, 0);
    pushAxisBox(cueGeos, borderThick, 10, cornerZ * 2, flatX, ceilY, 0);
    pushAxisBox(cueGeos, cornerX * 2, 10, borderThick, 0, ceilY, -flatZ);
    pushAxisBox(cueGeos, cornerX * 2, 10, borderThick, 0, ceilY, flatZ);
    const diagLenC = Math.hypot(flatX - cornerX, flatZ - cornerZ) + borderThick * 0.5;
    for (const sx of [-1, 1]) {
      for (const sz of [-1, 1]) {
        const g = new THREE.BoxGeometry(diagLenC, 10, borderThick);
        const mx = sx * (flatX + cornerX) * 0.5;
        const mz = sz * (flatZ + cornerZ) * 0.5;
        const ang = -Math.atan2(sz * (flatZ - cornerZ), sx * (cornerX - flatX));
        e.set(0, ang, 0);
        q.setFromEuler(e);
        p.set(mx, ceilY, mz);
        m4.compose(p, q, s);
        g.applyMatrix4(m4);
        cueGeos.push(g);
      }
    }

    const bMerged = mergeStaticGeos(blueGeos);
    if (bMerged) this.soccarGroup.add(new THREE.Mesh(bMerged, new THREE.MeshBasicMaterial({ color: 0x38bdf8 })));
    const oMerged = mergeStaticGeos(orangeGeos);
    if (oMerged) this.soccarGroup.add(new THREE.Mesh(oMerged, new THREE.MeshBasicMaterial({ color: 0xf97316 })));
    const cMerged = mergeStaticGeos(cueGeos);
    if (cMerged) {
      this.cueMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.42,
        depthWrite: false,
      });
      const cueMesh = new THREE.Mesh(cMerged, this.cueMat);
      cueMesh.renderOrder = 3;
      this.soccarGroup.add(cueMesh);
    }
  }

  private buildGoalFrames(): void {
    const metalGeos: THREE.BufferGeometry[] = [];
    const blueGlowGeos: THREE.BufferGeometry[] = [];
    const orangeGlowGeos: THREE.BufferGeometry[] = [];
    const lineGeos: THREE.BufferGeometry[] = [];

    // Round tube along a path of points (curves are baked in as densely sampled arcs)
    const pathTube = (bucket: THREE.BufferGeometry[], r: number, pts: THREE.Vector3[], radial = 14) => {
      const curve = new PolylineCurve(pts);
      const segs = Math.max(8, Math.min(400, Math.round(curve.getLength() / 12)));
      bucket.push(new THREE.TubeGeometry(curve, segs, r, radial, false));
    };
    const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

    /*
     * Goal shape, as in RL: the opening is 1786 x 642.775 and the goal is 880 deep. The collision
     * net (which the physics uses and the net mesh is drawn from) is square at the front, and its
     * back edges are all rounded with a 200 uu radius: the roof curves down into the back wall and
     * the side walls curve in to meet it. The frame follows those curves, and the mouth gets
     * rounded top corners where the crossbar sweeps into the posts. A ball can't reach far enough
     * into a top corner to touch the rounded part, so none of this needs a physics change.
     */
    const X0 = RL_CONST.GOAL_HALF_WIDTH;
    const H0 = RL_CONST.GOAL_HEIGHT;
    const D = RL_CONST.GOAL_DEPTH;
    const RB = 200; // back edge radius of the collision net
    const DF = D - RB; // depth where the back rounding starts
    const R_MOUTH = 95; // corner radius of the post/crossbar centreline

    /** Rounded "upside-down U" of posts and crossbar: half width X, height Y, corner radius R. */
    const mouthU = (X: number, Y: number, R: number, z: number, y0 = -10): THREE.Vector3[] => {
      const pts: THREE.Vector3[] = [V(-X, y0, z), V(-X, Y - R, z)];
      for (let i = 1; i <= 16; i++) {
        const a = Math.PI - (i / 16) * (Math.PI / 2);
        pts.push(V(-X + R + R * Math.cos(a), Y - R + R * Math.sin(a), z));
      }
      pts.push(V(X - R, Y, z));
      for (let i = 1; i <= 16; i++) {
        const a = Math.PI / 2 - (i / 16) * (Math.PI / 2);
        pts.push(V(X - R + R * Math.cos(a), Y - R + R * Math.sin(a), z));
      }
      pts.push(V(X, y0, z));
      return pts;
    };

    const addGoalFrame = (zMouth: number, glowBucket: THREE.BufferGeometry[], dir: number) => {
      const r = 14; // post radius
      const o = 8; // how far the rear rails sit outside the net
      const Z = (d: number) => zMouth + dir * d;

      // Posts and crossbar in one piece, with rounded top corners
      pathTube(metalGeos, r, mouthU(X0 + r, H0 + r, R_MOUTH, zMouth), 16);

      for (const sx of [-1, 1]) {
        // Roof rail along the top side edge of the net: it leaves the rounded mouth corner, runs
        // back along the roof, then sweeps down and in over the rounded back corner
        const cx = X0 + r - R_MOUTH;
        const cy = H0 + r - R_MOUTH;
        const sx0 = cx + R_MOUTH * Math.SQRT1_2;
        const sy0 = cy + R_MOUTH * Math.SQRT1_2;
        const roof: THREE.Vector3[] = [];
        for (let i = 0; i <= 10; i++) {
          const d = (i / 10) * 160;
          const k = THREE.MathUtils.smoothstep(d, 0, 160);
          roof.push(V(sx * THREE.MathUtils.lerp(sx0, X0 + o, k), THREE.MathUtils.lerp(sy0, H0 + o, k), Z(d)));
        }
        roof.push(V(sx * (X0 + o), H0 + o, Z(DF)));
        for (let i = 1; i <= 20; i++) {
          const th = (i / 20) * (Math.PI / 2);
          const c = (RB + o) * Math.cos(th);
          roof.push(V(sx * (X0 - RB + c), H0 - RB + c, Z(DF + (RB + o) * Math.sin(th))));
        }
        // ...and straight down the back corner to the ground
        roof.push(V(sx * (X0 - RB), -10, Z(D + o)));
        pathTube(metalGeos, 6, roof, 10);

        // Thin ribs that trace the roof-to-back curve across the net
        const rx = sx * (X0 - RB) * 0.5;
        const rib: THREE.Vector3[] = [V(rx, H0 + r * 0.6, Z(0)), V(rx, H0 + o * 0.5, Z(DF))];
        for (let i = 1; i <= 16; i++) {
          const th = (i / 16) * (Math.PI / 2);
          rib.push(V(rx, H0 - RB + (RB + o * 0.5) * Math.cos(th), Z(DF + (RB + o * 0.5) * Math.sin(th))));
        }
        rib.push(V(rx, -10, Z(D + o * 0.5)));
        pathTube(metalGeos, 3.5, rib, 8);
      }

      // Bar across the top of the back wall, joining the two roof rails
      pathTube(metalGeos, 6, [V(-(X0 - RB), H0 - RB, Z(D + o)), V(X0 - RB, H0 - RB, Z(D + o))], 10);

      // Ground rail wrapping round the base of the net, rounded at the back corners like the net
      const ground: THREE.Vector3[] = [V(-(X0 + o), 4, Z(0)), V(-(X0 + o), 4, Z(DF))];
      for (let i = 1; i <= 16; i++) {
        const th = (i / 16) * (Math.PI / 2);
        ground.push(V(-(X0 - RB + (RB + o) * Math.cos(th)), 4, Z(DF + (RB + o) * Math.sin(th))));
      }
      for (let i = 0; i <= 16; i++) {
        const th = Math.PI / 2 - (i / 16) * (Math.PI / 2);
        ground.push(V(X0 - RB + (RB + o) * Math.cos(th), 4, Z(DF + (RB + o) * Math.sin(th))));
      }
      ground.push(V(X0 + o, 4, Z(0)));
      pathTube(metalGeos, 5, ground, 10);

      // Slim team-colour accent along the inside of the frame, following its rounded corners
      const ins = r * 0.6;
      pathTube(glowBucket, 2.6, mouthU(X0 + r - ins, H0 + r - ins, R_MOUTH - ins, zMouth + dir * (r + 2), 0), 8);

      // Painted goal line across the mouth
      const line = new THREE.PlaneGeometry((X0 + r) * 2, 14);
      line.rotateX(-Math.PI / 2);
      line.translate(0, 1.2, zMouth - dir * 7);
      lineGeos.push(line);
    };

    addGoalFrame(RL_CONST.ARENA_EXTENT_Y, blueGlowGeos, 1);
    addGoalFrame(-RL_CONST.ARENA_EXTENT_Y, orangeGlowGeos, -1);
    this.buildGoalForcefields();

    const mMerged = mergeStaticGeos(metalGeos);
    if (mMerged) {
      const frame = new THREE.Mesh(mMerged, new THREE.MeshStandardMaterial({ color: 0xf5f7fa, metalness: 0.55, roughness: 0.28 }));
      frame.castShadow = true;
      this.soccarGroup.add(frame);
    }
    const bMerged = mergeStaticGeos(blueGlowGeos);
    if (bMerged) this.soccarGroup.add(new THREE.Mesh(bMerged, new THREE.MeshBasicMaterial({ color: 0x38bdf8 })));
    const oMerged = mergeStaticGeos(orangeGlowGeos);
    if (oMerged) this.soccarGroup.add(new THREE.Mesh(oMerged, new THREE.MeshBasicMaterial({ color: 0xf97316 })));
    const lMerged = mergeStaticGeos(lineGeos);
    if (lMerged) this.soccarGroup.add(new THREE.Mesh(lMerged, new THREE.MeshBasicMaterial({ color: 0xffffff, polygonOffset: true, polygonOffsetFactor: -2 })));
  }

  private goalFields: Array<{ mesh: THREE.Mesh; mat: THREE.ShaderMaterial; z: number }> = [];

  /** Translucent energy plane across each goal mouth (original effect): hex weave, edge glow, shimmer. */
  private buildGoalForcefields(): void {
    const halfW = RL_CONST.GOAL_HALF_WIDTH;
    const h = RL_CONST.GOAL_HEIGHT;
    const make = (z: number, color: number) => {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(color) },
          uTime: { value: 0 },
          uNear: { value: 0 },
          uHit: { value: new THREE.Vector2(0, 0) },
          uSize: { value: new THREE.Vector2(halfW * 2, h) },
          // matches the inside edge of the frame's rounded corners (centreline radius 95, post radius 14)
          uCorner: { value: 95 - 14 },
        },
        vertexShader: `
          varying vec2 vUv;
          void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
        fragmentShader: `
          uniform vec3 uColor; uniform float uTime; uniform float uNear; uniform vec2 uHit; uniform vec2 uSize; uniform float uCorner;
          varying vec2 vUv;
          // distance to the nearest hex-cell edge
          float hexEdge(vec2 p) {
            p.x *= 0.57735 * 2.0;
            p.y += mod(floor(p.x), 2.0) * 0.5;
            p = abs(fract(p) - 0.5);
            return abs(max(p.x * 1.5 + p.y, p.y * 2.0) - 1.0);
          }
          void main() {
            vec2 world = vUv * uSize;
            float edge = hexEdge(world / 70.0);
            float hexLine = 1.0 - smoothstep(0.0, 0.08, edge);
            // frame glow around the border of the mouth, whose top corners are rounded like the frame
            vec2 p = vec2(abs(world.x - uSize.x * 0.5), world.y);
            vec2 c = vec2(uSize.x * 0.5, uSize.y) - uCorner;
            float bd = min(min(uSize.x * 0.5 - p.x, uSize.y - p.y), p.y);
            if (p.x > c.x && p.y > c.y) bd = min(uCorner - length(p - c), p.y);
            if (bd < 0.0) discard;
            float border = 1.0 - smoothstep(0.0, 40.0, bd);
            // slow vertical shimmer bands
            float shimmer = 0.5 + 0.5 * sin(world.y * 0.03 - uTime * 2.2 + sin(world.x * 0.01 + uTime) * 1.5);
            // ripple rings around the ball's position when it's close
            float d = length(world - uHit);
            float ripple = (0.5 + 0.5 * sin(d * 0.06 - uTime * 9.0)) * (1.0 - smoothstep(0.0, 420.0, d)) * uNear;
            float a = hexLine * (0.10 + 0.25 * shimmer + 0.6 * uNear) + border * (0.35 + 0.4 * uNear) + ripple * 0.6 + 0.03;
            gl_FragColor = vec4(uColor * (1.2 + uNear), a);
          }`,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
      });
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(halfW * 2, h), mat);
      mesh.position.set(0, h / 2, z);
      mesh.renderOrder = 5;
      this.soccarGroup.add(mesh);
      this.goalFields.push({ mesh, mat, z });
    };
    make(RL_CONST.ARENA_EXTENT_Y, 0x38bdf8); // blue net (RL -Y -> three +Z)
    make(-RL_CONST.ARENA_EXTENT_Y, 0xf97316); // orange net
  }

  /** Brighten / ripple each goal's forcefield as the ball approaches it (ball position in three space). */
  updateGoalFields(ball: THREE.Vector3, dt: number): void {
    const halfW = RL_CONST.GOAL_HALF_WIDTH;
    for (const f of this.goalFields) {
      const u = f.mat.uniforms;
      u.uTime.value += dt;
      const dz = Math.abs(ball.z - f.z);
      const lateral = Math.max(0, Math.abs(ball.x) - halfW) + Math.max(0, ball.y - RL_CONST.GOAL_HEIGHT);
      const target = Math.max(0, 1 - dz / 1400) * Math.max(0, 1 - lateral / 600);
      u.uNear.value += (target - u.uNear.value) * Math.min(1, dt * 6);
      // plane-local coords (planes are unrotated, so uv.x follows world x for both goals)
      const lx = ball.x + halfW;
      (u.uHit.value as THREE.Vector2).set(lx, ball.y);
    }
  }

  private buildBoostPads(): void {
    const bigBaseGeo = new THREE.CylinderGeometry(64, 74, 7, 40);
    const smallBaseGeo = new THREE.CylinderGeometry(35, 41, 4.5, 28);
    // big pads: a smooth energy core; small pads: a flattened glowing lozenge
    const bigOrbGeo = new THREE.IcosahedronGeometry(36, 4);
    const smallOrbGeo = new THREE.SphereGeometry(24, 24, 12);
    smallOrbGeo.scale(1, 0.42, 1);
    const bigRingGeo = new THREE.RingGeometry(46, 64, 64);
    bigRingGeo.rotateX(-Math.PI / 2);
    const smallRingGeo = new THREE.RingGeometry(24, 36, 48);
    smallRingGeo.rotateX(-Math.PI / 2);
    const haloGeo = new THREE.PlaneGeometry(170, 170);
    haloGeo.rotateX(-Math.PI / 2);
    const beamGeo = new THREE.CylinderGeometry(50, 60, 340, 24, 1, true);
    beamGeo.translate(0, 170, 0);

    const baseMat = createPadBaseMaterial(64, 0xf59e0b);
    const smallBaseMat = createPadBaseMaterial(35, 0xeab308);
    const bigOrbMat = createOrbMaterial(0xc2620a, 0xffe58a, 0);
    const smallOrbMat = createOrbMaterial(0xb7860b, 0xfff3b0, 1.7);
    const ringMat = createRingMaterial(46, 64, 12);
    const smallRingMat = createRingMaterial(24, 36, 8);
    const haloMat = new THREE.MeshBasicMaterial({
      map: createGlowSpriteTexture('rgba(255,214,80,0.85)', 'rgba(245,158,11,0.22)'),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.5,
    });

    this.bigBaseInst = new THREE.InstancedMesh(bigBaseGeo, baseMat, 6);
    this.smallBaseInst = new THREE.InstancedMesh(smallBaseGeo, smallBaseMat, 28);
    this.bigOrbInst = new THREE.InstancedMesh(bigOrbGeo, bigOrbMat, 6);
    this.smallOrbInst = new THREE.InstancedMesh(smallOrbGeo, smallOrbMat, 28);
    this.bigRingInst = new THREE.InstancedMesh(bigRingGeo, ringMat, 6);
    this.smallRingInst = new THREE.InstancedMesh(smallRingGeo, smallRingMat, 28);
    this.beamInst = new THREE.InstancedMesh(beamGeo, createBeamMaterial(0xffc04d), 6);
    this.beamInst.frustumCulled = false;
    this.beamInst.renderOrder = 5;
    this.bigBaseInst.receiveShadow = true;
    this.smallBaseInst.receiveShadow = true;
    this.haloInst = new THREE.InstancedMesh(haloGeo, haloMat, 34);

    this.bigBaseInst.frustumCulled = false;
    this.smallBaseInst.frustumCulled = false;
    this.bigOrbInst.frustumCulled = false;
    this.smallOrbInst.frustumCulled = false;
    this.bigRingInst.frustumCulled = false;
    this.smallRingInst.frustumCulled = false;
    this.haloInst.frustumCulled = false;

    this.padGroup.add(
      this.bigBaseInst,
      this.smallBaseInst,
      this.bigOrbInst,
      this.smallOrbInst,
      this.bigRingInst,
      this.smallRingInst,
      this.haloInst,
      this.beamInst
    );
    this.padActiveCache.fill(255);
  }

  setDebugWireframe(visible: boolean): void {
    if (this.wireframeOverlay) this.wireframeOverlay.visible = visible;
    if (this.dsWireframeOverlay) this.dsWireframeOverlay.visible = visible;
  }

  updateBoostPads(pads: BoostPadSnapshot[], dt: number): void {
    if (this.currentMode === 'dropshot') return;
    this.pulseTime += dt;
    PAD_TIME.value = this.pulseTime;
    const count = Math.min(pads.length, 34);

    if (!this.padsInitialized && count > 0) {
      // Skip init if pad coordinates are not yet populated (e.g. booted in Dropshot)
      if (Math.abs(pads[0].x) < 1 && Math.abs(pads[0].y) < 1) return;
      this.padsInitialized = true;
      this.padActiveCache.fill(255);
      for (let i = 0; i < count; i++) {
        const p = pads[i];
        const unused = i > 0 && Math.abs(p.x) < 1 && Math.abs(p.y) < 1;
        this.padUnused[i] = unused ? 1 : 0;
        rlPosToThree(p.x, p.y, 0, this.tmpPos);
        this.padCoordsThree[i * 2 + 0] = this.tmpPos.x;
        this.padCoordsThree[i * 2 + 1] = this.tmpPos.z;

        const isBig = i < 6;
        const sc = unused ? 0 : 1;
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(sc, sc, sc);
        this.dummy.position.set(this.tmpPos.x, isBig ? 3 : 2, this.tmpPos.z);
        this.dummy.updateMatrix();
        if (isBig) this.bigBaseInst.setMatrixAt(i, this.dummy.matrix);
        else this.smallBaseInst.setMatrixAt(i - 6, this.dummy.matrix);

        this.dummy.position.set(this.tmpPos.x, isBig ? 6.5 : 4.5, this.tmpPos.z);
        this.dummy.updateMatrix();
        if (isBig) this.bigRingInst.setMatrixAt(i, this.dummy.matrix);
        else this.smallRingInst.setMatrixAt(i - 6, this.dummy.matrix);
        if (unused) {
          if (isBig) this.bigOrbInst.setMatrixAt(i, this.dummy.matrix);
          else this.smallOrbInst.setMatrixAt(i - 6, this.dummy.matrix);
          this.haloInst.setMatrixAt(i, this.dummy.matrix);
        }
        if (isBig) {
          this.dummy.scale.set(0, 0, 0);
          this.dummy.updateMatrix();
          this.beamInst.setMatrixAt(i, this.dummy.matrix);
        }
      }
      this.beamInst.instanceMatrix.needsUpdate = true;
      this.bigOrbInst.instanceMatrix.needsUpdate = true;
      this.smallOrbInst.instanceMatrix.needsUpdate = true;
      this.haloInst.instanceMatrix.needsUpdate = true;
      this.bigBaseInst.instanceMatrix.needsUpdate = true;
      this.smallBaseInst.instanceMatrix.needsUpdate = true;
      this.bigRingInst.instanceMatrix.needsUpdate = true;
      this.smallRingInst.instanceMatrix.needsUpdate = true;
    }

    let bigOrbsDirty = false;
    let smallOrbsDirty = false;
    let bigRingsDirty = false;
    let smallRingsDirty = false;
    let halosDirty = false;

    for (let i = 0; i < count; i++) {
      if (this.padUnused[i]) continue;
      const px = this.padCoordsThree[i * 2 + 0];
      const pz = this.padCoordsThree[i * 2 + 1];
      const active = pads[i].cooldown <= 0.001 ? 1 : 0;
      const changed = active !== this.padActiveCache[i];
      const isBig = i < 6;

      if (isBig) {
        if (active) {
          const bob = Math.sin(this.pulseTime * 3.4 + i) * 7;
          this.dummy.position.set(px, 60 + bob, pz);
          this.dummy.rotation.set(Math.sin(this.pulseTime * 1.3 + i) * 0.18, this.pulseTime * 1.9 + i, 0);
          this.dummy.scale.set(1, 1, 1);
          this.dummy.updateMatrix();
          this.bigOrbInst.setMatrixAt(i, this.dummy.matrix);
          bigOrbsDirty = true;

          if (changed) {
            this.dummy.position.set(px, 4, pz);
            this.dummy.rotation.set(0, 0, 0);
            this.dummy.scale.set(1, 1, 1);
            this.dummy.updateMatrix();
            this.haloInst.setMatrixAt(i, this.dummy.matrix);
            this.beamInst.setMatrixAt(i, this.dummy.matrix);
            halosDirty = true;
          }
        } else {
          // RL v2.66: large pads show a recharge indicator that gradually refills over the 10 s respawn.
          // Here the orb regrows (small & low -> full size) while the ring brightens toward the active color.
          const progress = Math.max(0, Math.min(1, 1 - pads[i].cooldown / 10));
          const sc = 0.15 + progress * 0.6;
          this.dummy.position.set(px, 18 + progress * 34, pz);
          this.dummy.rotation.set(0, this.pulseTime * 0.9 + i, 0);
          this.dummy.scale.set(sc, sc, sc);
          this.dummy.updateMatrix();
          this.bigOrbInst.setMatrixAt(i, this.dummy.matrix);
          bigOrbsDirty = true;
          if (changed) {
            this.dummy.scale.set(0, 0, 0);
            this.dummy.updateMatrix();
            this.haloInst.setMatrixAt(i, this.dummy.matrix);
            this.beamInst.setMatrixAt(i, this.dummy.matrix);
            halosDirty = true;
          }
          this.tmpRingColor.copy(this.inactiveRingColor).lerp(this.activeRingColor, progress * 0.65);
          this.bigRingInst.setColorAt(i, this.tmpRingColor);
          bigRingsDirty = true;
        }

        if (changed && active) {
          this.bigRingInst.setColorAt(i, this.activeRingColor);
          bigRingsDirty = true;
        }
      } else if (changed) {
        const si = i - 6;
        if (active) {
          this.dummy.position.set(px, 8, pz);
          this.dummy.rotation.set(0, 0, 0);
          this.dummy.scale.set(1, 1, 1);
          this.dummy.updateMatrix();
          this.smallOrbInst.setMatrixAt(si, this.dummy.matrix);

          this.dummy.position.set(px, 4, pz);
          this.dummy.scale.set(0.55, 0.55, 0.55);
          this.dummy.updateMatrix();
          this.haloInst.setMatrixAt(i, this.dummy.matrix);
        } else {
          this.dummy.scale.set(0, 0, 0);
          this.dummy.updateMatrix();
          this.smallOrbInst.setMatrixAt(si, this.dummy.matrix);
          this.haloInst.setMatrixAt(i, this.dummy.matrix);
        }
        this.smallRingInst.setColorAt(si, active ? this.activeRingColor : this.inactiveRingColor);
        smallOrbsDirty = true;
        smallRingsDirty = true;
        halosDirty = true;
      }

      this.padActiveCache[i] = active;
    }

    if (bigOrbsDirty) this.bigOrbInst.instanceMatrix.needsUpdate = true;
    if (smallOrbsDirty) this.smallOrbInst.instanceMatrix.needsUpdate = true;
    if (halosDirty) {
      this.haloInst.instanceMatrix.needsUpdate = true;
      this.beamInst.instanceMatrix.needsUpdate = true;
    }
    if (bigRingsDirty && this.bigRingInst.instanceColor) this.bigRingInst.instanceColor.needsUpdate = true;
    if (smallRingsDirty && this.smallRingInst.instanceColor) this.smallRingInst.instanceColor.needsUpdate = true;
  }
}
