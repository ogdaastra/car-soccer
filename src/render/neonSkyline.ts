import * as THREE from 'three';

/**
 * Original "Neon City" backdrop for the night-time neon theme: a ring of procedurally lit towers
 * (window grids, neon roof and corner strips) plus a few glowing billboards, all outside the stadium.
 * One instanced draw call for the towers + a handful of billboard quads.
 */
export class NeonSkyline {
  public readonly group = new THREE.Group();
  private readonly towerMat: THREE.ShaderMaterial;
  private readonly signMats: THREE.MeshBasicMaterial[] = [];
  private time = 0;

  constructor() {
    this.group.name = 'neon-skyline';
    this.group.visible = false;

    // Deterministic layout so every player sees the same skyline
    let seed = 20261202;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };

    const count = 150;
    const geo = new THREE.BoxGeometry(1, 1, 1);
    geo.translate(0, 0.5, 0); // base sits on the ground
    const accentPalette = [0xff2fa8, 0x22e3ff, 0xa855f7, 0xfff04a, 0x3dff9e, 0xff6a2b];
    const accents = new Float32Array(count * 3);
    const params = new Float32Array(count * 2); // seed, corner-strip flag

    this.towerMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: `
        attribute vec3 aAccent;
        attribute vec2 aParam;
        varying vec3 vLocal;
        varying vec3 vWorld;
        varying vec3 vScale;
        varying vec3 vAccent;
        varying vec2 vParam;
        varying vec3 vNormalW;
        void main() {
          vLocal = position;
          vAccent = aAccent;
          vParam = aParam;
          vScale = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
          vec4 wp = modelMatrix * instanceMatrix * vec4(position, 1.0);
          vWorld = wp.xyz;
          vNormalW = normalize(mat3(modelMatrix * instanceMatrix) * normal);
          gl_Position = projectionMatrix * viewMatrix * wp;
        }`,
      fragmentShader: `
        uniform float uTime;
        varying vec3 vLocal;
        varying vec3 vWorld;
        varying vec3 vScale;
        varying vec3 vAccent;
        varying vec2 vParam;
        varying vec3 vNormalW;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(41.3, 289.1))) * 43758.5453); }
        void main() {
          vec3 body = vec3(0.025, 0.02, 0.055);
          vec3 col = body;
          float isTop = step(0.9, vNormalW.y);
          // Window grid on the side faces (size in world units so all towers match)
          vec2 face = abs(vNormalW.x) > 0.5 ? vec2(vLocal.z * vScale.z, vLocal.y * vScale.y) : vec2(vLocal.x * vScale.x, vLocal.y * vScale.y);
          vec2 cell = floor(face / vec2(70.0, 95.0));
          vec2 f = fract(face / vec2(70.0, 95.0));
          float win = step(0.18, f.x) * step(f.x, 0.82) * step(0.22, f.y) * step(f.y, 0.78);
          float h = hash(cell + vParam.x * 17.0);
          float lit = step(0.58, h);
          // A few windows slowly flicker on and off
          lit *= step(0.04, fract(h * 13.7 + uTime * 0.03 * step(0.97, h)));
          vec3 warm = mix(vec3(1.0, 0.78, 0.45), vec3(0.55, 0.85, 1.0), step(0.8, hash(cell * 1.7 + 3.0)));
          col += win * lit * warm * 0.85 * (1.0 - isTop);
          // Neon roof rim
          float rim = smoothstep(0.975, 0.995, vLocal.y) * (1.0 - isTop);
          col += vAccent * rim * 2.6;
          // Optional vertical corner strips
          float edgeX = smoothstep(0.47, 0.5, abs(vLocal.x));
          float edgeZ = smoothstep(0.47, 0.5, abs(vLocal.z));
          float corner = edgeX * edgeZ * vParam.y;
          float pulse = 0.75 + 0.25 * sin(uTime * 2.0 + vParam.x * 40.0);
          col += vAccent * corner * 2.0 * pulse;
          col += vAccent * isTop * 0.08;
          gl_FragColor = vec4(col, 1.0);
        }`,
      fog: false,
    });

    const towers = new THREE.InstancedMesh(geo, this.towerMat, count);
    const dummy = new THREE.Object3D();
    for (let i = 0; i < count; i++) {
      // Two rings: closer mid-rise blocks and a far skyline of towers
      const far = i % 3 !== 0;
      const a = (i / count) * Math.PI * 2 + rnd() * 0.04;
      const r = far ? 12500 + rnd() * 3800 : 9800 + rnd() * 1500;
      const w = (far ? 600 : 500) + rnd() * 700;
      const d = (far ? 600 : 500) + rnd() * 700;
      const hgt = far ? 2200 + Math.pow(rnd(), 1.6) * 6500 : 900 + rnd() * 2200;
      dummy.position.set(Math.cos(a) * r, -40, Math.sin(a) * r * 1.12);
      dummy.rotation.set(0, rnd() * Math.PI, 0);
      dummy.scale.set(w, hgt, d);
      dummy.updateMatrix();
      towers.setMatrixAt(i, dummy.matrix);
      const c = new THREE.Color(accentPalette[Math.floor(rnd() * accentPalette.length)]);
      accents.set([c.r, c.g, c.b], i * 3);
      params.set([rnd(), rnd() < 0.35 ? 1 : 0], i * 2);
    }
    geo.setAttribute('aAccent', new THREE.InstancedBufferAttribute(accents, 3));
    geo.setAttribute('aParam', new THREE.InstancedBufferAttribute(params, 2));
    towers.frustumCulled = false;
    this.group.add(towers);

    // Glowing billboards (original abstract designs and generic words)
    const signs: Array<{ text: string; colors: [string, string]; angle: number; r: number; y: number; w: number }> = [
      { text: 'NITRO', colors: ['#ff2fa8', '#22e3ff'], angle: 0.35, r: 9300, y: 1500, w: 1700 },
      { text: 'ARENA 7', colors: ['#22e3ff', '#a855f7'], angle: 2.1, r: 9500, y: 1800, w: 2000 },
      { text: 'OPEN 24H', colors: ['#fff04a', '#ff6a2b'], angle: 3.6, r: 9400, y: 1300, w: 1900 },
      { text: 'KICKOFF', colors: ['#3dff9e', '#22e3ff'], angle: 5.0, r: 9600, y: 1700, w: 2000 },
    ];
    for (const s of signs) {
      const tex = makeSignTexture(s.text, s.colors[0], s.colors[1]);
      const mat = new THREE.MeshBasicMaterial({ map: tex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
      this.signMats.push(mat);
      const plane = new THREE.Mesh(new THREE.PlaneGeometry(s.w, s.w * 0.36), mat);
      plane.position.set(Math.cos(s.angle) * s.r, s.y, Math.sin(s.angle) * s.r * 1.12);
      plane.lookAt(0, s.y * 0.6, 0);
      this.group.add(plane);
    }
  }

  update(dt: number): void {
    if (!this.group.visible) return;
    this.time += dt;
    this.towerMat.uniforms.uTime.value = this.time;
    // Gentle sign buzz
    this.signMats.forEach((m, i) => {
      m.opacity = 0.82 + 0.18 * Math.sin(this.time * (3 + i) + i * 1.7);
    });
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
  }
}

function makeSignTexture(text: string, a: string, b: string): THREE.CanvasTexture {
  const cv = document.createElement('canvas');
  cv.width = 1024;
  cv.height = 368;
  const g = cv.getContext('2d')!;
  g.clearRect(0, 0, cv.width, cv.height);
  // Neon tube border
  g.lineWidth = 14;
  g.strokeStyle = b;
  g.shadowColor = b;
  g.shadowBlur = 30;
  g.strokeRect(30, 30, cv.width - 60, cv.height - 60);
  // Lettering
  g.font = 'bold 168px "Chakra Petch", Arial, sans-serif';
  g.textAlign = 'center';
  g.textBaseline = 'middle';
  g.shadowColor = a;
  g.shadowBlur = 40;
  g.fillStyle = a;
  g.fillText(text, cv.width / 2, cv.height / 2 + 8);
  g.shadowBlur = 0;
  g.fillStyle = 'rgba(255,255,255,0.85)';
  g.fillText(text, cv.width / 2, cv.height / 2 + 8);
  const tex = new THREE.CanvasTexture(cv);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
