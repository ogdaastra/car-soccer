import * as THREE from 'three';
import { ArenaGeometryData, BoostPadSnapshot, rlPosToThree } from '../physics/simClient';
import { RL_CONST } from '../physics/constants';

interface PadVisual {
  group: THREE.Group;
  orb: THREE.Mesh;
  ring: THREE.Mesh;
  isBig: boolean;
}

function createPitchTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = 1280;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Crisp mowed esports stadium turf stripes (bright, high contrast against ball & car)
  const stripeCount = 16;
  const stripeH = h / stripeCount;
  for (let i = 0; i < stripeCount; i++) {
    ctx.fillStyle = i % 2 === 0 ? '#1f543d' : '#256147';
    ctx.fillRect(0, i * stripeH, w, stripeH + 1);
  }

  // Subtle turf grain
  ctx.fillStyle = 'rgba(255,255,255,0.018)';
  for (let i = 0; i < 6000; i++) {
    const x = (i * 1973) % w;
    const y = (i * 3571) % h;
    ctx.fillRect(x, y, 2, 2);
  }

  // Team endzone color wash (Orange at top -Z / +Y_rl, Blue at bottom +Z / -Y_rl)
  const orangeGrad = ctx.createLinearGradient(0, 0, 0, h * 0.24);
  orangeGrad.addColorStop(0, 'rgba(249, 115, 22, 0.26)');
  orangeGrad.addColorStop(1, 'rgba(249, 115, 22, 0)');
  ctx.fillStyle = orangeGrad;
  ctx.fillRect(0, 0, w, h * 0.24);

  const blueGrad = ctx.createLinearGradient(0, h, 0, h * 0.76);
  blueGrad.addColorStop(0, 'rgba(56, 189, 248, 0.26)');
  blueGrad.addColorStop(1, 'rgba(56, 189, 248, 0)');
  ctx.fillStyle = blueGrad;
  ctx.fillRect(0, h * 0.76, w, h * 0.24);

  // Crisp regulation field markings
  ctx.strokeStyle = 'rgba(240, 253, 244, 0.78)';
  ctx.lineWidth = 6;

  // Outer perimeter line
  const padX = (256 / 8192) * w;
  const padY = (160 / 10240) * h;
  ctx.strokeRect(padX, padY, w - padX * 2, h - padY * 2);

  // Midfield line
  ctx.beginPath();
  ctx.moveTo(padX, h / 2);
  ctx.lineTo(w - padX, h / 2);
  ctx.stroke();

  // Center circle (radius 1024 UU)
  const centerR = (1024 / 8192) * w;
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, centerR, 0, Math.PI * 2);
  ctx.stroke();

  // Center dot
  ctx.fillStyle = 'rgba(240, 253, 244, 0.9)';
  ctx.beginPath();
  ctx.arc(w / 2, h / 2, 10, 0, Math.PI * 2);
  ctx.fill();

  // Penalty boxes (Orange top, Blue bottom)
  const boxW = (3200 / 8192) * w;
  const boxH = (1280 / 10240) * h;
  const innerW = (1792 / 8192) * w;
  const innerH = (560 / 10240) * h;

  ctx.strokeRect((w - boxW) / 2, 0, boxW, boxH);
  ctx.strokeRect((w - innerW) / 2, 0, innerW, innerH);
  ctx.strokeRect((w - boxW) / 2, h - boxH, boxW, boxH);
  ctx.strokeRect((w - innerW) / 2, h - innerH, innerW, innerH);

  // Goal lines highlighted in team accents
  ctx.strokeStyle = '#fb923c';
  ctx.lineWidth = 10;
  ctx.beginPath();
  ctx.moveTo((w - innerW) / 2, 3);
  ctx.lineTo((w + innerW) / 2, 3);
  ctx.stroke();

  ctx.strokeStyle = '#38bdf8';
  ctx.beginPath();
  ctx.moveTo((w - innerW) / 2, h - 3);
  ctx.lineTo((w + innerW) / 2, h - 3);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.flipY = false;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function createWallGridTexture(): THREE.CanvasTexture {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;

  // Clean bright stadium glass-panel slate so every corner curve, wall & backboard reads crisply
  ctx.fillStyle = '#1b2b42';
  ctx.fillRect(0, 0, size, size);

  // Subtle recessed panel shading
  ctx.fillStyle = 'rgba(255, 255, 255, 0.03)';
  ctx.fillRect(4, 4, size - 8, size - 8);

  // Minor grid
  ctx.strokeStyle = 'rgba(148, 184, 218, 0.24)';
  ctx.lineWidth = 2;
  const step = 64;
  for (let x = 0; x <= size; x += step) {
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, size);
    ctx.stroke();
  }
  for (let y = 0; y <= size; y += step) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(size, y);
    ctx.stroke();
  }

  // Major structural frame border
  ctx.strokeStyle = 'rgba(186, 214, 240, 0.44)';
  ctx.lineWidth = 4;
  ctx.strokeRect(2, 2, size - 4, size - 4);

  // Diagonal architectural brace
  ctx.strokeStyle = 'rgba(148, 184, 218, 0.1)';
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(size, size);
  ctx.moveTo(size, 0);
  ctx.lineTo(0, size);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.wrapS = THREE.RepeatWrapping;
  tex.wrapT = THREE.RepeatWrapping;
  tex.anisotropy = 8;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class ArenaRenderer {
  public readonly group = new THREE.Group();
  private padVisuals: PadVisual[] = [];
  private wireframeOverlay: THREE.LineSegments | null = null;
  private pulseTime = 0;

  constructor(geomData: ArenaGeometryData) {
    this.buildExactArenaMeshes(geomData);
    this.buildGoalFrames();
    this.buildBoostPads();
  }

  private buildExactArenaMeshes(geomData: ArenaGeometryData): void {
    const { verticesUU, indices, surfaceTags } = geomData;
    const triCount = indices.length / 3;

    // Split triangles by surface tag so floor, walls/ramps, ceiling, blue goal, and orange goal
    // each get crisp, readable materials while sharing the EXACT physics collision vertices!
    const buckets: Record<number, number[]> = { 0: [], 1: [], 2: [], 3: [], 4: [] };
    for (let t = 0; t < triCount; t++) {
      const tag = surfaceTags[t] ?? 1;
      const arr = buckets[tag] ?? buckets[1];
      // Swap (i1, i2) because M = diag(-1, 1, -1)*swapYZ has det = -1 (reverses winding)
      arr.push(indices[t * 3 + 0], indices[t * 3 + 2], indices[t * 3 + 1]);
    }

    const vertCount = verticesUU.length / 3;
    const posThree = new Float32Array(verticesUU.length);
    const floorUvs = new Float32Array(vertCount * 2);
    const wallUvs = new Float32Array(vertCount * 2);

    const tmp = new THREE.Vector3();
    for (let i = 0; i < vertCount; i++) {
      rlPosToThree(verticesUU[i * 3 + 0], verticesUU[i * 3 + 1], verticesUU[i * 3 + 2], tmp);
      posThree[i * 3 + 0] = tmp.x;
      posThree[i * 3 + 1] = tmp.y;
      posThree[i * 3 + 2] = tmp.z;

      // Floor UV maps X [-4096..4096] -> [0..1], Z [-5120..5120] -> [0..1]
      floorUvs[i * 2 + 0] = (tmp.x + RL_CONST.ARENA_EXTENT_X) / (RL_CONST.ARENA_EXTENT_X * 2);
      floorUvs[i * 2 + 1] = (tmp.z + RL_CONST.ARENA_EXTENT_Y) / (RL_CONST.ARENA_EXTENT_Y * 2);

      // Wall/ramp UV tiles every 512 UU cleanly around perimeter & height
      wallUvs[i * 2 + 0] = (tmp.x + tmp.z) / 512;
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

    const pitchMat = new THREE.MeshStandardMaterial({
      map: createPitchTexture(),
      roughness: 0.82,
      metalness: 0.04,
    });

    const wallTex = createWallGridTexture();
    const wallMat = new THREE.MeshStandardMaterial({
      map: wallTex,
      emissive: 0x1a2c44,
      emissiveMap: wallTex,
      emissiveIntensity: 0.85,
      roughness: 0.52,
      metalness: 0.16,
      color: 0xe2e8f0,
    });

    const ceilingMat = new THREE.MeshStandardMaterial({
      map: wallTex,
      emissive: 0x162438,
      emissiveMap: wallTex,
      emissiveIntensity: 0.55,
      roughness: 0.65,
      metalness: 0.1,
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.55,
    });

    const blueGoalMat = new THREE.MeshStandardMaterial({
      color: 0x0c3456,
      emissive: 0x0ea5e9,
      emissiveIntensity: 0.42,
      roughness: 0.4,
      metalness: 0.2,
    });

    const orangeGoalMat = new THREE.MeshStandardMaterial({
      color: 0x522106,
      emissive: 0xf97316,
      emissiveIntensity: 0.42,
      roughness: 0.4,
      metalness: 0.2,
    });

    makeMesh(0, pitchMat, true, true);
    makeMesh(1, wallMat, false, true);
    makeMesh(2, ceilingMat, false, false);
    makeMesh(3, blueGoalMat, false, false);
    makeMesh(4, orangeGoalMat, false, false);

    // Subtle ramp contour lines (wall collision wireframe toggleable in Debug mode)
    const fullGeo = new THREE.BufferGeometry();
    fullGeo.setAttribute('position', new THREE.BufferAttribute(posThree, 3));
    const wallIndices = [...buckets[1], ...buckets[3], ...buckets[4]];
    fullGeo.setIndex(wallIndices);
    const wireGeo = new THREE.WireframeGeometry(fullGeo);
    const wireMat = new THREE.LineBasicMaterial({
      color: 0x38bdf8,
      transparent: true,
      opacity: 0.42,
    });
    this.wireframeOverlay = new THREE.LineSegments(wireGeo, wireMat);
    this.wireframeOverlay.visible = false;
    this.group.add(this.wireframeOverlay);

    // Crisp architectural contour edges along the curved wall/ramp intersections for instant spatial depth
    const edgesGeo = new THREE.EdgesGeometry(fullGeo, 14);
    const edgesMat = new THREE.LineBasicMaterial({
      color: 0x94a3b8,
      transparent: true,
      opacity: 0.34,
    });
    this.group.add(new THREE.LineSegments(edgesGeo, edgesMat));
  }

  private buildGoalFrames(): void {
    const addGoalFrame = (zThree: number, colorHex: number) => {
      const mat = new THREE.MeshStandardMaterial({
        color: colorHex,
        emissive: colorHex,
        emissiveIntensity: 0.75,
        roughness: 0.25,
      });

      const postThick = 24;
      const halfW = RL_CONST.GOAL_HALF_WIDTH;
      const h = RL_CONST.GOAL_HEIGHT;

      const leftPost = new THREE.Mesh(new THREE.BoxGeometry(postThick, h, postThick), mat);
      leftPost.position.set(-halfW, h / 2, zThree);

      const rightPost = new THREE.Mesh(new THREE.BoxGeometry(postThick, h, postThick), mat);
      rightPost.position.set(halfW, h / 2, zThree);

      const crossbar = new THREE.Mesh(new THREE.BoxGeometry(halfW * 2 + postThick, postThick, postThick), mat);
      crossbar.position.set(0, h, zThree);

      this.group.add(leftPost, rightPost, crossbar);
    };

    // Blue goal is at y_rl = -5120 -> z_three = +5120
    addGoalFrame(RL_CONST.ARENA_EXTENT_Y, 0x38bdf8);
    // Orange goal is at y_rl = +5120 -> z_three = -5120
    addGoalFrame(-RL_CONST.ARENA_EXTENT_Y, 0xf97316);
  }

  private buildBoostPads(): void {
    const bigOrbGeo = new THREE.OctahedronGeometry(42, 1);
    const smallOrbGeo = new THREE.CylinderGeometry(24, 28, 12, 12);
    const bigRingGeo = new THREE.RingGeometry(46, 62, 24);
    const smallRingGeo = new THREE.RingGeometry(24, 34, 20);
    bigRingGeo.rotateX(-Math.PI / 2);
    smallRingGeo.rotateX(-Math.PI / 2);

    for (let i = 0; i < 34; i++) {
      const isBig = i < 6;
      const padGroup = new THREE.Group();

      const orbMat = new THREE.MeshStandardMaterial({
        color: 0xfbbf24,
        emissive: 0xf59e0b,
        emissiveIntensity: isBig ? 0.9 : 0.65,
        roughness: 0.2,
        metalness: 0.3,
      });
      const orb = new THREE.Mesh(isBig ? bigOrbGeo : smallOrbGeo, orbMat);
      orb.position.y = isBig ? 54 : 8;

      const ringMat = new THREE.MeshBasicMaterial({
        color: 0xf59e0b,
        side: THREE.DoubleSide,
        transparent: true,
        opacity: 0.6,
      });
      const ring = new THREE.Mesh(isBig ? bigRingGeo : smallRingGeo, ringMat);
      ring.position.y = 2;

      padGroup.add(ring, orb);
      this.group.add(padGroup);
      this.padVisuals.push({ group: padGroup, orb, ring, isBig });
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
      if (active && v.isBig) {
        v.orb.position.y = 56 + Math.sin(this.pulseTime * 3.5 + i) * 8;
        v.orb.rotation.y = this.pulseTime * 1.8 + i;
      }

      const ringMat = v.ring.material as THREE.MeshBasicMaterial;
      ringMat.opacity = active ? 0.65 : 0.16;
      ringMat.color.setHex(active ? 0xfbbf24 : 0x475569);
    }
  }
}
