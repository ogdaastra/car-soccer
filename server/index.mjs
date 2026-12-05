import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import createRocketSimModule from '../public/rocketsim.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WASM_PATH = path.resolve(__dirname, '../public/rocketsim.wasm');
const WASM_BINARY = fs.readFileSync(WASM_PATH);

const PORT = Number(process.env.PORT || 8787);
const MATCH_DURATION_SEC = 300;
const COUNTDOWN_SEC = 3.0;
const POST_GOAL_TICKS = 600;
const GOAL_REPLAY_SEC = 7.6;
const HEATSEEKER_WIN_GOALS = 7;
const DT = 1 / 120;

const BIN_TYPE_INPUT = 0x01;
const BIN_TYPE_SNAPSHOT = 0x02;
const PHASE_TO_ID = { lobby: 0, countdown: 1, playing: 2, goal_scored: 3, post_match: 4, goal_replay: 5 };
const FORMAT_MAX_PER_TEAM = { '1v1': 1, '2v2': 2, '3v3': 3, '4v4': 4 };
const DROPSHOT_PACKED_BYTES = 35;

function sanitizeGameMode(raw) {
  return raw === 'heatseeker' || raw === 'dropshot' || raw === 'snowday' || raw === 'hoops' ? raw : 'soccar';
}

const MAP_THEMES = ['day', 'night', 'neon', 'snow'];
const TIMES_OF_DAY = ['dawn', 'day', 'sunset', 'night'];

function gameModeToInt(mode) {
  if (mode === 'heatseeker') return 1;
  if (mode === 'dropshot') return 2;
  if (mode === 'snowday') return 3;
  if (mode === 'hoops') return 4;
  return 0;
}

function sanitizeChatText(raw) {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/[^\x20-\x7E]/g, '')
    .trim()
    .slice(0, 120);
}

const VALID_TAGS = ['dev', 'beta', 'contributor'];

function sanitizeName(raw) {
  const cleaned = String(raw || '').replace(/[^\w \-.]/g, '').trim().slice(0, 16);
  return cleaned || 'Player';
}

function sanitizeLevel(v) {
  if (v === undefined || v === null) return undefined;
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return undefined;
  return Math.max(0, Math.min(999, n));
}

function sanitizeTags(v) {
  if (!Array.isArray(v)) return undefined;
  const set = new Set();
  for (const x of v) {
    if (VALID_TAGS.includes(x)) set.add(x);
  }
  const out = VALID_TAGS.filter((t) => set.has(t));
  return out.length ? out : undefined;
}

function generateRoomCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) out += alphabet[Math.floor(Math.random() * alphabet.length)];
  return out;
}

function dequantAxisI8(b) {
  return b < 0 ? b / 128 : b / 127;
}

function decodeInputPacket(buf) {
  const u8 = new Uint8Array(buf.buffer, buf.byteOffset, buf.byteLength);
  if (u8.byteLength < 12 || u8[0] !== BIN_TYPE_INPUT) return null;
  const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
  const flags = dv.getUint8(1);
  return {
    seq: dv.getUint32(2, true),
    throttle: dequantAxisI8(dv.getInt8(6)),
    steer: dequantAxisI8(dv.getInt8(7)),
    pitch: dequantAxisI8(dv.getInt8(8)),
    yaw: dequantAxisI8(dv.getInt8(9)),
    roll: dequantAxisI8(dv.getInt8(10)),
    jump: (flags & 1) !== 0,
    boost: (flags & 2) !== 0,
    handbrake: (flags & 4) !== 0,
    airPitchSafety: (flags & 8) !== 0,
  };
}

function rotMatToQuat(f0, f1, f2, r0, r1, r2, u0, u1, u2) {
  const trace = f0 + r1 + u2;
  let qx, qy, qz, qw;
  if (trace > 0) {
    const s = Math.sqrt(trace + 1.0) * 2;
    qw = 0.25 * s;
    qx = (u1 - r2) / s;
    qy = (f2 - u0) / s;
    qz = (r0 - f1) / s;
  } else if (f0 > r1 && f0 > u2) {
    const s = Math.sqrt(1.0 + f0 - r1 - u2) * 2;
    qw = (u1 - r2) / s;
    qx = 0.25 * s;
    qy = (r0 + f1) / s;
    qz = (f2 + u0) / s;
  } else if (r1 > u2) {
    const s = Math.sqrt(1.0 + r1 - f0 - u2) * 2;
    qw = (f2 - u0) / s;
    qx = (r0 + f1) / s;
    qy = 0.25 * s;
    qz = (r2 + u1) / s;
  } else {
    const s = Math.sqrt(1.0 + u2 - f0 - r1) * 2;
    qw = (r0 - f1) / s;
    qx = (f2 + u0) / s;
    qy = (r2 + u1) / s;
    qz = 0.25 * s;
  }
  const inv = 1 / (Math.hypot(qx, qy, qz, qw) || 1);
  return [qx * inv, qy * inv, qz * inv, qw * inv];
}

const SNAP_HEADER_BYTES = 160;
const SNAP_CAR_BYTES = 76;

