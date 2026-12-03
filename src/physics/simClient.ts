import * as THREE from 'three';
import { GameModeId, gameModeToInt, intToGameMode } from './constants';

declare const __WASM_VERSION__: string;

export interface CarControlsInput {
  throttle: number;  // -1..1
  steer: number;     // -1..1 (+1 = right)
  pitch: number;     // -1..1 (-1 = nose down / forward dodge, +1 = nose up / backflip)
  yaw: number;       // -1..1 (+1 = yaw right)
  roll: number;      // -1..1 (+1 = roll right)
  jump: boolean;
  boost: boolean;
  handbrake: boolean;
}

export interface ArenaGeometryData {
  verticesUU: Float32Array;
  indices: Uint32Array;
  surfaceTags: Uint8Array;
}

export interface ArenaBundleData {
  soccar: ArenaGeometryData;
  dropshot: ArenaGeometryData | null;
  dropshotTilePositions: Float32Array; // 140 * 2 floats [x, y] in RL UU (0..69 Blue, 70..139 Orange)
}

export interface WheelDebug {
  hardPointRL: [number, number, number];
  contactPointRL: [number, number, number];
  inContact: boolean;
  radius: number;
  suspensionLength: number;
  steerAngle: number;
}

export interface BoostPadSnapshot {
  x: number;
  y: number;
  z: number;
  isBig: boolean;
  cooldown: number; // 0 = active
}

export interface MultiCarState {
  slot: number;
  team: 0 | 1;
  bodyIndex: number;
  paintIndex: number;
  posRL: [number, number, number];
  velRL: [number, number, number];
  angVelRL: [number, number, number];
  fwdRL: [number, number, number];
  rightRL: [number, number, number];
  upRL: [number, number, number];
  boost: number;
  isOnGround: boolean;
  isSupersonic: boolean;
  isJumping: boolean;
  hasJumped: boolean;
  hasDoubleJumped: boolean;
  hasFlipped: boolean;
  isFlipping: boolean;
  isBoosting: boolean;
  isDemoed: boolean;
  isAutoFlipping: boolean;
  demoRespawnTimer: number;
  forwardSpeedUU: number;
  wheelSusp: [number, number, number, number];
  wheelSteer: [number, number, number, number];
  lastBallHitTick: number;
  handbrakeVal: number;
  worldContact: boolean;
  worldContactNormalRL: [number, number, number];
  hasFlipOrJump: boolean;
  hasFlipReset: boolean;
}

export interface SimSnapshot {
  tickCount: number;
  carPosRL: [number, number, number];
  carVelRL: [number, number, number];
  carAngVelRL: [number, number, number];
  // Column vectors of RocketSim RotMat (forward, right, up)
  carFwdRL: [number, number, number];
  carRightRL: [number, number, number];
  carUpRL: [number, number, number];
  carBoost: number;
  isOnGround: boolean;
  isSupersonic: boolean;
  isJumping: boolean;
  hasJumped: boolean;
  hasDoubleJumped: boolean;
  hasFlipped: boolean;
  isFlipping: boolean;
  airTimeSinceJump: number;
  hasFlipOrJump: boolean;
  hasFlipReset: boolean;
  handbrakeVal: number;
  isBoosting: boolean;
  flipTime: number;
  wheelsWithContact: [boolean, boolean, boolean, boolean];
  wheels: [WheelDebug, WheelDebug, WheelDebug, WheelDebug];
  ballPosRL: [number, number, number];
  ballVelRL: [number, number, number];
  ballAngVelRL: [number, number, number];
  ballFwdRL: [number, number, number];
  ballRightRL: [number, number, number];
  ballUpRL: [number, number, number];
  goalScoredTeam: number; // -1 none, 0 blue net, 1 orange net
  goalSpeedKmh: number;
  hitboxSize: [number, number, number];
  hitboxOffset: [number, number, number];
  lastBallHitTick: number;
  lastBallHitExtraVel: [number, number, number];
  infiniteBoost: boolean;
  carBodyIndex: number;
  forwardSpeedUU: number;
  isAutoFlipping: boolean;
  airTime: number;
  boostPads: BoostPadSnapshot[];
  worldContact: boolean;
  worldContactNormalRL: [number, number, number];
  lastBallHitRelPosRL: [number, number, number];
  supersonicTime: number;
  ballExploded: boolean;
  goalExplosionActive: boolean;
  goalExplosionOriginRL: [number, number, number];
  goalExplosionRadius: number;
  goalExplosionLifeTime: number;
  goalExplosionHitCar: boolean;
  postGoalTicks: number;
  postGoalTimeDilation: number;
  groundNormalRL: [number, number, number];
  isDemoed: boolean;
  demoRespawnTimer: number;
  lastTouchSlot: number;
  carCount: number;
  cars: MultiCarState[];
  // GameMode, Heatseeker & Dropshot state
  gameMode: GameModeId;
  hsTargetSpeed: number;     // 2900..4600 UU/s in Heatseeker
  hsTargetDir: number;       // -1 = Blue net, 0 = neutral, +1 = Orange net
  dsChargeLevel: number;     // 1 = normal (1 tile), 2 = charged (7 tiles), 3 = supercharged (19 tiles)
  dsAbsorbedForce: number;   // 0..11000+ UU/s
  dsTargetDir: number;       // -1 = Blue half, 0 = neutral, +1 = Orange half
  ballRadius: number;        // 91.25 Soccar/Heatseeker vs 100.26 Dropshot
  dropshotTiles: Uint8Array; // 140 bytes: 0 = intact, 1 = damaged, 2 = broken
}

