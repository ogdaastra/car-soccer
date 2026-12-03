import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

/**
 * "Juggernaut": the RuofanGPT boss car (original design). Built for body index 7, whose RocketSim
 * config is the Octane with every length doubled (hitbox 241 x 173 x 77 UU, wheels r=25/30).
 *
 * Local three.js car space: +X right, +Y up, -Z forward; origin = the rigid body origin.
 * Wheel centres sit at z = -102.5 (front) / +67.5 (rear), x = +-51.8 / +-59, and ride between
 * y = -24 (suspension fully compressed) and y = -48 (fully extended). The body therefore:
 *   - has wheel arches cut through its full width around each wheel's highest position (+12 UU
 *     clearance), so tyres never intersect the bodywork whatever the suspension does;
 *   - keeps all chassis parts below the arches inside |x| < 18 (front) / 28 (rear), inside the
 *     wheels' inner faces even at full steering lock.
 */

export interface BossCarParts {
  group: THREE.Group;
  paintGeo: THREE.BufferGeometry;
  materials: THREE.Material[];
  geometries: THREE.BufferGeometry[];
  topperAnchor: THREE.Vector3;
  exhaustLeft: THREE.Vector3;
  exhaustRight: THREE.Vector3;
}

export const BOSS_FRONT_WHEEL_W = 34;
export const BOSS_BACK_WHEEL_W = 40;

const BODY_W = 156; // outer width incl. bevel
const BEVEL = 9;
const FRONT_ARCH = { z: -102.5, y: -24, r: 37 };
const REAR_ARCH = { z: 67.5, y: -24, r: 42 };
const BOTTOM_Y = 4;

function bodyProfile(): THREE.Shape {
  // side profile in (z, y); front of the car is -z
  const s = new THREE.Shape();
  const top: Array<[number, number]> = [
    [-148, BOTTOM_Y],
    [-152, 20],
    [-150, 42],
    [-122, 54],
    [-62, 64],
    [-44, 68],
    [-16, 100],
    [40, 102],
    [58, 84],
    [96, 80],
    [108, 70],
    [111, 32],
    [110, BOTTOM_Y],
  ];
  s.moveTo(top[0][0], top[0][1]);
  for (let i = 1; i < top.length; i++) s.lineTo(top[i][0], top[i][1]);
  // bottom edge back to the nose, arching over each wheel
  const archAngle = (a: { y: number; r: number }) => Math.atan2(BOTTOM_Y - a.y, Math.sqrt(a.r * a.r - (BOTTOM_Y - a.y) ** 2));
  const ra = archAngle(REAR_ARCH);
  s.lineTo(REAR_ARCH.z + Math.cos(ra) * REAR_ARCH.r, BOTTOM_Y);
  s.absarc(REAR_ARCH.z, REAR_ARCH.y, REAR_ARCH.r, ra, Math.PI - ra, false);
  const fa = archAngle(FRONT_ARCH);
  s.lineTo(FRONT_ARCH.z + Math.cos(fa) * FRONT_ARCH.r, BOTTOM_Y);
  s.absarc(FRONT_ARCH.z, FRONT_ARCH.y, FRONT_ARCH.r, fa, Math.PI - fa, false);
  s.lineTo(-148, BOTTOM_Y);
  return s;
}

/** Extrude a (z, y) profile across the car's width (centred on x = 0). */
function extrudeAcross(shape: THREE.Shape, width: number, bevel: number, segs = 6, curveSegments = 24): THREE.BufferGeometry {
  const depth = Math.max(0.5, width - bevel * 2);
  const g = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: bevel > 0,
    bevelThickness: bevel,
    bevelSize: bevel * 0.85,
    bevelSegments: segs,
    curveSegments,
  });
  // (sz, sy, d) -> (x = -d + depth/2, y = sy, z = sz)
  g.rotateY(-Math.PI / 2);
  g.translate(depth / 2, 0, 0);
  g.computeVertexNormals();
  return g;
}

