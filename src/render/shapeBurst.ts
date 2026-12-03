import * as THREE from 'three';

/**
 * "Shape Storm" goal explosion (original design): a blue plasma fireball tears out of the net and
 * throws hundreds of bevelled, glowing 3D shapes (triangles, squares, rings and crosses) across the
 * stadium, followed by light rays, shockwave rings, secondary shape bursts and drifting glitter.
 *
 * Everything lives in one group and is updated with the (possibly slow-motion) frame dt.
 */

const PALETTE = [0x1e40af, 0x1d4ed8, 0x2563eb, 0x2563eb, 0x3b82f6, 0x0ea5e9, 0x38bdf8, 0x60a5fa, 0x1d4ed8, 0x7dd3fc];
const SHAPES_PER_KIND = 90;
const GLOW_POINTS = 2600;

type ShapeKind = 0 | 1 | 2 | 3; // triangle, square, ring, cross

interface ShapeParticle {
  alive: boolean;
  kind: ShapeKind;
  slot: number;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  axis: THREE.Vector3;
  spin: number;
  angle: number;
  baseRot: THREE.Quaternion;
  size: number;
  age: number;
  life: number;
  delay: number;
  color: THREE.Color;
  /** pops into a mini-burst of glitter when it dies */
  popOnDeath: boolean;
}

interface GlowPoint {
  alive: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  color: THREE.Color;
  size: number;
  age: number;
  life: number;
  delay: number;
  gravity: number;
  drag: number;
  /** glitter twinkles */
  twinkle: number;
}

interface Ring {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  age: number;
  life: number;
  delay: number;
  maxScale: number;
}

interface Ray {
  mesh: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  age: number;
  life: number;
  delay: number;
  len: number;
}

interface PendingBurst {
  t: number;
  pos: THREE.Vector3;
  count: number;
  speed: number;
  sizeMul: number;
}

function outlineShape(points: Array<[number, number]>, holeScale: number): THREE.Shape {
  const s = new THREE.Shape();
  points.forEach(([x, y], i) => (i === 0 ? s.moveTo(x, y) : s.lineTo(x, y)));
  s.closePath();
  const h = new THREE.Path();
  [...points].reverse().forEach(([x, y], i) => (i === 0 ? h.moveTo(x * holeScale, y * holeScale) : h.lineTo(x * holeScale, y * holeScale)));
  h.closePath();
  s.holes.push(h);
  return s;
}

function buildShapeGeometries(): THREE.BufferGeometry[] {
  const extrude = (shape: THREE.Shape, curveSegments = 12) => {
    const g = new THREE.ExtrudeGeometry(shape, {
      depth: 0.22,
      bevelEnabled: true,
      bevelThickness: 0.07,
      bevelSize: 0.06,
      bevelSegments: 3,
      curveSegments,
    });
    g.center();
    g.computeVertexNormals();
    return g;
  };
  // triangle outline
  const tri: Array<[number, number]> = [];
  for (let i = 0; i < 3; i++) {
    const a = Math.PI / 2 + (i * Math.PI * 2) / 3;
    tri.push([Math.cos(a), Math.sin(a)]);
  }
  const triangle = extrude(outlineShape(tri, 0.52));
  // square outline
  const square = extrude(outlineShape([[-0.8, -0.8], [0.8, -0.8], [0.8, 0.8], [-0.8, 0.8]], 0.6));
  // ring
  const ringShape = new THREE.Shape();
  ringShape.absarc(0, 0, 0.9, 0, Math.PI * 2, false);
  const hole = new THREE.Path();
  hole.absarc(0, 0, 0.56, 0, Math.PI * 2, true);
  ringShape.holes.push(hole);
  const ring = extrude(ringShape, 48);
  // cross (X): a plus sign rotated 45 degrees
  const w = 0.24;
  const l = 0.95;
  const plus: Array<[number, number]> = [
    [-w, l], [w, l], [w, w], [l, w], [l, -w], [w, -w], [w, -l], [-w, -l], [-w, -w], [-l, -w], [-l, w], [-w, w],
  ];
  const cs = new THREE.Shape();
  plus.forEach(([x, y], i) => {
    const c = Math.SQRT1_2;
    const rx = (x - y) * c;
    const ry = (x + y) * c;
    if (i === 0) cs.moveTo(rx, ry);
    else cs.lineTo(rx, ry);
  });
  cs.closePath();
  const cross = extrude(cs);
  return [triangle, square, ring, cross];
}

