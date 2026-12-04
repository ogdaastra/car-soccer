// Exact Rocket League Physics Constants (120Hz Bullet 3.24 / Unreal Units)
// Verified against real RL replay parity (RocketSim PR #86 + RocketGPU MIT bit-exact audit).

export const RL_CONST = {
  TICK_RATE: 120,
  DT: 1 / 120,
  UU_TO_BT: 1 / 50,
  BT_TO_UU: 50,
  UU_TO_KMH: 0.036, // 1 UU = 1 cm => 1 UU/s = 0.036 km/h
  UU_TO_MPH: 0.02236936,

  GRAVITY_Z: -650,
  ARENA_EXTENT_X: 4096,
  ARENA_EXTENT_Y: 5120,
  ARENA_HEIGHT: 2048,
  GOAL_HALF_WIDTH: 892.755,
  GOAL_HEIGHT: 642.775,
  GOAL_DEPTH: 880,

  CAR_MASS_BT: 180,
  BALL_MASS_BT: 30.000002,
  BALL_RADIUS: 91.24999,
  BALL_REST_Z: 93.15,
  BALL_MAX_SPEED: 6000,
  BALL_MAX_ANG_SPEED: 6.0,
  BALL_DRAG: 0.03,
  BALL_FRICTION: 0.35,
  BALL_RESTITUTION: 0.6,

  CAR_MAX_SPEED: 2300,
  CAR_MAX_THROTTLE_SPEED: 1410,
  CAR_MAX_ANG_SPEED: 5.5,
  SUPERSONIC_START_SPEED: 2200,
  SUPERSONIC_MAINTAIN_SPEED: 2100,
  SUPERSONIC_MAINTAIN_TIME: 1.0,

  BOOST_MAX: 100,
  BOOST_USED_PER_SEC: 33.3,
  BOOST_ACCEL_GROUND: 2975 / 3,
  BOOST_ACCEL_AIR: 3175 / 3,
  BOOST_MIN_TIME: 0.1,

  JUMP_IMMEDIATE_FORCE: 875 / 3,
  JUMP_ACCEL: 4375 / 3,
  JUMP_MIN_TIME: 0.0249,
  JUMP_MAX_TIME: 0.2,
  DOUBLEJUMP_MAX_DELAY: 1.25,

  FLIP_INITIAL_VEL_SCALE: 500,
  FLIP_TORQUE_TIME: 0.65,
  FLIP_TORQUE_MIN_TIME: 0.041,
  FLIP_TORQUE_X: 260,
  FLIP_TORQUE_Y: 224,
  FLIP_Z_DAMP_120: 0.35,
  FLIP_Z_DAMP_START: 0.15,
  FLIP_Z_DAMP_END: 0.21,

  THROTTLE_AIR_ACCEL: 200 / 3,
  POWERSLIDE_RISE_RATE: 5,
  POWERSLIDE_FALL_RATE: 2,
} as const;

export interface CarPaintPreset {
  id: number;
  name: string;
  primary: number;
  secondary: number;
  accent: number;
  rim: number;
  swatch: string;
}

export const CAR_PAINT_PRESETS: CarPaintPreset[] = [
  { id: 0, name: 'RLCS Cobalt', primary: 0x0b7be6, secondary: 0x0c1b33, accent: 0x38bdf8, rim: 0xdbeafe, swatch: '#0b7be6' },
  { id: 1, name: 'Solar Flare', primary: 0xea580c, secondary: 0x1c120d, accent: 0xfbbf24, rim: 0xfef3c7, swatch: '#ea580c' },
  { id: 2, name: 'Titanium White', primary: 0xe2e8f0, secondary: 0x0f172a, accent: 0x38bdf8, rim: 0xf8fafc, swatch: '#e2e8f0' },
  { id: 3, name: 'Emerald GT', primary: 0x059669, secondary: 0x071f17, accent: 0x34d399, rim: 0xd1fae5, swatch: '#059669' },
  { id: 4, name: 'Stealth Carbon', primary: 0x1e293b, secondary: 0x090d16, accent: 0xf97316, rim: 0x94a3b8, swatch: '#334155' },
];