class MatchRoom {
  constructor(roomCode, format, mod, gameMode = 'soccar') {
    this.roomCode = roomCode;
    this.format = format;
    this.gameMode = sanitizeGameMode(gameMode);
    this.mod = mod;
    this.mod._sim_init();
    this.mod._sim_set_game_mode?.(gameModeToInt(this.gameMode));
    this.statePtr = this.mod._sim_get_state_ptr() >> 2;
    this.multiCarPtr = this.mod._sim_get_multi_car_ptr() >> 2;
    this.multiCarStride = this.mod._sim_get_multi_car_stride();
    this.dropshotTilesPtr = this.mod._sim_get_dropshot_tiles_ptr?.() || 0;

    this.phase = 'lobby';
    this.hostId = '';
    this.players = [];
    this.blueScore = 0;
    this.orangeScore = 0;
    this.matchDurationSec = MATCH_DURATION_SEC; // 0 = no time limit
    this.matchTimeSec = MATCH_DURATION_SEC;
    this.kicked = new Set();
    this.countdownSec = 0;
    this.overtime = false;
    this.winnerTeam = -1;
    this.lastScorerName = '';
    this.lastScorerTeam = -1;
    this.isOwnGoal = false;
    this.kickoffCounter = 1;
    this.goalHandledForCurrent = false;
    this.replayElapsedSec = 0;
    this.replaySkipVotes = new Set();
    this.chatSeq = 1;
    this.prevDemoed = [false, false, false, false, false, false, false, false];
    this.accumulator = 0;
    this.lastTickAt = performance.now();
    this.lastSnapAt = 0;
  }

  addClient(client, profile) {
    if (this.kicked.has(client.id)) return false;
    const maxPerTeam = FORMAT_MAX_PER_TEAM[this.format] ?? 1;
    if (this.players.length >= maxPerTeam * 2) return false;
    const blueCount = this.players.filter((p) => p.team === 0).length;
    const orangeCount = this.players.filter((p) => p.team === 1).length;
    const team = blueCount <= orangeCount ? 0 : 1;
    const isHost = this.players.length === 0;
    if (isHost) this.hostId = client.id;

    const p = {
      id: client.id,
      ws: client.ws,
      name: sanitizeName(profile.name),
      team,
      slot: -1,
      bodyIndex: Math.max(0, Math.min(6, Number(profile.bodyIndex) || 0)),
      paintIndex: team === 0 ? ((profile.paintIndex === 1 ? 0 : Number(profile.paintIndex) || 0)) : 1,
      cosmetics: typeof profile.cosmetics === 'string' ? profile.cosmetics.slice(0, 200) : undefined,
      level: sanitizeLevel(profile.level),
      tags: sanitizeTags(profile.tags),
      galaxyName: profile.galaxyName === true ? true : undefined,
      isHost,
      goals: 0,
      demos: 0,
      pingMs: 0,
      lastChatAtMs: 0,
      dodgeDeadzone: Math.max(0.1, Math.min(1.0, Number(profile.dodgeDeadzone) || 0.5)),
      steerSens: Math.max(1.0, Math.min(10.0, Number(profile.steerSens) || 1.3)),
      aerialSens: Math.max(1.0, Math.min(10.0, Number(profile.aerialSens) || 1.3)),
      input: {
        throttle: 0, steer: 0, pitch: 0, yaw: 0, roll: 0,
        jump: false, boost: false, handbrake: false, airPitchSafety: false,
      },
    };
    // Joining a match already in progress: drop straight in with a new car instead of spectating
    if (this.phase !== 'lobby' && this.phase !== 'post_match') {
      const slot = this.mod._sim_add_car(team, p.bodyIndex);
      if (slot >= 0) {
        p.slot = slot;
        this.mod._sim_set_car_config(slot, p.bodyIndex, p.dodgeDeadzone, p.steerSens, p.aerialSens);
      }
    }
    this.players.push(p);
    client.room = this;
    this.broadcastRoomState();
    return true;
  }

  removeClient(clientId) {
    const idx = this.players.findIndex((p) => p.id === clientId);
    if (idx === -1) return;
    this.players.splice(idx, 1);
    this.replaySkipVotes.delete(clientId);
    if (this.players.length === 0) return;

    if (this.hostId === clientId) {
      this.hostId = this.players[0].id;
      this.players[0].isHost = true;
    }
    if (this.phase === 'goal_replay' && this.replaySkipVotes.size >= this.players.length) {
      this.finishGoalReplay();
      return;
    }
    if (this.phase !== 'lobby' && this.phase !== 'post_match') {
      this.rebuildSimRosterAndKickoff();
    }
    this.broadcastRoomState();
  }

  switchTeam(clientId, team) {
    if (this.phase !== 'lobby') return;
    const p = this.players.find((x) => x.id === clientId);
    if (!p || p.team === team) return;
    const maxPerTeam = FORMAT_MAX_PER_TEAM[this.format] ?? 1;
    if (this.players.filter((x) => x.team === team).length >= maxPerTeam) return;
    p.team = team === 1 ? 1 : 0;
    p.paintIndex = p.team === 0 ? 0 : 1;
    this.broadcastRoomState();
  }

  get inMatch() {
    return this.phase !== 'lobby' && this.phase !== 'post_match';
  }

  // Works mid-match too: the new team size takes effect from a fresh kickoff
  setFormat(clientId, format) {
    if (clientId !== this.hostId || this.format === format) return;
    const max = FORMAT_MAX_PER_TEAM[format];
    if (!max) return;
    if ([0, 1].some((t) => this.players.filter((p) => p.team === t).length > max)) return;
    this.format = format;
    if (this.inMatch) this.rebuildSimRosterAndKickoff();
    this.broadcastRoomState();
  }

