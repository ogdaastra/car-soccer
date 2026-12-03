import * as THREE from 'three';

/**
 * Hoops court visuals (original design). Matches the collision built in physics/src/HoopsArenaMesh.cpp:
 * court 2*2966.7 x 2*3581 UU, 1820 UU high, R=256 floor ramps, and an elliptical hoop at each end
 * (rx 716, ry 795.6, centred 3077.8 UU from midfield) with a 400 UU rim on top of a net.
 * three.js space: x = -RL x, y = RL z, z = -RL y. Blue's hoop (RL -Y) is at +z.
 */
const EX = 8900 / 3;
const EY = 3581;
const H = 1820;
const RAMP = 256;
const HOOP_CY = 2770 / 0.9;
const HOOP_RX = 716;
const HOOP_RY = 716 / 0.9;
const RIM_Z = 400;

function courtTexture(): THREE.CanvasTexture {
  const w = 1024;
  const h = Math.round((w * EY) / EX);
  const cv = document.createElement('canvas');
  cv.width = w;
  cv.height = h;
  const g = cv.getContext('2d')!;
  // polished boards with plank lines
  g.fillStyle = '#c98f52';
  g.fillRect(0, 0, w, h);
  let seed = 99;
  const rnd = () => {
    seed = (seed * 16807) % 2147483647;
    return seed / 2147483647;
  };
  const plank = w / 40;
  for (let x = 0; x < w; x += plank) {
    g.fillStyle = `rgba(${90 + rnd() * 40}, ${50 + rnd() * 20}, ${20}, ${0.06 + rnd() * 0.08})`;
    g.fillRect(x, 0, plank, h);
    g.fillStyle = 'rgba(60,30,10,0.25)';
    g.fillRect(x, 0, 1, h);
    for (let y = rnd() * 200; y < h; y += 140 + rnd() * 160) g.fillRect(x, y, plank, 1);
  }
  // team halves (texture y = 0 is the orange end)
  const half = (y0: number, y1: number, col: string) => {
    const gr = g.createLinearGradient(0, y0, 0, y1);
    gr.addColorStop(0, `rgba(${col}, 0.32)`);
    gr.addColorStop(1, `rgba(${col}, 0.04)`);
    g.fillStyle = gr;
    g.fillRect(0, Math.min(y0, y1), w, Math.abs(y1 - y0));
  };
  half(0, h / 2, '249,115,22');
  half(h, h / 2, '56,189,248');
  // lines
  g.strokeStyle = 'rgba(255,255,255,0.9)';
  g.lineWidth = 6;
  g.strokeRect(20, 20, w - 40, h - 40);
  g.beginPath();
  g.moveTo(20, h / 2);
  g.lineTo(w - 20, h / 2);
  g.stroke();
  g.beginPath();
  g.arc(w / 2, h / 2, w * 0.12, 0, Math.PI * 2);
  g.stroke();
  // scoring-zone outlines under each hoop (ellipse) in team colours
  const sx = w / (2 * EX);
  const sy = h / (2 * EY);
  for (const [end, col] of [[0, '#f97316'], [1, '#38bdf8']] as Array<[number, string]>) {
    const cy = end === 0 ? h / 2 - HOOP_CY * sy : h / 2 + HOOP_CY * sy;
    g.save();
    g.beginPath();
    g.rect(0, end === 0 ? 0 : h / 2, w, h / 2);
    g.clip();
    g.fillStyle = col + '55';
    g.beginPath();
    g.ellipse(w / 2, cy, HOOP_RX * sx, HOOP_RY * sy, 0, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = col;
    g.lineWidth = 8;
    g.stroke();
    g.restore();
  }
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

function netTexture(): THREE.CanvasTexture {
  const s = 64;
  const cv = document.createElement('canvas');
  cv.width = s;
  cv.height = s;
  const g = cv.getContext('2d')!;
  g.clearRect(0, 0, s, s);
  g.strokeStyle = '#ffffff';
  g.lineWidth = 3;
  g.beginPath();
  g.moveTo(0, 0);
  g.lineTo(s, s);
  g.moveTo(s, 0);
  g.lineTo(0, s);
  g.stroke();
  const t = new THREE.CanvasTexture(cv);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.repeat.set(40, 4);
  return t;
}

export function buildHoopsArena(): THREE.Group {
  const group = new THREE.Group();
  group.name = 'hoops-arena';

  // Floor
  const floor = new THREE.Mesh(new THREE.PlaneGeometry(EX * 2, EY * 2), new THREE.MeshLambertMaterial({ map: courtTexture() }));
  floor.rotation.x = -Math.PI / 2;
  floor.receiveShadow = true;
  group.add(floor);

  // Walls (translucent panels) and ceiling grid
  const wallMat = new THREE.MeshLambertMaterial({ color: 0xdbeafe, transparent: true, opacity: 0.18, side: THREE.DoubleSide, depthWrite: false });
  const addWall = (w: number, x: number, z: number, ry: number) => {
    const m = new THREE.Mesh(new THREE.PlaneGeometry(w, H - RAMP), wallMat);
    m.position.set(x, RAMP + (H - RAMP) / 2, z);
    m.rotation.y = ry;
    group.add(m);
  };
  addWall(EY * 2, EX, 0, -Math.PI / 2);
  addWall(EY * 2, -EX, 0, Math.PI / 2);
  addWall(EX * 2, 0, EY, Math.PI);
  addWall(EX * 2, 0, -EY, 0);
  const edges = new THREE.LineSegments(
    new THREE.EdgesGeometry(new THREE.BoxGeometry(EX * 2, H, EY * 2)),
    new THREE.LineBasicMaterial({ color: 0x93c5fd, transparent: true, opacity: 0.6 })
  );
  edges.position.y = H / 2;
  group.add(edges);

  // Curved floor-to-wall ramps, built exactly like the collision ramps (RL coords -> three coords)
  const rampMat = new THREE.MeshLambertMaterial({ color: 0x334155, side: THREE.DoubleSide });
  const ramp = (wallX: number, wallY: number, nx: number, ny: number, tx: number, ty: number, halfLen: number) => {
    const seg = 10;
    const pos: number[] = [];
    const idx: number[] = [];
    for (let s = 0; s <= seg; s++) {
      const a = (Math.PI / 2) * (s / seg);
      const inward = RAMP - Math.sin(a) * RAMP;
      const z = RAMP - Math.cos(a) * RAMP;
      for (const t of [-halfLen, halfLen]) {
        const x = wallX + nx * inward + tx * t;
        const y = wallY + ny * inward + ty * t;
        pos.push(-x, z, -y);
      }
    }
    for (let s = 0; s < seg; s++) {
      const k = s * 2;
      idx.push(k, k + 1, k + 3, k, k + 3, k + 2);
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    geo.setIndex(idx);
    geo.computeVertexNormals();
    group.add(new THREE.Mesh(geo, rampMat));
  };
  ramp(-EX, 0, 1, 0, 0, 1, EY - RAMP);
  ramp(EX, 0, -1, 0, 0, -1, EY - RAMP);
  ramp(0, -EY, 0, 1, -1, 0, EX - RAMP);
  ramp(0, EY, 0, -1, 1, 0, EX - RAMP);

  // Hoops
  const nTex = netTexture();
  for (const [zSign, col] of [[1, 0x38bdf8], [-1, 0xf97316]] as Array<[number, number]>) {
    const hoop = new THREE.Group();
    hoop.position.set(0, 0, zSign * HOOP_CY);
    // glowing rim (elliptical torus)
    const rim = new THREE.Mesh(new THREE.TorusGeometry(1, 0.035, 12, 96), new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 1.4, metalness: 0.6, roughness: 0.3 }));
    rim.rotation.x = Math.PI / 2;
    rim.scale.set(HOOP_RX, HOOP_RY, HOOP_RX);
    rim.position.y = RIM_Z;
    hoop.add(rim);
    // see-through cord net hanging from the rim to the floor
    const netGeo = new THREE.CylinderGeometry(1, 1, RIM_Z, 96, 1, true);
    const net = new THREE.Mesh(netGeo, new THREE.MeshBasicMaterial({ map: nTex, color: 0xf8fafc, alphaTest: 0.4, side: THREE.DoubleSide, transparent: true }));
    net.scale.set(HOOP_RX * 0.98, 1, HOOP_RY * 0.98);
    net.position.y = RIM_Z / 2;
    hoop.add(net);
    // inner glow on the floor of the scoring zone
    const glow = new THREE.Mesh(new THREE.CircleGeometry(1, 64), new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.18, depthWrite: false }));
    glow.rotation.x = -Math.PI / 2;
    glow.scale.set(HOOP_RX, HOOP_RY, 1);
    glow.position.y = 2;
    hoop.add(glow);
    group.add(hoop);
    // backboard on the back wall above the hoop
    const board = new THREE.Mesh(new THREE.BoxGeometry(1400, 700, 30), new THREE.MeshStandardMaterial({ color: 0xffffff, transparent: true, opacity: 0.35, metalness: 0.2, roughness: 0.1 }));
    board.position.set(0, RIM_Z + 520, zSign * (EY - 20));
    group.add(board);
    const frame = new THREE.LineSegments(new THREE.EdgesGeometry(new THREE.BoxGeometry(1400, 700, 30)), new THREE.LineBasicMaterial({ color: col }));
    frame.position.copy(board.position);
    group.add(frame);
  }
  group.visible = false;
  return group;
}