export interface CarBodySpec {
  id: number;
  name: string;
  tagline: string;
  hitboxSize: [number, number, number]; // Length(X), Width(Y), Height(Z) in UU
  hitboxOffset: [number, number, number]; // X, Y, Z in UU
  frontWheelRadius: number;
  backWheelRadius: number;
  frontWheelOffset: [number, number, number];
  backWheelOffset: [number, number, number];
  restZ: number;
}

export type GameModeId = 'soccar' | 'heatseeker' | 'dropshot' | 'snowday' | 'hoops';
export type MapLightingTheme = 'day' | 'night' | 'neon' | 'snow';

export const GAME_MODE_LIST: Array<{
  id: GameModeId;
  num: 0 | 1 | 2 | 3 | 4;
  name: string;
  shortName: string;
  tagline: string;
  winScore: number; // 0 = timer-based, >0 = score cap (Heatseeker = 7)
}> = [
  {
    id: 'soccar',
    num: 0,
    name: 'Soccar',
    shortName: 'Soccar',
    tagline: 'DFH Stadium · Standard 5:00 RL physics & boost pads',
    winScore: 0,
  },
  {
    id: 'heatseeker',
    num: 1,
    name: 'Heatseeker',
    shortName: 'Heatseeker',
    tagline: 'Homing curve ball (2900→4600 UU/s) · Infinite boost · First to 7',
    winScore: 7,
  },
  {
    id: 'dropshot',
    num: 2,
    name: 'Dropshot',
    shortName: 'Dropshot',
    tagline: 'Core 707 Hex Arena · 140 breakable tiles · 3-stage charge · Auto boost',
    winScore: 0,
  },
  {
    id: 'snowday',
    num: 3,
    name: 'Snow Day',
    shortName: 'Snow Day',
    tagline: 'Ice hockey on wheels · Slide a puck into the net',
    winScore: 0,
  },
  {
    id: 'hoops',
    num: 4,
    name: 'Hoops',
    shortName: 'Hoops',
    tagline: 'Basketball court · Score by dropping the ball through the ring',
    winScore: 0,
  },
];

export function gameModeToInt(mode: GameModeId): 0 | 1 | 2 | 3 | 4 {
  if (mode === 'heatseeker') return 1;
  if (mode === 'dropshot') return 2;
  if (mode === 'snowday') return 3;
  if (mode === 'hoops') return 4;
  return 0;
}

export function intToGameMode(num: number): GameModeId {
  if (num === 1) return 'heatseeker';
  if (num === 2) return 'dropshot';
  if (num === 3) return 'snowday';
  if (num === 4) return 'hoops';
  return 'soccar';
}