function nameplateTexture(text: string, accent: string): THREE.CanvasTexture {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 192;
  const g = c.getContext('2d')!;
  g.clearRect(0, 0, c.width, c.height);
  g.font = '900 128px "Arial Black", Impact, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.lineWidth = 14;
  g.strokeStyle = 'rgba(2,6,23,0.95)';
  g.strokeText(text, 512, 100);
  g.fillStyle = accent;
  g.fillText(text, 512, 100);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  return t;
}

export function buildBossCar(opts: {
  paintMat: THREE.Material;
  trimMat: THREE.Material;
  envMap: THREE.Texture | null;
  accent: number;
  brakeMat: THREE.Material;
}): BossCarParts {
  const group = new THREE.Group();
  group.name = 'boss-juggernaut';
  const geometries: THREE.BufferGeometry[] = [];
  const env = opts.envMap;
  const carbon = new THREE.MeshStandardMaterial({ color: 0x15181f, roughness: 0.62, metalness: 0.25, envMap: env, envMapIntensity: 0.4 });
  const steel = new THREE.MeshStandardMaterial({ color: 0x3b4352, roughness: 0.34, metalness: 0.85, envMap: env, envMapIntensity: 0.9 });
  const chrome = new THREE.MeshStandardMaterial({ color: 0xe6edf5, roughness: 0.08, metalness: 1.0, envMap: env, envMapIntensity: 1.4 });
  const glass = new THREE.MeshPhysicalMaterial({ color: 0x0b1626, roughness: 0.05, metalness: 0.2, clearcoat: 1, clearcoatRoughness: 0.04, envMap: env, envMapIntensity: 1.6 });
  const lamp = new THREE.MeshBasicMaterial({ color: 0xf2f8ff });
  const accentGlow = new THREE.MeshBasicMaterial({ color: opts.accent });
  const amber = new THREE.MeshBasicMaterial({ color: 0xffa31a });
  const accentHex = '#' + new THREE.Color(opts.accent).getHexString();
  const plateMat = new THREE.MeshBasicMaterial({ map: nameplateTexture('RuofanGPT', accentHex), transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -4 });
  const materials: THREE.Material[] = [carbon, steel, chrome, glass, lamp, accentGlow, amber, plateMat];

  const buckets = new Map<THREE.Material, THREE.BufferGeometry[]>();
  const put = (mat: THREE.Material, g: THREE.BufferGeometry) => {
    if (g.index) {
      const ni = g.toNonIndexed();
      g.dispose();
      g = ni;
    }
    if (g.hasAttribute('uv')) g.deleteAttribute('uv');
    if (!g.hasAttribute('normal')) g.computeVertexNormals();
    let b = buckets.get(mat);
    if (!b) buckets.set(mat, (b = []));
    b.push(g);
  };
  const box = (mat: THREE.Material, w: number, h: number, d: number, x: number, y: number, z: number, rx = 0, ry = 0, rz = 0) => {
    const g = new THREE.BoxGeometry(w, h, d);
    g.rotateX(rx);
    g.rotateY(ry);
    g.rotateZ(rz);
    g.translate(x, y, z);
    put(mat, g);
  };
  const cyl = (mat: THREE.Material, rt: number, rb: number, h: number, segs: number, x: number, y: number, z: number, axis: 'x' | 'y' | 'z' = 'y', open = false) => {
    const g = new THREE.CylinderGeometry(rt, rb, h, segs, 1, open);
    if (axis === 'x') g.rotateZ(Math.PI / 2);
    if (axis === 'z') g.rotateX(Math.PI / 2);
    g.translate(x, y, z);
    put(mat, g);
  };
  const sphere = (mat: THREE.Material, r: number, x: number, y: number, z: number, ws = 10, hs = 8) => {
    const g = new THREE.SphereGeometry(r, ws, hs);
    g.translate(x, y, z);
    put(mat, g);
  };
  const halfW = BODY_W / 2;

  // ---------- Painted main body ----------
  const paintGeo = extrudeAcross(bodyProfile(), BODY_W, BEVEL, 6, 32);
  const bodyMesh = new THREE.Mesh(paintGeo, opts.paintMat);
  bodyMesh.castShadow = true;
  group.add(bodyMesh);

  // Hood bulge + scoop (painted trim)
  {
    const s = new THREE.Shape();
    s.moveTo(-124, 0);
    s.lineTo(-118, 7);
    s.lineTo(-70, 9);
    s.lineTo(-64, 0);
    const g = extrudeAcross(s, 64, 3, 3, 12);
    g.translate(0, 54.5, 0);
    // tilt to follow the hood slope (-122,54) -> (-62,64)
    const pos = g.getAttribute('position') as THREE.BufferAttribute;
    for (let i = 0; i < pos.count; i++) {
      const z = pos.getZ(i);
      pos.setY(i, pos.getY(i) + ((z + 122) / 60) * 10);
    }
    g.computeVertexNormals();
    put(opts.trimMat, g);
    // scoop intake mouth
    box(carbon, 40, 7, 3, 0, 62.5, -117.5);
    for (let i = -2; i <= 2; i++) box(chrome, 1.2, 6, 3.4, i * 7, 62.5, -117.3);
  }

  // ---------- Glass ----------
  {
    // windscreen: follows (-44,68)->(-16,100)
    const len = Math.hypot(28, 32);
    const g = new THREE.BoxGeometry(BODY_W - 26, len - 4, 1.4);
    g.rotateX(-Math.atan2(28, 32));
    g.translate(0, 84, -30.2 - 1.2);
    put(glass, g);
    // rear window: (40,102)->(58,84)
    const rl = Math.hypot(18, 18);
    const rg = new THREE.BoxGeometry(BODY_W - 34, rl - 5, 1.2);
    rg.rotateX(Math.atan2(18, 18));
    rg.translate(0, 93, 49.6 + 0.9);
    put(glass, rg);
    // side windows (both sides), inset from the cab outline
    const side = new THREE.Shape();
    side.moveTo(-36, 72);
    side.lineTo(-15, 96);
    side.lineTo(36, 98);
    side.lineTo(51, 82);
    side.lineTo(51, 72);
    side.closePath();
    for (const sx of [-1, 1]) {
      const sg = new THREE.ExtrudeGeometry(side, { depth: 1, bevelEnabled: false, curveSegments: 4 });
      sg.rotateY(sx > 0 ? Math.PI / 2 : -Math.PI / 2);
      sg.translate(sx * (halfW + 0.2), 0, 0);
      put(glass, sg);
      // B-pillar
      box(carbon, 1.6, 26, 5, sx * (halfW + 0.9), 84, 10);
    }
  }

  // ---------- Front: ram plough, grille, headlights ----------
  {
    // wedge plough across the nose
    const s = new THREE.Shape();
    s.moveTo(0, 0);
    s.lineTo(-22, 8);
    s.lineTo(-24, 30);
    s.lineTo(0, 46);
    const g = extrudeAcross(s, BODY_W + 6, 2.5, 3, 8);
    g.translate(0, 0, -149);
    put(steel, g);
    // chrome push-bar tubes
    for (const y of [16, 34]) cyl(chrome, 2.6, 2.6, BODY_W + 4, 20, 0, y, -174 + (y === 34 ? 2 : 0), 'x');
    for (let i = -3; i <= 3; i++) {
      const g2 = new THREE.CylinderGeometry(2.2, 2.2, 30, 14);
      g2.rotateX(0.35);
      g2.translate(i * 22, 26, -170);
      put(chrome, g2);
    }
    // grille + slats
    box(carbon, 92, 22, 2, 0, 33, -152.2);
    for (let i = -6; i <= 6; i++) box(chrome, 2, 20, 2.6, i * 6.8, 33, -152.6);
    // quad round headlights with chrome bezels
    for (const x of [-62, -48, 48, 62]) {
      cyl(chrome, 6.4, 6.4, 3, 28, x, 37, -151.6, 'z');
      cyl(lamp, 5, 5, 3.4, 28, x, 37, -152.1, 'z');
    }
    // amber marker lights on the ram corners
    for (const sx of [-1, 1]) box(amber, 8, 3, 2, sx * 70, 22, -171);
    // name plate on the front
    const plate = new THREE.Mesh(new THREE.PlaneGeometry(56, 10.5), plateMat);
    plate.position.set(0, 16, -153.5);
    plate.rotation.y = Math.PI;
    group.add(plate);
  }

  // ---------- Roof: LED light bar, rails ----------
  {
    box(carbon, 108, 7, 9, 0, 105, -10);
    for (let i = -4; i <= 4; i++) box(lamp, 9, 4.5, 2, i * 11.5, 105, -14.8);
    for (const sx of [-1, 1]) {
      box(steel, 3, 3, 52, sx * 60, 104.5, 14);
      cyl(steel, 1.6, 1.6, 6, 8, sx * 60, 102, -8);
      cyl(steel, 1.6, 1.6, 6, 8, sx * 60, 102, 36);
    }
    box(accentGlow, 3, 1.2, 46, 0, 102.8, 16);
  }

  // ---------- Sides: flares, steps, exhaust stacks, mirrors, rivets, name plates ----------
  {
    for (const sx of [-1, 1]) {
      // rubber fender flares hugging each arch on the outside
      for (const a of [FRONT_ARCH, REAR_ARCH]) {
        const startA = Math.atan2(BOTTOM_Y - a.y, Math.sqrt(a.r * a.r - (BOTTOM_Y - a.y) ** 2));
        const tor = new THREE.TorusGeometry(a.r + 3.5, 4.2, 10, 40, Math.PI - startA * 2);
        tor.rotateZ(startA);
        tor.scale(1, 1, 1.9);
        tor.rotateY(Math.PI / 2);
        tor.translate(sx * (halfW - 1), a.y, a.z);
        put(carbon, tor);
      }
      // running board between the arches
      box(steel, 10, 3, 92, sx * (halfW - 3), BOTTOM_Y + 1, -21);
      for (let k = 0; k < 6; k++) box(chrome, 9, 0.8, 4, sx * (halfW - 3), BOTTOM_Y + 2.9, -60 + k * 15.5);
      // twin vertical exhaust stacks behind the cab
      const ex = sx * (halfW - 10);
      cyl(chrome, 4.2, 4.6, 76, 24, ex, 92, 66);
      cyl(carbon, 5.2, 5.2, 6, 24, ex, 70, 66);
      cyl(carbon, 5.2, 5.2, 6, 24, ex, 104, 66);
      const cap = new THREE.CylinderGeometry(4.4, 4.4, 7, 24, 1, true);
      cap.rotateX(0.5);
      cap.translate(ex, 132, 67.5);
      put(steel, cap);
      // mirror on a stalk
      box(steel, 14, 2, 2, sx * (halfW + 6), 76, -40);
      box(carbon, 4, 10, 14, sx * (halfW + 13), 79, -40);
      box(glass, 0.8, 8, 11, sx * (halfW + 15.2), 79, -40);
      // door seams + handle
      box(carbon, 0.8, 34, 0.8, sx * (halfW + 0.15), 50, -40);
      box(carbon, 0.8, 34, 0.8, sx * (halfW + 0.15), 50, 30);
      box(carbon, 0.8, 0.8, 70, sx * (halfW + 0.15), 33, -5);
      box(chrome, 1.4, 2.4, 9, sx * (halfW + 0.7), 60, 18);
      // armour rivets along the belt line and the lower edge
      for (let k = 0; k < 18; k++) {
        const z = -128 + k * 13.5;
        if (z > FRONT_ARCH.z - FRONT_ARCH.r - 2 && z < FRONT_ARCH.z + FRONT_ARCH.r + 2) continue;
        if (z > REAR_ARCH.z - REAR_ARCH.r - 2 && z < REAR_ARCH.z + REAR_ARCH.r + 2) continue;
        sphere(chrome, 1.5, sx * (halfW + 0.6), 12, z, 8, 6);
      }
      for (let k = 0; k < 16; k++) sphere(chrome, 1.4, sx * (halfW + 0.6), 64, -40 + k * 6.6, 8, 6);
      // name plate on each door
      const plate = new THREE.Mesh(new THREE.PlaneGeometry(64, 12), plateMat);
      plate.position.set(sx * (halfW + 0.9), 44, -5);
      plate.rotation.y = sx > 0 ? Math.PI / 2 : -Math.PI / 2;
      group.add(plate);
      // accent light strip along the sill
      box(accentGlow, 1, 1.6, 120, sx * (halfW + 0.4), 22, -18);
    }
  }

  // ---------- Rear: wing, tail lights, boost nozzles, tow hook ----------
  {
    // wing on swan-neck struts
    const ws = new THREE.Shape();
    ws.moveTo(0, 0);
    ws.quadraticCurveTo(10, 5, 24, 2.5);
    ws.lineTo(24, 0.5);
    ws.quadraticCurveTo(10, 1.5, 0, -1.5);
    const wing = extrudeAcross(ws, BODY_W + 8, 1.2, 2, 16);
    wing.translate(0, 112, 88);
    put(opts.trimMat, wing);
    for (const sx of [-1, 1]) {
      box(carbon, 2.6, 30, 10, sx * 48, 97, 100, 0.25);
      box(carbon, 1.4, 14, 26, sx * (halfW + 4.5), 113, 100);
    }
    // tail lights (brake-reactive)
    for (const sx of [-1, 1]) {
      box(opts.brakeMat, 26, 7, 1.5, sx * 52, 62, 111.6);
      box(chrome, 28, 1, 1.6, sx * 52, 66.4, 111.6);
    }
    // boost nozzles: big flared cans with glowing cores
    for (const sx of [-1, 1]) {
      const n = new THREE.CylinderGeometry(11, 8.5, 16, 32, 1, true);
      n.rotateX(Math.PI / 2);
      n.translate(sx * 30, 40, 116);
      put(steel, n);
      cyl(carbon, 8.4, 8.4, 2, 32, sx * 30, 40, 109, 'z');
      cyl(accentGlow, 6.5, 6.5, 1.2, 32, sx * 30, 40, 110.6, 'z');
      const ring = new THREE.TorusGeometry(11, 1.2, 8, 32);
      ring.translate(sx * 30, 40, 124);
      put(chrome, ring);
    }
    box(steel, 30, 10, 6, 0, 18, 112);
    const hook = new THREE.TorusGeometry(4, 1.4, 8, 16, Math.PI * 1.3);
    hook.rotateY(Math.PI / 2);
    hook.translate(0, 14, 118);
    put(chrome, hook);
  }

  // ---------- Under-body (all inside the wheels' inner faces) ----------
  {
    // spine / chassis tub between the axles, narrow at the front so steered tyres clear it
    // front section |x| < 18 up to z = -68; at full lock a front tyre's inner corner reaches x ~ 25 at z ~ -72
    box(carbon, 36, 22, 79, 0, -6, -107.5);
    box(carbon, 56, 24, 133, 0, -6, -1.5);
    box(carbon, 56, 22, 60, 0, -6, 92);
    // differentials and driveshaft
    sphere(steel, 13, 0, -14, FRONT_ARCH.z, 18, 12);
    sphere(steel, 15, 0, -14, REAR_ARCH.z, 18, 12);
    cyl(chrome, 3.2, 3.2, 150, 14, 0, -18, -18, 'z');
    // skid plate
    box(steel, 34, 2, 46, 0, -18, -134);
  }

  // ---------- Merge buckets into a few draw calls ----------
  for (const [mat, list] of buckets) {
    const merged = mergeGeometries(list, false);
    for (const g of list) g.dispose();
    if (!merged) continue;
    geometries.push(merged);
    const m = new THREE.Mesh(merged, mat);
    m.castShadow = mat !== lamp && mat !== accentGlow && mat !== glass;
    group.add(m);
  }
  geometries.push(paintGeo);

  return {
    group,
    paintGeo,
    materials,
    geometries,
    topperAnchor: new THREE.Vector3(0, 108.5, 28),
    exhaustLeft: new THREE.Vector3(-30, 40, 124),
    exhaustRight: new THREE.Vector3(30, 40, 124),
  };
}