export function createEmptyMultiCar(slot: number): MultiCarState {
  return {
    slot,
    team: 0,
    bodyIndex: 0,
    paintIndex: 0,
    posRL: [0, -1800, 17],
    velRL: [0, 0, 0],
    angVelRL: [0, 0, 0],
    fwdRL: [0, 1, 0],
    rightRL: [-1, 0, 0],
    upRL: [0, 0, 1],
    boost: 100,
    isOnGround: true,
    isSupersonic: false,
    isJumping: false,
    hasJumped: false,
    hasDoubleJumped: false,
    hasFlipped: false,
    isFlipping: false,
    isBoosting: false,
    isDemoed: false,
    isAutoFlipping: false,
    demoRespawnTimer: 0,
    forwardSpeedUU: 0,
    wheelSusp: [20, 20, 20, 20],
    wheelSteer: [0, 0, 0, 0],
    lastBallHitTick: 0,
    handbrakeVal: 0,
    worldContact: false,
    worldContactNormalRL: [0, 0, 1],
    hasFlipOrJump: true,
    hasFlipReset: false,
  };
}

// Coordinate conversion: Rocket League (X left, Y orange-forward, Z up)
// -> Three.js right-handed (X right, Y up, -Z forward):
//    x_three = -x_rl, y_three = z_rl, z_three = -y_rl
export function rlPosToThree(x: number, y: number, z: number, target: THREE.Vector3): THREE.Vector3 {
  return target.set(-x, z, -y);
}

// Converts RocketSim orthonormal RotMat (forward, right, up) to a proper right-handed
// Three.js rotation Matrix4 where local +X = Right, +Y = Up, -Z = Forward (+Z = Rear).
const _xAxis = new THREE.Vector3();
const _yAxis = new THREE.Vector3();
const _zAxis = new THREE.Vector3();

export function rlRotToThreeMatrix4(
  fwd: [number, number, number],
  right: [number, number, number],
  up: [number, number, number],
  target: THREE.Matrix4
): THREE.Matrix4 {
  _xAxis.set(-right[0], right[2], -right[1]);
  _yAxis.set(-up[0], up[2], -up[1]);
  _zAxis.set(fwd[0], -fwd[2], fwd[1]);
  return target.makeBasis(_xAxis, _yAxis, _zAxis);
}

