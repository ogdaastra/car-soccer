import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { CAR_BODIES, CAR_PAINT_PRESETS, CarBodySpec, CarPaintPreset } from '../physics/constants';
import { MultiCarState, SimSnapshot, rlPosToThree, rlRotToThreeMatrix4 } from '../physics/simClient';

function mergeCarGeos(geos: THREE.BufferGeometry[]): THREE.BufferGeometry | null {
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
 * Builds a sleek extruded side-profile chassis geometry centered around (0, 0, 0) in Three.js
 * local car coordinates where +X = Right, +Y = Up, -Z = Forward, +Z = Rear.
 */
function buildProfileExtrusion(
  pointsZY: Array<[number, number]>,
  width: number,
  bevelSize = 3.0
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(pointsZY[0][0], pointsZY[0][1]);
  for (let i = 1; i < pointsZY.length; i++) {
    shape.lineTo(pointsZY[i][0], pointsZY[i][1]);
  }
  shape.closePath();

  const extrudeDepth = Math.max(4, width - bevelSize * 2);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: extrudeDepth,
    bevelEnabled: true,
    bevelThickness: bevelSize,
    bevelSize: Math.min(bevelSize, 2.6),
    bevelSegments: 1,
    curveSegments: 4,
  });

  geo.translate(0, 0, -extrudeDepth * 0.5);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 8, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(3, 8, 16, 0.78)');
  g.addColorStop(0.58, 'rgba(3, 8, 16, 0.38)');
  g.addColorStop(1, 'rgba(3, 8, 16, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

export class CarRenderer {
  public readonly group = new THREE.Group();
  public readonly debugGroup = new THREE.Group();

  private bodyMeshGroup = new THREE.Group();
  private hitboxWireframe!: THREE.LineSegments;
  private wheelMeshes: THREE.Group[] = [];
  private wheelSpins: THREE.Group[] = [];
  private suspensionArms: THREE.Mesh[] = [];
  private boostFlameL!: THREE.Mesh;
  private boostFlameR!: THREE.Mesh;
  private brakeLightMat!: THREE.MeshBasicMaterial;
  private ballArrowGroup = new THREE.Group();
  private contactShadow!: THREE.Mesh;

  private envMap: THREE.Texture | null = null;
  private envMaterials: THREE.MeshStandardMaterial[] = [];

  // Exposed world-space exhaust tips & rear wheel anchors for VFXManager / shared dynamic light
  public exhaustLocalLeft = new THREE.Vector3(-12, 14, 52);
  public exhaustLocalRight = new THREE.Vector3(12, 14, 52);
  public readonly exhaustWorldLeft = new THREE.Vector3();
  public readonly exhaustWorldRight = new THREE.Vector3();
  public readonly boostLightWorldPos = new THREE.Vector3();
  public readonly rearWheelWorldLeft = new THREE.Vector3();
  public readonly rearWheelWorldRight = new THREE.Vector3();

  private rayLines: THREE.Line[] = [];
  private contactDots: THREE.Mesh[] = [];
  private comDot!: THREE.Mesh;

  private currentBodyIndex = -1;
  private currentPaintIndex = 0;
  private wheelSpinAngle = 0;

  private tmpMat4 = new THREE.Matrix4();
  private tmpPos = new THREE.Vector3();
  private tmpBallPos = new THREE.Vector3();
  private tmpLocalBall = new THREE.Vector3();
  private tmpInvQuat = new THREE.Quaternion();
  private tmpContact = new THREE.Vector3();
  private tmpHard = new THREE.Vector3();
  private brakeIdleColor = new THREE.Color(0xc81e1e);
  private brakeHotColor = new THREE.Color(0xff4242);
  private scene: THREE.Scene;
  private nameplateSprite: THREE.Sprite | null = null;
  private nameplateKey = '';
  private isVisibleFlag = true;

  constructor(scene: THREE.Scene, envMap: THREE.Texture | null = null) {
    this.scene = scene;
    this.envMap = envMap;
    this.group.add(this.bodyMeshGroup);
    this.buildBoostFlames();
    this.buildBallArrow();
    this.buildContactShadow(scene);
    this.buildDebugHelpers();
    this.rebuildBody(0);
    scene.add(this.group);
    scene.add(this.debugGroup);
  }

  public setVisible(visible: boolean): void {
    this.isVisibleFlag = visible;
    this.group.visible = visible;
    if (!visible) {
      this.contactShadow.visible = false;
      this.boostFlameL.visible = false;
      this.boostFlameR.visible = false;
      this.ballArrowGroup.visible = false;
      if (this.nameplateSprite) this.nameplateSprite.visible = false;
    }
  }

  public setNameplate(name: string | null, team: 0 | 1): void {
    if (!name) {
      if (this.nameplateSprite) this.nameplateSprite.visible = false;
      this.nameplateKey = '';
      return;
    }
    const key = `${team}:${name}`;
    if (key === this.nameplateKey && this.nameplateSprite) {
      this.nameplateSprite.visible = this.isVisibleFlag;
      return;
    }
    this.nameplateKey = key;

    const canvas = document.createElement('canvas');
    canvas.width = 256;
    canvas.height = 64;
    const ctx = canvas.getContext('2d')!;
    ctx.clearRect(0, 0, 256, 64);

    // Sleek RL team-colored nameplate pill
    const bg = team === 0 ? 'rgba(14, 116, 214, 0.88)' : 'rgba(220, 92, 18, 0.90)';
    const border = team === 0 ? '#7dd3fc' : '#fdba74';
    ctx.fillStyle = bg;
    ctx.strokeStyle = border;
    ctx.lineWidth = 4;
    ctx.beginPath();
    ctx.roundRect(10, 10, 236, 44, 12);
    ctx.fill();
    ctx.stroke();

    ctx.fillStyle = '#f8fafc';
    ctx.font = '700 24px system-ui, -apple-system, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(name.slice(0, 14), 128, 33);

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    if (!this.nameplateSprite) {
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: false });
      this.nameplateSprite = new THREE.Sprite(mat);
      this.nameplateSprite.scale.set(170, 42.5, 1);
      this.nameplateSprite.renderOrder = 20;
      this.scene.add(this.nameplateSprite);
    } else {
      const mat = this.nameplateSprite.material as THREE.SpriteMaterial;
      mat.map?.dispose();
      mat.map = tex;
      mat.needsUpdate = true;
    }
    this.nameplateSprite.visible = this.isVisibleFlag;
  }

  public setEnvMap(envMap: THREE.Texture | null): void {
    this.envMap = envMap;
    for (const mat of this.envMaterials) {
      mat.envMap = envMap;
      mat.needsUpdate = true;
    }
  }

  private buildBoostFlames(): void {
    const outerGeo = new THREE.ConeGeometry(9.5, 62, 8);
    outerGeo.rotateX(Math.PI / 2);
    outerGeo.translate(0, 0, 31);

    const innerGeo = new THREE.ConeGeometry(5.2, 42, 6);
    innerGeo.rotateX(Math.PI / 2);
    innerGeo.translate(0, 0, 21);

    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xff7b00,
      transparent: true,
      opacity: 0.85,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xfff3b0,
      transparent: true,
      opacity: 0.95,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    const makeFlame = () => {
      const m = new THREE.Mesh(outerGeo, outerMat);
      const core = new THREE.Mesh(innerGeo, innerMat);
      m.add(core);
      m.visible = false;
      return m;
    };

    this.boostFlameL = makeFlame();
    this.boostFlameR = makeFlame();
    this.group.add(this.boostFlameL, this.boostFlameR);
  }

  private buildBallArrow(): void {
    const shape = new THREE.ConeGeometry(11, 32, 4);
    shape.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      color: 0xf8fafc,
      transparent: true,
      opacity: 0.88,
    });
    const cone = new THREE.Mesh(shape, mat);
    cone.position.set(0, 0, -56);
    this.ballArrowGroup.add(cone);
    this.ballArrowGroup.visible = false;
    this.group.add(this.ballArrowGroup);
  }

  private buildContactShadow(scene: THREE.Scene): void {
    const geo = new THREE.PlaneGeometry(126, 162);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      opacity: 0.78,
      depthWrite: false,
    });
    this.contactShadow = new THREE.Mesh(geo, mat);
    this.contactShadow.renderOrder = 1;
    scene.add(this.contactShadow);
  }

  private buildDebugHelpers(): void {
    this.debugGroup.visible = false;

    const comGeo = new THREE.SphereGeometry(6, 8, 8);
    const comMat = new THREE.MeshBasicMaterial({ color: 0xfacc15, depthTest: false });
    this.comDot = new THREE.Mesh(comGeo, comMat);
    this.comDot.renderOrder = 999;
    this.debugGroup.add(this.comDot);

    const dotGeo = new THREE.SphereGeometry(5.5, 8, 8);
    for (let i = 0; i < 4; i++) {
      const lineGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(),
        new THREE.Vector3(),
      ]);
      const lineMat = new THREE.LineBasicMaterial({ color: 0x22c55e, depthTest: false });
      const line = new THREE.Line(lineGeo, lineMat);
      line.renderOrder = 998;
      this.debugGroup.add(line);
      this.rayLines.push(line);

      const dotMat = new THREE.MeshBasicMaterial({ color: 0x22c55e, depthTest: false });
      const dot = new THREE.Mesh(dotGeo, dotMat);
      dot.renderOrder = 999;
      this.debugGroup.add(dot);
      this.contactDots.push(dot);
    }
  }

  public setPaintPreset(paintIndex: number): void {
    if (paintIndex === this.currentPaintIndex) return;
    this.currentPaintIndex = paintIndex;
    const prevBody = this.currentBodyIndex;
    this.currentBodyIndex = -1;
    this.rebuildBody(Math.max(0, prevBody));
  }

  public rebuildBody(bodyIndex: number): void {
    if (bodyIndex === this.currentBodyIndex) return;
    this.currentBodyIndex = bodyIndex;

    // Dispose previous body geometries cleanly
    this.bodyMeshGroup.traverse((obj) => {
      if ((obj as THREE.Mesh).geometry) {
        (obj as THREE.Mesh).geometry.dispose();
      }
    });
    while (this.bodyMeshGroup.children.length > 0) {
      this.bodyMeshGroup.remove(this.bodyMeshGroup.children[0]);
    }
    this.wheelMeshes = [];
    this.wheelSpins = [];
    this.suspensionArms = [];
    this.envMaterials = [];

    const spec: CarBodySpec = CAR_BODIES[bodyIndex] ?? CAR_BODIES[0];
    const paint: CarPaintPreset = CAR_PAINT_PRESETS[this.currentPaintIndex] ?? CAR_PAINT_PRESETS[0];

    const [len, wid, hgt] = spec.hitboxSize;
    const [ox, oy, oz] = spec.hitboxOffset;
    const c = new THREE.Vector3(oy, oz, -ox);
    const halfL = len * 0.5;
    const halfH = hgt * 0.5;

    // Scoped glossy metallic PBR materials (envMap ONLY on car -> fast & shiny!)
    const paintMat = new THREE.MeshStandardMaterial({
      color: paint.primary,
      roughness: 0.18,
      metalness: 0.58,
      envMap: this.envMap,
      envMapIntensity: 1.25,
    });
    const secondaryMat = new THREE.MeshStandardMaterial({
      color: paint.secondary,
      roughness: 0.34,
      metalness: 0.48,
      envMap: this.envMap,
      envMapIntensity: 1.0,
    });
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.16,
      metalness: 0.9,
      envMap: this.envMap,
      envMapIntensity: 1.35,
    });
    const glassMat = new THREE.MeshStandardMaterial({
      color: 0x0b1628,
      emissive: paint.accent,
      emissiveIntensity: 0.18,
      roughness: 0.08,
      metalness: 0.45,
      envMap: this.envMap,
      envMapIntensity: 1.4,
    });
    const rimMat = new THREE.MeshStandardMaterial({
      color: paint.rim,
      roughness: 0.22,
      metalness: 0.85,
      envMap: this.envMap,
      envMapIntensity: 1.2,
    });
    this.envMaterials.push(paintMat, secondaryMat, chromeMat, glassMat, rimMat);

    // Lightweight non-IBL materials for matte trim & self-lit accents
    const carbonMat = new THREE.MeshLambertMaterial({ color: 0x111827 });
    const tireMat = new THREE.MeshLambertMaterial({ color: 0x10151e });
    const armMat = new THREE.MeshLambertMaterial({ color: 0x3b4d63 });
    const accentGlowMat = new THREE.MeshBasicMaterial({ color: paint.accent });
    const headlightMat = new THREE.MeshBasicMaterial({ color: 0xf0f9ff });
    const pilotMat = new THREE.MeshBasicMaterial({ color: 0xff8c1a });
    this.brakeLightMat = new THREE.MeshBasicMaterial({ color: this.brakeIdleColor.clone() });

    // Geometry batching buckets for the static chassis (merges ~32 sub-meshes into 8 draw calls!)
    const paintGeos: THREE.BufferGeometry[] = [];
    const secondaryGeos: THREE.BufferGeometry[] = [];
    const carbonGeos: THREE.BufferGeometry[] = [];
    const chromeGeos: THREE.BufferGeometry[] = [];
    const glassGeos: THREE.BufferGeometry[] = [];
    const accentGeos: THREE.BufferGeometry[] = [];
    const headlightGeos: THREE.BufferGeometry[] = [];
    const brakeGeos: THREE.BufferGeometry[] = [];
    const pilotGeos: THREE.BufferGeometry[] = [];

    const m4 = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const p = new THREE.Vector3();
    const sc = new THREE.Vector3(1, 1, 1);
    const eu = new THREE.Euler();

    const pushGeo = (
      bucket: THREE.BufferGeometry[],
      geo: THREE.BufferGeometry,
      x: number,
      y: number,
      z: number,
      rx = 0,
      ry = 0,
      rz = 0
    ) => {
      eu.set(rx, ry, rz);
      q.setFromEuler(eu);
      p.set(x, y, z);
      m4.compose(p, q, sc);
      geo.applyMatrix4(m4);
      bucket.push(geo);
    };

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
      rz = 0
    ) => {
      pushGeo(bucket, new THREE.BoxGeometry(w, h, d), x, y, z, rx, ry, rz);
    };

    // 1. Sculpted silhouette profile per hitbox (strictly aligned 1:1 to Bullet hitbox bounds!)
    let profile: Array<[number, number]>;
    let bodyWidth = wid * 0.72;
    let cabinWidth = wid * 0.54;
    let spoilerY = halfH + 3;
    let spoilerZ = halfL - 10;
    let spoilerW = wid * 0.84;
    let exhaustSpacing = 12;

    if (bodyIndex === 0) {
      bodyWidth = wid * 0.56;
      cabinWidth = wid * 0.50;
      profile = [
        [-halfL + 1, -halfH + 2],
        [-halfL + 3, -halfH + 11],
        [-halfL + 22, -halfH + 16],
        [-halfL + 44, halfH - 1],
        [halfL * 0.28, halfH],
        [halfL - 12, halfH - 9],
        [halfL - 2, -halfH + 13],
        [halfL - 4, -halfH + 2],
      ];
      spoilerY = halfH + 4;
      spoilerZ = halfL - 8;
      spoilerW = wid * 0.82;
      exhaustSpacing = 13;
    } else if (bodyIndex === 1) {
      bodyWidth = wid * 0.84;
      cabinWidth = wid * 0.66;
      profile = [
        [-halfL + 1, -halfH + 2],
        [-halfL + 2, -halfH + 14],
        [-halfL + 46, -halfH + 17],
        [-halfL + 64, halfH],
        [halfL * 0.36, halfH - 1],
        [halfL - 16, -halfH + 17],
        [halfL - 1, -halfH + 15],
        [halfL - 2, -halfH + 2],
      ];
      spoilerY = halfH - 4;
      spoilerZ = halfL - 5;
      spoilerW = wid * 0.88;
      exhaustSpacing = 15;
    } else if (bodyIndex === 2) {
      bodyWidth = wid * 0.76;
      cabinWidth = wid * 0.44;
      profile = [
        [-halfL + 1, -halfH + 2],
        [-halfL + 6, -halfH + 10],
        [-halfL + 42, -halfH + 14],
        [-halfL + 60, halfH],
        [halfL * 0.25, halfH - 1],
        [halfL - 14, -halfH + 13],
        [halfL - 2, -halfH + 10],
        [halfL - 4, -halfH + 2],
      ];
      spoilerY = halfH - 2;
      spoilerZ = halfL - 9;
      spoilerW = wid * 0.88;
      exhaustSpacing = 9;
    } else if (bodyIndex === 3) {
      bodyWidth = wid * 0.82;
      cabinWidth = wid * 0.62;
      profile = [
        [-halfL + 1, -halfH + 2],
        [-halfL + 4, -halfH + 10],
        [-halfL + 50, -halfH + 16],
        [-halfL + 68, halfH],
        [halfL * 0.38, halfH - 2],
        [halfL - 6, -halfH + 16],
        [halfL - 2, -halfH + 12],
        [halfL - 3, -halfH + 2],
      ];
      spoilerY = halfH - 3;
      spoilerZ = halfL - 6;
      spoilerW = wid * 0.86;
      exhaustSpacing = 14;
    } else if (bodyIndex === 4) {
      bodyWidth = wid * 0.8;
      cabinWidth = wid * 0.62;
      profile = [
        [-halfL + 1, -halfH + 2],
        [-halfL + 3, -halfH + 14],
        [-halfL + 38, -halfH + 18],
        [-halfL + 56, halfH],
        [halfL * 0.34, halfH],
        [halfL - 16, -halfH + 20],
        [halfL - 2, -halfH + 16],
        [halfL - 3, -halfH + 2],
      ];
      spoilerY = halfH + 2;
      spoilerZ = halfL - 7;
      spoilerW = wid * 0.86;
      exhaustSpacing = 14;
    } else {
      bodyWidth = wid * 0.86;
      cabinWidth = wid * 0.78;
      profile = [
        [-halfL + 1, -halfH + 2],
        [-halfL + 2, -halfH + 22],
        [-halfL + 18, -halfH + 25],
        [-halfL + 28, halfH],
        [halfL - 4, halfH],
        [halfL - 1, -halfH + 18],
        [halfL - 2, -halfH + 2],
      ];
      spoilerY = halfH + 2;
      spoilerZ = halfL - 6;
      spoilerW = wid * 0.78;
      exhaustSpacing = 16;
    }

    paintGeos.push(buildProfileExtrusion(profile, bodyWidth, 2.8));

    // Sidebody fenders / skirts
    const sidePodW = (wid * 0.92 - bodyWidth) * 0.5;
    if (sidePodW > 2.5) {
      const podLen = bodyIndex === 0 ? len * 0.58 : len * 0.72;
      const podH = hgt * 0.34;
      for (const side of [-1, 1]) {
        pushBox(
          bodyIndex === 0 ? secondaryGeos : paintGeos,
          sidePodW,
          podH,
          podLen,
          side * (bodyWidth * 0.5 + sidePodW * 0.42),
          -halfH + podH * 0.55 + 1.5,
          bodyIndex === 0 ? 4 : 0
        );
        pushBox(
          accentGeos,
          2.2,
          2.6,
          podLen * 0.86,
          side * (bodyWidth * 0.5 + sidePodW * 0.9),
          -halfH + podH * 0.45 + 1.5,
          bodyIndex === 0 ? 4 : 0
        );
      }
    }

    // Center dark chassis undertray & racing center hood stripe
    pushBox(carbonGeos, wid * 0.72, 4.5, len * 0.96, 0, -halfH + 2.25, 0);
    const hoodStripeLen = bodyIndex === 5 ? len * 0.24 : len * 0.44;
    pushBox(
      secondaryGeos,
      bodyWidth * 0.24,
      1.4,
      hoodStripeLen,
      0,
      -halfH + (bodyIndex === 5 ? 25.5 : 16.5),
      -halfL + hoodStripeLen * 0.5 + 4
    );

    // Smoked-glass windshield, side greenhouse & rear fastback window
    const glassZ = bodyIndex === 5 ? -halfL + 23 : -halfL + len * 0.41;
    const glassH = hgt * 0.34;
    const glassLen = bodyIndex === 5 ? 16 : len * 0.26;
    pushBox(glassGeos, cabinWidth * 0.96, glassH, glassLen, 0, halfH - glassH * 0.56, glassZ, bodyIndex === 5 ? 0.32 : 0.48);
    pushBox(glassGeos, cabinWidth * 1.03, glassH * 0.75, bodyIndex === 5 ? len * 0.48 : len * 0.32, 0, halfH - glassH * 0.56, bodyIndex === 5 ? 4 : 6);
    pushBox(
      glassGeos,
      cabinWidth * 0.88,
      glassH * 0.52,
      bodyIndex === 5 ? 6 : 16,
      0,
      halfH - glassH * 0.46,
      bodyIndex === 5 ? halfL - 5 : halfL * 0.44,
      bodyIndex === 5 ? 0.08 : -0.45
    );

    // Body-specific iconic details
    if (bodyIndex === 0) {
      pushBox(chromeGeos, 22, 11, 24, 0, halfH - 9, halfL - 22);
      pushGeo(secondaryGeos, new THREE.CylinderGeometry(5, 6, 16, 8), 0, halfH - 3, halfL - 22, Math.PI / 2);
      for (const side of [-1, 1]) {
        pushGeo(chromeGeos, new THREE.CylinderGeometry(2.0, 2.0, 28, 6), side * 15, halfH - 6, halfL - 20, 0.65);
      }
    } else if (bodyIndex === 1) {
      pushBox(chromeGeos, 20, 8, 22, 0, -halfH + 19, -halfL + 28);
      pushBox(accentGeos, 16, 4, 3, 0, -halfH + 20, -halfL + 17);
    } else if (bodyIndex === 2) {
      for (const side of [-1, 1]) {
        pushBox(secondaryGeos, 3.2, 16, 36, side * (wid * 0.39), halfH - 3, halfL - 20, 0, 0, side * -0.22);
      }
    } else if (bodyIndex === 5) {
      pushBox(carbonGeos, wid * 0.62, 4.5, 6, 0, halfH + 2.5, -halfL + 34);
      pushBox(headlightGeos, wid * 0.54, 2.6, 2, 0, halfH + 2.5, -halfL + 30.8);
    }

    // Front headlights & grille
    const hlW = Math.min(18, bodyWidth * 0.26);
    const hlSpread = bodyWidth * 0.34;
    for (const side of [-1, 1]) {
      pushBox(headlightGeos, hlW, 4.5, 3, side * hlSpread, -halfH + 9.5, -halfL + 1.2);
    }
    pushBox(carbonGeos, hlSpread * 1.4, 3.2, 2.4, 0, -halfH + 6.5, -halfL + 0.8);

    // Sculpted rear diffuser + recessed taillight fascia
    const rearFasciaW = bodyWidth * 0.94;
    pushBox(carbonGeos, rearFasciaW, 8.5, 6.5, 0, -halfH + 6.2, halfL - 2.6);
    for (const sx of [-rearFasciaW * 0.34, 0, rearFasciaW * 0.34]) {
      pushBox(secondaryGeos, 2.0, 6.5, 4.0, sx, -halfH + 5.2, halfL + 0.4);
    }

    const tlY = bodyIndex === 0 ? -halfH + 17.2 : -halfH + 13.8;
    const tlZ = bodyIndex === 0 ? halfL - 3.6 : halfL - 0.6;
    pushBox(carbonGeos, rearFasciaW * 0.96, 6.2, 4.2, 0, tlY, tlZ - 0.6);

    const tlW = Math.min(16, rearFasciaW * 0.28);
    const tlSpread = rearFasciaW * 0.31;
    for (const side of [-1, 1]) {
      pushBox(brakeGeos, tlW, 3.6, 2.6, side * tlSpread, tlY, tlZ + 1.0);
    }
    pushBox(accentGeos, 6.5, 2.2, 1.8, 0, tlY, tlZ + 0.9);

    // Rear spoiler wing + struts + endplates
    if (bodyIndex !== 2) {
      pushBox(secondaryGeos, spoilerW, 3.2, 13, 0, spoilerY, spoilerZ, 0.14);
      pushBox(accentGeos, spoilerW * 0.96, 1.4, 2.2, 0, spoilerY + 1.1, spoilerZ + 6);
      for (const side of [-1, 1]) {
        pushBox(paintGeos, 2.4, 9.5, 15, side * (spoilerW * 0.5), spoilerY - 0.5, spoilerZ);
      }
      const strutH = Math.max(6, spoilerY - (halfH - 9));
      for (const side of [-1, 1]) {
        pushBox(carbonGeos, 3.2, strutH, 6, side * (spoilerW * 0.28), spoilerY - strutH * 0.5, spoilerZ - 1);
      }
    }

    // Dual recessed chrome rocket exhausts
    const exhaustY = -halfH + 8.6;
    const exhaustZ = halfL + 1.6;
    for (const side of [-1, 1]) {
      pushGeo(chromeGeos, new THREE.CylinderGeometry(5.6, 6.6, 14, 10), side * exhaustSpacing, exhaustY, exhaustZ - 4.5, Math.PI / 2);
      pushGeo(carbonGeos, new THREE.CylinderGeometry(4.3, 4.3, 3, 10), side * exhaustSpacing, exhaustY, exhaustZ + 1.4, Math.PI / 2);
      pushGeo(pilotGeos, new THREE.TorusGeometry(3.6, 0.75, 6, 12), side * exhaustSpacing, exhaustY, exhaustZ + 2.6);
    }

    // Build merged chassis group (only 8 draw calls for the entire detailed car body!)
    const chassisGroup = new THREE.Group();
    chassisGroup.position.copy(c);

    const addChassisBatch = (geos: THREE.BufferGeometry[], mat: THREE.Material, castShadow = false) => {
      const merged = mergeCarGeos(geos);
      if (!merged) return;
      const m = new THREE.Mesh(merged, mat);
      m.castShadow = castShadow;
      chassisGroup.add(m);
    };
    addChassisBatch(paintGeos, paintMat, true);
    addChassisBatch(secondaryGeos, secondaryMat, true);
    addChassisBatch(carbonGeos, carbonMat, false);
    addChassisBatch(chromeGeos, chromeMat, false);
    addChassisBatch(glassGeos, glassMat, false);
    addChassisBatch(accentGeos, accentGlowMat, false);
    addChassisBatch(headlightGeos, headlightMat, false);
    addChassisBatch(brakeGeos, this.brakeLightMat, false);
    addChassisBatch(pilotGeos, pilotMat, false);

    this.bodyMeshGroup.add(chassisGroup);

    // Exhaust anchors for boost flames & particles
    this.exhaustLocalLeft.set(c.x - exhaustSpacing, c.y + exhaustY, c.z + exhaustZ + 3);
    this.exhaustLocalRight.set(c.x + exhaustSpacing, c.y + exhaustY, c.z + exhaustZ + 3);
    this.boostFlameL.position.copy(this.exhaustLocalLeft);
    this.boostFlameR.position.copy(this.exhaustLocalRight);

    // 2. Exact Bullet Hitbox Wireframe (1:1 match to btBoxShape!)
    const boxGeo = new THREE.BoxGeometry(wid, hgt, len);
    const edges = new THREE.EdgesGeometry(boxGeo);
    boxGeo.dispose();
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.92,
      depthTest: false,
    });
    this.hitboxWireframe = new THREE.LineSegments(edges, wireMat);
    this.hitboxWireframe.position.copy(c);
    this.hitboxWireframe.visible = this.debugGroup.visible;
    this.hitboxWireframe.renderOrder = 997;
    this.bodyMeshGroup.add(this.hitboxWireframe);

    // 3. Detailed 4 Wheels (merged 5-spoke rim + tire = only 2 draw calls per wheel instead of 9!)
    const buildWheelGeos = (rad: number, wheelW: number) => {
      const tireParts: THREE.BufferGeometry[] = [];
      const tireCyl = new THREE.CylinderGeometry(rad, rad, wheelW, 14);
      tireCyl.rotateZ(Math.PI / 2);
      tireParts.push(tireCyl);
      const dish = new THREE.CylinderGeometry(rad * 0.56, rad * 0.56, wheelW + 1.0, 12);
      dish.rotateZ(Math.PI / 2);
      tireParts.push(dish);

      const rimParts: THREE.BufferGeometry[] = [];
      const rimBarrel = new THREE.CylinderGeometry(rad * 0.66, rad * 0.66, wheelW + 0.6, 12);
      rimBarrel.rotateZ(Math.PI / 2);
      rimParts.push(rimBarrel);
      for (let s = 0; s < 5; s++) {
        const spoke = new THREE.BoxGeometry(wheelW + 1.5, rad * 1.16, 2.5);
        spoke.rotateX((s * Math.PI) / 5);
        rimParts.push(spoke);
      }
      const hub = new THREE.CylinderGeometry(rad * 0.22, rad * 0.22, wheelW + 2.0, 8);
      hub.rotateZ(Math.PI / 2);
      rimParts.push(hub);

      return {
        tireGeo: mergeCarGeos(tireParts)!,
        rimGeo: mergeCarGeos(rimParts)!,
      };
    };

    const frontGeos = buildWheelGeos(spec.frontWheelRadius, 13.5);
    const backGeos = buildWheelGeos(spec.backWheelRadius, 16.5);

    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const isLeft = i % 2 === 1;
      const geos = isFront ? frontGeos : backGeos;

      const steerGroup = new THREE.Group();
      const spinGroup = new THREE.Group();

      const tireMesh = new THREE.Mesh(geos.tireGeo, tireMat);
      tireMesh.castShadow = true;
      const rimMesh = new THREE.Mesh(geos.rimGeo, rimMat);
      spinGroup.add(tireMesh, rimMesh);
      steerGroup.add(spinGroup);

      const offset = isFront ? spec.frontWheelOffset : spec.backWheelOffset;
      const localX = isLeft ? -offset[1] : offset[1];
      const localY = offset[2] - 20;
      const localZ = -offset[0];
      steerGroup.position.set(localX, localY, localZ);
      this.bodyMeshGroup.add(steerGroup);
      this.wheelMeshes.push(steerGroup);
      this.wheelSpins.push(spinGroup);

      const armGeo = new THREE.BoxGeometry(Math.abs(localX) * 0.85, 3.2, 4.2);
      const arm = new THREE.Mesh(armGeo, armMat);
      arm.position.set(localX * 0.5, localY + 4, localZ);
      this.bodyMeshGroup.add(arm);
      this.suspensionArms.push(arm);
    }
  }

  public setDebugVisible(visible: boolean): void {
    this.debugGroup.visible = visible;
    if (this.hitboxWireframe) {
      this.hitboxWireframe.visible = visible;
    }
  }

  public update(state: SimSnapshot, ballCam: boolean, dt: number, braking = false): void {
    if (state.carBodyIndex !== this.currentBodyIndex) {
      this.rebuildBody(state.carBodyIndex);
    }

    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpPos);
    this.group.position.copy(this.tmpPos);

    rlRotToThreeMatrix4(state.carFwdRL, state.carRightRL, state.carUpRL, this.tmpMat4);
    this.group.quaternion.setFromRotationMatrix(this.tmpMat4);

    // Update world-space exhaust tips & boost light anchor
    this.exhaustWorldLeft.copy(this.exhaustLocalLeft).applyQuaternion(this.group.quaternion).add(this.tmpPos);
    this.exhaustWorldRight.copy(this.exhaustLocalRight).applyQuaternion(this.group.quaternion).add(this.tmpPos);
    this.boostLightWorldPos
      .set(0, this.exhaustLocalLeft.y + 10, this.exhaustLocalLeft.z + 32)
      .applyQuaternion(this.group.quaternion)
      .add(this.tmpPos);

    // Animate 4 wheels using exact live Bullet suspension lengths & steer angles
    const spec = CAR_BODIES[state.carBodyIndex] ?? CAR_BODIES[0];
    this.wheelSpinAngle += (state.forwardSpeedUU / 14) * dt;

    for (let i = 0; i < 4; i++) {
      const wMesh = this.wheelMeshes[i];
      const wSpin = this.wheelSpins[i];
      const arm = this.suspensionArms[i];
      if (!wMesh || !wSpin) continue;
      const isFront = i < 2;
      const isLeft = i % 2 === 1;
      const offset = isFront ? spec.frontWheelOffset : spec.backWheelOffset;
      const wState = state.wheels[i];

      const localX = isLeft ? -offset[1] : offset[1];
      const localY = offset[2] - wState.suspensionLength;
      const localZ = -offset[0];
      wMesh.position.set(localX, localY, localZ);
      wMesh.rotation.y = isFront ? -wState.steerAngle : 0;
      wSpin.rotation.x = -this.wheelSpinAngle;

      if (arm) {
        arm.position.set(localX * 0.5, (offset[2] - 8 + localY) * 0.5, localZ);
        arm.rotation.z = Math.atan2(localY - (offset[2] - 8), localX);
      }

      if (i === 2) {
        this.rearWheelWorldRight
          .set(localX, localY - spec.backWheelRadius * 0.65, localZ)
          .applyQuaternion(this.group.quaternion)
          .add(this.tmpPos);
      } else if (i === 3) {
        this.rearWheelWorldLeft
          .set(localX, localY - spec.backWheelRadius * 0.65, localZ)
          .applyQuaternion(this.group.quaternion)
          .add(this.tmpPos);
      }
    }

    // Dynamic brake taillights
    if (this.brakeLightMat) {
      this.brakeLightMat.color.copy(braking ? this.brakeHotColor : this.brakeIdleColor);
    }

    // Dual boost flames
    this.boostFlameL.visible = state.isBoosting;
    this.boostFlameR.visible = state.isBoosting;
    if (state.isBoosting) {
      const pL = 0.85 + Math.random() * 0.36;
      const pR = 0.85 + Math.random() * 0.36;
      this.boostFlameL.scale.set(pL, pL, 0.85 + Math.random() * 0.55);
      this.boostFlameR.scale.set(pR, pR, 0.85 + Math.random() * 0.55);
    }

    // Grounded soft contact shadow directly under car when near turf
    const heightAboveFloor = Math.max(0, state.carPosRL[2] - 17);
    const shadowAlpha = Math.max(0, 0.78 * (1 - heightAboveFloor / 320));
    this.contactShadow.visible = shadowAlpha > 0.03;
    if (this.contactShadow.visible) {
      this.contactShadow.position.set(this.tmpPos.x, 1.8, this.tmpPos.z);
      const yaw = Math.atan2(-state.carFwdRL[0], -state.carFwdRL[1]);
      this.contactShadow.rotation.y = yaw;
      const spread = 1 + heightAboveFloor / 260;
      this.contactShadow.scale.set(spread, 1, spread);
      (this.contactShadow.material as THREE.MeshBasicMaterial).opacity = shadowAlpha;
    }

    // Ball-Cam directional indicator arrow (zero allocations; hidden when ball has exploded)
    const showArrow = !ballCam && !state.ballExploded;
    this.ballArrowGroup.visible = showArrow;
    if (showArrow) {
      rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpBallPos);
      this.tmpLocalBall.subVectors(this.tmpBallPos, this.tmpPos);
      this.tmpInvQuat.copy(this.group.quaternion).invert();
      this.tmpLocalBall.applyQuaternion(this.tmpInvQuat);
      const yaw = Math.atan2(-this.tmpLocalBall.x, -this.tmpLocalBall.z);
      this.ballArrowGroup.position.set(0, 64, 0);
      this.ballArrowGroup.rotation.set(0, yaw, 0);
    }

    // Hide local car cleanly while demolished (3.0 s RL respawn)
    if (state.isDemoed) {
      this.group.visible = false;
      this.contactShadow.visible = false;
      this.boostFlameL.visible = false;
      this.boostFlameR.visible = false;
      this.ballArrowGroup.visible = false;
      return;
    }
    this.group.visible = this.isVisibleFlag;

    // Debug raycasts & contact points
    if (this.debugGroup.visible) {
      this.comDot.position.copy(this.tmpPos);
      for (let i = 0; i < 4; i++) {
        const w = state.wheels[i];
        rlPosToThree(w.hardPointRL[0], w.hardPointRL[1], w.hardPointRL[2], this.tmpHard);
        rlPosToThree(w.contactPointRL[0], w.contactPointRL[1], w.contactPointRL[2], this.tmpContact);

        const posAttr = this.rayLines[i].geometry.getAttribute('position') as THREE.BufferAttribute;
        posAttr.setXYZ(0, this.tmpHard.x, this.tmpHard.y, this.tmpHard.z);
        posAttr.setXYZ(1, this.tmpContact.x, this.tmpContact.y, this.tmpContact.z);
        posAttr.needsUpdate = true;

        const color = w.inContact ? 0x22c55e : 0xef4444;
        (this.rayLines[i].material as THREE.LineBasicMaterial).color.setHex(color);
        (this.contactDots[i].material as THREE.MeshBasicMaterial).color.setHex(color);
        this.contactDots[i].position.copy(this.tmpContact);
        this.contactDots[i].visible = w.inContact;
      }
    }
  }

  public updateFromMultiCar(car: MultiCarState, dt: number): void {
    if (!this.isVisibleFlag || car.isDemoed) {
      this.group.visible = false;
      this.contactShadow.visible = false;
      this.boostFlameL.visible = false;
      this.boostFlameR.visible = false;
      this.ballArrowGroup.visible = false;
      if (this.nameplateSprite) this.nameplateSprite.visible = false;
      return;
    }

    this.group.visible = true;
    if (car.bodyIndex !== this.currentBodyIndex) {
      this.rebuildBody(car.bodyIndex);
    }

    rlPosToThree(car.posRL[0], car.posRL[1], car.posRL[2], this.tmpPos);
    this.group.position.copy(this.tmpPos);
    rlRotToThreeMatrix4(car.fwdRL, car.rightRL, car.upRL, this.tmpMat4);
    this.group.quaternion.setFromRotationMatrix(this.tmpMat4);

    this.exhaustWorldLeft.copy(this.exhaustLocalLeft).applyQuaternion(this.group.quaternion).add(this.tmpPos);
    this.exhaustWorldRight.copy(this.exhaustLocalRight).applyQuaternion(this.group.quaternion).add(this.tmpPos);

    const spec = CAR_BODIES[car.bodyIndex] ?? CAR_BODIES[0];
    this.wheelSpinAngle += (car.forwardSpeedUU / 14) * dt;
    for (let i = 0; i < 4; i++) {
      const wMesh = this.wheelMeshes[i];
      const wSpin = this.wheelSpins[i];
      const arm = this.suspensionArms[i];
      if (!wMesh || !wSpin) continue;
      const isFront = i < 2;
      const isLeft = i % 2 === 1;
      const offset = isFront ? spec.frontWheelOffset : spec.backWheelOffset;
      const localX = isLeft ? -offset[1] : offset[1];
      const localY = offset[2] - car.wheelSusp[i];
      const localZ = -offset[0];
      wMesh.position.set(localX, localY, localZ);
      wMesh.rotation.y = isFront ? -car.wheelSteer[i] : 0;
      wSpin.rotation.x = -this.wheelSpinAngle;
      if (arm) {
        arm.position.set(localX * 0.5, (offset[2] - 8 + localY) * 0.5, localZ);
        arm.rotation.z = Math.atan2(localY - (offset[2] - 8), localX);
      }
    }

    this.boostFlameL.visible = car.isBoosting;
    this.boostFlameR.visible = car.isBoosting;
    if (car.isBoosting) {
      const pL = 0.85 + Math.random() * 0.36;
      const pR = 0.85 + Math.random() * 0.36;
      this.boostFlameL.scale.set(pL, pL, 0.85 + Math.random() * 0.55);
      this.boostFlameR.scale.set(pR, pR, 0.85 + Math.random() * 0.55);
    }

    const heightAboveFloor = Math.max(0, car.posRL[2] - 17);
    const shadowAlpha = Math.max(0, 0.78 * (1 - heightAboveFloor / 320));
    this.contactShadow.visible = shadowAlpha > 0.03;
    if (this.contactShadow.visible) {
      this.contactShadow.position.set(this.tmpPos.x, 1.8, this.tmpPos.z);
      this.contactShadow.rotation.y = Math.atan2(-car.fwdRL[0], -car.fwdRL[1]);
      const spread = 1 + heightAboveFloor / 260;
      this.contactShadow.scale.set(spread, 1, spread);
      (this.contactShadow.material as THREE.MeshBasicMaterial).opacity = shadowAlpha;
    }

    this.ballArrowGroup.visible = false;

    if (this.nameplateSprite && this.nameplateKey) {
      this.nameplateSprite.visible = true;
      this.nameplateSprite.position.set(this.tmpPos.x, this.tmpPos.y + 82, this.tmpPos.z);
    }
  }
}
