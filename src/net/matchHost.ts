// Authoritative Rocket League Match State Machine (1v1, 2v2, 3v3 · Soccar / Heatseeker / Dropshot)
// Runs on the P2P Host browser against RocketSimClient (120Hz WASM) and mirrors the Dedicated Server rules 1:1.

import { BOSS_BODY_INDEX, GameModeId, MapLightingTheme } from '../physics/constants';
import type { TimeOfDay } from '../render/graphicsSettings';
import { CarControlsInput, RocketSimClient } from '../physics/simClient';
import type { PlayerTagId } from '../account/tags';
import {
  ChatMessagePayload,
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
  sanitizeChatText,
  sanitizePlayerLevel,
  sanitizePlayerName,
  sanitizePlayerTags,
} from './protocol';

export interface ManagedPlayer extends PlayerInfo {
  dodgeDeadzone: number;
  steerSens: number;
  aerialSens: number;
  latestInput: CarControlsInput;
  airPitchSafety: boolean;
  lastChatAtMs: number;
}

export interface MatchHostCallbacks {
  onRoomStateChanged: () => void;
  onGoalEvent: (ev: GoalEventPayload) => void;
  onDemoEvent: (ev: DemoEventPayload) => void;
  onChatMessage?: (msg: ChatMessagePayload) => void;
}

import type { HostAdminCommand } from './protocol';
const MATCH_DURATION_SEC = 300; // Standard 5:00 Rocket League match
const COUNTDOWN_SEC = 3.0;
const POST_GOAL_TICKS = 600; // 5.0 game seconds (~5.53s wall time) to show the full goal explosion
const GOAL_REPLAY_SEC = 7.6; // Fits full ~7.37s goal replay + slow-mo cleanly within the 8s goal horn window
const HEATSEEKER_WIN_GOALS = 7;

/** The RuofanGPT boss bot: the only player allowed the huge body (index 7); it demolishes on any contact. */
export function isBossId(id: string): boolean {
  return id.startsWith('bot-boss');
}

