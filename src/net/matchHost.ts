// Authoritative Rocket League Match State Machine (1v1, 2v2, 3v3)
// Runs on the P2P Host browser against RocketSimClient (120Hz WASM) and mirrors the Dedicated Server rules 1:1.

import { CarControlsInput, RocketSimClient } from '../physics/simClient';
import {
  DemoEventPayload,
  FORMAT_MAX_PER_TEAM,
  GoalEventPayload,
  MatchFormat,
  MatchPhase,
  NetCarFrame,
  NetInputSample,
  NetTransportKind,
  NetWorldSnapshot,
  PlayerInfo,
  RoomStatePayload,
  rotMatToQuat,
  sanitizePlayerName,
} from './protocol';

export interface ManagedPlayer extends PlayerInfo {
  dodgeDeadzone: number;
  steerSens: number;
  aerialSens: number;
  latestInput: CarControlsInput;
  airPitchSafety: boolean;
}

export interface MatchHostCallbacks {
  onRoomStateChanged: () => void;
  onGoalEvent: (ev: GoalEventPayload) => void;
  onDemoEvent: (ev: DemoEventPayload) => void;
}

const MATCH_DURATION_SEC = 300; // Standard 5:00 Rocket League match
const COUNTDOWN_SEC = 3.0;
const POST_GOAL_TICKS = 360; // Exact 3.0 game seconds (ScoreSlomoCurve)

function zeroControls(): CarControlsInput {
  return {
    throttle: 0,
    steer: 0,
    pitch: 0,
    yaw: 0,
    roll: 0,
    jump: false,
    boost: false,
    handbrake: false,
  };
}

export class MatchHostEngine {
  public roomCode: string;
  public transport: NetTransportKind;
  public format: MatchFormat = '1v1';
  public phase: MatchPhase = 'lobby';
  public hostId: string;
  public players: ManagedPlayer[] = [];

  public blueScore = 0;
  public orangeScore = 0;
  public matchTimeSec = MATCH_DURATION_SEC;
  public countdownSec = 0;
  public overtime = false;
  public winnerTeam: -1 | 0 | 1 = -1;
  public lastScorerName = '';
  public lastScorerTeam: -1 | 0 | 1 = -1;
  public isOwnGoal = false;

  private sim: RocketSimClient;
  private cb: MatchHostCallbacks;
  private prevDemoed: boolean[] = [false, false, false, false, false, false];
  private kickoffCounter = 1;
  private goalHandledForCurrent = false;
  private padCooldownBuf = new Float32Array(34);

  constructor(
    sim: RocketSimClient,
    roomCode: string,
    transport: NetTransportKind,
    hostId: string,
    cb: MatchHostCallbacks
  ) {
    this.sim = sim;
    this.roomCode = roomCode;
    this.transport = transport;
    this.hostId = hostId;
    this.cb = cb;
  }

  addPlayer(
    id: string,
    name: string,
    bodyIndex: number,
    paintIndex: number,
    dodgeDeadzone = 0.5,
    steerSens = 1.3,
    aerialSens = 1.3,
    isHost = false
  ): ManagedPlayer | null {
    const existing = this.players.find((p) => p.id === id);
    if (existing) return existing;

    const maxPerTeam = FORMAT_MAX_PER_TEAM[this.format];
    if (this.players.length >= maxPerTeam * 2) return null;

    const blueCount = this.players.filter((p) => p.team === 0).length;
    const orangeCount = this.players.filter((p) => p.team === 1).length;
    const team: 0 | 1 = blueCount <= orangeCount ? 0 : 1;

    const player: ManagedPlayer = {
      id,
      name: sanitizePlayerName(name),
      team,
      slot: -1,
      bodyIndex: Math.max(0, Math.min(5, bodyIndex)),
      paintIndex: team === 0 ? (paintIndex === 1 ? 0 : paintIndex) : 1,
      isHost,
      goals: 0,
      demos: 0,
      pingMs: 0,
      dodgeDeadzone,
      steerSens,
      aerialSens,
      latestInput: zeroControls(),
      airPitchSafety: false,
    };
    this.players.push(player);
    this.cb.onRoomStateChanged();
    return player;
  }