let glowTex: THREE.Texture | null = null;
function radialTexture(): THREE.Texture {
  if (glowTex) return glowTex;
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const g = c.getContext('2d')!;
  const grd = g.createRadialGradient(64, 64, 0, 64, 64, 64);
  grd.addColorStop(0, 'rgba(255,255,255,1)');
  grd.addColorStop(0.18, 'rgba(255,255,255,0.85)');
  grd.addColorStop(0.45, 'rgba(255,255,255,0.25)');
  grd.addColorStop(1, 'rgba(255,255,255,0)');
  g.fillStyle = grd;
  g.fillRect(0, 0, 128, 128);
  glowTex = new THREE.CanvasTexture(c);
  return glowTex;
}

// Ashima 3D simplex noise (MIT)
const NOISE_GLSL = /* glsl */ `
vec3 mod289(vec3 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 mod289(vec4 x){return x-floor(x*(1.0/289.0))*289.0;}
vec4 permute(vec4 x){return mod289(((x*34.0)+1.0)*x);}
vec4 taylorInvSqrt(vec4 r){return 1.79284291400159-0.85373472095314*r;}
float snoise(vec3 v){
  const vec2 C=vec2(1.0/6.0,1.0/3.0);const vec4 D=vec4(0.0,0.5,1.0,2.0);
  vec3 i=floor(v+dot(v,C.yyy));vec3 x0=v-i+dot(i,C.xxx);
  vec3 g=step(x0.yzx,x0.xyz);vec3 l=1.0-g;vec3 i1=min(g.xyz,l.zxy);vec3 i2=max(g.xyz,l.zxy);
  vec3 x1=x0-i1+C.xxx;vec3 x2=x0-i2+C.yyy;vec3 x3=x0-D.yyy;
  i=mod289(i);
  vec4 p=permute(permute(permute(i.z+vec4(0.0,i1.z,i2.z,1.0))+i.y+vec4(0.0,i1.y,i2.y,1.0))+i.x+vec4(0.0,i1.x,i2.x,1.0));
  float n_=0.142857142857;vec3 ns=n_*D.wyz-D.xzx;
  vec4 j=p-49.0*floor(p*ns.z*ns.z);vec4 x_=floor(j*ns.z);vec4 y_=floor(j-7.0*x_);
  vec4 x=x_*ns.x+ns.yyyy;vec4 y=y_*ns.x+ns.yyyy;vec4 h=1.0-abs(x)-abs(y);
  vec4 b0=vec4(x.xy,y.xy);vec4 b1=vec4(x.zw,y.zw);
  vec4 s0=floor(b0)*2.0+1.0;vec4 s1=floor(b1)*2.0+1.0;vec4 sh=-step(h,vec4(0.0));
  vec4 a0=b0.xzyw+s0.xzyw*sh.xxyy;vec4 a1=b1.xzyw+s1.xzyw*sh.zzww;
  vec3 p0=vec3(a0.xy,h.x);vec3 p1=vec3(a0.zw,h.y);vec3 p2=vec3(a1.xy,h.z);vec3 p3=vec3(a1.zw,h.w);
  vec4 norm=taylorInvSqrt(vec4(dot(p0,p0),dot(p1,p1),dot(p2,p2),dot(p3,p3)));
  p0*=norm.x;p1*=norm.y;p2*=norm.z;p3*=norm.w;
  vec4 m=max(0.6-vec4(dot(x0,x0),dot(x1,x1),dot(x2,x2),dot(x3,x3)),0.0);m=m*m;
  return 42.0*dot(m*m,vec4(dot(p0,x0),dot(p1,x1),dot(p2,x2),dot(p3,x3)));
}
float fbm(vec3 p){float f=0.0;float a=0.5;for(int i=0;i<4;i++){f+=a*snoise(p);p*=2.03;a*=0.5;}return f;}
`;