interface EmscriptenModule {
  HEAPF32: Float32Array;
  HEAPU32: Uint32Array;
  HEAPU8: Uint8Array;
  _sim_init: () => number;
  _sim_step: (ticks: number) => void;
  _sim_set_game_mode?: (mode: number) => void;
  _sim_get_game_mode?: () => number;
  _sim_reset_dropshot_tiles?: () => void;
  _sim_set_controls: (
    throttle: number,
    steer: number,
    pitch: number,
    yaw: number,
    roll: number,
    jump: number,
    boost: number,
    handbrake: number
  ) => void;
  _sim_set_sensitivities?: (steerSens: number, aerialSens: number) => void;
  _sim_set_air_pitch_safety?: (enabled: number) => void;
  _sim_set_infinite_boost: (enabled: number) => void;
  _sim_set_dodge_deadzone: (dz: number) => void;
  _sim_set_car_body: (bodyIndex: number) => void;
  _sim_reset_kickoff: (preset: number) => void;
  _sim_clear_goal: () => void;
  _sim_freeplay_action: (actionId: number) => void;
  _sim_get_state_ptr: () => number;
  _sim_get_state_floats: () => number;
  _sim_get_arena_vert_count: () => number;
  _sim_get_arena_verts_ptr: () => number;
  _sim_get_arena_index_count: () => number;
  _sim_get_arena_indices_ptr: () => number;
  _sim_get_arena_tags_ptr: () => number;
  // Dropshot mesh & 140-tile exports
  _sim_get_dropshot_arena_vert_count?: () => number;
  _sim_get_dropshot_arena_verts_ptr?: () => number;
  _sim_get_dropshot_arena_index_count?: () => number;
  _sim_get_dropshot_arena_indices_ptr?: () => number;
  _sim_get_dropshot_arena_tags_ptr?: () => number;
  _sim_get_dropshot_tile_positions_ptr?: () => number;
  _sim_get_dropshot_tiles_ptr?: () => number;
  // Multi-car exports
  _sim_clear_cars?: () => void;
  _sim_add_car?: (team: number, bodyIndex: number) => number;
  _sim_set_local_slot?: (slot: number) => void;
  _sim_set_car_controls?: (
    slot: number,
    throttle: number,
    steer: number,
    pitch: number,
    yaw: number,
    roll: number,
    jump: number,
    boost: number,
    handbrake: number,
    airPitchSafety: number
  ) => void;
  _sim_set_car_config?: (
    slot: number,
    bodyIndex: number,
    dodgeDeadzone: number,
    steerSens: number,
    aerialSens: number
  ) => void;
  _sim_set_cars_frozen?: (frozen: number) => void;
  _sim_set_car_always_demo?: (slot: number, on: number) => void;
  _sim_reset_match_kickoff?: (seed: number) => void;
  _sim_get_car_count?: () => number;
  _sim_get_multi_car_ptr?: () => number;
  _sim_get_multi_car_stride?: () => number;
  _sim_get_last_touch_slot?: () => number;
  _sim_set_ball_state?: (px: number, py: number, pz: number, vx: number, vy: number, vz: number, ax: number, ay: number, az: number) => void;
  _sim_set_car_state?: (px: number, py: number, pz: number, yaw: number, pitch: number, roll: number, vx: number, vy: number, vz: number, boost: number) => void;
}

export class RocketSimClient {
  private mod!: EmscriptenModule;
  private statePtr = 0;
  private stateFloats = 280;
  private multiCarPtr = 0;
  private multiCarStride = 40;
  private dropshotTilesPtr = 0;
  public readonly state: SimSnapshot;