  // Host controls: score, players and match length, in the lobby or mid-match
  hostAdmin(clientId, cmd) {
    if (clientId !== this.hostId || !cmd || typeof cmd !== 'object') return;
    if (cmd.action === 'score') {
      const d = cmd.delta > 0 ? 1 : -1;
      if (cmd.team === 1) this.orangeScore = Math.max(0, this.orangeScore + d);
      else this.blueScore = Math.max(0, this.blueScore + d);
      if (this.phase === 'playing' && this.gameMode === 'heatseeker' && this.isMatchDecidedAfterGoal()) this.finishMatch();
    } else if (cmd.action === 'kick') {
      const p = this.players.find((x) => x.id === cmd.playerId);
      if (!p || p.id === this.hostId) return;
      this.kicked.add(p.id);
      try { p.ws.send(JSON.stringify({ type: 'kicked', message: 'The host removed you from the room.' })); } catch { /* ignore */ }
      this.removeClient(p.id);
      setTimeout(() => { try { p.ws.close(); } catch { /* ignore */ } }, 300);
      return;
    } else if (cmd.action === 'move') {
      const p = this.players.find((x) => x.id === cmd.playerId);
      const team = cmd.team === 1 ? 1 : 0;
      if (!p || p.team === team) return;
      if (this.players.filter((x) => x.team === team).length >= (FORMAT_MAX_PER_TEAM[this.format] ?? 1)) return;
      p.team = team;
      p.paintIndex = team === 0 ? 0 : 1;
      if (this.inMatch) this.rebuildSimRosterAndKickoff();
    } else if (cmd.action === 'length') {
      const next = Math.max(0, Math.min(3600, Math.round(Number(cmd.seconds) || 0)));
      if (this.inMatch && !this.overtime) {
        if (next <= 0) this.matchTimeSec = Math.max(0, this.matchDurationSec - this.matchTimeSec);
        else if (this.matchDurationSec <= 0) this.matchTimeSec = Math.max(1, next - this.matchTimeSec);
        else this.matchTimeSec = Math.max(1, this.matchTimeSec + (next - this.matchDurationSec));
      } else if (!this.inMatch) this.matchTimeSec = next;
      this.matchDurationSec = next;
    } else if (cmd.action === 'reset_kickoff') {
      if (this.inMatch) this.rebuildSimRosterAndKickoff();
    } else if (cmd.action === 'end_match') {
      if (this.inMatch) this.finishMatch();
    } else return; // add_bot: the dedicated server has no bots
    this.broadcastRoomState();
  }

  setMap(clientId, theme, tod) {
    if (clientId !== this.hostId) return;
    const t = MAP_THEMES.includes(theme) ? theme : undefined;
    const d = TIMES_OF_DAY.includes(tod) ? tod : undefined;
    if (!t || (this.mapTheme === t && this.timeOfDay === d)) return;
    this.mapTheme = t;
    this.timeOfDay = d;
    this.broadcastRoomState();
  }

  setGameMode(clientId, mode) {
    if (clientId !== this.hostId) return;
    const clean = sanitizeGameMode(mode);
    if (this.gameMode === clean) return;
    this.gameMode = clean;
    this.mod._sim_set_game_mode?.(gameModeToInt(clean));
    if (this.inMatch) this.rebuildSimRosterAndKickoff();
    this.broadcastRoomState();
  }

  handleChat(clientId, rawText, isQuick = false) {
    const p = this.players.find((x) => x.id === clientId);
    if (!p) return;
    const now = Date.now();
    if (now - p.lastChatAtMs < 350) return;
    const text = sanitizeChatText(rawText);
    if (!text) return;
    p.lastChatAtMs = now;
    this.broadcastJson({
      type: 'chat',
      id: `ws-${now}-${this.chatSeq++}`,
      senderId: p.id,
      senderName: p.name,
      senderTeam: p.team,
      text,
      isQuick: !!isQuick,
      ts: now,
    });
  }

  voteSkipReplay(clientId) {
    if (this.phase !== 'goal_replay') return;
    if (!this.players.some((p) => p.id === clientId)) return;
    this.replaySkipVotes.add(clientId);
    if (this.replaySkipVotes.size >= this.players.length) {
      this.finishGoalReplay();
    } else {
      this.broadcastRoomState();
    }
  }

  updateProfile(clientId, msg) {
    const p = this.players.find((x) => x.id === clientId);
    if (!p) return;
    if (msg.name !== undefined) p.name = sanitizeName(msg.name);
    if (msg.bodyIndex !== undefined) p.bodyIndex = Math.max(0, Math.min(6, Number(msg.bodyIndex) || 0));
    if (msg.paintIndex !== undefined) p.paintIndex = Math.max(0, Math.min(4, Number(msg.paintIndex) || 0));
    if (msg.dodgeDeadzone !== undefined) p.dodgeDeadzone = Math.max(0.1, Math.min(1.0, Number(msg.dodgeDeadzone) || 0.5));
    if (msg.steerSens !== undefined) p.steerSens = Math.max(1.0, Math.min(10.0, Number(msg.steerSens) || 1.3));
    if (msg.aerialSens !== undefined) p.aerialSens = Math.max(1.0, Math.min(10.0, Number(msg.aerialSens) || 1.3));
    if (typeof msg.cosmetics === 'string') p.cosmetics = msg.cosmetics.slice(0, 200);
    if (msg.level !== undefined) p.level = sanitizeLevel(msg.level);
    if (msg.tags !== undefined) p.tags = sanitizeTags(msg.tags);
    if (msg.galaxyName !== undefined) p.galaxyName = msg.galaxyName === true ? true : undefined;
    if (p.slot >= 0) {
      this.mod._sim_set_car_config(p.slot, p.bodyIndex, p.dodgeDeadzone, p.steerSens, p.aerialSens);
    }
    this.broadcastRoomState();
  }