  removePlayer(id: string): void {
    const idx = this.players.findIndex((p) => p.id === id);
    if (idx === -1) return;
    this.players.splice(idx, 1);

    // If match was running and everyone left or only 0 players remain, return to lobby
    if (this.players.length === 0) {
      this.phase = 'lobby';
      return;
    }

    if (this.hostId === id && this.players.length > 0) {
      this.hostId = this.players[0].id;
      this.players[0].isHost = true;
    }

    if (this.phase !== 'lobby' && this.phase !== 'post_match') {
      // Rebuild active roster cleanly if someone disconnects mid-match
      this.rebuildSimRosterAndKickoff();
    }
    this.cb.onRoomStateChanged();
  }

  updatePlayerProfile(
    id: string,
    patch: { name?: string; bodyIndex?: number; paintIndex?: number; dodgeDeadzone?: number; steerSens?: number; aerialSens?: number }
  ): void {
    const p = this.players.find((x) => x.id === id);
    if (!p) return;
    if (patch.name !== undefined) p.name = sanitizePlayerName(patch.name);
    if (patch.bodyIndex !== undefined) p.bodyIndex = Math.max(0, Math.min(5, patch.bodyIndex));
    if (patch.paintIndex !== undefined) p.paintIndex = Math.max(0, Math.min(4, patch.paintIndex));
    if (patch.dodgeDeadzone !== undefined) p.dodgeDeadzone = patch.dodgeDeadzone;
    if (patch.steerSens !== undefined) p.steerSens = patch.steerSens;
    if (patch.aerialSens !== undefined) p.aerialSens = patch.aerialSens;
    if (p.slot >= 0) {
      this.sim.setCarConfig(p.slot, p.bodyIndex, p.dodgeDeadzone, p.steerSens, p.aerialSens);
    }
    this.cb.onRoomStateChanged();
  }

  switchTeam(id: string, team: 0 | 1): void {
    if (this.phase !== 'lobby') return;
    const p = this.players.find((x) => x.id === id);
    if (!p || p.team === team) return;
    const maxPerTeam = FORMAT_MAX_PER_TEAM[this.format];
    const targetCount = this.players.filter((x) => x.team === team).length;
    if (targetCount >= maxPerTeam) return;
    p.team = team;
    // Give clean team-coded default paint when switching sides
    p.paintIndex = team === 0 ? 0 : 1;
    this.cb.onRoomStateChanged();
  }

  setFormat(format: MatchFormat): void {
    if (this.phase !== 'lobby') return;
    this.format = format;
    this.cb.onRoomStateChanged();
  }

  setPlayerPing(id: string, pingMs: number): void {
    const p = this.players.find((x) => x.id === id);
    if (p) p.pingMs = Math.max(0, Math.round(pingMs));
  }

  applyPlayerInput(id: string, sample: NetInputSample): void {
    const p = this.players.find((x) => x.id === id);
    if (!p) return;
    const c = p.latestInput;
    c.throttle = sample.throttle;
    c.steer = sample.steer;
    c.pitch = sample.pitch;
    c.yaw = sample.yaw;
    c.roll = sample.roll;
    c.jump = sample.jump;
    c.boost = sample.boost;
    c.handbrake = sample.handbrake;
    p.airPitchSafety = sample.airPitchSafety;
  }

  startMatch(): void {
    if (this.players.length < 1) return;
    this.blueScore = 0;
    this.orangeScore = 0;
    this.matchTimeSec = MATCH_DURATION_SEC;
    this.overtime = false;
    this.winnerTeam = -1;
    this.lastScorerName = '';
    this.lastScorerTeam = -1;
    this.isOwnGoal = false;
    for (const p of this.players) {
      p.goals = 0;
      p.demos = 0;
    }
    this.rebuildSimRosterAndKickoff();
    this.cb.onRoomStateChanged();
  }

