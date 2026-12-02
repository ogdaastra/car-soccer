import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { RL_CONST } from '../physics/constants';
import { SimSnapshot, rlPosToThree, rlRotToThreeMatrix4 } from '../physics/simClient';
import rlBallGlbUrl from '../assets/rl_ball.glb?url';

/**
 * Generates crisp Rocket League style metallic paneled ball textures
 * (albedo + emissive LED seams) at 512x256 for fast upload and clean spin readability.
 */
function createBallTextures(): {
  map: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
} {
  const w = 512;
  const h = 256;

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = w;
  albedoCanvas.height = h;
  const ctx = albedoCanvas.getContext('2d')!;

  const emCanvas = document.createElement('canvas');
  emCanvas.width = w;
  emCanvas.height = h;
  const eCtx = emCanvas.getContext('2d')!;

  // Brushed matte-satin composite base (less glare, crisper spin readability in Day & Night!)
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#cfd8e3');
  grad.addColorStop(0.5, '#b6c3d2');
  grad.addColorStop(1, '#cfd8e3');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  // Subtle brushed composite grain so the surface reads tactile instead of chrome-shiny
  for (let i = 0; i < 4200; i++) {
    const x = (i * 1973 + (i % 9) * 17) % w;
    const y = (i * 3187 + (i % 7) * 13) % h;
    ctx.fillStyle = i % 2 === 0 ? 'rgba(255,255,255,0.06)' : 'rgba(15,23,42,0.07)';
    ctx.fillRect(x, y, 4, 1);
  }

  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, w, h);

  // Matte dark graphite equatorial housing band
  ctx.fillStyle = '#1f2b3d';
  ctx.fillRect(0, h * 0.43, w, h * 0.14);

  const drawPanel = (cx: number, cy: number, r: number) => {
    ctx.beginPath();
    eCtx.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3;
      const px = cx + r * Math.cos(a);
      const py = cy + r * Math.sin(a);
      if (k === 0) {
        ctx.moveTo(px, py);
        eCtx.moveTo(px, py);
      } else {
        ctx.lineTo(px, py);
        eCtx.lineTo(px, py);
      }
    }
    ctx.closePath();
    eCtx.closePath();

    ctx.fillStyle = '#243247';
    ctx.fill();
    ctx.strokeStyle = '#64748b';
    ctx.lineWidth = 2.6;
    ctx.stroke();

    // Inner bevel accent
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.3, 0, Math.PI * 2);
    ctx.fillStyle = '#dbeafe';
    ctx.fill();

    eCtx.beginPath();
    eCtx.arc(cx, cy, r * 0.3, 0, Math.PI * 2);
    eCtx.fillStyle = '#38bdf8';
    eCtx.fill();
  };

  for (let i = 0; i < 6; i++) {
    const cx = (i + 0.5) * (w / 6);
    drawPanel(cx, h * 0.24, 21);
    drawPanel(cx, h * 0.76, 21);
  }

  ctx.strokeStyle = '#475569';
  ctx.lineWidth = 2.4;
  for (let i = 0; i <= 6; i++) {
    const x = i * (w / 6);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
  }

  // Twin glowing equatorial LED rings (Cyan top edge + Orange bottom edge)
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.43);
  ctx.lineTo(w, h * 0.43);
  ctx.stroke();

  eCtx.strokeStyle = '#38bdf8';
  eCtx.lineWidth = 5;
  eCtx.beginPath();
  eCtx.moveTo(0, h * 0.43);
  eCtx.lineTo(w, h * 0.43);
  eCtx.stroke();

  ctx.strokeStyle = '#fb923c';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.57);
  ctx.lineTo(w, h * 0.57);
  ctx.stroke();

  eCtx.strokeStyle = '#f97316';
  eCtx.lineWidth = 5;
  eCtx.beginPath();
  eCtx.moveTo(0, h * 0.57);
  eCtx.lineTo(w, h * 0.57);
  eCtx.stroke();

  eCtx.fillStyle = '#f1f5f9';
  for (let i = 0; i < 12; i++) {
    const x = i * (w / 12) + 9;
    eCtx.fillRect(x, h * 0.488, 18, 6);
    ctx.fillStyle = '#e2e8f0';
    ctx.fillRect(x, h * 0.488, 18, 6);
  }

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 4;

  const emissiveMap = new THREE.CanvasTexture(emCanvas);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;

  return { map, emissiveMap };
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

