import { MapLightingTheme, RL_CONST } from '../physics/constants';
import { SimSnapshot } from '../physics/simClient';
import { KeybindMap, formatActionKbmPair, formatActionPrimaryKbm } from '../input/keybinds';
import { ChatMessagePayload, DemoEventPayload, GoalEventPayload, RoomStatePayload } from '../net/protocol';
import { ReplayCameraMode, ReplayClipMeta, ReplayPlaybackKind } from '../replay/replayManager';
import { notifyGalaxyVisibility, syncGalaxyNames } from './galaxyNameShader';
import { renderPlayerNameHtml, renderRankBadgeHtml } from './playerBadge';

export const QUICK_CHAT_PHRASES = [
  'Nice shot!',
  'What a save!',
  'Great pass!',
  'Thanks!',
  'Close one!',
  'Calculated.',
  'Whoops...',
  'GG!',
] as const;

export interface HudCallbacks {
  onFreeplayAction: (actionId: number) => void;
  onReset: () => void;
  onToggleBallCam: () => void;
  onToggleInfiniteBoost: () => void;
  onToggleDebug: () => void;
  onToggleTheme: () => void;
  onOpenReplayTheater: () => void;
  onOpenPhotoMode: () => void;
  onReportBug: () => void;
  onToggleDrawer: () => void;
  onOpenOnline: () => void;
  onOpenGarage: () => void;
  onOpenPlay: () => void;
  onOpenAccount: () => void;
  onOpenCrates: () => void;
  onRematch: () => void;
  onReturnLobby: () => void;
  onLeaveOnline: () => void;
  onSendChat: (text: string, isQuick: boolean) => void;
  onChatFocusChange: (focused: boolean) => void;
  onSkipGoalReplay: () => void;
  onReplayTogglePause: () => void;
  onReplaySeek: (timeSec: number) => void;
  onReplayToggleNoclip: () => void;
  onReplaySetSpeed: (speed: number) => void;
  onReplayCycleCamera: () => void;
  onReplaySave: () => void;
  onReplayLoad: () => void;
  onReplayExit: () => void;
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

export interface HudReplayContext {
  kind: ReplayPlaybackKind;
  paused: boolean;
  speed: number;
  cameraMode: ReplayCameraMode;
  /** free camera flies through walls */
  noclip?: boolean;
  currentTimeSec: number;
  durationSec: number;
  meta: ReplayClipMeta | null;
  skipCount?: number;
  skipNeeded?: number;
}

function escapeHtml(raw: string): string {
  return raw
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function formatClock(sec: number, overtime: boolean): string {
  const clamped = Math.max(0, overtime ? Math.floor(sec) : Math.ceil(sec));
  const m = Math.floor(clamped / 60);
  const s = clamped % 60;
  return `${overtime ? '+' : ''}${m}:${s < 10 ? '0' : ''}${s}`;
}

function formatReplayTime(sec: number): string {
  const clamped = Math.max(0, sec);
  const m = Math.floor(clamped / 60);
  const rem = clamped - m * 60;
  const sWhole = Math.floor(rem);
  const tenths = Math.floor((rem - sWhole) * 10);
  return `${m}:${sWhole < 10 ? '0' : ''}${sWhole}.${tenths}`;
}

interface StoredChatLine {
  msg: ChatMessagePayload;
  receivedAt: number;
}

export class HudController {
  private root: HTMLElement;
  private cb: HudCallbacks;
  private boostValEl!: HTMLElement;
  private boostArcEl!: SVGCircleElement;
  private boostInfEl!: HTMLElement;
  private boostModeBtnEl!: HTMLButtonElement;
  private onlineBtnEl!: HTMLButtonElement;
  private themeBtnEl!: HTMLButtonElement;
  private replayBtnEl!: HTMLButtonElement;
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
  private modePillEl!: HTMLElement;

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

  // Online Chat HUD elements
  private chatWidgetEl!: HTMLElement;
  private chatFeedEl!: HTMLElement;
  private chatInputRowEl!: HTMLElement;
  private chatInputEl!: HTMLInputElement;
  private quickChatBarEl!: HTMLElement;
  private chatLines: StoredChatLine[] = [];
  private chatInputOpen = false;
  private lastChatFadeAt = 0;

  // Replay HUD elements
  private goalReplayBannerEl!: HTMLElement;
  private goalReplaySubEl!: HTMLElement;
  private skipReplayBtnEl!: HTMLButtonElement;
  private replayTheaterBarEl!: HTMLElement;
  private repPlayBtnEl!: HTMLButtonElement;
  private repScrubberEl!: HTMLInputElement;
  private repTimeEl!: HTMLElement;
  private repCamBtnEl!: HTMLButtonElement;
  private repNoclipBtnEl!: HTMLButtonElement;
  private repFreeHintEl!: HTMLElement;
  private repTitleEl!: HTMLElement;
  private repSpeedBtns!: NodeListOf<HTMLButtonElement>;
  private isScrubbing = false;
  private lastReplayKind: ReplayPlaybackKind = 'none';
  private lastReplayDuration = 0;

  private readonly boostCircumference = 2 * Math.PI * 52;
  private lastGoalTeam = -1;
  private lastDisplayBoost = -1;
  private lastBoostOffset = '';
  private lastBoostModeKey = '';
  private lastLowBoost: boolean | null = null;
  private lastBoosting: boolean | null = null;
  private lastBallCam: boolean | null = null;
  private lastFlipClass = '';
  private lastFlipLabel = '';
  private lastFlipWidth = '';
  private lastSupersonic: boolean | null = null;
  private lastGamepad: boolean | null = null;
  private lastTelemetryAt = 0;
  private lastModePillAt = 0;
  private lastModePillText = '';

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
    this.cb = callbacks;
    this.render(callbacks);
  }

  private render(cb: HudCallbacks): void {
    const quickBtns = QUICK_CHAT_PHRASES.map(
      (phrase) => `<button class="qchat-btn" data-qchat="${escapeHtml(phrase)}">${escapeHtml(phrase)}</button>`
    ).join('');

    this.root.innerHTML = `
      <div class="supersonic-vignette" id="supersonic-vignette"></div>

      <div class="hud-top-bar">
        <div class="hud-brand" aria-label="Nitrokick">
          <svg class="nk-mark" viewBox="0 0 64 64" aria-hidden="true"><rect width="64" height="64" rx="14" /><path d="M13 48 23 16h8l7 18 6-18h8L42 48h-8l-7-18-6 18z" /></svg>
          <span class="hud-brand-name nk-wordmark" aria-hidden="true">Nitrokick</span>
        </div>

        <div class="match-scoreboard hidden" id="match-scoreboard" aria-label="Match scoreboard">
          <div class="sb-team blue" id="sb-blue">0</div>
          <div class="sb-center">
            <div class="sb-clock" id="sb-clock">5:00</div>
            <div class="sb-meta" id="sb-meta">1V1 · AZURE</div>
          </div>
          <div class="sb-team orange" id="sb-orange">0</div>
        </div>

        <div class="hud-quick-actions" aria-label="Menu, online and account">
          <div class="hud-menu" id="hud-menu">
            <button class="hud-chip hud-menu-btn" id="btn-fp-menu" type="button" aria-haspopup="menu" aria-expanded="false" aria-controls="hud-menu-list">
              <span class="hud-menu-burger" aria-hidden="true"><i></i><i></i><i></i></span> Menu<span class="nk-count hidden" id="menu-crates-count" aria-label="crates to open">0</span>
            </button>
            <div class="hud-menu-list hidden" id="hud-menu-list" role="menu" aria-label="Menu">
              <button class="hud-menu-item nk-launch" role="menuitem" id="btn-fp-play" type="button">
                <span class="nk-launch-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M8 5.5v13l10.5-6.5z" /></svg></span>
                <span class="nk-launch-text"><span class="nk-launch-name">Play</span><span class="nk-launch-desc">Matches vs bots and training packs</span></span>
                <kbd>P</kbd>
              </button>
              <button class="hud-menu-item nk-launch" role="menuitem" id="btn-fp-garage" type="button">
                <span class="nk-launch-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M5 15.5 6.6 10a2 2 0 0 1 1.9-1.4h7a2 2 0 0 1 1.9 1.4l1.6 5.5M4 15.5h16v3H4zM7 18.5v1.5M17 18.5v1.5" /></svg></span>
                <span class="nk-launch-text"><span class="nk-launch-name">Garage</span><span class="nk-launch-desc">Paint, boosts, wheels and goal horns</span></span>
                <kbd>G</kbd>
              </button>
              <button class="hud-menu-item nk-launch" role="menuitem" id="btn-fp-crates" type="button">
                <span class="nk-launch-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M9 3.5h6M10 3.5v2.2M14 3.5v2.2M8.5 8a3.5 3.5 0 0 1 7 0v11.5a1 1 0 0 1-1 1h-5a1 1 0 0 1-1-1zM8.5 12.5h7" /></svg></span>
                <span class="nk-launch-text"><span class="nk-launch-name">Crates</span><span class="nk-launch-desc" id="crates-launch-desc">Level 0 · win matches to earn crates</span></span>
                <span class="nk-count hidden" id="crates-launch-count">0</span>
              </button>
              <button class="hud-menu-item nk-launch" role="menuitem" id="btn-fp-settings" type="button">
                <span class="nk-launch-icon" aria-hidden="true"><svg viewBox="0 0 24 24"><path d="M4 7h10M18 7h2M4 17h2M10 17h10M14 4.5v5M6 14.5v5" /></svg></span>
                <span class="nk-launch-text"><span class="nk-launch-name">Settings</span><span class="nk-launch-desc">Free play, camera, controls and graphics</span></span>
                <kbd>Esc</kbd>
              </button>
              <div class="hud-menu-sep" role="separator"></div>
              <span class="hud-fp-group" id="hud-fp-group">
                <button class="hud-menu-item" role="menuitem" id="btn-fp-reset" type="button">Reset shot <kbd id="kbd-fp-reset">R</kbd></button>
                <button class="hud-menu-item" role="menuitem" id="btn-fp-debug" type="button">Show hitbox <kbd id="kbd-fp-debug">H</kbd></button>
                <button class="hud-menu-item" role="menuitem" id="btn-fp-replay" type="button">Replay theater</button>
                <button class="hud-menu-item" role="menuitem" id="btn-fp-photo" type="button">Photo mode <kbd>O</kbd></button>
              </span>
              <button class="hud-menu-item" role="menuitem" id="btn-fp-theme" type="button" title="Stadium atmosphere (click to cycle)">Stadium: Day</button>
              <button class="hud-menu-item" role="menuitem" id="btn-fp-bug" type="button">Report a bug</button>
            </div>
          </div>
          <button class="hud-chip hud-chip-online" id="btn-fp-online" type="button" title="Play online with friends or quick match">Online</button>
          <button class="hud-chip hud-account-btn" id="btn-fp-account" type="button" title="Account & beta rewards"><span class="hud-account-avatar" aria-hidden="true">?</span><span class="hud-account-name">Sign in</span><span class="hud-level" id="hud-level" title="Your level">0</span></button>
        </div>
      </div>

      <div class="mode-status-pill hidden" id="mode-status-pill"></div>

      <div class="telemetry-panel hidden" id="telemetry-panel">
        <div class="telemetry-header">120HZ TELEMETRY</div>
        <div class="telemetry-grid" id="telemetry-body"></div>
      </div>

      <div class="online-chat-widget hidden" id="online-chat-widget" aria-label="Online Match Chat">
        <div class="online-chat-feed" id="online-chat-feed"></div>
        <div class="online-quick-chat hidden" id="online-quick-chat">${quickBtns}</div>
        <div class="online-chat-input-row" id="online-chat-input-row">
          <input class="online-chat-input" id="online-chat-input" type="text" maxlength="120" placeholder="Press T to chat..." autocomplete="off" />
          <button class="chat-send-btn" id="btn-chat-quick" title="Toggle Quick Chat">QC</button>
          <button class="chat-send-btn primary" id="btn-chat-send">Send</button>
        </div>
      </div>

      <div class="countdown-overlay hidden" id="countdown-overlay">3</div>
      <div class="demo-feed hidden" id="demo-feed"></div>
      <div class="demo-respawn hidden" id="demo-respawn">DEMOLISHED · RESPAWNING...</div>

      <div class="goal-banner hidden" id="goal-banner">
        <div class="goal-title" id="goal-title">GOAL SCORED</div>
        <div class="goal-speed" id="goal-speed">0 KM/H</div>
      </div>

      <div class="goal-replay-banner hidden" id="goal-replay-banner">
        <div class="gr-left">
          <span class="gr-rec-dot"></span>
          <span class="gr-label">GOAL REPLAY</span>
          <span class="gr-sub" id="goal-replay-sub">DIRECTOR CAM</span>
        </div>
        <button class="gr-skip-btn" id="btn-skip-replay">Skip Replay <kbd>Space</kbd></button>
      </div>

      <div class="replay-theater-bar hidden" id="replay-theater-bar" aria-label="Replay Theater Controls">
        <div class="rep-top-row">
          <span class="rep-badge">REPLAY THEATER</span>
          <span class="rep-title" id="rep-title">Recent Gameplay</span>
          <span class="rep-time" id="rep-time">0:00.0 / 0:00.0</span>
        </div>
        <input type="range" class="rep-scrubber" id="rep-scrubber" min="0" max="1000" value="0" />
        <div class="rep-controls-row">
          <button class="rep-btn primary" id="btn-rep-play">Pause</button>
          <div class="rep-speed-group">
            <button class="rep-btn rep-speed" data-rep-speed="0.25">0.25×</button>
            <button class="rep-btn rep-speed" data-rep-speed="0.5">0.5×</button>
            <button class="rep-btn rep-speed active" data-rep-speed="1">1×</button>
            <button class="rep-btn rep-speed" data-rep-speed="2">2×</button>
          </div>
          <button class="rep-btn" id="btn-rep-cam">Cam: Director</button>
          <button class="rep-btn hidden" id="btn-rep-noclip" aria-pressed="false" title="Fly through walls (N)">Noclip <kbd>N</kbd></button>
          <span class="rep-free-hint hidden" id="rep-free-hint">Drag to look · WASD fly · E/Q up/down · Shift fast</span>
          <div class="rep-spacer"></div>
          <button class="rep-btn" id="btn-rep-save">Save</button>
          <button class="rep-btn" id="btn-rep-load">Load</button>
          <button class="rep-btn danger" id="btn-rep-exit">Exit <kbd>Esc</kbd></button>
        </div>
      </div>

      <div class="postmatch-overlay hidden" id="postmatch-overlay"></div>

      <div class="controls-toast" id="controls-toast">
        <div class="controls-toast-head">
          <span><strong>Controls</strong> Change them in Settings (Esc)</span>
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
            <defs>
              <!-- 10 boost sections: the ring is drawn through a dashed mask so it fills segment by segment -->
              <mask id="boost-seg-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="124" height="124">
                <circle cx="62" cy="62" r="52" fill="none" stroke="#fff" stroke-width="14"
                  stroke-dasharray="${(this.boostCircumference / 10 - 2.6).toFixed(2)} 2.6" />
              </mask>
            </defs>
            <g mask="url(#boost-seg-mask)">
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
            </g>
            <circle cx="62" cy="62" r="59.5" class="boost-ticks"
              stroke-dasharray="1.6 ${(2 * Math.PI * 59.5 / 10 - 1.6).toFixed(2)}" />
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
    this.themeBtnEl = this.root.querySelector('#btn-fp-theme')!;
    this.replayBtnEl = this.root.querySelector('#btn-fp-replay')!;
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
    this.modePillEl = this.root.querySelector('#mode-status-pill')!;

    this.scoreboardEl = this.root.querySelector('#match-scoreboard')!;
    this.sbBlueEl = this.root.querySelector('#sb-blue')!;
    this.sbOrangeEl = this.root.querySelector('#sb-orange')!;
    this.sbClockEl = this.root.querySelector('#sb-clock')!;
    this.sbMetaEl = this.root.querySelector('#sb-meta')!;
    this.countdownEl = this.root.querySelector('#countdown-overlay')!;
    this.demoFeedEl = this.root.querySelector('#demo-feed')!;
    this.demoRespawnEl = this.root.querySelector('#demo-respawn')!;
    this.postMatchEl = this.root.querySelector('#postmatch-overlay')!;

    this.chatWidgetEl = this.root.querySelector('#online-chat-widget')!;
    this.chatFeedEl = this.root.querySelector('#online-chat-feed')!;
    this.chatInputRowEl = this.root.querySelector('#online-chat-input-row')!;
    this.chatInputEl = this.root.querySelector('#online-chat-input')!;
    this.quickChatBarEl = this.root.querySelector('#online-quick-chat')!;

    this.goalReplayBannerEl = this.root.querySelector('#goal-replay-banner')!;
    this.goalReplaySubEl = this.root.querySelector('#goal-replay-sub')!;
    this.skipReplayBtnEl = this.root.querySelector('#btn-skip-replay')!;
    this.replayTheaterBarEl = this.root.querySelector('#replay-theater-bar')!;
    this.repPlayBtnEl = this.root.querySelector('#btn-rep-play')!;
    this.repScrubberEl = this.root.querySelector('#rep-scrubber')!;
    this.repTimeEl = this.root.querySelector('#rep-time')!;
    this.repCamBtnEl = this.root.querySelector('#btn-rep-cam')!;
    this.repNoclipBtnEl = this.root.querySelector('#btn-rep-noclip')!;
    this.repFreeHintEl = this.root.querySelector('#rep-free-hint')!;
    this.repNoclipBtnEl.addEventListener('click', () => cb.onReplayToggleNoclip());
    this.repTitleEl = this.root.querySelector('#rep-title')!;
    this.repSpeedBtns = this.root.querySelectorAll<HTMLButtonElement>('.rep-speed');

    this.bindMenu();
    this.root.querySelector('#btn-fp-reset')!.addEventListener('click', () => cb.onReset());
    this.root.querySelector('#btn-fp-debug')!.addEventListener('click', () => cb.onToggleDebug());
    this.replayBtnEl.addEventListener('click', () => cb.onOpenReplayTheater());
    this.root.querySelector('#btn-fp-photo')!.addEventListener('click', () => cb.onOpenPhotoMode());
    this.root.querySelector('#btn-fp-bug')!.addEventListener('click', () => cb.onReportBug());
    this.themeBtnEl.addEventListener('click', () => cb.onToggleTheme());
    this.onlineBtnEl.addEventListener('click', () => cb.onOpenOnline());
    this.root.querySelector('#btn-fp-garage')!.addEventListener('click', () => cb.onOpenGarage());
    this.root.querySelector('#btn-fp-play')!.addEventListener('click', () => cb.onOpenPlay());
    this.root.querySelector('#btn-fp-account')!.addEventListener('click', () => cb.onOpenAccount());
    this.root.querySelector('#btn-fp-crates')!.addEventListener('click', () => cb.onOpenCrates());
    this.root.querySelector('#btn-fp-settings')!.addEventListener('click', () => cb.onToggleDrawer());
    this.camBadgeEl.addEventListener('click', () => cb.onToggleBallCam());
    this.boostModeBtnEl.addEventListener('click', () => cb.onToggleInfiniteBoost());
    this.root.querySelector('#btn-close-toast')!.addEventListener('click', () => {
      this.controlsHintEl.classList.add('hidden');
    });

    // Online Chat event wiring
    const submitChat = () => {
      const txt = this.chatInputEl.value.trim();
      if (txt) {
        cb.onSendChat(txt, false);
        this.chatInputEl.value = '';
      }
      this.closeChatInput();
    };
    this.chatInputEl.addEventListener('focus', () => {
      this.chatInputOpen = true;
      this.chatInputRowEl.classList.add('active');
      this.quickChatBarEl.classList.remove('hidden');
      this.refreshChatFeedVisibility(performance.now());
      cb.onChatFocusChange(true);
    });
    this.chatInputEl.addEventListener('blur', () => {
      // Delay blur close slightly so clicking Send or a Quick Chat button finishes first
      window.setTimeout(() => {
        if (document.activeElement !== this.chatInputEl) {
          this.chatInputOpen = false;
          this.chatInputRowEl.classList.remove('active');
          this.quickChatBarEl.classList.add('hidden');
          cb.onChatFocusChange(false);
        }
      }, 140);
    });
    this.chatInputEl.addEventListener('keydown', (e) => {
      e.stopPropagation();
      if (e.key === 'Enter') {
        e.preventDefault();
        submitChat();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        this.closeChatInput();
      }
    });
    this.root.querySelector('#btn-chat-send')!.addEventListener('mousedown', (e) => {
      e.preventDefault();
      submitChat();
    });
    this.root.querySelector('#btn-chat-quick')!.addEventListener('mousedown', (e) => {
      e.preventDefault();
      this.quickChatBarEl.classList.toggle('hidden');
    });
    this.quickChatBarEl.addEventListener('mousedown', (e) => {
      const target = (e.target as HTMLElement | null)?.closest<HTMLButtonElement>('[data-qchat]');
      if (!target) return;
      e.preventDefault();
      const phrase = target.dataset.qchat;
      if (phrase) {
        cb.onSendChat(phrase, true);
        this.closeChatInput();
      }
    });

    // Replay Controls event wiring
    this.skipReplayBtnEl.addEventListener('click', () => cb.onSkipGoalReplay());
    this.repPlayBtnEl.addEventListener('click', () => cb.onReplayTogglePause());
    this.repScrubberEl.addEventListener('pointerdown', () => {
      this.isScrubbing = true;
    });
    this.repScrubberEl.addEventListener('pointerup', () => {
      this.isScrubbing = false;
    });
    this.repScrubberEl.addEventListener('input', () => {
      const frac = Number(this.repScrubberEl.value) / 1000;
      cb.onReplaySeek(frac * this.lastReplayDuration);
    });
    this.repSpeedBtns.forEach((btn) => {
      btn.addEventListener('click', () => {
        cb.onReplaySetSpeed(Number(btn.dataset.repSpeed || '1'));
      });
    });
    this.repCamBtnEl.addEventListener('click', () => cb.onReplayCycleCamera());
    this.root.querySelector('#btn-rep-save')!.addEventListener('click', () => cb.onReplaySave());
    this.root.querySelector('#btn-rep-load')!.addEventListener('click', () => cb.onReplayLoad());
    this.root.querySelector('#btn-rep-exit')!.addEventListener('click', () => cb.onReplayExit());

    // Delegate post-match buttons cleanly
    this.postMatchEl.addEventListener('click', (e) => {
      const target = e.target as HTMLElement | null;
      if (target?.id === 'btn-pm-rematch') cb.onRematch();
      else if (target?.id === 'btn-pm-lobby') cb.onReturnLobby();
      else if (target?.id === 'btn-pm-leave') cb.onLeaveOnline();
      else if ((e.target as HTMLElement | null)?.closest('#btn-pm-crates')) cb.onOpenCrates();
    });
  }

  /** The top-bar dropdown: opens on click, closes on a pick, an outside click or Escape. */
  private bindMenu(): void {
    const btn = this.root.querySelector<HTMLButtonElement>('#btn-fp-menu')!;
    const list = this.root.querySelector<HTMLElement>('#hud-menu-list')!;
    const items = () => [...list.querySelectorAll<HTMLButtonElement>('.hud-menu-item')].filter((b) => b.offsetParent !== null);
    const setOpen = (open: boolean, focusFirst = false) => {
      list.classList.toggle('hidden', !open);
      btn.setAttribute('aria-expanded', String(open));
      if (open && focusFirst) items()[0]?.focus();
    };
    btn.addEventListener('click', () => setOpen(list.classList.contains('hidden')));
    btn.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setOpen(true, true);
      }
    });
    list.addEventListener('click', (e) => {
      if ((e.target as HTMLElement).closest('.hud-menu-item')) setOpen(false);
    });
    list.addEventListener('keydown', (e) => {
      const all = items();
      const i = all.indexOf(document.activeElement as HTMLButtonElement);
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setOpen(false);
        btn.focus();
      } else if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = all.length;
        all[(i + (e.key === 'ArrowDown' ? 1 : -1) + n) % n]?.focus();
      }
    });
    document.addEventListener('pointerdown', (e) => {
      if (!list.classList.contains('hidden') && !(e.target as HTMLElement).closest('#hud-menu')) setOpen(false);
    });
  }

  private pmRewardHtml = '';

  /** XP / crate summary shown on the full-time card (main.ts fills it after a match) */
  setPostMatchReward(html: string): void {
    this.pmRewardHtml = html;
    const el = this.postMatchEl?.querySelector<HTMLElement>('#pm-reward');
    if (el) el.innerHTML = html;
  }

  /** Level badge on the account button, crate counts on the menu */
  setProgress(level: number, crates: number): void {
    const lv = this.root.querySelector<HTMLElement>('#hud-level');
    if (lv) lv.textContent = String(level);
    const desc = this.root.querySelector<HTMLElement>('#crates-launch-desc');
    if (desc) desc.textContent = crates ? `Level ${level} · ${crates} to open` : `Level ${level} · win matches to earn crates`;
    for (const id of ['#crates-launch-count', '#menu-crates-count']) {
      const el = this.root.querySelector<HTMLElement>(id);
      if (!el) continue;
      el.textContent = String(crates);
      el.classList.toggle('hidden', crates === 0);
    }
  }

  setAccountLabel(label: string, isBeta: boolean): void {
    const el = this.root.querySelector<HTMLButtonElement>('#btn-fp-account');
    if (!el) return;
    const signedIn = label !== 'Sign in';
    el.querySelector('.hud-account-name')!.textContent = label;
    el.querySelector('.hud-account-avatar')!.textContent = signedIn ? (label.trim()[0] ?? '?').toUpperCase() : '?';
    el.classList.toggle('signed-in', signedIn);
    el.title = signedIn ? `Signed in as ${label} · account & beta rewards` : 'Sign in · account & beta rewards';
    el.classList.toggle('hud-chip-beta', isBeta);
  }

  /** Floating "+12" / "+100" boost pickup indicator near the boost meter. */
  showBoostPickup(amount: number): void {
    const el = document.createElement('div');
    el.className = `boost-popup ${amount >= 100 ? 'big' : ''}`;
    el.textContent = `+${Math.round(amount)}`;
    this.root.appendChild(el);
    window.setTimeout(() => el.remove(), 950);
  }

  syncThemeButton(theme: MapLightingTheme): void {
    this.themeBtnEl.textContent = `Stadium: ${theme === 'day' ? 'Day' : theme === 'neon' ? 'Neon' : theme === 'snow' ? 'Snow' : 'Night'}`;
    this.themeBtnEl.title = `Stadium Atmosphere: ${theme === 'day' ? 'Daytime' : theme === 'neon' ? 'Neon City' : theme === 'snow' ? 'Snowfall' : 'Nighttime'} (click to cycle)`;
  }

  isChatInputFocused(): boolean {
    return this.chatInputOpen || document.activeElement === this.chatInputEl;
  }

  openChatInput(): void {
    if (this.chatWidgetEl.classList.contains('hidden')) return;
    this.chatInputOpen = true;
    this.chatInputRowEl.classList.add('active');
    this.quickChatBarEl.classList.remove('hidden');
    this.chatInputEl.focus();
    this.cb.onChatFocusChange(true);
  }

  closeChatInput(): void {
    this.chatInputOpen = false;
    this.chatInputRowEl.classList.remove('active');
    this.quickChatBarEl.classList.add('hidden');
    if (document.activeElement === this.chatInputEl) {
      this.chatInputEl.blur();
    }
    this.cb.onChatFocusChange(false);
  }

  clearChat(): void {
    this.chatLines.length = 0;
    this.chatFeedEl.innerHTML = '';
    this.closeChatInput();
  }

  pushChatMessage(msg: ChatMessagePayload): void {
    const now = performance.now();
    this.chatLines.push({ msg, receivedAt: now });
    if (this.chatLines.length > 9) {
      this.chatLines.shift();
    }
    this.renderChatFeed(now);
  }

  private renderChatFeed(nowMs: number): void {
    this.chatFeedEl.innerHTML = this.chatLines
      .map((entry) => {
        const m = entry.msg;
        const ageSec = (nowMs - entry.receivedAt) / 1000;
        const faded = !this.chatInputOpen && ageSec > 10;
        const teamCls = m.senderTeam === 0 ? 'blue' : m.senderTeam === 1 ? 'orange' : 'sys';
        const qCls = m.isQuick ? ' quick' : '';
        return `
          <div class="chat-line ${teamCls}${qCls}${faded ? ' faded' : ''}">
            <span class="chat-sender">${escapeHtml(m.senderName)}:</span>
            <span class="chat-text">${escapeHtml(m.text)}</span>
          </div>
        `;
      })
      .join('');
    this.chatFeedEl.scrollTop = this.chatFeedEl.scrollHeight;
  }

  private refreshChatFeedVisibility(nowMs: number): void {
    if (this.chatLines.length === 0) return;
    const children = this.chatFeedEl.children;
    for (let i = 0; i < this.chatLines.length && i < children.length; i++) {
      const ageSec = (nowMs - this.chatLines[i].receivedAt) / 1000;
      const faded = !this.chatInputOpen && ageSec > 10;
      children[i].classList.toggle('faded', faded);
    }
  }

  updateReplayUI(ctx: HudReplayContext): void {
    this.lastReplayDuration = Math.max(0.01, ctx.durationSec);
    if (ctx.kind !== this.lastReplayKind) {
      this.lastReplayKind = ctx.kind;
      this.goalReplayBannerEl.classList.toggle('hidden', ctx.kind !== 'goal_instant');
      this.replayTheaterBarEl.classList.toggle('hidden', ctx.kind !== 'theater');
      if (ctx.kind !== 'none') {
        this.controlsHintEl.classList.add('hidden');
      }
    }

    if (ctx.kind === 'goal_instant') {
      const m = ctx.meta;
      const subParts: string[] = [];
      if (m?.scorerName) subParts.push(`SCORED BY ${m.scorerName.toUpperCase()}`);
      if (m && m.speedKmh > 0) subParts.push(`${Math.round(m.speedKmh)} KM/H`);
      subParts.push(
        ctx.cameraMode === 'director'
          ? 'DIRECTOR CAM'
          : ctx.cameraMode === 'ball_cam'
            ? 'BALL CAM'
            : ctx.cameraMode === 'free'
              ? `FREE CAM${ctx.noclip ? ' · NOCLIP' : ''}`
              : 'CAR CAM'
      );
      this.goalReplaySubEl.textContent = subParts.join(' · ');

      const skipKeys = this.lastGamepad ? `<kbd>Space</kbd> / <kbd>A</kbd>` : `<kbd>Space</kbd>`;
      if (ctx.skipNeeded && ctx.skipNeeded > 1) {
        this.skipReplayBtnEl.innerHTML = `Skip Replay (${ctx.skipCount ?? 0}/${ctx.skipNeeded}) ${skipKeys}`;
      } else {
        this.skipReplayBtnEl.innerHTML = `Skip Replay ${skipKeys}`;
      }
    } else if (ctx.kind === 'theater') {
      this.repTitleEl.textContent = ctx.meta?.title || 'Replay Theater';
      this.repPlayBtnEl.textContent = ctx.paused ? 'Play' : 'Pause';
      this.repTimeEl.textContent = `${formatReplayTime(ctx.currentTimeSec)} / ${formatReplayTime(ctx.durationSec)}`;
      if (!this.isScrubbing) {
        const frac = Math.max(0, Math.min(1, ctx.currentTimeSec / Math.max(0.01, ctx.durationSec)));
        this.repScrubberEl.value = String(Math.round(frac * 1000));
      }
      this.repSpeedBtns.forEach((btn) => {
        const spd = Number(btn.dataset.repSpeed || '1');
        btn.classList.toggle('active', Math.abs(spd - ctx.speed) < 0.01);
      });
      this.repCamBtnEl.textContent =
        ctx.cameraMode === 'director'
          ? 'Cam: Director'
          : ctx.cameraMode === 'ball_cam'
            ? 'Cam: Ball'
            : ctx.cameraMode === 'free'
              ? `Cam: Free${ctx.noclip ? ' · noclip' : ''}`
              : 'Cam: Car';
      this.repFreeHintEl.classList.toggle('hidden', ctx.cameraMode !== 'free');
      this.repNoclipBtnEl.classList.toggle('hidden', ctx.cameraMode !== 'free');
      this.repNoclipBtnEl.classList.toggle('active', !!ctx.noclip);
      this.repNoclipBtnEl.setAttribute('aria-pressed', String(!!ctx.noclip));
    }
  }

  private squashedByBoss = false;

  showDemoEvent(ev: DemoEventPayload, nowMs = performance.now(), byBoss = false, victimIsMe = false): void {
    if (byBoss && victimIsMe) {
      this.demoFeedEl.textContent = 'Ruofan squashed you!';
    } else if (byBoss) {
      this.demoFeedEl.textContent = `💥 Ruofan squashed ${ev.victimName}!`;
    } else {
      this.demoFeedEl.textContent = `💥 ${ev.attackerName.toUpperCase()} DEMOLISHED ${ev.victimName.toUpperCase()}!`;
    }
    this.demoFeedEl.classList.toggle('boss-squash', byBoss);
    if (victimIsMe) this.squashedByBoss = byBoss;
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
      (room.phase === 'countdown' ||
        room.phase === 'playing' ||
        room.phase === 'goal_scored' ||
        room.phase === 'goal_replay' ||
        room.phase === 'post_match');

    if (isOnline !== this.lastOnlineActive || inMatch !== this.lastInMatch) {
      this.lastOnlineActive = isOnline;
      this.lastInMatch = inMatch;
      this.fpActionsWrapEl.classList.toggle('hidden', inMatch);
      this.boostModeBtnEl.classList.toggle('hidden', inMatch);
      this.scoreboardEl.classList.toggle('hidden', !inMatch);
      this.chatWidgetEl.classList.toggle('hidden', !isOnline);
      this.onlineBtnEl.classList.toggle('connected', isOnline);
      this.onlineBtnEl.textContent = isOnline && room ? `Online · ${room.roomCode}` : 'Online';
    }

    if (isOnline && nowMs - this.lastChatFadeAt > 500) {
      this.lastChatFadeAt = nowMs;
      this.refreshChatFeedVisibility(nowMs);
    }

    // Mode Telemetry Pill (Heatseeker homing speed / Dropshot charge stage & tile counter)
    if (state.gameMode !== 'heatseeker' && state.gameMode !== 'dropshot') {
      if (this.lastModePillText !== '') {
        this.lastModePillText = '';
        this.modePillEl.classList.add('hidden');
      }
    } else if (nowMs - this.lastModePillAt >= 90) {
      this.lastModePillAt = nowMs;
      let pillText = '';
      let cls = 'mode-status-pill';
      if (state.gameMode === 'heatseeker') {
        const kmh = Math.round(
          (state.hsTargetSpeed > 0
            ? state.hsTargetSpeed
            : Math.hypot(state.ballVelRL[0], state.ballVelRL[1], state.ballVelRL[2])) * RL_CONST.UU_TO_KMH
        );
        const dirText =
          state.hsTargetDir > 0
            ? '→ ORANGE NET'
            : state.hsTargetDir < 0
              ? '→ BLUE NET'
              : 'KICKOFF SERVE';
        pillText = `HEATSEEKER · ${kmh} KM/H ${dirText}`;
        cls += ' mode-hs';
      } else {
        let blueIntact = 0;
        let orangeIntact = 0;
        for (let i = 0; i < 70; i++) {
          if (state.dropshotTiles[i] < 2) blueIntact++;
          if (state.dropshotTiles[70 + i] < 2) orangeIntact++;
        }
        const stageText =
          state.dsChargeLevel >= 3
            ? 'ULTRA (19 TILES)'
            : state.dsChargeLevel === 2
              ? 'CHARGED (7 TILES)'
              : 'STAGE 1 (1 TILE)';
        const teamText =
          state.dsTargetDir > 0 ? 'BLUE BALL' : state.dsTargetDir < 0 ? 'ORANGE BALL' : 'NEUTRAL';
        pillText = `DROPSHOT · ${teamText} · ${stageText} · TILES B:${blueIntact} / O:${orangeIntact}`;
        cls += state.dsTargetDir > 0 ? ' mode-ds-blue' : state.dsTargetDir < 0 ? ' mode-ds-orange' : ' mode-ds';
      }
      if (inMatch) cls += ' below-sb';
      if (pillText !== this.lastModePillText || this.modePillEl.className !== cls) {
        this.lastModePillText = pillText;
        this.modePillEl.className = cls;
        this.modePillEl.textContent = pillText;
      }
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
      const pingStr = match.isHost && room.transport !== 'ws' ? 'HOST' : `${match.pingMs}ms`;
      const modeTag = room.gameMode && room.gameMode !== 'soccar' ? `${room.gameMode.toUpperCase()} · ` : '';
      const metaStr = `${modeTag}${room.format.toUpperCase()} · ${room.roomCode} · ${pingStr}`;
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
      if (state.isDemoed && room.phase !== 'goal_replay') {
        this.demoRespawnEl.textContent = this.squashedByBoss
          ? `Ruofan squashed you! · RESPAWNING IN ${state.demoRespawnTimer.toFixed(1)}s`
          : `DEMOLISHED · RESPAWNING IN ${state.demoRespawnTimer.toFixed(1)}s`;
        this.demoRespawnEl.classList.remove('hidden');
      } else {
        this.demoRespawnEl.classList.add('hidden');
      }

      // Post-match overlay
      if (room.phase === 'post_match') {
        const pmKey = JSON.stringify([
          room.blueScore,
          room.orangeScore,
          room.winnerTeam,
          match.isHost,
          room.players.map((p) => [p.id, p.name, p.level ?? null, p.galaxyName ? 1 : 0, p.tags ?? [], p.score ?? 0, p.goals]),
        ]);
        if (pmKey !== this.lastPostMatchKey) {
          this.lastPostMatchKey = pmKey;
          const title =
            room.winnerTeam === 0
              ? 'BLUE TEAM WINS!'
              : room.winnerTeam === 1
              ? 'ORANGE TEAM WINS!'
              : 'MATCH COMPLETE';
          const ranked = [...room.players].sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
          const mvpPool = room.winnerTeam === -1 ? ranked : ranked.filter((p) => p.team === room.winnerTeam);
          const mvp = mvpPool[0];
          const hasStats = room.players.some((p) => p.score !== undefined);
          const rows = hasStats
            ? `<table class="stats-table">
                <thead><tr><th class="tsb-rank-col">Rank</th><th>Player</th><th>Score</th><th>Goals</th><th>Shots</th><th>Saves</th><th>Demos</th><th>Touches</th></tr></thead>
                <tbody>${ranked
                  .map(
                    (p) => `<tr class="${p.team === 0 ? 'blue' : 'orange'}"><td class="tsb-rank-cell">${renderRankBadgeHtml(p)}</td><td class="stats-player-cell">${renderPlayerNameHtml(p.name, { galaxy: !!p.galaxyName, tags: p.tags, compactTags: true })}${p === mvp ? ' <span class="pm-mvp-star" title="MVP">★</span>' : ''}</td><td>${p.score ?? 0}</td><td>${p.goals}</td><td>${p.shots ?? 0}</td><td>${p.saves ?? 0}</td><td>${p.demos}</td><td>${p.touches ?? 0}</td></tr>`
                  )
                  .join('')}</tbody>
              </table>`
            : room.players
                .map(
                  (p) => `
              <div class="pm-row ${p.team === 0 ? 'blue' : 'orange'}">
                <span class="pm-row-player">${renderRankBadgeHtml(p)} ${renderPlayerNameHtml(p.name, { galaxy: !!p.galaxyName, tags: p.tags, compactTags: true })}</span>
                <span>${p.team === 0 ? 'BLUE' : 'ORANGE'}</span>
                <span>${p.goals} G</span>
                <span>${p.demos} DEMO</span>
              </div>
            `
                )
                .join('');
          const mvpCard =
            hasStats && mvp
              ? `<div class="mvp-card"><div class="mvp-kicker">MVP</div><div class="mvp-name">${renderPlayerNameHtml(mvp.name, { galaxy: !!mvp.galaxyName, tags: mvp.tags, compactTags: true })}</div><div class="mvp-line">${mvp.score ?? 0} pts · ${mvp.goals} goals · ${mvp.saves ?? 0} saves</div></div>`
              : '';
          this.postMatchEl.innerHTML = `
            <div class="pm-card">
              <div class="pm-kicker">${room.overtime ? 'OVERTIME FINAL' : 'FULL TIME'}</div>
              <h2 class="pm-title ${room.winnerTeam === 0 ? 'blue' : 'orange'}">${title}</h2>
              <div class="pm-score">
                <span class="blue">${room.blueScore}</span>
                <span class="sep">-</span>
                <span class="orange">${room.orangeScore}</span>
              </div>
              ${mvpCard}
              <div class="pm-reward" id="pm-reward">${this.pmRewardHtml}</div>
              <div class="pm-table">${rows}</div>
              <div class="pm-actions">
                ${match.isHost ? '<button class="online-btn primary" id="btn-pm-rematch">Rematch</button>' : '<span class="wait-note">Waiting for Host rematch...</span>'}
                ${match.isHost ? '<button class="online-btn secondary" id="btn-pm-lobby">Lobby</button>' : ''}
                <button class="online-btn danger" id="btn-pm-leave">Free Play</button>
              </div>
            </div>
          `;
          this.postMatchEl.classList.remove('hidden');
          syncGalaxyNames(this.postMatchEl);
        }
      } else if (this.lastPostMatchKey !== '') {
        this.lastPostMatchKey = '';
        this.postMatchEl.classList.add('hidden');
        notifyGalaxyVisibility();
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
        notifyGalaxyVisibility();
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
    const effectiveInf = state.infiniteBoost || state.gameMode === 'heatseeker';
    const boostModeKey = `${state.gameMode}:${effectiveInf ? 1 : 0}:${state.infiniteBoost ? 1 : 0}`;
    if (boostModeKey !== this.lastBoostModeKey) {
      this.lastBoostModeKey = boostModeKey;
      this.boostInfEl.textContent =
        state.gameMode === 'heatseeker'
          ? '∞ HEATSEEKER'
          : state.gameMode === 'dropshot' && !state.infiniteBoost
            ? 'AUTO +10/S'
            : effectiveInf
              ? '∞ FREE PLAY'
              : 'CONSUMED';
      this.boostModeBtnEl.textContent =
        state.gameMode === 'heatseeker'
          ? 'BOOST: ∞ (HS)'
          : effectiveInf
            ? 'BOOST: ∞'
            : state.gameMode === 'dropshot'
              ? 'BOOST: AUTO +10/S'
              : 'BOOST: CONSUMED';
      this.boostModeBtnEl.classList.toggle('consumed', !effectiveInf);
      this.boostModeBtnEl.title =
        state.gameMode === 'heatseeker'
          ? 'Heatseeker always uses infinite boost'
          : effectiveInf
            ? 'Infinite boost ON — click to enable boost consumption'
            : state.gameMode === 'dropshot'
              ? 'Dropshot auto-recharges +10/s — click for infinite Free Play boost'
              : 'Boost consumed at 33.3/s (collect pads to refill) — click for infinite boost';
    }
    const isLow = !effectiveInf && boostClamped < 20;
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

    // 4. Goal banner (suppress duplicate big banner during active replay playback)
    const bannerGoalTeam = this.lastReplayKind !== 'none' ? -1 : state.goalScoredTeam;
    if (bannerGoalTeam !== this.lastGoalTeam) {
      this.lastGoalTeam = bannerGoalTeam;
      if (bannerGoalTeam === -1) {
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
          const targetWord = state.gameMode === 'dropshot' ? 'FLOOR' : 'NET';
          this.goalTitleEl.textContent =
            bannerGoalTeam === 1 ? `ORANGE ${targetWord} SCORED!` : `BLUE ${targetWord} SCORED!`;
          this.goalBannerEl.classList.toggle('orange', bannerGoalTeam === 1);
          this.goalBannerEl.classList.toggle('blue', bannerGoalTeam === 0);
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
        <div class="t-row"><span>Mode</span><b>${state.gameMode.toUpperCase()}</b></div>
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
