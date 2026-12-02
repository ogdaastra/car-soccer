/**
 * Simple, readable car-soccer bot.
 *
 * Each frame a bot looks at the ball and every car (RocketSim coordinates: Unreal units, +Z up,
 * Blue defends -Y / attacks +Y), picks a role (attack or hang back), then turns that into throttle,
 * steer, boost, jump and dodge inputs. Difficulty changes reaction time, steering precision,
 * boost use, dodging and whether it will try aerials.
 */

export type BotDifficulty = 'rookie' | 'pro' | 'allstar';

export interface BotControls {
  throttle: number;
  steer: number;
  pitch: number;
  yaw: number;
  roll: number;
  jump: boolean;
  boost: boolean;
  handbrake: boolean;
}

export interface BotCarView {
  slot: number;
  team: 0 | 1;
  posRL: [number, number, number];
  velRL: [number, number, number];
  fwdRL: [number, number, number];
  rightRL: [number, number, number];
  upRL: [number, number, number];
  boost: number;
  isOnGround: boolean;
  isDemoed: boolean;
  hasJumped: boolean;
}

export interface BotWorldView {
  ballPosRL: [number, number, number];
  ballVelRL: [number, number, number];
  cars: BotCarView[];
  /** true for the first ~2 s after a kickoff starts */
  isKickoff: boolean;
}

interface DifficultyTuning {
  thinkInterval: number; // seconds between re-planning (reaction time)
  steerGain: number;
  maxThrottle: number;
  boostUse: 'kickoff' | 'smart' | 'aggressive';
  dodges: boolean;
  aerials: boolean;
  aimError: number; // UU of random target error
}

const TUNING: Record<BotDifficulty, DifficultyTuning> = {
  rookie: { thinkInterval: 0.28, steerGain: 2.2, maxThrottle: 0.85, boostUse: 'kickoff', dodges: false, aerials: false, aimError: 260 },
  pro: { thinkInterval: 0.12, steerGain: 3.2, maxThrottle: 1, boostUse: 'smart', dodges: true, aerials: false, aimError: 110 },
  allstar: { thinkInterval: 0.04, steerGain: 4.0, maxThrottle: 1, boostUse: 'aggressive', dodges: true, aerials: true, aimError: 30 },
};

const GOAL_Y = 5120;
const BALL_R = 92;

type Vec3 = [number, number, number];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len2d = (a: Vec3) => Math.hypot(a[0], a[1]);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

export class BotBrain {
  private tuning: DifficultyTuning;
  private thinkTimer = 0;
  private target: Vec3 = [0, 0, 0];
  private wantBoost = false;
  private role: 'attack' | 'support' = 'attack';
  /** Jump/dodge sequencer: time since the manoeuvre started, -1 when idle */
  private moveT = -1;
  private moveKind: 'dodge' | 'aerial' | 'none' = 'none';
  private dodgeDir: [number, number] = [0, -1]; // [yaw/roll-ish steer, pitch]
  private aimJitter: [number, number] = [0, 0];
  private readonly out: BotControls = { throttle: 0, steer: 0, pitch: 0, yaw: 0, roll: 0, jump: false, boost: false, handbrake: false };

  constructor(public readonly slot: number, public readonly team: 0 | 1, difficulty: BotDifficulty) {
    this.tuning = TUNING[difficulty];
  }

  setDifficulty(d: BotDifficulty): void {
    this.tuning = TUNING[d];
  }

  reset(): void {
    this.moveT = -1;
    this.moveKind = 'none';
    this.thinkTimer = 0;
  }

