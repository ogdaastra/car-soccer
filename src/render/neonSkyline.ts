import * as THREE from 'three';

/**
 * Original "Neon City" backdrop for the night-time neon theme: a ring of procedurally lit towers
 * (window grids, neon roof and corner strips) plus a few glowing billboards, all outside the stadium.
 * One instanced draw call for the towers + a handful of billboard quads.
 */
export class NeonSkyline {
  public readonly group = new THREE.Group();
  /** Pitch-surface decorations (puddles) that only fit the standard field */
  private readonly floorDecor = new THREE.Group();
  private readonly towerMat: THREE.ShaderMaterial;
  private readonly signMats: THREE.MeshBasicMaterial[] = [];
  private time = 0;
  // Quirky props (all original designs)
  private duck = new THREE.Group();
  private catBlimp = new THREE.Group();
  private koi: THREE.Group[] = [];
  private donut = new THREE.Group();
  private searchlights: THREE.Mesh[] = [];
  private train = new THREE.Group();
  private catScreenMat!: THREE.MeshBasicMaterial;
  private puddleMat!: THREE.ShaderMaterial;

  constructor() {
    this.group.name = 'neon-skyline';
    this.group.add(this.floorDecor);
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
    this.buildQuirkyProps();
    this.buildPuddles();
  }

  update(dt: number): void {
    if (!this.group.visible) return;
    this.time += dt;
    this.towerMat.uniforms.uTime.value = this.time;
    // Gentle sign buzz
    this.signMats.forEach((m, i) => {
      m.opacity = 0.82 + 0.18 * Math.sin(this.time * (3 + i) + i * 1.7);
    });
    const t = this.time;
    // Rubber duck balloon bobs and sways on its tether
    this.duck.position.y = 3300 + Math.sin(t * 0.7) * 120;
    this.duck.rotation.z = Math.sin(t * 0.5) * 0.08;
    this.duck.rotation.y = -0.9 + Math.sin(t * 0.3) * 0.25;
    // Cat blimp circles the stadium; its belly screen flickers through colours
    const ba = t * 0.035;
    this.catBlimp.position.set(Math.cos(ba) * 8200, 4300 + Math.sin(t * 0.4) * 80, Math.sin(ba) * 9400);
    this.catBlimp.rotation.y = -ba;
    this.catScreenMat.color.setHSL((t * 0.08) % 1, 0.9, 0.55);
    // Koi lanterns drift and wiggle
    this.koi.forEach((k, i) => {
      const a = t * (0.05 + i * 0.006) + i * 1.3;
      const r = 7600 + (i % 3) * 900;
      k.position.set(Math.cos(a) * r, 2200 + i * 160 + Math.sin(t * 0.9 + i) * 90, Math.sin(a) * r * 1.1);
      k.rotation.y = -a + Math.PI / 2;
      (k.children[1] as THREE.Object3D).rotation.y = Math.sin(t * 4 + i) * 0.5; // tail wag
    });
    // Neon donut spins
    this.donut.rotation.y = t * 0.6;
    this.donut.children[0].rotation.x = Math.sin(t * 0.8) * 0.2;
    // Searchlights sweep the sky
    this.searchlights.forEach((l, i) => {
      l.rotation.z = Math.sin(t * 0.35 + i * 1.7) * 0.45;
      l.rotation.x = Math.cos(t * 0.27 + i) * 0.25;
    });
    // Monorail loops around the arena
    this.train.rotation.y = t * 0.06;
    this.puddleMat.uniforms.uTime.value = t;
  }

