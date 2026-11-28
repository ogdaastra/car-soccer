import { CAR_BODIES, CAR_PAINT_PRESETS, PHYSICS_SPEC_ROWS } from '../physics/constants';
import type { CameraSettings } from '../render/cameraController';
import type { InputSettings } from '../input/inputManager';

export type GraphicsQuality = 'performance' | 'balanced' | 'high';

export interface LabState {
  carBodyIndex: number;
  carPaintIndex: number;
  graphicsQuality: GraphicsQuality;
  infiniteBoost: boolean;
  timeScale: number;
  debugHitbox: boolean;
  debugArenaWireframe: boolean;
  showTelemetry: boolean;
  soundEnabled: boolean;
  camera: CameraSettings;
  input: InputSettings;
}

export interface DrawerCallbacks {
  onSelectBody: (idx: number) => void;
  onSelectPaint: (idx: number) => void;
  onQualityChange: (quality: GraphicsQuality) => void;
  onInfiniteBoostChange: (val: boolean) => void;
  onTimeScaleChange: (scale: number) => void;
  onDebugHitboxChange: (val: boolean) => void;
  onDebugArenaChange: (val: boolean) => void;
  onTelemetryChange: (val: boolean) => void;
  onSoundChange: (val: boolean) => void;
  onCameraChange: (cam: CameraSettings) => void;
  onInputChange: (inp: InputSettings) => void;
  onKickoffPreset: (preset: number) => void;
  onFreeplayAction: (actionId: number) => void;
  onClose: () => void;
}

export class SettingsDrawer {
  private root: HTMLElement;
  private state: LabState;
  private cb: DrawerCallbacks;
  private activeTab: 'practice' | 'camera' | 'controls' | 'physics' = 'practice';
  public isOpen = false;

  constructor(root: HTMLElement, initialState: LabState, callbacks: DrawerCallbacks) {
    this.root = root;
    this.state = initialState;
    this.cb = callbacks;
    this.render();
  }

  toggle(): boolean {
    this.isOpen = !this.isOpen;
    this.root.querySelector('#lab-backdrop')?.classList.toggle('open', this.isOpen);
    return this.isOpen;
  }

  setOpen(open: boolean): void {
    this.isOpen = open;
    this.root.querySelector('#lab-backdrop')?.classList.toggle('open', this.isOpen);
  }

  syncDebugToggle(val: boolean): void {
    this.state.debugHitbox = val;
    const el = this.root.querySelector<HTMLInputElement>('#chk-debug-hitbox');
    if (el) el.checked = val;
  }

