import * as THREE from 'three';
import { RL_CONST } from '../physics/constants';
import { SimSnapshot, rlPosToThree, rlRotToThreeMatrix4 } from '../physics/simClient';

/**
 * "Carbon Claw" ball (modelled geometry, no textures):
 * a cube-sphere with six big grey domed caps, each scored with a claw mark and hairline cracks,
 * ringed by a ribbed black carbon-fibre band and a raised grey collar. Triangular wedge pieces
 * fill the eight corners between the collars. A few faint lights sit in the gaps around the caps
 * and on the wedges; their colour/intensity follows the material's emissive (cool white in Soccar,
 * goal colour in Heatseeker, team colour in Dropshot).
 *
 * The geometry carries each vertex's cube-face coordinates (`aFace` = u, v, face index);
 * the claw marks, carbon weave, seams and lights are drawn per pixel from those, so they stay crisp.
 */

const BALL_R = 92.75; // visual shell over the 91.25 UU collision sphere

// Radial zones on each cube face (gnomonic face coordinates, 1.0 = middle of a cube edge)
const CAP_R = 0.6;
const GAP_R = 0.645;
const CARBON_R = 0.8;
const COLLAR_R = 0.955;
const SEAM_R = 0.985;

function buildOrbitalBallGeometry(segments = 120): THREE.BufferGeometry {
  const positions: number[] = [];
  const faceCoords: number[] = [];
  const indices: number[] = [];
  // Cube face frames: normal, u axis, v axis
  const faces: Array<[THREE.Vector3, THREE.Vector3, THREE.Vector3]> = [
    [new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0)],
    [new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 0, 1), new THREE.Vector3(0, 1, 0)],
    [new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, -1)],
    [new THREE.Vector3(0, -1, 0), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 0, 1)],
    [new THREE.Vector3(0, 0, 1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0)],
    [new THREE.Vector3(0, 0, -1), new THREE.Vector3(-1, 0, 0), new THREE.Vector3(0, 1, 0)],
  ];
  const smooth = (e0: number, e1: number, x: number) => {
    const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
    return t * t * (3 - 2 * t);
  };
  // Height profile across one face (uu above/below the base radius)
  const profile = (fu: number, fv: number) => {
    const rad = Math.hypot(fu, fv);
    const edge = Math.max(Math.abs(fu), Math.abs(fv));
    const w = 0.012;
    // domed cap
    let h = 1.4 - (rad / CAP_R) * (rad / CAP_R) * 0.9;
    // cap edge drops into the dark gap
    const gap = smooth(CAP_R - w, CAP_R + w, rad) * (1 - smooth(GAP_R - w, GAP_R + w, rad));
    // carbon band: slightly recessed, rounded
    const inCarbon = smooth(GAP_R - w, GAP_R + w, rad) * (1 - smooth(CARBON_R - w, CARBON_R + w, rad));
    const ct = (rad - GAP_R) / (CARBON_R - GAP_R);
    const carbonH = -0.6 + Math.sin(Math.min(1, Math.max(0, ct)) * Math.PI) * 1.4;
    // collar: raised, rounded band
    const inCollar = smooth(CARBON_R - w, CARBON_R + w * 0.5, rad) * (1 - smooth(COLLAR_R - w, COLLAR_R + w, rad));
    const kt = (rad - CARBON_R) / (COLLAR_R - CARBON_R);
    const collarH = 0.9 + Math.sin(Math.min(1, Math.max(0, kt)) * Math.PI) * 1.6;
    // outside the collar: groove, then the wedge pieces
    const outside = smooth(COLLAR_R - w, COLLAR_R + w, rad);
    const seamDip = 1 - smooth(COLLAR_R + w, SEAM_R + w, rad);
    const wedgeH = 0.3 - seamDip * 3.2;
    const capW = 1 - smooth(CAP_R - w, CAP_R + w, rad);
    h = h * capW + gap * -3.6 + inCarbon * carbonH + inCollar * collarH + outside * wedgeH;
    // seams where two faces meet (the corners keep a wedge each side of it)
    h -= smooth(0.975, 0.999, edge) * 2.6;
    return h;
  };
  const p = new THREE.Vector3();
  faces.forEach(([n, u, v], fi) => {
    const base = positions.length / 3;
    for (let j = 0; j <= segments; j++) {
      for (let i = 0; i <= segments; i++) {
        const fu = (i / segments) * 2 - 1;
        const fv = (j / segments) * 2 - 1;
        p.copy(n).addScaledVector(u, fu).addScaledVector(v, fv).normalize();
        const r = BALL_R - 1.2 + profile(fu, fv);
        positions.push(p.x * r, p.y * r, p.z * r);
        faceCoords.push(fu, fv, fi);
      }
    }
    for (let j = 0; j < segments; j++) {
      for (let i = 0; i < segments; i++) {
        const a = base + j * (segments + 1) + i;
        const b = a + 1;
        const c = a + segments + 1;
        const d = c + 1;
        indices.push(a, b, d, a, d, c);
      }
    }
  });
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('aFace', new THREE.Float32BufferAttribute(faceCoords, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

function applyOrbitalBallShading(mat: THREE.MeshPhysicalMaterial): void {
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nattribute vec3 aFace;\nvarying vec3 vFace;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFace = aFace;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vFace;
float ccCarbon;
float ccDark;
float ccLight;
float ccCap;
float ccBand(float x, float a, float b) {
  float w = fwidth(x) * 1.2 + 1e-4;
  return smoothstep(a - w, a + w, x) * (1.0 - smoothstep(b - w, b + w, x));
}
float ccSeg(vec2 p, vec2 a, vec2 b) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  return length(pa - ba * h);
}
// tapered stroke: thick in the middle, sharp at both ends
float ccStroke(vec2 p, vec2 a, vec2 b, float wid) {
  vec2 pa = p - a, ba = b - a;
  float h = clamp(dot(pa, ba) / dot(ba, ba), 0.0, 1.0);
  float d = length(pa - ba * h);
  float t = wid * (0.5 + 0.5 * sin(h * 3.14159));
  float aa = fwidth(d) * 1.2 + 1e-4;
  return 1.0 - smoothstep(t - aa, t + aa, d);
}
float ccLine(vec2 p, vec2 a, vec2 b, float wid) {
  float d = ccSeg(p, a, b);
  float aa = fwidth(d) * 1.0 + 1e-4;
  return 1.0 - smoothstep(wid - aa, wid + aa, d);
}`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec2 uv = vFace.xy;
  float fi = vFace.z;
  float rad = length(uv);
  float edge = max(abs(uv.x), abs(uv.y));
  float ang = atan(uv.y, uv.x);
  float wr = fwidth(rad) * 1.2 + 1e-4;
  ccCap = 1.0 - smoothstep(${CAP_R.toFixed(3)} - wr, ${CAP_R.toFixed(3)} + wr, rad);
  float gap = ccBand(rad, ${CAP_R.toFixed(3)}, ${GAP_R.toFixed(3)});
  ccCarbon = ccBand(rad, ${GAP_R.toFixed(3)}, ${CARBON_R.toFixed(3)});
  float collar = ccBand(rad, ${CARBON_R.toFixed(3)}, ${COLLAR_R.toFixed(3)});
  float seamRing = ccBand(rad, ${COLLAR_R.toFixed(3)}, ${SEAM_R.toFixed(3)});
  float wedge = smoothstep(${SEAM_R.toFixed(3)} - wr, ${SEAM_R.toFixed(3)} + wr, rad);
  float we = fwidth(edge) * 1.2 + 1e-4;
  float faceSeam = smoothstep(0.982 - we, 0.99 + we, edge);

  vec3 capGrey = vec3(0.4, 0.415, 0.445);
  vec3 collarGrey = vec3(0.46, 0.475, 0.5);
  vec3 wedgeGrey = vec3(0.38, 0.395, 0.42);
  vec3 col = capGrey;

  // claw mark + hairline cracks on the cap, turned differently on every face
  float rot = fi * 1.17 + 0.4;
  mat2 R = mat2(cos(rot), -sin(rot), sin(rot), cos(rot));
  vec2 q = R * uv;
  float claw = 0.0;
  claw = max(claw, ccStroke(q, vec2(-0.30, 0.24), vec2(0.02, -0.04), 0.05));
  claw = max(claw, ccStroke(q, vec2(-0.04, -0.03), vec2(0.30, 0.0), 0.042));
  claw = max(claw, ccStroke(q, vec2(-0.04, 0.27), vec2(0.24, 0.13), 0.036));
  claw = max(claw, ccStroke(q, vec2(-0.18, -0.12), vec2(0.06, -0.2), 0.03));
  float crack = 0.0;
  crack = max(crack, ccLine(q, vec2(0.58, 0.16), vec2(0.40, 0.24), 0.0045));
  crack = max(crack, ccLine(q, vec2(0.40, 0.24), vec2(0.30, 0.20), 0.0035));
  crack = max(crack, ccLine(q, vec2(-0.12, -0.58), vec2(-0.06, -0.40), 0.004));
  crack = max(crack, ccLine(q, vec2(-0.06, -0.40), vec2(-0.14, -0.30), 0.003));
  crack = max(crack, ccLine(q, vec2(-0.57, 0.1), vec2(-0.44, 0.02), 0.0035));
  col = mix(col, vec3(0.1, 0.105, 0.12), claw * ccCap);
  col = mix(col, vec3(0.32, 0.33, 0.36), crack * ccCap);
  // faint scuffs on the dome
  float scuff = fract(sin(dot(floor(q * 90.0), vec2(12.9898, 78.233))) * 43758.5453);
  col *= 1.0 - ccCap * step(0.985, scuff) * 0.12;

  // dark gap, carbon band (ribs + diagonal weave), collar, seams, wedges
  float ribs = 0.5 + 0.5 * sin(rad * 260.0);
  float wv = sin(ang * 90.0 + rad * 220.0) * sin(ang * 90.0 - rad * 220.0);
  vec3 carbon = vec3(0.035, 0.037, 0.042) + vec3(0.05) * smoothstep(0.0, 0.9, wv) + vec3(0.03) * ribs;
  col = mix(col, vec3(0.02, 0.021, 0.025), gap);
  col = mix(col, carbon, ccCarbon);
  col = mix(col, collarGrey, collar);
  col = mix(col, vec3(0.06, 0.065, 0.075), seamRing);
  col = mix(col, wedgeGrey, wedge);
  // panel line scored into each corner wedge
  vec2 cu = abs(uv);
  float wedgeLine = ccLine(cu, vec2(0.86, 0.86), vec2(0.99, 0.99), 0.006) * wedge;
  col = mix(col, vec3(0.2, 0.21, 0.24), wedgeLine);
  col = mix(col, vec3(0.03, 0.032, 0.036), faceSeam);

  ccDark = clamp(gap + seamRing + faceSeam, 0.0, 1.0);
  // a few faint lights: dashes in the gap around each cap and a tiny lamp in every corner wedge
  float dash = smoothstep(0.55, 0.75, sin(ang * 6.0 + fi * 0.8));
  float gapLight = ccBand(rad, ${((CAP_R + GAP_R) / 2 - 0.007).toFixed(4)}, ${((CAP_R + GAP_R) / 2 + 0.007).toFixed(4)}) * dash;
  float dl = length(cu - vec2(0.9, 0.9));
  float wl = fwidth(dl) * 1.2 + 1e-4;
  float lamp = (1.0 - smoothstep(0.025 - wl, 0.025 + wl, dl)) * wedge;
  ccLight = gapLight * 0.4 + lamp * 0.32;
  col = mix(col, vec3(0.8, 0.85, 0.9), ccLight * 0.35);
  diffuseColor.rgb *= col;
}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.5, ccCap);
roughnessFactor = mix(roughnessFactor, 0.3, ccCarbon);
roughnessFactor = mix(roughnessFactor, 0.85, ccDark);`
      )
      .replace(
        '#include <metalnessmap_fragment>',
        `#include <metalnessmap_fragment>
metalnessFactor = mix(metalnessFactor, 0.15, ccCap);
metalnessFactor = mix(metalnessFactor, 0.55, ccCarbon);`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
totalEmissiveRadiance *= ccLight;`
      );
  };
  mat.customProgramCacheKey = () => 'carbon-claw-ball-v1';
}

function createSoftShadowTex(): THREE.CanvasTexture {
  const size = 96;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 8, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(2, 7, 14, 0.88)');
  g.addColorStop(0.48, 'rgba(2, 7, 14, 0.56)');
  g.addColorStop(0.76, 'rgba(2, 7, 14, 0.20)');
  g.addColorStop(1, 'rgba(2, 7, 14, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

const HS_HOT_ORANGE = new THREE.Color(0xfff1d6);
const HS_HOT_BLUE = new THREE.Color(0xe0f2ff);

const DOOM_COLOR = new THREE.Color(0xff1f4b);

export class BallRenderer {
  public readonly ballMesh: THREE.Mesh;
  public readonly groundIndicator = new THREE.Group();
  /** Faint vertical line from the ball's underside down to its ground marker (depth cue for aerials) */
  private heightLine!: THREE.Mesh;
  private heightLineMat!: THREE.ShaderMaterial;
  private ballMat: THREE.MeshPhysicalMaterial;
  private energyShell: THREE.Mesh;
  private energyShellMat: THREE.MeshBasicMaterial;
  private outerHalo: THREE.Mesh;
  private outerRing: THREE.Mesh;
  private innerDot: THREE.Mesh;
  private groundShadow: THREE.Mesh;
  private velArrow: THREE.ArrowHelper;

  private tmpPos = new THREE.Vector3();
  private tmpMat4 = new THREE.Matrix4();
  private tmpVel = new THREE.Vector3();
  private tmpColor = new THREE.Color();
  private dissolve = 1.0;
  private debugVisible = false;
  private animTime = 0;
  private doomActive = false;
  /** Snow Day puck (child of the ball mesh so it follows the physics transform) */
  private puck: THREE.Group;

  constructor(scene: THREE.Scene, envMap: THREE.Texture | null = null) {
    // Original "Orbital" ball: six sculpted panels, glowing grooves and hubs (see buildOrbitalBallGeometry)
    const geo = buildOrbitalBallGeometry();
    // Opaque by default so it never gets depth-sorted with the translucent arena glass;
    // it only switches to transparent for the goal-explosion dissolve.
    this.ballMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff,
      emissive: 0xffffff,
      emissiveIntensity: 1.2,
      roughness: 0.42,
      metalness: 0.25,
      clearcoat: 0.35,
      clearcoatRoughness: 0.28,
      envMap,
      envMapIntensity: 0.35,
      transparent: false,
      opacity: 1.0,
    });
    applyOrbitalBallShading(this.ballMat);
    this.ballMesh = new THREE.Mesh(geo, this.ballMat);
    this.ballMesh.castShadow = true;
    this.ballMesh.receiveShadow = false;
    scene.add(this.ballMesh);
    this.puck = buildSnowPuck(envMap);
    this.puck.visible = false;
    this.ballMesh.add(this.puck);

    // Mode-specific energy shell (hidden in Soccar; glows purple/white in Heatseeker & electric team color in Dropshot!)
    const shellGeo = new THREE.IcosahedronGeometry(101, 2);
    this.energyShellMat = new THREE.MeshBasicMaterial({
      color: 0xa855f7,
      wireframe: true,
      transparent: true,
      opacity: 0.0,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });
    this.energyShell = new THREE.Mesh(shellGeo, this.energyShellMat);
    this.energyShell.visible = false;
    scene.add(this.energyShell);

    const shadowGeo = new THREE.PlaneGeometry(224, 224);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: createSoftShadowTex(),
      transparent: true,
      opacity: 0.86,
      depthWrite: false,
    });
    this.groundShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.groundShadow.position.y = -0.8;
    this.groundIndicator.add(this.groundShadow);

    // Subtle dark contrast backing halo so the crisp white RL ball ring pops on every turf surface
    const haloGeo = new THREE.RingGeometry(80, 97, 36);
    haloGeo.rotateX(-Math.PI / 2);
    const haloMat = new THREE.MeshBasicMaterial({
      color: 0x050c18,
      transparent: true,
      opacity: 0.52,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.outerHalo = new THREE.Mesh(haloGeo, haloMat);
    this.outerHalo.position.y = -0.2;

    const outerGeo = new THREE.RingGeometry(84, 93, 36);
    outerGeo.rotateX(-Math.PI / 2);
    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.94,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.outerRing = new THREE.Mesh(outerGeo, outerMat);

    // Height-shrinking inner RL depth disc (full radius on turf -> tight dot near ceiling)
    const innerGeo = new THREE.CircleGeometry(19, 24);
    innerGeo.rotateX(-Math.PI / 2);
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xf8fafc,
      transparent: true,
      opacity: 0.78,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.innerDot = new THREE.Mesh(innerGeo, innerMat);
    this.innerDot.position.y = 0.2;

    this.groundIndicator.add(this.outerHalo, this.outerRing, this.innerDot);

    // Height line: a cylindrical billboard (always faces the camera around the vertical axis),
    // soft-edged and fading out at both ends so it reads as a faint guide rather than a pole.
    const lineGeo = new THREE.PlaneGeometry(1, 1, 1, 1);
    lineGeo.translate(0, 0.5, 0);
    this.heightLineMat = new THREE.ShaderMaterial({
      uniforms: { uOpacity: { value: 0 }, uHeight: { value: 1 }, uColor: { value: new THREE.Color(0xffffff) } },
      vertexShader: `
        uniform float uHeight;
        varying vec2 vUv;
        void main() {
          vUv = uv;
          vec3 base = (modelMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
          vec3 toCam = cameraPosition - base;
          toCam.y = 0.0;
          vec3 side = normalize(vec3(-toCam.z, 0.0, toCam.x) + 1e-5);
          float dist = length(cameraPosition - base);
          // keep roughly 1.5px wide at any distance (clamped so it never gets chunky up close)
          float w = clamp(dist * 0.0021, 3.0, 26.0);
          vec3 wp = base + side * position.x * w + vec3(0.0, position.y * uHeight, 0.0);
          gl_Position = projectionMatrix * viewMatrix * vec4(wp, 1.0);
        }`,
      fragmentShader: `
        uniform float uOpacity;
        uniform float uHeight;
        uniform vec3 uColor;
        varying vec2 vUv;
        void main() {
          float across = 1.0 - abs(vUv.x - 0.5) * 2.0;
          across = smoothstep(0.0, 0.85, across);
          float y = vUv.y * uHeight;
          float ends = smoothstep(0.0, 60.0, y) * smoothstep(0.0, 70.0, uHeight - y);
          // gentle fade toward the ball so the strongest part sits near the ground marker
          float along = mix(1.0, 0.55, vUv.y);
          float a = uOpacity * across * ends * along;
          if (a < 0.003) discard;
          gl_FragColor = vec4(uColor, a);
        }`,
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
    });
    this.heightLine = new THREE.Mesh(lineGeo, this.heightLineMat);
    this.heightLine.frustumCulled = false;
    this.heightLine.renderOrder = 3;
    this.groundIndicator.add(this.heightLine);
    this.groundIndicator.renderOrder = 2;
    scene.add(this.groundIndicator);

    this.velArrow = new THREE.ArrowHelper(
      new THREE.Vector3(0, 1, 0),
      new THREE.Vector3(),
      100,
      0xf59e0b,
      28,
      18
    );
    this.velArrow.visible = false;
    scene.add(this.velArrow);
  }

  public setEnvMap(envMap: THREE.Texture | null): void {
    this.ballMat.envMap = envMap;
    this.ballMat.needsUpdate = true;
  }

  setDebugVisible(visible: boolean): void {
    this.debugVisible = visible;
    this.velArrow.visible = visible;
  }

  update(state: SimSnapshot, dt = 1 / 60): void {
    this.animTime += Math.min(Math.max(dt, 0), 0.1);

    if (state.ballExploded) {
      // Exact RL Ball_TA.Explode dissolve: ground indicator & arrow vanish immediately,
      // mesh dissolves at BallFadeOutSpeed = -3/s (alpha -> 0 in 0.167s inside explosion flash)
      this.groundIndicator.visible = false;
      this.velArrow.visible = false;
      this.energyShell.visible = false;
      const stepDt = Math.min(Math.max(dt, 0), 0.12);
      this.dissolve = Math.max(0, this.dissolve - 3.0 * stepDt);
      const alpha = Math.max(0, Math.min(1, (this.dissolve - 0.5) / 0.214));
      if (alpha <= 0.01) {
        this.ballMesh.visible = false;
        this.ballMesh.castShadow = false;
      } else {
        this.ballMesh.visible = true;
        if (!this.ballMat.transparent) {
          this.ballMat.transparent = true;
          this.ballMat.needsUpdate = true;
        }
        this.ballMat.opacity = alpha;
        this.ballMat.emissiveIntensity = 1.4 + (1 - alpha) * 4.5;
      }
      return;
    }

    // Active ball: restore full visibility if returning from post-goal explosion
    if (this.dissolve < 1.0 || !this.ballMesh.visible) {
      this.dissolve = 1.0;
      this.ballMat.opacity = 1.0;
      if (this.ballMat.transparent) {
        this.ballMat.transparent = false;
        this.ballMat.needsUpdate = true;
      }
      this.ballMesh.visible = true;
      this.ballMesh.castShadow = true;
      this.groundIndicator.visible = true;
      this.velArrow.visible = this.debugVisible;
    }

    // Scale visual shell to match exact mode ball radius (92.75 Soccar/Heatseeker vs 101.7 Dropshot)
    const radiusScale = state.gameMode === 'dropshot' ? 101.7 / 92.75 : state.gameMode === 'hoops' ? 96.3831 / 92.75 : 1.0;
    this.ballMesh.scale.setScalar(radiusScale);
    const isPuck = state.gameMode === 'snowday';
    if (this.puck.visible !== isPuck) {
      this.puck.visible = isPuck;
      this.ballMat.visible = !isPuck;
    }

    rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpPos);
    this.ballMesh.position.copy(this.tmpPos);

    rlRotToThreeMatrix4(state.ballFwdRL, state.ballRightRL, state.ballUpRL, this.tmpMat4);
    this.ballMesh.quaternion.setFromRotationMatrix(this.tmpMat4);

    const ballSpeed = Math.hypot(state.ballVelRL[0], state.ballVelRL[1], state.ballVelRL[2]);

    // Mode-specific emissive & energy shell styling
    if (state.gameMode === 'heatseeker') {
      // Heatseeker: the ball takes the colour of the goal it is homing in on (orange net = +Y,
      // blue net = -Y) and burns hotter toward white as its target speed climbs. Neutral white at kickoff.
      const dir = state.hsTargetDir;
      const heatNorm = Math.max(0, Math.min(1, (state.hsTargetSpeed - 2900) / (4600 - 2900)));
      if (dir > 0) {
        this.tmpColor.setHex(0xff7a1a).lerp(HS_HOT_ORANGE, heatNorm * 0.55);
      } else if (dir < 0) {
        this.tmpColor.setHex(0x2f8bff).lerp(HS_HOT_BLUE, heatNorm * 0.55);
      } else {
        this.tmpColor.setHex(0xe2e8f0);
      }
      this.ballMat.emissive.copy(this.tmpColor);
      this.ballMat.emissiveIntensity = dir === 0 ? 1.0 : 2.2 + heatNorm * 2.2;
      this.energyShell.visible = dir !== 0;
      if (dir !== 0) {
        this.energyShell.position.copy(this.tmpPos);
        this.energyShell.rotation.set(this.animTime * (3.2 + heatNorm * 3.5), this.animTime * (4.1 + heatNorm * 3.2), 0);
        const pulse = 1.02 + Math.sin(this.animTime * (16 + heatNorm * 14)) * 0.04;
        this.energyShell.scale.setScalar(pulse * (1.0 + heatNorm * 0.1));
        this.energyShellMat.color.copy(this.tmpColor);
        this.energyShellMat.opacity = 0.42 + heatNorm * 0.36;
      }
    } else if (state.gameMode === 'dropshot') {
      const dir = state.dsTargetDir;
      const charge = state.dsChargeLevel; // 1, 2, or 3
      const teamHex = dir > 0 ? 0x38bdf8 : dir < 0 ? 0xf97316 : 0xe2e8f0;
      this.ballMat.emissive.setHex(teamHex);
      this.ballMat.emissiveIntensity = dir === 0 ? 0.65 : 1.08 + (charge - 1) * 0.72;

      if (charge >= 2) {
        this.energyShell.visible = true;
        this.energyShell.position.copy(this.tmpPos);
        const spinSpd = charge === 3 ? 6.8 : 3.4;
        this.energyShell.rotation.set(this.animTime * spinSpd, -this.animTime * spinSpd * 0.8, 0);
        const pulse = radiusScale * (charge === 3 ? 1.1 + Math.sin(this.animTime * 28) * 0.06 : 1.03 + Math.sin(this.animTime * 16) * 0.035);
        this.energyShell.scale.setScalar(pulse);
        this.energyShellMat.color.setHex(charge === 3 ? (dir > 0 ? 0xbae6fd : 0xfed7aa) : teamHex);
        this.energyShellMat.opacity = charge === 3 ? 0.68 : 0.38;
      } else if (dir !== 0) {
        // Subtle Stage-1 team energy contour so Blue vs Orange ownership reads unmistakably in Dropshot!
        this.energyShell.visible = true;
        this.energyShell.position.copy(this.tmpPos);
        this.energyShell.rotation.set(this.animTime * 1.4, -this.animTime * 1.1, 0);
        this.energyShell.scale.setScalar(radiusScale * 0.99);
        this.energyShellMat.color.setHex(teamHex);
        this.energyShellMat.opacity = 0.16;
      } else {
        this.energyShell.visible = false;
      }
    } else {
      // Seams glow cool white, brightening with ball speed
      this.ballMat.emissive.setHex(0xdff3ff);
      this.ballMat.emissiveIntensity = 0.9 + Math.min(ballSpeed / 2800, 1.0) * 1.6;
      this.energyShell.visible = false;
    }

    // "About to score": as the ball rolls over the goal line inside the mouth it darkens, its lights
    // shift to a pulsing crimson and it trembles harder the closer it is to going in (visual only).
    const ax = Math.abs(state.ballPosRL[0]);
    const ay = Math.abs(state.ballPosRL[1]);
    const inMouth = ax < 893 + 60 && state.ballPosRL[2] < 642 + 60 && state.gameMode !== 'dropshot' && state.gameMode !== 'hoops';
    const doom = inMouth ? Math.max(0, Math.min(1, (ay - 4960) / (5215 - 4960))) : 0;
    if (doom > 0.001) {
      const pulse = 0.5 + 0.5 * Math.sin(this.animTime * (14 + doom * 26));
      this.ballMat.color.setScalar(1 - 0.82 * doom);
      this.ballMat.emissive.lerp(DOOM_COLOR, doom);
      this.ballMat.emissiveIntensity = this.ballMat.emissiveIntensity * (1 - doom) + (2.5 + pulse * 3) * doom;
      const amp = 1.2 + doom * 4.5;
      this.ballMesh.position.x += (Math.random() - 0.5) * amp;
      this.ballMesh.position.y += (Math.random() - 0.5) * amp;
      this.ballMesh.position.z += (Math.random() - 0.5) * amp;
      this.doomActive = true;
    } else if (this.doomActive) {
      this.ballMat.color.setHex(0xffffff);
      this.doomActive = false;
    }

    this.groundIndicator.position.set(this.tmpPos.x, state.gameMode === 'dropshot' ? 2.4 : 2.5, this.tmpPos.z);

    // Exact RL height-encoded inner circle: shrinks nonlinearly across 0..1950 UU so low & high aerial heights read clearly
    const heightAboveRest = Math.max(0, state.ballPosRL[2] - RL_CONST.BALL_REST_Z);
    const heightNorm = Math.min(heightAboveRest / 1850, 1.0);
    const innerScale = Math.max(0.42, (1.0 - heightNorm * 0.86) * 4.35);
    this.innerDot.scale.setScalar(innerScale);

    const outerMat = this.outerRing.material as THREE.MeshBasicMaterial;
    if (state.gameMode === 'dropshot' && state.dsTargetDir !== 0) {
      outerMat.color.setHex(state.dsTargetDir > 0 ? 0x7dd3fc : 0xfdba74);
    } else if (state.gameMode === 'heatseeker' && state.hsTargetDir !== 0) {
      outerMat.color.setHex(state.hsTargetDir > 0 ? 0xfdba74 : 0x93c5fd);
    } else {
      outerMat.color.setHex(0xffffff);
    }
    outerMat.opacity = Math.max(0.55, 0.96 - heightNorm * 0.36);
    const haloMat = this.outerHalo.material as THREE.MeshBasicMaterial;
    haloMat.opacity = Math.max(0.28, 0.56 - heightNorm * 0.24);

    // Height line from the ball's underside to the ground marker, fading in once the ball is airborne
    const lineTop = this.tmpPos.y - (state.gameMode === 'snowday' ? 32 : 92 * radiusScale) - this.groundIndicator.position.y;
    const lineFade = Math.max(0, Math.min(1, (heightAboveRest - 70) / 220));
    if (lineFade > 0.001 && lineTop > 20) {
      this.heightLine.visible = true;
      this.heightLineMat.uniforms.uHeight.value = lineTop;
      this.heightLineMat.uniforms.uOpacity.value = 0.32 * lineFade;
      this.heightLineMat.uniforms.uColor.value.copy(outerMat.color);
    } else {
      this.heightLine.visible = false;
    }

    const shadowMat = this.groundShadow.material as THREE.MeshBasicMaterial;
    shadowMat.opacity = Math.max(0.12, 0.86 * (1 - heightAboveRest / 1600));
    const shadowScale = (1.0 + heightAboveRest / 850) * radiusScale;
    this.groundShadow.scale.set(shadowScale, 1, shadowScale);

    if (this.velArrow.visible) {
      this.tmpVel.set(-state.ballVelRL[0], state.ballVelRL[2], -state.ballVelRL[1]);
      const spd = this.tmpVel.length();
      if (spd > 20) {
        this.velArrow.position.copy(this.tmpPos);
        this.velArrow.setDirection(this.tmpVel.normalize());
        this.velArrow.setLength(Math.min(spd * 0.25, 600), 28, 18);
      } else {
        this.velArrow.setLength(0.01, 0.01, 0.01);
      }
    }
  }
}

/**
 * Snow Day puck: RocketSim's puck is a cylinder of radius 114.25 UU and height 62.5 UU (local Y = RL up).
 * Original look: dark rubber body, a frosted ice-blue band and a snowflake emblem on both faces.
 */
function buildSnowPuck(envMap: THREE.Texture | null): THREE.Group {
  const R = 114.25;
  const H = 62.5;
  const g = new THREE.Group();
  const cv = document.createElement('canvas');
  cv.width = cv.height = 512;
  const c = cv.getContext('2d')!;
  const grad = c.createRadialGradient(256, 256, 20, 256, 256, 256);
  grad.addColorStop(0, '#1e293b');
  grad.addColorStop(0.75, '#0f172a');
  grad.addColorStop(1, '#020617');
  c.fillStyle = grad;
  c.fillRect(0, 0, 512, 512);
  c.strokeStyle = '#7dd3fc';
  c.lineCap = 'round';
  c.translate(256, 256);
  for (let k = 0; k < 6; k++) {
    c.rotate(Math.PI / 3);
    c.lineWidth = 16;
    c.beginPath();
    c.moveTo(0, 0);
    c.lineTo(0, -150);
    c.stroke();
    c.lineWidth = 11;
    for (const d of [70, 115]) {
      c.beginPath();
      c.moveTo(0, -d);
      c.lineTo(-34, -d - 32);
      c.moveTo(0, -d);
      c.lineTo(34, -d - 32);
      c.stroke();
    }
  }
  c.lineWidth = 10;
  c.beginPath();
  c.arc(0, 0, 222, 0, Math.PI * 2);
  c.stroke();
  const faceTex = new THREE.CanvasTexture(cv);
  faceTex.colorSpace = THREE.SRGBColorSpace;
  faceTex.anisotropy = 8;
  const faceMat = new THREE.MeshStandardMaterial({
    map: faceTex,
    emissive: 0x38bdf8,
    emissiveMap: faceTex,
    emissiveIntensity: 0.6,
    roughness: 0.55,
    metalness: 0.1,
    envMap,
  });
  const rubber = new THREE.MeshStandardMaterial({ color: 0x0b1220, roughness: 0.7, metalness: 0.05, envMap });
  const band = new THREE.MeshStandardMaterial({ color: 0xbae6fd, emissive: 0x38bdf8, emissiveIntensity: 1.1, roughness: 0.25, metalness: 0.4, envMap });
  // body: rubber side with rounded edges via a lathe profile
  const pts: THREE.Vector2[] = [];
  const bevel = 9;
  pts.push(new THREE.Vector2(0, -H / 2));
  for (let i = 0; i <= 6; i++) {
    const a = (Math.PI / 2) * (i / 6);
    pts.push(new THREE.Vector2(R - bevel + Math.sin(a) * bevel, -H / 2 + bevel - Math.cos(a) * bevel));
  }
  for (let i = 0; i <= 6; i++) {
    const a = (Math.PI / 2) * (i / 6);
    pts.push(new THREE.Vector2(R - bevel + Math.cos(a) * bevel, H / 2 - bevel + Math.sin(a) * bevel));
  }
  pts.push(new THREE.Vector2(0, H / 2));
  const body = new THREE.Mesh(new THREE.LatheGeometry(pts, 72), rubber);
  body.castShadow = true;
  g.add(body);
  for (const sy of [1, -1]) {
    const face = new THREE.Mesh(new THREE.CircleGeometry(R - bevel - 1, 72), faceMat);
    face.rotation.x = -sy * Math.PI / 2;
    face.position.y = sy * (H / 2 + 0.3);
    g.add(face);
  }
  const ring = new THREE.Mesh(new THREE.CylinderGeometry(R + 0.8, R + 0.8, H * 0.28, 72, 1, true), band);
  g.add(ring);
  return g;
}
