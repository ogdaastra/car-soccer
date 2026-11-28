import * as THREE from 'three';
import { SimSnapshot, rlPosToThree } from '../physics/simClient';
import { CarRenderer } from './carRenderer';

interface Particle {
  active: boolean;
  pos: THREE.Vector3;
  vel: THREE.Vector3;
  age: number;
  life: number;
  startSize: number;
  endSize: number;
  r: number;
  g: number;
  b: number;
  gravity: number;
  drag: number;
}

interface Shockwave {
  mesh: THREE.Mesh;
  age: number;
  life: number;
  maxScale: number;
}

class RibbonTrail {
  public readonly mesh: THREE.Mesh;
  private points: THREE.Vector3[] = [];
  private readonly maxPts: number;
  private readonly halfWidth: number;
  private positions: Float32Array;
  private colors: Float32Array;
  private baseColor: THREE.Color;
  private tmpSide = new THREE.Vector3();
  private tmpDir = new THREE.Vector3();
  private upVec = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Scene, maxPts: number, halfWidth: number, colorHex: number, opacity = 0.75) {
    this.maxPts = maxPts;
    this.halfWidth = halfWidth;
    this.baseColor = new THREE.Color(colorHex);

    const vertCount = maxPts * 2;
    this.positions = new Float32Array(vertCount * 3);
    this.colors = new Float32Array(vertCount * 3);

    const indices: number[] = [];
    for (let i = 0; i < maxPts - 1; i++) {
      const a = i * 2;
      const b = a + 1;
      const c = a + 2;
      const d = a + 3;
      indices.push(a, b, c, b, d, c);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(this.positions, 3));
    geo.setAttribute('color', new THREE.BufferAttribute(this.colors, 3));
    geo.setIndex(indices);

    const mat = new THREE.MeshBasicMaterial({
      vertexColors: true,
      transparent: true,
      opacity,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });

    this.mesh = new THREE.Mesh(geo, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 4;
    scene.add(this.mesh);
  }

  public setColor(colorHex: number): void {
    this.baseColor.setHex(colorHex);
  }

  public clear(): void {
    this.points.length = 0;
    this.mesh.visible = false;
  }

  public push(point: THREE.Vector3, active: boolean): void {
    if (active) {
      if (this.points.length === 0 || this.points[this.points.length - 1].distanceToSquared(point) > 16) {
        this.points.push(point.clone());
        if (this.points.length > this.maxPts) {
          this.points.shift();
        }
      }
    } else if (this.points.length > 0) {
      this.points.shift();
    }

    const n = this.points.length;
    if (n < 2) {
      this.mesh.visible = false;
      return;
    }

    this.mesh.visible = true;
    const posAttr = this.mesh.geometry.getAttribute('position') as THREE.BufferAttribute;
    const colAttr = this.mesh.geometry.getAttribute('color') as THREE.BufferAttribute;

    for (let i = 0; i < this.maxPts; i++) {
      const idx = Math.min(i, n - 1);
      const p = this.points[idx];
      const pNext = this.points[Math.min(idx + 1, n - 1)];
      const pPrev = this.points[Math.max(idx - 1, 0)];

      this.tmpDir.subVectors(pNext, pPrev);
      if (this.tmpDir.lengthSq() < 1e-4) this.tmpDir.set(0, 0, -1);
      else this.tmpDir.normalize();

      this.tmpSide.crossVectors(this.tmpDir, this.upVec);
      if (this.tmpSide.lengthSq() < 1e-4) this.tmpSide.set(1, 0, 0);
      else this.tmpSide.normalize();

      const t = i < n ? i / (n - 1) : 1.0; // 0 = oldest tail, 1 = newest head
      const w = this.halfWidth * t;
      const fade = t * t;

      const v0 = i * 2;
      const v1 = v0 + 1;

      this.positions[v0 * 3 + 0] = p.x - this.tmpSide.x * w;
      this.positions[v0 * 3 + 1] = p.y - this.tmpSide.y * w;
      this.positions[v0 * 3 + 2] = p.z - this.tmpSide.z * w;

      this.positions[v1 * 3 + 0] = p.x + this.tmpSide.x * w;
      this.positions[v1 * 3 + 1] = p.y + this.tmpSide.y * w;
      this.positions[v1 * 3 + 2] = p.z + this.tmpSide.z * w;

      const r = this.baseColor.r * fade;
      const g = this.baseColor.g * fade;
      const b = this.baseColor.b * fade;

      this.colors[v0 * 3 + 0] = r;
      this.colors[v0 * 3 + 1] = g;
      this.colors[v0 * 3 + 2] = b;
      this.colors[v1 * 3 + 0] = r;
      this.colors[v1 * 3 + 1] = g;
      this.colors[v1 * 3 + 2] = b;
    }

    posAttr.needsUpdate = true;
    colAttr.needsUpdate = true;
  }
}