  returnToLobby(): void {
    this.phase = 'lobby';
    this.sim.setCarsFrozen(true);
    this.cb.onRoomStateChanged();
  }

  private rebuildSimRosterAndKickoff(): void {
    this.sim.clearCars();
    this.sim.setInfiniteBoost(false);
    // Add Blue team first, then Orange team for predictable slot indices
    const ordered = [
      ...this.players.filter((p) => p.team === 0),
      ...this.players.filter((p) => p.team === 1),
    ];
    for (let i = 0; i < ordered.length; i++) {
      const p = ordered[i];
      const slot = this.sim.addCar(p.team, p.bodyIndex);
      p.slot = slot;
      this.sim.setCarConfig(slot, p.bodyIndex, p.dodgeDeadzone, p.steerSens, p.aerialSens);
      p.latestInput = zeroControls();
    }
    const hostPlayer = this.players.find((p) => p.id === this.hostId);
    if (hostPlayer && hostPlayer.slot >= 0) {
      this.sim.setLocalSlot(hostPlayer.slot);
    }
    this.beginKickoffCountdown();
  }

  private beginKickoffCountdown(): void {
    this.kickoffCounter++;
    const seed = (Date.now() & 0xffff) + this.kickoffCounter * 97;
    this.sim.resetMatchKickoff(seed);
    this.sim.setCarsFrozen(true);
    this.phase = 'countdown';
    this.countdownSec = COUNTDOWN_SEC;
    this.goalHandledForCurrent = false;
    for (let i = 0; i < 6; i++) this.prevDemoed[i] = false;
    this.cb.onRoomStateChanged();
  }