function makeFireballMaterial(inner: boolean): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFade: { value: 1 },
      uHeat: { value: 1 },
      uErode: { value: 0 },
      uSeed: { value: Math.random() * 100 },
    },
    vertexShader: /* glsl */ `
      uniform float uTime; uniform float uSeed;
      varying vec3 vN; varying vec3 vView; varying float vNoise; varying vec3 vLocal;
      ${NOISE_GLSL}
      void main(){
        vec3 p = position;
        float n = fbm(normalize(position) * ${inner ? '2.6' : '1.7'} + vec3(uSeed, uTime * 1.6, -uTime * 0.9));
        vNoise = n;
        p += normal * n * ${inner ? '0.22' : '0.38'};
        vLocal = p;
        vec4 mv = modelViewMatrix * vec4(p, 1.0);
        vView = normalize(-mv.xyz);
        vN = normalize(normalMatrix * normal);
        gl_Position = projectionMatrix * mv;
      }`,
    fragmentShader: /* glsl */ `
      uniform float uFade; uniform float uHeat; uniform float uTime; uniform float uSeed; uniform float uErode;
      varying vec3 vN; varying vec3 vView; varying float vNoise; varying vec3 vLocal;
      ${NOISE_GLSL}
      void main(){
        float facing = clamp(dot(normalize(vN), normalize(vView)), 0.0, 1.0);
        float detail = fbm(vLocal * 3.2 + vec3(uSeed, -uTime * 2.2, uTime));
        float t = clamp(0.5 + vNoise * 0.9 + detail * 0.35, 0.0, 1.0);
        // white-hot core -> electric cyan -> deep blue -> violet-black edges
        vec3 deep = vec3(0.05, 0.12, 0.55);
        vec3 mid = vec3(0.12, 0.48, 1.0);
        vec3 hot = vec3(0.55, 0.9, 1.0);
        vec3 white = vec3(1.0);
        float h = t * uHeat;
        vec3 col = mix(deep, mid, smoothstep(0.1, 0.45, h));
        col = mix(col, hot, smoothstep(0.45, 0.75, h));
        col = mix(col, white, smoothstep(0.82, 1.0, h) * ${inner ? '0.9' : '0.25'});
        // turbulent body: dense in the middle, wispy toward the silhouette, and it tears apart over time
        float body = ${inner ? 'pow(facing, 1.4)' : 'pow(facing, 1.1) * (0.45 + 0.55 * t)'};
        float tear = smoothstep(uErode - 0.15, uErode + 0.25, t * 0.75 + facing * 0.45);
        float a = body * uFade * tear;
        gl_FragColor = vec4(col * (${inner ? '2.0' : '1.15'}) * a, a);
      }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
  });
}

function makeRingMaterial(color: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color.clone() }, uFade: { value: 1 }, uWidth: { value: 0.08 } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uFade; uniform float uWidth; varying vec2 vUv;
      void main(){
        float r = length(vUv - 0.5) * 2.0;
        float band = smoothstep(1.0 - uWidth * 2.5, 1.0 - uWidth, r) * (1.0 - smoothstep(1.0 - uWidth * 0.4, 1.0, r));
        float inner = smoothstep(0.2, 1.0, r) * 0.18;
        float a = (band + inner * band + inner * 0.4) * uFade;
        gl_FragColor = vec4(mix(uColor, vec3(1.0), band * 0.5) * a * 1.8, a);
      }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

function makeRayMaterial(color: THREE.Color): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    uniforms: { uColor: { value: color.clone() }, uFade: { value: 1 } },
    vertexShader: /* glsl */ `varying vec2 vUv; void main(){ vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }`,
    fragmentShader: /* glsl */ `
      uniform vec3 uColor; uniform float uFade; varying vec2 vUv;
      void main(){
        float across = 1.0 - abs(vUv.x - 0.5) * 2.0;
        float along = (1.0 - vUv.y) * smoothstep(0.0, 0.08, vUv.y);
        float a = pow(across, 3.0) * along * uFade;
        gl_FragColor = vec4(mix(uColor, vec3(1.0), pow(across, 8.0)) * a * 1.6, a);
      }`,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });
}

export class ShapeBurst {
  public readonly group = new THREE.Group();
  private shapeMeshes: THREE.InstancedMesh[] = [];
  private shapes: ShapeParticle[] = [];
  private freeSlots: number[][] = [[], [], [], []];
  private glow: GlowPoint[] = [];
  private glowGeo: THREE.BufferGeometry;
  private glowPos: Float32Array;
  private glowCol: Float32Array;
  private glowSize: Float32Array;
  private glowPoints: THREE.Points;
  private fireOuter: THREE.Mesh;
  private fireInner: THREE.Mesh;
  private fireOuterMat = makeFireballMaterial(false);
  private fireInnerMat = makeFireballMaterial(true);
  private fireAge = 99;
  private firePos = new THREE.Vector3();
  private rings: Ring[] = [];
  private rays: Ray[] = [];
  private pending: PendingBurst[] = [];
  private time = 0;
  private active = false;
  private dummy = new THREE.Object3D();
  private tmpQ = new THREE.Quaternion();
  private tmpV = new THREE.Vector3();
  private fieldDir = new THREE.Vector3(0, 0, 1);
  /** Light the caller should add to the scene flash (0..1) */
  public flash = 0;

  constructor() {
    this.group.name = 'shape-burst';
    const geos = buildShapeGeometries();
    for (let k = 0; k < 4; k++) {
      const mat = new THREE.MeshStandardMaterial({ color: 0xbfd4ff, metalness: 0.4, roughness: 0.16 });
      mat.onBeforeCompile = (shader) => {
        // self-lit in the instance colour so the shapes glow but still show their bevel highlights
        shader.fragmentShader = shader.fragmentShader.replace(
          '#include <emissivemap_fragment>',
          `#include <emissivemap_fragment>
           #ifdef USE_COLOR
             // inner glow plus a bright fresnel rim so edges and bevels sparkle
             float rimF = pow(1.0 - clamp(abs(dot(normalize(normal), normalize(vViewPosition))), 0.0, 1.0), 2.2);
             totalEmissiveRadiance = vColor.rgb * 0.55 + mix(vColor.rgb, vec3(1.0), 0.35) * rimF * 1.6;
           #endif`
        );
      };
      const im = new THREE.InstancedMesh(geos[k], mat, SHAPES_PER_KIND);
      im.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      im.setColorAt(0, new THREE.Color(1, 1, 1));
      im.count = SHAPES_PER_KIND;
      im.frustumCulled = false;
      this.dummy.scale.setScalar(0);
      this.dummy.updateMatrix();
      for (let i = 0; i < SHAPES_PER_KIND; i++) {
        im.setMatrixAt(i, this.dummy.matrix);
        this.freeSlots[k].push(i);
      }
      this.shapeMeshes.push(im);
      this.group.add(im);
    }

    this.glowGeo = new THREE.BufferGeometry();
    this.glowPos = new Float32Array(GLOW_POINTS * 3);
    this.glowCol = new Float32Array(GLOW_POINTS * 3);
    this.glowSize = new Float32Array(GLOW_POINTS);
    this.glowGeo.setAttribute('position', new THREE.BufferAttribute(this.glowPos, 3).setUsage(THREE.DynamicDrawUsage));
    this.glowGeo.setAttribute('color', new THREE.BufferAttribute(this.glowCol, 3).setUsage(THREE.DynamicDrawUsage));
    this.glowGeo.setAttribute('aSize', new THREE.BufferAttribute(this.glowSize, 1).setUsage(THREE.DynamicDrawUsage));
    const glowMat = new THREE.ShaderMaterial({
      uniforms: { uMap: { value: radialTexture() }, uScale: { value: 900 } },
      vertexShader: /* glsl */ `
        attribute float aSize; varying vec3 vC; uniform float uScale;
        void main(){ vC = color; vec4 mv = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = min(512.0, aSize * uScale / max(1.0, -mv.z)); gl_Position = projectionMatrix * mv; }`,
      fragmentShader: /* glsl */ `
        uniform sampler2D uMap; varying vec3 vC;
        void main(){ float a = texture2D(uMap, gl_PointCoord).a; vec3 c = vC * a; float core = smoothstep(0.55, 1.0, a);
          gl_FragColor = vec4(c + vec3(core) * length(vC) * 0.5, a); }`,
      vertexColors: true,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.glowPoints = new THREE.Points(this.glowGeo, glowMat);
    this.glowPoints.frustumCulled = false;
    this.glowPoints.renderOrder = 9;
    this.group.add(this.glowPoints);
    for (let i = 0; i < GLOW_POINTS; i++) {
      this.glow.push({ alive: false, pos: new THREE.Vector3(), vel: new THREE.Vector3(), color: new THREE.Color(), size: 0, age: 0, life: 1, delay: 0, gravity: 0, drag: 0, twinkle: 0 });
    }

    const sphere = new THREE.IcosahedronGeometry(1, 5);
    this.fireOuter = new THREE.Mesh(sphere, this.fireOuterMat);
    this.fireInner = new THREE.Mesh(sphere, this.fireInnerMat);
    this.fireOuter.renderOrder = 7;
    this.fireInner.renderOrder = 8;
    this.fireOuter.visible = this.fireInner.visible = false;
    this.group.add(this.fireOuter, this.fireInner);
    this.group.visible = false;
  }

  /** origin in three.js space; fieldDir points from the net out toward the pitch */
  trigger(origin: THREE.Vector3, fieldDir: THREE.Vector3): void {
    this.clear();
    this.active = true;
    this.group.visible = true;
    this.fieldDir.copy(fieldDir).normalize();
    this.firePos.copy(origin);
    this.fireAge = 0;
    this.fireOuter.visible = this.fireInner.visible = true;
    this.fireOuterMat.uniforms.uSeed.value = Math.random() * 100;
    this.fireInnerMat.uniforms.uSeed.value = Math.random() * 100;
    this.flash = 1;

    // main storm of shapes
    this.emitShapes(origin, 240, 1100, 3300, 1, 0);
    // a slower second wave just after the first
    this.emitShapes(origin, 90, 500, 1500, 0.8, 0.16);
    // hot sparks + big soft glows
    this.emitSparks(origin, 700, 900, 4200, 0);
    this.emitGlows(origin, 60, 0);

    // shockwave rings: ground, upright facing the field, and tilted
    const up = new THREE.Vector3(0, 1, 0);
    this.addRing(origin, up, 0xe0f2fe, 1900, 0.9, 0, 0.06);
    this.addRing(origin, this.fieldDir, 0x38bdf8, 1500, 0.8, 0.05, 0.09);
    this.addRing(origin, new THREE.Vector3(0.5, 0.7, this.fieldDir.z * 0.5).normalize(), 0x60a5fa, 1250, 1.0, 0.12, 0.07);
    this.addRing(origin, new THREE.Vector3(-0.5, 0.7, this.fieldDir.z * 0.5).normalize(), 0x1d4ed8, 1150, 1.1, 0.2, 0.1);
    this.addRing(origin, up, 0x2563eb, 2600, 1.4, 0.32, 0.04);

    // light rays bursting out of the net
    for (let i = 0; i < 26; i++) {
      const dir = new THREE.Vector3((Math.random() - 0.5) * 2, Math.random() * 1.2 - 0.1, 0).normalize();
      dir.addScaledVector(this.fieldDir, 0.6 + Math.random() * 0.9).normalize();
      this.addRay(origin, dir, 900 + Math.random() * 1500, i < 8 ? 0xffffff : PALETTE[i % PALETTE.length], Math.random() * 0.12);
    }

    // delayed secondary bursts out over the field
    for (let k = 0; k < 5; k++) {
      const p = origin.clone()
        .addScaledVector(this.fieldDir, 500 + Math.random() * 900)
        .add(new THREE.Vector3((Math.random() - 0.5) * 1700, 250 + Math.random() * 650, 0));
      this.pending.push({ t: 0.38 + k * 0.13, pos: p, count: 26, speed: 900, sizeMul: 0.6 });
    }
  }

  clear(): void {
    for (const s of this.shapes) if (s.alive) this.killShape(s);
    this.shapes = this.shapes.filter((s) => s.alive);
    for (const g of this.glow) g.alive = false;
    for (const r of this.rings) {
      this.group.remove(r.mesh);
      r.mat.dispose();
      r.mesh.geometry.dispose();
    }
    for (const r of this.rays) {
      this.group.remove(r.mesh);
      r.mat.dispose();
      r.mesh.geometry.dispose();
    }
    this.rings = [];
    this.rays = [];
    this.pending = [];
    this.active = false;
    this.group.visible = false;
  }

  private emitShapes(origin: THREE.Vector3, count: number, minSpeed: number, maxSpeed: number, sizeMul: number, delay: number): void {
    for (let i = 0; i < count; i++) {
      const kind = (i % 4) as ShapeKind;
      const slot = this.freeSlots[kind].pop();
      if (slot === undefined) continue;
      const dir = new THREE.Vector3(Math.random() - 0.5, Math.random() * 0.9 - 0.15, Math.random() - 0.5).normalize();
      dir.addScaledVector(this.fieldDir, 0.85).normalize();
      const speed = minSpeed + Math.pow(Math.random(), 0.7) * (maxSpeed - minSpeed);
      const color = new THREE.Color(PALETTE[Math.floor(Math.random() * PALETTE.length)]);
      if (Math.random() < 0.05) color.setHex(0xe0f2fe);
      this.shapes.push({
        alive: true,
        kind,
        slot,
        pos: origin.clone().add(new THREE.Vector3((Math.random() - 0.5) * 80, (Math.random() - 0.5) * 80, (Math.random() - 0.5) * 80)),
        vel: dir.multiplyScalar(speed),
        axis: new THREE.Vector3(Math.random() - 0.5, Math.random() - 0.5, Math.random() - 0.5).normalize(),
        spin: (Math.random() < 0.5 ? -1 : 1) * (3 + Math.random() * 9),
        angle: Math.random() * Math.PI * 2,
        baseRot: new THREE.Quaternion().setFromEuler(new THREE.Euler(Math.random() * 6.28, Math.random() * 6.28, Math.random() * 6.28)),
        size: (26 + Math.pow(Math.random(), 2.2) * 64) * sizeMul,
        age: 0,
        life: 1.7 + Math.random() * 1.9,
        delay: delay + Math.random() * 0.06,
        color,
        popOnDeath: Math.random() < 0.3,
      });
      this.shapeMeshes[kind].setColorAt(slot, color);
    }
    for (const m of this.shapeMeshes) if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  private spawnGlow(pos: THREE.Vector3, vel: THREE.Vector3, color: number, size: number, life: number, delay: number, gravity: number, drag: number, twinkle = 0): void {
    for (const g of this.glow) {
      if (g.alive) continue;
      g.alive = true;
      g.pos.copy(pos);
      g.vel.copy(vel);
      g.color.setHex(color);
      g.size = size;
      g.age = 0;
      g.life = life;
      g.delay = delay;
      g.gravity = gravity;
      g.drag = drag;
      g.twinkle = twinkle;
      return;
    }
  }

  private emitSparks(origin: THREE.Vector3, count: number, minSpeed: number, maxSpeed: number, delay: number): void {
    for (let i = 0; i < count; i++) {
      this.tmpV.set(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize().addScaledVector(this.fieldDir, 0.5).normalize();
      this.tmpV.multiplyScalar(minSpeed + Math.random() * (maxSpeed - minSpeed));
      const c = i % 5 === 0 ? 0xffffff : PALETTE[i % PALETTE.length];
      this.spawnGlow(origin, this.tmpV, c, 20 + Math.random() * 30, 0.6 + Math.random() * 1.2, delay + Math.random() * 0.1, -520, 1.9);
    }
  }

  private emitGlows(origin: THREE.Vector3, count: number, delay: number): void {
    for (let i = 0; i < count; i++) {
      this.tmpV.set(Math.random() - 0.5, Math.random() - 0.2, Math.random() - 0.5).normalize().addScaledVector(this.fieldDir, 0.4).multiplyScalar(200 + Math.random() * 900);
      this.spawnGlow(origin, this.tmpV, i % 3 ? 0x2563eb : 0x38bdf8, 260 + Math.random() * 420, 0.9 + Math.random() * 0.8, delay, 0, 2.6);
    }
  }

  private addRing(origin: THREE.Vector3, normal: THREE.Vector3, color: number, maxScale: number, life: number, delay: number, width: number): void {
    const mat = makeRingMaterial(new THREE.Color(color));
    mat.uniforms.uWidth.value = width;
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), mat);
    mesh.position.copy(origin);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), normal.clone().normalize());
    mesh.scale.setScalar(0.001);
    mesh.renderOrder = 8;
    this.group.add(mesh);
    this.rings.push({ mesh, mat, age: 0, life, delay, maxScale });
  }

  private addRay(origin: THREE.Vector3, dir: THREE.Vector3, len: number, color: number, delay: number): void {
    const mat = makeRayMaterial(new THREE.Color(color));
    const geo = new THREE.PlaneGeometry(1, 1);
    geo.translate(0, 0.5, 0);
    // two crossed quads so the ray reads from any angle
    const g2 = geo.clone().rotateY(Math.PI / 2);
    const merged = new THREE.BufferGeometry();
    const p1 = geo.getAttribute('position').array as Float32Array;
    const p2 = g2.getAttribute('position').array as Float32Array;
    const u1 = geo.getAttribute('uv').array as Float32Array;
    const pos = new Float32Array(p1.length + p2.length);
    pos.set(p1);
    pos.set(p2, p1.length);
    const uv = new Float32Array(u1.length * 2);
    uv.set(u1);
    uv.set(u1, u1.length);
    const idx = geo.getIndex()!.array as ArrayLike<number>;
    const index: number[] = [];
    for (let i = 0; i < idx.length; i++) index.push(idx[i]);
    for (let i = 0; i < idx.length; i++) index.push(idx[i] + 4);
    merged.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    merged.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
    merged.setIndex(index);
    geo.dispose();
    g2.dispose();
    const mesh = new THREE.Mesh(merged, mat);
    mesh.position.copy(origin);
    mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir);
    mesh.scale.set(30, 0.001, 30);
    mesh.renderOrder = 8;
    this.group.add(mesh);
    this.rays.push({ mesh, mat, age: 0, life: 0.75 + Math.random() * 0.35, delay, len });
  }

  private killShape(s: ShapeParticle): void {
    s.alive = false;
    this.dummy.position.set(0, -99999, 0);
    this.dummy.scale.setScalar(0);
    this.dummy.updateMatrix();
    this.shapeMeshes[s.kind].setMatrixAt(s.slot, this.dummy.matrix);
    this.freeSlots[s.kind].push(s.slot);
  }

  update(dt: number): void {
    if (!this.active) return;
    this.time += dt;
    this.flash = Math.max(0, this.flash - dt * 1.6);

    // fireball: violent expansion then a slow-burning bloom that fades
    if (this.fireAge < 1.8) {
      this.fireAge += dt;
      const t = this.fireAge;
      const grow = 1 - Math.exp(-t * 7.5);
      const outer = 120 + grow * 760 + t * 120;
      const inner = 80 + grow * 430;
      const fade = t < 0.08 ? t / 0.08 : Math.max(0, 1 - (t - 0.08) / 1.55);
      this.fireOuter.position.copy(this.firePos);
      this.fireInner.position.copy(this.firePos);
      this.fireOuter.scale.setScalar(outer);
      this.fireInner.scale.setScalar(inner * (1 - Math.max(0, t - 0.5) * 0.5));
      this.fireOuterMat.uniforms.uTime.value = this.time;
      this.fireInnerMat.uniforms.uTime.value = this.time;
      this.fireOuterMat.uniforms.uFade.value = fade;
      this.fireInnerMat.uniforms.uFade.value = Math.max(0, fade * 1.3 - t * 0.4);
      this.fireOuterMat.uniforms.uHeat.value = Math.max(0.35, 1.2 - t * 0.7);
      this.fireInnerMat.uniforms.uHeat.value = Math.max(0.5, 1.4 - t * 0.8);
      this.fireOuterMat.uniforms.uErode.value = Math.min(1.1, t * 0.75);
      this.fireInnerMat.uniforms.uErode.value = Math.min(1.1, t * 0.9);
      if (this.fireAge >= 1.8) this.fireOuter.visible = this.fireInner.visible = false;
    }

    // pending secondary bursts
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const b = this.pending[i];
      b.t -= dt;
      if (b.t > 0) continue;
      this.pending.splice(i, 1);
      const saveDir = this.fieldDir.clone();
      this.fieldDir.set(0, 0.2, 0);
      this.emitShapes(b.pos, b.count, b.speed * 0.4, b.speed, b.sizeMul, 0);
      this.emitSparks(b.pos, 90, 300, 1300, 0);
      this.fieldDir.copy(saveDir);
      this.spawnGlow(b.pos, new THREE.Vector3(), 0x7dd3fc, 900, 0.45, 0, 0, 0);
      this.addRing(b.pos, new THREE.Vector3(Math.random() - 0.5, 1, Math.random() - 0.5).normalize(), 0xbae6fd, 520, 0.55, 0, 0.1);
      this.flash = Math.max(this.flash, 0.45);
    }

    // shapes
    const dirty = [false, false, false, false];
    for (const s of this.shapes) {
      if (!s.alive) continue;
      if (s.delay > 0) {
        s.delay -= dt;
        continue;
      }
      s.age += dt;
      if (s.age >= s.life) {
        if (s.popOnDeath) {
          for (let k = 0; k < 10; k++) {
            this.tmpV.set(Math.random() - 0.5, Math.random() - 0.2, Math.random() - 0.5).normalize().multiplyScalar(160 + Math.random() * 380);
            this.spawnGlow(s.pos, this.tmpV, s.color.getHex(), 10 + Math.random() * 10, 0.5 + Math.random() * 0.5, 0, -260, 1.2, 1);
          }
        }
        this.killShape(s);
        dirty[s.kind] = true;
        continue;
      }
      const drag = Math.exp(-1.25 * dt);
      s.vel.multiplyScalar(drag);
      s.vel.y -= 380 * dt;
      s.pos.addScaledVector(s.vel, dt);
      const floor = s.size * 0.5;
      if (s.pos.y < floor) {
        s.pos.y = floor;
        s.vel.y = Math.abs(s.vel.y) * 0.45;
        s.vel.x *= 0.8;
        s.vel.z *= 0.8;
        s.spin *= 0.7;
      }
      s.angle += s.spin * dt * (0.35 + 0.65 * Math.min(1, s.vel.length() / 800));
      // pop in with overshoot, hold, then shrink away
      const u = s.age / s.life;
      const popIn = s.age < 0.14 ? 1.25 * Math.sin((s.age / 0.14) * Math.PI * 0.5) : 1 + 0.25 * Math.exp(-(s.age - 0.14) * 9);
      const out = u > 0.7 ? 1 - (u - 0.7) / 0.3 : 1;
      const sc = s.size * popIn * Math.max(0, out);
      this.tmpQ.setFromAxisAngle(s.axis, s.angle).multiply(s.baseRot);
      this.dummy.position.copy(s.pos);
      this.dummy.quaternion.copy(this.tmpQ);
      this.dummy.scale.setScalar(sc);
      this.dummy.updateMatrix();
      this.shapeMeshes[s.kind].setMatrixAt(s.slot, this.dummy.matrix);
      dirty[s.kind] = true;
      // occasional glitter trail off fast shapes
      if (Math.random() < dt * 22 && s.vel.lengthSq() > 500 * 500) {
        this.tmpV.copy(s.vel).multiplyScalar(-0.05);
        this.spawnGlow(s.pos, this.tmpV, s.color.getHex(), 9 + Math.random() * 7, 0.35 + Math.random() * 0.3, 0, -120, 2.0, 1);
      }
    }
    this.shapes = this.shapes.filter((s) => s.alive);
    for (let k = 0; k < 4; k++) if (dirty[k]) this.shapeMeshes[k].instanceMatrix.needsUpdate = true;

    // glow points
    let anyGlow = false;
    for (let i = 0; i < GLOW_POINTS; i++) {
      const g = this.glow[i];
      const o = i * 3;
      if (!g.alive) {
        if (this.glowSize[i] !== 0) this.glowSize[i] = 0;
        continue;
      }
      if (g.delay > 0) {
        g.delay -= dt;
        this.glowSize[i] = 0;
        continue;
      }
      g.age += dt;
      if (g.age >= g.life) {
        g.alive = false;
        this.glowSize[i] = 0;
        continue;
      }
      anyGlow = true;
      g.vel.multiplyScalar(Math.exp(-g.drag * dt));
      g.vel.y += g.gravity * dt;
      g.pos.addScaledVector(g.vel, dt);
      if (g.pos.y < 2) {
        g.pos.y = 2;
        g.vel.y = Math.abs(g.vel.y) * 0.3;
      }
      const u = g.age / g.life;
      const fade = (1 - u) * (1 - u);
      const tw = g.twinkle ? 0.55 + 0.45 * Math.sin(this.time * 38 + i * 1.7) : 1;
      this.glowPos[o] = g.pos.x;
      this.glowPos[o + 1] = g.pos.y;
      this.glowPos[o + 2] = g.pos.z;
      this.glowCol[o] = g.color.r * fade * tw;
      this.glowCol[o + 1] = g.color.g * fade * tw;
      this.glowCol[o + 2] = g.color.b * fade * tw;
      this.glowSize[i] = g.size * (0.6 + 0.4 * (1 - u));
    }
    (this.glowGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.glowGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    (this.glowGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;

    // rings
    for (let i = this.rings.length - 1; i >= 0; i--) {
      const r = this.rings[i];
      if (r.delay > 0) {
        r.delay -= dt;
        r.mesh.visible = false;
        continue;
      }
      r.mesh.visible = true;
      r.age += dt;
      const u = r.age / r.life;
      if (u >= 1) {
        this.group.remove(r.mesh);
        r.mat.dispose();
        r.mesh.geometry.dispose();
        this.rings.splice(i, 1);
        continue;
      }
      r.mesh.scale.setScalar(Math.max(0.001, r.maxScale * (1 - Math.pow(1 - u, 3))));
      r.mat.uniforms.uFade.value = (1 - u) * (1 - u);
    }

    // rays
    for (let i = this.rays.length - 1; i >= 0; i--) {
      const r = this.rays[i];
      if (r.delay > 0) {
        r.delay -= dt;
        r.mesh.visible = false;
        continue;
      }
      r.mesh.visible = true;
      r.age += dt;
      const u = r.age / r.life;
      if (u >= 1) {
        this.group.remove(r.mesh);
        r.mat.dispose();
        r.mesh.geometry.dispose();
        this.rays.splice(i, 1);
        continue;
      }
      const grow = 1 - Math.pow(1 - Math.min(1, u * 2.2), 3);
      r.mesh.scale.set(30 + 70 * (1 - u), r.len * grow, 30 + 70 * (1 - u));
      r.mat.uniforms.uFade.value = u < 0.1 ? u / 0.1 : (1 - u) * 1.1;
    }

    if (this.shapes.length === 0 && !anyGlow && this.rings.length === 0 && this.rays.length === 0 && this.pending.length === 0 && this.fireAge >= 1.8) {
      this.active = false;
      this.group.visible = false;
    }
  }
}