export class BallRenderer {
  public readonly ballMesh = new THREE.Group();
  public readonly groundIndicator = new THREE.Group();
  private fallbackMesh: THREE.Mesh;
  private ballMat: THREE.MeshStandardMaterial;
  private glbShellMesh: THREE.Mesh | null = null;
  private glbLightsMesh: THREE.Mesh | null = null;
  private glbShellMat: THREE.MeshStandardMaterial | null = null;
  private glbLightsMat: THREE.MeshStandardMaterial | null = null;
  private envMap: THREE.Texture | null = null;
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
    this.envMap = envMap;
    const { map, emissiveMap } = createBallTextures();
    // Instant procedural fallback sphere while rl_ball.glb (~253 KB) streams in
    const geo = new THREE.SphereGeometry(92.75, 28, 20);
    this.ballMat = new THREE.MeshStandardMaterial({
      map,
      emissive: 0xffffff,
      emissiveMap,
      emissiveIntensity: 0.78,
      roughness: 0.58,
      metalness: 0.20,
      envMap,
      envMapIntensity: 0.36,
      transparent: true,
      opacity: 1.0,
    });
    this.fallbackMesh = new THREE.Mesh(geo, this.ballMat);
    this.fallbackMesh.castShadow = true;
    this.fallbackMesh.receiveShadow = false;
    this.ballMesh.add(this.fallbackMesh);
    scene.add(this.ballMesh);

    this.loadCustomBallModel();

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

  private loadCustomBallModel(): void {
    const loader = new GLTFLoader();
    loader.load(
      rlBallGlbUrl,
      (gltf) => {
        let shellMesh: THREE.Mesh | null = null;
        let lightsMesh: THREE.Mesh | null = null;
        gltf.scene.traverse((obj) => {
          const m = obj as THREE.Mesh;
          if (!m.isMesh) return;
          if (m.name === 'BallShell' || m.parent?.name === 'BallShell') shellMesh = m;
          else if (m.name === 'BallLights' || m.parent?.name === 'BallLights') lightsMesh = m;
        });

        const sMesh = shellMesh as THREE.Mesh | null;
        const lMesh = lightsMesh as THREE.Mesh | null;
        if (!sMesh) return;

        const origShellMat = sMesh.material as THREE.MeshStandardMaterial;
        const shellMap = origShellMat?.map ?? null;
        if (shellMap) {
          shellMap.anisotropy = 4;
          shellMap.needsUpdate = true;
        }

        this.glbShellMat = new THREE.MeshStandardMaterial({
          map: shellMap,
          color: 0xffffff,
          emissive: 0xffffff,
          emissiveMap: shellMap,
          emissiveIntensity: 0.38,
          roughness: 0.52,
          metalness: 0.18,
          envMap: this.envMap,
          envMapIntensity: 0.68,
          transparent: true,
          opacity: 1.0,
        });
        this.glbShellMesh = new THREE.Mesh(sMesh.geometry, this.glbShellMat);
        this.glbShellMesh.castShadow = true;
        this.glbShellMesh.receiveShadow = false;
        this.ballMesh.add(this.glbShellMesh);

        if (lMesh) {
          this.glbLightsMat = new THREE.MeshStandardMaterial({
            color: 0x7ef7c8,
            emissive: 0x38f2b8,
            emissiveIntensity: 1.85,
            roughness: 0.18,
            metalness: 0.08,
            envMap: this.envMap,
            envMapIntensity: 0.55,
            transparent: true,
            opacity: 1.0,
          });
          this.glbLightsMesh = new THREE.Mesh(lMesh.geometry, this.glbLightsMat);
          this.glbLightsMesh.castShadow = false;
          this.glbLightsMesh.receiveShadow = false;
          this.ballMesh.add(this.glbLightsMesh);
        }

        // Hide procedural fallback once the authentic 3D RL ball is mounted!
        this.fallbackMesh.visible = false;
        this.fallbackMesh.castShadow = false;
      },
      undefined,
      (err) => {
        console.warn('[BallRenderer] Failed to load rl_ball.glb, keeping procedural ball:', err);
      }
    );
  }

