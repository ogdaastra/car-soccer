// Exact Rocket League Physics Constants (120Hz Bullet 3 / Unreal Units)
// Verified against RocketSim v2.2.1, RLBot Wiki, and Sam Mish (RLUtilities).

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
  GOAL_HALF_WIDTH: 896,
  GOAL_HEIGHT: 640,
  GOAL_DEPTH: 880,

  CAR_MASS_BT: 180,
  BALL_MASS_BT: 30,
  BALL_RADIUS: 91.25,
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
  BOOST_USED_PER_SEC: 100 / 3,
  BOOST_ACCEL_GROUND: 2975 / 3,
  BOOST_ACCEL_AIR: 3175 / 3,
  BOOST_MIN_TIME: 0.1,

  JUMP_IMMEDIATE_FORCE: 875 / 3,
  JUMP_ACCEL: 4375 / 3,
  JUMP_MIN_TIME: 0.025,
  JUMP_MAX_TIME: 0.2,
  DOUBLEJUMP_MAX_DELAY: 1.25,

  FLIP_INITIAL_VEL_SCALE: 500,
  FLIP_TORQUE_TIME: 0.65,
  FLIP_TORQUE_X: 260,
  FLIP_TORQUE_Y: 224,
  FLIP_Z_DAMP_120: 0.35,
  FLIP_Z_DAMP_START: 0.15,
  FLIP_Z_DAMP_END: 0.21,

  THROTTLE_AIR_ACCEL: 200 / 3,
  POWERSLIDE_RISE_RATE: 5,
  POWERSLIDE_FALL_RATE: 2,
} as const;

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

export const CAR_BODIES: CarBodySpec[] = [
  {
    id: 0,
    name: 'Octane',
    tagline: 'Tall & balanced · Gold standard',
    hitboxSize: [120.507, 86.6994, 38.6591],
    hitboxOffset: [13.8757, 0, 20.755],
    frontWheelRadius: 12.5,
    backWheelRadius: 15.0,
    frontWheelOffset: [51.25, 25.9, 20.755],
    backWheelOffset: [-33.75, 29.5, 20.755],
    restZ: 17.01,
  },
  {
    id: 1,
    name: 'Dominus',
    tagline: 'Long flat paddle · Crisp flicks',
    hitboxSize: [130.427, 85.7799, 33.8],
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
    tagline: 'Wide & low (Batmobile) · Monster pinches',
    hitboxSize: [131.32, 87.1704, 31.8944],
    hitboxOffset: [9.00857, 0, 12.0942],
    frontWheelRadius: 12.5,
    backWheelRadius: 17.0,
    frontWheelOffset: [49.97, 27.8, 12.0942],
    backWheelOffset: [-35.43, 20.28, 12.0942],
    restZ: 18.65,
  },
  {
    id: 3,
    name: 'Breakout',
    tagline: 'Longest nose reach · Freestyle aerials',
    hitboxSize: [133.992, 83.021, 32.8],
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
    tagline: 'Octane height + Dominus length',
    hitboxSize: [129.519, 84.6879, 36.6591],
    hitboxOffset: [13.8757, 0, 20.755],
    frontWheelRadius: 12.5,
    backWheelRadius: 15.0,
    frontWheelOffset: [51.25, 25.9, 20.755],
    backWheelOffset: [-34.0, 29.5, 20.755],
    restZ: 17.01,
  },
  {
    id: 5,
    name: 'Merc',
    tagline: 'Tallest 50/50 box · High bounce dribbles',
    hitboxSize: [123.22, 79.2103, 44.1591],
    hitboxOffset: [11.3757, 0, 21.505],
    frontWheelRadius: 15.0,
    backWheelRadius: 15.0,
    frontWheelOffset: [51.25, 25.9, 21.505],
    backWheelOffset: [-33.75, 29.5, 21.505],
    restZ: 18.78,
  },
];

export const PHYSICS_SPEC_ROWS: Array<{ group: string; param: string; value: string; note: string }> = [
  { group: 'Core Engine', param: 'Physics Solver', value: 'Bullet 3.24 (RL-patched) WASM', note: 'Special ball-wall bounce averaging, erp2=0.8, internal edge smoothing' },
  { group: 'Core Engine', param: 'Tick Rate', value: '120 Hz (dt = 8.333 ms)', note: 'Fixed deterministic accumulator independent of monitor refresh rate' },
  { group: 'Core Engine', param: 'Gravity', value: '-650.0 UU/s²', note: '1 UU = 1 cm; Bullet internal scale = 1/50 (1 BT = 50 UU)' },
  { group: 'Car Ground', param: 'Car Mass', value: '180.0 (6× Ball)', note: 'Box inertia tensor computed from exact hitbox dimensions' },
  { group: 'Car Ground', param: 'Max Throttle Speed', value: '1,410 UU/s (50.8 km/h)', note: 'Torque curve: 1.0 @ 0 → 0.1 @ 1400 → 0.0 @ 1410' },
  { group: 'Car Ground', param: 'Max Boost / Supersonic', value: '2,300 / 2,200 UU/s', note: 'Supersonic maintained down to 2,100 UU/s for 1.0 s' },
  { group: 'Car Ground', param: 'Boost Accel & Rate', value: '991.67 ground / 1058.33 air', note: 'Consumes 33.33 boost/s; minimum boost burst 0.10 s' },
  { group: 'Car Ground', param: 'Powerslide Analog', value: 'Rise 5/s · Fall 2/s', note: 'Interpolates lateral/longitudinal grip & powerslide steer angle curve' },
  { group: 'Car Ground', param: 'Suspension Raycast', value: 'Stiff 500 · Comp 25 · Rel 40', note: '4-wheel raycast travel 12 UU, front scale 35.75, back scale 54.265' },
  { group: 'Car Ground', param: 'Sticky Force', value: '0.5 + (1 - |up.z|) × g', note: 'Holds wheels smoothly to walls & ceiling while throttling or >25 UU/s' },
  { group: 'Car Air', param: 'Jump Impulse + Hold', value: '291.67 + 1458.33 UU/s²', note: 'Hold bonus up to 0.20 s (0.62× pre-min 0.025 s), 1.25 s flip window' },
  { group: 'Car Air', param: 'Dodge Impulse & Torque', value: '500 UU/s · (260, 224) torque', note: '0.35 Z-damp (0.15–0.21 s), 0.65 s torque, flip-cancel & stall supported' },
  { group: 'Car Air', param: 'Air Control Torque', value: 'P:130 · Y:95 · R:400', note: 'Damping (30, 20, 50) scaled by 1-|input| on P/Y; cap 5.5 rad/s' },
  { group: 'Car Air', param: 'Air Throttle Accel', value: '66.67 UU/s²', note: 'Throttle applies real forward/reverse thrust while airborne' },
  { group: 'Ball', param: 'Radius & Rest Height', value: '91.25 UU (rests @ 93.15 UU)', note: 'Includes exact Bullet +0.08 BT sphere collision margin' },
  { group: 'Ball', param: 'Mass / Restitution / Drag', value: '30.0 / e=0.60 / drag=0.03', note: 'Friction 0.35, max speed 6,000 UU/s, max spin 6.0 rad/s' },
  { group: 'Ball', param: 'Car-Ball Extra Impulse', value: 'z×0.35, fwd×0.65, curve 0.65→0.30', note: 'Psyonix directional hit impulse added on top of Bullet rigid-body solve' },
  { group: 'Arena', param: 'DFH Stadium Dimensions', value: '8192 × 10240 × 2048 UU', note: '45° corners (R=874 UU), floor ramps (256/160 UU), ceiling ramp (512 UU)' },
];
