import * as THREE from 'three';
import { RL_CONST } from '../physics/constants';
import { SimSnapshot, rlPosToThree, rlRotToThreeMatrix4 } from '../physics/simClient';

/**
 * Generates high-detail Rocket League style metallic paneled ball textures
 * (albedo + bump + emissive LED seams) for crisp spin readability and glossy reflections.
 */
function createBallTextures(): {
  map: THREE.CanvasTexture;
  bumpMap: THREE.CanvasTexture;
  emissiveMap: THREE.CanvasTexture;
} {
  const w = 1024;
  const h = 512;

  const albedoCanvas = document.createElement('canvas');
  albedoCanvas.width = w;
  albedoCanvas.height = h;
  const ctx = albedoCanvas.getContext('2d')!;

  const bumpCanvas = document.createElement('canvas');
  bumpCanvas.width = w;
  bumpCanvas.height = h;
  const bCtx = bumpCanvas.getContext('2d')!;

  const emCanvas = document.createElement('canvas');
  emCanvas.width = w;
  emCanvas.height = h;
  const eCtx = emCanvas.getContext('2d')!;

  // Brushed titanium metallic alloy base
  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, '#f1f5f9');
  grad.addColorStop(0.5, '#cbd5e1');
  grad.addColorStop(1, '#f1f5f9');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);

  bCtx.fillStyle = '#c8c8c8';
  bCtx.fillRect(0, 0, w, h);

  eCtx.fillStyle = '#000000';
  eCtx.fillRect(0, 0, w, h);

  // Dark titanium structural equatorial housing band
  ctx.fillStyle = '#182234';
  ctx.fillRect(0, h * 0.43, w, h * 0.14);
  bCtx.fillStyle = '#404040';
  bCtx.fillRect(0, h * 0.43, w, h * 0.14);

  // Geometric hex panels across both hemispheres (crisp 3D spin readability!)
  const drawPanel = (cx: number, cy: number, r: number) => {
    ctx.beginPath();
    bCtx.beginPath();
    eCtx.beginPath();
    for (let k = 0; k < 6; k++) {
      const a = (k * Math.PI) / 3;
      const px = cx + r * Math.cos(a);
      const py = cy + r * Math.sin(a);
      if (k === 0) {
        ctx.moveTo(px, py);
        bCtx.moveTo(px, py);
        eCtx.moveTo(px, py);
      } else {
        ctx.lineTo(px, py);
        bCtx.lineTo(px, py);
        eCtx.lineTo(px, py);
      }
    }
    ctx.closePath();
    bCtx.closePath();
    eCtx.closePath();

    ctx.fillStyle = '#1e293b';
    ctx.fill();
    ctx.strokeStyle = '#94a3b8';
    ctx.lineWidth = 4;
    ctx.stroke();

    bCtx.fillStyle = '#505050';
    bCtx.fill();
    bCtx.strokeStyle = '#ffffff';
    bCtx.lineWidth = 5;
    bCtx.stroke();

    // Inner illuminated core dot
    ctx.beginPath();
    ctx.arc(cx, cy, r * 0.28, 0, Math.PI * 2);
    ctx.fillStyle = '#e0f2fe';
    ctx.fill();

    eCtx.beginPath();
    eCtx.arc(cx, cy, r * 0.28, 0, Math.PI * 2);
    eCtx.fillStyle = '#38bdf8';
    eCtx.fill();
  };

  for (let i = 0; i < 6; i++) {
    const cx = (i + 0.5) * (w / 6);
    drawPanel(cx, h * 0.24, 42);
    drawPanel(cx, h * 0.76, 42);
  }

  // Meridian recessed seam lines
  ctx.strokeStyle = '#334155';
  ctx.lineWidth = 4;
  bCtx.strokeStyle = '#202020';
  bCtx.lineWidth = 6;
  for (let i = 0; i <= 6; i++) {
    const x = i * (w / 6);
    ctx.beginPath();
    ctx.moveTo(x, 0);
    ctx.lineTo(x, h);
    ctx.stroke();
    bCtx.beginPath();
    bCtx.moveTo(x, 0);
    bCtx.lineTo(x, h);
    bCtx.stroke();
  }

  // Twin glowing equatorial LED rings (Cyan top edge + Orange bottom edge)
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.43);
  ctx.lineTo(w, h * 0.43);
  ctx.stroke();

  eCtx.strokeStyle = '#38bdf8';
  eCtx.lineWidth = 9;
  eCtx.beginPath();
  eCtx.moveTo(0, h * 0.43);
  eCtx.lineTo(w, h * 0.43);
  eCtx.stroke();

  ctx.strokeStyle = '#fb923c';
  ctx.lineWidth = 8;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.57);
  ctx.lineTo(w, h * 0.57);
  ctx.stroke();

  eCtx.strokeStyle = '#f97316';
  eCtx.lineWidth = 9;
  eCtx.beginPath();
  eCtx.moveTo(0, h * 0.57);
  eCtx.lineTo(w, h * 0.57);
  eCtx.stroke();

  // Equatorial glowing dashes
  eCtx.fillStyle = '#ffffff';
  for (let i = 0; i < 12; i++) {
    const x = i * (w / 12) + 18;
    eCtx.fillRect(x, h * 0.488, 36, 12);
    ctx.fillStyle = '#f8fafc';
    ctx.fillRect(x, h * 0.488, 36, 12);
  }

  const map = new THREE.CanvasTexture(albedoCanvas);
  map.colorSpace = THREE.SRGBColorSpace;
  map.anisotropy = 8;

  const bumpMap = new THREE.CanvasTexture(bumpCanvas);
  bumpMap.anisotropy = 4;

  const emissiveMap = new THREE.CanvasTexture(emCanvas);
  emissiveMap.colorSpace = THREE.SRGBColorSpace;

  return { map, bumpMap, emissiveMap };
}