  constructor() {
    const makeWheel = (): WheelDebug => ({
      hardPointRL: [0, 0, 0],
      contactPointRL: [0, 0, 0],
      inContact: false,
      radius: 12.5,
      suspensionLength: 20,
      steerAngle: 0,
    });

    const pads: BoostPadSnapshot[] = [];
    for (let i = 0; i < 34; i++) {
      pads.push({ x: 0, y: 0, z: 70, isBig: i < 6, cooldown: 0 });
    }

    const cars: MultiCarState[] = [];
    for (let i = 0; i < 8; i++) {
      cars.push(createEmptyMultiCar(i));
    }

    this.state = {
      tickCount: 0,
      carPosRL: [0, -1800, 17],
      carVelRL: [0, 0, 0],
      carAngVelRL: [0, 0, 0],
      carFwdRL: [0, 1, 0],
      carRightRL: [-1, 0, 0],
      carUpRL: [0, 0, 1],
      carBoost: 100,
      isOnGround: true,
      isSupersonic: false,
      isJumping: false,
      hasJumped: false,
      hasDoubleJumped: false,
      hasFlipped: false,
      isFlipping: false,
      airTimeSinceJump: 0,
      hasFlipOrJump: true,
      hasFlipReset: false,
      handbrakeVal: 0,
      isBoosting: false,
      flipTime: 0,
      wheelsWithContact: [true, true, true, true],
      wheels: [makeWheel(), makeWheel(), makeWheel(), makeWheel()],
      ballPosRL: [0, 0, 93.15],
      ballVelRL: [0, 0, 0],
      ballAngVelRL: [0, 0, 0],
      ballFwdRL: [1, 0, 0],
      ballRightRL: [0, 1, 0],
      ballUpRL: [0, 0, 1],
      goalScoredTeam: -1,
      goalSpeedKmh: 0,
      hitboxSize: [120.50738, 86.69941, 38.659073],
      hitboxOffset: [13.87566, 0, 20.754988],
      lastBallHitTick: 0,
      lastBallHitExtraVel: [0, 0, 0],
      infiniteBoost: true,
      carBodyIndex: 0,
      forwardSpeedUU: 0,
      isAutoFlipping: false,
      airTime: 0,
      boostPads: pads,
      worldContact: false,
      worldContactNormalRL: [0, 0, 1],
      lastBallHitRelPosRL: [0, 0, 0],
      supersonicTime: 0,
      ballExploded: false,
      goalExplosionActive: false,
      goalExplosionOriginRL: [0, 0, 0],
      goalExplosionRadius: 0,
      goalExplosionLifeTime: 0,
      goalExplosionHitCar: false,
      postGoalTicks: 0,
      postGoalTimeDilation: 1.0,
      groundNormalRL: [0, 0, 1],
      isDemoed: false,
      demoRespawnTimer: 0,
      lastTouchSlot: -1,
      carCount: 1,
      cars,
      gameMode: 'soccar',
      hsTargetSpeed: 0,
      hsTargetDir: 0,
      dsChargeLevel: 1,
      dsAbsorbedForce: 0,
      dsTargetDir: 0,
      ballRadius: 91.24999,
      dropshotTiles: new Uint8Array(140),
    };
  }

  async init(): Promise<ArenaBundleData> {
    const wasmVer =
      typeof __WASM_VERSION__ === 'string' && __WASM_VERSION__.length > 0
        ? __WASM_VERSION__
        : 'dev';
    const loaderUrl = `${import.meta.env.BASE_URL}rocketsim.js?v=${wasmVer}`;
    const imported = await import(/* @vite-ignore */ loaderUrl);
    const createModule = imported.default as (opts?: Record<string, unknown>) => Promise<EmscriptenModule>;

    this.mod = await createModule({
      locateFile: (path: string) => `${import.meta.env.BASE_URL}${path}?v=${wasmVer}`,
    });

    this.mod._sim_init();
    this.statePtr = this.mod._sim_get_state_ptr();
    this.stateFloats = this.mod._sim_get_state_floats();
    this.multiCarPtr = this.mod._sim_get_multi_car_ptr?.() ?? 0;
    this.multiCarStride = this.mod._sim_get_multi_car_stride?.() ?? 40;
    this.dropshotTilesPtr = this.mod._sim_get_dropshot_tiles_ptr?.() ?? 0;
    if (!this.mod._sim_set_game_mode || !this.mod._sim_get_dropshot_arena_vert_count) {
      throw new Error('Loaded outdated rocketsim.wasm missing Heatseeker/Dropshot exports — please hard refresh.');
    }
    this.readState();

    const vertCount = this.mod._sim_get_arena_vert_count();
    const vertsPtr = this.mod._sim_get_arena_verts_ptr();
    const indexCount = this.mod._sim_get_arena_index_count();
    const indicesPtr = this.mod._sim_get_arena_indices_ptr();
    const tagsPtr = this.mod._sim_get_arena_tags_ptr();

    const soccar: ArenaGeometryData = {
      verticesUU: new Float32Array(
        this.mod.HEAPF32.subarray(vertsPtr >> 2, (vertsPtr >> 2) + vertCount * 3)
      ),
      indices: new Uint32Array(
        this.mod.HEAPU32.subarray(indicesPtr >> 2, (indicesPtr >> 2) + indexCount)
      ),
      surfaceTags: new Uint8Array(
        this.mod.HEAPU8.subarray(tagsPtr, tagsPtr + Math.floor(indexCount / 3))
      ),
    };

    let dropshot: ArenaGeometryData | null = null;
    if (
      this.mod._sim_get_dropshot_arena_vert_count &&
      this.mod._sim_get_dropshot_arena_verts_ptr &&
      this.mod._sim_get_dropshot_arena_index_count &&
      this.mod._sim_get_dropshot_arena_indices_ptr &&
      this.mod._sim_get_dropshot_arena_tags_ptr
    ) {
      const dsVerts = this.mod._sim_get_dropshot_arena_vert_count();
      const dsVertsPtr = this.mod._sim_get_dropshot_arena_verts_ptr();
      const dsIdx = this.mod._sim_get_dropshot_arena_index_count();
      const dsIdxPtr = this.mod._sim_get_dropshot_arena_indices_ptr();
      const dsTagsPtr = this.mod._sim_get_dropshot_arena_tags_ptr();
      if (dsVerts > 0 && dsIdx > 0) {
        dropshot = {
          verticesUU: new Float32Array(
            this.mod.HEAPF32.subarray(dsVertsPtr >> 2, (dsVertsPtr >> 2) + dsVerts * 3)
          ),
          indices: new Uint32Array(
            this.mod.HEAPU32.subarray(dsIdxPtr >> 2, (dsIdxPtr >> 2) + dsIdx)
          ),
          surfaceTags: new Uint8Array(
            this.mod.HEAPU8.subarray(dsTagsPtr, dsTagsPtr + Math.floor(dsIdx / 3))
          ),
        };
      }
    }

    let dropshotTilePositions = new Float32Array(140 * 2);
    const dsPosPtr = this.mod._sim_get_dropshot_tile_positions_ptr?.() ?? 0;
    if (dsPosPtr) {
      dropshotTilePositions = new Float32Array(
        this.mod.HEAPF32.subarray(dsPosPtr >> 2, (dsPosPtr >> 2) + 140 * 2)
      );
    }

    return { soccar, dropshot, dropshotTilePositions };
  }