  update(world: BotWorldView, dt: number): BotControls {
    const o = this.out;
    o.throttle = 0; o.steer = 0; o.pitch = 0; o.yaw = 0; o.roll = 0;
    o.jump = false; o.boost = false; o.handbrake = false;
    const me = world.cars.find((c) => c.slot === this.slot);
    if (!me || me.isDemoed) return o;

    const attackSign = this.team === 0 ? 1 : -1; // +Y for blue
    const ball = world.ballPosRL;
    const toBall = sub(ball, me.posRL);
    const distBall = len2d(toBall);
    const speed = Math.hypot(me.velRL[0], me.velRL[1], me.velRL[2]);

    // ---------- Plan (reaction-time limited) ----------
    this.thinkTimer -= dt;
    if (this.thinkTimer <= 0) {
      this.thinkTimer = this.tuning.thinkInterval;
      this.aimJitter = [(Math.random() - 0.5) * this.tuning.aimError, (Math.random() - 0.5) * this.tuning.aimError];
      this.plan(world, me, attackSign, distBall, speed);
    }

    // ---------- Active manoeuvre (jump / dodge / aerial) ----------
    if (this.moveT >= 0) {
      this.moveT += dt;
      if (this.moveKind === 'dodge') {
        if (this.moveT < 0.1) {
          o.jump = true;
        } else if (this.moveT < 0.14) {
          o.jump = false;
        } else if (this.moveT < 0.22) {
          o.jump = true;
          o.pitch = this.dodgeDir[1];
          o.yaw = this.dodgeDir[0];
        } else if (this.moveT > 0.9 || me.isOnGround) {
          this.moveT = -1;
          this.moveKind = 'none';
        }
        o.throttle = 1;
        if (this.moveT >= 0.22) this.recover(me, o);
        return o;
      }
      if (this.moveKind === 'aerial') {
        const aim = this.localDir(me, sub(this.predictBall(world, 0.35), me.posRL));
        o.jump = this.moveT < 0.22;
        o.boost = me.boost > 0;
        // Point the nose at the ball: pitch toward it vertically, yaw toward it horizontally
        o.pitch = clamp(aim.up * 3, -1, 1);
        o.yaw = clamp(aim.right * 3, -1, 1);
        o.roll = clamp(-me.rightRL[2] * 2, -1, 1);
        o.throttle = 1;
        if (this.moveT > 2.2 || (me.isOnGround && this.moveT > 0.3)) {
          this.moveT = -1;
          this.moveKind = 'none';
        }
        return o;
      }
    }

    if (!me.isOnGround) {
      this.recover(me, o);
      o.throttle = 1;
      return o;
    }

    // ---------- Drive to target ----------
    const local = this.localDir(me, sub(this.target, me.posRL));
    const angle = Math.atan2(local.right, local.fwd);
    o.steer = clamp(angle * this.tuning.steerGain, -1, 1);
    const distTarget = len2d(sub(this.target, me.posRL));
    o.throttle = this.tuning.maxThrottle;
    if (Math.abs(angle) > 1.9 && distTarget < 600) o.throttle = -1; // tight: reverse-turn
    o.handbrake = Math.abs(angle) > 1.5 && speed > 600;
    o.boost = this.wantBoost && Math.abs(angle) < 0.35 && me.boost > 0 && speed < 2250;

    // ---------- Decide to dodge / aerial into the ball ----------
    const ballAhead = this.localDir(me, toBall);
    const ballInFront = ballAhead.fwd > 0 && Math.abs(Math.atan2(ballAhead.right, ballAhead.fwd)) < 0.5;
    if (this.tuning.dodges && ballInFront && this.moveT < 0) {
      const closing = distBall < 320 + speed * 0.12;
      if (closing && ball[2] < 260) {
        this.startDodge(Math.atan2(ballAhead.right, ballAhead.fwd));
      } else if (world.isKickoff && distBall < 650 && speed > 1100) {
        this.startDodge(0);
      }
    }
    if (this.tuning.aerials && this.moveT < 0 && ball[2] > 450 && ball[2] < 1700 && distBall < ball[2] * 1.6 + 300 && ballInFront && me.boost > 35 && Math.sign(ball[1] - me.posRL[1]) === attackSign) {
      this.moveT = 0;
      this.moveKind = 'aerial';
    }
    return o;
  }

