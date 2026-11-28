import * as THREE from 'three';
import { CAR_BODIES, CAR_PAINT_PRESETS, CarBodySpec, CarPaintPreset } from '../physics/constants';
import { SimSnapshot, rlPosToThree, rlRotToThreeMatrix4 } from '../physics/simClient';

/**
 * Builds a sleek extruded side-profile chassis geometry centered around (0, 0, 0) in Three.js
 * local car coordinates where +X = Right, +Y = Up, -Z = Forward, +Z = Rear.
 * The 2D profile uses (u = localZ [-len/2..+len/2], v = localY [-hgt/2..+hgt/2]), extruded along X.
 */
function buildProfileExtrusion(
  pointsZY: Array<[number, number]>,
  width: number,
  bevelSize = 3.2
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
    bevelSize: Math.min(bevelSize, 2.8),
    bevelSegments: 2,
    curveSegments: 6,
  });

  // ExtrudeGeometry builds shape in XY and extrudes along +Z.
  // Center along Z first, then rotateY(-PI/2) so shape X -> local +Z, shape Y -> local +Y, extrude Z -> local -X.
  geo.translate(0, 0, -extrudeDepth * 0.5);
  geo.rotateY(-Math.PI / 2);
  geo.computeVertexNormals();
  return geo;
}

