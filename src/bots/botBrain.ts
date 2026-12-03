/**
 * Car-soccer bot.
 *
 * Each frame a bot looks at the ball and every car (RocketSim coordinates: Unreal units, +Z up,
 * Blue defends -Y / attacks +Y), picks a role, then turns that into throttle, steer, powerslide,
 * boost, jump and dodge inputs.
 *
 * Roles:
 *  - save:    the ball is heading into our net and we're the best-placed defender -> intercept it
 *  - attack:  closest to the ball -> hit it "through" toward the far post (or clear it to the
 *             side when it's deep in our half)
 *  - support: hang back at the back post, grabbing big boost pads on the way when low
 *
 * Driving uses powerslide (handbrake) for sharp turns at speed, like a human would.
 * Difficulty changes reaction time, aim precision, boost use, dodges and aerials.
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
  /** 'heatseeker' switches on the homing-ball playbook (other modes play standard soccar logic) */
  gameMode?: string;
  /** Heatseeker: sign of the net the ball is homing toward (+1 = orange/+Y, -1 = blue/-Y, 0 = neutral) */
  hsTargetDir?: number;
  /** Heatseeker: the speed the ball accelerates toward (UU/s) */
  hsTargetSpeed?: number;
  /** Car slots driven by people (the RuofanGPT boss hunts these first) */
  humanSlots?: number[];
}

interface DifficultyTuning {
  thinkInterval: number; // seconds between re-planning (reaction time)
  steerGain: number;
  maxThrottle: number;
  boostUse: 'kickoff' | 'smart' | 'aggressive';
  dodges: boolean;
  aerials: boolean;
  powerslides: boolean;
  saves: boolean;
  aimError: number; // UU of random target error
}

const TUNING: Record<BotDifficulty, DifficultyTuning> = {
  rookie: { thinkInterval: 0.25, steerGain: 2.4, maxThrottle: 0.9, boostUse: 'kickoff', dodges: false, aerials: false, powerslides: true, saves: false, aimError: 240 },
  pro: { thinkInterval: 0.1, steerGain: 3.4, maxThrottle: 1, boostUse: 'smart', dodges: true, aerials: false, powerslides: true, saves: true, aimError: 90 },
  allstar: { thinkInterval: 0.035, steerGain: 4.2, maxThrottle: 1, boostUse: 'aggressive', dodges: true, aerials: true, powerslides: true, saves: true, aimError: 25 },
};

const GOAL_Y = 5120;
const GOAL_HALF_W = 893;
const BALL_R = 92;
const ARENA_X = 4096;
const ARENA_Y = 5120;
const BIG_PADS: Array<[number, number]> = [
  [-3072, -4096], [3072, -4096], [-3584, 0], [3584, 0], [-3072, 4096], [3072, 4096],
];

type Vec3 = [number, number, number];
const sub = (a: Vec3, b: Vec3): Vec3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const dot = (a: Vec3, b: Vec3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const len2d = (a: Vec3) => Math.hypot(a[0], a[1]);
const clamp = (v: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, v));

/**
 * Heatseeker path: the ball steers itself toward the target net's centre at (at least) its target
 * speed, so a ballistic prediction is useless. Model it as a constant-speed homing missile with a
 * limited turn rate, ignoring gravity, sampled every 1/30 s up to 3 s.
 */
