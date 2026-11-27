import * as THREE from 'three';
import { RL_CONST } from '../physics/constants';
import { SimSnapshot, rlPosToThree, rlRotToThreeMatrix4 } from '../physics/simClient';

function createBallTexture(): THREE.CanvasTexture {
  const w = 512;
  const h = 256;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d')!;

  // Metallic silver-white base with crisp high-contrast hex/panel markings so spin is instantly legible
  ctx.fillStyle = '#e2e8f0';
  ctx.fillRect(0, 0, w, h);

  // Equator & meridian dark bands for clear 3D spin readability
  ctx.fillStyle = '#1e293b';
  ctx.fillRect(0, h * 0.44, w, h * 0.12);

  for (let i = 0; i < 6; i++) {
    const cx = (i + 0.5) * (w / 6);
    ctx.beginPath();
    ctx.arc(cx, h * 0.25, 22, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(cx, h * 0.75, 22, 0, Math.PI * 2);
    ctx.fill();
  }

  // Glowing cyan/amber accent seam rings (iconic Rocket League arena ball vibe)
  ctx.strokeStyle = '#38bdf8';
  ctx.lineWidth = 4;
  ctx.beginPath();
  ctx.moveTo(0, h * 0.44);
  ctx.lineTo(w, h * 0.44);
  ctx.stroke();

  ctx.strokeStyle = '#f97316';
  ctx.beginPath();
  ctx.moveTo(0, h * 0.56);
  ctx.lineTo(w, h * 0.56);
  ctx.stroke();

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 8;
  return tex;
}

export class BallRenderer {
  public readonly ballMesh: THREE.Mesh;
  public readonly groundIndicator = new THREE.Group();
  private outerRing: THREE.Mesh;
  private innerDot: THREE.Mesh;
  private velArrow: THREE.ArrowHelper;

  private tmpPos = new THREE.Vector3();
  private tmpMat4 = new THREE.Matrix4();
  private tmpVel = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    // Visual radius = 92.75 UU (matching RL visual shell over 91.25 UU sphere + margin)
    const geo = new THREE.SphereGeometry(92.75, 28, 22);
    const mat = new THREE.MeshStandardMaterial({
      map: createBallTexture(),
      roughness: 0.35,
      metalness: 0.45,
    });
    this.ballMesh = new THREE.Mesh(geo, mat);
    this.ballMesh.castShadow = true;
    this.ballMesh.receiveShadow = true;
    scene.add(this.ballMesh);

    // Rocket League's iconic ground ball-indicator circle (crucial for dribbling & aerial reads!)
    const outerGeo = new THREE.RingGeometry(82, 92, 40);
    outerGeo.rotateX(-Math.PI / 2);
    const outerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.85,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.outerRing = new THREE.Mesh(outerGeo, outerMat);

    const innerGeo = new THREE.CircleGeometry(18, 24);
    innerGeo.rotateX(-Math.PI / 2);
    const innerMat = new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      opacity: 0.72,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.innerDot = new THREE.Mesh(innerGeo, innerMat);

    this.groundIndicator.add(this.outerRing, this.innerDot);
    scene.add(this.groundIndicator);

    // Debug velocity vector arrow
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

    rlRotToThreeMatrix4(state.ballFwdRL, state.ballRightRL, state.ballUpRL, this.tmpMat4);
    this.ballMesh.quaternion.setFromRotationMatrix(this.tmpMat4);

    // Ground indicator directly beneath ball on z=0 floor (y_three = 2.5 to avoid z-fighting)
    this.groundIndicator.position.set(this.tmpPos.x, 2.5, this.tmpPos.z);

    // Outer ring stays 92 UU radius (matches ball circumference for exact hood-dribble alignment);
    // inner dot expands smoothly toward outer ring as ball approaches the ground!
    const heightAboveRest = Math.max(0, state.ballPosRL[2] - RL_CONST.BALL_REST_Z);
    const t = Math.max(0.18, 1.0 - heightAboveRest / 1400);
    this.innerDot.scale.setScalar(t * 4.2);

    // Slight subtle alpha drop when very high
    const outerMat = this.outerRing.material as THREE.MeshBasicMaterial;
    outerMat.opacity = Math.max(0.35, 0.9 - heightAboveRest / 2500);

    // Debug ball velocity arrow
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