function createSoftParticleTexture(): THREE.CanvasTexture {
  const size = 64;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d')!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 1, size / 2, size / 2, size / 2);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.35, 'rgba(255,245,220,0.85)');
  g.addColorStop(0.7, 'rgba(255,180,90,0.28)');
  g.addColorStop(1, 'rgba(0,0,0,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

export class VFXManager {
  private readonly maxParticles = 520;
  private particles: Particle[] = [];
  private cursor = 0;

  private particleGeo: THREE.BufferGeometry;
  private particlePos: Float32Array;
  private particleCol: Float32Array;
  private particleSize: Float32Array;
  private particlePoints: THREE.Points;

  private supersonicTrailL: RibbonTrail;
  private supersonicTrailR: RibbonTrail;
  private ballTrail: RibbonTrail;

  private shockwaves: Shockwave[] = [];
  private shockwaveGeo: THREE.RingGeometry;
  private goalSphere: THREE.Mesh;
  private goalSphereAge = -1;
  private goalFlashLight: THREE.PointLight;

  private scene: THREE.Scene;
  private boostSpawnAccum = 0;
  private driftSpawnAccum = 0;
  private scrapeSpawnAccum = 0;

  private tmpCarPos = new THREE.Vector3();
  private tmpCarVel = new THREE.Vector3();
  private tmpCarFwd = new THREE.Vector3();
  private tmpBallPos = new THREE.Vector3();
  private tmpHitPos = new THREE.Vector3();
  private tmpNormal = new THREE.Vector3();

  constructor(scene: THREE.Scene) {
    this.scene = scene;

    // Zero-GC pooled particle buffer rendered via custom size-attenuated additive Points shader
    for (let i = 0; i < this.maxParticles; i++) {
      this.particles.push({
        active: false,
        pos: new THREE.Vector3(),
        vel: new THREE.Vector3(),
        age: 0,
        life: 0.4,
        startSize: 24,
        endSize: 4,
        r: 1,
        g: 0.7,
        b: 0.2,
        gravity: 0,
        drag: 2.0,
      });
    }

    this.particlePos = new Float32Array(this.maxParticles * 3);
    this.particleCol = new Float32Array(this.maxParticles * 3);
    this.particleSize = new Float32Array(this.maxParticles);

    this.particleGeo = new THREE.BufferGeometry();
    this.particleGeo.setAttribute('position', new THREE.BufferAttribute(this.particlePos, 3));
    this.particleGeo.setAttribute('color', new THREE.BufferAttribute(this.particleCol, 3));
    this.particleGeo.setAttribute('aSize', new THREE.BufferAttribute(this.particleSize, 1));

    const particleMat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: createSoftParticleTexture() },
        uPixelRatio: { value: Math.min(window.devicePixelRatio || 1, 2) },
      },
      vertexShader: `
        attribute float aSize;
        varying vec3 vColor;
        uniform float uPixelRatio;
        void main() {
          vColor = color;
          vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
          gl_PointSize = clamp(aSize * uPixelRatio * (460.0 / max(-mvPosition.z, 20.0)), 0.0, 140.0);
          gl_Position = projectionMatrix * mvPosition;
        }
      `,
      fragmentShader: `
        uniform sampler2D uMap;
        varying vec3 vColor;
        void main() {
          vec4 tex = texture2D(uMap, gl_PointCoord);
          if (tex.a < 0.02) discard;
          gl_FragColor = vec4(vColor * tex.rgb, tex.a);
        }
      `,
      transparent: true,
      vertexColors: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    });

    this.particlePoints = new THREE.Points(this.particleGeo, particleMat);
    this.particlePoints.frustumCulled = false;
    this.particlePoints.renderOrder = 6;
    scene.add(this.particlePoints);

    // Dual glowing supersonic rear-wheel ribbon trails
    this.supersonicTrailL = new RibbonTrail(scene, 30, 8.5, 0x38bdf8, 0.85);
    this.supersonicTrailR = new RibbonTrail(scene, 30, 8.5, 0x38bdf8, 0.85);

    // Tapered fast-ball glowing ribbon trail
    this.ballTrail = new RibbonTrail(scene, 24, 34, 0xf8fafc, 0.45);

    // Shared shockwave ring geometry
    this.shockwaveGeo = new THREE.RingGeometry(18, 28, 32);

    // Goal explosion expanding energy sphere + flash light
    const sphereGeo = new THREE.SphereGeometry(1, 24, 16);
    const sphereMat = new THREE.MeshBasicMaterial({
      color: 0xf97316,
      transparent: true,
      opacity: 0,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    this.goalSphere = new THREE.Mesh(sphereGeo, sphereMat);
    this.goalSphere.visible = false;
    this.goalSphere.renderOrder = 7;
    scene.add(this.goalSphere);

    this.goalFlashLight = new THREE.PointLight(0xffffff, 0, 4800, 1.2);
    scene.add(this.goalFlashLight);
  }

  public clearTrails(): void {
    this.supersonicTrailL.clear();
    this.supersonicTrailR.clear();
    this.ballTrail.clear();
    this.goalSphereAge = -1;
    this.goalSphere.visible = false;
    this.goalFlashLight.intensity = 0;
  }

  private spawnParticle(
    pos: THREE.Vector3,
    vel: THREE.Vector3,
    life: number,
    startSize: number,
    endSize: number,
    r: number,
    g: number,
    b: number,
    gravity = 0,
    drag = 2.0
  ): void {
    const p = this.particles[this.cursor];
    this.cursor = (this.cursor + 1) % this.maxParticles;
    p.active = true;
    p.pos.copy(pos);
    p.vel.copy(vel);
    p.age = 0;
    p.life = life;
    p.startSize = startSize;
    p.endSize = endSize;
    p.r = r;
    p.g = g;
    p.b = b;
    p.gravity = gravity;
    p.drag = drag;
  }

  private spawnShockwave(pos: THREE.Vector3, normal: THREE.Vector3, colorHex: number, maxScale: number, life: number): void {
    const mat = new THREE.MeshBasicMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.9,
      blending: THREE.AdditiveBlending,
      side: THREE.DoubleSide,
      depthWrite: false,
    });
    const mesh = new THREE.Mesh(this.shockwaveGeo, mat);
    mesh.position.copy(pos);
    if (normal.lengthSq() > 0.001) {
      mesh.lookAt(pos.clone().add(normal));
    }
    mesh.renderOrder = 7;
    this.scene.add(mesh);
    this.shockwaves.push({ mesh, age: 0, life, maxScale });
  }

  /**
   * Spawns a crisp shockwave ring + radial golden/cyan spark burst at the exact Bullet contact point.
   */
  public triggerBallHit(state: SimSnapshot, intensity01: number): void {
    rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpBallPos);
    const rx = state.lastBallHitRelPosRL[0];
    const ry = state.lastBallHitRelPosRL[1];
    const rz = state.lastBallHitRelPosRL[2];
    const hasRel = rx * rx + ry * ry + rz * rz > 1;
    if (hasRel) {
      rlPosToThree(
        state.ballPosRL[0] + rx,
        state.ballPosRL[1] + ry,
        state.ballPosRL[2] + rz,
        this.tmpHitPos
      );
      this.tmpNormal.subVectors(this.tmpHitPos, this.tmpBallPos).normalize();
    } else {
      this.tmpHitPos.copy(this.tmpBallPos);
      this.tmpNormal.set(0, 1, 0);
    }

    const scale = 2.2 + intensity01 * 4.5;
    this.spawnShockwave(this.tmpHitPos, this.tmpNormal, intensity01 > 0.55 ? 0xfbbf24 : 0x7dd3fc, scale, 0.28);

    const sparkCount = Math.round(12 + intensity01 * 26);
    const v = new THREE.Vector3();
    for (let i = 0; i < sparkCount; i++) {
      v.set(Math.random() - 0.5, Math.random() - 0.35, Math.random() - 0.5).normalize();
      const spd = 280 + Math.random() * (420 + intensity01 * 900);
      v.multiplyScalar(spd);
      const hot = Math.random() > 0.35;
      this.spawnParticle(
        this.tmpHitPos,
        v,
        0.22 + Math.random() * 0.26,
        18 + intensity01 * 14,
        2,
        hot ? 1.0 : 0.35,
        hot ? 0.72 + Math.random() * 0.25 : 0.85,
        hot ? 0.2 : 1.0,
        -600,
        3.2
      );
    }
  }

  /**
   * Triggers a dramatic Rocket League style Goal Explosion erupting out of the scored net!
   */
  public triggerGoalExplosion(state: SimSnapshot): void {
    rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpBallPos);
    const isOrangeNet = state.goalScoredTeam === 1;
    const primaryHex = isOrangeNet ? 0xf97316 : 0x38bdf8;
    const secondaryHex = isOrangeNet ? 0xfef08a : 0xe0f2fe;

    this.goalSphere.position.copy(this.tmpBallPos);
    this.goalSphere.scale.setScalar(40);
    this.goalSphere.visible = true;
    (this.goalSphere.material as THREE.MeshBasicMaterial).color.setHex(primaryHex);
    this.goalSphereAge = 0;

    this.goalFlashLight.position.copy(this.tmpBallPos);
    this.goalFlashLight.color.setHex(primaryHex);
    this.goalFlashLight.intensity = 18;

    // Dual perpendicular shockwave rings bursting out of the goal mouth
    this.spawnShockwave(this.tmpBallPos, new THREE.Vector3(0, 0, 1), secondaryHex, 24, 0.75);
    this.spawnShockwave(this.tmpBallPos, new THREE.Vector3(0, 1, 0), primaryHex, 28, 0.85);

    const colA = new THREE.Color(primaryHex);
    const colB = new THREE.Color(secondaryHex);
    const v = new THREE.Vector3();
    for (let i = 0; i < 120; i++) {
      v.set(Math.random() - 0.5, Math.random() - 0.3, Math.random() - 0.5).normalize();
      // Bias burst slightly back out onto the field so it looks epic from player's camera!
      v.z += isOrangeNet ? 0.45 : -0.45;
      v.normalize().multiplyScalar(550 + Math.random() * 2100);
      const c = i % 3 === 0 ? colB : colA;
      this.spawnParticle(
        this.tmpBallPos,
        v,
        0.7 + Math.random() * 0.9,
        52 + Math.random() * 38,
        4,
        c.r,
        c.g,
        c.b,
        -420,
        1.5
      );
    }
  }

  public update(state: SimSnapshot, carRenderer: CarRenderer, dt: number): void {
    if (dt <= 0) return;

    rlPosToThree(state.carPosRL[0], state.carPosRL[1], state.carPosRL[2], this.tmpCarPos);
    this.tmpCarVel.set(-state.carVelRL[0], state.carVelRL[2], -state.carVelRL[1]);
    this.tmpCarFwd.set(-state.carFwdRL[0], state.carFwdRL[2], -state.carFwdRL[1]).normalize();
    rlPosToThree(state.ballPosRL[0], state.ballPosRL[1], state.ballPosRL[2], this.tmpBallPos);

    // 1. Volumetric glowing Boost Plasma Plumes from twin rear exhausts
    if (state.isBoosting) {
      this.boostSpawnAccum += dt * 110;
      const emitVel = new THREE.Vector3();
      while (this.boostSpawnAccum >= 1) {
        this.boostSpawnAccum -= 1;
        const nozzle = Math.random() > 0.5 ? carRenderer.exhaustWorldLeft : carRenderer.exhaustWorldRight;
        emitVel
          .copy(this.tmpCarVel)
          .multiplyScalar(0.32)
          .addScaledVector(this.tmpCarFwd, -(420 + Math.random() * 340));
        emitVel.x += (Math.random() - 0.5) * 110;
        emitVel.y += (Math.random() - 0.5) * 110;
        emitVel.z += (Math.random() - 0.5) * 110;

        const hotCore = Math.random() > 0.42;
        this.spawnParticle(
          nozzle,
          emitVel,
          0.16 + Math.random() * 0.14,
          hotCore ? 26 : 34,
          6,
          1.0,
          hotCore ? 0.82 : 0.44 + Math.random() * 0.2,
          hotCore ? 0.35 : 0.06,
          60,
          4.5
        );
      }
    } else {
      this.boostSpawnAccum = 0;
    }

    // 2. Powerslide tire drift smoke & sparks when sliding fast on ground
    const speed = this.tmpCarVel.length();
    if (state.isOnGround && state.handbrakeVal > 0.25 && speed > 450) {
      this.driftSpawnAccum += dt * 42;
      const driftVel = new THREE.Vector3();
      while (this.driftSpawnAccum >= 1) {
        this.driftSpawnAccum -= 1;
        const wheelPos = Math.random() > 0.5 ? carRenderer.rearWheelWorldLeft : carRenderer.rearWheelWorldRight;
        driftVel.set((Math.random() - 0.5) * 90, 45 + Math.random() * 60, (Math.random() - 0.5) * 90);
        this.spawnParticle(wheelPos, driftVel, 0.28 + Math.random() * 0.16, 22, 46, 0.72, 0.78, 0.85, 30, 3.0);
      }
    }

    // 3. Body world-contact sparks (when scraping wall/floor/ceiling upside down or landing hard!)
    if (state.worldContact && speed > 360) {
      this.scrapeSpawnAccum += dt * 48;
      const sparkVel = new THREE.Vector3();
      while (this.scrapeSpawnAccum >= 1) {
        this.scrapeSpawnAccum -= 1;
        sparkVel
          .copy(this.tmpCarVel)
          .multiplyScalar(-0.35)
          .add(new THREE.Vector3((Math.random() - 0.5) * 240, 80 + Math.random() * 180, (Math.random() - 0.5) * 240));
        this.spawnParticle(this.tmpCarPos, sparkVel, 0.18 + Math.random() * 0.18, 14, 2, 1.0, 0.8, 0.3, -650, 2.0);
      }
    }

    // 4. Dual Supersonic Rear-Wheel Ribbons
    this.supersonicTrailL.push(carRenderer.rearWheelWorldLeft, state.isSupersonic);
    this.supersonicTrailR.push(carRenderer.rearWheelWorldRight, state.isSupersonic);

    // 5. Fast Ball Motion Ribbon Trail (> 1050 UU/s)
    const ballSpeed = Math.hypot(state.ballVelRL[0], state.ballVelRL[1], state.ballVelRL[2]);
    if (ballSpeed > 1800) {
      this.ballTrail.setColor(state.ballPosRL[1] >= 0 ? 0xf97316 : 0x38bdf8);
    } else {
      this.ballTrail.setColor(0xe2e8f0);
    }
    this.ballTrail.push(this.tmpBallPos, ballSpeed > 1050);

    // 6. Integrate pooled particles & upload to GPU attributes
    for (let i = 0; i < this.maxParticles; i++) {
      const p = this.particles[i];
      if (!p.active) {
        this.particleSize[i] = 0;
        continue;
      }
      p.age += dt;
      if (p.age >= p.life) {
        p.active = false;
        this.particleSize[i] = 0;
        continue;
      }
      const damp = Math.exp(-p.drag * dt);
      p.vel.multiplyScalar(damp);
      p.vel.y += p.gravity * dt;
      p.pos.addScaledVector(p.vel, dt);

      const t = p.age / p.life;
      const fade = 1 - t;
      this.particlePos[i * 3 + 0] = p.pos.x;
      this.particlePos[i * 3 + 1] = p.pos.y;
      this.particlePos[i * 3 + 2] = p.pos.z;
      this.particleCol[i * 3 + 0] = p.r * fade;
      this.particleCol[i * 3 + 1] = p.g * fade;
      this.particleCol[i * 3 + 2] = p.b * fade;
      this.particleSize[i] = p.startSize + (p.endSize - p.startSize) * t;
    }

    (this.particleGeo.getAttribute('position') as THREE.BufferAttribute).needsUpdate = true;
    (this.particleGeo.getAttribute('color') as THREE.BufferAttribute).needsUpdate = true;
    (this.particleGeo.getAttribute('aSize') as THREE.BufferAttribute).needsUpdate = true;

    // 7. Animate shockwave rings
    for (let i = this.shockwaves.length - 1; i >= 0; i--) {
      const sw = this.shockwaves[i];
      sw.age += dt;
      if (sw.age >= sw.life) {
        this.scene.remove(sw.mesh);
        (sw.mesh.material as THREE.Material).dispose();
        this.shockwaves.splice(i, 1);
        continue;
      }
      const t = sw.age / sw.life;
      const easeOut = 1 - (1 - t) * (1 - t);
      sw.mesh.scale.setScalar(1 + easeOut * sw.maxScale);
      (sw.mesh.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.85;
    }

    // 8. Animate goal explosion blast sphere & light flash
    if (this.goalSphereAge >= 0) {
      this.goalSphereAge += dt;
      const duration = 0.85;
      if (this.goalSphereAge >= duration) {
        this.goalSphereAge = -1;
        this.goalSphere.visible = false;
        this.goalFlashLight.intensity = 0;
      } else {
        const t = this.goalSphereAge / duration;
        const ease = 1 - Math.pow(1 - t, 3);
        this.goalSphere.scale.setScalar(40 + ease * 1100);
        (this.goalSphere.material as THREE.MeshBasicMaterial).opacity = (1 - t) * 0.52;
        this.goalFlashLight.intensity = (1 - t) * (1 - t) * 18;
      }
    }
  }
}