  // --- GameMode Control ---

  setGameMode(mode: GameModeId): void {
    this.mod._sim_set_game_mode?.(gameModeToInt(mode));
    this.readState();
  }

  getGameMode(): GameModeId {
    return intToGameMode(this.mod._sim_get_game_mode?.() ?? 0);
  }

  resetDropshotTiles(): void {
    this.mod._sim_reset_dropshot_tiles?.();
    this.readState();
  }

  // --- Multi-Car Online Match Control ---

  clearCars(): void {
    this.mod._sim_clear_cars?.();
    this.state.carCount = 0;
  }

  addCar(team: 0 | 1, bodyIndex: number): number {
    const slot = this.mod._sim_add_car?.(team, bodyIndex) ?? -1;
    this.readState();
    return slot;
  }

  setLocalSlot(slot: number): void {
    this.mod._sim_set_local_slot?.(slot);
    this.readState();
  }

  setCarControls(slot: number, c: CarControlsInput, airPitchSafety = false): void {
    this.mod._sim_set_car_controls?.(
      slot,
      c.throttle,
      c.steer,
      c.pitch,
      c.yaw,
      c.roll,
      c.jump ? 1 : 0,
      c.boost ? 1 : 0,
      c.handbrake ? 1 : 0,
      airPitchSafety ? 1 : 0
    );
  }

  setCarConfig(
    slot: number,
    bodyIndex: number,
    dodgeDeadzone: number,
    steerSens: number,
    aerialSens: number
  ): void {
    this.mod._sim_set_car_config?.(slot, bodyIndex, dodgeDeadzone, steerSens, aerialSens);
    this.readState();
  }

  /** RuofanGPT boss: this car demolishes any opponent it touches, whatever the speed. */
  setCarAlwaysDemo(slot: number, on: boolean): void {
    this.mod._sim_set_car_always_demo?.(slot, on ? 1 : 0);
  }

  /** Training packs: place the ball (RL units). Returns false on an outdated WASM build. */
  setBallState(pos: [number, number, number], vel: [number, number, number], angVel: [number, number, number] = [0, 0, 0]): boolean {
    if (!this.mod._sim_set_ball_state) return false;
    this.mod._sim_set_ball_state(pos[0], pos[1], pos[2], vel[0], vel[1], vel[2], angVel[0], angVel[1], angVel[2]);
    this.readState();
    return true;
  }

