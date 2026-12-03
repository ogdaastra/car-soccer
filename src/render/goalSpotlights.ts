import * as THREE from 'three';

/**
 * Searchlight beams that fire up from the stadium rim when a goal is scored and
 * sweep across the sky for a few seconds. Purely additive, no lights involved,
 * so they cost a handful of draw calls and nothing per-pixel beyond the cones.
 */

const BEAM_LENGTH = 26000;
const LIFE = 6.2;
const FADE_IN = 0.35;
const FADE_OUT = 1.8;

const beamVert = /* glsl */ `
  varying float vAlong;
  varying vec3 vNormalW;
  varying vec3 vPosW;
  void main() {
    vAlong = uv.y;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vPosW = wp.xyz;
    vNormalW = normalize(mat3(modelMatrix) * normal);
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const beamFrag = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform float uTime;
  varying float vAlong;
  varying vec3 vNormalW;
  varying vec3 vPosW;
  void main() {
    vec3 v = normalize(cameraPosition - vPosW);
    // soft edges: brightest where we look through the middle of the cone
    float edge = abs(dot(normalize(vNormalW), v));
    edge = pow(edge, 1.6);
    // hot near the lamp, fading out high in the sky
    float along = pow(1.0 - vAlong, 1.7);
    float core = exp(-vAlong * 18.0) * 0.6;
    // slow drifting haze bands so the beam reads as light through air
    float haze = 0.82 + 0.18 * sin(vAlong * 38.0 - uTime * 1.7);
    float a = (edge * along * haze + core * edge) * uIntensity;
    gl_FragColor = vec4(uColor * a, 1.0);
  }
`;

interface Beam {
  group: THREE.Group;
  cone: THREE.Mesh;
  lamp: THREE.Mesh;
  mat: THREE.ShaderMaterial;
  lampMat: THREE.MeshBasicMaterial;
  baseAz: number;
  sweep: number;
  speed: number;
  phase: number;
  tilt: number;
  tiltSwing: number;
}

export class GoalSpotlights {
  public readonly group = new THREE.Group();
  private beams: Beam[] = [];
  private readonly spots: Array<[number, number]> = [];
  private age = -1;
  private time = 0;
  private strength = 1;
  private readonly up = new THREE.Vector3(0, 1, 0);
  private readonly dir = new THREE.Vector3();

  constructor() {
    this.group.name = 'goal-spotlights';
    this.group.visible = false;
    const coneGeo = new THREE.CylinderGeometry(1500, 70, BEAM_LENGTH, 28, 1, true);
    coneGeo.translate(0, BEAM_LENGTH / 2, 0);
    const lampGeo = new THREE.SphereGeometry(95, 16, 10);

    // Eight lamps on the stadium rim: four corners and two along each side.
    const rimY = 2300;
    const spots = this.spots;
    spots.push(
      [4700, 5900], [-4700, 5900], [4700, -5900], [-4700, -5900],
      [5200, 2200], [-5200, 2200], [5200, -2200], [-5200, -2200],
    );
    spots.forEach(([x, z], i) => {
      const mat = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(0xffffff) },
          uIntensity: { value: 0 },
          uTime: { value: 0 },
        },
        vertexShader: beamVert,
        fragmentShader: beamFrag,
        transparent: true,
        depthWrite: false,
        blending: THREE.AdditiveBlending,
        side: THREE.DoubleSide,
        fog: false,
      });
      const cone = new THREE.Mesh(coneGeo, mat);
      cone.frustumCulled = false;
      cone.renderOrder = 6;
      const lampMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        fog: false,
      });
      const lamp = new THREE.Mesh(lampGeo, lampMat);
      const group = new THREE.Group();
      group.position.set(x, rimY, z);
      group.add(cone, lamp);
      this.group.add(group);
      // point outwards-and-up, then sweep back and forth across the sky
      const baseAz = Math.atan2(z, x) + (i % 2 === 0 ? 0.5 : -0.5);
      this.beams.push({
        group, cone, lamp, mat, lampMat,
        baseAz,
        sweep: 0.9 + (i % 3) * 0.25,
        speed: 0.7 + (i % 4) * 0.12,
        phase: i * 1.37,
        tilt: 0.32 + (i % 3) * 0.06,
        tiltSwing: 0.12,
      });
    });
  }

  /** team 0 = blue, 1 = orange. */
  trigger(team: number): void {
    const teamCol = new THREE.Color(team === 1 ? 0xff8a2a : 0x3ab4ff);
    const white = new THREE.Color(0xfff7ea);
    this.beams.forEach((b, i) => {
      const c = i % 2 === 0 ? teamCol.clone().lerp(white, 0.35) : white.clone().lerp(teamCol, 0.25);
      this.teamCols[i] = c.clone();
      (b.mat.uniforms.uColor.value as THREE.Color).copy(c);
      b.lampMat.color.copy(c).lerp(white, 0.5);
    });
    this.age = 0;
    this.group.visible = true;
  }

  /** Brightness multiplier (beams wash out in daylight, so we push them harder then). */
  setStrength(s: number): void {
    this.strength = s;
  }

  /** Move the lamps out with the stands when the stadium is pushed back (snow map). */
  setRimScale(s: number): void {
    this.beams.forEach((b, i) => {
      const [x, z] = this.spots[i];
      b.group.position.set(x * s, b.group.position.y, z * s);
    });
  }

  private readonly teamCols: THREE.Color[] = [];
  private overriding = false;

  /** Recolour the beams for a themed goal explosion (null restores the team colours). */
  setOverride(c: THREE.Color | null): void {
    if (!c) {
      if (this.overriding) {
        this.beams.forEach((b, i) => {
          const tc = this.teamCols[i];
          if (!tc) return;
          (b.mat.uniforms.uColor.value as THREE.Color).copy(tc);
          b.lampMat.color.copy(tc).lerp(this.white, 0.5);
        });
      }
      this.overriding = false;
      return;
    }
    this.overriding = true;
    this.beams.forEach((b, i) => {
      const k = i % 2 === 0 ? 0.15 : 0.4;
      (b.mat.uniforms.uColor.value as THREE.Color).copy(c).lerp(this.white, k);
      b.lampMat.color.copy(c).lerp(this.white, 0.5);
    });
  }

  private readonly white = new THREE.Color(0xfff7ea);

  clear(): void {
    this.age = -1;
    this.group.visible = false;
  }

  get active(): boolean {
    return this.age >= 0;
  }

  update(dt: number): void {
    if (this.age < 0) return;
    this.age += dt;
    this.time += dt;
    if (this.age >= LIFE) {
      this.clear();
      return;
    }
    const fadeIn = Math.min(1, this.age / FADE_IN);
    const fadeOut = Math.min(1, (LIFE - this.age) / FADE_OUT);
    const env = fadeIn * fadeIn * (3 - 2 * fadeIn) * fadeOut;
    for (let i = 0; i < this.beams.length; i++) {
      const b = this.beams[i];
      // lamps power on one after another
      const stagger = Math.min(1, Math.max(0, (this.age - i * 0.05) / FADE_IN));
      const k = env * stagger;
      const t = this.time * b.speed + b.phase;
      const az = b.baseAz + Math.sin(t) * b.sweep;
      const tilt = b.tilt + Math.sin(t * 1.3 + 0.7) * b.tiltSwing;
      this.dir.set(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az));
      b.cone.quaternion.setFromUnitVectors(this.up, this.dir);
      b.mat.uniforms.uIntensity.value = 0.42 * k * this.strength;
      b.mat.uniforms.uTime.value = this.time;
      b.lampMat.opacity = Math.min(1, 1.2 * k);
    }
  }
}
