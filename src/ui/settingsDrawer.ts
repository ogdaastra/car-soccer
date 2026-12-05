import {
  CAR_BODIES,
  GAME_MODE_LIST,
  GameModeId,
  MapLightingTheme,
  PHYSICS_SPEC_ROWS,
} from '../physics/constants';
import type { CameraSettings } from '../render/cameraController';
import type { InputSettings, CaptureCallbacks } from '../input/inputManager';
import {
  ACTION_DEFS,
  ActionCategory,
  ActionId,
  BindPresetId,
  BindSlotName,
  InputToken,
  KeybindMap,
  applyBindPreset,
  cloneKeybinds,
  createDefaultKeybinds,
  findSharedBindings,
  formatInputToken,
} from '../input/keybinds';

import type { GraphicsDetail, TimeOfDay } from '../render/graphicsSettings';
import type { TouchSettings } from '../input/touchControls';

export type GraphicsQuality = 'performance' | 'balanced' | 'high' | 'custom';

export interface LabState {
  carBodyIndex: number;
  carPaintIndex: number;
  graphicsQuality: GraphicsQuality;
  graphicsDetail: GraphicsDetail;
  mapTheme: MapLightingTheme;
  timeOfDay: TimeOfDay;
  gameMode: GameModeId;
  autoGoalReplay: boolean;
  infiniteBoost: boolean;
  timeScale: number;
  debugHitbox: boolean;
  debugArenaWireframe: boolean;
  showTelemetry: boolean;
  soundEnabled: boolean;
  lockToWindow: boolean;
  camera: CameraSettings;
  input: InputSettings;
  keybinds: KeybindMap;
}

export interface DrawerCallbacks {
  onSelectBody: (idx: number) => void;
  /** Dominus and Fennec are Contraband crate drops; locked bodies can't be picked */
  isBodyUnlocked?: (idx: number) => boolean;
  onSelectPaint: (idx: number) => void;
  onQualityChange: (quality: GraphicsQuality) => void;
  onGraphicsDetailChange: (detail: GraphicsDetail) => void;
  onMapThemeChange: (theme: MapLightingTheme) => void;
  onTimeOfDayChange: (tod: TimeOfDay) => void;
  onGameModeChange: (mode: GameModeId) => void;
  onAutoGoalReplayChange: (val: boolean) => void;
  onOpenReplayTheater: () => void;
  onLoadReplayFile: () => void;
  onInfiniteBoostChange: (val: boolean) => void;
  onTimeScaleChange: (scale: number) => void;
  onDebugHitboxChange: (val: boolean) => void;
  onDebugArenaChange: (val: boolean) => void;
  onTelemetryChange: (val: boolean) => void;
  onSoundChange: (val: boolean) => void;
  onLockToWindowChange: (val: boolean) => void;
  onCameraChange: (cam: CameraSettings) => void;
  onInputChange: (inp: InputSettings) => void;
  onKeybindsChange: (kb: KeybindMap) => void;
  onStartCapture: (cb: CaptureCallbacks) => void;
  getTouchSettings?: () => TouchSettings | null;
  onTouchSettingsChange?: (s: TouchSettings) => void;
  onCancelCapture: () => void;
  getGamepadStyle: () => 'xbox' | 'ps';
  onKickoffPreset: (preset: number) => void;
  onFreeplayAction: (actionId: number) => void;
  onClose: () => void;
}

interface CapturingTarget {
  actionId: ActionId;
  slot: BindSlotName;
}

export class SettingsDrawer {
  private root: HTMLElement;
  private state: LabState;
  private cb: DrawerCallbacks;
  private activeTab: 'practice' | 'camera' | 'controls' | 'physics' = 'practice';
  private capturing: CapturingTarget | null = null;
  public isOpen = false;

  constructor(root: HTMLElement, initialState: LabState, callbacks: DrawerCallbacks) {
    this.root = root;
    this.state = initialState;
    this.cb = callbacks;
    this.render();
  }

  toggle(): boolean {
    this.setOpen(!this.isOpen);
    return this.isOpen;
  }

  setOpen(open: boolean): void {
    if (!open && this.capturing) {
      this.capturing = null;
      this.cb.onCancelCapture();
    }
    this.isOpen = open;
    this.root.querySelector('#lab-backdrop')?.classList.toggle('open', this.isOpen);
    if (open) this.renderTab();
  }

  syncDebugToggle(val: boolean): void {
    this.state.debugHitbox = val;
    const el = this.root.querySelector<HTMLInputElement>('#chk-debug-hitbox');
    if (el) el.checked = val;
  }

  syncInfiniteBoost(val: boolean): void {
    this.state.infiniteBoost = val;
    const el = this.root.querySelector<HTMLInputElement>('#chk-consume-boost');
    if (el) el.checked = !val;
  }

  syncMapTheme(theme: MapLightingTheme): void {
    this.state.mapTheme = theme;
    if (theme === 'night') this.state.timeOfDay = 'night';
    else if (theme === 'day' && this.state.timeOfDay === 'night') this.state.timeOfDay = 'day';
    if (this.isOpen && this.activeTab === 'practice') this.renderTab();
  }