function predictHeatseekerPath(pos: Vec3, vel: Vec3, targetDir: number, targetSpeed: number): Vec3[] {
  // Mirrors RocketSim's Ball::_PreTickUpdate for Heatseeker: yaw/pitch ease toward the target point in
  // the net at a rate proportional to speed / 4600 (yaw x1.45, pitch x0.78, pitch clamped to +-38 deg),
  // and speed eases toward the target speed. Stepped at 120 Hz, sampled every 4 ticks (1/30 s).
  const out: Vec3[] = [];
  const p: Vec3 = [pos[0], pos[1], pos[2]];
  let spd = Math.max(Math.hypot(vel[0], vel[1], vel[2]), 300);
  let yaw = Math.atan2(vel[1], vel[0]);
  let pitch = Math.atan2(vel[2], Math.hypot(vel[0], vel[1]));
  const tgt: Vec3 = [0, targetDir * GOAL_Y, 320];
  const dt = 1 / 120;
  const maxPitch = (7000 * Math.PI) / 32768;
  let dir = targetDir;
  for (let i = 0; i < 360; i++) {
    tgt[1] = dir * GOAL_Y;
    const to = sub(tgt, p);
    const gYaw = Math.atan2(to[1], to[0]);
    const gPitch = Math.atan2(to[2], Math.hypot(to[0], to[1]));
    let dYaw = gYaw - yaw;
    while (dYaw > Math.PI) dYaw -= Math.PI * 2;
    while (dYaw < -Math.PI) dYaw += Math.PI * 2;
    const k = (spd / 4600) * dt;
    yaw += dYaw * k * 1.45;
    pitch = clamp(pitch + (gPitch - pitch) * k * 0.78, -maxPitch, maxPitch);
    spd += (targetSpeed - spd) * 0.3;
    const cp = Math.cos(pitch);
    const v: Vec3 = [Math.cos(yaw) * cp * spd, Math.sin(yaw) * cp * spd, Math.sin(pitch) * spd];
    p[0] += v[0] * dt; p[1] += v[1] * dt; p[2] += v[2] * dt;
    if (p[2] < BALL_R) { p[2] = BALL_R; pitch = Math.abs(pitch); }
    if (Math.abs(p[0]) > ARENA_X - BALL_R) { p[0] = Math.sign(p[0]) * (ARENA_X - BALL_R); yaw = Math.PI - yaw; }
    if (Math.abs(p[1]) > ARENA_Y - BALL_R && (Math.abs(p[0]) > GOAL_HALF_W || p[2] > 642)) {
      // missed the net and hit the back wall: it bounces out and starts homing at the other net
      p[1] = Math.sign(p[1]) * (ARENA_Y - BALL_R);
      yaw = -yaw;
      if (Math.sign(p[1]) === dir) dir = -dir;
    }
    if (i % 4 === 3) out.push([p[0], p[1], p[2]]);
  }
  return out;
}

/** Ball path prediction with floor/wall bounces (restitution 0.6), sampled every 1/30 s up to 3 s. */
function predictPath(pos: Vec3, vel: Vec3): Vec3[] {
  const out: Vec3[] = [];
  const p: Vec3 = [pos[0], pos[1], pos[2]];
  const v: Vec3 = [vel[0], vel[1], vel[2]];
  const dt = 1 / 30;
  for (let i = 0; i < 90; i++) {
    v[2] -= 650 * dt;
    // air drag 0.03
    const drag = 1 - 0.03 * dt;
    v[0] *= drag; v[1] *= drag; v[2] *= drag;
    p[0] += v[0] * dt; p[1] += v[1] * dt; p[2] += v[2] * dt;
    if (p[2] < BALL_R) { p[2] = BALL_R; if (v[2] < 0) v[2] = -v[2] * 0.6; v[0] *= 0.92; v[1] *= 0.92; }
    if (Math.abs(p[0]) > ARENA_X - BALL_R) { p[0] = Math.sign(p[0]) * (ARENA_X - BALL_R); v[0] = -v[0] * 0.6; }
    // back walls (outside the goal mouth)
    if (Math.abs(p[1]) > ARENA_Y - BALL_R && (Math.abs(p[0]) > GOAL_HALF_W || p[2] > 642)) {
      p[1] = Math.sign(p[1]) * (ARENA_Y - BALL_R); v[1] = -v[1] * 0.6;
    }
    out.push([p[0], p[1], p[2]]);
  }
  return out;
}

/** RuofanGPT drives a bit slower than everyone else: it stops boosting well below supersonic */
const HUNTER_MAX_BOOST_SPEED = 1750;