function createContactShadowTexture(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 10, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(3, 8, 16, 0.72)');
  g.addColorStop(0.58, 'rgba(3, 8, 16, 0.36)');
  g.addColorStop(1, 'rgba(3, 8, 16, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  return tex;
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
  private boostLight!: THREE.PointLight;
  private brakeLightMat!: THREE.MeshStandardMaterial;
  private ballArrowGroup = new THREE.Group();
  private contactShadow!: THREE.Mesh;

  // Exposed local exhaust tips & rear wheel world anchors for VFXManager
  public exhaustLocalLeft = new THREE.Vector3(-12, 14, 52);
  public exhaustLocalRight = new THREE.Vector3(12, 14, 52);
  public readonly exhaustWorldLeft = new THREE.Vector3();
  public readonly exhaustWorldRight = new THREE.Vector3();
  public readonly rearWheelWorldLeft = new THREE.Vector3();
  public readonly rearWheelWorldRight = new THREE.Vector3();

  // Debug raycast lines & contact points
  private rayLines: THREE.Line[] = [];
  private contactDots: THREE.Mesh[] = [];
  private comDot!: THREE.Mesh;

  private currentBodyIndex = -1;
  private currentPaintIndex = 0;
  private wheelSpinAngle = 0;

  private tmpMat4 = new THREE.Matrix4();
  private tmpPos = new THREE.Vector3();
  private tmpBallPos = new THREE.Vector3();
  private tmpContact = new THREE.Vector3();
  private tmpHard = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.group.add(this.bodyMeshGroup);
    this.buildBoostFlames();
    this.buildBallArrow();
    this.buildContactShadow(scene);
    this.buildDebugHelpers();
    this.rebuildBody(0);
    scene.add(this.group);
    scene.add(this.debugGroup);
  }

  private buildBoostFlames(): void {
    const outerGeo = new THREE.ConeGeometry(9.5, 62, 10);
    outerGeo.rotateX(Math.PI / 2);
    outerGeo.translate(0, 0, 31);

    const innerGeo = new THREE.ConeGeometry(5.2, 42, 8);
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

    this.boostLight = new THREE.PointLight(0xff8c1a, 0, 420, 1.4);
    this.group.add(this.boostLight);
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
    const geo = new THREE.PlaneGeometry(118, 152);
    geo.rotateX(-Math.PI / 2);
    const mat = new THREE.MeshBasicMaterial({
      map: createContactShadowTexture(),
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.contactShadow = new THREE.Mesh(geo, mat);
    this.contactShadow.renderOrder = 1;
    scene.add(this.contactShadow);
  }

  private buildDebugHelpers(): void {
    this.debugGroup.visible = false;

    const comGeo = new THREE.SphereGeometry(6, 10, 10);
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

    while (this.bodyMeshGroup.children.length > 0) {
      this.bodyMeshGroup.remove(this.bodyMeshGroup.children[0]);
    }
    this.wheelMeshes = [];
    this.wheelSpins = [];
    this.suspensionArms = [];

    const spec: CarBodySpec = CAR_BODIES[bodyIndex] ?? CAR_BODIES[0];
    const paint: CarPaintPreset = CAR_PAINT_PRESETS[this.currentPaintIndex] ?? CAR_PAINT_PRESETS[0];

    // RocketSim hitboxSize = [length(X_rl), width(Y_rl), height(Z_rl)]
    // Three.js local car axes: +X = Right, +Y = Up, -Z = Forward (+Z = Rear)
    const [len, wid, hgt] = spec.hitboxSize;
    const [ox, oy, oz] = spec.hitboxOffset;
    const c = new THREE.Vector3(oy, oz, -ox);
    const halfL = len * 0.5;
    const halfH = hgt * 0.5;

    // Glossy Automotive Clearcoat Materials (shine brightly with PMREM stadium environment!)
    const paintMat = new THREE.MeshPhysicalMaterial({
      color: paint.primary,
      roughness: 0.22,
      metalness: 0.58,
      clearcoat: 1.0,
      clearcoatRoughness: 0.1,
      reflectivity: 0.95,
    });
    const secondaryMat = new THREE.MeshPhysicalMaterial({
      color: paint.secondary,
      roughness: 0.38,
      metalness: 0.45,
      clearcoat: 0.45,
    });
    const carbonMat = new THREE.MeshStandardMaterial({
      color: 0x111827,
      roughness: 0.52,
      metalness: 0.48,
    });
    const chromeMat = new THREE.MeshStandardMaterial({
      color: 0xe2e8f0,
      roughness: 0.16,
      metalness: 0.92,
    });
    const glassMat = new THREE.MeshPhysicalMaterial({
      color: 0x091322,
      emissive: paint.accent,
      emissiveIntensity: 0.16,
      roughness: 0.06,
      metalness: 0.2,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
    });
    const accentGlowMat = new THREE.MeshStandardMaterial({
      color: paint.accent,
      emissive: paint.accent,
      emissiveIntensity: 1.25,
      roughness: 0.2,
    });
    const headlightMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xe0f2fe,
      emissiveIntensity: 2.2,
      roughness: 0.1,
    });
    this.brakeLightMat = new THREE.MeshStandardMaterial({
      color: 0xdc2626,
      emissive: 0xef4444,
      emissiveIntensity: 0.95,
      roughness: 0.2,
    });

    // 1. Sculpted silhouette profile per hitbox (strictly aligned 1:1 to Bullet hitbox bounds!)
    const chassisGroup = new THREE.Group();
    chassisGroup.position.copy(c);

    let profile: Array<[number, number]>;
    let bodyWidth = wid * 0.72;
    let cabinWidth = wid * 0.54;
    let spoilerY = halfH + 3;
    let spoilerZ = halfL - 10;
    let spoilerW = wid * 0.84;
    let exhaustSpacing = 12;

    if (bodyIndex === 0) {
      // OCTANE: Iconic tapered rally buggy nose, sloped canopy, raised rear turbo deck, high dual-strut wing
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
      // DOMINUS: Sleek long muscle coupe, aggressive flat hood, fastback greenhouse, wide lip spoiler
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
      // PLANK (Batmobile): Razor-low stealth wedge, cockpit bubble, twin tail fins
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
      // BREAKOUT: Sharp futuristic wedge supercar with long pointed front splitter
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
      // HYBRID: Balanced widebody rally / JDM GT coupe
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
      // MERC: Bold armored cargo van with high flat cab & roof rack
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

    const mainHull = new THREE.Mesh(buildProfileExtrusion(profile, bodyWidth, 3.0), paintMat);
    mainHull.castShadow = true;
    mainHull.receiveShadow = true;
    chassisGroup.add(mainHull);

    // Sidebody fenders / skirts to give unmistakable wide stance & wheel-well contours
    const sidePodW = (wid * 0.92 - bodyWidth) * 0.5;
    if (sidePodW > 2.5) {
      const podLen = bodyIndex === 0 ? len * 0.58 : len * 0.72;
      const podH = hgt * 0.34;
      const podGeo = new THREE.BoxGeometry(sidePodW, podH, podLen);
      for (const side of [-1, 1]) {
        const pod = new THREE.Mesh(podGeo, bodyIndex === 0 ? secondaryMat : paintMat);
        pod.position.set(
          side * (bodyWidth * 0.5 + sidePodW * 0.42),
          -halfH + podH * 0.55 + 1.5,
          bodyIndex === 0 ? 4 : 0
        );
        pod.castShadow = true;
        chassisGroup.add(pod);

        // Glowing racing accent pinstripe along lower side skirts
        const stripe = new THREE.Mesh(new THREE.BoxGeometry(2.2, 2.6, podLen * 0.86), accentGlowMat);
        stripe.position.set(
          side * (bodyWidth * 0.5 + sidePodW * 0.9),
          -halfH + podH * 0.45 + 1.5,
          bodyIndex === 0 ? 4 : 0
        );
        chassisGroup.add(stripe);
      }
    }

    // Center dark chassis undertray & front splitter
    const undertray = new THREE.Mesh(new THREE.BoxGeometry(wid * 0.72, 4.5, len * 0.96), carbonMat);
    undertray.position.set(0, -halfH + 2.25, 0);
    chassisGroup.add(undertray);

    // Racing center hood & roof-to-tail stripe (contrasting metallic accent)
    const hoodStripeLen = bodyIndex === 5 ? len * 0.24 : len * 0.44;
    const hoodStripe = new THREE.Mesh(
      new THREE.BoxGeometry(bodyWidth * 0.24, 1.4, hoodStripeLen),
      secondaryMat
    );
    hoodStripe.position.set(0, -halfH + (bodyIndex === 5 ? 25.5 : 16.5), -halfL + hoodStripeLen * 0.5 + 4);
    chassisGroup.add(hoodStripe);

    // Sloped smoked-glass windshield & side greenhouse canopy
    const glassZ = bodyIndex === 5 ? -halfL + 23 : -halfL + len * 0.41;
    const glassH = hgt * 0.34;
    const glassLen = bodyIndex === 5 ? 16 : len * 0.26;
    const windshield = new THREE.Mesh(new THREE.BoxGeometry(cabinWidth * 0.96, glassH, glassLen), glassMat);
    windshield.position.set(0, halfH - glassH * 0.56, glassZ);
    windshield.rotation.x = bodyIndex === 5 ? 0.32 : 0.48;
    chassisGroup.add(windshield);

    // Side canopy glass panels
    const sideGlass = new THREE.Mesh(
      new THREE.BoxGeometry(cabinWidth * 1.03, glassH * 0.75, bodyIndex === 5 ? len * 0.48 : len * 0.32),
      glassMat
    );
    sideGlass.position.set(0, halfH - glassH * 0.56, bodyIndex === 5 ? 4 : 6);
    chassisGroup.add(sideGlass);

    // Rear smoked fastback window / engine louver panel (adds depth from behind-car hero camera!)
    const rearWindow = new THREE.Mesh(
      new THREE.BoxGeometry(cabinWidth * 0.88, glassH * 0.52, bodyIndex === 5 ? 6 : 16),
      glassMat
    );
    rearWindow.position.set(0, halfH - glassH * 0.46, bodyIndex === 5 ? halfL - 5 : halfL * 0.44);
    rearWindow.rotation.x = bodyIndex === 5 ? 0.08 : -0.45;
    chassisGroup.add(rearWindow);

    // Body-specific iconic details
    if (bodyIndex === 0) {
      // Octane exposed chrome rear engine block, turbo intake & twin rear fender accents
      const engineBlock = new THREE.Mesh(new THREE.BoxGeometry(22, 11, 24), chromeMat);
      engineBlock.position.set(0, halfH - 9, halfL - 22);
      chassisGroup.add(engineBlock);
      const intake = new THREE.Mesh(new THREE.CylinderGeometry(5, 6, 16, 10), secondaryMat);
      intake.rotation.x = Math.PI / 2;
      intake.position.set(0, halfH - 3, halfL - 22);
      chassisGroup.add(intake);
      // Twin metallic rear roll-bars framing the turbo deck
      for (const side of [-1, 1]) {
        const bar = new THREE.Mesh(new THREE.CylinderGeometry(2.0, 2.0, 28, 8), chromeMat);
        bar.rotation.x = 0.65;
        bar.position.set(side * 15, halfH - 6, halfL - 20);
        chassisGroup.add(bar);
      }
    } else if (bodyIndex === 1) {
      // Dominus iconic supercharger hood scoop
      const blower = new THREE.Mesh(new THREE.BoxGeometry(20, 8, 22), chromeMat);
      blower.position.set(0, -halfH + 19, -halfL + 28);
      const blowerMouth = new THREE.Mesh(new THREE.BoxGeometry(16, 4, 3), accentGlowMat);
      blowerMouth.position.set(0, -halfH + 20, -halfL + 17);
      chassisGroup.add(blower, blowerMouth);
    } else if (bodyIndex === 2) {
      // Plank twin Batmobile angled tail fins
      const finGeo = new THREE.BoxGeometry(3.2, 16, 36);
      for (const side of [-1, 1]) {
        const fin = new THREE.Mesh(finGeo, secondaryMat);
        fin.position.set(side * (wid * 0.39), halfH - 3, halfL - 20);
        fin.rotation.z = side * -0.22;
        chassisGroup.add(fin);
      }
    } else if (bodyIndex === 5) {
      // Merc roof floodlight bar
      const bar = new THREE.Mesh(new THREE.BoxGeometry(wid * 0.62, 4.5, 6), carbonMat);
      bar.position.set(0, halfH + 2.5, -halfL + 34);
      const barGlow = new THREE.Mesh(new THREE.BoxGeometry(wid * 0.54, 2.6, 2), headlightMat);
      barGlow.position.set(0, halfH + 2.5, -halfL + 30.8);
      chassisGroup.add(bar, barGlow);
    }

    // Crisp front bumper LED headlights (exact front hitbox face!)
    const hlW = Math.min(18, bodyWidth * 0.26);
    const hlGeo = new THREE.BoxGeometry(hlW, 4.5, 3);
    const hlSpread = bodyWidth * 0.34;
    for (const side of [-1, 1]) {
      const hl = new THREE.Mesh(hlGeo, headlightMat);
      hl.position.set(side * hlSpread, -halfH + 9.5, -halfL + 1.2);
      chassisGroup.add(hl);
    }

    // Front grille accent bar
    const grille = new THREE.Mesh(new THREE.BoxGeometry(hlSpread * 1.4, 3.2, 2.4), carbonMat);
    grille.position.set(0, -halfH + 6.5, -halfL + 0.8);
    chassisGroup.add(grille);

    // Sculpted rear bumper diffuser + recessed taillight fascia (clearly visible from behind-car camera!)
    const rearFasciaW = bodyWidth * 0.94;
    const rearDiffuser = new THREE.Mesh(new THREE.BoxGeometry(rearFasciaW, 8.5, 6.5), carbonMat);
    rearDiffuser.position.set(0, -halfH + 6.2, halfL - 2.6);
    chassisGroup.add(rearDiffuser);

    // Twin vertical aerodynamic rear diffuser strakes
    const strakeGeo = new THREE.BoxGeometry(2.0, 6.5, 4.0);
    for (const sx of [-rearFasciaW * 0.34, 0, rearFasciaW * 0.34]) {
      const strake = new THREE.Mesh(strakeGeo, secondaryMat);
      strake.position.set(sx, -halfH + 5.2, halfL + 0.4);
      chassisGroup.add(strake);
    }

    // Dark recessed upper taillight bezel strip across rear transom
    const tlY = bodyIndex === 0 ? -halfH + 17.2 : -halfH + 13.8;
    const tlZ = bodyIndex === 0 ? halfL - 3.6 : halfL - 0.6;
    const bezel = new THREE.Mesh(new THREE.BoxGeometry(rearFasciaW * 0.96, 6.2, 4.2), carbonMat);
    bezel.position.set(0, tlY, tlZ - 0.6);
    chassisGroup.add(bezel);

    // Crisp glowing LED rear taillights mounted proudly on the bezel (brighten when braking!)
    const tlW = Math.min(16, rearFasciaW * 0.28);
    const tlGeo = new THREE.BoxGeometry(tlW, 3.6, 2.6);
    const tlSpread = rearFasciaW * 0.31;
    for (const side of [-1, 1]) {
      const tl = new THREE.Mesh(tlGeo, this.brakeLightMat);
      tl.position.set(side * tlSpread, tlY, tlZ + 1.0);
      chassisGroup.add(tl);
    }
    // Center subtle accent badge between taillights
    const rearBadge = new THREE.Mesh(new THREE.BoxGeometry(6.5, 2.2, 1.8), accentGlowMat);
    rearBadge.position.set(0, tlY, tlZ + 0.9);
    chassisGroup.add(rearBadge);

    // Sculpted rear spoiler wing + dual struts + side endplates (skipped for Plank which has twin fins)
    if (bodyIndex !== 2) {
      const wingBlade = new THREE.Mesh(new THREE.BoxGeometry(spoilerW, 3.2, 13), secondaryMat);
      wingBlade.position.set(0, spoilerY, spoilerZ);
      wingBlade.rotation.x = 0.14;
      wingBlade.castShadow = true;
      chassisGroup.add(wingBlade);

      // Wing accent trailing edge
      const wingEdge = new THREE.Mesh(new THREE.BoxGeometry(spoilerW * 0.96, 1.4, 2.2), accentGlowMat);
      wingEdge.position.set(0, spoilerY + 1.1, spoilerZ + 6);
      chassisGroup.add(wingEdge);

      // Wing endplates
      const endplateGeo = new THREE.BoxGeometry(2.4, 9.5, 15);
      for (const side of [-1, 1]) {
        const ep = new THREE.Mesh(endplateGeo, paintMat);
        ep.position.set(side * (spoilerW * 0.5), spoilerY - 0.5, spoilerZ);
        chassisGroup.add(ep);
      }

      // Wing struts
      const strutH = Math.max(6, spoilerY - (halfH - 9));
      const strutGeo = new THREE.BoxGeometry(3.2, strutH, 6);
      for (const side of [-1, 1]) {
        const strut = new THREE.Mesh(strutGeo, carbonMat);
        strut.position.set(side * (spoilerW * 0.28), spoilerY - strutH * 0.5, spoilerZ - 1);
        chassisGroup.add(strut);
      }
    }

    // Dual recessed chrome rocket exhaust pipes with dark metallic nozzles & glowing inner pilot rings
    const pipeGeo = new THREE.CylinderGeometry(5.6, 6.6, 14, 14);
    pipeGeo.rotateX(Math.PI / 2);
    const nozzleCavityGeo = new THREE.CylinderGeometry(4.3, 4.3, 3, 12);
    nozzleCavityGeo.rotateX(Math.PI / 2);
    const pilotRingGeo = new THREE.TorusGeometry(3.6, 0.75, 8, 16);
    const cavityMat = new THREE.MeshStandardMaterial({ color: 0x0b0f17, roughness: 0.7, metalness: 0.6 });
    const pilotMat = new THREE.MeshBasicMaterial({ color: 0xff8c1a });

    const exhaustY = -halfH + 8.6;
    const exhaustZ = halfL + 1.6;
    for (const side of [-1, 1]) {
      const pipe = new THREE.Mesh(pipeGeo, chromeMat);
      pipe.position.set(side * exhaustSpacing, exhaustY, exhaustZ - 4.5);
      const cavity = new THREE.Mesh(nozzleCavityGeo, cavityMat);
      cavity.position.set(side * exhaustSpacing, exhaustY, exhaustZ + 1.4);
      const ring = new THREE.Mesh(pilotRingGeo, pilotMat);
      ring.position.set(side * exhaustSpacing, exhaustY, exhaustZ + 2.6);
      chassisGroup.add(pipe, cavity, ring);
    }

    this.bodyMeshGroup.add(chassisGroup);

    // Set exact exhaust tip positions in car-root local space for boost flames & particle emitters
    this.exhaustLocalLeft.set(c.x - exhaustSpacing, c.y + exhaustY, c.z + exhaustZ + 3);
    this.exhaustLocalRight.set(c.x + exhaustSpacing, c.y + exhaustY, c.z + exhaustZ + 3);
    this.boostFlameL.position.copy(this.exhaustLocalLeft);
    this.boostFlameR.position.copy(this.exhaustLocalRight);
    this.boostLight.position.set(c.x, c.y + exhaustY + 8, c.z + exhaustZ + 36);

    // 2. Exact Bullet Hitbox Wireframe (1:1 match to btBoxShape!)
    const boxGeo = new THREE.BoxGeometry(wid, hgt, len);
    const edges = new THREE.EdgesGeometry(boxGeo);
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

    // 3. Detailed 4 Wheels (treaded rubber + deep-dish metallic rims + 5 spokes + glowing ring + brake caliper)
    const tireMat = new THREE.MeshStandardMaterial({ color: 0x0f131b, roughness: 0.88, metalness: 0.08 });
    const rimMat = new THREE.MeshStandardMaterial({ color: paint.rim, roughness: 0.2, metalness: 0.88 });
    const hubMat = new THREE.MeshStandardMaterial({
      color: paint.accent,
      emissive: paint.accent,
      emissiveIntensity: 0.65,
      roughness: 0.25,
      metalness: 0.5,
    });
    const armMat = new THREE.MeshStandardMaterial({ color: 0x334155, roughness: 0.45, metalness: 0.75 });

    for (let i = 0; i < 4; i++) {
      const isFront = i < 2;
      const isLeft = i % 2 === 1;
      const rad = isFront ? spec.frontWheelRadius : spec.backWheelRadius;
      const wheelW = isFront ? 13.5 : 16.5;

      const steerGroup = new THREE.Group();
      const spinGroup = new THREE.Group();

      // Main sculpted tire cylinder + bevel sidewalls
      const tireGeo = new THREE.CylinderGeometry(rad, rad, wheelW, 20);
      tireGeo.rotateZ(Math.PI / 2);
      const tire = new THREE.Mesh(tireGeo, tireMat);
      tire.castShadow = true;
      spinGroup.add(tire);

      // Metallic rim barrel
      const rimBarrelGeo = new THREE.CylinderGeometry(rad * 0.66, rad * 0.66, wheelW + 0.6, 16);
      rimBarrelGeo.rotateZ(Math.PI / 2);
      const rimBarrel = new THREE.Mesh(rimBarrelGeo, rimMat);
      spinGroup.add(rimBarrel);

      // Recessed dark wheel well face
      const dishGeo = new THREE.CylinderGeometry(rad * 0.56, rad * 0.56, wheelW + 1.0, 14);
      dishGeo.rotateZ(Math.PI / 2);
      const dish = new THREE.Mesh(dishGeo, carbonMat);
      spinGroup.add(dish);

      // 5 crisp metallic spokes (make wheel rotation super readable!)
      const spokeGeo = new THREE.BoxGeometry(wheelW + 1.5, rad * 1.16, 2.6);
      for (let s = 0; s < 5; s++) {
        const spoke = new THREE.Mesh(spokeGeo, rimMat);
        spoke.rotation.x = (s * Math.PI) / 5;
        spinGroup.add(spoke);
      }

      // Glowing center hub nut
      const hubGeo = new THREE.CylinderGeometry(rad * 0.22, rad * 0.22, wheelW + 2.0, 10);
      hubGeo.rotateZ(Math.PI / 2);
      const hub = new THREE.Mesh(hubGeo, hubMat);
      spinGroup.add(hub);

      steerGroup.add(spinGroup);

      const offset = isFront ? spec.frontWheelOffset : spec.backWheelOffset;
      const localX = isLeft ? -offset[1] : offset[1];
      const localY = offset[2] - 20;
      const localZ = -offset[0];
      steerGroup.position.set(localX, localY, localZ);
      this.bodyMeshGroup.add(steerGroup);
      this.wheelMeshes.push(steerGroup);
      this.wheelSpins.push(spinGroup);

      // Visible suspension strut arm linking chassis to wheel hub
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

    // Update world-space exhaust tips & rear wheel anchors for VFXManager
    this.exhaustWorldLeft.copy(this.exhaustLocalLeft).applyQuaternion(this.group.quaternion).add(this.tmpPos);
    this.exhaustWorldRight.copy(this.exhaustLocalRight).applyQuaternion(this.group.quaternion).add(this.tmpPos);

    // Animate 4 wheels using exact live Bullet suspension lengths & steer angles!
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

      // Negate steerAngle because local +Y turns -Z toward -X (left), while +steerAngle is right
      wMesh.rotation.y = isFront ? -wState.steerAngle : 0;
      wSpin.rotation.x = -this.wheelSpinAngle;

      if (arm) {
        arm.position.set(localX * 0.5, (offset[2] - 8 + localY) * 0.5, localZ);
        arm.rotation.z = Math.atan2(localY - (offset[2] - 8), localX);
      }

      // Track rear wheel world positions for supersonic trails (i=2 Back Right, i=3 Back Left)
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
      this.brakeLightMat.emissiveIntensity = braking ? 3.2 : 0.85;
    }

    // Dual boost flames & warm thruster glow
    this.boostFlameL.visible = state.isBoosting;
    this.boostFlameR.visible = state.isBoosting;
    if (state.isBoosting) {
      const pL = 0.85 + Math.random() * 0.36;
      const pR = 0.85 + Math.random() * 0.36;
      this.boostFlameL.scale.set(pL, pL, 0.85 + Math.random() * 0.55);
      this.boostFlameR.scale.set(pR, pR, 0.85 + Math.random() * 0.55);
      this.boostLight.intensity = 3.8 + Math.random() * 1.4;
    } else {
      this.boostLight.intensity = 0;
    }

    // Grounded soft contact shadow directly under car when near turf
    const heightAboveFloor = Math.max(0, state.carPosRL[2] - 17);
    const shadowAlpha = Math.max(0, 0.72 * (1 - heightAboveFloor / 320));
    this.contactShadow.visible = shadowAlpha > 0.03;
    if (this.contactShadow.visible) {
      this.contactShadow.position.set(this.tmpPos.x, 1.8, this.tmpPos.z);
      const yaw = Math.atan2(-state.carFwdRL[0], -state.carFwdRL[1]);
      this.contactShadow.rotation.y = yaw;
      const spread = 1 + heightAboveFloor / 260;
      this.contactShadow.scale.set(spread, 1, spread);
      (this.contactShadow.material as THREE.MeshBasicMaterial).opacity = shadowAlpha;
    }

    // Ball-Cam directional indicator arrow (shown in Car Cam, pointing toward the ball)
    this.ballArrowGroup.visible = !ballCam;
    if (!ballCam) {
      rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpBallPos);
      const localBall = this.tmpBallPos.clone().sub(this.tmpPos);
      localBall.applyQuaternion(this.group.quaternion.clone().invert());
      const yaw = Math.atan2(-localBall.x, -localBall.z);
      this.ballArrowGroup.position.set(0, 64, 0);
      this.ballArrowGroup.rotation.set(0, yaw, 0);
    }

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

      const hbMat = this.hitboxWireframe.material as THREE.LineBasicMaterial;
      hbMat.color.setHex(state.hasFlipReset ? 0x22c55e : state.isFlipping ? 0xf59e0b : 0x38bdf8);
    }
  }
}