  startMatch() {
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
      p.demos = 0;
    }
    this.rebuildSimRosterAndKickoff();
    this.broadcastRoomState();
  }

  returnToLobby() {
    this.phase = 'lobby';
    this.replaySkipVotes.clear();
    this.mod._sim_set_cars_frozen(1);
    this.broadcastRoomState();
  }

  rebuildSimRosterAndKickoff() {
    this.mod._sim_set_game_mode?.(gameModeToInt(this.gameMode));
    this.mod._sim_clear_cars();
    this.mod._sim_set_infinite_boost(this.gameMode === 'heatseeker' ? 1 : 0);
    const ordered = [
      ...this.players.filter((p) => p.team === 0),
      ...this.players.filter((p) => p.team === 1),
    ];
    for (const p of ordered) {
      const slot = this.mod._sim_add_car(p.team, p.bodyIndex);
      p.slot = slot;
      this.mod._sim_set_car_config(slot, p.bodyIndex, p.dodgeDeadzone, p.steerSens, p.aerialSens);
      p.input = {
        throttle: 0, steer: 0, pitch: 0, yaw: 0, roll: 0,
        jump: false, boost: false, handbrake: false, airPitchSafety: false,
      };
    }
    this.beginKickoffCountdown();
  }

  beginKickoffCountdown() {
    this.kickoffCounter++;
    const seed = (Date.now() & 0xffff) + this.kickoffCounter * 97;
    this.mod._sim_reset_match_kickoff(seed);
    this.mod._sim_set_cars_frozen(1);
    this.phase = 'countdown';
    this.countdownSec = COUNTDOWN_SEC;
    this.goalHandledForCurrent = false;
    this.replayElapsedSec = 0;
    this.replaySkipVotes.clear();
    this.prevDemoed = [false, false, false, false, false, false, false, false];
    this.accumulator = 0;
    this.broadcastRoomState();
    this.broadcastSnapshot();
  }

  isMatchDecidedAfterGoal() {
    if (this.gameMode === 'heatseeker') {
      if (this.blueScore >= HEATSEEKER_WIN_GOALS || this.orangeScore >= HEATSEEKER_WIN_GOALS) {
        return true;
      }
    }
    if (this.overtime) return true;
    if (this.matchTimeSec <= 0 && this.blueScore !== this.orangeScore) return true;
    return false;
  }

  finishGoalReplay() {
    this.replaySkipVotes.clear();
    this.replayElapsedSec = 0;
    if (this.isMatchDecidedAfterGoal()) {
      this.finishMatch();
    } else {
      this.beginKickoffCountdown();
    }
  }

  applyInput(clientId, sample) {
    const p = this.players.find((x) => x.id === clientId);
    if (!p) return;
    p.input = sample;
  }

  tick(nowMs) {
    const rawDt = Math.max(0, Math.min((nowMs - this.lastTickAt) / 1000, 0.05));
    this.lastTickAt = nowMs;

    if (this.phase === 'lobby' || this.phase === 'post_match') return;

    const f = this.mod.HEAPF32;
    const o = this.statePtr;
    const slomo = Math.round(f[o + 94]) !== -1 ? f[o + 265] : 1.0;

    if (this.phase === 'goal_replay') {
      this.replayElapsedSec += rawDt;
      if (this.replayElapsedSec >= GOAL_REPLAY_SEC) {
        this.finishGoalReplay();
      } else if (nowMs - this.lastSnapAt >= 32.0) {
        this.lastSnapAt = nowMs;
        this.broadcastSnapshot();
      }
      return;
    }

    if (this.phase === 'countdown') {
      this.countdownSec = Math.max(0, this.countdownSec - rawDt);
      this.mod._sim_set_cars_frozen(1);
      if (this.gameMode === 'soccar') {
        this.accumulator += rawDt;
        const steps = Math.min(Math.floor(this.accumulator / DT), 8);
        if (steps > 0) {
          this.mod._sim_step(steps);
          this.accumulator -= steps * DT;
        }
      }
      if (this.countdownSec <= 0) {
        this.phase = 'playing';
        this.mod._sim_set_cars_frozen(0);
        this.broadcastRoomState();
      }
      if (nowMs - this.lastSnapAt >= 16.0) {
        this.lastSnapAt = nowMs;
        this.broadcastSnapshot();
      }
      return;
    }

    this.accumulator += rawDt * slomo;
    const steps = Math.min(Math.floor(this.accumulator / DT), 10);
    if (steps > 0) {
      for (const p of this.players) {
        if (p.slot >= 0) {
          const inp = p.input;
          this.mod._sim_set_car_controls(
            p.slot,
            inp.throttle,
            inp.steer,
            inp.pitch,
            inp.yaw,
            inp.roll,
            inp.jump ? 1 : 0,
            inp.boost ? 1 : 0,
            inp.handbrake ? 1 : 0,
            inp.airPitchSafety ? 1 : 0
          );
        }
      }
      this.mod._sim_step(steps);
      this.accumulator = steps === 10 ? 0 : this.accumulator - steps * DT;

      const stepGameSec = steps * DT;
      const carCount = this.mod._sim_get_car_count();
      const mo = this.multiCarPtr;
      const stride = this.multiCarStride;

      // 1. Detect supersonic demolitions
      for (let i = 0; i < carCount; i++) {
        const b = mo + i * stride;
        const flags = Math.round(f[b + 19]);
        const isDemoed = (flags & 256) !== 0;
        if (isDemoed && !this.prevDemoed[i]) {
          const victimTeam = Math.round(f[b + 21]) === 1 ? 1 : 0;
          const victim = this.players.find((p) => p.slot === i);
          let bestAttacker = null;
          let bestScore = Infinity;
          for (let j = 0; j < carCount; j++) {
            if (j === i) continue;
            const ob = mo + j * stride;
            const oflags = Math.round(f[ob + 19]);
            const oTeam = Math.round(f[ob + 21]) === 1 ? 1 : 0;
            if (oTeam === victimTeam || (oflags & 256) !== 0) continue;
            const d = Math.hypot(f[ob] - f[b], f[ob + 1] - f[b + 1], f[ob + 2] - f[b + 2]);
            const score = (oflags & 2) !== 0 ? d * 0.5 : d;
            if (score < bestScore) {
              bestScore = score;
              bestAttacker = this.players.find((p) => p.slot === j) || null;
            }
          }
          if (bestAttacker) bestAttacker.demos++;
          this.broadcastJson({
            type: 'demo_event',
            victimSlot: i,
            attackerSlot: bestAttacker ? bestAttacker.slot : -1,
            victimName: victim ? victim.name : 'Player',
            attackerName: bestAttacker ? bestAttacker.name : 'Opponent',
            victimTeam,
            posRL: [f[b], f[b + 1], f[b + 2]],
          });
          this.broadcastRoomState();
        }
        this.prevDemoed[i] = isDemoed;
      }

      // 2. Playing phase: goals, clock, 0:00 floor rule, overtime
      const goalScoredTeam = Math.round(f[o + 94]);
      const postGoalTicks = Math.round(f[o + 264]);

      if (this.phase === 'playing') {
        if (goalScoredTeam !== -1 && !this.goalHandledForCurrent) {
          this.goalHandledForCurrent = true;
          this.phase = 'goal_scored';
          const scoredOnTeam = goalScoredTeam === 1 ? 1 : 0;
          const scoringTeam = scoredOnTeam === 1 ? 0 : 1;
          if (scoringTeam === 0) this.blueScore++;
          else this.orangeScore++;

          const touchSlot = this.mod._sim_get_last_touch_slot();
          const toucher = this.players.find((p) => p.slot === touchSlot);
          const isOwnGoal = toucher ? toucher.team !== scoringTeam : false;
          if (toucher && !isOwnGoal) toucher.goals++;
          this.lastScorerName = toucher ? toucher.name : scoringTeam === 0 ? 'BLUE' : 'ORANGE';
          this.lastScorerTeam = scoringTeam;
          this.isOwnGoal = isOwnGoal;

          this.broadcastJson({
            type: 'goal_event',
            scoredOnTeam,
            scoringTeam,
            scorerName: this.lastScorerName,
            scorerSlot: toucher ? toucher.slot : -1,
            isOwnGoal,
            speedKmh: f[o + 95],
            blueScore: this.blueScore,
            orangeScore: this.orangeScore,
            overtime: this.overtime,
          });
          this.broadcastRoomState();
        } else if (this.overtime || this.matchDurationSec <= 0) {
          this.matchTimeSec += stepGameSec;
        } else {
          this.matchTimeSec = Math.max(0, this.matchTimeSec - stepGameSec);
          if (this.matchTimeSec <= 0) {
            const ballZ = f[o + 78];
            const ballVz = f[o + 81];
            const groundZ = this.gameMode === 'dropshot' ? 105.0 : 96.5;
            if (ballZ <= groundZ && Math.abs(ballVz) < 45) {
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
      } else if (this.phase === 'goal_scored' && postGoalTicks >= POST_GOAL_TICKS) {
        this.phase = 'goal_replay';
        this.replayElapsedSec = 0;
        this.replaySkipVotes.clear();
        this.mod._sim_set_cars_frozen(1);
        this.broadcastRoomState();
      }
    }

    if (nowMs - this.lastSnapAt >= 16.0) {
      this.lastSnapAt = nowMs;
      this.broadcastSnapshot();
    }
  }

  finishMatch() {
    this.phase = 'post_match';
    this.winnerTeam = this.blueScore > this.orangeScore ? 0 : this.orangeScore > this.blueScore ? 1 : -1;
    this.mod._sim_set_cars_frozen(1);
    this.broadcastRoomState();
    this.broadcastSnapshot();
  }

  broadcastJson(obj) {
    const raw = JSON.stringify(obj);
    for (const p of this.players) {
      if (p.ws.readyState === 1) p.ws.send(raw);
    }
  }

  broadcastRoomState() {
    const publicPlayers = this.players.map((p) => ({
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
      isHost: p.id === this.hostId,
      goals: p.goals,
      demos: p.demos,
      pingMs: p.pingMs,
    }));
    for (const p of this.players) {
      if (p.ws.readyState !== 1) continue;
      p.ws.send(
        JSON.stringify({
          type: 'room_state',
          roomCode: this.roomCode,
          transport: 'ws',
          format: this.format,
          gameMode: this.gameMode,
          mapTheme: this.mapTheme,
          timeOfDay: this.timeOfDay,
          phase: this.phase,
          hostId: this.hostId,
          yourId: p.id,
          yourSlot: p.slot,
          players: publicPlayers,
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
        })
      );
    }
  }

  broadcastSnapshot() {
    const f = this.mod.HEAPF32;
    const o = this.statePtr;
    const mo = this.multiCarPtr;
    const stride = this.multiCarStride;
    const n = Math.min(this.mod._sim_get_car_count(), 8);
    const modeNum = gameModeToInt(this.gameMode);
    const includeTiles = modeNum === 2 && this.dropshotTilesPtr > 0;

    const buf = new ArrayBuffer(SNAP_HEADER_BYTES + n * SNAP_CAR_BYTES + (includeTiles ? DROPSHOT_PACKED_BYTES : 0));
    const dv = new DataView(buf);
    const u8 = new Uint8Array(buf);
    let pos = 0;

    dv.setUint8(pos++, BIN_TYPE_SNAPSHOT);
    dv.setUint8(pos++, PHASE_TO_ID[this.phase] ?? 0);
    dv.setUint8(pos++, this.overtime ? 1 : 0);
    dv.setUint8(pos++, n);

    dv.setUint32(pos, Math.round(f[o + 96]) >>> 0, true); pos += 4;
    dv.setFloat32(pos, this.matchTimeSec, true); pos += 4;
    dv.setFloat32(pos, this.countdownSec, true); pos += 4;

    dv.setUint8(pos++, Math.min(255, this.blueScore));
    dv.setUint8(pos++, Math.min(255, this.orangeScore));
    dv.setInt8(pos++, Math.round(f[o + 94]));
    const ballExploded = f[o + 256] > 0.5;
    const exActive = f[o + 257] > 0.5;
    dv.setUint8(pos++, (ballExploded ? 1 : 0) | (exActive ? 2 : 0));

    dv.setUint16(pos, Math.min(65535, Math.round(Math.max(0, f[o + 95]) * 10)), true); pos += 2;
    dv.setUint16(pos, Math.min(65535, Math.max(0, Math.round(f[o + 264]))), true); pos += 2;
    dv.setUint16(pos, Math.min(65535, Math.round(Math.max(0, f[o + 265]) * 10000)), true); pos += 2;
    dv.setUint16(pos, 0, true); pos += 2;

    dv.setFloat32(pos, f[o + 258], true); pos += 4;
    dv.setFloat32(pos, f[o + 259], true); pos += 4;
    dv.setFloat32(pos, f[o + 260], true); pos += 4;
    dv.setFloat32(pos, f[o + 261], true); pos += 4;

    dv.setUint32(pos, Math.round(f[o + 103]) >>> 0, true); pos += 4;
    dv.setFloat32(pos, f[o + 104], true); pos += 4;
    dv.setFloat32(pos, f[o + 105], true); pos += 4;
    dv.setFloat32(pos, f[o + 106], true); pos += 4;

    dv.setFloat32(pos, f[o + 76], true); pos += 4;
    dv.setFloat32(pos, f[o + 77], true); pos += 4;
    dv.setFloat32(pos, f[o + 78], true); pos += 4;
    dv.setFloat32(pos, f[o + 79], true); pos += 4;
    dv.setFloat32(pos, f[o + 80], true); pos += 4;
    dv.setFloat32(pos, f[o + 81], true); pos += 4;
    dv.setFloat32(pos, f[o + 82], true); pos += 4;
    dv.setFloat32(pos, f[o + 83], true); pos += 4;
    dv.setFloat32(pos, f[o + 84], true); pos += 4;

    const bq = rotMatToQuat(
      f[o + 85], f[o + 86], f[o + 87],
      f[o + 88], f[o + 89], f[o + 90],
      f[o + 91], f[o + 92], f[o + 93]
    );
    dv.setFloat32(pos, bq[0], true); pos += 4;
    dv.setFloat32(pos, bq[1], true); pos += 4;
    dv.setFloat32(pos, bq[2], true); pos += 4;
    dv.setFloat32(pos, bq[3], true); pos += 4;

    for (let i = 0; i < 34; i++) {
      const cd = f[o + 112 + i * 4 + 3];
      dv.setUint8(pos++, Math.min(255, Math.max(0, Math.round(cd * 10))));
    }
    // Mode + Heatseeker + Dropshot header fields (bytes 146..154)
    dv.setUint8(pos++, modeNum);
    dv.setInt8(pos++, Math.max(-1, Math.min(1, Math.round(f[o + 274] || 0))));
    dv.setUint16(pos, Math.min(65535, Math.max(0, Math.round(f[o + 273] || 0))), true); pos += 2;
    dv.setUint8(pos++, Math.max(1, Math.min(3, Math.round(f[o + 275] || 1))));
    dv.setInt8(pos++, Math.max(-1, Math.min(1, Math.round(f[o + 277] || 0))));
    dv.setUint16(pos, Math.min(65535, Math.max(0, Math.round(f[o + 276] || 0))), true); pos += 2;
    dv.setUint8(pos++, includeTiles ? 1 : 0);
    pos = SNAP_HEADER_BYTES;

    for (let i = 0; i < n; i++) {
      const start = pos;
      const b = mo + i * stride;
      const team = Math.round(f[b + 21]) === 1 ? 1 : 0;
      const bodyIndex = Math.round(f[b + 22]) & 7;
      const player = this.players.find((p) => p.slot === i);
      const paintIndex = (player ? player.paintIndex : team === 0 ? 0 : 1) & 7;
      const flags = Math.round(f[b + 19]) & 0xffff;

      dv.setUint8(pos++, i);
      dv.setUint8(pos++, team | (bodyIndex << 1) | (paintIndex << 4));
      dv.setUint16(pos, flags, true); pos += 2;
      dv.setUint8(pos++, Math.min(200, Math.max(0, Math.round(f[b + 18] * 2))));
      dv.setUint8(pos++, Math.min(255, Math.max(0, Math.round(f[b + 20] * 50))));
      dv.setUint8(pos++, Math.min(255, Math.max(0, Math.round(f[b + 33] * 255))));
      dv.setUint8(pos++, (f[b + 38] > 0.5 ? 1 : 0) | (f[b + 39] > 0.5 ? 2 : 0));

      dv.setFloat32(pos, f[b + 0], true); pos += 4;
      dv.setFloat32(pos, f[b + 1], true); pos += 4;
      dv.setFloat32(pos, f[b + 2], true); pos += 4;
      dv.setFloat32(pos, f[b + 3], true); pos += 4;
      dv.setFloat32(pos, f[b + 4], true); pos += 4;
      dv.setFloat32(pos, f[b + 5], true); pos += 4;
      dv.setFloat32(pos, f[b + 6], true); pos += 4;
      dv.setFloat32(pos, f[b + 7], true); pos += 4;
      dv.setFloat32(pos, f[b + 8], true); pos += 4;

      const cq = rotMatToQuat(
        f[b + 9], f[b + 10], f[b + 11],
        f[b + 12], f[b + 13], f[b + 14],
        f[b + 15], f[b + 16], f[b + 17]
      );
      dv.setFloat32(pos, cq[0], true); pos += 4;
      dv.setFloat32(pos, cq[1], true); pos += 4;
      dv.setFloat32(pos, cq[2], true); pos += 4;
      dv.setFloat32(pos, cq[3], true); pos += 4;
      dv.setFloat32(pos, f[b + 23], true); pos += 4;

      dv.setUint8(pos++, Math.min(255, Math.max(0, Math.round(f[b + 24] * 4))));
      dv.setUint8(pos++, Math.min(255, Math.max(0, Math.round(f[b + 25] * 4))));
      dv.setUint8(pos++, Math.min(255, Math.max(0, Math.round(f[b + 26] * 4))));
      dv.setUint8(pos++, Math.min(255, Math.max(0, Math.round(f[b + 27] * 4))));
      dv.setInt8(pos++, Math.max(-127, Math.min(127, Math.round(f[b + 28] * 100))));
      dv.setInt8(pos++, Math.max(-127, Math.min(127, Math.round(f[b + 29] * 100))));
      pos = start + SNAP_CAR_BYTES;
    }

    if (includeTiles) {
      const tileHeap = this.mod.HEAPU8;
      const base = this.dropshotTilesPtr;
      for (let b = 0; b < DROPSHOT_PACKED_BYTES; b++) {
        const ti = b * 4;
        const v0 = (tileHeap[base + ti] || 0) & 3;
        const v1 = (tileHeap[base + ti + 1] || 0) & 3;
        const v2 = (tileHeap[base + ti + 2] || 0) & 3;
        const v3 = (tileHeap[base + ti + 3] || 0) & 3;
        u8[pos + b] = v0 | (v1 << 2) | (v2 << 4) | (v3 << 6);
      }
    }

    const packet = Buffer.from(buf);
    for (const p of this.players) {
      if (p.ws.readyState === 1) p.ws.send(packet, { binary: true });
    }
  }
}

const rooms = new Map();
const queues = { '1v1': [], '2v2': [], '3v3': [], '4v4': [] };
let nextClientSeq = 1;

async function createRoomInstance(format, gameMode = 'soccar') {
  let code = generateRoomCode();
  while (rooms.has(code)) code = generateRoomCode();
  const mod = await createRocketSimModule({ wasmBinary: WASM_BINARY });
  const room = new MatchRoom(code, format, mod, gameMode);
  rooms.set(code, room);
  return room;
}

function removeFromQueues(client) {
  for (const fmt of ['1v1', '2v2', '3v3', '4v4']) {
    const q = queues[fmt];
    const idx = q.findIndex((entry) => entry.client.id === client.id);
    if (idx !== -1) {
      q.splice(idx, 1);
      broadcastQueueStatus(fmt);
    }
  }
}

function broadcastQueueStatus(fmt) {
  const needed = FORMAT_MAX_PER_TEAM[fmt] * 2;
  const q = queues[fmt];
  const msg = JSON.stringify({ type: 'queue_status', format: fmt, waiting: q.length, needed });
  for (const entry of q) {
    if (entry.client.ws.readyState === 1) entry.client.ws.send(msg);
  }
}

async function tryMatchQueue(fmt) {
  const needed = FORMAT_MAX_PER_TEAM[fmt] * 2;
  const q = queues[fmt];
  if (q.length < needed) {
    broadcastQueueStatus(fmt);
    return;
  }
  const batch = q.splice(0, needed);
  broadcastQueueStatus(fmt);
  const room = await createRoomInstance(fmt);
  for (const entry of batch) {
    if (entry.client.ws.readyState === 1) {
      room.addClient(entry.client, entry.profile);
    }
  }
  if (room.players.length > 0) {
    room.startMatch();
  } else {
    rooms.delete(room.roomCode);
  }
}

const DIST_DIR = path.resolve(__dirname, '../dist');
const HAS_DIST = fs.existsSync(path.join(DIST_DIR, 'index.html'));

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'application/javascript; charset=utf-8',
  '.mjs': 'application/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.wasm': 'application/wasm',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
};

function serveStaticFile(reqPath, res) {
  let cleanPath = '/';
  try {
    cleanPath = decodeURIComponent((reqPath || '/').split('?')[0]);
  } catch {
    cleanPath = '/';
  }
  const rel = cleanPath === '/' ? 'index.html' : cleanPath.replace(/^\/+/, '');
  let target = path.resolve(DIST_DIR, rel);
  if (target !== DIST_DIR && !target.startsWith(DIST_DIR + path.sep)) {
    res.writeHead(403, { 'Content-Type': 'text/plain' });
    res.end('Forbidden');
    return;
  }
  if (!fs.existsSync(target) || fs.statSync(target).isDirectory()) {
    // SPA fallback for routes without a file extension
    if (!path.extname(rel)) {
      target = path.join(DIST_DIR, 'index.html');
    } else {
      res.writeHead(404, { 'Content-Type': 'text/plain' });
      res.end('Not found');
      return;
    }
  }
  const ext = path.extname(target).toLowerCase();
  const mime = MIME_TYPES[ext] || 'application/octet-stream';
  const cache =
    ext === '.html'
      ? 'no-cache'
      : rel.startsWith('assets/') || rel === 'rocketsim.wasm' || rel === 'rocketsim.js'
      ? 'public, max-age=31536000, immutable'
      : 'public, max-age=3600';
  res.writeHead(200, { 'Content-Type': mime, 'Cache-Control': cache });
  const stream = fs.createReadStream(target);
  stream.on('error', () => {
    if (!res.headersSent) res.writeHead(500, { 'Content-Type': 'text/plain' });
    res.end();
  });
  stream.pipe(res);
}

const server = http.createServer((req, res) => {
  const urlPath = (req.url || '/').split('?')[0];
  if (urlPath === '/health') {
    res.writeHead(200, {
      'Content-Type': 'application/json',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
    });
    res.end(
      JSON.stringify({
        ok: true,
        ws: true,
        staticHosted: HAS_DIST,
        rooms: rooms.size,
        queued: { '1v1': queues['1v1'].length, '2v2': queues['2v2'].length, '3v3': queues['3v3'].length, '4v4': queues['4v4'].length },
      })
    );
    return;
  }
  if (urlPath === '/api/signal') {
    res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: false, mode: 'dedicated-ws' }));
    return;
  }
  if (urlPath.startsWith('/api/')) {
    res.writeHead(404, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
    res.end(JSON.stringify({ ok: false, error: 'Use WebSocket endpoint /ws on Dedicated 120Hz Server' }));
    return;
  }
  if (HAS_DIST) {
    serveStaticFile(req.url, res);
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/plain' });
  res.end('Nitrokick dedicated 120Hz server (WebSocket endpoint)');
});

