import * as THREE from 'three';
import { ArenaGeometryData, BoostPadSnapshot, rlPosToThree } from '../physics/simClient';
import { RL_CONST } from '../physics/constants';

interface PadVisual {
  group: THREE.Group;
  orb: THREE.Mesh;
  innerCore: THREE.Mesh | null;
  ring: THREE.Mesh;
  halo: THREE.Mesh;
  isBig: boolean;
}

/**
 * Generates a glossy studio/stadium PMREM environment texture with crisp overhead
 * floodlight banks, cool twilight sky zenith, and warm dusk horizon so metallic
 * car clearcoats, chrome rims, ball panels, and stadium steel reflect realistically.
 */
export function buildStadiumEnvironmentMap(renderer: THREE.WebGLRenderer): THREE.Texture {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  const envScene = new THREE.Scene();

  // Gradient sky sphere inside env scene
  const skyGeo = new THREE.SphereGeometry(50, 24, 16);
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

  // Crisp overhead stadium floodlight strips (produce gorgeous specular highlights on car hoods!)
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

  // Team endzone glow reflections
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

function createPitchTextures(): { map: THREE.CanvasTexture; bumpMap: THREE.CanvasTexture } {
  const w = 1536;
  const h = 1920;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Lush DFH Stadium alternating mowed grass bands
  const stripeCount = 18;
  const stripeH = h / stripeCount;
  for (let i = 0; i < stripeCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#1d6640' : '#24784b';
    ctx.fillRect(0, i * stripeH, w, stripeH + 1);
  }

  // Cross-mowed subtle checkered sheen near center field
  for (let i = 0; i < 12; i++) {
    if (i % 2 === 0) {
      ctx.fillStyle = 'rgba(255, 255, 255, 0.024)';
      ctx.fillRect((i * w) / 12, 0, w / 12, h);
    }
  }

  // Fine organic grass-blade micro-texture
  for (let i = 0; i < 24000; i++) {
    const x = (i * 2657 + (i % 7) * 13) % w;
    const y = (i * 4423 + (i % 11) * 17) % h;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.032)' : 'rgba(6, 30, 16, 0.05)';
    ctx.fillRect(x, y, 2, 3);
  }

  // Subtle turf wear around penalty boxes & midfield kickoff spot
  const wearSpots: Array<[number, number, number]> = [
    [w / 2, h / 2, 95],
    [w / 2, 95, 160],
    [w / 2, h - 95, 160],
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

  // Subtle geometric center-pitch stadium crest
  const centerR = (1024 / 8192) * w;
  ctx.save();
  ctx.translate(w / 2, h / 2);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.14)';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.arc(0, 0, centerR * 0.62, 0, Math.PI * 2);
  ctx.stroke();
  // Crisp inner shield polygon
  ctx.beginPath();
  for (let k = 0; k < 6; k++) {
    const a = (k * Math.PI) / 3 - Math.PI / 6;
    const px = Math.cos(a) * centerR * 0.42;
    const py = Math.sin(a) * centerR * 0.42;
    if (k === 0) ctx.moveTo(px, py);
    else ctx.lineTo(px, py);
  }
  ctx.closePath();
  ctx.fillStyle = 'rgba(255, 255, 255, 0.045)';
  ctx.fill();
  ctx.stroke();
  ctx.restore();

  // Crisp regulation white field markings
  ctx.strokeStyle = 'rgba(244, 253, 248, 0.88)';
  ctx.lineWidth = 9;

  const padX = (256 / 8192) * w;
  const padY = (160 / 10240) * h;

  // Chamfered outer perimeter matching 45-degree corners
  const cornerX = (2944 / 4096) * (w / 2);
  const cornerY = (3968 / 5120) * (h / 2);
  ctx.beginPath();
  ctx.moveTo(w / 2 - cornerX + 18, padY);
  ctx.lineTo(w / 2 + cornerX - 18, padY);
  ctx.lineTo(w - padX, h / 2 - cornerY + 18);
  ctx.lineTo(w - padX, h / 2 + cornerY - 18);
  ctx.lineTo(w / 2 + cornerX - 18, h - padY);
  ctx.lineTo(w / 2 - cornerX + 18, h - padY);
  ctx.lineTo(padX, h / 2 + cornerY - 18);
  ctx.lineTo(padX, h / 2 - cornerY + 18);
  ctx.closePath();
  ctx.stroke();

  // Midfield line
  ctx.beginPath();
  ctx.moveTo(padX, h / 2);
  ctx.lineTo(w - padX, h / 2);
  ctx.stroke();

  // Center circle (radius 1024 UU)
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, centerR, 0, Math.PI * 2);
  ctx.stroke();

  // Center kickoff ring & dot
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 22, 0, Math.PI * 2);
  ctx.stroke();
  ctx.fillStyle = 'rgba(248, 253, 250, 0.95)';
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 10, 0, Math.PI * 2);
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

  // Penalty box semi-circle arcs
  ctx.beginPath();
  ctx.arc(w / 2, boxH, 110, 0, Math.PI);
  ctx.stroke();
  ctx.beginPath();
  ctx.arc(w / 2, h - boxH, 110, Math.PI, Math.PI * 2);
  ctx.stroke();

  // Illuminated team goal-line thresholds
  ctx.strokeStyle = '#fb923c';
  ctx.lineWidth = 14;
  ctx.beginPath();
  ctx.moveTo((w - innerW) / 2, 5);
  ctx.lineTo((w + innerW) / 2, 5);
  ctx.stroke();

  ctx.strokeStyle = '#38bdf8';
  ctx.beginPath();
  ctx.moveTo((w - innerW) / 2, h - 5);
  ctx.lineTo((w + innerW) / 2, h - 5);
  ctx.stroke();

  // Lightweight turf bump canvas
  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = 256;
  bumpCanvas.height = 256;
  const bCtx = bumpCanvas.getContext('2d')!;
  bCtx.fillStyle = '#808080';
  bCtx.fillRect(0, 0, 256, 256);
  for (let i = 0; i < 6500; i++) {
    const x = (i * 197) % 256;
    const y = (i * 353) % 256;
    const v = 104 + ((i * 31) % 48);
    bCtx.fillStyle = `rgb(${v},${v},${v})`;
    bCtx.fillRect(x, y, 2, 2);
  }

  const map = new THREE.CanvasTexture(canvas);
  map.flipY = false;
  map.anisotropy = 8;
  map.colorSpace = THREE.SRGBColorSpace;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.wrapS = THREE.RepeatWrapping;
  bumpMap.wrapT = THREE.RepeatWrapping;
  bumpMap.repeat.set(24, 30);

  return { map, bumpMap };
}

