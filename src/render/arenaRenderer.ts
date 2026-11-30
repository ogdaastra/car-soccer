import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { ArenaGeometryData, BoostPadSnapshot, rlPosToThree } from '../physics/simClient';
import { RL_CONST } from '../physics/constants';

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

/**
 * Generates a glossy studio/stadium PMREM environment texture with crisp overhead
 * floodlight banks, cool twilight sky zenith, and warm dusk horizon.
 * Applied ONLY to the Car & Ball metallic/clearcoat materials (not globally to scene)
 * so the other 96% of screen pixels skip expensive PMREM cubemap lookups!
 */
export function buildStadiumEnvironmentMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();

  const skyGeo = new THREE.SphereGeometry(50, 20, 14);
  const skyMat = new THREE.ShaderMaterial({
    side: THREE.BackSide,
    uniforms: {
      topColor: { value: new THREE.Color(0x0b1d3a) },
      midColor: { value: new THREE.Color(0x1f4068) },
      horizonColor: { value: new THREE.Color(0xe09f67) },
      groundColor: { value: new THREE.Color(0x153528) },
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
          float h = pow(1.0 - clamp(y, 0.0, 1.0), 4.0);
          col = mix(midColor, topColor, smoothstep(0.12, 0.85, y));
          col = mix(col, horizonColor, h * 0.72);
        } else {
          col = mix(horizonColor * 0.45, groundColor, smoothstep(0.0, -0.35, y));
        }
        gl_FragColor = vec4(col, 1.0);
      }
    `,
  });
  envScene.add(new THREE.Mesh(skyGeo, skyMat));

  const lightPanelGeo = new THREE.PlaneGeometry(14, 3.2);
  const warmLampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(4.5, 4.3, 4.0), side: THREE.DoubleSide });
  const coolLampMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.6, 4.4, 5.2), side: THREE.DoubleSide });
  const blueRibbonMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(0.4, 1.8, 3.2), side: THREE.DoubleSide });
  const orangeRibbonMat = new THREE.MeshBasicMaterial({ color: new THREE.Color(3.2, 1.3, 0.3), side: THREE.DoubleSide });

  const bankPositions: Array<[number, number, number, boolean]> = [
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

  const envRT = pmrem.fromScene(envScene, 0.03);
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

function createPitchTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = 1280;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Higher-contrast DFH Stadium alternating mowed grass bands (enhances ground speed & distance perception!)
  const stripeCount = 20;
  const stripeH = h / stripeCount;
  for (let i = 0; i < stripeCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#185b37' : '#268150';
    ctx.fillRect(0, i * stripeH, w, stripeH + 1);
  }

  // Subtle cross-mowed longitudinal lanes (16 lanes across width) so lateral depth & speed read cleanly
  const laneCount = 16;
  for (let i = 0; i < laneCount; i++) {
    if (i % 2 === 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
      ctx.fillRect((i * w) / laneCount, 0, w / laneCount, h);
    } else {
      ctx.fillStyle = 'rgba(4, 24, 12, 0.035)';
      ctx.fillRect((i * w) / laneCount, 0, w / laneCount, h);
    }
  }

  // Fine organic grass-blade micro-texture (adds ground motion parallax at close range!)
  for (let i = 0; i < 20000; i++) {
    const x = (i * 2657 + (i % 7) * 13) % w;
    const y = (i * 4423 + (i % 11) * 17) % h;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.048)' : 'rgba(4, 24, 12, 0.068)';
    ctx.fillRect(x, y, 2, 2);
  }

  // Subtle darkened ramp-transition apron along arena perimeter so wall-curve distance reads effortlessly
  const rampApronX = (280 / 8192) * w;
  const rampApronY = (200 / 10240) * h;
  const leftShade = ctx.createLinearGradient(0, 0, rampApronX * 1.4, 0);
  leftShade.addColorStop(0, 'rgba(4, 18, 12, 0.34)');
  leftShade.addColorStop(1, 'rgba(4, 18, 12, 0)');
  ctx.fillStyle = leftShade;
  ctx.fillRect(0, 0, rampApronX * 1.4, h);

  const rightShade = ctx.createLinearGradient(w, 0, w - rampApronX * 1.4, 0);
  rightShade.addColorStop(0, 'rgba(4, 18, 12, 0.34)');
  rightShade.addColorStop(1, 'rgba(4, 18, 12, 0)');
  ctx.fillStyle = rightShade;
  ctx.fillRect(w - rampApronX * 1.4, 0, rampApronX * 1.4, h);

  const topShade = ctx.createLinearGradient(0, 0, 0, rampApronY * 1.5);
  topShade.addColorStop(0, 'rgba(4, 18, 12, 0.28)');
  topShade.addColorStop(1, 'rgba(4, 18, 12, 0)');
  ctx.fillStyle = topShade;
  ctx.fillRect(0, 0, w, rampApronY * 1.5);

  const botShade = ctx.createLinearGradient(0, h, 0, h - rampApronY * 1.5);
  botShade.addColorStop(0, 'rgba(4, 18, 12, 0.28)');
  botShade.addColorStop(1, 'rgba(4, 18, 12, 0)');
  ctx.fillStyle = botShade;
  ctx.fillRect(0, h - rampApronY * 1.5, w, rampApronY * 1.5);

  // Subtle turf wear around penalty boxes & kickoff spot
  const wearSpots: Array<[number, number, number]> = [
    [w / 2, h / 2, 65],
    [w / 2, 65, 110],
    [w / 2, h - 65, 110],
  ];
  for (const [cx, cy, r] of wearSpots) {
    const g = ctx.createRadialGradient(cx, cy, 4, cx, cy, r);
    g.addColorStop(0, 'rgba(130, 140, 88, 0.16)');
    g.addColorStop(1, 'rgba(130, 140, 88, 0)');
    ctx.fillStyle = g;
    ctx.beginPath();
    ctx.arc(cx, cy, r, 0, Math.PI * 2);
    ctx.fill();
  }

  // Team half turf washes (Orange at top -Z / +Y_rl, Blue at bottom +Z / -Y_rl)
  const orangeGrad = ctx.createLinearGradient(0, 0, 0, h * 0.25);
  orangeGrad.addColorStop(0, 'rgba(249, 115, 22, 0.28)');
  orangeGrad.addColorStop(0.55, 'rgba(249, 115, 22, 0.08)');
  orangeGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');
  ctx.fillStyle = orangeGrad;
  ctx.fillRect(0, 0, w, h * 0.25);

  const blueGrad = ctx.createLinearGradient(0, h, 0, h * 0.75);
  blueGrad.addColorStop(0, 'rgba(14, 165, 233, 0.30)');
  blueGrad.addColorStop(0.55, 'rgba(14, 165, 233, 0.08)');
  blueGrad.addColorStop(1, 'rgba(14, 165, 233, 0)');
  ctx.fillStyle = blueGrad;
  ctx.fillRect(0, h * 0.75, w, h * 0.25);

  // Subtle quarter-field & yardage depth lines (faint translucent tactical markings for spatial distance!)
  const padX = (256 / 8192) * w;
  const padY = (160 / 10240) * h;
  ctx.strokeStyle = 'rgba(235, 250, 242, 0.16)';
  ctx.lineWidth = 2.5;
  for (const frac of [0.25, 0.75]) {
    const y = h * frac;
    ctx.beginPath();
    ctx.moveTo(padX + 18, y);
    ctx.lineTo(w - padX - 18, y);
    ctx.stroke();
  }
  // Subtle flank hash ticks along sidelines every 1/8 field length
  ctx.strokeStyle = 'rgba(235, 250, 242, 0.28)';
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
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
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
  ctx.fillStyle = 'rgba(255, 255, 255, 0.05)';
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Crisp regulation white field markings
  ctx.strokeStyle = 'rgba(244, 253, 248, 0.90)';
  ctx.lineWidth = 6;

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

  // Midfield line & center circle (radius 1024 UU)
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
  ctx.fillStyle = 'rgba(248, 253, 250, 0.96)';
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 7, 0, Math.PI * 2);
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
 * Iconic Rocket League hexagonal glass stadium wall texture.
 * Rendered with MeshBasicMaterial so 80% of screen pixels skip all PBR/IBL shading!
 */
function createHexGlassWallTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = 'rgba(16, 36, 66, 0.36)';
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(182, 222, 255, 0.44)';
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

  // Crisp structural glass bay frame (gives clear distance parallax along walls & ramps!)
  ctx.strokeStyle = 'rgba(212, 236, 255, 0.62)';
  ctx.lineWidth = 5.0;
  ctx.strokeRect(2.5, 2.5, size - 5.0, size - 5.0);

  // Subtle horizontal mid-tile altitude hairline
  ctx.strokeStyle = 'rgba(196, 228, 255, 0.24)';
  ctx.lineWidth = 2.0;
  ctx.beginPath();
  ctx.moveTo(0, size * 0.5);
  ctx.lineTo(size, size * 0.5);
  ctx.stroke();

  const sheen = ctx.createLinearGradient(0, 0, 0, size);
  sheen.addColorStop(0, 'rgba(255,255,255,0.09)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.0)');
  sheen.addColorStop(1, 'rgba(148,197,255,0.08)');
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
 * Dedicated clearly legible Rocket League ceiling glass grid texture so ceiling height (2048 UU)
 * is easy to read from anywhere on the pitch during aerials & ceiling shots without blocking the sky!
 */
function createCeilingHexTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.clearRect(0, 0, size, size);
  // Subtle translucent blue-white glass pane fill so ceiling surface plane reads immediately
  ctx.fillStyle = 'rgba(56, 128, 204, 0.22)';
  ctx.fillRect(0, 0, size, size);

  // Crisp luminous hex mesh
  ctx.strokeStyle = 'rgba(210, 240, 255, 0.78)';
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

  // Bold structural glass-tile border & subtle corner nodes for unmistakable aerial depth cues
  ctx.strokeStyle = 'rgba(232, 248, 255, 0.92)';
  ctx.lineWidth = 6.0;
  ctx.strokeRect(3, 3, size - 6, size - 6);

  ctx.fillStyle = 'rgba(240, 250, 255, 0.95)';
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

function createGoalNetTexture(tintHex: string): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  ctx.fillStyle = tintHex;
  ctx.fillRect(0, 0, size, size);

  ctx.strokeStyle = 'rgba(241, 245, 249, 0.56)';
  ctx.lineWidth = 3;
  const step = 32;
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

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 2;
  tex.colorSpace = THREE.SRGBColorSpace;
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
  private wireframeOverlay: THREE.LineSegments | null = null;
  private crowdPoints: THREE.Points | null = null;
  private ceilMesh: THREE.Mesh | null = null;
  private pylonHalos: THREE.Sprite[] = [];
  private pulseTime = 0;

  // Instanced boost pad visuals (7 draw calls total for all 34 pads instead of 142!)
  private bigBaseInst!: THREE.InstancedMesh;
  private smallBaseInst!: THREE.InstancedMesh;
  private bigOrbInst!: THREE.InstancedMesh;
  private smallOrbInst!: THREE.InstancedMesh;
  private bigRingInst!: THREE.InstancedMesh;
  private smallRingInst!: THREE.InstancedMesh;
  private haloInst!: THREE.InstancedMesh;

  private padsInitialized = false;
  private padCoordsThree = new Float32Array(34 * 2); // [x, z]
  private padActiveCache = new Uint8Array(34);
  private dummy = new THREE.Object3D();
  private tmpPos = new THREE.Vector3();
  private activeRingColor = new THREE.Color(0xfbbf24);
  private inactiveRingColor = new THREE.Color(0x334155);

  constructor(geomData: ArenaGeometryData) {
    this.buildExactArenaMeshes(geomData);
    this.buildOuterStadiumArchitecture();
    this.buildSkyDome();
    this.buildPerimeterNeonTrim();
    this.buildGoalFrames();
    this.buildBoostPads();
  }

  public setPerformanceMode(fast: boolean): void {
    // Always keep ceiling visible so aerial / ceiling height stays readable in all quality modes!
    if (this.ceilMesh) this.ceilMesh.visible = true;
    if (this.crowdPoints) this.crowdPoints.visible = !fast;
    for (const h of this.pylonHalos) h.visible = !fast;
    if (this.haloInst) this.haloInst.visible = !fast;
  }

  private buildSkyDome(): void {
    const skyGeo = new THREE.SphereGeometry(16500, 20, 14);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
      depthTest: true,
      depthWrite: false,
      uniforms: {
        zenithColor: { value: new THREE.Color(0x09162b) },
        midSkyColor: { value: new THREE.Color(0x193961) },
        sunsetColor: { value: new THREE.Color(0xd98450) },
        sunsetGlow: { value: new THREE.Color(0xffc078) },
        groundColor: { value: new THREE.Color(0x0a1322) },
        sunDir: { value: new THREE.Vector3(-0.62, 0.16, -0.77).normalize() },
      },
      vertexShader: `
        varying vec3 vDir;
        void main() {
          vDir = normalize(position);
          gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
        }
      `,
      fragmentShader: `
        uniform vec3 zenithColor;
        uniform vec3 midSkyColor;
        uniform vec3 sunsetColor;
        uniform vec3 sunsetGlow;
        uniform vec3 groundColor;
        uniform vec3 sunDir;
        varying vec3 vDir;
        void main() {
          float y = vDir.y;
          vec3 col;
          if (y >= 0.0) {
            col = mix(midSkyColor, zenithColor, pow(clamp(y, 0.0, 1.0), 0.65));
            float horizonBand = pow(1.0 - clamp(y, 0.0, 1.0), 5.0);
            col = mix(col, sunsetColor, horizonBand * 0.72);
            float sunAmt = max(dot(vDir, sunDir), 0.0);
            col += sunsetGlow * pow(sunAmt, 14.0) * 0.55;
            col += vec3(1.0, 0.94, 0.84) * pow(sunAmt, 180.0) * 0.9;
          } else {
            col = mix(sunsetColor * 0.35, groundColor, smoothstep(0.0, -0.22, y));
          }
          gl_FragColor = vec4(col, 1.0);
        }
      `,
    });
    const skyMesh = new THREE.Mesh(skyGeo, skyMat);
    // Drawn AFTER opaque pitch & grandstands so hardware early-Z skips ~65% of sky pixels!
    skyMesh.renderOrder = 1;
    this.group.add(skyMesh);
  }

  private buildOuterStadiumArchitecture(): void {
    const archGroup = new THREE.Group();

    const concreteMat = new THREE.MeshLambertMaterial({ color: 0x131d2d });
    const standTierMat = new THREE.MeshLambertMaterial({ color: 0x1a283d });
    const steelMat = new THREE.MeshLambertMaterial({ color: 0x2b3e57 });
    const blueBannerMat = new THREE.MeshBasicMaterial({ color: 0x0ea5e9 });
    const orangeBannerMat = new THREE.MeshBasicMaterial({ color: 0xf97316 });
    const ledBarMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe });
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
    const apronGeo = new THREE.PlaneGeometry(24000, 26000);
    apronGeo.rotateX(-Math.PI / 2);
    const apron = new THREE.Mesh(apronGeo, concreteMat);
    apron.position.y = -24;
    archGroup.add(apron);

    // Tiered spectator grandstands along all 4 sides -> merged into 4 static buffers!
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

      for (let tier = 0; tier < 5; tier++) {
        pushBox(standGeos, length, 230, 260, 0, tier * 230 + 115, tier * 240, 0, 0, 0, bankMat);
      }
      pushBox(steelGeos, length + 220, 90, 900, 0, 1520, 740, 0, 0, 0, bankMat);

      if (isBlueSide === null) {
        const halfLen = length * 0.48;
        pushBox(blueGeos, halfLen, 54, 18, rotY > 0 ? -halfLen * 0.52 : halfLen * 0.52, 560, 210, 0, 0, 0, bankMat);
        pushBox(orangeGeos, halfLen, 54, 18, rotY > 0 ? halfLen * 0.52 : -halfLen * 0.52, 560, 210, 0, 0, 0, bankMat);
      } else {
        pushBox(isBlueSide ? blueGeos : orangeGeos, length * 0.92, 62, 18, 0, 820, 220, 0, 0, 0, bankMat);
      }
    };

    addStandBank(8200, -4860, 0, -Math.PI / 2, null);
    addStandBank(8200, 4860, 0, Math.PI / 2, null);
    addStandBank(6400, 0, -6380, Math.PI, false);
    addStandBank(6400, 0, 6380, 0, true);

    // Open-sky DFH Stadium cantilever outer steel columns & LED downlight strips (cleared past 400 UU wall camera orbit)
    const ribZs = [-3550, -2360, -1180, 0, 1180, 2360, 3550];
    for (const z of ribZs) {
      for (const side of [-1, 1]) {
        pushBox(steelGeos, 72, 2060, 76, side * 4620, 1020, z);
        pushBox(steelGeos, 920, 42, 64, side * 4860, 2050, z, 0, 0, side * -0.18);
        pushBox(ledGeos, 620, 14, 24, side * 4620, 1985, z, 0, 0, side * -0.18);
      }
    }

    // 6 Towering Stadium Floodlight Pylons aimed squarely at the pitch + additive halos
    const glowTex = createGlowSpriteTexture('rgba(255,252,240,0.96)', 'rgba(186,230,253,0.34)');
    const glowMat = new THREE.SpriteMaterial({
      map: glowTex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.78,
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
      const halo = new THREE.Sprite(glowMat);
      halo.position.copy(haloPos);
      halo.scale.set(2000, 1300, 1);
      archGroup.add(halo);
      this.pylonHalos.push(halo);
    }

    const addMerged = (geos: THREE.BufferGeometry[], mat: THREE.Material) => {
      const m = mergeStaticGeos(geos);
      if (m) archGroup.add(new THREE.Mesh(m, mat));
    };
    addMerged(standGeos, standTierMat);
    addMerged(steelGeos, steelMat);
    addMerged(blueGeos, blueBannerMat);
    addMerged(orangeGeos, orangeBannerMat);
    addMerged(ledGeos, ledBarMat);
    addMerged(lampGeos, lampMat);

    // Stadium crowd lights (1 single Points draw call)
    const crowdCount = 640;
    const crowdPos = new Float32Array(crowdCount * 3);
    const crowdCol = new Float32Array(crowdCount * 3);
    const palette = [
      new THREE.Color(0x38bdf8),
      new THREE.Color(0xf97316),
      new THREE.Color(0xf8fafc),
    ];
    for (let i = 0; i < crowdCount; i++) {
      const side = i % 4;
      const tier = i % 5;
      const y = 260 + tier * 230 + ((i * 37) % 60);
      let x = 0;
      let z = 0;
      if (side === 0) {
        x = -4560 - tier * 240;
        z = ((i * 7919) % 7800) - 3900;
      } else if (side === 1) {
        x = 4560 + tier * 240;
        z = ((i * 6337) % 7800) - 3900;
      } else if (side === 2) {
        x = ((i * 5113) % 6000) - 3000;
        z = -6360 - tier * 240;
      } else {
        x = ((i * 4219) % 6000) - 3000;
        z = 6360 + tier * 240;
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
      opacity: 0.72,
      sizeAttenuation: true,
    });
    this.crowdPoints = new THREE.Points(crowdGeo, crowdMat);
    archGroup.add(this.crowdPoints);

    this.group.add(archGroup);
  }

  private buildExactArenaMeshes(geomData: ArenaGeometryData): void {
    const { verticesUU, indices, surfaceTags } = geomData;
    const triCount = indices.length / 3;

    const buckets: Record<number, number[]> = { 0: [], 1: [], 2: [], 3: [], 4: [] };
    for (let t = 0; t < triCount; t++) {
      const tag = surfaceTags[t] ?? 1;
      const arr = buckets[tag] ?? buckets[1];
      arr.push(indices[t * 3 + 0], indices[t * 3 + 2], indices[t * 3 + 1]);
    }

    const vertCount = verticesUU.length / 3;
    const posThree = new Float32Array(verticesUU.length);
    const floorUvs = new Float32Array(vertCount * 2);
    const wallUvs = new Float32Array(vertCount * 2);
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

      wallUvs[i * 2 + 0] = perimeterArcU(tmp.x, tmp.z);
      wallUvs[i * 2 + 1] = tmp.y / 512;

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
      this.group.add(mesh);
      return mesh;
    };

    // Fast Lambert turf (zero bump-map screen derivatives, zero PMREM IBL)
    const pitchMat = new THREE.MeshLambertMaterial({
      map: createPitchTexture(),
    });

    // Ultra-fast Basic translucent hex glass walls & clearly legible RL ceiling (zero light loops!)
    const hexWallTex = createHexGlassWallTexture();
    const wallMat = new THREE.MeshBasicMaterial({
      map: hexWallTex,
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });

    const ceilingHexTex = createCeilingHexTexture();
    const ceilingMat = new THREE.MeshBasicMaterial({
      map: ceilingHexTex,
      color: 0xdbeafe,
      transparent: true,
      opacity: 0.48,
      side: THREE.FrontSide,
      depthWrite: false,
    });

    const blueGoalMat = new THREE.MeshBasicMaterial({
      map: createGoalNetTexture('rgba(10, 62, 108, 0.80)'),
      color: 0x7dd3fc,
      transparent: true,
      opacity: 0.9,
    });

    const orangeGoalMat = new THREE.MeshBasicMaterial({
      map: createGoalNetTexture('rgba(116, 44, 10, 0.80)'),
      color: 0xfdba74,
      transparent: true,
      opacity: 0.9,
    });

    const pitchMesh = makeMesh(0, pitchMat, floorUvs, true);
    if (pitchMesh) pitchMesh.renderOrder = -4;
    const wallMesh = makeMesh(1, wallMat, wallUvs, false);
    if (wallMesh) wallMesh.renderOrder = 2;
    this.ceilMesh = makeMesh(2, ceilingMat, ceilUvs, false);
    if (this.ceilMesh) this.ceilMesh.renderOrder = 2;
    makeMesh(3, blueGoalMat, wallUvs, false);
    makeMesh(4, orangeGoalMat, wallUvs, false);

    // Toggleable Bullet collision wireframe overlay
    const fullGeo = new THREE.BufferGeometry();
    fullGeo.setAttribute('position', new THREE.BufferAttribute(posThree, 3));
    const wallIndices = [...buckets[1], ...buckets[3], ...buckets[4]];
    fullGeo.setIndex(wallIndices);
    const wireGeo = new THREE.WireframeGeometry(fullGeo);
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.45,
    });
    this.wireframeOverlay = new THREE.LineSegments(wireGeo, wireMat);
    this.wireframeOverlay.visible = false;
    this.group.add(this.wireframeOverlay);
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

    // Team-colored wall elevation bands (ramp top = 258, mid-wall = 1024, ceiling curve start = 1536)
    addBand(258, 12, true);
    addBand(1024, 8, false);
    addBand(1536, 10, false);

    // Subtle crossbar-height altitude reference hairline (643 UU) around entire arena for aerial depth reading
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

    // Subtle vertical side-wall distance mullions at midfield (Z=0) and quarter-field (Z=+-2560)
    for (const side of [-1, 1]) {
      for (const zMark of [-2560, 0, 2560]) {
        const thick = zMark === 0 ? 12 : 7;
        pushAxisBox(cueGeos, thick, 1272, thick, side * (EXT_X - 7), 896, zMark);
      }
    }

    // Clearly legible structural ceiling ribs & closed octagon perimeter frame flush on flat ceiling (Y = 2042 UU)
    // Flat ceiling sits inset 512 UU from walls (X in [-3584..3584], Z in [-4608..4608]) with 45-deg corner bevels
    const ceilY = RL_CONST.ARENA_HEIGHT - 6;
    const flatX = EXT_X - 524; // 3572
    const flatZ = EXT_Y - 524; // 4596
    const cornerZ = 3740;
    const cornerX = 2716;
    // Transverse ceiling ribs across pitch width (every 1280 UU, matching quarter/midfield lines!)
    for (const zRib of [-3840, -2560, -1280, 0, 1280, 2560, 3840]) {
      const halfSpan = Math.abs(zRib) > cornerZ ? flatX - (Math.abs(zRib) - cornerZ) : flatX;
      const wThick = zRib === 0 ? 18 : 11;
      pushAxisBox(cueGeos, halfSpan * 2, 8, wThick, 0, ceilY, zRib);
    }
    // Longitudinal ceiling ribs along pitch length (centerline + outer flank rails)
    for (const xRib of [-2560, -1280, 0, 1280, 2560]) {
      const halfLen = Math.abs(xRib) > cornerX ? flatZ - (Math.abs(xRib) - cornerX) : flatZ;
      const wThick = xRib === 0 ? 16 : 10;
      pushAxisBox(cueGeos, wThick, 8, halfLen * 2, xRib, ceilY, 0);
    }
    // Seamless 8-sided flat-ceiling outer border frame (sides, ends, and all 4 diagonal corners!)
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
    if (bMerged) this.group.add(new THREE.Mesh(bMerged, new THREE.MeshBasicMaterial({ color: 0x38bdf8 })));
    const oMerged = mergeStaticGeos(orangeGeos);
    if (oMerged) this.group.add(new THREE.Mesh(oMerged, new THREE.MeshBasicMaterial({ color: 0xf97316 })));
    const cMerged = mergeStaticGeos(cueGeos);
    if (cMerged) {
      const cueMesh = new THREE.Mesh(
        cMerged,
        new THREE.MeshBasicMaterial({
          color: 0xcbe9ff,
          transparent: true,
          opacity: 0.36,
          depthWrite: false,
        })
      );
      cueMesh.renderOrder = 3;
      this.group.add(cueMesh);
    }
  }

  private buildGoalFrames(): void {
    const chromeGeos: THREE.BufferGeometry[] = [];
    const blueGlowGeos: THREE.BufferGeometry[] = [];
    const orangeGlowGeos: THREE.BufferGeometry[] = [];

    const pushBox = (bucket: THREE.BufferGeometry[], w: number, h: number, d: number, x: number, y: number, z: number) => {
      const g = new THREE.BoxGeometry(w, h, d);
      g.translate(x, y, z);
      bucket.push(g);
    };

    const addGoalFrame = (zThree: number, glowBucket: THREE.BufferGeometry[], inwardDirZ: number) => {
      const postThick = 28;
      const halfW = RL_CONST.GOAL_HALF_WIDTH;
      const h = RL_CONST.GOAL_HEIGHT;

      pushBox(chromeGeos, postThick, h + postThick * 0.5, postThick, -halfW - postThick * 0.35, h / 2, zThree);
      pushBox(chromeGeos, postThick, h + postThick * 0.5, postThick, halfW + postThick * 0.35, h / 2, zThree);
      pushBox(chromeGeos, halfW * 2 + postThick * 1.7, postThick, postThick, 0, h + postThick * 0.35, zThree);

      const stripThick = 11;
      pushBox(glowBucket, stripThick, h, stripThick, -halfW, h / 2, zThree + inwardDirZ * 10);
      pushBox(glowBucket, stripThick, h, stripThick, halfW, h / 2, zThree + inwardDirZ * 10);
      pushBox(glowBucket, halfW * 2, stripThick, stripThick, 0, h, zThree + inwardDirZ * 10);

      const backDepthZ = zThree + inwardDirZ * (RL_CONST.GOAL_DEPTH - 24);
      pushBox(glowBucket, halfW * 1.85, 16, 16, 0, 12, backDepthZ);
    };

    addGoalFrame(RL_CONST.ARENA_EXTENT_Y, blueGlowGeos, 1);
    addGoalFrame(-RL_CONST.ARENA_EXTENT_Y, orangeGlowGeos, -1);

    const cMerged = mergeStaticGeos(chromeGeos);
    if (cMerged) this.group.add(new THREE.Mesh(cMerged, new THREE.MeshLambertMaterial({ color: 0xdbeafe })));
    const bMerged = mergeStaticGeos(blueGlowGeos);
    if (bMerged) this.group.add(new THREE.Mesh(bMerged, new THREE.MeshBasicMaterial({ color: 0x38bdf8 })));
    const oMerged = mergeStaticGeos(orangeGlowGeos);
    if (oMerged) this.group.add(new THREE.Mesh(oMerged, new THREE.MeshBasicMaterial({ color: 0xf97316 })));
  }

  private buildBoostPads(): void {
    const bigBaseGeo = new THREE.CylinderGeometry(64, 72, 6, 14);
    const smallBaseGeo = new THREE.CylinderGeometry(35, 40, 4, 12);
    const bigOrbGeo = new THREE.OctahedronGeometry(40, 1);
    const smallOrbGeo = new THREE.CylinderGeometry(24, 29, 10, 12);
    const bigRingGeo = new THREE.RingGeometry(48, 62, 20);
    bigRingGeo.rotateX(-Math.PI / 2);
    const smallRingGeo = new THREE.RingGeometry(24, 34, 16);
    smallRingGeo.rotateX(-Math.PI / 2);
    const haloGeo = new THREE.PlaneGeometry(170, 170);
    haloGeo.rotateX(-Math.PI / 2);

    const baseMat = new THREE.MeshLambertMaterial({ color: 0x243347 });
    const bigOrbMat = new THREE.MeshBasicMaterial({ color: 0xfde047 });
    const smallOrbMat = new THREE.MeshBasicMaterial({ color: 0xfacc15 });
    const ringMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.82,
    });
    const haloMat = new THREE.MeshBasicMaterial({
      map: createGlowSpriteTexture('rgba(255,214,80,0.85)', 'rgba(245,158,11,0.22)'),
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.62,
    });

    this.bigBaseInst = new THREE.InstancedMesh(bigBaseGeo, baseMat, 6);
    this.smallBaseInst = new THREE.InstancedMesh(smallBaseGeo, baseMat, 28);
    this.bigOrbInst = new THREE.InstancedMesh(bigOrbGeo, bigOrbMat, 6);
    this.smallOrbInst = new THREE.InstancedMesh(smallOrbGeo, smallOrbMat, 28);
    this.bigRingInst = new THREE.InstancedMesh(bigRingGeo, ringMat, 6);
    this.smallRingInst = new THREE.InstancedMesh(smallRingGeo, ringMat, 28);
    this.haloInst = new THREE.InstancedMesh(haloGeo, haloMat, 34);

    // Disable per-instance frustum culling issues on dynamic instanced pads
    this.bigBaseInst.frustumCulled = false;
    this.smallBaseInst.frustumCulled = false;
    this.bigOrbInst.frustumCulled = false;
    this.smallOrbInst.frustumCulled = false;
    this.bigRingInst.frustumCulled = false;
    this.smallRingInst.frustumCulled = false;
    this.haloInst.frustumCulled = false;

    this.group.add(
      this.bigBaseInst,
      this.smallBaseInst,
      this.bigOrbInst,
      this.smallOrbInst,
      this.bigRingInst,
      this.smallRingInst,
      this.haloInst
    );
    this.padActiveCache.fill(255); // Force initial sync
  }

  setDebugWireframe(visible: boolean): void {
    if (this.wireframeOverlay) {
      this.wireframeOverlay.visible = visible;
    }
  }

  updateBoostPads(pads: BoostPadSnapshot[], dt: number): void {
    this.pulseTime += dt;
    const count = Math.min(pads.length, 34);

    // Initialize static base & ring transforms ONCE (boost pad positions never move!)
    if (!this.padsInitialized && count > 0) {
      this.padsInitialized = true;
      for (let i = 0; i < count; i++) {
        const p = pads[i];
        rlPosToThree(p.x, p.y, 0, this.tmpPos);
        this.padCoordsThree[i * 2 + 0] = this.tmpPos.x;
        this.padCoordsThree[i * 2 + 1] = this.tmpPos.z;

        const isBig = i < 6;
        this.dummy.rotation.set(0, 0, 0);
        this.dummy.scale.set(1, 1, 1);
        this.dummy.position.set(this.tmpPos.x, isBig ? 3 : 2, this.tmpPos.z);
        this.dummy.updateMatrix();
        if (isBig) this.bigBaseInst.setMatrixAt(i, this.dummy.matrix);
        else this.smallBaseInst.setMatrixAt(i - 6, this.dummy.matrix);

        this.dummy.position.set(this.tmpPos.x, isBig ? 6.5 : 4.5, this.tmpPos.z);
        this.dummy.updateMatrix();
        if (isBig) this.bigRingInst.setMatrixAt(i, this.dummy.matrix);
        else this.smallRingInst.setMatrixAt(i - 6, this.dummy.matrix);
      }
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
            halosDirty = true;
          }
        } else if (changed) {
          this.dummy.scale.set(0, 0, 0);
          this.dummy.updateMatrix();
          this.bigOrbInst.setMatrixAt(i, this.dummy.matrix);
          this.haloInst.setMatrixAt(i, this.dummy.matrix);
          bigOrbsDirty = true;
          halosDirty = true;
        }

        if (changed) {
          this.bigRingInst.setColorAt(i, active ? this.activeRingColor : this.inactiveRingColor);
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
    if (halosDirty) this.haloInst.instanceMatrix.needsUpdate = true;
    if (bigRingsDirty && this.bigRingInst.instanceColor) this.bigRingInst.instanceColor.needsUpdate = true;
    if (smallRingsDirty && this.smallRingInst.instanceColor) this.smallRingInst.instanceColor.needsUpdate = true;
  }
}