  private plan(world: BotWorldView, me: BotCarView, attackSign: number, distBall: number, speed: number): void {
    const ball = world.ballPosRL;
    const mates = world.cars.filter((c) => c.team === this.team && !c.isDemoed);
    // Closest teammate (by straight distance) attacks; others support
    let closestSlot = me.slot;
    let best = Infinity;
    for (const c of mates) {
      const d = len2d(sub(ball, c.posRL));
      if (d < best) {
        best = d;
        closestSlot = c.slot;
      }
    }
    this.role = world.isKickoff || closestSlot === me.slot || mates.length === 1 ? 'attack' : 'support';

    if (this.role === 'attack') {
      const tArrive = clamp(distBall / Math.max(speed, 900), 0, 1.6);
      const pred = this.predictBall(world, tArrive);
      const enemyGoal: Vec3 = [0, GOAL_Y * attackSign, 0];
      const toGoal = sub(enemyGoal, pred);
      const gl = Math.hypot(toGoal[0], toGoal[1]) || 1;
      // Aim to hit "through" the ball toward the enemy net
      const behind = world.isKickoff ? 0 : BALL_R + 70;
      this.target = [pred[0] - (toGoal[0] / gl) * behind + this.aimJitter[0], pred[1] - (toGoal[1] / gl) * behind + this.aimJitter[1], 0];
      // On the wrong side of the ball? Loop back toward our own post first
      const wrongSide = (me.posRL[1] - pred[1]) * attackSign > 150;
      if (wrongSide && !world.isKickoff) {
        const postX = clamp(pred[0], -800, 800) * 0.6 + (me.posRL[0] > 0 ? 600 : -600);
        this.target = [postX, pred[1] - attackSign * 900, 0];
      }
      this.wantBoost =
        world.isKickoff ||
        (this.tuning.boostUse === 'aggressive' && distBall > 500) ||
        (this.tuning.boostUse === 'smart' && distBall > 1400);
    } else {
      // Support: sit between the ball and our goal, offset sideways so we don't double-commit
      const ownGoalY = -GOAL_Y * attackSign;
      const midY = ball[1] * 0.45 + ownGoalY * 0.55;
      this.target = [clamp(ball[0] * 0.4 + (me.slot % 2 ? 900 : -900), -2600, 2600), midY, 0];
      this.wantBoost = this.tuning.boostUse !== 'kickoff' && len2d(sub(this.target, me.posRL)) > 2500;
    }
  }

  private predictBall(world: BotWorldView, t: number): Vec3 {
    const p = world.ballPosRL;
    const v = world.ballVelRL;
    const z = Math.max(BALL_R, p[2] + v[2] * t - 0.5 * 650 * t * t);
    return [clamp(p[0] + v[0] * t, -3900, 3900), clamp(p[1] + v[1] * t, -5000, 5000), z];
  }

  private localDir(me: BotCarView, d: Vec3): { fwd: number; right: number; up: number } {
    return { fwd: dot(d, me.fwdRL), right: dot(d, me.rightRL), up: dot(d, me.upRL) };
  }

  private startDodge(angle: number): void {
    this.moveT = 0;
    this.moveKind = 'dodge';
    // Forward dodge (pitch -1 = nose down = forward flip), with a diagonal component toward the ball
    this.dodgeDir = [clamp(angle * 1.5, -1, 1), -1];
  }

  /** In the air: level the car so it lands on its wheels. */
  private recover(me: BotCarView, o: BotControls): void {
    o.pitch = clamp(-me.fwdRL[2] * 3, -1, 1);
    o.roll = clamp(me.rightRL[2] * 3, -1, 1);
  }
}

export const BOT_NAMES = ['Sprocket', 'Nitro', 'Gizmo', 'Bolt', 'Torque', 'Piston', 'Dash', 'Rivet', 'Turbo', 'Axle'];