  public setEnvMap(envMap: THREE.Texture | null): void {
    this.envMap = envMap;
    this.ballMat.envMap = envMap;
    this.ballMat.needsUpdate = true;
    if (this.glbShellMat) {
      this.glbShellMat.envMap = envMap;
      this.glbShellMat.needsUpdate = true;
    }
    if (this.glbLightsMat) {
      this.glbLightsMat.envMap = envMap;
      this.glbLightsMat.needsUpdate = true;
    }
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
        if (this.glbShellMesh) this.glbShellMesh.castShadow = false;
        else this.fallbackMesh.castShadow = false;
      } else {
        this.ballMesh.visible = true;
        this.ballMat.opacity = alpha;
        this.ballMat.emissiveIntensity = 1.4 + (1 - alpha) * 4.5;
        if (this.glbShellMat) {
          this.glbShellMat.opacity = alpha;
          this.glbShellMat.emissive.setHex(0xffffff);
          this.glbShellMat.emissiveIntensity = 0.8 + (1 - alpha) * 3.5;
        }
        if (this.glbLightsMat) {
          this.glbLightsMat.opacity = alpha;
          this.glbLightsMat.emissiveIntensity = 2.0 + (1 - alpha) * 4.0;
        }
      }
      return;
    }

    // Active ball: restore full visibility if returning from post-goal explosion
    if (this.dissolve < 1.0 || !this.ballMesh.visible) {
      this.dissolve = 1.0;
      this.ballMat.opacity = 1.0;
      if (this.glbShellMat) this.glbShellMat.opacity = 1.0;
      if (this.glbLightsMat) this.glbLightsMat.opacity = 1.0;
      this.ballMesh.visible = true;
      if (this.glbShellMesh) this.glbShellMesh.castShadow = true;
      else this.fallbackMesh.castShadow = true;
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
    if (state.gameMode === 'heatseeker' && state.hsTargetDir !== 0) {
      const heatNorm = Math.max(0, Math.min(1, (state.hsTargetSpeed - 2900) / (4600 - 2900)));
      // Iconic RL Heatseeker progression: Vivid Electric Purple -> Hot Neon Magenta -> Blazing White-Violet
      if (heatNorm < 0.5) {
        this.tmpColor.setHex(0xa855f7).lerp(new THREE.Color(0xec4899), heatNorm * 2);
      } else {
        this.tmpColor.setHex(0xec4899).lerp(new THREE.Color(0xfdf4ff), (heatNorm - 0.5) * 2);
      }
      this.ballMat.emissive.copy(this.tmpColor);
      this.ballMat.emissiveIntensity = 1.65 + heatNorm * 1.55;
      if (this.glbShellMat) {
        this.glbShellMat.emissive.copy(this.tmpColor);
        this.glbShellMat.emissiveIntensity = 0.52 + heatNorm * 0.45;
      }
      if (this.glbLightsMat) {
        this.glbLightsMat.color.copy(this.tmpColor);
        this.glbLightsMat.emissive.copy(this.tmpColor);
        this.glbLightsMat.emissiveIntensity = 2.4 + heatNorm * 2.0;
      }
      this.energyShell.visible = true;
      this.energyShell.position.copy(this.tmpPos);
      this.energyShell.rotation.set(this.animTime * (3.2 + heatNorm * 3.5), this.animTime * (4.1 + heatNorm * 3.2), 0);
      const pulse = 1.02 + Math.sin(this.animTime * (16 + heatNorm * 14)) * 0.04;
      this.energyShell.scale.setScalar(pulse * (1.0 + heatNorm * 0.1));
      this.energyShellMat.color.copy(this.tmpColor);
      this.energyShellMat.opacity = 0.42 + heatNorm * 0.36;
    } else if (state.gameMode === 'dropshot') {
      const dir = state.dsTargetDir;
      const charge = state.dsChargeLevel; // 1, 2, or 3
      const teamHex = dir > 0 ? 0x38bdf8 : dir < 0 ? 0xf97316 : 0xe2e8f0;
      this.ballMat.emissive.setHex(teamHex);
      this.ballMat.emissiveIntensity = dir === 0 ? 0.65 : 1.08 + (charge - 1) * 0.72;
      if (this.glbShellMat) {
        this.glbShellMat.emissive.setHex(dir === 0 ? 0xffffff : teamHex);
        this.glbShellMat.emissiveIntensity = dir === 0 ? 0.38 : 0.45 + (charge - 1) * 0.25;
      }
      if (this.glbLightsMat) {
        this.glbLightsMat.color.setHex(teamHex);
        this.glbLightsMat.emissive.setHex(teamHex);
        this.glbLightsMat.emissiveIntensity = dir === 0 ? 1.4 : 2.0 + (charge - 1) * 1.1;
      }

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
      this.ballMat.emissive.setHex(0xffffff);
      this.ballMat.emissiveIntensity = 0.68 + Math.min(ballSpeed / 2800, 1.0) * 0.62;
      if (this.glbShellMat) {
        this.glbShellMat.emissive.setHex(0xffffff);
        this.glbShellMat.emissiveIntensity = 0.38 + Math.min(ballSpeed / 3000, 1.0) * 0.16;
      }
      if (this.glbLightsMat) {
        this.glbLightsMat.color.setHex(0x7ef7c8);
        this.glbLightsMat.emissive.setHex(0x38f2b8);
        this.glbLightsMat.emissiveIntensity = 1.65 + Math.min(ballSpeed / 2600, 1.0) * 1.25;
      }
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
      outerMat.color.setHex(0xe879f9);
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