export const CAR_BODIES: CarBodySpec[] = [
  {
    id: 0,
    name: 'Octane',
    tagline: '3D Buggy + Black Diecis · 30.57° max steer',
    hitboxSize: [120.50738, 86.69941, 38.659073],
    hitboxOffset: [13.87566, 0, 20.754988],
    frontWheelRadius: 12.5,
    backWheelRadius: 15.0,
    frontWheelOffset: [51.25, 25.9, 20.754988],
    backWheelOffset: [-33.75, 29.5, 20.754988],
    restZ: 17.01,
  },
  {
    id: 1,
    name: 'Dominus',
    tagline: '3D Muscle + Cristianos · 29.92° wide track',
    hitboxSize: [130.42678, 85.77995, 33.8],
    hitboxOffset: [9.0, 0, 15.75],
    frontWheelRadius: 12.0,
    backWheelRadius: 13.5,
    frontWheelOffset: [50.3, 31.1, 15.75],
    backWheelOffset: [-34.75, 33.0, 15.75],
    restZ: 17.05,
  },
  {
    id: 2,
    name: 'Plank',
    tagline: 'Wide & low (Batmobile) · 30.34° steer',
    hitboxSize: [131.31978, 87.170364, 31.894402],
    hitboxOffset: [9.008572, 0, 12.0942],
    frontWheelRadius: 12.5,
    backWheelRadius: 17.0,
    frontWheelOffset: [49.97, 27.799904, 12.0942],
    backWheelOffset: [-35.43, 20.280005, 12.0942],
    restZ: 18.65,
  },
  {
    id: 3,
    name: 'Breakout',
    tagline: 'Longest nose reach · 30.56° steer',
    hitboxSize: [133.99236, 83.021, 32.8],
    hitboxOffset: [12.5, 0, 11.75],
    frontWheelRadius: 13.5,
    backWheelRadius: 15.0,
    frontWheelOffset: [51.5, 26.67, 11.75],
    backWheelOffset: [-35.75, 35.0, 11.75],
    restZ: 18.33,
  },
  {
    id: 4,
    name: 'Hybrid',
    tagline: 'Octane height + Dominus length · 30.58°',
    hitboxSize: [129.51919, 84.68787, 36.659073],
    hitboxOffset: [13.87566, 0, 20.754988],
    frontWheelRadius: 12.5,
    backWheelRadius: 15.0,
    frontWheelOffset: [51.25, 25.9, 20.754988],
    backWheelOffset: [-34.0, 29.5, 20.754988],
    restZ: 17.01,
  },
  {
    id: 5,
    name: 'Merc',
    tagline: 'Tallest 50/50 box · High bounce dribbles',
    hitboxSize: [123.22023, 79.21031, 44.159073],
    hitboxOffset: [11.37566, 0, 21.504988],
    frontWheelRadius: 15.0,
    backWheelRadius: 15.0,
    frontWheelOffset: [51.25, 25.9, 21.504988],
    backWheelOffset: [-33.75, 29.5, 21.504988],
    restZ: 18.78,
  },
  {
    id: 6,
    name: 'Fennec',
    tagline: '3D Rally Hatch + Alpha Wheels · Octane hitbox',
    hitboxSize: [120.50738, 86.69941, 38.659073],
    hitboxOffset: [13.87566, 0, 20.754988],
    frontWheelRadius: 12.5,
    backWheelRadius: 15.0,
    frontWheelOffset: [51.25, 25.9, 20.754988],
    backWheelOffset: [-33.75, 29.5, 20.754988],
    restZ: 17.01,
  },
];

/**
 * Boss-only body (index 7, "Juggernaut", used by the RuofanGPT bot): the Octane with every length doubled
 * (see physics/src/wasm_bridge.cpp GetCarConfigByIndex). Not in CAR_BODIES so players can't pick it.
 */
export const BOSS_BODY_INDEX = 7;
export const BOSS_BODY: CarBodySpec = {
  id: 7,
  name: 'Juggernaut',
  tagline: 'RuofanGPT boss · 2x Octane hitbox',
  hitboxSize: [241.01476, 173.39882, 77.318146],
  hitboxOffset: [27.75132, 0, 41.509976],
  frontWheelRadius: 25,
  backWheelRadius: 30,
  frontWheelOffset: [102.5, 51.8, 41.509976],
  backWheelOffset: [-67.5, 59, 41.509976],
  restZ: 47.99,
};

/** Body spec lookup that also knows the boss body */
export function getCarBodySpec(index: number): CarBodySpec {
  if (index === BOSS_BODY_INDEX) return BOSS_BODY;
  return CAR_BODIES[index] ?? CAR_BODIES[0];
}