  /**
   * Advances authoritative match logic by `ticks` fixed 120Hz physics steps (`dt = ticks / 120`).
   * `realDt` is real wall seconds (used for 3-2-1 countdown regardless of slow-mo).
   */
  stepFixedTicks(ticks: number, realDt: number): void {
    if (this.phase === 'lobby' || this.phase === 'post_match') return;

    if (this.phase === 'countdown') {
      this.countdownSec = Math.max(0, this.countdownSec - realDt);
      this.sim.setCarsFrozen(true);
      if (ticks > 0) this.sim.step(ticks);
      if (this.countdownSec <= 0) {
        this.phase = 'playing';
        this.sim.setCarsFrozen(false);
        this.cb.onRoomStateChanged();
      }
      return;
    }

    if (ticks <= 0) return;

    // Push latest controls for every connected player into their RocketSim car slot
    for (const p of this.players) {
      if (p.slot >= 0) {
        this.sim.setCarControls(p.slot, p.latestInput, p.airPitchSafety);
      }
    }

    this.sim.step(ticks);
    const st = this.sim.state;
    const stepGameSec = ticks / 120;

    // 1. Detect supersonic demolitions across all car slots
    for (let i = 0; i < st.carCount; i++) {
      const car = st.cars[i];
      if (car.isDemoed && !this.prevDemoed[car.slot]) {
        const victim = this.players.find((p) => p.slot === car.slot);
        // Attribute attacker to closest opposing car (prefer supersonic)
        let bestAttacker: ManagedPlayer | undefined;
        let bestScore = Infinity;
        for (let j = 0; j < st.carCount; j++) {
          const other = st.cars[j];
          if (other.slot === car.slot || other.team === car.team || other.isDemoed) continue;
          const d = Math.hypot(
            other.posRL[0] - car.posRL[0],
            other.posRL[1] - car.posRL[1],
            other.posRL[2] - car.posRL[2]
          );
          const score = other.isSupersonic ? d * 0.5 : d;
          if (score < bestScore) {
            bestScore = score;
            bestAttacker = this.players.find((p) => p.slot === other.slot);
          }
        }
        if (bestAttacker) bestAttacker.demos++;
        this.cb.onDemoEvent({
          type: 'demo_event',
          victimSlot: car.slot,
          attackerSlot: bestAttacker?.slot ?? -1,
          victimName: victim?.name ?? 'Player',
          attackerName: bestAttacker?.name ?? 'Opponent',
          victimTeam: car.team,
          posRL: [car.posRL[0], car.posRL[1], car.posRL[2]],
        });
        this.cb.onRoomStateChanged();
      }
      this.prevDemoed[car.slot] = car.isDemoed;
    }

    // 2. Playing phase: clock, 0:00 floor-touch rule, goal detection
    if (this.phase === 'playing') {
      if (st.goalScoredTeam !== -1 && !this.goalHandledForCurrent) {
        this.goalHandledForCurrent = true;
        this.phase = 'goal_scored';
        // goalScoredTeam == 1 means ball entered Orange net (+Y) -> Blue scored!
        // goalScoredTeam == 0 means ball entered Blue net (-Y) -> Orange scored!
        const scoredOnTeam: 0 | 1 = st.goalScoredTeam === 1 ? 1 : 0;
        const scoringTeam: 0 | 1 = scoredOnTeam === 1 ? 0 : 1;

        if (scoringTeam === 0) this.blueScore++;
        else this.orangeScore++;

        const touchSlot = this.sim.getLastTouchSlot();
        const toucher = this.players.find((p) => p.slot === touchSlot);
        const isOwnGoal = toucher ? toucher.team !== scoringTeam : false;
        if (toucher && !isOwnGoal) {
          toucher.goals++;
        }
        this.lastScorerName = toucher ? toucher.name : scoringTeam === 0 ? 'BLUE' : 'ORANGE';
        this.lastScorerTeam = scoringTeam;
        this.isOwnGoal = isOwnGoal;

        this.cb.onGoalEvent({
          type: 'goal_event',
          scoredOnTeam,
          scoringTeam,
          scorerName: this.lastScorerName,
          isOwnGoal,
          speedKmh: st.goalSpeedKmh,
          blueScore: this.blueScore,
          orangeScore: this.orangeScore,
          overtime: this.overtime,
        });
        this.cb.onRoomStateChanged();
        return;
      }

      if (this.overtime) {
        this.matchTimeSec += stepGameSec;
      } else {
        this.matchTimeSec = Math.max(0, this.matchTimeSec - stepGameSec);
        // Exact Rocket League 0:00 rule: match only ends when ball touches the ground!
        if (this.matchTimeSec <= 0) {
          const ballOnGround = st.ballPosRL[2] <= 96.5 && Math.abs(st.ballVelRL[2]) < 45;
          if (ballOnGround) {
            if (this.blueScore === this.orangeScore) {
              // Enter Sudden Death Overtime!
              this.overtime = true;
              this.matchTimeSec = 0;
              this.beginKickoffCountdown();
            } else {
              this.finishMatch();
            }
          }
        }
      }
      return;
    }

    // 3. Post-goal slow-mo phase (360 ticks = exact 3.0 game seconds)
    if (this.phase === 'goal_scored' && st.postGoalTicks >= POST_GOAL_TICKS) {
      if (this.overtime) {
        this.finishMatch();
      } else if (this.matchTimeSec <= 0 && this.blueScore !== this.orangeScore) {
        this.finishMatch();
      } else {
        this.beginKickoffCountdown();
      }
    }
  }

  private finishMatch(): void {
    this.phase = 'post_match';
    this.winnerTeam = this.blueScore > this.orangeScore ? 0 : this.orangeScore > this.blueScore ? 1 : -1;
    this.sim.setCarsFrozen(true);
    this.cb.onRoomStateChanged();
  }