export class BotBrain {
  private tuning: DifficultyTuning;
  private thinkTimer = 0;
  private target: Vec3 = [0, 0, 0];
  private targetArriveSpeed = 2300; // slow down when arriving at a hold position
  private wantBoost = false;
  private role: 'attack' | 'support' | 'save' = 'attack';
  /** Jump/dodge sequencer: time since the manoeuvre started, -1 when idle */
  private moveT = -1;
  private moveKind: 'dodge' | 'aerial' | 'none' = 'none';
  private dodgeDir: [number, number] = [0, -1];
  private sliding = false;
  private aimJitter: [number, number] = [0, 0];
  private path: Vec3[] = [];
  /** playing Heatseeker this frame (higher jump touches are worth going for) */
  private hsMode = false;
  /** RuofanGPT boss: hunts players down for demos before it cares about the ball */
  private hunter = false;
  /** hunter is chasing a car right now (ball touches, dodges and aerials are off) */
  private hunting = false;
  private readonly out: BotControls = { throttle: 0, steer: 0, pitch: 0, yaw: 0, roll: 0, jump: false, boost: false, handbrake: false };

  constructor(public readonly slot: number, public readonly team: 0 | 1, difficulty: BotDifficulty) {
    this.tuning = TUNING[difficulty];
  }

  setDifficulty(d: BotDifficulty): void {
    this.tuning = TUNING[d];
  }

  setHunter(v: boolean): void {
    this.hunter = v;
    if (!v) this.hunting = false;
  }

  reset(): void {
    this.moveT = -1;
    this.moveKind = 'none';
    this.thinkTimer = 0;
    this.sliding = false;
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
      this.thinkTimer = this.hunter ? Math.min(this.tuning.thinkInterval, 0.08) : this.tuning.thinkInterval;
      this.aimJitter = [(Math.random() - 0.5) * this.tuning.aimError, (Math.random() - 0.5) * this.tuning.aimError];
      this.hsMode = world.gameMode === 'heatseeker';
      const hs = this.hsMode && (world.hsTargetDir ?? 0) !== 0;
      this.path = hs
        ? predictHeatseekerPath(world.ballPosRL, world.ballVelRL, world.hsTargetDir ?? 0, world.hsTargetSpeed ?? 2900)
        : predictPath(world.ballPosRL, world.ballVelRL);
      this.hunting = this.hunter && this.planHunt(world, me, speed);
      if (this.hunting) {
        // target already set
      } else if (world.gameMode === 'heatseeker') this.planHeatseeker(world, me, attackSign, speed);
      else this.plan(world, me, attackSign, speed);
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
        const aim = this.localDir(me, sub(this.ballAt(0.35), me.posRL));
        o.jump = this.moveT < 0.22;
        o.boost = me.boost > 0;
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
      this.sliding = false;
      return o;
    }

    // ---------- Drive to target (with powerslide turns) ----------
    const local = this.localDir(me, sub(this.target, me.posRL));
    const angle = Math.atan2(local.right, local.fwd);
    const absA = Math.abs(angle);
    const distTarget = len2d(sub(this.target, me.posRL));
    o.steer = clamp(angle * this.tuning.steerGain, -1, 1);
    o.throttle = this.tuning.maxThrottle;
    // Arrive gently at hold positions (support / waiting in net)
    if (distTarget < 600 && this.targetArriveSpeed < 2300) {
      o.throttle = speed > this.targetArriveSpeed ? -0.3 : clamp(distTarget / 600, 0.15, 1);
    }
    if (absA > 2.2 && distTarget < 700 && speed < 900) o.throttle = -1; // tight spot: reverse-turn
    // Powerslide: start on sharp turns at speed, hold until we're pointed (nearly) right
    if (this.tuning.powerslides) {
      if (!this.sliding && absA > 1.05 && speed > 900 && distTarget > 350) this.sliding = true;
      if (this.sliding && (absA < 0.4 || speed < 500)) this.sliding = false;
      o.handbrake = this.sliding;
      if (this.sliding) o.steer = Math.sign(angle);
    }
    o.boost = this.wantBoost && absA < 0.3 && !this.sliding && me.boost > 0 && speed < (this.hunter ? HUNTER_MAX_BOOST_SPEED : 2250);
    if (this.hunting) {
      // A wreck needs nothing but contact: stay planted and keep the nose on the target
      o.throttle = absA > 2.2 && distTarget < 700 && speed < 900 ? -1 : 1;
      return o;
    }

