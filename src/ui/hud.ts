import { RL_CONST } from '../physics/constants';
import { SimSnapshot } from '../physics/simClient';
import { KeybindMap, formatActionKbmPair, formatActionPrimaryKbm } from '../input/keybinds';
import { DemoEventPayload, GoalEventPayload, RoomStatePayload } from '../net/protocol';

export interface HudCallbacks {
  onFreeplayAction: (actionId: number) => void;
  onReset: () => void;
  onToggleBallCam: () => void;
  onToggleInfiniteBoost: () => void;
  onToggleDebug: () => void;
  onToggleDrawer: () => void;
  onOpenOnline: () => void;
  onRematch: () => void;
  onReturnLobby: () => void;
  onLeaveOnline: () => void;
}

export interface HudMatchContext {
  isOnline: boolean;
  isHost: boolean;
  roomState: RoomStatePayload | null;
  matchTimeSec: number;
  countdownSec: number;
  overtime: boolean;
  pingMs: number;
}

function formatClock(sec: number, overtime: boolean): string {
  const clamped = Math.max(0, overtime ? Math.floor(sec) : Math.ceil(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${overtime ? '+' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
}

export class HudController {
  private root: HTMLElement;
  private boostValEl!: HTMLElement;
  private boostArcEl!: SVGCircleElement;
  private boostInfEl!: HTMLElement;
  private boostModeBtnEl!: HTMLButtonElement;
  private onlineBtnEl!: HTMLButtonElement;
  private fpActionsWrapEl!: HTMLElement;
  private camBadgeEl!: HTMLElement;
  private flipPillEl!: HTMLElement;
  private flipLabelEl!: HTMLElement;
  private flipBarFillEl!: HTMLElement;
  private supersonicBadgeEl!: HTMLElement;
  private gpBadgeEl!: HTMLElement;
  private goalBannerEl!: HTMLElement;
  private goalTitleEl!: HTMLElement;
  private goalSpeedEl!: HTMLElement;
  private telemetryEl!: HTMLElement;
  private telemetryBodyEl!: HTMLElement;
  private controlsHintEl!: HTMLElement;
  private controlsToastGridEl!: HTMLElement;
  private supersonicVignetteEl!: HTMLElement;

  // Online match HUD elements
  private scoreboardEl!: HTMLElement;
  private sbBlueEl!: HTMLElement;
  private sbOrangeEl!: HTMLElement;
  private sbClockEl!: HTMLElement;
  private sbMetaEl!: HTMLElement;
  private countdownEl!: HTMLElement;
  private demoFeedEl!: HTMLElement;
  private demoRespawnEl!: HTMLElement;
  private postMatchEl!: HTMLElement;

  private readonly boostCircumference = 2 * Math.PI * 52;
  private lastGoalTeam = -1;
  private lastDisplayBoost = -1;
  private lastBoostOffset = '';
  private lastInfMode: boolean | null = null;
  private lastLowBoost: boolean | null = null;
  private lastBoosting: boolean | null = null;
  private lastBallCam: boolean | null = null;
  private lastFlipClass = '';
  private lastFlipLabel = '';
  private lastFlipWidth = '';
  private lastSupersonic: boolean | null = null;
  private lastGamepad: boolean | null = null;
  private lastTelemetryAt = 0;

  private lastOnlineActive: boolean | null = null;
  private lastInMatch: boolean | null = null;
  private lastSbClock = '';
  private lastSbBlue = -1;
  private lastSbOrange = -1;
  private lastSbMeta = '';
  private lastCountdownLabel = '';
  private goBannerUntil = 0;
  private demoFeedUntil = 0;
  private lastPostMatchKey = '';
  private lastGoalEvent: GoalEventPayload | null = null;

  constructor(root: HTMLElement, callbacks: HudCallbacks) {
    this.root = root;
    this.render(callbacks);
  }

  private render(cb: HudCallbacks): void {
    this.root.innerHTML = `
      <div class="supersonic-vignette" id="supersonic-vignette"></div>

      <div class="hud-top-bar">
        <div class="hud-brand">
          <span class="hud-brand-dot"></span>
          <span class="hud-brand-name">RL PHYSICS LAB</span>
          <span class="hud-brand-tag">120HZ REPLAY-PARITY WASM</span>
        </div>

        <div class="match-scoreboard hidden" id="match-scoreboard" aria-label="Match scoreboard">
          <div class="sb-team blue" id="sb-blue">0</div>
          <div class="sb-center">
            <div class="sb-clock" id="sb-clock">5:00</div>
            <div class="sb-meta" id="sb-meta">1V1 · P2P</div>
          </div>
          <div class="sb-team orange" id="sb-orange">0</div>
        </div>

        <div class="hud-quick-actions" role="toolbar" aria-label="Free Play actions">
          <span class="hud-fp-group" id="hud-fp-group">
            <button class="hud-chip" id="btn-fp-dribble" title="Start Dribble"><kbd id="kbd-fp-dribble">1</kbd> Dribble</button>
            <button class="hud-chip" id="btn-fp-pass" title="Pass Ball"><kbd id="kbd-fp-pass">2</kbd> Pass</button>
            <button class="hud-chip" id="btn-fp-pop" title="Launch / Pop Ball"><kbd id="kbd-fp-pop">3</kbd> Pop</button>
            <button class="hud-chip" id="btn-fp-shot" title="Defend Shot"><kbd id="kbd-fp-shot">4</kbd> Shot</button>
            <button class="hud-chip" id="btn-fp-wall" title="Wall-to-Air Dribble Setup"><kbd id="kbd-fp-wall">5</kbd> Wall</button>
            <button class="hud-chip" id="btn-fp-reset" title="Reset Shot"><kbd id="kbd-fp-reset">R</kbd> Reset</button>
            <button class="hud-chip" id="btn-fp-debug" title="Toggle Hitbox & Wheel Rays"><kbd id="kbd-fp-debug">H</kbd> Hitbox</button>
          </span>
          <button class="hud-chip hud-chip-online" id="btn-fp-online" title="Play Online 1v1 / 2v2 / 3v3">Online</button>
          <button class="hud-chip hud-chip-primary" id="btn-fp-settings" title="Physics Lab & Settings (Esc)"><kbd>Esc</kbd> Lab</button>
        </div>
      </div>

      <div class="telemetry-panel hidden" id="telemetry-panel">
        <div class="telemetry-header">120HZ TELEMETRY</div>
        <div class="telemetry-grid" id="telemetry-body"></div>
      </div>

      <div class="countdown-overlay hidden" id="countdown-overlay">3</div>
      <div class="demo-feed hidden" id="demo-feed"></div>
      <div class="demo-respawn hidden" id="demo-respawn">DEMOLISHED · RESPAWNING...</div>

      <div class="goal-banner hidden" id="goal-banner">
        <div class="goal-title" id="goal-title">GOAL SCORED</div>
        <div class="goal-speed" id="goal-speed">0 KM/H</div>
      </div>

      <div class="postmatch-overlay hidden" id="postmatch-overlay"></div>

      <div class="controls-toast" id="controls-toast">
        <div class="controls-toast-head">
          <span>CONTROLS · CUSTOMIZABLE IN ESC → CONTROLS</span>
          <button class="toast-close" id="btn-close-toast" aria-label="Hide controls">✕</button>
        </div>
        <div class="controls-toast-grid" id="controls-toast-grid"></div>
      </div>

      <div class="hud-bottom-left">
        <button class="cam-badge active" id="cam-badge" title="Toggle Ball Cam (F / C)">BALL CAM</button>
        <div class="flip-pill" id="flip-pill">
          <div class="flip-pill-row">
            <span class="flip-pill-label" id="flip-label">GROUND</span>
            <span class="supersonic-tag hidden" id="supersonic-tag">SUPERSONIC</span>
          </div>
          <div class="flip-bar"><div class="flip-bar-fill" id="flip-bar-fill"></div></div>
        </div>
        <div class="gp-badge hidden" id="gp-badge">GAMEPAD ACTIVE</div>
      </div>

      <div class="hud-bottom-right">
        <button class="boost-mode-badge" id="boost-mode-badge" title="Toggle boost consumption (33.3/s + boost pads)">BOOST: ∞</button>
        <div class="boost-meter" aria-label="Boost gauge">
          <svg viewBox="0 0 124 124" class="boost-svg">
            <circle cx="62" cy="62" r="52" class="boost-track" />
            <circle
              cx="62"
              cy="62"
              r="52"
              class="boost-arc"
              id="boost-arc"
              stroke-dasharray="${this.boostCircumference.toFixed(2)}"
              stroke-dashoffset="0"
            />
          </svg>
          <div class="boost-center">
            <div class="boost-value" id="boost-value">100</div>
            <div class="boost-label" id="boost-inf">∞ FREE PLAY</div>
          </div>
        </div>
      </div>
    `;

    this.boostValEl = this.root.querySelector('#boost-value')!;
    this.boostArcEl = this.root.querySelector('#boost-arc')!;
    this.boostInfEl = this.root.querySelector('#boost-inf')!;
    this.boostModeBtnEl = this.root.querySelector('#boost-mode-badge')!;
    this.onlineBtnEl = this.root.querySelector('#btn-fp-online')!;
    this.fpActionsWrapEl = this.root.querySelector('#hud-fp-group')!;
    this.camBadgeEl = this.root.querySelector('#cam-badge')!;
    this.flipPillEl = this.root.querySelector('#flip-pill')!;
    this.flipLabelEl = this.root.querySelector('#flip-label')!;
    this.flipBarFillEl = this.root.querySelector('#flip-bar-fill')!;
    this.supersonicBadgeEl = this.root.querySelector('#supersonic-tag')!;
    this.gpBadgeEl = this.root.querySelector('#gp-badge')!;
    this.goalBannerEl = this.root.querySelector('#goal-banner')!;
    this.goalTitleEl = this.root.querySelector('#goal-title')!;
    this.goalSpeedEl = this.root.querySelector('#goal-speed')!;
    this.telemetryEl = this.root.querySelector('#telemetry-panel')!;
    this.telemetryBodyEl = this.root.querySelector('#telemetry-body')!;
    this.controlsHintEl = this.root.querySelector('#controls-toast')!;
    this.controlsToastGridEl = this.root.querySelector('#controls-toast-grid')!;
    this.supersonicVignetteEl = this.root.querySelector('#supersonic-vignette')!;

    this.scoreboardEl = this.root.querySelector('#match-scoreboard')!;
    this.sbBlueEl = this.root.querySelector('#sb-blue')!;
    this.sbOrangeEl = this.root.querySelector('#sb-orange')!;
    this.sbClockEl = this.root.querySelector('#sb-clock')!;
    this.sbMetaEl = this.root.querySelector('#sb-meta')!;
    this.countdownEl = this.root.querySelector('#countdown-overlay')!;
    this.demoFeedEl = this.root.querySelector('#demo-feed')!;
    this.demoRespawnEl = this.root.querySelector('#demo-respawn')!;
    this.postMatchEl = this.root.querySelector('#postmatch-overlay')!;

    this.root.querySelector('#btn-fp-dribble')!.addEventListener('click', () => cb.onFreeplayAction(1));
    this.root.querySelector('#btn-fp-pass')!.addEventListener('click', () => cb.onFreeplayAction(2));
    this.root.querySelector('#btn-fp-pop')!.addEventListener('click', () => cb.onFreeplayAction(3));
    this.root.querySelector('#btn-fp-shot')!.addEventListener('click', () => cb.onFreeplayAction(4));
    this.root.querySelector('#btn-fp-wall')!.addEventListener('click', () => cb.onFreeplayAction(5));
    this.root.querySelector('#btn-fp-reset')!.addEventListener('click', () => cb.onReset());
    this.root.querySelector('#btn-fp-debug')!.addEventListener('click', () => cb.onToggleDebug());
    this.onlineBtnEl.addEventListener('click', () => cb.onOpenOnline());
    this.root.querySelector('#btn-fp-settings')!.addEventListener('click', () => cb.onToggleDrawer());
    this.camBadgeEl.addEventListener('click', () => cb.onToggleBallCam());
    this.boostModeBtnEl.addEventListener('click', () => cb.onToggleInfiniteBoost());
    this.root.querySelector('#btn-close-toast')!.addEventListener('click', () => {
      this.controlsHintEl.classList.add('hidden');
    });

    // Delegate post-match buttons cleanly
    this.postMatchEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.id === 'btn-pm-rematch') cb.onRematch();
      else if (target?.id === 'btn-pm-lobby') cb.onReturnLobby();
      else if (target?.id === 'btn-pm-leave') cb.onLeaveOnline();
    });
  }

  showDemoEvent(ev: DemoEventPayload, nowMs = performance.now()): void {
    this.demoFeedEl.textContent = `💥 ${ev.attackerName.toUpperCase()} DEMOLISHED ${ev.victimName.toUpperCase()}!`;
    this.demoFeedEl.classList.remove('hidden');
    this.demoFeedUntil = nowMs + 3200;
  }

  setOnlineGoalEvent(ev: GoalEventPayload | null): void {
    this.lastGoalEvent = ev;
  }

  updateKeybindHints(kb: KeybindMap): void {
    const setKbd = (id: string, text: string) => {
      const el = this.root.querySelector(id);
      if (el) el.textContent = text;
    };
    setKbd('#kbd-fp-dribble', formatActionPrimaryKbm(kb, 'fpDribble'));
    setKbd('#kbd-fp-pass', formatActionPrimaryKbm(kb, 'fpPass'));
    setKbd('#kbd-fp-pop', formatActionPrimaryKbm(kb, 'fpPop'));
    setKbd('#kbd-fp-shot', formatActionPrimaryKbm(kb, 'fpShot'));
    setKbd('#kbd-fp-wall', formatActionPrimaryKbm(kb, 'fpWall'));
    setKbd('#kbd-fp-reset', formatActionPrimaryKbm(kb, 'resetShot'));
    setKbd('#kbd-fp-debug', formatActionPrimaryKbm(kb, 'toggleDebug'));

    const bcHint = formatActionKbmPair(kb, 'ballCam');
    this.camBadgeEl.title = `Ball Cam (${bcHint})`;

    const drive = `${formatActionPrimaryKbm(kb, 'driveForward')}${formatActionPrimaryKbm(kb, 'steerLeft')}${formatActionPrimaryKbm(kb, 'driveBackward')}${formatActionPrimaryKbm(kb, 'steerRight')}`;
    const jump = formatActionKbmPair(kb, 'jump');
    const boost = formatActionKbmPair(kb, 'boost');
    const drift = formatActionPrimaryKbm(kb, 'powerslide');
    const darL = formatActionPrimaryKbm(kb, 'airRollLeft');
    const darR = formatActionPrimaryKbm(kb, 'airRollRight');

    this.controlsToastGridEl.innerHTML = `
      <span><kbd>${drive}</kbd> Drive / Pitch &amp; Yaw</span>
      <span><kbd>${jump}</kbd> Jump &amp; Dodge</span>
      <span><kbd>${boost}</kbd> Boost</span>
      <span><kbd>${drift}</kbd> Drift / Air Roll</span>
      <span><kbd>${darL}</kbd> <kbd>${darR}</kbd> DAR L / R</span>
      <span><kbd>${bcHint}</kbd> Ball Cam</span>
    `;
  }

  setTelemetryVisible(visible: boolean): void {
    this.telemetryEl.classList.toggle('hidden', !visible);
  }

  update(
    state: SimSnapshot,
    ballCam: boolean,
    gamepadConnected: boolean,
    fps: number,
    timeScale: number,
    nowMs = performance.now(),
    match?: HudMatchContext
  ): void {
    const isOnline = match?.isOnline ?? false;
    const room = match?.roomState ?? null;
    const inMatch =
      isOnline &&
      room !== null &&
      (room.phase === 'countdown' || room.phase === 'playing' || room.phase === 'goal_scored' || room.phase === 'post_match');

    if (isOnline !== this.lastOnlineActive || inMatch !== this.lastInMatch) {
      this.lastOnlineActive = isOnline;
      this.lastInMatch = inMatch;
      this.fpActionsWrapEl.classList.toggle('hidden', inMatch);
      this.boostModeBtnEl.classList.toggle('hidden', inMatch);
      this.scoreboardEl.classList.toggle('hidden', !inMatch);
      this.onlineBtnEl.classList.toggle('connected', isOnline);
      this.onlineBtnEl.textContent = isOnline && room ? `Online · ${room.roomCode}` : 'Online';
    }

    // Online Match Scoreboard, Countdown, Demo Respawn & Post-Match Summary
    if (inMatch && room && match) {
      if (room.blueScore !== this.lastSbBlue) {
        this.lastSbBlue = room.blueScore;
        this.sbBlueEl.textContent = String(room.blueScore);
      }
      if (room.orangeScore !== this.lastSbOrange) {
        this.lastSbOrange = room.orangeScore;
        this.sbOrangeEl.textContent = String(room.orangeScore);
      }
      const clockStr = formatClock(match.matchTimeSec, match.overtime);
      if (clockStr !== this.lastSbClock) {
        this.lastSbClock = clockStr;
        this.sbClockEl.textContent = clockStr;
        this.sbClockEl.classList.toggle('overtime', match.overtime);
      }
      const pingStr = match.isHost && room.transport === 'p2p' ? 'HOST' : `${match.pingMs}ms`;
      const metaStr = `${room.format.toUpperCase()} · ${room.roomCode} · ${pingStr}`;
      if (metaStr !== this.lastSbMeta) {
        this.lastSbMeta = metaStr;
        this.sbMetaEl.textContent = metaStr;
      }

      // Countdown 3-2-1-GO!
      let cdLabel = '';
      if (room.phase === 'countdown') {
        const n = Math.max(1, Math.ceil(match.countdownSec));
        cdLabel = String(n);
        this.goBannerUntil = nowMs + 850;
      } else if (room.phase === 'playing' && nowMs < this.goBannerUntil) {
        cdLabel = 'GO!';
      }
      if (cdLabel !== this.lastCountdownLabel) {
        this.lastCountdownLabel = cdLabel;
        if (cdLabel) {
          this.countdownEl.textContent = cdLabel;
          this.countdownEl.classList.toggle('go', cdLabel === 'GO!');
          this.countdownEl.classList.remove('hidden');
        } else {
          this.countdownEl.classList.add('hidden');
        }
      }

      // Local demo respawn banner
      if (state.isDemoed) {
        this.demoRespawnEl.textContent = `DEMOLISHED · RESPAWNING IN ${state.demoRespawnTimer.toFixed(1)}s`;
        this.demoRespawnEl.classList.remove('hidden');
      } else {
        this.demoRespawnEl.classList.add('hidden');
      }

      // Post-match overlay
      if (room.phase === 'post_match') {
        const pmKey = `${room.blueScore}:${room.orangeScore}:${room.winnerTeam}:${match.isHost}:${room.players.length}`;
        if (pmKey !== this.lastPostMatchKey) {
          this.lastPostMatchKey = pmKey;
          const title =
            room.winnerTeam === 0
              ? 'BLUE TEAM WINS!'
              : room.winnerTeam === 1
              ? 'ORANGE TEAM WINS!'
              : 'MATCH COMPLETE';
          const rows = room.players
            .map(
              (p) => `
              <div class="pm-row ${p.team === 0 ? 'blue' : 'orange'}">
                <span>${p.name}</span>
                <span>${p.team === 0 ? 'BLUE' : 'ORANGE'}</span>
                <span>${p.goals} G</span>
                <span>${p.demos} DEMO</span>
              </div>
            `
            )
            .join('');
          this.postMatchEl.innerHTML = `
            <div class="pm-card">
              <div class="pm-kicker">${room.overtime ? 'OVERTIME FINAL' : 'FULL TIME'}</div>
              <h2 class="pm-title ${room.winnerTeam === 0 ? 'blue' : 'orange'}">${title}</h2>
              <div class="pm-score">
                <span class="blue">${room.blueScore}</span>
                <span class="sep">-</span>
                <span class="orange">${room.orangeScore}</span>
              </div>
              <div class="pm-table">${rows}</div>
              <div class="pm-actions">
                ${match.isHost ? '<button class="online-btn primary" id="btn-pm-rematch">Rematch</button>' : '<span class="wait-note">Waiting for Host rematch...</span>'}
                ${match.isHost ? '<button class="online-btn secondary" id="btn-pm-lobby">Lobby</button>' : ''}
                <button class="online-btn danger" id="btn-pm-leave">Free Play</button>
              </div>
            </div>
          `;
          this.postMatchEl.classList.remove('hidden');
        }
      } else if (this.lastPostMatchKey !== '') {
        this.lastPostMatchKey = '';
        this.postMatchEl.classList.add('hidden');
      }
    } else {
      if (this.lastCountdownLabel !== '') {
        this.lastCountdownLabel = '';
        this.countdownEl.classList.add('hidden');
      }
      this.demoRespawnEl.classList.add('hidden');
      if (this.lastPostMatchKey !== '') {
        this.lastPostMatchKey = '';
        this.postMatchEl.classList.add('hidden');
      }
    }

    if (this.demoFeedUntil > 0 && nowMs > this.demoFeedUntil) {
      this.demoFeedUntil = 0;
      this.demoFeedEl.classList.add('hidden');
    }

    // 1. Boost Meter (dirty-checked: 0 DOM writes when unchanged!)
    const boostClamped = Math.max(0, Math.min(100, state.carBoost));
    const displayBoost = Math.ceil(boostClamped);
    if (displayBoost !== this.lastDisplayBoost) {
      this.lastDisplayBoost = displayBoost;
      this.boostValEl.textContent = String(displayBoost);
    }
    const offsetStr = (this.boostCircumference * (1 - boostClamped / 100)).toFixed(1);
    if (offsetStr !== this.lastBoostOffset) {
      this.lastBoostOffset = offsetStr;
      this.boostArcEl.style.strokeDashoffset = offsetStr;
    }
    if (state.infiniteBoost !== this.lastInfMode) {
      this.lastInfMode = state.infiniteBoost;
      this.boostInfEl.textContent = state.infiniteBoost ? '∞ FREE PLAY' : 'CONSUMED';
      this.boostModeBtnEl.textContent = state.infiniteBoost ? 'BOOST: ∞' : 'BOOST: CONSUMED';
      this.boostModeBtnEl.classList.toggle('consumed', !state.infiniteBoost);
      this.boostModeBtnEl.title = state.infiniteBoost
        ? 'Infinite boost ON — click to enable boost consumption (33.3/s & boost pads)'
        : 'Boost consumed at 33.3/s (collect pads to refill) — click for infinite boost';
    }
    const isLow = !state.infiniteBoost && boostClamped < 20;
    if (isLow !== this.lastLowBoost) {
      this.lastLowBoost = isLow;
      this.boostArcEl.classList.toggle('low', isLow);
    }
    if (state.isBoosting !== this.lastBoosting) {
      this.lastBoosting = state.isBoosting;
      this.boostArcEl.classList.toggle('boosting', state.isBoosting);
    }

    // 2. Ball Cam badge
    if (ballCam !== this.lastBallCam) {
      this.lastBallCam = ballCam;
      this.camBadgeEl.textContent = ballCam ? 'BALL CAM' : 'CAR CAM';
      this.camBadgeEl.classList.toggle('active', ballCam);
    }

    // 3. Flip status & 1.25s flip timer bar
    let flipClass: string;
    let flipLabel: string;
    let flipWidth: string;
    if (state.isDemoed) {
      flipClass = 'state-used';
      flipLabel = `DEMOED · ${state.demoRespawnTimer.toFixed(1)}s`;
      flipWidth = '0%';
    } else if (state.isOnGround) {
      flipClass = 'state-ready';
      flipLabel = 'ON GROUND';
      flipWidth = '100%';
    } else if (state.hasFlipReset) {
      flipClass = 'state-reset';
      flipLabel = 'FLIP RESET · ∞';
      flipWidth = '100%';
    } else if (state.hasFlipOrJump) {
      const rem = Math.max(0, RL_CONST.DOUBLEJUMP_MAX_DELAY - state.airTimeSinceJump);
      const pct = (rem / RL_CONST.DOUBLEJUMP_MAX_DELAY) * 100;
      flipClass = 'state-ready';
      flipLabel = `FLIP READY · ${rem.toFixed(2)}s`;
      flipWidth = `${pct.toFixed(0)}%`;
    } else {
      flipClass = 'state-used';
      flipLabel = state.isFlipping ? 'DODGING' : 'NO FLIP';
      flipWidth = '0%';
    }

    if (flipClass !== this.lastFlipClass) {
      this.lastFlipClass = flipClass;
      this.flipPillEl.classList.remove('state-reset', 'state-ready', 'state-used');
      this.flipPillEl.classList.add(flipClass);
    }
    if (flipLabel !== this.lastFlipLabel) {
      this.lastFlipLabel = flipLabel;
      this.flipLabelEl.textContent = flipLabel;
    }
    if (flipWidth !== this.lastFlipWidth) {
      this.lastFlipWidth = flipWidth;
      this.flipBarFillEl.style.width = flipWidth;
    }

    if (state.isSupersonic !== this.lastSupersonic) {
      this.lastSupersonic = state.isSupersonic;
      this.supersonicBadgeEl.classList.toggle('hidden', !state.isSupersonic);
      this.supersonicVignetteEl.classList.toggle('active', state.isSupersonic);
    }
    if (gamepadConnected !== this.lastGamepad) {
      this.lastGamepad = gamepadConnected;
      this.gpBadgeEl.classList.toggle('hidden', !gamepadConnected);
    }

    // 4. Goal banner (scorer attribution in Online mode, net label in Free Play)
    if (state.goalScoredTeam !== this.lastGoalTeam) {
      this.lastGoalTeam = state.goalScoredTeam;
      if (state.goalScoredTeam === -1) {
        this.goalBannerEl.classList.add('hidden');
      } else {
        const kmh = state.goalSpeedKmh;
        const mph = kmh * 0.621371;
        if (inMatch && this.lastGoalEvent) {
          const ev = this.lastGoalEvent;
          const teamLabel = ev.scoringTeam === 0 ? 'BLUE SCORED!' : 'ORANGE SCORED!';
          const byLine = ev.isOwnGoal ? `OWN GOAL (${ev.scorerName})` : `SCORED BY ${ev.scorerName.toUpperCase()}`;
          this.goalTitleEl.textContent = teamLabel;
          this.goalSpeedEl.textContent = `${byLine} · ${Math.round(kmh)} KM/H · ${Math.round(mph)} MPH`;
          this.goalBannerEl.classList.toggle('orange', ev.scoringTeam === 1);
          this.goalBannerEl.classList.toggle('blue', ev.scoringTeam === 0);
        } else {
          this.goalTitleEl.textContent =
            state.goalScoredTeam === 1 ? 'ORANGE NET SCORED!' : 'BLUE NET SCORED!';
          this.goalBannerEl.classList.toggle('orange', state.goalScoredTeam === 1);
          this.goalBannerEl.classList.toggle('blue', state.goalScoredTeam === 0);
          this.goalSpeedEl.textContent = `${Math.round(kmh)} KM/H · ${Math.round(mph)} MPH`;
        }
        this.goalBannerEl.classList.remove('hidden');
      }
    }

    // 5. Live 120Hz Telemetry Panel (throttled to ~15Hz when visible)
    if (!this.telemetryEl.classList.contains('hidden') && nowMs - this.lastTelemetryAt >= 66) {
      this.lastTelemetryAt = nowMs;
      const carSpd = Math.hypot(state.carVelRL[0], state.carVelRL[1], state.carVelRL[2]);
      const ballSpd = Math.hypot(state.ballVelRL[0], state.ballVelRL[1], state.ballVelRL[2]);
      const angSpd = Math.hypot(state.carAngVelRL[0], state.carAngVelRL[1], state.carAngVelRL[2]);
      const ballAngSpd = Math.hypot(state.ballAngVelRL[0], state.ballAngVelRL[1], state.ballAngVelRL[2]);
      const wc = state.wheelsWithContact.map((b) => (b ? '●' : '○')).join(' ');

      this.telemetryBodyEl.innerHTML = `
        <div class="t-row"><span>Car Speed</span><b>${carSpd.toFixed(0)} UU/s (${(carSpd * RL_CONST.UU_TO_KMH).toFixed(1)} km/h)</b></div>
        <div class="t-row"><span>Car Pos</span><b>${state.carPosRL[0].toFixed(0)}, ${state.carPosRL[1].toFixed(0)}, ${state.carPosRL[2].toFixed(1)}</b></div>
        <div class="t-row"><span>Car AngVel</span><b>${angSpd.toFixed(2)} / 5.50 rad/s</b></div>
        <div class="t-row"><span>Wheels [FR FL BR BL]</span><b>${wc}</b></div>
        <div class="t-row"><span>Powerslide</span><b>${(state.handbrakeVal * 100).toFixed(0)}%</b></div>
        <div class="t-row"><span>Ball Speed</span><b>${ballSpd.toFixed(0)} UU/s (${(ballSpd * RL_CONST.UU_TO_KMH).toFixed(1)} km/h)</b></div>
        <div class="t-row"><span>Ball Pos</span><b>${state.ballPosRL[0].toFixed(0)}, ${state.ballPosRL[1].toFixed(0)}, ${state.ballPosRL[2].toFixed(1)}</b></div>
        <div class="t-row"><span>Ball Spin</span><b>${ballAngSpd.toFixed(2)} / 6.00 rad/s</b></div>
        <div class="t-row"><span>Sim / Render</span><b>${Math.round(120 * timeScale)}Hz · ${Math.round(fps)} FPS</b></div>
      `;
    }
  }
}