  buildRoomStateFor(viewerId: string): RoomStatePayload {
    const viewer = this.players.find((p) => p.id === viewerId);
    return {
      type: 'room_state',
      roomCode: this.roomCode,
      transport: this.transport,
      format: this.format,
      phase: this.phase,
      hostId: this.hostId,
      yourId: viewerId,
      yourSlot: viewer?.slot ?? -1,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        team: p.team,
        slot: p.slot,
        bodyIndex: p.bodyIndex,
        paintIndex: p.paintIndex,
        isHost: p.id === this.hostId,
        goals: p.goals,
        demos: p.demos,
        pingMs: p.pingMs,
      })),
      blueScore: this.blueScore,
      orangeScore: this.orangeScore,
      overtime: this.overtime,
      matchDurationSec: MATCH_DURATION_SEC,
      winnerTeam: this.winnerTeam,
      lastScorerName: this.lastScorerName,
      lastScorerTeam: this.lastScorerTeam,
      isOwnGoal: this.isOwnGoal,
    };
  }

  buildWorldSnapshot(): NetWorldSnapshot {
    const st = this.sim.state;
    for (let i = 0; i < 34; i++) {
      this.padCooldownBuf[i] = st.boostPads[i]?.cooldown ?? 0;
    }
    const cars: NetCarFrame[] = [];
    for (let i = 0; i < st.carCount; i++) {
      const c = st.cars[i];
      const player = this.players.find((p) => p.slot === c.slot);
      let flags = 0;
      if (c.isOnGround) flags |= 1;
      if (c.isSupersonic) flags |= 2;
      if (c.isJumping) flags |= 4;
      if (c.hasJumped) flags |= 8;
      if (c.hasDoubleJumped) flags |= 16;
      if (c.hasFlipped) flags |= 32;
      if (c.isFlipping) flags |= 64;
      if (c.isBoosting) flags |= 128;
      if (c.isDemoed) flags |= 256;
      if (c.isAutoFlipping) flags |= 512;

      cars.push({
        slot: c.slot,
        team: c.team,
        bodyIndex: c.bodyIndex,
        paintIndex: player?.paintIndex ?? (c.team === 0 ? 0 : 1),
        flags,
        boost: c.boost,
        demoRespawnTimer: c.demoRespawnTimer,
        pos: [c.posRL[0], c.posRL[1], c.posRL[2]],
        vel: [c.velRL[0], c.velRL[1], c.velRL[2]],
        angVel: [c.angVelRL[0], c.angVelRL[1], c.angVelRL[2]],
        quat: rotMatToQuat(c.fwdRL, c.rightRL, c.upRL),
        forwardSpeedUU: c.forwardSpeedUU,
        wheelSusp: [c.wheelSusp[0], c.wheelSusp[1], c.wheelSusp[2], c.wheelSusp[3]],
        wheelSteerFront: [c.wheelSteer[0], c.wheelSteer[1]],
        handbrakeVal: c.handbrakeVal,
        hasFlipOrJump: c.hasFlipOrJump,
        hasFlipReset: c.hasFlipReset,
      });
    }

    return {
      tick: st.tickCount,
      phase: this.phase,
      matchTimeSec: this.matchTimeSec,
      countdownSec: this.countdownSec,
      overtime: this.overtime,
      blueScore: this.blueScore,
      orangeScore: this.orangeScore,
      goalScoredTeam: st.goalScoredTeam,
      goalSpeedKmh: st.goalSpeedKmh,
      postGoalTicks: st.postGoalTicks,
      postGoalTimeDilation: st.postGoalTimeDilation,
      ballExploded: st.ballExploded,
      goalExplosionActive: st.goalExplosionActive,
      goalExplosionOriginRL: [
        st.goalExplosionOriginRL[0],
        st.goalExplosionOriginRL[1],
        st.goalExplosionOriginRL[2],
      ],
      goalExplosionRadius: st.goalExplosionRadius,
      lastBallHitTick: st.lastBallHitTick,
      lastBallHitExtraVel: [
        st.lastBallHitExtraVel[0],
        st.lastBallHitExtraVel[1],
        st.lastBallHitExtraVel[2],
      ],
      ballPos: [st.ballPosRL[0], st.ballPosRL[1], st.ballPosRL[2]],
      ballVel: [st.ballVelRL[0], st.ballVelRL[1], st.ballVelRL[2]],
      ballAngVel: [st.ballAngVelRL[0], st.ballAngVelRL[1], st.ballAngVelRL[2]],
      ballQuat: rotMatToQuat(st.ballFwdRL, st.ballRightRL, st.ballUpRL),
      padCooldowns: this.padCooldownBuf,
      cars,
    };
  }
}