  /** Glossy rain puddles on the pitch with view-dependent neon reflections and raindrop ripples. */
  private buildPuddles(): void {
    this.puddleMat = new THREE.ShaderMaterial({
      uniforms: { uTime: { value: 0 } },
      vertexShader: `
        varying vec3 vWorld;
        varying vec2 vLocal;
        void main() {
          vLocal = position.xy;
          vec4 w = modelMatrix * vec4(position, 1.0);
          vWorld = w.xyz;
          gl_Position = projectionMatrix * viewMatrix * w;
        }`,
      fragmentShader: `
        uniform float uTime;
        varying vec3 vWorld;
        varying vec2 vLocal;
        float hash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
        void main() {
          float ang = atan(vLocal.y, vLocal.x);
          float r = length(vLocal);
          float edgeR = 1.0 + 0.14 * sin(ang * 3.0 + vWorld.x * 0.01) + 0.09 * sin(ang * 7.0 + vWorld.z * 0.02) + 0.05 * sin(ang * 13.0);
          float mask = 1.0 - smoothstep(edgeR * 0.86, edgeR, r);
          if (mask < 0.01) discard;
          vec3 V = normalize(cameraPosition - vWorld);
          // raindrop ripples bend the mirror
          vec2 cell = floor(vWorld.xz / 45.0);
          float ph = hash(cell);
          float rt = fract(uTime * 0.7 + ph);
          float dd = length(fract(vWorld.xz / 45.0) - 0.5) * 45.0;
          float ring = sin(dd * 0.6 - rt * 20.0) * (1.0 - rt) * step(0.6, hash(cell + 3.1));
          vec3 N = normalize(vec3(ring * 0.06, 1.0, ring * 0.04));
          vec3 R = reflect(-V, N);
          float az = atan(R.z, R.x);
          float el = R.y;
          // Mirror of the neon skyline: tall vertical light streaks (like wet asphalt at night)
          vec3 pink = vec3(1.0, 0.16, 0.66);
          vec3 cyan = vec3(0.1, 0.9, 1.0);
          vec3 violet = vec3(0.68, 0.3, 1.0);
          vec3 amber = vec3(1.0, 0.62, 0.15);
          float s1 = pow(0.5 + 0.5 * sin(az * 14.0), 6.0);
          float s2 = pow(0.5 + 0.5 * sin(az * 31.0 + 2.1), 10.0);
          float s3 = pow(0.5 + 0.5 * sin(az * 57.0 + 0.7), 16.0);
          vec3 streaks = pink * s1 + cyan * s2 + amber * s3 * 0.8 + violet * (0.5 + 0.5 * sin(az * 5.0)) * 0.35;
          // streaks are brightest just above the reflected horizon and stretch upward
          float band = smoothstep(0.75, 0.05, el) * smoothstep(-0.05, 0.12, el);
          // dark sky gradient between the streaks
          vec3 sky = mix(vec3(0.16, 0.04, 0.22), vec3(0.02, 0.01, 0.06), clamp(el * 1.6, 0.0, 1.0));
          float fres = 0.35 + 0.65 * pow(1.0 - clamp(V.y, 0.0, 1.0), 3.0);
          vec3 col = sky * 0.6 + streaks * band * 2.4;
          col *= fres;
          // sharp specular glints from overhead lights + sparkle on ripple crests
          float glint = pow(max(0.0, sin(az * 3.0 + 1.0) * el), 40.0) * 3.0;
          col += vec3(1.0, 0.95, 1.0) * (glint + max(ring, 0.0) * 0.35);
          // bright wet rim around each puddle
          float rim = smoothstep(edgeR * 0.7, edgeR * 0.88, r) * mask;
          col += (pink * 0.5 + cyan * 0.5) * rim * 0.25 * fres;
          gl_FragColor = vec4(col, mask * (0.82 + 0.18 * fres));
        }`,
      transparent: true,
      depthWrite: false,
      polygonOffset: true,
      polygonOffsetFactor: -3,
    });
    let seed = 5150;
    const rnd = () => {
      seed = (seed * 16807) % 2147483647;
      return seed / 2147483647;
    };
    const geo = new THREE.CircleGeometry(1, 40);
    for (let i = 0; i < 140; i++) {
      const x = (rnd() * 2 - 1) * 3700;
      const z = (rnd() * 2 - 1) * 4900;
      if (Math.hypot(x, z) < 520) continue; // keep the kickoff spot clear
      const m = new THREE.Mesh(geo, this.puddleMat);
      m.rotation.x = -Math.PI / 2;
      m.rotation.z = rnd() * Math.PI;
      const rx = 90 + rnd() * rnd() * 520;
      m.scale.set(rx, rx * (0.4 + rnd() * 0.5), 1);
      m.position.set(x, 1.4, z);
      m.renderOrder = 1;
      this.floorDecor.add(m);
    }
  }