/**
 * Iconic Rocket League hexagonal glass stadium wall texture with transparent glass cells
 * and crisp architectural mullions, so the stadium stands, twilight sky, and floodlights
 * gleam right through while every curved ramp & corner remains effortlessly readable!
 */
function createHexGlassWallTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Semi-transparent tinted stadium safety glass
  ctx.clearRect(0, 0, size, size);
  ctx.fillStyle = 'rgba(22, 42, 72, 0.34)';
  ctx.fillRect(0, 0, size, size);

  // Crisp hex honeycomb pattern (classic Rocket League dome glass)
  ctx.strokeStyle = 'rgba(186, 222, 255, 0.36)';
  ctx.lineWidth = 2.2;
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

  // Structural steel frame border every 512 UU tile
  ctx.strokeStyle = 'rgba(210, 232, 255, 0.52)';
  ctx.lineWidth = 5;
  ctx.strokeRect(2.5, 2.5, size - 5, size - 5);

  // Subtle horizontal specular band
  const sheen = ctx.createLinearGradient(0, 0, 0, size);
  sheen.addColorStop(0, 'rgba(255,255,255,0.09)');
  sheen.addColorStop(0.5, 'rgba(255,255,255,0.0)');
  sheen.addColorStop(1, 'rgba(148,197,255,0.08)');
  ctx.fillStyle = sheen;
  ctx.fillRect(0, 0, size, size);

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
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

  // Diamond woven goal mesh
  ctx.strokeStyle = 'rgba(241, 245, 249, 0.55)';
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
  tex.anisotropy = 4;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createGlowSpriteTexture(innerColor: string, midColor: string): THREE.CanvasTexture {
  const size = 128;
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
  private padVisuals: PadVisual[] = [];
  private wireframeOverlay: THREE.LineSegments | null = null;
  private crowdPoints: THREE.Points | null = null;
  private pulseTime = 0;

  constructor(geomData: ArenaGeometryData) {
    this.buildSkyDome();
    this.buildOuterStadiumArchitecture();
    this.buildExactArenaMeshes(geomData);
    this.buildPerimeterNeonTrim();
    this.buildGoalFrames();
    this.buildBoostPads();
  }

  private buildSkyDome(): void {
    // Twilight-to-golden-dusk stadium atmosphere sky dome (DFH Stadium / Mannfield dusk vibe!)
    const skyGeo = new THREE.SphereGeometry(16500, 32, 20);
    const skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide,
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
    skyMesh.renderOrder = -10;
    this.group.add(skyMesh);
  }

  private buildOuterStadiumArchitecture(): void {
    const archGroup = new THREE.Group();

    const steelMat = new THREE.MeshStandardMaterial({
      color: 0x1e2b3e,
      roughness: 0.42,
      metalness: 0.78,
    });
    const concreteMat = new THREE.MeshStandardMaterial({
      color: 0x131d2d,
      roughness: 0.85,
      metalness: 0.15,
    });
    const standTierMat = new THREE.MeshStandardMaterial({
      color: 0x19263a,
      roughness: 0.75,
      metalness: 0.2,
    });
    const blueBannerMat = new THREE.MeshStandardMaterial({
      color: 0x0284c7,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.95,
      roughness: 0.3,
    });
    const orangeBannerMat = new THREE.MeshStandardMaterial({
      color: 0xea580c,
      emissive: 0xf97316,
      emissiveIntensity: 0.95,
      roughness: 0.3,
    });

    // Outer stadium apron ground plane beneath the bowl
    const apronGeo = new THREE.PlaneGeometry(24000, 26000);
    apronGeo.rotateX(-Math.PI / 2);
    const apron = new THREE.Mesh(apronGeo, concreteMat);
    apron.position.y = -24;
    archGroup.add(apron);

    // Tiered spectator grandstands along both sidelines (outside x = ±4150) & behind both goals (z = ±5350)
    const buildStandBank = (
      length: number,
      xPos: number,
      zPos: number,
      rotY: number,
      isBlueSide: boolean | null
    ) => {
      const bank = new THREE.Group();
      bank.position.set(xPos, 0, zPos);
      bank.rotation.y = rotY;

      for (let tier = 0; tier < 5; tier++) {
        const tierDepth = 260;
        const tierHeight = 230;
        const y = tier * tierHeight + tierHeight * 0.5;
        const zOff = tier * 240;
        const mesh = new THREE.Mesh(
          new THREE.BoxGeometry(length, tierHeight, tierDepth),
          standTierMat
        );
        mesh.position.set(0, y, zOff);
        bank.add(mesh);
      }

      // Upper stadium fascia canopy beam
      const canopy = new THREE.Mesh(new THREE.BoxGeometry(length + 220, 90, 900), steelMat);
      canopy.position.set(0, 1520, 740);
      bank.add(canopy);

      // Glowing stadium ribbon board along tier 2
      if (isBlueSide === null) {
        // Sidelines split Blue (+Z) and Orange (-Z)
        const halfLen = length * 0.48;
        const rBlue = new THREE.Mesh(new THREE.BoxGeometry(halfLen, 54, 18), blueBannerMat);
        rBlue.position.set(rotY > 0 ? -halfLen * 0.52 : halfLen * 0.52, 560, 210);
        const rOrange = new THREE.Mesh(new THREE.BoxGeometry(halfLen, 54, 18), orangeBannerMat);
        rOrange.position.set(rotY > 0 ? halfLen * 0.52 : -halfLen * 0.52, 560, 210);
        bank.add(rBlue, rOrange);
      } else {
        const ribbon = new THREE.Mesh(
          new THREE.BoxGeometry(length * 0.92, 62, 18),
          isBlueSide ? blueBannerMat : orangeBannerMat
        );
        ribbon.position.set(0, 820, 220);
        bank.add(ribbon);
      }

      archGroup.add(bank);
    };

    // Left & Right sidelines
    buildStandBank(8200, -4550, 0, -Math.PI / 2, null);
    buildStandBank(8200, 4550, 0, Math.PI / 2, null);
    // Behind Orange goal (-Z) & Blue goal (+Z), lifted clear of the 880 UU goal pocket
    buildStandBank(6400, 0, -6380, Math.PI, false);
    buildStandBank(6400, 0, 6380, 0, true);

    // Sleek open-sky DFH Stadium cantilever outer steel columns (keep central twilight sky crisp & unobstructed!)
    const ribZs = [-3550, -2360, -1180, 0, 1180, 2360, 3550];
    const sleekSteelMat = new THREE.MeshStandardMaterial({
      color: 0x334864,
      roughness: 0.34,
      metalness: 0.82,
    });
    const ledBarMat = new THREE.MeshBasicMaterial({ color: 0xe0f2fe });
    const pillarGeo = new THREE.BoxGeometry(72, 2060, 76);
    const cantileverGeo = new THREE.BoxGeometry(920, 42, 64);
    const ledStripGeo = new THREE.BoxGeometry(620, 14, 24);
    for (const z of ribZs) {
      for (const side of [-1, 1]) {
        const pillar = new THREE.Mesh(pillarGeo, sleekSteelMat);
        pillar.position.set(side * 4230, 1020, z);
        archGroup.add(pillar);

        // Angled cantilever roof truss hovering cleanly above the sideline stands & outer dome shoulder
        const cant = new THREE.Mesh(cantileverGeo, sleekSteelMat);
        cant.position.set(side * 4480, 2050, z);
        cant.rotation.z = side * -0.18;
        archGroup.add(cant);

        // Subtle stadium canopy downlight bar underneath cantilever lip
        const strip = new THREE.Mesh(ledStripGeo, ledBarMat);
        strip.position.set(side * 4240, 1985, z);
        strip.rotation.z = side * -0.18;
        archGroup.add(strip);
      }
    }

    // 6 Towering Stadium Floodlight Pylons aimed squarely at the pitch with glowing lamp banks & halos!
    const lampMat = new THREE.MeshBasicMaterial({ color: 0xfffbeb, side: THREE.DoubleSide });
    const glowTex = createGlowSpriteTexture('rgba(255,252,240,0.96)', 'rgba(186,230,253,0.34)');
    const glowMat = new THREE.SpriteMaterial({
      map: glowTex,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
      opacity: 0.82,
    });

    const pylonPositions: Array<[number, number]> = [
      [-5150, -3550],
      [5150, -3550],
      [-5350, 0],
      [5350, 0],
      [-5150, 3550],
      [5150, 3550],
    ];
    const mastGeo = new THREE.BoxGeometry(115, 3150, 115);
    const headGeo = new THREE.BoxGeometry(680, 290, 70);
    const bulbGeo = new THREE.PlaneGeometry(620, 230);

    for (const [px, pz] of pylonPositions) {
      const pylon = new THREE.Group();
      pylon.position.set(px, 0, pz);

      const mast = new THREE.Mesh(mastGeo, sleekSteelMat);
      mast.position.y = 1575;
      pylon.add(mast);

      // Build head at world-consistent orientation (updateMatrixWorld BEFORE lookAt!)
      const head = new THREE.Group();
      head.position.set(0, 3080, 0);
      pylon.add(head);
      pylon.updateMatrixWorld(true);
      head.lookAt(0, 220, pz * 0.35);

      const housing = new THREE.Mesh(headGeo, sleekSteelMat);
      const bulbs = new THREE.Mesh(bulbGeo, lampMat);
      bulbs.position.z = 39;
      head.add(housing, bulbs);

      const halo = new THREE.Sprite(glowMat);
      halo.position.set(0, 0, 90);
      halo.scale.set(2200, 1450, 1);
      head.add(halo);

      archGroup.add(pylon);
    }

    // Subtle stadium crowd lights / camera flashes in the grandstands
    const crowdCount = 900;
    const crowdPos = new Float32Array(crowdCount * 3);
    const crowdCol = new Float32Array(crowdCount * 3);
    const palette = [
      new THREE.Color(0x38bdf8),
      new THREE.Color(0xf97316),
      new THREE.Color(0xf8fafc),
      new THREE.Color(0xfbbf24),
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
      // Swap (i1, i2) because RL->Three coordinate mapping has det = -1
      arr.push(indices[t * 3 + 0], indices[t * 3 + 2], indices[t * 3 + 1]);
    }

    const vertCount = verticesUU.length / 3;
    const posThree = new Float32Array(verticesUU.length);
    const floorUvs = new Float32Array(vertCount * 2);
    const wallUvs = new Float32Array(vertCount * 2);

    // Exact seamless DFH perimeter arc-length helper for zero-stretch hex glass on all 4 curved corners
    const SQRT2 = Math.SQRT2;
    const R_HORIZ = 256 * (2 + SQRT2); // 874.03875 UU
    const T_HORIZ = 256 * SQRT2; // 362.03875 UU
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
      // Symmetric across x=0 and continuous across z=0 -> zero UV wrap seams anywhere!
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

      // Seamless uniform perimeter wall UVs tiled cleanly every 512 UU across straight walls & curved corners
      wallUvs[i * 2 + 0] = perimeterArcU(tmp.x, tmp.z);
      wallUvs[i * 2 + 1] = tmp.y / 512;
    }

    const makeMesh = (
      tag: number,
      material: THREE.Material,
      useFloorUv: boolean,
      receiveShadow = false
    ): THREE.Mesh | null => {
      const idxArr = buckets[tag];
      if (!idxArr || idxArr.length === 0) return null;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(posThree, 3));
      geo.setAttribute('uv', new THREE.BufferAttribute(useFloorUv ? floorUvs : wallUvs, 2));
      geo.setIndex(idxArr);
      geo.computeVertexNormals();
      const mesh = new THREE.Mesh(geo, material);
      mesh.receiveShadow = receiveShadow;
      this.group.add(mesh);
      return mesh;
    };

    const { map: pitchMap, bumpMap: pitchBump } = createPitchTextures();
    const pitchMat = new THREE.MeshStandardMaterial({
      map: pitchMap,
      bumpMap: pitchBump,
      bumpScale: 1.6,
      roughness: 0.78,
      metalness: 0.04,
    });

    const hexWallTex = createHexGlassWallTexture();
    const wallMat = new THREE.MeshPhysicalMaterial({
      map: hexWallTex,
      color: 0xdbeafe,
      emissive: 0x0f2544,
      emissiveIntensity: 0.45,
      roughness: 0.18,
      metalness: 0.12,
      clearcoat: 0.65,
      clearcoatRoughness: 0.15,
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });

    const ceilingMat = new THREE.MeshStandardMaterial({
      map: hexWallTex,
      color: 0x93c5fd,
      emissive: 0x0b1a30,
      emissiveIntensity: 0.35,
      roughness: 0.3,
      metalness: 0.2,
      transparent: true,
      opacity: 0.36,
      depthWrite: false,
    });

    const blueNetTex = createGoalNetTexture('rgba(8, 47, 82, 0.78)');
    const blueGoalMat = new THREE.MeshStandardMaterial({
      map: blueNetTex,
      color: 0x7dd3fc,
      emissive: 0x0284c7,
      emissiveIntensity: 0.55,
      roughness: 0.42,
      metalness: 0.35,
      transparent: true,
      opacity: 0.88,
    });

    const orangeNetTex = createGoalNetTexture('rgba(92, 34, 8, 0.78)');
    const orangeGoalMat = new THREE.MeshStandardMaterial({
      map: orangeNetTex,
      color: 0xfdba74,
      emissive: 0xea580c,
      emissiveIntensity: 0.55,
      roughness: 0.42,
      metalness: 0.35,
      transparent: true,
      opacity: 0.88,
    });

    makeMesh(0, pitchMat, true, true);
    const wallMesh = makeMesh(1, wallMat, false, false);
    if (wallMesh) wallMesh.renderOrder = 2;
    const ceilMesh = makeMesh(2, ceilingMat, false, false);
    if (ceilMesh) ceilMesh.renderOrder = 2;
    makeMesh(3, blueGoalMat, false, false);
    makeMesh(4, orangeGoalMat, false, false);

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
   * Adds crisp illuminated horizontal wall speed-bands along the exact circular-filleted
   * DFH Stadium perimeter (matching SoccarArenaMesh.cpp R_HORIZ & T_HORIZ with 0.0 UU gap!).
   */
  private buildPerimeterNeonTrim(): void {
    const EXT_X = RL_CONST.ARENA_EXTENT_X;
    const EXT_Y = RL_CONST.ARENA_EXTENT_Y;
    const GW = RL_CONST.GOAL_HALF_WIDTH;
    const SQRT2 = Math.SQRT2;
    const R_HORIZ = 256 * (2 + SQRT2); // 874.03875 UU
    const T_HORIZ = 256 * SQRT2; // 362.03875 UU
    const backArcStartX = 2944 - T_HORIZ;
    const sideArcEndZ = 3968 - T_HORIZ;
    const inset = 5; // Slight inward offset so trim sits cleanly proud of the glass surface

    // Build exact one-quadrant polyline from (startX, EXT_Y) -> curved corner -> (EXT_X, 0)
    const buildQuadrantPts = (startX: number): Array<[number, number]> => {
      const pts: Array<[number, number]> = [];
      pts.push([startX, EXT_Y - inset]);
      pts.push([backArcStartX, EXT_Y - inset]);

      // Circular horizontal fillet 1 (back wall -> 45-deg diagonal), 8 segments
      const c1x = backArcStartX;
      const c1z = EXT_Y - R_HORIZ;
      const rIn = R_HORIZ - inset;
      for (let i = 1; i <= 8; i++) {
        const ang = Math.PI * 0.5 - (Math.PI * 0.25 * i) / 8;
        pts.push([c1x + rIn * Math.cos(ang), c1z + rIn * Math.sin(ang)]);
      }

      // Flat 45-degree corner diagonal from (3200, 4864) -> (3840, 4224)
      const invS2 = inset / SQRT2;
      pts.push([3840 - invS2, 4224 - invS2]);

      // Circular horizontal fillet 2 (45-deg diagonal -> side wall), 8 segments
      const c2x = EXT_X - R_HORIZ;
      const c2z = sideArcEndZ;
      for (let i = 1; i <= 8; i++) {
        const ang = Math.PI * 0.25 - (Math.PI * 0.25 * i) / 8;
        pts.push([c2x + rIn * Math.cos(ang), c2z + rIn * Math.sin(ang)]);
      }

      // Side wall to midfield z = 0
      pts.push([EXT_X - inset, 0]);
      return pts;
    };

    const addBand = (yHeight: number, colorBlue: number, colorOrange: number, thickness: number, skipGoal: boolean) => {
      const matB = new THREE.MeshBasicMaterial({ color: colorBlue });
      const matO = new THREE.MeshBasicMaterial({ color: colorOrange });
      const qPts = buildQuadrantPts(skipGoal ? GW : 0);

      const addPolyline = (sx: number, sz: number, mat: THREE.Material) => {
        for (let i = 0; i < qPts.length - 1; i++) {
          const x1 = qPts[i][0] * sx;
          const z1 = qPts[i][1] * sz;
          const x2 = qPts[i + 1][0] * sx;
          const z2 = qPts[i + 1][1] * sz;
          const len = Math.hypot(x2 - x1, z2 - z1) + thickness * 0.35;
          const geo = new THREE.BoxGeometry(len, thickness, thickness);
          const mesh = new THREE.Mesh(geo, mat);
          mesh.position.set((x1 + x2) * 0.5, yHeight, (z1 + z2) * 0.5);
          mesh.rotation.y = -Math.atan2(z2 - z1, x2 - x1);
          this.group.add(mesh);
        }
      };

      // +Z = Blue half (left & right), -Z = Orange half (left & right)
      addPolyline(1, 1, matB);
      addPolyline(-1, 1, matB);
      addPolyline(1, -1, matO);
      addPolyline(-1, -1, matO);
    };

    // Lower wall ramp crest (y=258), mid-wall speed stripe (y=1024), upper ceiling curve line (y=1536)
    addBand(258, 0x38bdf8, 0xf97316, 12, true);
    addBand(1024, 0x7dd3fc, 0xfdba74, 8, false);
    addBand(1536, 0x38bdf8, 0xf97316, 10, false);
  }

  private buildGoalFrames(): void {
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.22,
      metalness: 0.88,
    });

    const addGoalFrame = (zThree: number, colorHex: number, inwardDirZ: number) => {
      const glowMat = new THREE.MeshStandardMaterial({
        color: colorHex,
        emissive: colorHex,
        emissiveIntensity: 1.4,
        roughness: 0.2,
        metalness: 0.3,
      });

      const postThick = 28;
      const halfW = RL_CONST.GOAL_HALF_WIDTH;
      const h = RL_CONST.GOAL_HEIGHT;

      // Outer structural metallic goal frame
      const leftPost = new THREE.Mesh(new THREE.BoxGeometry(postThick, h + postThick * 0.5, postThick), chromeMat);
      leftPost.position.set(-halfW - postThick * 0.35, h / 2, zThree);

      const rightPost = new THREE.Mesh(new THREE.BoxGeometry(postThick, h + postThick * 0.5, postThick), chromeMat);
      rightPost.position.set(halfW + postThick * 0.35, h / 2, zThree);

      const crossbar = new THREE.Mesh(new THREE.BoxGeometry(halfW * 2 + postThick * 1.7, postThick, postThick), chromeMat);
      crossbar.position.set(0, h + postThick * 0.35, zThree);

      // Inner neon LED accent strips along exact goal opening
      const stripThick = 11;
      const leftStrip = new THREE.Mesh(new THREE.BoxGeometry(stripThick, h, stripThick), glowMat);
      leftStrip.position.set(-halfW, h / 2, zThree + inwardDirZ * 10);

      const rightStrip = new THREE.Mesh(new THREE.BoxGeometry(stripThick, h, stripThick), glowMat);
      rightStrip.position.set(halfW, h / 2, zThree + inwardDirZ * 10);

      const topStrip = new THREE.Mesh(new THREE.BoxGeometry(halfW * 2, stripThick, stripThick), glowMat);
      topStrip.position.set(0, h, zThree + inwardDirZ * 10);

      // Deep goal interior floor glow strip
      const backDepthZ = zThree + inwardDirZ * (RL_CONST.GOAL_DEPTH - 24);
      const backBar = new THREE.Mesh(new THREE.BoxGeometry(halfW * 1.85, 16, 16), glowMat);
      backBar.position.set(0, 12, backDepthZ);

      this.group.add(leftPost, rightPost, crossbar, leftStrip, rightStrip, topStrip, backBar);
    };

    // Blue goal at z = +5120 (pocket extends toward +Z)
    addGoalFrame(RL_CONST.ARENA_EXTENT_Y, 0x38bdf8, 1);
    // Orange goal at z = -5120 (pocket extends toward -Z)
    addGoalFrame(-RL_CONST.ARENA_EXTENT_Y, 0xf97316, -1);
  }

  private buildBoostPads(): void {
    const bigOrbGeo = new THREE.OctahedronGeometry(40, 1);
    const bigCoreGeo = new THREE.OctahedronGeometry(22, 0);
    const smallOrbGeo = new THREE.CylinderGeometry(24, 29, 10, 16);
    const bigBaseGeo = new THREE.CylinderGeometry(64, 72, 6, 20);
    const smallBaseGeo = new THREE.CylinderGeometry(35, 40, 4, 16);
    const bigRingGeo = new THREE.RingGeometry(48, 62, 28);
    const smallRingGeo = new THREE.RingGeometry(24, 34, 22);
    bigRingGeo.rotateX(-Math.PI / 2);
    smallRingGeo.rotateX(-Math.PI / 2);

    const baseMat = new THREE.MeshStandardMaterial({
      color: 0x1e293b,
      roughness: 0.38,
      metalness: 0.78,
    });
    const haloTex = createGlowSpriteTexture('rgba(255,214,80,0.85)', 'rgba(245,158,11,0.22)');
    const haloGeo = new THREE.PlaneGeometry(170, 170);
    haloGeo.rotateX(-Math.PI / 2);

    for (let i = 0; i < 34; i++) {
      const isBig = i < 6;
      const padGroup = new THREE.Group();

      const base = new THREE.Mesh(isBig ? bigBaseGeo : smallBaseGeo, baseMat);
      base.position.y = isBig ? 3 : 2;
      padGroup.add(base);

      const orbMat = new THREE.MeshStandardMaterial({
        color: 0xfde047,
        emissive: 0xf59e0b,
        emissiveIntensity: isBig ? 1.35 : 1.0,
        roughness: 0.14,
        metalness: 0.35,
        transparent: isBig,
        opacity: isBig ? 0.92 : 1.0,
      });
      const orb = new THREE.Mesh(isBig ? bigOrbGeo : smallOrbGeo, orbMat);
      orb.position.y = isBig ? 58 : 8;

      let innerCore: THREE.Mesh | null = null;
      if (isBig) {
        const coreMat = new THREE.MeshBasicMaterial({ color: 0xfffbeb });
        innerCore = new THREE.Mesh(bigCoreGeo, coreMat);
        orb.add(innerCore);
      }

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xfbbf24,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.8,
      });
      const ring = new THREE.Mesh(isBig ? bigRingGeo : smallRingGeo, ringMat);
      ring.position.y = isBig ? 6.5 : 4.5;

      const haloMat = new THREE.MeshBasicMaterial({
        map: haloTex,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        opacity: isBig ? 0.65 : 0.35,
      });
      const halo = new THREE.Mesh(haloGeo, haloMat);
      halo.position.y = 4;
      if (!isBig) halo.scale.setScalar(0.55);

      padGroup.add(halo, ring, orb);
      this.group.add(padGroup);
      this.padVisuals.push({ group: padGroup, orb, innerCore, ring, halo, isBig });
    }
  }

  setDebugWireframe(visible: boolean): void {
    if (this.wireframeOverlay) {
      this.wireframeOverlay.visible = visible;
    }
  }

  updateBoostPads(pads: BoostPadSnapshot[], dt: number): void {
    this.pulseTime += dt;
    const tmp = new THREE.Vector3();

    for (let i = 0; i < Math.min(pads.length, this.padVisuals.length); i++) {
      const p = pads[i];
      const v = this.padVisuals[i];
      rlPosToThree(p.x, p.y, 0, tmp);
      v.group.position.set(tmp.x, 0, tmp.z);

      const active = p.cooldown <= 0.001;
      v.orb.visible = active;
      v.halo.visible = active;
      if (active && v.isBig) {
        const bob = Math.sin(this.pulseTime * 3.4 + i) * 7;
        v.orb.position.y = 60 + bob;
        v.orb.rotation.y = this.pulseTime * 1.9 + i;
        v.orb.rotation.x = Math.sin(this.pulseTime * 1.3 + i) * 0.18;
        const pulseScale = 0.94 + Math.sin(this.pulseTime * 4.2 + i) * 0.08;
        v.halo.scale.setScalar(pulseScale);
      }

      const ringMat = v.ring.material as THREE.MeshBasicMaterial;
      ringMat.opacity = active ? 0.82 : 0.2;
      ringMat.color.setHex(active ? 0xfbbf24 : 0x475569);
    }

    if (this.crowdPoints) {
      const mat = this.crowdPoints.material as THREE.PointsMaterial;
      mat.opacity = 0.65 + Math.sin(this.pulseTime * 2.5) * 0.1;
    }
  }
}