function clampBody(id: string, bodyIndex: number): number {
  if (isBossId(id) && bodyIndex === BOSS_BODY_INDEX) return BOSS_BODY_INDEX;
  return Math.max(0, Math.min(6, Math.round(bodyIndex) || 0));
}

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
  public gameMode: GameModeId = 'soccar';
  public mapTheme: MapLightingTheme | undefined;
  public timeOfDay: TimeOfDay | undefined;

  /** The host's map and time of day, shared with everyone in the room. */
  setMap(theme: MapLightingTheme, tod: TimeOfDay): void {
    if (this.mapTheme === theme && this.timeOfDay === tod) return;
    this.mapTheme = theme;
    this.timeOfDay = tod;
    this.cb.onRoomStateChanged();
  }
  public phase: MatchPhase = 'lobby';
  public hostId: string;
  public players: ManagedPlayer[] = [];

  public blueScore = 0;
  public orangeScore = 0;
  /** match length set by the host; 0 = no time limit */
  public matchDurationSec = MATCH_DURATION_SEC;
  public matchTimeSec = MATCH_DURATION_SEC;
  /** players the host removed; they can't rejoin this room */
  private kicked = new Set<string>();
  public countdownSec = 0;
  public overtime = false;
  public winnerTeam: -1 | 0 | 1 = -1;
  public lastScorerName = '';
  public lastScorerTeam: -1 | 0 | 1 = -1;
  public isOwnGoal = false;

  private sim: RocketSimClient;
  private cb: MatchHostCallbacks;
  private prevDemoed: boolean[] = [false, false, false, false, false, false, false, false];
  private kickoffCounter = 1;
  private goalHandledForCurrent = false;
  private padCooldownBuf = new Float32Array(34);
  private replayElapsedSec = 0;
  private replaySkipVotes = new Set<string>();
  private chatSeq = 1;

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
    isHost = false,
    meta?: { cosmetics?: string; level?: number; tags?: PlayerTagId[]; galaxyName?: boolean }
  ): ManagedPlayer | null {
    const existing = this.players.find((p) => p.id === id);
    if (existing) return existing;
    if (this.kicked.has(id)) return null;

    const maxPerTeam = FORMAT_MAX_PER_TEAM[this.format];
    const isBot = id.startsWith('bot-');
    const humans = this.players.filter((p) => !p.id.startsWith('bot-'));
    if (isBot ? this.players.length >= maxPerTeam * 2 : humans.length >= maxPerTeam * 2) return null;

    // Humans balance by human count (bots get replaced), bots fill whichever team is short
    const countTeam = (t: 0 | 1) => (isBot ? this.players : humans).filter((p) => p.team === t).length;
    const team: 0 | 1 = countTeam(0) <= countTeam(1) ? 0 : 1;

    const player: ManagedPlayer = {
      id,
      name: sanitizePlayerName(name),
      team,
      slot: -1,
      bodyIndex: clampBody(id, bodyIndex),
      paintIndex: team === 0 ? (paintIndex === 1 ? 0 : paintIndex) : 1,
      cosmetics: typeof meta?.cosmetics === 'string' ? meta.cosmetics.slice(0, 200) : undefined,
      level: isBot ? undefined : sanitizePlayerLevel(meta?.level),
      tags: isBot ? undefined : sanitizePlayerTags(meta?.tags),
      galaxyName: isBot ? undefined : meta?.galaxyName === true ? true : undefined,
      isHost,
      goals: 0,
      demos: 0,
      shots: 0,
      saves: 0,
      touches: 0,
      score: 0,
      pingMs: 0,
      dodgeDeadzone,
      steerSens,
      aerialSens,
      latestInput: zeroControls(),
      airPitchSafety: false,
      lastChatAtMs: 0,
    };
    // Joining a match already in progress: take over a bot's car on our team, or get a fresh car
    const inMatch = this.phase !== 'lobby' && this.phase !== 'post_match';
    if (inMatch && !isBot) {
      const bot = this.players.find((p) => p.id.startsWith('bot-') && !isBossId(p.id) && p.team === team && p.slot >= 0);
      if (bot) {
        player.slot = bot.slot;
        this.players.splice(this.players.indexOf(bot), 1);
      } else {
        const onTeam = this.players.filter((p) => p.team === team && p.slot >= 0).length;
        if (onTeam < maxPerTeam) {
          const slot = this.sim.addCar(team, player.bodyIndex);
          if (slot >= 0) player.slot = slot;
        }
      }
      if (player.slot >= 0) {
        this.sim.setCarConfig(player.slot, player.bodyIndex, dodgeDeadzone, steerSens, aerialSens);
        this.sim.setCarAlwaysDemo(player.slot, false);
      }
    }
    this.players.push(player);
    this.cb.onRoomStateChanged();
    return player;
  }

  /** Host option: fill empty spots with bots at kickoff, and let bots take over for players who leave. */
  public fillWithBots = false;
  private botSeq = 0;

  setFillWithBots(v: boolean): void {
    this.fillWithBots = v;
    this.cb.onRoomStateChanged();
  }

  private addFillBots(): void {
    const maxPerTeam = FORMAT_MAX_PER_TEAM[this.format];
    const names = ['Sprocket', 'Nitro', 'Gizmo', 'Bolt', 'Torque', 'Piston', 'Dash', 'Rivet', 'Turbo', 'Axle'];
    while (this.players.length < maxPerTeam * 2) {
      const id = `bot-f${this.botSeq++}`;
      if (!this.addPlayer(id, names[this.botSeq % names.length], Math.floor(Math.random() * 7), 1)) break;
    }
  }

  private removeAllBots(): void {
    this.players = this.players.filter((p) => !p.id.startsWith('bot-'));
  }

  removePlayer(id: string): void {
    const idx = this.players.findIndex((p) => p.id === id);
    if (idx === -1) return;
    const leaving = this.players[idx];
    this.players.splice(idx, 1);
    this.replaySkipVotes.delete(id);
    // With bot fill on, a bot takes over the leaver's car so the match carries on without a reset
    const inMatch = this.phase !== 'lobby' && this.phase !== 'post_match';
    if (inMatch && this.fillWithBots && leaving.slot >= 0 && this.players.some((p) => !p.id.startsWith('bot-'))) {
      const bot: ManagedPlayer = {
        ...leaving,
        id: `bot-f${this.botSeq++}`,
        name: 'Bot ' + leaving.name.slice(0, 10),
        level: undefined,
        tags: undefined,
        galaxyName: undefined,
        isHost: false,
        latestInput: zeroControls(),
        pingMs: 0,
      };
      this.players.push(bot);
      if (this.hostId === id) {
        const nextHost = this.players.find((p) => !p.id.startsWith('bot-'));
        if (nextHost) {
          this.hostId = nextHost.id;
          nextHost.isHost = true;
        }
      }
      this.cb.onRoomStateChanged();
      return;
    }

    if (this.players.length === 0) {
      this.phase = 'lobby';
      return;
    }

    if (this.hostId === id && this.players.length > 0) {
      this.hostId = this.players[0].id;
      this.players[0].isHost = true;
    }

    const humansLeft = this.players.filter((p) => !p.id.startsWith('bot-'));
    if (this.phase === 'goal_replay' && humansLeft.every((p) => this.replaySkipVotes.has(p.id))) {
      this.finishGoalReplay();
      return;
    }

    if (this.phase !== 'lobby' && this.phase !== 'post_match') {
      // Without bot fill: free the leaver's car slot by rebuilding the roster
      this.rebuildSimRosterAndKickoff();
    }
    this.cb.onRoomStateChanged();
  }

  updatePlayerProfile(
    id: string,
    patch: {
      name?: string;
      bodyIndex?: number;
      paintIndex?: number;
      dodgeDeadzone?: number;
      steerSens?: number;
      aerialSens?: number;
      cosmetics?: string;
      level?: number;
      tags?: PlayerTagId[];
      galaxyName?: boolean;
    }
  ): void {
    const p = this.players.find((x) => x.id === id);
    if (!p) return;
    if (patch.name !== undefined) p.name = sanitizePlayerName(patch.name);
    if (patch.bodyIndex !== undefined) p.bodyIndex = clampBody(p.id, patch.bodyIndex);
    if (patch.paintIndex !== undefined) p.paintIndex = Math.max(0, Math.min(4, patch.paintIndex));
    if (patch.dodgeDeadzone !== undefined) p.dodgeDeadzone = patch.dodgeDeadzone;
    if (patch.steerSens !== undefined) p.steerSens = patch.steerSens;
    if (patch.aerialSens !== undefined) p.aerialSens = patch.aerialSens;
    if (typeof patch.cosmetics === 'string') p.cosmetics = patch.cosmetics.slice(0, 200);
    if (!p.id.startsWith('bot-')) {
      if (patch.level !== undefined) p.level = sanitizePlayerLevel(patch.level);
      if (patch.tags !== undefined) p.tags = sanitizePlayerTags(patch.tags);
      if (patch.galaxyName !== undefined) p.galaxyName = patch.galaxyName === true ? true : undefined;
    }
    if (p.slot >= 0) {
      this.sim.setCarConfig(p.slot, p.bodyIndex, p.dodgeDeadzone, p.steerSens, p.aerialSens);
      this.sim.setCarAlwaysDemo(p.slot, isBossId(p.id));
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
    p.paintIndex = team === 0 ? 0 : 1;
    this.cb.onRoomStateChanged();
  }

  private get inMatch(): boolean {
    return this.phase !== 'lobby' && this.phase !== 'post_match';
  }

  /** Works mid-match too: extra bots leave when the teams shrink, and the next kickoff uses the new size. */
  setFormat(format: MatchFormat): void {
    if (this.format === format || !FORMAT_MAX_PER_TEAM[format]) return;
    const max = FORMAT_MAX_PER_TEAM[format];
    for (const t of [0, 1] as const) {
      const humans = this.players.filter((p) => p.team === t && !p.id.startsWith('bot-')).length;
      if (humans > max) return; // a team has more people than the new size allows
    }
    this.format = format;
    for (const t of [0, 1] as const) {
      let onTeam = this.players.filter((p) => p.team === t);
      while (onTeam.length > max) {
        const bot = [...onTeam].reverse().find((p) => p.id.startsWith('bot-'));
        if (!bot) break;
        this.players.splice(this.players.indexOf(bot), 1);
        onTeam = this.players.filter((p) => p.team === t);
      }
    }
    if (this.inMatch) {
      if (this.fillWithBots) this.addFillBots();
      this.rebuildSimRosterAndKickoff();
    }
    this.cb.onRoomStateChanged();
  }

  /** Works mid-match too: the score stays and play restarts from a kickoff in the new mode. */
  setGameMode(mode: GameModeId): void {
    if (this.gameMode === mode) return;
    this.gameMode = mode;
    this.sim.setGameMode(mode);
    if (this.inMatch) this.rebuildSimRosterAndKickoff();
    this.cb.onRoomStateChanged();
  }

  /** Host controls, usable at any time (lobby or mid-match). */
  hostAdmin(cmd: HostAdminCommand): void {
    switch (cmd.action) {
      case 'score': {
        const d = cmd.delta > 0 ? 1 : -1;
        if (cmd.team === 0) this.blueScore = Math.max(0, this.blueScore + d);
        else this.orangeScore = Math.max(0, this.orangeScore + d);
        // in Heatseeker a goal past the target ends it, like a real goal would
        if (this.inMatch && this.phase === 'playing' && this.gameMode === 'heatseeker' && this.isMatchDecidedAfterGoal()) this.finishMatch();
        break;
      }
      case 'kick': {
        if (cmd.playerId === this.hostId) return;
        if (!cmd.playerId.startsWith('bot-')) this.kicked.add(cmd.playerId);
        const wasFill = this.fillWithBots;
        this.fillWithBots = false; // don't hand a kicked player's car to a bot automatically
        this.removePlayer(cmd.playerId);
        this.fillWithBots = wasFill;
        break;
      }
      case 'move': {
        const p = this.players.find((x) => x.id === cmd.playerId);
        if (!p || p.team === cmd.team) return;
        const max = FORMAT_MAX_PER_TEAM[this.format];
        if (this.players.filter((x) => x.team === cmd.team).length >= max) return;
        p.team = cmd.team;
        p.paintIndex = cmd.team === 0 ? 0 : 1;
        if (this.inMatch) this.rebuildSimRosterAndKickoff();
        break;
      }
      case 'add_bot': {
        const max = FORMAT_MAX_PER_TEAM[this.format];
        if (this.players.filter((p) => p.team === cmd.team).length >= max) return;
        const names = ['Sprocket', 'Nitro', 'Gizmo', 'Bolt', 'Torque', 'Piston', 'Dash', 'Rivet', 'Turbo', 'Axle'];
        const id = `bot-f${this.botSeq++}`;
        const bot = this.addPlayer(id, names[this.botSeq % names.length], Math.floor(Math.random() * 7), 1);
        if (!bot) return;
        if (bot.team !== cmd.team) {
          bot.team = cmd.team;
          bot.paintIndex = cmd.team === 0 ? 0 : 1;
        }
        if (this.inMatch) this.rebuildSimRosterAndKickoff();
        break;
      }
      case 'length': {
        const next = Math.max(0, Math.min(3600, Math.round(cmd.seconds)));
        if (this.inMatch && !this.overtime) {
          if (next <= 0) this.matchTimeSec = Math.max(0, this.matchDurationSec - this.matchTimeSec);
          else if (this.matchDurationSec <= 0) this.matchTimeSec = Math.max(1, next - this.matchTimeSec);
          else this.matchTimeSec = Math.max(1, this.matchTimeSec + (next - this.matchDurationSec));
        } else if (!this.inMatch) {
          this.matchTimeSec = next;
        }
        this.matchDurationSec = next;
        break;
      }
      case 'reset_kickoff':
        if (this.inMatch) this.rebuildSimRosterAndKickoff();
        break;
      case 'end_match':
        if (this.inMatch) this.finishMatch();
        break;
    }
    this.cb.onRoomStateChanged();
  }

  handleChat(senderId: string, rawText: string, isQuick = false): ChatMessagePayload | null {
    const p = this.players.find((x) => x.id === senderId);
    if (!p) return null;
    const now = Date.now();
    if (now - p.lastChatAtMs < 350) return null;
    const text = sanitizeChatText(rawText);
    if (!text) return null;
    p.lastChatAtMs = now;
    const msg: ChatMessagePayload = {
      type: 'chat',
      id: `c-${now}-${this.chatSeq++}`,
      senderId: p.id,
      senderName: p.name,
      senderTeam: p.team,
      text,
      isQuick: !!isQuick,
      ts: now,
    };
    this.cb.onChatMessage?.(msg);
    return msg;
  }

  voteSkipReplay(playerId: string): void {
    if (this.phase !== 'goal_replay') return;
    if (!this.players.some((p) => p.id === playerId)) return;
    this.replaySkipVotes.add(playerId);
    // Bots (offline matches) always agree to skip, so only human votes are needed
    const humans = this.players.filter((p) => !p.id.startsWith('bot-'));
    const humanVotes = humans.filter((p) => this.replaySkipVotes.has(p.id)).length;
    if (humanVotes >= humans.length) {
      this.finishGoalReplay();
    } else {
      this.cb.onRoomStateChanged();
    }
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
    this.matchTimeSec = this.matchDurationSec;
    this.overtime = false;
    this.winnerTeam = -1;
    this.lastScorerName = '';
    this.lastScorerTeam = -1;
    this.isOwnGoal = false;
    this.replayElapsedSec = 0;
    this.replaySkipVotes.clear();
    for (const p of this.players) {
      p.goals = 0;
      p.shots = 0;
      p.saves = 0;
      p.touches = 0;
      p.score = 0;
      p.demos = 0;
    }
    if (this.fillWithBots) this.addFillBots();
    this.rebuildSimRosterAndKickoff();
    this.cb.onRoomStateChanged();
  }

  returnToLobby(): void {
    if (this.fillWithBots) this.removeAllBots();
    this.phase = 'lobby';
    this.replaySkipVotes.clear();
    this.sim.setCarsFrozen(true);
    this.cb.onRoomStateChanged();
  }

  private rebuildSimRosterAndKickoff(): void {
    this.sim.setGameMode(this.gameMode);
    this.sim.clearCars();
    // Heatseeker has native infinite boost via MutatorConfig; Dropshot uses native 10/s auto-recharge!
    this.sim.setInfiniteBoost(this.gameMode === 'heatseeker');
    const ordered = [
      ...this.players.filter((p) => p.team === 0),
      ...this.players.filter((p) => p.team === 1),
    ];
    for (let i = 0; i < ordered.length; i++) {
      const p = ordered[i];
      const slot = this.sim.addCar(p.team, p.bodyIndex);
      p.slot = slot;
      this.sim.setCarConfig(slot, p.bodyIndex, p.dodgeDeadzone, p.steerSens, p.aerialSens);
      this.sim.setCarAlwaysDemo(slot, isBossId(p.id));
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
    this.replayElapsedSec = 0;
    this.replaySkipVotes.clear();
    for (let i = 0; i < 8; i++) this.prevDemoed[i] = false;
    this.cb.onRoomStateChanged();
  }

  private prevCarHitTick: number[] = [0, 0, 0, 0, 0, 0, 0, 0];
  /** Per-player, per-stat cooldowns (game seconds) so dribbling into the net isn't 5 shots */
  private statCooldownUntil = new Map<string, number>();
  private gameClock = 0;
  private static readonly STAT_COOLDOWN = { shot: 5, save: 3 } as const;
  private statReady(playerId: string, stat: 'shot' | 'save'): boolean {
    const key = `${playerId}:${stat}`;
    if ((this.statCooldownUntil.get(key) ?? -1) > this.gameClock) return false;
    this.statCooldownUntil.set(key, this.gameClock + MatchHostEngine.STAT_COOLDOWN[stat]);
    return true;
  }
  private prevBallPos: [number, number, number] = [0, 0, 93];
  private prevBallVel: [number, number, number] = [0, 0, 0];

  /** Where (x) and when a ball would cross a goal line y = goalY, ignoring bounces; null if not heading there. */
  private static crossing(pos: [number, number, number], vel: [number, number, number], goalY: number): { x: number; t: number } | null {
    const dy = goalY - pos[1];
    if (Math.abs(vel[1]) < 1 || Math.sign(dy) !== Math.sign(vel[1])) return null;
    const t = dy / vel[1];
    return { x: pos[0] + vel[0] * t, t };
  }

  /** Detect new touches each step and credit touches, shots on goal and saves (+ RL-style points). */
  private trackTouchStats(): void {
    const st = this.sim.state;
    let statsChanged = false;
    for (let i = 0; i < st.carCount; i++) {
      const car = st.cars[i];
      const prevTick = this.prevCarHitTick[car.slot] ?? 0;
      if (car.lastBallHitTick > prevTick) {
        const p = this.players.find((x) => x.slot === car.slot);
        if (p) {
          p.touches = (p.touches ?? 0) + 1;
          p.score = (p.score ?? 0) + 2;
          const enemyGoalY = p.team === 0 ? 5120 : -5120;
          const ownGoalY = -enemyGoalY;
          const after = MatchHostEngine.crossing(st.ballPosRL, st.ballVelRL, enemyGoalY);
          // Shots on goal only count when struck inside the opponent's penalty box
          const bp = st.ballPosRL;
          const inBox = Math.abs(bp[0]) < 1600 + 160 && Math.abs(bp[1]) > 5120 - 1280 - 220 && Math.sign(bp[1]) === Math.sign(enemyGoalY);
          if (after && inBox && after.t < 2.5 && Math.abs(after.x) < 1000 && this.statReady(p.id, 'shot')) {
            p.shots = (p.shots ?? 0) + 1;
            statsChanged = true;
            p.score = (p.score ?? 0) + 10;
          }
          const before = MatchHostEngine.crossing(this.prevBallPos, this.prevBallVel, ownGoalY);
          const stillIn = MatchHostEngine.crossing(st.ballPosRL, st.ballVelRL, ownGoalY);
          if (before && before.t < 1.6 && Math.abs(before.x) < 950 && !(stillIn && stillIn.t < 2 && Math.abs(stillIn.x) < 950) && this.statReady(p.id, 'save')) {
            p.saves = (p.saves ?? 0) + 1;
            statsChanged = true;
            // epic save: a close one - the ball was about to cross, or already right at the line
            const epic = before.t < 0.4 || Math.abs(this.prevBallPos[1]) > 4650 || Math.hypot(...this.prevBallVel) > 2500;
            if (epic) p.epicSaves = (p.epicSaves ?? 0) + 1;
            p.score = (p.score ?? 0) + (epic ? 75 : 50);
          }
        }
      }
      this.prevCarHitTick[car.slot] = car.lastBallHitTick;
    }
    this.prevBallPos = [st.ballPosRL[0], st.ballPosRL[1], st.ballPosRL[2]];
    this.prevBallVel = [st.ballVelRL[0], st.ballVelRL[1], st.ballVelRL[2]];
    // Push shots/saves to everyone right away (drives the +points popups)
    if (statsChanged) this.cb.onRoomStateChanged();
  }

  private isMatchDecidedAfterGoal(): boolean {
    if (this.gameMode === 'heatseeker') {
      if (this.blueScore >= HEATSEEKER_WIN_GOALS || this.orangeScore >= HEATSEEKER_WIN_GOALS) {
        return true;
      }
    }
    if (this.overtime) return true;
    if (this.matchTimeSec <= 0 && this.blueScore !== this.orangeScore) return true;
    return false;
  }

  private finishGoalReplay(): void {
    this.replaySkipVotes.clear();
    this.replayElapsedSec = 0;
    if (this.isMatchDecidedAfterGoal()) {
      this.finishMatch();
    } else {
      this.beginKickoffCountdown();
    }
  }

  /**
   * Advances authoritative match logic by `ticks` fixed 120Hz physics steps (`dt = ticks / 120`).
   * `realDt` is real wall seconds (used for 3-2-1 countdown and Goal Replay timer).
   */
  stepFixedTicks(ticks: number, realDt: number): void {
    if (this.phase === 'lobby' || this.phase === 'post_match') return;

    if (this.phase === 'goal_replay') {
      this.replayElapsedSec += realDt;
      if (this.replayElapsedSec >= GOAL_REPLAY_SEC) {
        this.finishGoalReplay();
      }
      return;
    }

    if (this.phase === 'countdown') {
      this.countdownSec = Math.max(0, this.countdownSec - realDt);
      this.sim.setCarsFrozen(true);
      // In Heatseeker & Dropshot, keep kickoff ball poised until countdown hits GO!
      if (this.gameMode === 'soccar' && ticks > 0) {
        this.sim.step(ticks);
      }
      if (this.countdownSec <= 0) {
        this.phase = 'playing';
        this.sim.setCarsFrozen(false);
        this.cb.onRoomStateChanged();
      }
      return;
    }

    if (ticks <= 0) return;

    for (const p of this.players) {
      if (p.slot >= 0) {
        this.sim.setCarControls(p.slot, p.latestInput, p.airPitchSafety);
      }
    }

    this.sim.step(ticks);
    const st = this.sim.state;
    const stepGameSec = ticks / 120;
    this.gameClock += stepGameSec;
    this.trackTouchStats();

    // 1. Detect supersonic demolitions across all car slots
    for (let i = 0; i < st.carCount; i++) {
      const car = st.cars[i];
      if (car.isDemoed && !this.prevDemoed[car.slot]) {
        const victim = this.players.find((p) => p.slot === car.slot);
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
        if (bestAttacker) {
          bestAttacker.demos++;
          bestAttacker.score = (bestAttacker.score ?? 0) + 25;
        }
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
        const scoredOnTeam: 0 | 1 = st.goalScoredTeam === 1 ? 1 : 0;
        const scoringTeam: 0 | 1 = scoredOnTeam === 1 ? 0 : 1;

        if (scoringTeam === 0) this.blueScore++;
        else this.orangeScore++;

        const touchSlot = this.sim.getLastTouchSlot();
        const toucher = this.players.find((p) => p.slot === touchSlot);
        const isOwnGoal = toucher ? toucher.team !== scoringTeam : false;
        if (toucher && !isOwnGoal) {
          toucher.goals++;
          toucher.score = (toucher.score ?? 0) + 100;
        }
        this.lastScorerName = toucher ? toucher.name : scoringTeam === 0 ? 'BLUE' : 'ORANGE';
        this.lastScorerTeam = scoringTeam;
        this.isOwnGoal = isOwnGoal;

        this.cb.onGoalEvent({
          type: 'goal_event',
          scoredOnTeam,
          scoringTeam,
          scorerName: this.lastScorerName,
          scorerSlot: toucher?.slot ?? -1,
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
      } else if (this.matchDurationSec <= 0) {
        // no time limit: the clock counts up and the match runs until the host ends it
        this.matchTimeSec += stepGameSec;
      } else {
        this.matchTimeSec = Math.max(0, this.matchTimeSec - stepGameSec);
        if (this.matchTimeSec <= 0) {
          const groundZ = this.gameMode === 'dropshot' ? 105.0 : this.gameMode === 'hoops' ? 101.0 : 96.5;
          const ballOnGround = st.ballPosRL[2] <= groundZ && Math.abs(st.ballVelRL[2]) < 45;
          if (ballOnGround) {
            if (this.blueScore === this.orangeScore) {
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

    // 3. Post-goal slow-mo phase (360 ticks = exact 3.0 game seconds) -> Instant Goal Replay!
    if (this.phase === 'goal_scored' && st.postGoalTicks >= POST_GOAL_TICKS) {
      this.phase = 'goal_replay';
      this.replayElapsedSec = 0;
      this.replaySkipVotes.clear();
      this.sim.setCarsFrozen(true);
      this.cb.onRoomStateChanged();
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
      gameMode: this.gameMode,
      mapTheme: this.mapTheme,
      timeOfDay: this.timeOfDay,
      phase: this.phase,
      hostId: this.hostId,
      yourId: viewerId,
      yourSlot: viewer?.slot ?? -1,
      fillWithBots: this.fillWithBots,
      players: this.players.map((p) => ({
        id: p.id,
        name: p.name,
        team: p.team,
        slot: p.slot,
        bodyIndex: p.bodyIndex,
        paintIndex: p.paintIndex,
        cosmetics: p.cosmetics,
        level: p.level,
        tags: p.tags,
        galaxyName: p.galaxyName,
        shots: p.shots ?? 0,
        saves: p.saves ?? 0,
        epicSaves: p.epicSaves ?? 0,
        touches: p.touches ?? 0,
        score: p.score ?? 0,
        isHost: p.id === this.hostId,
        goals: p.goals,
        demos: p.demos,
        pingMs: p.pingMs,
      })),
      blueScore: this.blueScore,
      orangeScore: this.orangeScore,
      overtime: this.overtime,
      matchDurationSec: this.matchDurationSec,
      winnerTeam: this.winnerTeam,
      lastScorerName: this.lastScorerName,
      lastScorerTeam: this.lastScorerTeam,
      isOwnGoal: this.isOwnGoal,
      replaySkipCount: this.replaySkipVotes.size,
      replaySkipNeeded: this.players.length,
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
      gameMode: this.gameMode,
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
      hsTargetSpeed: st.hsTargetSpeed,
      hsTargetDir: st.hsTargetDir,
      dsChargeLevel: st.dsChargeLevel,
      dsTargetDir: st.dsTargetDir,
      dsAbsorbedForce: st.dsAbsorbedForce,
      dropshotTiles: this.gameMode === 'dropshot' ? st.dropshotTiles : undefined,
      cars,
    };
  }
}