function createSoftShadowTex(): THREE.CanvasTexture {
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 8, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(3, 10, 18, 0.76)');
  g.addColorStop(0.55, 'rgba(3, 10, 18, 0.34)');
  g.addColorStop(1, 'rgba(3, 10, 18, 0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  return new THREE.CanvasTexture(canvas);
}

export class BallRenderer {
  public readonly ballMesh: THREE.Mesh;
  public readonly groundIndicator = new THREE.Group();
  private ballMat: THREE.MeshPhysicalMaterial;
  private ballLight: THREE.PointLight;
  private outerRing: THREE.Mesh;
  private innerDot: THREE.Mesh;
  private groundShadow: THREE.Mesh;
  private velArrow: THREE.ArrowHelper;

  private tmpPos = new THREE.Vector3();
  private tmpMat4 = new THREE.Matrix4();
  private tmpVel = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    const { map, bumpMap, emissiveMap } = createBallTextures();
    // Visual radius = 92.75 UU (matching RL visual shell over 91.25 UU collision sphere + margin)
    const geo = new THREE.SphereGeometry(92.75, 40, 28);
    this.ballMat = new THREE.MeshPhysicalMaterial({
      map,
      bumpMap,
      bumpScale: 2.8,
      emissive: 0xffffff,
      emissiveMap,
      emissiveIntensity: 1.0,
      roughness: 0.24,
      metalness: 0.68,
      clearcoat: 0.85,
      clearcoatRoughness: 0.16,
    });
    this.ballMesh = new THREE.Mesh(geo, this.ballMat);
    this.ballMesh.castShadow = true;
    this.ballMesh.receiveShadow = true;
    scene.add(this.ballMesh);

    // Subtle dynamic ball light illuminating nearby pitch & car hood during dribbles!
    this.ballLight = new THREE.PointLight(0xe0f2fe, 0.9, 520, 1.5);
    scene.add(this.ballLight);

    // Soft drop shadow directly under ball
    const shadowGeo = new THREE.PlaneGeometry(210, 210);
    shadowGeo.rotateX(-Math.PI / 2);
    const shadowMat = new THREE.MeshBasicMaterial({
      map: createSoftShadowTex(),
      transparent: true,
      opacity: 0.72,
      depthWrite: false,
    });
    this.groundShadow = new THREE.Mesh(shadowGeo, shadowMat);
    this.groundShadow.position.y = -0.6;
    this.groundIndicator.add(this.groundShadow);

    // Iconic Rocket League white ground dribble ring
    const outerGeo = new THREE.RingGeometry(83, 93, 48);
    outerGeo.rotateX(-Math.PI / 2);
    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.88,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.outerRing = new THREE.Mesh(outerGeo, outerMat);

    const innerGeo = new THREE.CircleGeometry(18, 28);
    innerGeo.rotateX(-Math.PI / 2);
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.74,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.innerDot = new THREE.Mesh(innerGeo, innerMat);

    this.groundIndicator.add(this.outerRing, this.innerDot);
    this.groundIndicator.renderOrder = 1;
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

  setDebugVisible(visible: boolean): void {
    this.velArrow.visible = visible;
  }

  update(state: SimSnapshot): void {
    rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpPos);
    this.ballMesh.position.copy(this.tmpPos);
    this.ballLight.position.copy(this.tmpPos);

    rlRotToThreeMatrix4(state.ballFwdRL, state.ballRightRL, state.ballUpRL, this.tmpMat4);
    this.ballMesh.quaternion.setFromRotationMatrix(this.tmpMat4);

    // Subtle energy intensification as ball travels faster!
    const ballSpeed = Math.hypot(state.ballVelRL[0], state.ballVelRL[1], state.ballVelRL[2]);
    this.ballMat.emissiveIntensity = 0.85 + Math.min(ballSpeed / 2600, 1.0) * 1.15;
    this.ballLight.intensity = 0.75 + Math.min(ballSpeed / 2600, 1.0) * 1.1;

    // Ground dribble indicator directly beneath ball on z=0 floor
    this.groundIndicator.position.set(this.tmpPos.x, 2.4, this.tmpPos.z);

    const heightAboveRest = Math.max(0, state.ballPosRL[2] - RL_CONST.BALL_REST_Z);
    const t = Math.max(0.18, 1.0 - heightAboveRest / 1400);
    this.innerDot.scale.setScalar(t * 4.25);

    const outerMat = this.outerRing.material as THREE.MeshBasicMaterial;
    outerMat.opacity = Math.max(0.35, 0.9 - heightAboveRest / 2500);

    const shadowMat = this.groundShadow.material as THREE.MeshBasicMaterial;
    shadowMat.opacity = Math.max(0.08, 0.76 * (1 - heightAboveRest / 1400));
    const shadowScale = 1.0 + heightAboveRest / 900;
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