  private render(): void {
    this.root.innerHTML = `
      <div class="lab-backdrop" id="lab-backdrop">
        <aside class="lab-drawer" role="dialog" aria-label="Physics Lab and Settings">
          <header class="lab-header">
            <div>
              <div class="lab-kicker">EXACT 120HZ BULLET 3.24 ENGINE</div>
              <h2 class="lab-title">PHYSICS LAB</h2>
            </div>
            <button class="lab-close-btn" id="btn-lab-close">Resume <kbd>Esc</kbd></button>
          </header>

          <nav class="lab-tabs" role="tablist">
            <button class="lab-tab active" data-tab="practice">Practice &amp; Car</button>
            <button class="lab-tab" data-tab="camera">Camera</button>
            <button class="lab-tab" data-tab="controls">Controls</button>
            <button class="lab-tab" data-tab="physics">Exact Spec</button>
          </nav>

          <div class="lab-content" id="lab-content"></div>
        </aside>
      </div>
    `;

    const backdrop = this.root.querySelector('#lab-backdrop')!;
    backdrop.addEventListener('click', (e) => {
      if (e.target === backdrop) this.cb.onClose();
    });
    this.root.querySelector('#btn-lab-close')!.addEventListener('click', () => this.cb.onClose());

    this.root.querySelectorAll<HTMLButtonElement>('.lab-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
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
    const bodyCards = CAR_BODIES.map(
      (b) => `
        <button class="body-card ${b.id === this.state.carBodyIndex ? 'selected' : ''}" data-body="${b.id}">
          <div class="body-card-top">
            <strong>${b.name}</strong>
            <span>${b.hitboxSize[0].toFixed(1)} × ${b.hitboxSize[1].toFixed(1)} × ${b.hitboxSize[2].toFixed(1)} UU</span>
          </div>
          <div class="body-card-sub">${b.tagline}</div>
        </button>
      `
    ).join('');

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

    const paintSwatches = CAR_PAINT_PRESETS.map(
      (p) => `
        <button class="paint-pill ${p.id === this.state.carPaintIndex ? 'selected' : ''}" data-paint="${p.id}" title="${p.name}">
          <span class="paint-dot" style="background:${p.swatch}"></span>
          <span>${p.name}</span>
        </button>
      `
    ).join('');

    el.innerHTML = `
      <section class="lab-section">
        <h3>Official Rocket League Hitbox</h3>
        <div class="body-grid">${bodyCards}</div>
      </section>

      <section class="lab-section">
        <h3>Clearcoat Paint Finish</h3>
        <div class="paint-grid">${paintSwatches}</div>
      </section>

      <section class="lab-section">
        <h3>Graphics Quality</h3>
        <div class="seg-group">${qualityBtns}</div>
      </section>

      <section class="lab-section">
        <h3>Simulation Speed (120Hz Physics Preserved)</h3>
        <div class="seg-group">${speedBtns}</div>
      </section>

      <section class="lab-section">
        <h3>Practice &amp; Diagnostics</h3>
        <label class="toggle-row">
          <span>Infinite Boost (Free Play Standard)</span>
          <input type="checkbox" id="chk-inf-boost" ${this.state.infiniteBoost ? 'checked' : ''} />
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
      </section>

      <section class="lab-section">
        <h3>Kickoff &amp; Drill Spawns</h3>
        <div class="preset-grid">
          <button class="preset-btn" data-kickoff="5">Midfield Practice</button>
          <button class="preset-btn" data-kickoff="0">Far Center Kickoff</button>
          <button class="preset-btn" data-kickoff="1">Back Left Kickoff</button>
          <button class="preset-btn" data-kickoff="2">Back Right Kickoff</button>
          <button class="preset-btn" data-kickoff="3">Diagonal Left</button>
          <button class="preset-btn" data-kickoff="4">Diagonal Right</button>
          <button class="preset-btn accent" data-fp="5">Wall-to-Air Dribble</button>
          <button class="preset-btn accent" data-fp="6">Aerial Redirect Pass</button>
        </div>
      </section>
    `;

    el.querySelectorAll<HTMLButtonElement>('.body-card').forEach((btn) => {
      btn.addEventListener('click', () => {
        const idx = Number(btn.dataset.body);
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

    el.querySelector<HTMLInputElement>('#chk-inf-boost')!.addEventListener('change', (e) => {
      this.state.infiniteBoost = (e.target as HTMLInputElement).checked;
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
        <h3>Camera Presets</h3>
        <div class="seg-group">
          <button class="seg-btn" id="cam-preset-pro">RLCS Pro (110/270)</button>
          <button class="seg-btn" id="cam-preset-wide">Wide Aerial (110/300)</button>
          <button class="seg-btn" id="cam-preset-dribble">Close Dribble (108/250)</button>
        </div>
      </section>

      <section class="lab-section">
        <h3>Rocket League Camera Parameters</h3>
        ${this.sliderHtml('cam-fov', 'Field of View (H-FOV)', c.fov, 90, 110, 1, '°')}
        ${this.sliderHtml('cam-dist', 'Distance', c.distance, 200, 400, 10, ' UU')}
        ${this.sliderHtml('cam-height', 'Height', c.height, 70, 150, 5, ' UU')}
        ${this.sliderHtml('cam-angle', 'Angle', c.angleDeg, -10, 0, 1, '°')}
        ${this.sliderHtml('cam-stiff', 'Stiffness', c.stiffness, 0, 1, 0.05, '')}
        ${this.sliderHtml('cam-trans', 'Transition Speed', c.transitionSpeed, 1, 2, 0.1, '×')}
      </section>
    `;

    const applyCam = () => this.cb.onCameraChange({ ...this.state.camera });

    el.querySelector('#cam-preset-pro')!.addEventListener('click', () => {
      this.state.camera = { fov: 110, distance: 270, height: 100, angleDeg: -4, stiffness: 0.45, transitionSpeed: 1.5 };
      applyCam();
      this.renderTab();
    });
    el.querySelector('#cam-preset-wide')!.addEventListener('click', () => {
      this.state.camera = { fov: 110, distance: 300, height: 110, angleDeg: -5, stiffness: 0.5, transitionSpeed: 1.6 };
      applyCam();
      this.renderTab();
    });
    el.querySelector('#cam-preset-dribble')!.addEventListener('click', () => {
      this.state.camera = { fov: 108, distance: 250, height: 95, angleDeg: -3, stiffness: 0.7, transitionSpeed: 1.4 };
      applyCam();
      this.renderTab();
    });

    this.bindSlider(el, 'cam-fov', '°', (v) => { this.state.camera.fov = v; applyCam(); });
    this.bindSlider(el, 'cam-dist', ' UU', (v) => { this.state.camera.distance = v; applyCam(); });
    this.bindSlider(el, 'cam-height', ' UU', (v) => { this.state.camera.height = v; applyCam(); });
    this.bindSlider(el, 'cam-angle', '°', (v) => { this.state.camera.angleDeg = v; applyCam(); });
    this.bindSlider(el, 'cam-stiff', '', (v) => { this.state.camera.stiffness = v; applyCam(); });
    this.bindSlider(el, 'cam-trans', '×', (v) => { this.state.camera.transitionSpeed = v; applyCam(); });
  }

  private renderControlsTab(el: Element): void {
    const inp = this.state.input;
    el.innerHTML = `
      <section class="lab-section">
        <h3>Controller / Deadzone Tuning</h3>
        <div class="seg-group" style="margin-bottom: 14px;">
          <button class="seg-btn ${inp.deadzoneShape === 'cross' ? 'active' : ''}" id="dz-cross">Cross Deadzone (RL Default)</button>
          <button class="seg-btn ${inp.deadzoneShape === 'circle' ? 'active' : ''}" id="dz-circle">Circle Deadzone</button>
        </div>
        ${this.sliderHtml('inp-dz', 'Controller Deadzone', inp.controllerDeadzone, 0.02, 0.3, 0.01, '')}
        ${this.sliderHtml('inp-dodge-dz', 'Dodge Deadzone', inp.dodgeDeadzone, 0.2, 0.9, 0.05, '')}
        ${this.sliderHtml('inp-steer-sens', 'Steering Sensitivity', inp.steerSensitivity, 1.0, 3.0, 0.1, '×')}
        ${this.sliderHtml('inp-air-sens', 'Aerial Sensitivity', inp.aerialSensitivity, 1.0, 3.0, 0.1, '×')}
        <label class="toggle-row" style="margin-top:10px;">
          <span>Mouse Buttons (LMB Boost / RMB Jump)</span>
          <input type="checkbox" id="chk-mouse-btn" ${inp.mouseButtonsEnabled ? 'checked' : ''} />
        </label>
      </section>

      <section class="lab-section">
        <h3>Keyboard &amp; Mouse Bindings</h3>
        <div class="bindings-list">
          <div><span>Drive / Pitch (Air)</span><kbd>W</kbd> / <kbd>S</kbd></div>
          <div><span>Steer / Yaw (Air)</span><kbd>A</kbd> / <kbd>D</kbd></div>
          <div><span>Directional Air Roll L / R</span><kbd>Q</kbd> / <kbd>E</kbd></div>
          <div><span>Powerslide &amp; Free Air Roll</span><kbd>Left Shift</kbd></div>
          <div><span>Jump / Double Jump / Dodge</span><kbd>Space</kbd> / <kbd>K</kbd> / <kbd>RMB</kbd></div>
          <div><span>Boost</span><kbd>J</kbd> / <kbd>RShift</kbd> / <kbd>LMB</kbd></div>
          <div><span>Toggle Ball Cam / Rear View</span><kbd>F</kbd> or <kbd>C</kbd> / Hold <kbd>V</kbd></div>
          <div><span>Free Play Drills</span><kbd>1</kbd> Dribble · <kbd>2</kbd> Pass · <kbd>3</kbd> Pop · <kbd>4</kbd> Shot · <kbd>5</kbd> Wall</div>
        </div>
      </section>

      <section class="lab-section">
        <h3>Standard Gamepad (Xbox / DualSense / DS4)</h3>
        <div class="bindings-list">
          <div><span>Throttle / Brake</span><kbd>RT</kbd> / <kbd>LT</kbd></div>
          <div><span>Steer / Aerial Pitch &amp; Yaw</span><kbd>Left Stick</kbd></div>
          <div><span>Jump &amp; Dodge / Boost</span><kbd>A (✕)</kbd> / <kbd>B (○)</kbd></div>
          <div><span>Powerslide + Free Air Roll</span><kbd>X (□)</kbd></div>
          <div><span>Air Roll Left / Right</span><kbd>LB (L1)</kbd> / <kbd>RB (R1)</kbd></div>
          <div><span>Ball Cam / Reset Shot</span><kbd>Y (△)</kbd> / <kbd>Select</kbd></div>
          <div><span>Free Play Ball Controls</span><kbd>D-Pad</kbd></div>
        </div>
      </section>
    `;

    const applyInp = () => this.cb.onInputChange({ ...this.state.input });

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
        <h3>Verified 120Hz Rocket League Physics Parameters</h3>
        <p class="spec-intro">
          Every physics tick runs inside Bullet 3.24 + RocketSim compiled to WebAssembly with real-game replay parity
          (RocketSim PR #86 &amp; RocketGPU bit-exact constants): per-body Ackermann steering curves, 8-bit UE3 input
          quantization, persistent non-warmstarted manifolds, trigger-tick dodge torque, early flip cancels, and exact
          analytical RaySphere flip resets.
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