  private buildQuirkyProps(): void {
    const std = (color: number, emissive = 0x000000, ei = 0) =>
      new THREE.MeshStandardMaterial({ color, emissive, emissiveIntensity: ei, roughness: 0.55, metalness: 0.1, fog: false });
    const glow = (color: number) => new THREE.MeshBasicMaterial({ color, fog: false });

    // 1. Giant inflatable rubber duck, tethered above the skyline
    {
      const yellow = std(0xffd21f, 0x3a2a00, 0.4);
      const body = new THREE.Mesh(new THREE.SphereGeometry(520, 24, 16), yellow);
      body.scale.set(1.25, 0.85, 1);
      const head = new THREE.Mesh(new THREE.SphereGeometry(330, 20, 14), yellow);
      head.position.set(420, 520, 0);
      const beak = new THREE.Mesh(new THREE.ConeGeometry(120, 260, 14), std(0xff7a1a, 0x401400, 0.4));
      beak.rotation.z = -Math.PI / 2;
      beak.position.set(800, 470, 0);
      beak.scale.set(1, 1, 0.55);
      const eyeMat = glow(0x0b0f17);
      for (const z of [-150, 150]) {
        const eye = new THREE.Mesh(new THREE.SphereGeometry(48, 10, 8), eyeMat);
        eye.position.set(640, 620, z);
        this.duck.add(eye);
      }
      const tail = new THREE.Mesh(new THREE.ConeGeometry(160, 300, 12), yellow);
      tail.rotation.z = Math.PI / 2.6;
      tail.position.set(-640, 230, 0);
      const tether = new THREE.Mesh(new THREE.CylinderGeometry(6, 6, 2600, 4), glow(0x22e3ff));
      tether.position.y = -1700;
      this.duck.add(body, head, beak, tail, tether);
      this.duck.position.set(-6500, 3300, -9800);
      this.duck.scale.setScalar(1.1);
      this.group.add(this.duck);
    }

    // 2. Cat-shaped blimp with a glowing belly screen
    {
      const hull = std(0xf5f0ff, 0x221133, 0.3);
      const body = new THREE.Mesh(new THREE.SphereGeometry(700, 24, 16), hull);
      body.scale.set(2.2, 0.9, 0.9);
      const ears: THREE.Mesh[] = [];
      for (const z of [-260, 260]) {
        const ear = new THREE.Mesh(new THREE.ConeGeometry(170, 330, 4), hull);
        ear.position.set(1050, 650, z);
        ears.push(ear);
      }
      const tail = new THREE.Mesh(new THREE.TorusGeometry(380, 70, 8, 20, Math.PI * 1.2), hull);
      tail.position.set(-1600, 250, 0);
      tail.rotation.z = Math.PI * 0.2;
      this.catScreenMat = glow(0xff2fa8);
      const screen = new THREE.Mesh(new THREE.PlaneGeometry(1500, 380), this.catScreenMat);
      screen.rotation.x = Math.PI / 2;
      screen.position.y = -560;
      const whiskerMat = glow(0x22e3ff);
      for (const z of [-1, 1]) {
        for (const y of [-40, 40]) {
          const w = new THREE.Mesh(new THREE.BoxGeometry(520, 14, 14), whiskerMat);
          w.position.set(1580, 300 + y, z * 360);
          w.rotation.y = z * 0.35;
          this.catBlimp.add(w);
        }
      }
      const gondola = new THREE.Mesh(new THREE.BoxGeometry(520, 160, 220), std(0x2a2340, 0xa855f7, 0.6));
      gondola.position.y = -720;
      this.catBlimp.add(body, ...ears, tail, screen, gondola);
      this.group.add(this.catBlimp);
    }

    // 3. Koi-fish lanterns drifting between the towers
    {
      const colors = [0xff6a2b, 0xffffff, 0xff2fa8, 0xfff04a, 0xff6a2b, 0x22e3ff];
      colors.forEach((c) => {
        const g = new THREE.Group();
        const body = new THREE.Mesh(new THREE.SphereGeometry(150, 14, 10), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.85, fog: false }));
        body.scale.set(1.8, 0.8, 0.7);
        const tailG = new THREE.Group();
        const tail = new THREE.Mesh(new THREE.ConeGeometry(110, 220, 4), new THREE.MeshBasicMaterial({ color: c, transparent: true, opacity: 0.7, fog: false }));
        tail.rotation.z = Math.PI / 2;
        tail.position.x = -110;
        tailG.position.x = -230;
        tailG.add(tail);
        g.add(body, tailG);
        this.koi.push(g);
        this.group.add(g);
      });
    }

    // 4. Spinning neon donut sign on a tower
    {
      const d = new THREE.Mesh(new THREE.TorusGeometry(520, 210, 16, 32), glow(0xff8ad1));
      const icing = new THREE.Mesh(new THREE.TorusGeometry(520, 140, 12, 32, Math.PI * 2), glow(0xffe0f0));
      icing.position.y = 70;
      icing.scale.set(1, 1, 0.6);
      const inner = new THREE.Group();
      inner.add(d, icing);
      inner.rotation.x = Math.PI / 2.3;
      // sprinkles
      const sprinkleCols = [0x22e3ff, 0xfff04a, 0x3dff9e, 0xa855f7];
      for (let i = 0; i < 24; i++) {
        const a = (i / 24) * Math.PI * 2;
        const sp = new THREE.Mesh(new THREE.BoxGeometry(70, 18, 18), glow(sprinkleCols[i % 4]));
        sp.position.set(Math.cos(a) * 520, 190, Math.sin(a) * 520);
        sp.rotation.y = a * 3;
        inner.add(sp);
      }
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(40, 40, 900, 8), std(0x1a1530));
      pole.position.y = -800;
      this.donut.add(inner, pole);
      this.donut.position.set(9200, 4200, 3000);
      this.group.add(this.donut);
    }

    // 5. Searchlights sweeping the sky from the rooftops
    {
      const beamGeo = new THREE.ConeGeometry(420, 6000, 16, 1, true);
      beamGeo.translate(0, 3000, 0);
      const beamMat = new THREE.MeshBasicMaterial({ color: 0xbfe9ff, transparent: true, opacity: 0.07, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, fog: false });
      const spots: Array<[number, number]> = [[-11000, -4000], [11500, 5200], [-4000, 13500], [6000, -14000]];
      for (const [x, z] of spots) {
        const beam = new THREE.Mesh(beamGeo, beamMat);
        beam.position.set(x, 2500, z);
        this.searchlights.push(beam);
        this.group.add(beam);
      }
    }

    // 6. Monorail train looping around the arena on an elevated track
    {
      const r = 10800;
      const track = new THREE.Mesh(new THREE.TorusGeometry(r, 40, 6, 160), glow(0x22e3ff));
      track.rotation.x = Math.PI / 2;
      track.position.y = 1900;
      track.scale.set(1, 1.12, 1);
      this.group.add(track);
      const carMat = std(0xe8ecf5, 0x22e3ff, 0.25);
      const windowMat = glow(0xfff04a);
      for (let i = 0; i < 6; i++) {
        const a = i * 0.075;
        const car = new THREE.Group();
        const shell = new THREE.Mesh(new THREE.BoxGeometry(260, 220, 700), carMat);
        const win = new THREE.Mesh(new THREE.BoxGeometry(270, 60, 600), windowMat);
        win.position.y = 40;
        car.add(shell, win);
        car.position.set(Math.cos(a) * r, 2050, Math.sin(a) * r * 1.12);
        car.rotation.y = -a;
        this.train.add(car);
      }
      this.group.add(this.train);
    }
  }

  setVisible(v: boolean): void {
    this.group.visible = v;
  }

  /** Hide the puddles when another arena layout (Hoops, Dropshot) is shown */
  setFloorDecorVisible(v: boolean): void {
    this.floorDecor.visible = v;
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