const wss = new WebSocketServer({ server });

wss.on('connection', (ws) => {
  // Send small packets immediately (no Nagle batching)
  try { ws._socket?.setNoDelay(true); } catch { /* ignore */ }
  const client = {
    id: `c${nextClientSeq++}`,
    ws,
    room: null,
  };

  ws.on('message', async (data, isBinary) => {
    if (isBinary) {
      if (!client.room) return;
      const inp = decodeInputPacket(data);
      if (inp) client.room.applyInput(client.id, inp);
      return;
    }

    let msg;
    try {
      msg = JSON.parse(data.toString());
    } catch {
      return;
    }

    if (msg.type === 'ping') {
      ws.send(JSON.stringify({ type: 'pong', ts: msg.ts }));
      return;
    }

    if (msg.type === 'create_room') {
      removeFromQueues(client);
      if (client.room) {
        const old = client.room;
        old.removeClient(client.id);
        if (old.players.length === 0) rooms.delete(old.roomCode);
        client.room = null;
      }
      const fmt = FORMAT_MAX_PER_TEAM[msg.format] ? msg.format : '1v1';
      const room = await createRoomInstance(fmt, sanitizeGameMode(msg.gameMode));
      room.addClient(client, msg);
      room.setMap(client.id, msg.mapTheme, msg.timeOfDay);
    } else if (msg.type === 'join_room') {
      removeFromQueues(client);
      const code = String(msg.roomCode || '').replace(/[^a-zA-Z0-9]/g, '').toUpperCase();
      const room = rooms.get(code);
      if (!room) {
        ws.send(JSON.stringify({ type: 'error', message: `Room ${code} not found` }));
        return;
      }
      if (!room.addClient(client, msg)) {
        ws.send(JSON.stringify({ type: 'error', message: `Room ${code} is full` }));
      }
    } else if (msg.type === 'quick_match') {
      removeFromQueues(client);
      const fmt = FORMAT_MAX_PER_TEAM[msg.format] ? msg.format : '1v1';
      queues[fmt].push({ client, profile: msg });
      await tryMatchQueue(fmt);
    } else if (msg.type === 'cancel_queue') {
      removeFromQueues(client);
    } else if (client.room) {
      if (msg.type === 'switch_team') client.room.switchTeam(client.id, msg.team);
      else if (msg.type === 'set_format') client.room.setFormat(client.id, msg.format);
      else if (msg.type === 'set_mode') client.room.setGameMode(client.id, msg.gameMode);
      else if (msg.type === 'set_map') client.room.setMap(client.id, msg.mapTheme, msg.timeOfDay);
      else if (msg.type === 'host_admin') client.room.hostAdmin(client.id, msg.cmd);
      else if (msg.type === 'update_profile') client.room.updateProfile(client.id, msg);
      else if (msg.type === 'chat') client.room.handleChat(client.id, msg.text, !!msg.isQuick);
      else if (msg.type === 'skip_replay') client.room.voteSkipReplay(client.id);
      else if (msg.type === 'start_match' && client.id === client.room.hostId) client.room.startMatch();
      else if (msg.type === 'rematch' && client.id === client.room.hostId) client.room.startMatch();
      else if (msg.type === 'return_lobby' && client.id === client.room.hostId) client.room.returnToLobby();
    }
  });

  ws.on('close', () => {
    removeFromQueues(client);
    if (client.room) {
      const r = client.room;
      r.removeClient(client.id);
      if (r.players.length === 0) rooms.delete(r.roomCode);
      client.room = null;
    }
  });
});

// Drift-corrected 120 Hz scheduler: aims every wake-up at the ideal tick time instead of a
// free-running setInterval(8), which wanders by several ms and made 60 Hz snapshots arrive every
// 16-24 ms. Each wake runs the rooms, then sleeps until just before the next tick is due.
const TICK_MS = 1000 / 120;
let nextTickAt = performance.now();
function schedulerLoop() {
  const now = performance.now();
  if (now >= nextTickAt) {
    for (const room of rooms.values()) room.tick(now);
    nextTickAt += TICK_MS;
    if (now - nextTickAt > 100) nextTickAt = now + TICK_MS; // fell far behind (e.g. GC pause): resync
  }
  const wait = nextTickAt - performance.now();
  if (wait > 1.5) setTimeout(schedulerLoop, wait - 1);
  else setImmediate(schedulerLoop);
}
schedulerLoop();

server.listen(PORT, () => {
  console.log(`[Nitrokick server] Listening on port ${PORT} (120Hz RocketSim WASM)`);
});