    // ---------- Decide to dodge / aerial into the ball ----------
    const ballAhead = this.localDir(me, toBall);
    const ballAng = Math.atan2(ballAhead.right, ballAhead.fwd);
    const ballInFront = ballAhead.fwd > 0 && Math.abs(ballAng) < 0.5;
    if (this.tuning.dodges && ballInFront && this.moveT < 0 && this.role !== 'support') {
      const closing = distBall < 300 + speed * 0.12;
      if (closing && ball[2] < 250) {
        this.startDodge(ballAng);
      } else if (this.hsMode && ball[2] >= 250 && ball[2] < 470 && distBall < 260 + speed * 0.28) {
        // Heatseeker ball cruises ~320 UU up: double-jump into it (a touch is all that's needed)
        this.startDodge(0);
        this.dodgeDir = [0, 0];
      } else if (world.isKickoff && distBall < 700 && speed > 1100) {
        this.startDodge(ballAng);
      } else if (!world.isKickoff && speed > 1300 && speed < 2000 && distTarget > 2500 && absA < 0.08 && me.boost < 10) {
        this.startDodge(0); // speed flip-forward when there's no boost to spend
      }
    }
    if (this.tuning.aerials && this.moveT < 0 && ball[2] > 450 && ball[2] < 1700 && distBall < ball[2] * 1.6 + 300 && ballInFront && me.boost > 35 && (this.role === 'save' || (world.gameMode !== 'heatseeker' && Math.sign(ball[1] - me.posRL[1]) === attackSign))) {
      this.moveT = 0;
      this.moveKind = 'aerial';
    }
    return o;
  }

  /**
   * RuofanGPT: pick a victim (the nearest person, else the nearest opponent) and drive at where it
   * will be. Returns false when there's nobody to hunt (all wrecked / respawning) so normal play runs.
   */
  private planHunt(world: BotWorldView, me: BotCarView, speed: number): boolean {
    const humans = new Set(world.humanSlots ?? []);
    let best: BotCarView | null = null;
    let bestScore = Infinity;
    for (const c of world.cars) {
      if (c.team === this.team || c.isDemoed || c.slot === this.slot) continue;
      const d = len2d(sub(c.posRL, me.posRL));
      // people come first: a bot opponent only counts if it is far closer than any person
      const score = humans.has(c.slot) ? d : d + 6000;
      if (score < bestScore) {
        bestScore = score;
        best = c;
      }
    }
    if (!best) return false;
    const d = len2d(sub(best.posRL, me.posRL));
    const closing = Math.max(speed, 1100);
    const lead = clamp(d / closing, 0, 1.1) * 0.85;
    const tx = best.posRL[0] + best.velRL[0] * lead;
    const ty = best.posRL[1] + best.velRL[1] * lead;
    // stay inside the field (Hoops court is smaller); aim at the ground below airborne targets
    const [ex, ey] = world.gameMode === 'hoops' ? [2800, 3400] : [3900, 5000];
    this.target = [clamp(tx, -ex, ex), clamp(ty, -ey, ey), 17];
    this.targetArriveSpeed = 2300;
    this.wantBoost = true;
    this.role = 'attack';
    return true;
  }

  private ballAt(t: number): Vec3 {
    const i = clamp(Math.round(t * 30) - 1, 0, this.path.length - 1);
    return this.path[i] ?? [0, 0, BALL_R];
  }

  /** First predicted ball position this car can reach in time (on or near the ground). */
  private interceptPoint(me: BotCarView, speed: number): { pos: Vec3; t: number } {
    const carSpeed = Math.max(speed, 1000);
    const boostBonus = me.boost > 20 ? 400 : 0;
    for (let i = 0; i < this.path.length; i++) {
      const p = this.path[i];
      const t = (i + 1) / 30;
      if (p[2] > (this.hsMode ? 470 : 300) && !this.tuning.aerials) continue;
      const d = len2d(sub(p, me.posRL)) - BALL_R;
      const reach = (carSpeed + boostBonus * Math.min(1, t)) * t;
      if (reach >= d) return { pos: p, t };
    }
    return { pos: this.path[this.path.length - 1] ?? [0, 0, BALL_R], t: 3 };
  }

  /**
   * Heatseeker playbook. Any touch sends the ball homing at the toucher's opponent's net, so:
   *  - neutral ball (kickoff / after a reset): race for the first touch;
   *  - ball homing at OUR net: the best-placed bot cuts across its curving path to touch it (direction
   *    barely matters: a touch is a redirect); everyone else drops into the goal mouth as a last line;
   *  - ball homing at THEIR net: do NOT chase it (their touch sends it straight back at us); instead
   *    one bot shadows it from a distance on our side and the rest reset to a defensive spread.
   * Boost is infinite in Heatseeker, so bots boost freely whenever they're lined up.
   */
  private planHeatseeker(world: BotWorldView, me: BotCarView, attackSign: number, speed: number): void {
    const ball = world.ballPosRL;
    const dir = world.hsTargetDir ?? 0;
    const ownGoalY = -GOAL_Y * attackSign;
    const mates = world.cars.filter((c) => c.team === this.team && !c.isDemoed);
    const others = mates.filter((c) => c.slot !== me.slot);
    this.targetArriveSpeed = 2300;
    this.wantBoost = true;

    // estimated time for a car to reach the ball's path (uses the homing prediction)
    const reachTime = (c: BotCarView) => {
      const carSpeed = Math.max(1400, Math.hypot(c.velRL[0], c.velRL[1]));
      for (let i = 0; i < this.path.length; i++) {
        const t = (i + 1) / 30;
        if (len2d(sub(this.path[i], c.posRL)) - BALL_R <= (carSpeed + 500) * t) return t;
      }
      return 9;
    };
    const myReach = reachTime(me);
    const iAmFirst = others.every((c) => reachTime(c) > myReach - 0.05);

    if (dir === 0 || world.isKickoff) {
      // Neutral: closest goes for the touch, the rest cover
      this.role = iAmFirst ? 'attack' : 'support';
      if (this.role === 'attack') {
        const hit = world.isKickoff ? { pos: ball, t: 0 } : this.interceptPoint(me, speed);
        this.target = [hit.pos[0] + this.aimJitter[0] * 0.5, hit.pos[1] - attackSign * (world.isKickoff ? 0 : BALL_R), 0];
      } else {
        this.target = [(me.slot % 2 ? 1 : -1) * 900, ownGoalY + attackSign * 1800, 0];
        this.targetArriveSpeed = 500;
        this.wantBoost = len2d(sub(this.target, me.posRL)) > 1500;
      }
      return;
    }

    if (Math.sign(dir) === -attackSign) {
      // Incoming at our net
      if (iAmFirst || others.length === 0) {
        this.role = 'save';
        const hit = this.interceptPoint(me, speed);
        // approach from the goal side so the touch also knocks it away from our net
        const fromGoal = sub(hit.pos, [0, ownGoalY, 0]);
        const fl = Math.hypot(fromGoal[0], fromGoal[1]) || 1;
        this.target = [hit.pos[0] - (fromGoal[0] / fl) * (BALL_R + 30), hit.pos[1] - (fromGoal[1] / fl) * (BALL_R + 30), 0];
        // too late to meet it in the field: get into the goal mouth on its line
        if (myReach > 2.6 || (me.posRL[1] - hit.pos[1]) * attackSign > 300) {
          this.target = [clamp(ball[0] * 0.25, -GOAL_HALF_W + 200, GOAL_HALF_W - 200), ownGoalY + attackSign * 180, 0];
        }
      } else {
        // Last line: sit in the net on the ball's side, facing out
        this.role = 'support';
        const side = ball[0] >= 0 ? 1 : -1;
        this.target = [side * GOAL_HALF_W * 0.45 * (me.slot % 2 ? 1 : 0.4), ownGoalY + attackSign * 220, 0];
        this.targetArriveSpeed = 250;
      }
      return;
    }

    // Outgoing at their net: shadow, don't touch
    this.role = 'support';
    const shadowSlot = [...mates].sort((a, b) => Math.abs(a.posRL[1] - ball[1]) - Math.abs(b.posRL[1] - ball[1]))[0]?.slot;
    if (shadowSlot === me.slot) {
      // follow it in ~700 UU behind on its line, so when a defender redirects it we re-touch it
      // straight away (before it builds speed back toward our net)
      const y = clamp(ball[1] - attackSign * 700, -GOAL_Y + 400, GOAL_Y - 400);
      this.target = [clamp(ball[0] * 0.8, -3200, 3200), y, 0];
    } else {
      const lane = mates.length > 2 ? ((me.slot % 3) - 1) * 1400 : (me.slot % 2 ? 1 : -1) * 1000;
      this.target = [lane, ownGoalY + attackSign * 2000, 0];
      this.targetArriveSpeed = 400;
    }
    this.wantBoost = len2d(sub(this.target, me.posRL)) > 1800;
  }

  private plan(world: BotWorldView, me: BotCarView, attackSign: number, speed: number): void {
    const ball = world.ballPosRL;
    const ownGoalY = -GOAL_Y * attackSign;
    const mates = world.cars.filter((c) => c.team === this.team && !c.isDemoed);
    const timeTo = (c: BotCarView) => len2d(sub(ball, c.posRL)) / Math.max(1100, Math.hypot(c.velRL[0], c.velRL[1]));
    let closestSlot = me.slot;
    let best = Infinity;
    for (const c of mates) {
      const t = timeTo(c);
      if (t < best) {
        best = t;
        closestSlot = c.slot;
      }
    }
    // Who is nearest our own goal (the "last man")
    let lastSlot = me.slot;
    let lastD = Infinity;
    for (const c of mates) {
      const d = Math.abs(c.posRL[1] - ownGoalY);
      if (d < lastD) {
        lastD = d;
        lastSlot = c.slot;
      }
    }

    // Is the ball on its way into our net?
    let threat = false;
    for (let i = 0; i < this.path.length; i += 3) {
      const p = this.path[i];
      if (Math.abs(p[1]) > GOAL_Y - 60 && Math.sign(p[1]) === Math.sign(ownGoalY) && Math.abs(p[0]) < GOAL_HALF_W + 60 && p[2] < 700) {
        threat = true;
        break;
      }
    }

    this.targetArriveSpeed = 2300;
    if (this.tuning.saves && threat && (lastSlot === me.slot || mates.length === 1) && !world.isKickoff) {
      this.role = 'save';
      const hit = this.interceptPoint(me, speed);
      // Meet the ball between it and our net, approaching from the goal side so we push it out
      const fromGoal = sub(hit.pos, [0, ownGoalY, 0]);
      const fl = Math.hypot(fromGoal[0], fromGoal[1]) || 1;
      this.target = [hit.pos[0] - (fromGoal[0] / fl) * (BALL_R + 40), hit.pos[1] - (fromGoal[1] / fl) * (BALL_R + 40), 0];
      // If we're on the wrong side, race back to the post first
      if ((me.posRL[1] - hit.pos[1]) * attackSign > 0) {
        this.target = [clamp(hit.pos[0], -GOAL_HALF_W + 150, GOAL_HALF_W - 150) * 0.6, ownGoalY + attackSign * 250, 0];
      }
      this.wantBoost = this.tuning.boostUse !== 'kickoff' || threat;
      return;
    }

    this.role = world.isKickoff || closestSlot === me.slot || mates.length === 1 ? 'attack' : 'support';

    if (this.role === 'attack') {
      const hit = world.isKickoff ? { pos: ball, t: 0 } : this.interceptPoint(me, speed);
      const pred = hit.pos;
      // Deep in our half: clear toward the nearest side wall instead of shooting through traffic
      const deepOwnHalf = (pred[1] - ownGoalY) * attackSign < 2200;
      let aimPt: Vec3;
      if (deepOwnHalf) {
        aimPt = [pred[0] >= 0 ? ARENA_X : -ARENA_X, pred[1] + attackSign * 2500, 0];
      } else {
        // Shoot at the far post: aim to the side of the goal away from the ball's x
        const farPostX = pred[0] > 0 ? -GOAL_HALF_W * 0.55 : GOAL_HALF_W * 0.55;
        aimPt = [farPostX, GOAL_Y * attackSign, 0];
      }
      const toAim = sub(aimPt, pred);
      const al = Math.hypot(toAim[0], toAim[1]) || 1;
      const behind = world.isKickoff ? 0 : BALL_R + 60;
      this.target = [pred[0] - (toAim[0] / al) * behind + this.aimJitter[0], pred[1] - (toAim[1] / al) * behind + this.aimJitter[1], 0];
      // On the wrong side of the ball: loop around via the far side instead of pushing it toward our net
      const wrongSide = (me.posRL[1] - pred[1]) * attackSign > 120;
      if (wrongSide && !world.isKickoff) {
        const sideX = me.posRL[0] > pred[0] ? 1 : -1;
        this.target = [clamp(pred[0] + sideX * 700, -ARENA_X + 300, ARENA_X - 300), pred[1] - attackSign * 900, 0];
      }
      const dist = len2d(sub(this.target, me.posRL));
      this.wantBoost =
        world.isKickoff ||
        (this.tuning.boostUse === 'aggressive' && dist > 450) ||
        (this.tuning.boostUse === 'smart' && dist > 1200);
    } else {
      // Support: low boost -> grab the nearest big pad on our side; otherwise hold the back post
      if (me.boost < 30 && this.tuning.boostUse !== 'kickoff') {
        let bp = BIG_PADS[0];
        let bd = Infinity;
        for (const p of BIG_PADS) {
          if ((p[1] - ownGoalY) * attackSign > 4200) continue; // stay out of the enemy corner
          const d = Math.hypot(p[0] - me.posRL[0], p[1] - me.posRL[1]);
          if (d < bd) {
            bd = d;
            bp = p;
          }
        }
        this.target = [bp[0], bp[1], 0];
        this.wantBoost = false;
        return;
      }
      const backPostX = ball[0] > 0 ? -GOAL_HALF_W * 0.7 : GOAL_HALF_W * 0.7;
      const depth = clamp(Math.abs(ball[1] - ownGoalY) * 0.45, 500, 3200);
      this.target = [backPostX + (me.slot % 2 ? 300 : -300), ownGoalY + attackSign * depth, 0];
      this.targetArriveSpeed = 300;
      this.wantBoost = this.tuning.boostUse !== 'kickoff' && len2d(sub(this.target, me.posRL)) > 2500;
    }
  }

  private localDir(me: BotCarView, d: Vec3): { fwd: number; right: number; up: number } {
    return { fwd: dot(d, me.fwdRL), right: dot(d, me.rightRL), up: dot(d, me.upRL) };
  }

  private startDodge(angle: number): void {
    this.moveT = 0;
    this.moveKind = 'dodge';
    this.dodgeDir = [clamp(angle * 1.5, -1, 1), -1];
  }

  /** In the air: level the car so it lands on its wheels. */
  private recover(me: BotCarView, o: BotControls): void {
    o.pitch = clamp(-me.fwdRL[2] * 3, -1, 1);
    o.roll = clamp(me.rightRL[2] * 3, -1, 1);
  }
}

export const BOT_NAMES = ['Sprocket', 'Nitro', 'Gizmo', 'Bolt', 'Torque', 'Piston', 'Dash', 'Rivet', 'Turbo', 'Axle'];
