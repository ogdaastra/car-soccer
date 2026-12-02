/**
 * Training packs: short sets of preset shots with a timer and a score.
 * Coordinates are RocketSim units. You are always Blue: you attack the orange net at +Y and defend -Y.
 */

export type TrainingKind = 'striker' | 'goalie' | 'aerial';

export interface TrainingShot {
  car: { pos: [number, number, number]; yaw: number; vel?: [number, number, number]; boost?: number };
  ball: { pos: [number, number, number]; vel: [number, number, number]; angVel?: [number, number, number] };
  timeLimit: number;
}

export interface TrainingPack {
  id: string;
  kind: TrainingKind;
  name: string;
  blurb: string;
  shots: TrainingShot[];
}

const UP = Math.PI / 2; // facing +Y (toward the orange net)
const DOWN = -Math.PI / 2;
const G = -650;

/** Ball velocity that reaches `target` from `from` in `t` seconds under gravity. */
function aim(from: [number, number, number], target: [number, number, number], t: number): [number, number, number] {
  return [
    (target[0] - from[0]) / t,
    (target[1] - from[1]) / t,
    (target[2] - from[2] - 0.5 * G * t * t) / t,
  ];
}

const goalieShot = (ballPos: [number, number, number], target: [number, number, number], t: number, carX = 0): TrainingShot => ({
  car: { pos: [carX, -4900, 17], yaw: UP, boost: 100 },
  ball: { pos: ballPos, vel: aim(ballPos, target, t) },
  timeLimit: 6,
});

export const TRAINING_PACKS: TrainingPack[] = [
  {
    id: 'striker-basics',
    kind: 'striker',
    name: 'Striker: Finishing',
    blurb: 'Rolling balls, bounces and crosses. Put them in the orange net.',
    shots: [
      { car: { pos: [0, 0, 17], yaw: UP, boost: 33 }, ball: { pos: [0, 2600, 93], vel: [0, 0, 0] }, timeLimit: 8 },
      { car: { pos: [0, 600, 17], yaw: UP, boost: 50 }, ball: { pos: [-1800, 3200, 93], vel: [950, 0, 0] }, timeLimit: 8 },
      { car: { pos: [0, 1200, 17], yaw: UP, boost: 50 }, ball: { pos: [0, 3900, 650], vel: [0, -850, 250] }, timeLimit: 8 },
      { car: { pos: [2600, 1100, 17], yaw: UP, boost: 50 }, ball: { pos: [1900, 3500, 93], vel: [0, 0, 0] }, timeLimit: 8 },
      { car: { pos: [-500, 1500, 17], yaw: UP, boost: 60 }, ball: { pos: [-3200, 4300, 150], vel: [1350, -350, 700] }, timeLimit: 8 },
      { car: { pos: [0, 0, 17], yaw: UP, boost: 40 }, ball: { pos: [0, 2000, 93], vel: [0, 250, 1100] }, timeLimit: 9 },
      { car: { pos: [2400, 900, 17], yaw: UP, boost: 70 }, ball: { pos: [3500, 3000, 300], vel: [350, 300, 420] }, timeLimit: 9 },
      { car: { pos: [0, -2600, 17], yaw: UP, boost: 100 }, ball: { pos: [0, -500, 93], vel: [0, 350, 0] }, timeLimit: 10 },
    ],
  },
  {
    id: 'goalie-saves',
    kind: 'goalie',
    name: 'Goalie: Shot Stopper',
    blurb: 'Low drives, corners and lobs at your net. Survive the timer to save it.',
    shots: [
      goalieShot([0, -1200, 93], [0, -5120, 120], 1.6),
      goalieShot([1500, -1500, 93], [-650, -5120, 160], 1.7),
      goalieShot([-1800, -1800, 200], [700, -5120, 450], 1.5),
      goalieShot([0, -800, 93], [500, -5120, 560], 2.2),
      goalieShot([2800, -2600, 300], [0, -5120, 300], 1.3, 300),
      goalieShot([-2500, -3600, 93], [600, -5120, 100], 1.2, -200),
      goalieShot([0, -2000, 1200], [-500, -5120, 250], 1.4),
      goalieShot([600, -400, 93], [-780, -5120, 520], 2.0),
    ],
  },
  {
    id: 'aerial-intro',
    kind: 'aerial',
    name: 'Aerials: Take Flight',
    blurb: 'Balls hanging in the air. Jump, boost and redirect them into the net.',
    shots: [
      { car: { pos: [0, 800, 17], yaw: UP, boost: 100 }, ball: { pos: [0, 3000, 750], vel: [0, 0, 250] }, timeLimit: 8 },
      { car: { pos: [0, 600, 17], yaw: UP, boost: 100 }, ball: { pos: [0, 3300, 1000], vel: [0, 150, 350] }, timeLimit: 8 },
      { car: { pos: [-1200, 800, 17], yaw: UP, boost: 100 }, ball: { pos: [-500, 3400, 900], vel: [200, 0, 300] }, timeLimit: 8 },
      { car: { pos: [1500, 500, 17], yaw: UP, boost: 100 }, ball: { pos: [800, 3600, 800], vel: [-250, 100, 380] }, timeLimit: 8 },
      { car: { pos: [0, 1500, 17], yaw: UP, boost: 100 }, ball: { pos: [0, 3800, 1300], vel: [0, -200, 200] }, timeLimit: 9 },
      { car: { pos: [-2500, 1800, 17], yaw: UP, boost: 100 }, ball: { pos: [-2000, 4200, 900], vel: [500, 0, 500] }, timeLimit: 9 },
    ],
  },
];

export { DOWN as YAW_TOWARD_OWN_NET };
