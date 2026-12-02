import * as THREE from 'three';
import { RL_CONST } from '../physics/constants';
import { SimSnapshot, rlPosToThree, rlRotToThreeMatrix4 } from '../physics/simClient';

/**
 * Original geodesic "panel ball" look, drawn procedurally in the fragment shader (no UV seams, crisp at any
 * distance): 12 dark pentagon panels + 20 satin-silver hexagon panels (the Voronoi cells of an icosahedron's
 * 12 vertices + 20 face centres), separated by recessed seams that glow. The glow colour/intensity is driven
 * by the material's emissive (white in Soccar, heat colours in Heatseeker, team colours in Dropshot).
 */
function geodesicSites(): THREE.Vector3[] {
  const ico = new THREE.IcosahedronGeometry(1, 0);
  const pos = ico.getAttribute('position');
  const verts: THREE.Vector3[] = [];
  const key = (v: THREE.Vector3) => `${v.x.toFixed(4)},${v.y.toFixed(4)},${v.z.toFixed(4)}`;
  const seen = new Set<string>();
  const faces: THREE.Vector3[] = [];
  for (let i = 0; i < pos.count; i += 3) {
    const a = new THREE.Vector3().fromBufferAttribute(pos, i);
    const b = new THREE.Vector3().fromBufferAttribute(pos, i + 1);
    const c = new THREE.Vector3().fromBufferAttribute(pos, i + 2);
    for (const v of [a, b, c]) {
      const k = key(v);
      if (!seen.has(k)) {
        seen.add(k);
        verts.push(v.clone().normalize());
      }
    }
    faces.push(a.add(b).add(c).normalize());
  }
  ico.dispose();
  // First 12 = pentagon centres, next 20 = hexagon centres
  return [...verts.slice(0, 12), ...faces.slice(0, 20)];
}

function applyGeodesicPanels(mat: THREE.MeshStandardMaterial): void {
  const sites = geodesicSites();
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSites = { value: sites };
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vBallObj;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvBallObj = position;');
    shader.fragmentShader = shader.fragmentShader
      .replace(
        '#include <common>',
        `#include <common>
varying vec3 vBallObj;
uniform vec3 uSites[32];
float gbSeam;
float gbPent;
float gbCore;`
      )
      .replace(
        '#include <color_fragment>',
        `#include <color_fragment>
{
  vec3 n = normalize(vBallObj);
  float best = -2.0; float second = -2.0; int bestI = 0;
  for (int i = 0; i < 32; i++) {
    float d = dot(n, uSites[i]);
    if (d > best) { second = best; best = d; bestI = i; }
    else if (d > second) { second = d; }
  }
  float edge = best - second;                       // 0 on a seam, grows toward the panel centre
  float aa = fwidth(edge) * 1.2 + 1e-4;
  gbSeam = 1.0 - smoothstep(0.006, 0.006 + aa, edge);
  float bevel = 1.0 - smoothstep(0.012, 0.05, edge);
  gbPent = bestI < 12 ? 1.0 : 0.0;
  gbCore = gbPent * smoothstep(0.985, 0.992, best); // small glowing hub at each pentagon centre
  vec3 hexCol = vec3(0.80, 0.83, 0.87);
  vec3 pentCol = vec3(0.10, 0.12, 0.16);
  vec3 panel = mix(hexCol, pentCol, gbPent);
  panel *= 1.0 - bevel * 0.22;                      // soft inner bevel toward each seam
  panel = mix(panel, vec3(0.03, 0.035, 0.045), gbSeam);
  diffuseColor.rgb *= panel;
}`
      )
      .replace(
        '#include <roughnessmap_fragment>',
        `#include <roughnessmap_fragment>
roughnessFactor = mix(roughnessFactor, 0.32, gbPent * (1.0 - gbSeam));`
      )
      .replace(
        '#include <emissivemap_fragment>',
        `#include <emissivemap_fragment>
totalEmissiveRadiance *= clamp(gbSeam + gbCore * 1.4, 0.0, 1.6);`
      );
  };
  mat.customProgramCacheKey = () => 'geodesic-ball-v1';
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

export class BallRenderer {
  public readonly ballMesh: THREE.Mesh;
  public readonly groundIndicator = new THREE.Group();
  private ballMat: THREE.MeshStandardMaterial;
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

  constructor(scene: THREE.Scene, envMap: THREE.Texture | null = null) {
    // Visual radius = 92.75 UU (visual shell over the 91.25 UU collision sphere + margin)
    const geo = new THREE.SphereGeometry(92.75, 48, 32);
    // Satin composite panels with glowing seams (geodesic pattern drawn in-shader, see applyGeodesicPanels)
    this.ballMat = new THREE.MeshStandardMaterial({
      color: 0xffffff,
      emissive: 0xffffff,
      emissiveIntensity: 1.2,
      roughness: 0.46,
      metalness: 0.35,
      envMap,
      envMapIntensity: 0.55,
      transparent: true,
      opacity: 1.0,
    });
    applyGeodesicPanels(this.ballMat);
    this.ballMesh = new THREE.Mesh(geo, this.ballMat);
    this.ballMesh.castShadow = true;
    this.ballMesh.receiveShadow = false;
    scene.add(this.ballMesh);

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
        this.ballMat.opacity = alpha;
        this.ballMat.emissiveIntensity = 1.4 + (1 - alpha) * 4.5;
      }
      return;
    }

    // Active ball: restore full visibility if returning from post-goal explosion
    if (this.dissolve < 1.0 || !this.ballMesh.visible) {
      this.dissolve = 1.0;
      this.ballMat.opacity = 1.0;
      this.ballMesh.visible = true;
      this.ballMesh.castShadow = true;
      this.groundIndicator.visible = true;
      this.velArrow.visible = this.debugVisible;
    }

    // Scale visual shell to match exact mode ball radius (92.75 Soccar/Heatseeker vs 101.7 Dropshot)
    const radiusScale = state.gameMode === 'dropshot' ? 101.7 / 92.75 : 1.0;
    this.ballMesh.scale.setScalar(radiusScale);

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