export const PHYSICS_SPEC_ROWS: Array<{ group: string; param: string; value: string; note: string }> = [
  { group: 'Core Engine', param: 'Physics Solver', value: 'Bullet 3.24 + RL Replay Parity', note: 'Persistent non-warmstarted manifolds, Bullet 2.82 BVH order, front-face triangle culling, 0.01 UU / 0.0001 rad/s tick-start rounding' },
  { group: 'Core Engine', param: 'Tick Rate & Input', value: '120 Hz · 8-bit UE3 Axis Quant', note: 'Fixed 8.333 ms step; throttle/steer/pitch/yaw/roll quantized exactly (-/128, +/127)' },
  { group: 'Core Engine', param: 'Gravity', value: '-650.0 UU/s²', note: '1 UU = 1 cm; Bullet internal scale = 1/50 (1 BT = 50 UU)' },
  { group: 'Car Ground', param: 'Car Mass & Hitbox', value: '180.0 (6× Ball) · Full Float', note: 'Published Psyonix hitbox + 2.5 UU skin with implicit box margin & exact inertia tensor' },
  { group: 'Car Ground', param: 'Per-Body Ackermann Steer', value: '29.92°–30.58° @ 0 UU/s', note: 'Computed per hitbox from exact wheelbase L & track T (Octane 30.57°, Dominus 29.92°)' },
  { group: 'Car Ground', param: 'Max Throttle / Boost', value: '1,410 / 2,300 UU/s', note: 'Throttle deadzone 0.01; Supersonic ≥2,200 UU/s maintained ≥2,100 for 1.0 s grace' },
  { group: 'Car Ground', param: 'Boost Thrust & Rate', value: '991.67 + 66.67 Air · 33.3/s', note: 'First tick free; holding boost on ground forces throttle=1 (Car_TA.SetVehicleInput, no brake lock); air boost sets air throttle=1 (total 1058.33)' },
  { group: 'Car Ground', param: 'Suspension & Pushback', value: 'Wheelbase Split · 1/60s ERP', note: 'Travel limit 14.5 UU, raw wheel-axle lateral friction, analytical RaySphere flip resets' },
  { group: 'Car Ground', param: 'Sticky Force', value: 'Last-Tick World Normals', note: '0.5 + (1 - |up.z|) × g along previous tick world wheel normals; never sticks to ball' },
  { group: 'Car Air', param: 'Jump Impulse + Hold', value: '291.67 + 1458.33 UU/s²', note: 'Min hold 0.0249 s, max 0.20 s, release latches hold off; 1.25 s flip window; sub-frame jump tap latch' },
  { group: 'Car Air', param: 'Speedflip, Cancel & Stall', value: '500 UU/s · (260, 224) floor+.5', note: 'Raw pre-sensitivity dodge deadzone & direction, 0.041 s pitch-only cancel (roll torque active), KBM AirPitchSafety, prepass Z-damp (0.15–0.21 s)' },
  { group: 'Car Air', param: 'Air Control Torque', value: 'P:130 · Y:95 · R:400', note: 'RL ShapeInput sensitivity on torque only; Free Air Roll replaces DAR; 0.30 s post-flip pitch-lock; 5.5 rad/s cap' },
  { group: 'Ball', param: 'Radius, Mass & Rolling', value: '91.24999 UU · 30.000002', note: 'Full rotating Bullet rigid body (noBallRot=false); rests at 93.15 UU; 1:1 quaternion roll integration' },
  { group: 'Ball', param: 'Bounce, Friction & Drag', value: 'e=0.60 · μ=0.35 · drag=0.03', note: 'Special ball-wall normal averaging normalized; max 6,000 UU/s & 6.0 rad/s' },
  { group: 'Ball', param: 'Car-Ball Extra Impulse', value: 'Start-of-Tick Δv · z×0.35', note: 'Psyonix directional impulse (fwd×0.65, curve 0.65→0.30) evaluated on start-of-tick velocities' },
  { group: 'Goal & Camera', param: 'Goal Explode & Slow-Mo', value: '0.167s Fade · 0.1875× Slomo', note: 'Ball_TA.Explode freezes/disables collision & wheel rays; 360-tick PostGoalScored with exact ScoreSlomoCurve' },
  { group: 'Goal & Camera', param: 'ExplosionComponent_X', value: '10,000 UU/s → 3,000 UU · 5000 Δv', note: 'Falloff (1-r/3000)^0.1 from (0, ±500, -500) offset at lagged car Location (spins moving cars to 5.5 rad/s)' },
  { group: 'Goal & Camera', param: 'UE3 Ball Cam & Car Cam', value: 'Rate 8.59 · EaseIn² Blend', note: 'Pitch deadband 21.97°–43.95°, 0.8× scale, +81.92 UU overhead lift, floor-only ClipToField (z≥10), Car Cam reverse stability' },
  { group: 'Arena', param: 'DFH Stadium & Boost Pads', value: '8192×10240×2048 · 892.76×642.78', note: 'Goal threshold 5215.49 UU; exact pad/car pickup cylinders (160/128 + 48 UU) & 481/1201 tick respawn' },
];