  /** Training packs: place the local car. yaw 0 faces +X, pi/2 faces +Y (toward the orange net). */
  setCarState(pos: [number, number, number], yaw: number, vel: [number, number, number] = [0, 0, 0], boost = 100, pitch = 0, roll = 0): boolean {
    if (!this.mod._sim_set_car_state) return false;
    this.mod._sim_set_car_state(pos[0], pos[1], pos[2], yaw, pitch, roll, vel[0], vel[1], vel[2], boost);
    this.readState();
    return true;
  }

  setCarsFrozen(frozen: boolean): void {
    this.mod._sim_set_cars_frozen?.(frozen ? 1 : 0);
  }

  resetMatchKickoff(seed: number): void {
    this.mod._sim_reset_match_kickoff?.(seed);
    this.readState();
  }

  getLastTouchSlot(): number {
    return this.mod._sim_get_last_touch_slot?.() ?? -1;
  }

  // --- Single-Player / Free Play Control ---

  setControls(c: CarControlsInput): void {
    this.mod._sim_set_controls(
      c.throttle,
      c.steer,
      c.pitch,
      c.yaw,
      c.roll,
      c.jump ? 1 : 0,
      c.boost ? 1 : 0,
      c.handbrake ? 1 : 0
    );
  }

  setSensitivities(steerSens: number, aerialSens: number): void {
    this.mod._sim_set_sensitivities?.(steerSens, aerialSens);
  }

  setAirPitchSafety(enabled: boolean): void {
    this.mod._sim_set_air_pitch_safety?.(enabled ? 1 : 0);
  }

  step(ticks: number): void {
    this.mod._sim_step(ticks);
    this.readState();
  }

  setInfiniteBoost(enabled: boolean): void {
    this.mod._sim_set_infinite_boost(enabled ? 1 : 0);
    this.readState();
  }

  setDodgeDeadzone(dz: number): void {
    this.mod._sim_set_dodge_deadzone(dz);
  }

  setCarBody(index: number): void {
    this.mod._sim_set_car_body(index);
    this.readState();
  }

  resetKickoff(preset = 5): void {
    this.mod._sim_reset_kickoff(preset);
    this.readState();
  }

  clearGoal(): void {
    this.mod._sim_clear_goal();
    this.readState();
  }

  freeplayAction(actionId: number): void {
    this.mod._sim_freeplay_action(actionId);
    this.readState();
  }