  syncGraphics(quality: GraphicsQuality, detail: GraphicsDetail): void {
    this.state.graphicsQuality = quality;
    this.state.graphicsDetail = { ...detail };
    if (this.isOpen && this.activeTab === 'practice') this.renderTab();
  }

  syncTimeOfDay(tod: TimeOfDay): void {
    this.state.timeOfDay = tod;
    if (this.isOpen && this.activeTab === 'practice') this.renderTab();
  }

  /** Redraw the body picker (the current body or which cars are unlocked changed) */
  syncBody(idx: number): void {
    this.state.carBodyIndex = idx;
    if (this.isOpen && this.activeTab === 'practice') this.renderTab();
  }

  syncGameMode(mode: GameModeId): void {
    this.state.gameMode = mode;
    if (this.isOpen && this.activeTab === 'practice') this.renderTab();
  }

  private render(): void {
    this.root.innerHTML = `
      <div class="lab-backdrop" id="lab-backdrop">
        <aside class="lab-drawer" role="dialog" aria-labelledby="lab-title">
          <header class="lab-header">
            <div>
              <h2 class="lab-title" id="lab-title">Settings</h2>
              <p class="lab-sub">Free play, camera, controls and graphics</p>
            </div>
            <button class="lab-close-btn" id="btn-lab-close">Resume <kbd>Esc</kbd></button>
          </header>

          <nav class="lab-tabs" role="tablist">
            <button class="lab-tab active" data-tab="practice">Free play</button>
            <button class="lab-tab" data-tab="camera">Camera</button>
            <button class="lab-tab" data-tab="controls">Controls</button>
            <button class="lab-tab" data-tab="physics">Physics</button>
          </nav>

          <div class="lab-content" id="lab-content"></div>
        </aside>
      </div>
    `;

    const backdrop = this.root.querySelector('#lab-backdrop')!;
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop && !this.capturing) this.cb.onClose();
    });
    this.root.querySelector('#btn-lab-close')!.addEventListener('click', () => {
      if (this.capturing) {
        this.capturing = null;
        this.cb.onCancelCapture();
      }
      this.cb.onClose();
    });

    this.root.querySelectorAll<HTMLButtonElement>('.lab-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        if (this.capturing) {
          this.capturing = null;
          this.cb.onCancelCapture();
        }
        this.activeTab = btn.dataset.tab as typeof this.activeTab;
        this.root.querySelectorAll('.lab-tab').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.renderTab();
      });
    });

    this.renderTab();
  }

  private renderTab(): void {
    const container = this.root.querySelector('#lab-content')!;
    if (this.activeTab === 'practice') {
      this.renderPracticeTab(container);
    } else if (this.activeTab === 'camera') {
      this.renderCameraTab(container);
    } else if (this.activeTab === 'controls') {
      this.renderControlsTab(container);
    } else {
      this.renderPhysicsSpecTab(container);
    }
  }

  private renderPracticeTab(el: Element): void {
    const modeBtns = GAME_MODE_LIST.map(
      (m) =>
        `<button class="seg-btn ${this.state.gameMode === m.id ? 'active' : ''}" data-game-mode="${m.id}">${m.name}</button>`
    ).join('');
    const activeModeMeta = GAME_MODE_LIST.find((m) => m.id === this.state.gameMode) ?? GAME_MODE_LIST[0];

    const bodyCards = CAR_BODIES.map((b) => {
      const locked = this.cb.isBodyUnlocked ? !this.cb.isBodyUnlocked(b.id) : false;
      return `
        <button class="body-card ${b.id === this.state.carBodyIndex ? 'selected' : ''} ${locked ? 'is-locked' : ''}" data-body="${b.id}" ${locked ? 'aria-disabled="true" title="Contraband car: drops from Nitro crates"' : ''}>
          <div class="body-card-top">
            <strong>${b.name}${locked ? ' <span class="body-card-lock">Contraband · locked</span>' : ''}</strong>
            <span>${b.hitboxSize[0].toFixed(1)} × ${b.hitboxSize[1].toFixed(1)} × ${b.hitboxSize[2].toFixed(1)} UU</span>
          </div>
          <div class="body-card-sub">${b.tagline}</div>
        </button>
      `;
    }).join('');

    const speeds = [1.0, 0.75, 0.5, 0.25];
    const speedBtns = speeds
      .map(
        (s) =>
          `<button class="seg-btn ${Math.abs(this.state.timeScale - s) < 0.01 ? 'active' : ''}" data-scale="${s}">${Math.round(s * 100)}%</button>`
      )
      .join('');

    const qualities: Array<{ id: GraphicsQuality; label: string }> = [
      { id: 'performance', label: 'Fast (Max FPS)' },
      { id: 'balanced', label: 'Balanced' },
      { id: 'high', label: 'High + Shadows' },
    ];
    const qualityBtns = qualities
      .map(
        (q) =>
          `<button class="seg-btn ${this.state.graphicsQuality === q.id ? 'active' : ''}" data-quality="${q.id}">${q.label}</button>`
      )
      .join('');
    const gd = this.state.graphicsDetail;
    const detailRow = (key: keyof GraphicsDetail, label: string, opts: Array<[string, string]>) =>
      `<div class="gfx-row"><span>${label}</span><div class="seg-group">${opts
        .map(([v, l]) => `<button class="seg-btn ${gd[key] === v ? 'active' : ''}" data-gfx="${key}" data-gfx-value="${v}">${l}</button>`)
        .join('')}</div></div>`;
    const fxOpts: Array<[string, string]> = [['off', 'Off'], ['low', 'Low'], ['high', 'High']];
    const detailRows = [
      detailRow('rays', 'Light rays', fxOpts),
      detailRow('bloom', 'Bloom', fxOpts),
      detailRow('reflections', 'Reflections', fxOpts),
      detailRow('shadows', 'Shadows', fxOpts),
      detailRow('textures', 'Texture quality', [['low', 'Low'], ['medium', 'Medium'], ['high', 'High']]),
    ].join('');
    const isDfh = this.state.mapTheme === 'day' || this.state.mapTheme === 'night';
    const tods: Array<[TimeOfDay, string]> = [['dawn', 'Dawn'], ['day', 'Midday'], ['sunset', 'Sunset'], ['night', 'Night']];
    const todBtns = tods
      .map(([t, l]) => `<button class="seg-btn ${this.state.timeOfDay === t ? 'active' : ''}" data-tod="${t}">${l}</button>`)
      .join('');



    el.innerHTML = `
      <section class="lab-section">
        <h3>Game mode</h3>
        <div class="seg-group" style="margin-bottom: 6px;">${modeBtns}</div>
        <div class="mode-desc-note">${activeModeMeta.tagline}</div>
      </section>

      <section class="lab-section">
        <h3>Map &amp; time of day</h3>
        <div class="seg-group">
          <button class="seg-btn ${isDfh ? 'active' : ''}" data-map-pick="dfh">DFH Stadium</button>
          <button class="seg-btn ${this.state.mapTheme === 'neon' ? 'active' : ''}" data-map-pick="neon">Neon City</button>
          <button class="seg-btn ${this.state.mapTheme === 'snow' ? 'active' : ''}" data-map-pick="snow">Snowfall</button>
        </div>
        <div class="seg-group" style="margin-top: 6px;">${todBtns}</div>
      </section>

      <section class="lab-section">
        <h3>Replays</h3>
        <div class="preset-grid" style="margin-bottom: 8px;">
          <button class="preset-btn accent" id="btn-open-replay">Open Replay Theater</button>
          <button class="preset-btn" id="btn-load-replay">Load .rlreplay File</button>
        </div>
        <label class="toggle-row">
          <span>Auto Instant Goal Replays</span>
          <input type="checkbox" id="chk-auto-replay" ${this.state.autoGoalReplay ? 'checked' : ''} />
        </label>
      </section>

      <section class="lab-section">
        <h3>Car body &amp; hitbox</h3>
        <div class="body-grid">${bodyCards}</div>
      </section>

      <section class="lab-section">
        <h3>Paint</h3>
        <p class="lab-note">Paint colours (18 of them), finishes, decals and more are in the <strong>Garage</strong> (press <kbd>G</kbd>).</p>
      </section>

      <section class="lab-section">
        <h3>Graphics quality</h3>
        <div class="seg-group">${qualityBtns}</div>
        <div class="gfx-detail">${detailRows}</div>
      </section>

      <section class="lab-section">
        <h3>Simulation speed</h3>
        <div class="seg-group">${speedBtns}</div>
      </section>

      <section class="lab-section">
        <h3>Practice &amp; diagnostics</h3>
        <label class="toggle-row">
          <span>Consume Boost (33.3/s · Collect Boost Pads)</span>
          <input type="checkbox" id="chk-consume-boost" ${!this.state.infiniteBoost ? 'checked' : ''} />
        </label>
        <label class="toggle-row">
          <span>Exact Hitbox &amp; 4-Wheel Raycast Overlay (<kbd>H</kbd>)</span>
          <input type="checkbox" id="chk-debug-hitbox" ${this.state.debugHitbox ? 'checked' : ''} />
        </label>
        <label class="toggle-row">
          <span>Arena Collision Mesh Wireframe</span>
          <input type="checkbox" id="chk-debug-arena" ${this.state.debugArenaWireframe ? 'checked' : ''} />
        </label>
        <label class="toggle-row">
          <span>Live 120Hz Physics Telemetry HUD</span>
          <input type="checkbox" id="chk-telemetry" ${this.state.showTelemetry ? 'checked' : ''} />
        </label>
        <label class="toggle-row">
          <span>Synthesized Physics Audio Cues</span>
          <input type="checkbox" id="chk-sound" ${this.state.soundEnabled ? 'checked' : ''} />
        </label>
        <label class="toggle-row" title="Clicking into the game goes fullscreen and captures every key (Chrome/Edge), so Ctrl+W, Ctrl+T etc. can't close the tab. Hold Esc to leave fullscreen. Other browsers ask before closing.">
          <span>Lock Game to Window (blocks Ctrl+W)</span>
          <input type="checkbox" id="chk-lock-window" ${this.state.lockToWindow ? 'checked' : ''} />
        </label>
      </section>

      <section class="lab-section">
        <h3>Kickoff &amp; drill spawns</h3>
        <div class="preset-grid">
          <button class="preset-btn" data-kickoff="5">Midfield Practice</button>
          <button class="preset-btn" data-kickoff="0">Far Center (Musty Speedflip)</button>
          <button class="preset-btn" data-kickoff="1">Back Left Kickoff</button>
          <button class="preset-btn" data-kickoff="2">Back Right Kickoff</button>
          <button class="preset-btn" data-kickoff="3">Diagonal Left</button>
          <button class="preset-btn" data-kickoff="4">Diagonal Right</button>
          <button class="preset-btn accent" data-fp="5">Wall-to-Air Dribble</button>
          <button class="preset-btn accent" data-fp="6">Aerial Redirect Pass</button>
        </div>
      </section>
    `;

    el.querySelectorAll<HTMLButtonElement>('[data-game-mode]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const mode = btn.dataset.gameMode as GameModeId;
        this.state.gameMode = mode;
        this.cb.onGameModeChange(mode);
        this.renderTab();
      });
    });

    el.querySelectorAll<HTMLButtonElement>('[data-map-pick]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const pick = btn.dataset.mapPick;
        const theme: MapLightingTheme = pick === 'dfh' ? (this.state.timeOfDay === 'night' ? 'night' : 'day') : (pick as MapLightingTheme);
        this.state.mapTheme = theme;
        this.cb.onMapThemeChange(theme);
        this.renderTab();
      });
    });

    el.querySelectorAll<HTMLButtonElement>('[data-tod]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tod = btn.dataset.tod as TimeOfDay;
        this.state.timeOfDay = tod;
        this.cb.onTimeOfDayChange(tod);
        this.renderTab();
      });
    });

    el.querySelectorAll<HTMLButtonElement>('[data-gfx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.dataset.gfx as keyof GraphicsDetail;
        this.state.graphicsDetail = { ...this.state.graphicsDetail, [key]: btn.dataset.gfxValue };
        this.state.graphicsQuality = 'custom';
        this.cb.onGraphicsDetailChange(this.state.graphicsDetail);
        this.renderTab();
      });
    });

    el.querySelector('#btn-open-replay')!.addEventListener('click', () => {
      this.cb.onClose();
      this.cb.onOpenReplayTheater();
    });
    el.querySelector('#btn-load-replay')!.addEventListener('click', () => {
      this.cb.onLoadReplayFile();
    });
    el.querySelector<HTMLInputElement>('#chk-auto-replay')!.addEventListener('change', (e) => {
      this.state.autoGoalReplay = (e.target as HTMLInputElement).checked;
      this.cb.onAutoGoalReplayChange(this.state.autoGoalReplay);
    });

    el.querySelectorAll<HTMLButtonElement>('.body-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.body);
        if (this.cb.isBodyUnlocked && !this.cb.isBodyUnlocked(idx)) {
          btn.classList.remove('is-denied');
          void btn.offsetWidth;
          btn.classList.add('is-denied');
          return;
        }
        this.state.carBodyIndex = idx;
        this.cb.onSelectBody(idx);
        this.renderTab();
      });
    });

    el.querySelectorAll<HTMLButtonElement>('.paint-pill').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.paint);
        this.state.carPaintIndex = idx;
        this.cb.onSelectPaint(idx);
        this.renderTab();
      });
    });

    el.querySelectorAll<HTMLButtonElement>('[data-quality]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const q = btn.dataset.quality as GraphicsQuality;
        this.state.graphicsQuality = q;
        this.cb.onQualityChange(q);
        this.renderTab();
      });
    });

    el.querySelectorAll<HTMLButtonElement>('[data-scale]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const scale = Number(btn.dataset.scale);
        this.state.timeScale = scale;
        this.cb.onTimeScaleChange(scale);
        this.renderTab();
      });
    });

    el.querySelector<HTMLInputElement>('#chk-consume-boost')!.addEventListener('change', (e) => {
      const consume = (e.target as HTMLInputElement).checked;
      this.state.infiniteBoost = !consume;
      this.cb.onInfiniteBoostChange(this.state.infiniteBoost);
    });
    el.querySelector<HTMLInputElement>('#chk-debug-hitbox')!.addEventListener('change', (e) => {
      this.state.debugHitbox = (e.target as HTMLInputElement).checked;
      this.cb.onDebugHitboxChange(this.state.debugHitbox);
    });
    el.querySelector<HTMLInputElement>('#chk-debug-arena')!.addEventListener('change', (e) => {
      this.state.debugArenaWireframe = (e.target as HTMLInputElement).checked;
      this.cb.onDebugArenaChange(this.state.debugArenaWireframe);
    });
    el.querySelector<HTMLInputElement>('#chk-telemetry')!.addEventListener('change', (e) => {
      this.state.showTelemetry = (e.target as HTMLInputElement).checked;
      this.cb.onTelemetryChange(this.state.showTelemetry);
    });
    el.querySelector<HTMLInputElement>('#chk-sound')!.addEventListener('change', (e) => {
      this.state.soundEnabled = (e.target as HTMLInputElement).checked;
      this.cb.onSoundChange(this.state.soundEnabled);
    });
    el.querySelector<HTMLInputElement>('#chk-lock-window')!.addEventListener('change', (e) => {
      this.state.lockToWindow = (e.target as HTMLInputElement).checked;
      this.cb.onLockToWindowChange(this.state.lockToWindow);
    });

    el.querySelectorAll<HTMLButtonElement>('[data-kickoff]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.cb.onKickoffPreset(Number(btn.dataset.kickoff));
        this.cb.onClose();
      });
    });
    el.querySelectorAll<HTMLButtonElement>('[data-fp]').forEach((btn) => {
      btn.addEventListener('click', () => {
        this.cb.onFreeplayAction(Number(btn.dataset.fp));
        this.cb.onClose();
      });
    });
  }

  private renderCameraTab(el: Element): void {
    const c = this.state.camera;
    el.innerHTML = `
      <section class="lab-section">
        <h3>Camera presets</h3>
        <div class="seg-group">
          <button class="seg-btn" id="cam-preset-pro">RLCS Pro (110/270)</button>
          <button class="seg-btn" id="cam-preset-wide">Wide (110/300)</button>
          <button class="seg-btn" id="cam-preset-dribble">Dribble (108/250)</button>
          <button class="seg-btn" id="cam-preset-rl">Classic (90/270)</button>
        </div>
      </section>

      <section class="lab-section">
        <h3>Camera parameters</h3>
        ${this.sliderHtml('cam-fov', 'Field of View (H-FOV)', c.fov, 60, 110, 1, '°')}
        ${this.sliderHtml('cam-dist', 'Distance', c.distance, 100, 400, 10, ' UU')}
        ${this.sliderHtml('cam-height', 'Height', c.height, 40, 200, 10, ' UU')}
        ${this.sliderHtml('cam-angle', 'Angle', c.angleDeg, -15, 0, 1, '°')}
        ${this.sliderHtml('cam-stiff', 'Stiffness', c.stiffness, 0, 1, 0.05, '')}
        ${this.sliderHtml('cam-swivel', 'Swivel Speed', c.swivelSpeed, 1, 10, 0.1, '')}
        ${this.sliderHtml('cam-trans', 'Transition Speed (2.0 = Instant)', c.transitionSpeed, 1, 2, 0.1, '×')}
      </section>

      <section class="lab-section">
        <h3>Ball cam &amp; behaviour</h3>
        <div class="seg-group" style="margin-bottom: 12px;">
          <button class="seg-btn ${c.ballCamMode === 'toggle' ? 'active' : ''}" id="cam-mode-toggle">Ball Cam: Toggle</button>
          <button class="seg-btn ${c.ballCamMode === 'hold' ? 'active' : ''}" id="cam-mode-hold">Ball Cam: Hold</button>
        </div>
        <label class="toggle-row">
          <span>Camera Shake (Goal Explosion &amp; Impacts)</span>
          <input type="checkbox" id="chk-cam-shake" ${c.cameraShake ? 'checked' : ''} />
        </label>
        <label class="toggle-row">
          <span>Invert Swivel Pitch</span>
          <input type="checkbox" id="chk-invert-swivel" ${c.invertSwivel ? 'checked' : ''} />
        </label>
      </section>
    `;

    const applyCam = () => this.cb.onCameraChange({ ...this.state.camera });

    el.querySelector('#cam-preset-pro')!.addEventListener('click', () => {
      this.state.camera = { ...this.state.camera, fov: 110, distance: 270, height: 100, angleDeg: -4, stiffness: 0.45, swivelSpeed: 4.5, transitionSpeed: 1.5 };
      applyCam();
      this.renderTab();
    });
    el.querySelector('#cam-preset-wide')!.addEventListener('click', () => {
      this.state.camera = { ...this.state.camera, fov: 110, distance: 300, height: 110, angleDeg: -5, stiffness: 0.5, swivelSpeed: 5.0, transitionSpeed: 1.6 };
      applyCam();
      this.renderTab();
    });
    el.querySelector('#cam-preset-dribble')!.addEventListener('click', () => {
      this.state.camera = { ...this.state.camera, fov: 108, distance: 250, height: 90, angleDeg: -3, stiffness: 0.7, swivelSpeed: 4.0, transitionSpeed: 1.4 };
      applyCam();
      this.renderTab();
    });
    el.querySelector('#cam-preset-rl')!.addEventListener('click', () => {
      this.state.camera = { ...this.state.camera, fov: 90, distance: 270, height: 110, angleDeg: -3, stiffness: 0.0, swivelSpeed: 2.5, transitionSpeed: 1.0 };
      applyCam();
      this.renderTab();
    });

    el.querySelector('#cam-mode-toggle')!.addEventListener('click', () => {
      this.state.camera.ballCamMode = 'toggle';
      applyCam();
      this.renderTab();
    });
    el.querySelector('#cam-mode-hold')!.addEventListener('click', () => {
      this.state.camera.ballCamMode = 'hold';
      applyCam();
      this.renderTab();
    });
    el.querySelector<HTMLInputElement>('#chk-cam-shake')!.addEventListener('change', (e) => {
      this.state.camera.cameraShake = (e.target as HTMLInputElement).checked;
      applyCam();
    });
    el.querySelector<HTMLInputElement>('#chk-invert-swivel')!.addEventListener('change', (e) => {
      this.state.camera.invertSwivel = (e.target as HTMLInputElement).checked;
      applyCam();
    });

    this.bindSlider(el, 'cam-fov', '°', (v) => { this.state.camera.fov = v; applyCam(); });
    this.bindSlider(el, 'cam-dist', ' UU', (v) => { this.state.camera.distance = v; applyCam(); });
    this.bindSlider(el, 'cam-height', ' UU', (v) => { this.state.camera.height = v; applyCam(); });
    this.bindSlider(el, 'cam-angle', '°', (v) => { this.state.camera.angleDeg = v; applyCam(); });
    this.bindSlider(el, 'cam-stiff', '', (v) => { this.state.camera.stiffness = v; applyCam(); });
    this.bindSlider(el, 'cam-swivel', '', (v) => { this.state.camera.swivelSpeed = v; applyCam(); });
    this.bindSlider(el, 'cam-trans', '×', (v) => { this.state.camera.transitionSpeed = v; applyCam(); });
  }

  private renderControlsTab(el: Element): void {
    const inp = this.state.input;
    const kb = this.state.keybinds;
    const gpStyle = this.cb.getGamepadStyle();

    const categories: ActionCategory[] = ['Driving', 'Core', 'Aerial', 'Camera', 'Free Play', 'Debug'];

    const renderSlotBtn = (actionId: ActionId, slot: BindSlotName, token: InputToken | null) => {
      const isCap = this.capturing?.actionId === actionId && this.capturing?.slot === slot;
      const shared = token ? findSharedBindings(kb, actionId, token) : [];
      const hasConflict = shared.some((s) => s.kind === 'conflict');
      const hasCompat = !hasConflict && shared.length > 0;
      const badgeTitle = shared.map((s) => `${s.kind === 'conflict' ? 'Conflicts' : 'Shared'} with ${s.otherLabel}`).join(' · ');

      if (isCap) {
        return `
          <div class="bind-slot-wrap capturing">
            <span class="bind-btn capturing-pill">Press input…</span>
            <button class="bind-clear" data-capture-cancel="true" title="Cancel (Esc)">Esc</button>
          </div>
        `;
      }
      const label = formatInputToken(token, gpStyle);
      const cls = [
        'bind-btn',
        token ? 'bound' : 'unbound',
        hasConflict ? 'has-conflict' : hasCompat ? 'has-shared' : '',
      ].filter(Boolean).join(' ');

      return `
        <div class="bind-slot-wrap">
          <button class="${cls}" data-rebind-action="${actionId}" data-rebind-slot="${slot}" title="${badgeTitle || 'Click to rebind'}">
            <span>${label}</span>
            ${hasConflict ? '<i class="bind-dot conflict" aria-label="Conflict"></i>' : hasCompat ? '<i class="bind-dot shared" aria-label="Shared"></i>' : ''}
          </button>
          ${token ? `<button class="bind-clear" data-clear-action="${actionId}" data-clear-slot="${slot}" title="Unbind">×</button>` : ''}
        </div>
      `;
    };

    const categoriesHtml = categories.map((cat) => {
      const rows = ACTION_DEFS.filter((d) => d.category === cat)
        .map((def) => {
          const slots = kb[def.id];
          return `
            <div class="bind-row">
              <div class="bind-label">${def.label}</div>
              <div class="bind-slots">
                ${renderSlotBtn(def.id, 'kbmPrimary', slots.kbmPrimary)}
                ${renderSlotBtn(def.id, 'kbmSecondary', slots.kbmSecondary)}
                ${renderSlotBtn(def.id, 'gpPrimary', slots.gpPrimary)}
              </div>
            </div>
          `;
        })
        .join('');
      return `
        <div class="bind-cat">
          <div class="bind-cat-head">
            <span>${cat}</span>
            <span class="bind-col-hdrs"><span>KBM 1</span><span>KBM 2</span><span>PAD</span></span>
          </div>
          ${rows}
        </div>
      `;
    }).join('');

    const ts = this.cb.getTouchSettings?.() ?? null;
    const touchHtml = ts
      ? `
      <section class="lab-section">
        <h3>Touch controls</h3>
        <p class="lab-note" style="margin-bottom: 10px;">Stick on the left, Jump, Boost, Drift and Ball cam on the right. Auto shows them whenever you play with touch.</p>
        <div class="seg-group" role="group" aria-label="Show touch controls" style="margin-bottom: 10px;">
          <button class="seg-btn ${ts.mode === 'auto' ? 'active' : ''}" data-touch-mode="auto">Auto</button>
          <button class="seg-btn ${ts.mode === 'on' ? 'active' : ''}" data-touch-mode="on">Always on</button>
          <button class="seg-btn ${ts.mode === 'off' ? 'active' : ''}" data-touch-mode="off">Off</button>
        </div>
        <div class="seg-group" role="group" aria-label="Touch driving" style="margin-bottom: 12px;">
          <button class="seg-btn ${ts.drive === 'hold' ? 'active' : ''}" data-touch-drive="hold">Hold stick to drive</button>
          <button class="seg-btn ${ts.drive === 'stick' ? 'active' : ''}" data-touch-drive="stick">Push up to drive</button>
        </div>
        ${this.sliderHtml('touch-size', 'Button size', Math.round(ts.size * 100), 80, 130, 5, '%')}
      </section>`
      : '';

    el.innerHTML = `${touchHtml}
      <section class="lab-section">
        <h3>Keybind presets</h3>
        <div class="preset-grid" style="margin-bottom: 10px;">
          <button class="preset-btn" data-bind-preset="hybrid">Lab Default (KBM+Mouse)</button>
          <button class="preset-btn" data-bind-preset="classic_kbm">Classic KBM (LMB/RMB)</button>
          <button class="preset-btn" data-bind-preset="keyboard_only">Keyboard-Only (Space/J)</button>
          <button class="preset-btn" data-bind-preset="modern_kbm">Modern KBM (Shift/Space)</button>
          <button class="preset-btn" data-bind-preset="pro_gamepad">Pro Pad (RB Boost / LB Roll)</button>
          <button class="preset-btn danger" id="btn-reset-binds">Reset All Defaults</button>
        </div>
        <div class="bind-legend">
          <span>Click any slot to bind Key, Mouse (LMB/MMB/RMB/M4/M5), or Gamepad Button/Axis. <kbd>Esc</kbd> cancels.</span>
          <span class="bind-legend-pills">
            <span><i class="bind-dot shared"></i> Shared (Ground+Air)</span>
            <span><i class="bind-dot conflict"></i> Overlap Warning</span>
          </span>
        </div>
      </section>

      <section class="lab-section">
        <h3>Key bindings (saved automatically)</h3>
        <div class="binds-table">${categoriesHtml}</div>
      </section>

      <section class="lab-section">
        <h3>Sensitivity &amp; deadzones</h3>
        <div class="seg-group" style="margin-bottom: 14px;">
          <button class="seg-btn ${inp.deadzoneShape === 'cross' ? 'active' : ''}" id="dz-cross">Cross Deadzone (Default)</button>
          <button class="seg-btn ${inp.deadzoneShape === 'circle' ? 'active' : ''}" id="dz-circle">Circle Deadzone</button>
        </div>
        ${this.sliderHtml('inp-dz', 'Controller Deadzone', inp.controllerDeadzone, 0.0, 0.75, 0.01, '')}
        ${this.sliderHtml('inp-dodge-dz', 'Dodge Deadzone (Raw Stick)', inp.dodgeDeadzone, 0.1, 1.0, 0.05, '')}
        ${this.sliderHtml('inp-steer-sens', 'Steering Sensitivity', inp.steerSensitivity, 1.0, 10.0, 0.1, '×')}
        ${this.sliderHtml('inp-air-sens', 'Aerial Sensitivity', inp.aerialSensitivity, 1.0, 10.0, 0.1, '×')}
        <label class="toggle-row" style="margin-top:10px;">
          <span>Mouse Button Bindings Enabled</span>
          <input type="checkbox" id="chk-mouse-btn" ${inp.mouseButtonsEnabled ? 'checked' : ''} />
        </label>
        <label class="toggle-row">
          <span>KBM Air Pitch Safety (default, smoother speedflips)</span>
          <input type="checkbox" id="chk-air-pitch-safety" ${inp.airPitchSafety ? 'checked' : ''} />
        </label>
      </section>
    `;

    const applyInp = () => this.cb.onInputChange({ ...this.state.input });
    const applyKb = () => this.cb.onKeybindsChange(cloneKeybinds(this.state.keybinds));

    el.querySelectorAll<HTMLButtonElement>('[data-bind-preset]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const preset = btn.dataset.bindPreset as BindPresetId;
        this.state.keybinds = applyBindPreset(this.state.keybinds, preset);
        applyKb();
        this.renderTab();
      });
    });

    el.querySelector('#btn-reset-binds')!.addEventListener('click', () => {
      this.state.keybinds = createDefaultKeybinds();
      applyKb();
      this.renderTab();
    });

    el.querySelectorAll<HTMLButtonElement>('[data-rebind-action]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const actionId = btn.dataset.rebindAction as ActionId;
        const slot = btn.dataset.rebindSlot as BindSlotName;
        this.capturing = { actionId, slot };
        this.renderTab();
        this.cb.onStartCapture({
          onCaptured: (token) => {
            this.state.keybinds[actionId][slot] = token;
            this.capturing = null;
            applyKb();
            this.renderTab();
          },
          onCancelled: () => {
            this.capturing = null;
            this.renderTab();
          },
        });
      });
    });

    el.querySelectorAll<HTMLButtonElement>('[data-clear-action]').forEach((btn) => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        const actionId = btn.dataset.clearAction as ActionId;
        const slot = btn.dataset.clearSlot as BindSlotName;
        this.state.keybinds[actionId][slot] = null;
        applyKb();
        this.renderTab();
      });
    });

    el.querySelector('#dz-cross')!.addEventListener('click', () => {
      this.state.input.deadzoneShape = 'cross';
      applyInp();
      this.renderTab();
    });
    el.querySelector('#dz-circle')!.addEventListener('click', () => {
      this.state.input.deadzoneShape = 'circle';
      applyInp();
      this.renderTab();
    });
    el.querySelector<HTMLInputElement>('#chk-mouse-btn')!.addEventListener('change', (e) => {
      this.state.input.mouseButtonsEnabled = (e.target as HTMLInputElement).checked;
      applyInp();
    });
    el.querySelector<HTMLInputElement>('#chk-air-pitch-safety')!.addEventListener('change', (e) => {
      this.state.input.airPitchSafety = (e.target as HTMLInputElement).checked;
      applyInp();
    });

    if (ts) {
      const applyTouch = (patch: Partial<TouchSettings>) => {
        const cur = this.cb.getTouchSettings?.();
        if (cur) this.cb.onTouchSettingsChange?.({ ...cur, ...patch });
      };
      el.querySelectorAll<HTMLButtonElement>('[data-touch-mode]').forEach((b) =>
        b.addEventListener('click', () => { applyTouch({ mode: b.dataset.touchMode as TouchSettings['mode'] }); this.renderTab(); })
      );
      el.querySelectorAll<HTMLButtonElement>('[data-touch-drive]').forEach((b) =>
        b.addEventListener('click', () => { applyTouch({ drive: b.dataset.touchDrive as TouchSettings['drive'] }); this.renderTab(); })
      );
      this.bindSlider(el, 'touch-size', '%', (v) => applyTouch({ size: v / 100 }));
    }

    this.bindSlider(el, 'inp-dz', '', (v) => { this.state.input.controllerDeadzone = v; applyInp(); });
    this.bindSlider(el, 'inp-dodge-dz', '', (v) => { this.state.input.dodgeDeadzone = v; applyInp(); });
    this.bindSlider(el, 'inp-steer-sens', '×', (v) => { this.state.input.steerSensitivity = v; applyInp(); });
    this.bindSlider(el, 'inp-air-sens', '×', (v) => { this.state.input.aerialSensitivity = v; applyInp(); });
  }

  private renderPhysicsSpecTab(el: Element): void {
    const rows = PHYSICS_SPEC_ROWS.map(
      (r) => `
        <div class="spec-row">
          <div class="spec-head">
            <span class="spec-param">${r.param}</span>
            <span class="spec-val">${r.value}</span>
          </div>
          <div class="spec-note">${r.note}</div>
        </div>
      `
    ).join('');

    el.innerHTML = `
      <section class="lab-section">
        <h3>Physics parameters (120 Hz)</h3>
        <p class="spec-intro">
          Every physics tick runs inside Bullet 3.24 + RocketSim compiled to WebAssembly with real-game replay parity:
          ground-boost auto-throttle override, exact speedflip diagonal torque &amp; 0.041s pitch-only flip cancel,
          pre-sensitivity raw dodge deadzone, KBM Air Pitch Safety, rolling ball rigid-body orientation, Ball.Explode
          post-goal 3.0s ScoreSlomoCurve, ExplosionComponent_X 10000 UU/s knockback &amp; spin wave, and UE3 Ball Cam / Car Cam math.
        </p>
        <div class="spec-list">${rows}</div>
      </section>
    `;
  }

  private sliderHtml(
    id: string,
    label: string,
    val: number,
    min: number,
    max: number,
    step: number,
    unit: string
  ): string {
    const fmt = step < 1 ? val.toFixed(2) : String(Math.round(val));
    return `
      <div class="slider-row">
        <div class="slider-meta">
          <label for="${id}">${label}</label>
          <span id="${id}-val">${fmt}${unit}</span>
        </div>
        <input type="range" id="${id}" min="${min}" max="${max}" step="${step}" value="${val}" />
      </div>
    `;
  }

  private bindSlider(
    el: Element,
    id: string,
    unit: string,
    onChange: (v: number) => void
  ): void {
    const input = el.querySelector<HTMLInputElement>(`#${id}`)!;
    const out = el.querySelector<HTMLElement>(`#${id}-val`)!;
    const step = Number(input.step);
    input.addEventListener('input', () => {
      const v = Number(input.value);
      out.textContent = `${step < 1 ? v.toFixed(2) : Math.round(v)}${unit}`;
      onChange(v);
    });
  }
}