  private readState(): void {
    const f = this.mod.HEAPF32;
    const o = this.statePtr >> 2;
    if (this.stateFloats < 248) return;
    const s = this.state;

    s.carPosRL[0] = f[o + 0];
    s.carPosRL[1] = f[o + 1];
    s.carPosRL[2] = f[o + 2];

    s.carVelRL[0] = f[o + 3];
    s.carVelRL[1] = f[o + 4];
    s.carVelRL[2] = f[o + 5];

    s.carAngVelRL[0] = f[o + 6];
    s.carAngVelRL[1] = f[o + 7];
    s.carAngVelRL[2] = f[o + 8];

    s.carFwdRL[0] = f[o + 9];
    s.carFwdRL[1] = f[o + 10];
    s.carFwdRL[2] = f[o + 11];
    s.carRightRL[0] = f[o + 12];
    s.carRightRL[1] = f[o + 13];
    s.carRightRL[2] = f[o + 14];
    s.carUpRL[0] = f[o + 15];
    s.carUpRL[1] = f[o + 16];
    s.carUpRL[2] = f[o + 17];

    s.carBoost = f[o + 18];
    s.isOnGround = f[o + 19] > 0.5;
    s.isSupersonic = f[o + 20] > 0.5;
    s.isJumping = f[o + 21] > 0.5;
    s.hasJumped = f[o + 22] > 0.5;
    s.hasDoubleJumped = f[o + 23] > 0.5;
    s.hasFlipped = f[o + 24] > 0.5;
    s.isFlipping = f[o + 25] > 0.5;
    s.airTimeSinceJump = f[o + 26];
    s.hasFlipOrJump = f[o + 27] > 0.5;
    s.hasFlipReset = f[o + 28] > 0.5;
    s.handbrakeVal = f[o + 29];
    s.isBoosting = f[o + 30] > 0.5;
    s.flipTime = f[o + 31];

    for (let i = 0; i < 4; i++) {
      s.wheelsWithContact[i] = f[o + 32 + i] > 0.5;
      const w = s.wheels[i];
      w.suspensionLength = f[o + 36 + i];
      w.steerAngle = f[o + 40 + i];
      const wb = o + 44 + i * 8;
      w.hardPointRL[0] = f[wb + 0];
      w.hardPointRL[1] = f[wb + 1];
      w.hardPointRL[2] = f[wb + 2];
      w.contactPointRL[0] = f[wb + 3];
      w.contactPointRL[1] = f[wb + 4];
      w.contactPointRL[2] = f[wb + 5];
      w.inContact = f[wb + 6] > 0.5;
      w.radius = f[wb + 7];
    }

    s.ballPosRL[0] = f[o + 76];
    s.ballPosRL[1] = f[o + 77];
    s.ballPosRL[2] = f[o + 78];
    s.ballVelRL[0] = f[o + 79];
    s.ballVelRL[1] = f[o + 80];
    s.ballVelRL[2] = f[o + 81];
    s.ballAngVelRL[0] = f[o + 82];
    s.ballAngVelRL[1] = f[o + 83];
    s.ballAngVelRL[2] = f[o + 84];
    s.ballFwdRL[0] = f[o + 85];
    s.ballFwdRL[1] = f[o + 86];
    s.ballFwdRL[2] = f[o + 87];
    s.ballRightRL[0] = f[o + 88];
    s.ballRightRL[1] = f[o + 89];
    s.ballRightRL[2] = f[o + 90];
    s.ballUpRL[0] = f[o + 91];
    s.ballUpRL[1] = f[o + 92];
    s.ballUpRL[2] = f[o + 93];
    s.goalScoredTeam = Math.round(f[o + 94]);
    s.goalSpeedKmh = f[o + 95];

    s.tickCount = Math.round(f[o + 96]);
    s.hitboxSize[0] = f[o + 97];
    s.hitboxSize[1] = f[o + 98];
    s.hitboxSize[2] = f[o + 99];
    s.hitboxOffset[0] = f[o + 100];
    s.hitboxOffset[1] = f[o + 101];
    s.hitboxOffset[2] = f[o + 102];
    s.lastBallHitTick = Math.round(f[o + 103]);
    s.lastBallHitExtraVel[0] = f[o + 104];
    s.lastBallHitExtraVel[1] = f[o + 105];
    s.lastBallHitExtraVel[2] = f[o + 106];
    s.infiniteBoost = f[o + 107] > 0.5;
    s.carBodyIndex = Math.round(f[o + 108]);
    s.forwardSpeedUU = f[o + 109];
    s.isAutoFlipping = f[o + 110] > 0.5;
    s.airTime = f[o + 111];

    for (let i = 0; i < 34; i++) {
      const pb = o + 112 + i * 4;
      const pad = s.boostPads[i];
      pad.x = f[pb + 0];
      pad.y = f[pb + 1];
      pad.z = f[pb + 2];
      pad.cooldown = f[pb + 3];
    }

    if (this.stateFloats >= 256) {
      s.worldContact = f[o + 248] > 0.5;
      s.worldContactNormalRL[0] = f[o + 249];
      s.worldContactNormalRL[1] = f[o + 250];
      s.worldContactNormalRL[2] = f[o + 251];
      s.lastBallHitRelPosRL[0] = f[o + 252];
      s.lastBallHitRelPosRL[1] = f[o + 253];
      s.lastBallHitRelPosRL[2] = f[o + 254];
      s.supersonicTime = f[o + 255];
    }

    if (this.stateFloats >= 272) {
      s.ballExploded = f[o + 256] > 0.5;
      s.goalExplosionActive = f[o + 257] > 0.5;
      s.goalExplosionOriginRL[0] = f[o + 258];
      s.goalExplosionOriginRL[1] = f[o + 259];
      s.goalExplosionOriginRL[2] = f[o + 260];
      s.goalExplosionRadius = f[o + 261];
      s.goalExplosionLifeTime = f[o + 262];
      s.goalExplosionHitCar = f[o + 263] > 0.5;
      s.postGoalTicks = Math.round(f[o + 264]);
      s.postGoalTimeDilation = f[o + 265];
      s.groundNormalRL[0] = f[o + 266];
      s.groundNormalRL[1] = f[o + 267];
      s.groundNormalRL[2] = f[o + 268];
      s.isDemoed = f[o + 269] > 0.5;
      s.demoRespawnTimer = f[o + 270];
      s.lastTouchSlot = Math.round(f[o + 271]);
    }

    if (this.stateFloats >= 280) {
      s.gameMode = intToGameMode(Math.round(f[o + 272]));
      s.hsTargetSpeed = f[o + 273];
      s.hsTargetDir = f[o + 274];
      s.dsChargeLevel = Math.max(1, Math.round(f[o + 275]));
      s.dsAbsorbedForce = f[o + 276];
      s.dsTargetDir = f[o + 277];
      s.ballRadius = f[o + 278] > 10 ? f[o + 278] : 91.24999;
    }

    if (s.gameMode === 'dropshot' && this.dropshotTilesPtr) {
      s.dropshotTiles.set(
        this.mod.HEAPU8.subarray(this.dropshotTilesPtr, this.dropshotTilesPtr + 140)
      );
    }

    const carCount = Math.min(this.mod._sim_get_car_count?.() ?? 1, 8);
    s.carCount = carCount;
    if (this.multiCarPtr && carCount > 0) {
      const mo = this.multiCarPtr >> 2;
      for (let slot = 0; slot < carCount; slot++) {
        const b = mo + slot * this.multiCarStride;
        const c = s.cars[slot];
        c.slot = slot;
        c.posRL[0] = f[b + 0];
        c.posRL[1] = f[b + 1];
        c.posRL[2] = f[b + 2];
        c.velRL[0] = f[b + 3];
        c.velRL[1] = f[b + 4];
        c.velRL[2] = f[b + 5];
        c.angVelRL[0] = f[b + 6];
        c.angVelRL[1] = f[b + 7];
        c.angVelRL[2] = f[b + 8];
        c.fwdRL[0] = f[b + 9];
        c.fwdRL[1] = f[b + 10];
        c.fwdRL[2] = f[b + 11];
        c.rightRL[0] = f[b + 12];
        c.rightRL[1] = f[b + 13];
        c.rightRL[2] = f[b + 14];
        c.upRL[0] = f[b + 15];
        c.upRL[1] = f[b + 16];
        c.upRL[2] = f[b + 17];
        c.boost = f[b + 18];
        const flags = Math.round(f[b + 19]);
        c.isOnGround = (flags & 1) !== 0;
        c.isSupersonic = (flags & 2) !== 0;
        c.isJumping = (flags & 4) !== 0;
        c.hasJumped = (flags & 8) !== 0;
        c.hasDoubleJumped = (flags & 16) !== 0;
        c.hasFlipped = (flags & 32) !== 0;
        c.isFlipping = (flags & 64) !== 0;
        c.isBoosting = (flags & 128) !== 0;
        c.isDemoed = (flags & 256) !== 0;
        c.isAutoFlipping = (flags & 512) !== 0;
        c.demoRespawnTimer = f[b + 20];
        c.team = Math.round(f[b + 21]) === 1 ? 1 : 0;
        c.bodyIndex = Math.round(f[b + 22]);
        c.forwardSpeedUU = f[b + 23];
        c.wheelSusp[0] = f[b + 24];
        c.wheelSusp[1] = f[b + 25];
        c.wheelSusp[2] = f[b + 26];
        c.wheelSusp[3] = f[b + 27];
        c.wheelSteer[0] = f[b + 28];
        c.wheelSteer[1] = f[b + 29];
        c.wheelSteer[2] = f[b + 30];
        c.wheelSteer[3] = f[b + 31];
        c.lastBallHitTick = Math.round(f[b + 32]);
        c.handbrakeVal = f[b + 33];
        c.worldContactNormalRL[0] = f[b + 34];
        c.worldContactNormalRL[1] = f[b + 35];
        c.worldContactNormalRL[2] = f[b + 36];
        c.worldContact = f[b + 37] > 0.5;
        c.hasFlipOrJump = f[b + 38] > 0.5;
        c.hasFlipReset = f[b + 39] > 0.5;
      }
    }
  }
}
