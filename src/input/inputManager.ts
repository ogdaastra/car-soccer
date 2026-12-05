import type { CarControlsInput } from '../physics/simClient';
import {
  ACTION_DEFS,
  ActionId,
  InputSettings,
  InputToken,
  KeybindMap,
  createDefaultKeybinds,
  detectGamepadStyle,
} from './keybinds';

export type { InputSettings } from './keybinds';

export interface ActionCallbacks {
  onToggleBallCam: () => void;
  onSetBallCam: (active: boolean) => void;
  onReset: () => void;
  onFreeplayAction: (actionId: number) => void;
  onToggleDrawer: () => void;
  onToggleDebug: () => void;
}

export type TouchButtonId = 'jump' | 'boost' | 'drift' | 'cam';

export interface CaptureCallbacks {
  onCaptured: (token: InputToken) => void;
  onCancelled: () => void;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// Exact Rocket League Cross (per-axis) / Circle stick deadzone — returns RAW post-deadzone, pre-sensitivity [-1, 1].
// Sensitivity is applied inside C++ (Car.cpp ShapeInput) so dodge deadzone, dodge direction, and flip cancel
// always evaluate on raw pre-sensitivity inputs (exact RL Patch 21 / FUN_140396ca0).
function applyStickDeadzoneRaw(
  rawX: number,
  rawY: number,
  deadzone: number,
  shape: 'cross' | 'circle'
): [number, number] {
  const dz = clamp(deadzone, 0, 0.95);
  const invSpan = 1 / (1 - dz);
  if (shape === 'cross') {
    const ax = Math.abs(rawX);
    const ay = Math.abs(rawY);
    const x = ax > dz ? Math.sign(rawX) * ((ax - dz) * invSpan) : 0;
    const y = ay > dz ? Math.sign(rawY) * ((ay - dz) * invSpan) : 0;
    return [clamp(x, -1, 1), clamp(y, -1, 1)];
  }
  const mag = Math.hypot(rawX, rawY);
  if (mag <= dz) return [0, 0];
  const scaled = (mag - dz) * invSpan;
  return [clamp((rawX / mag) * scaled, -1, 1), clamp((rawY / mag) * scaled, -1, 1)];
}

export class InputManager {
  private keys = new Set<string>();
  private mouseButtons = new Set<number>();
  private prevActionPressed: Record<ActionId, boolean>;
  private boundKeyCodes = new Set<string>();
  private boundMouseButtons = new Set<number>();

  // Sub-frame jump edge queue (RL FUN_140f1c190 / Controls Audit C-6):
  // Records exact release/press transitions occurring between render frames so rapid double-taps
  // (< 16.6ms at 60 FPS) during speedflips, walldashes, and zapdashes ALWAYS deliver a clean
  // false -> true edge to the 120Hz physics engine and short taps are never stretched.
  private jumpTickQueue: boolean[] = [];
  // Sub-frame edge action latch so fast taps on Ball Cam (F/C), Reset (R), etc. never drop between frames
  private pendingEdgeActions = new Set<ActionId>();

  // RL PlayerController_TA.ApplyAirPitchSafety (KBM-only):
  // Holding W (Throttle + Pitch Down) while leaving the ground won't pitch nose-down until W is released
  // or the player rolls, while DodgeForward = -Pitch remains intact so front/diagonal speedflips work cleanly!
  private hasPitchedOrRolledInAir = false;
  private lastDeviceWasGamepad = false;
  private prevGamepadConfirm = false;
  private suppressConfirmJump = false;

  public gamepadConnected = false;
  public gamepadName = '';
  public gamepadStyle: 'xbox' | 'ps' = 'xbox';
  /** True on the single frame gamepad button 0 (Xbox A / PS Cross) is freshly pressed (works during replays). */
  public gamepadConfirmEdge = false;
  public swivelX = 0;
  public swivelY = 0;
  public rearView = false;
  public controlsLocked = false;
  /** While locked by a non-UI reason (replay), keep recording held keys/buttons so they're live on unlock. */
  public trackHeldWhileLocked = false;
  public ballCamMode: 'toggle' | 'hold' = 'toggle';
  public isCapturing = false;
  public airPitchSafetyActive = false;

  public settings: InputSettings = {
    deadzoneShape: 'cross',
    controllerDeadzone: 0.07,
    dodgeDeadzone: 0.5,
    steerSensitivity: 1.3,
    aerialSensitivity: 1.3,
    mouseButtonsEnabled: true,
    airPitchSafety: true,
  };

  public keybinds: KeybindMap = createDefaultKeybinds();

  /** Live on-screen touch controls state (written by TouchControls). Stick x/y in [-1, 1], +y = pulled down. */
  public readonly touch = {
    x: 0,
    y: 0,
    stick: false,
    holdToDrive: true,
    jump: false,
    boost: false,
    drift: false,
    ballCam: false,
  };

  public readonly current: CarControlsInput = {
    throttle: 0,
    steer: 0,
    pitch: 0,
    yaw: 0,
    roll: 0,
    jump: false,
    boost: false,
    handbrake: false,
  };

  private callbacks: ActionCallbacks;
  private canvas: HTMLCanvasElement;
  private captureCleanup: (() => void) | null = null;

  constructor(canvas: HTMLCanvasElement, callbacks: ActionCallbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.prevActionPressed = Object.fromEntries(
      ACTION_DEFS.map((d) => [d.id, false])
    ) as Record<ActionId, boolean>;
    this.rebuildBoundSets();
    this.bindEvents();
  }

  setKeybinds(map: KeybindMap): void {
    this.keybinds = map;
    this.rebuildBoundSets();
  }

  private rebuildBoundSets(): void {
    this.boundKeyCodes.clear();
    this.boundMouseButtons.clear();
    for (const def of ACTION_DEFS) {
      const slots = this.keybinds[def.id];
      for (const tok of [slots.kbmPrimary, slots.kbmSecondary]) {
        if (!tok) continue;
        if (tok.kind === 'key') this.boundKeyCodes.add(tok.code);
        else if (tok.kind === 'mouse') this.boundMouseButtons.add(tok.button);
      }
    }
  }

  // Called when closing the settings drawer so held keys/buttons don't fire stale edges
  flushInputs(): void {
    this.keys.clear();
    this.mouseButtons.clear();
    this.jumpTickQueue.length = 0;
    this.pendingEdgeActions.clear();
    for (const def of ACTION_DEFS) {
      this.prevActionPressed[def.id] = false;
    }
  }

  private pushJumpEdge(pressed: boolean): void {
    const q = this.jumpTickQueue;
    if (q.length > 0 && q[q.length - 1] === pressed) return;
    if (q.length >= 4) q.shift();
    q.push(pressed);
  }

  private isAnyKbmJumpHeld(): boolean {
    const s = this.keybinds.jump;
    return this.readKbmToken(s.kbmPrimary) > 0.5 || this.readKbmToken(s.kbmSecondary) > 0.5;
  }

  // Returns true if sub-frame jump transitions are queued for the next 120Hz physics ticks
  hasJumpQueue(): boolean {
    return this.jumpTickQueue.length > 0;
  }

  // Pops the next sub-frame jump state (true = press, false = release) for one 120Hz tick
  shiftJumpTickOverride(): boolean | undefined {
    return this.jumpTickQueue.shift();
  }

  // Backwards-compatible helpers for online remote client polling
  hasJumpLatch(): boolean {
    return this.jumpTickQueue.includes(true);
  }

  consumeJumpLatch(): void {
    this.jumpTickQueue.length = 0;
  }

  /** True while the most recent input came from a gamepad (TouchControls hides itself in auto mode). */
  get usingGamepad(): boolean {
    return this.lastDeviceWasGamepad;
  }

  markTouchUsed(): void {
    this.lastDeviceWasGamepad = false;
  }

  setTouchStick(x: number, y: number, held: boolean, holdToDrive: boolean): void {
    const t = this.touch;
    t.x = x;
    t.y = y;
    t.stick = held;
    t.holdToDrive = holdToDrive;
    if (held) this.lastDeviceWasGamepad = false;
  }

  setTouchButton(id: TouchButtonId, pressed: boolean): void {
    const t = this.touch;
    const live = !this.controlsLocked && !this.isCapturing;
    if (id === 'jump') {
      if (t.jump === pressed) return;
      t.jump = pressed;
      // same sub-frame edge queue as keys, so quick double taps (flips) never merge
      if (live) {
        if (pressed) this.pushJumpEdge(true);
        else if (!this.isAnyKbmJumpHeld()) this.pushJumpEdge(false);
      }
    } else if (id === 'cam') {
      if (pressed && !t.ballCam && live && this.ballCamMode === 'toggle') this.pendingEdgeActions.add('ballCam');
      t.ballCam = pressed;
    } else {
      t[id] = pressed;
    }
    if (pressed) this.lastDeviceWasGamepad = false;
  }

  clearTouch(): void {
    const t = this.touch;
    if (t.jump && !this.controlsLocked && !this.isAnyKbmJumpHeld()) this.pushJumpEdge(false);
    t.x = t.y = 0;
    t.stick = t.jump = t.boost = t.drift = t.ballCam = false;
  }

  // Interactive key / mouse / gamepad rebind capture mode (Esc cancels without closing drawer!)
  startCapture(cb: CaptureCallbacks): void {
    this.cancelCapture();
    this.isCapturing = true;
    const armTime = performance.now() + 80; // ignore the opening click itself

    // Snapshot resting gamepad state so drifting sticks or held buttons don't misfire
    const restButtons: number[] = [];
    const restAxes: number[] = [];
    const initGp = this.getActiveGamepad();
    if (initGp) {
      for (let i = 0; i < initGp.buttons.length; i++) restButtons[i] = initGp.buttons[i]?.value ?? 0;
      for (let i = 0; i < initGp.axes.length; i++) restAxes[i] = initGp.axes[i] ?? 0;
    }

    let rafId = 0;

    const finish = (token: InputToken | null) => {
      cleanup();
      if (token) cb.onCaptured(token);
      else cb.onCancelled();
    };

    const onKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      if (e.code === 'Escape') {
        finish(null);
        return;
      }
      if (e.code === 'MetaLeft' || e.code === 'MetaRight' || e.code === 'ContextMenu') return;
      finish({ kind: 'key', code: e.code });
    };

    const onMouseDown = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (target && target.closest('[data-capture-cancel="true"]')) {
        e.preventDefault();
        e.stopPropagation();
        finish(null);
        return;
      }
      if (performance.now() < armTime && e.button === 0) return;
      e.preventDefault();
      e.stopPropagation();
      e.stopImmediatePropagation();
      const b = e.button;
      if (b >= 0 && b <= 4) {
        finish({ kind: 'mouse', button: b as 0 | 1 | 2 | 3 | 4 });
      }
    };

    const onContextMenu = (e: MouseEvent) => {
      e.preventDefault();
      e.stopPropagation();
    };

    const pollGpCapture = () => {
      if (!this.isCapturing) return;
      const gp = this.getActiveGamepad();
      if (gp) {
        for (let i = 0; i < gp.buttons.length; i++) {
          const v = gp.buttons[i]?.value ?? 0;
          const rest = restButtons[i] ?? 0;
          if (v < 0.25) restButtons[i] = v;
          if (v > 0.55 && rest < 0.35) {
            finish({ kind: 'gpButton', index: i });
            return;
          }
        }
        for (let i = 0; i < gp.axes.length; i++) {
          const v = gp.axes[i] ?? 0;
          const rest = restAxes[i] ?? 0;
          if (Math.abs(v - rest) > 0.65 && Math.abs(v) > 0.65) {
            finish({ kind: 'gpAxis', index: i, sign: v > 0 ? 1 : -1 });
            return;
          }
        }
      }
      rafId = requestAnimationFrame(pollGpCapture);
    };

    const cleanup = () => {
      this.isCapturing = false;
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('contextmenu', onContextMenu, true);
      if (rafId) cancelAnimationFrame(rafId);
      this.captureCleanup = null;
    };

    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('contextmenu', onContextMenu, true);
    rafId = requestAnimationFrame(pollGpCapture);
    this.captureCleanup = cleanup;
  }

  cancelCapture(): void {
    if (this.captureCleanup) {
      this.captureCleanup();
    }
  }

  private tokenMatchesAction(actionId: ActionId, token: InputToken): boolean {
    const slots = this.keybinds[actionId];
    for (const slot of [slots.kbmPrimary, slots.kbmSecondary]) {
      if (!slot || slot.kind !== token.kind) continue;
      if (slot.kind === 'key' && token.kind === 'key' && slot.code === token.code) return true;
      if (slot.kind === 'mouse' && token.kind === 'mouse' && slot.button === token.button) return true;
    }
    return false;
  }

  private latchEdgeActionsForToken(token: InputToken): void {
    if (this.tokenMatchesAction('jump', token)) {
      this.pushJumpEdge(true);
    }
    const edgeIds: readonly ActionId[] = [
      'ballCam',
      'resetShot',
      'toggleDebug',
      'fpDribble',
      'fpPass',
      'fpPop',
      'fpShot',
      'fpWall',
      'fpAerialPass',
      'fpPossession',
    ];
    for (const id of edgeIds) {
      if (id === 'ballCam' && this.ballCamMode === 'hold') continue;
      if (this.tokenMatchesAction(id, token)) {
        this.pendingEdgeActions.add(id);
      }
    }
  }

  private bindEvents(): void {
    window.addEventListener('keydown', (e) => {
      if (this.isCapturing) return;

      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) {
        if (e.code === 'Escape') {
          (e.target as HTMLElement).blur();
          this.callbacks.onToggleDrawer();
        }
        return;
      }

      if (e.code === 'Escape') {
        e.preventDefault();
        this.callbacks.onToggleDrawer();
        return;
      }

      if (this.controlsLocked) {
        if (this.trackHeldWhileLocked) {
          if (this.boundKeyCodes.has(e.code)) e.preventDefault();
          this.keys.add(e.code);
        }
        return;
      }

      if (this.boundKeyCodes.has(e.code)) {
        e.preventDefault();
      }

      if (!e.repeat) {
        this.lastDeviceWasGamepad = false;
        this.latchEdgeActionsForToken({ kind: 'key', code: e.code });
      }

      this.keys.add(e.code);
    });

    window.addEventListener('keyup', (e) => {
      const wasHeld = this.keys.delete(e.code);
      if (
        wasHeld &&
        !this.isCapturing &&
        !this.controlsLocked &&
        this.tokenMatchesAction('jump', { kind: 'key', code: e.code }) &&
        !this.isAnyKbmJumpHeld()
      ) {
        this.pushJumpEdge(false);
      }
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseButtons.clear();
      this.jumpTickQueue.length = 0;
      this.pendingEdgeActions.clear();
    });

    this.canvas.addEventListener('mousedown', (e) => {
      if (this.isCapturing || !this.settings.mouseButtonsEnabled) return;
      if (this.controlsLocked) {
        if (this.trackHeldWhileLocked) {
          if (this.boundMouseButtons.has(e.button)) e.preventDefault();
          this.mouseButtons.add(e.button);
        }
        return;
      }
      if (this.boundMouseButtons.has(e.button)) {
        e.preventDefault();
      }
      this.lastDeviceWasGamepad = false;
      this.mouseButtons.add(e.button);
      if (e.button >= 0 && e.button <= 4) {
        this.latchEdgeActionsForToken({ kind: 'mouse', button: e.button as 0 | 1 | 2 | 3 | 4 });
      }
    });

    this.canvas.addEventListener('auxclick', (e) => {
      if (!this.controlsLocked && this.boundMouseButtons.has(e.button)) {
        e.preventDefault();
      }
    });

    window.addEventListener('mouseup', (e) => {
      const wasHeld = this.mouseButtons.delete(e.button);
      if (
        wasHeld &&
        !this.isCapturing &&
        !this.controlsLocked &&
        this.settings.mouseButtonsEnabled &&
        e.button >= 0 &&
        e.button <= 4 &&
        this.tokenMatchesAction('jump', { kind: 'mouse', button: e.button as 0 | 1 | 2 | 3 | 4 }) &&
        !this.isAnyKbmJumpHeld()
      ) {
        this.pushJumpEdge(false);
      }
    });

    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    window.addEventListener('gamepadconnected', (e) => {
      this.gamepadConnected = true;
      this.gamepadName = e.gamepad.id;
      this.gamepadStyle = detectGamepadStyle(e.gamepad.id);
    });

    window.addEventListener('gamepaddisconnected', () => {
      const active = this.getActiveGamepad();
      if (!active) {
        this.gamepadConnected = false;
        this.gamepadName = '';
      }
    });
  }

  // ---------- haptics ----------
  // Everything is mixed (max per motor) and streamed to the pad as short overlapping effects, so a
  // boost buzz, a powerslide rumble and a ball-hit kick can all play at once without cutting off.
  private hapPulses: Array<{ t0: number; dur: number; s: number; w: number; shape: number }> = [];
  private hapHoldS = 0;
  private hapHoldW = 0;
  private hapSentS = 0;
  private hapSentW = 0;
  private hapSentAt = 0;
  /** 0..1.5 overall strength (1 = default) */
  public hapticScale = 1;

  /** One-shot rumble (kept for older call sites): a quick attack then a smooth decay. */
  rumble(strong: number, weak: number, durationMs: number): void {
    this.pulse(strong, weak, durationMs);
  }

  /**
   * Queue a rumble pulse. shape 0 = decaying kick, 1 = flat, 2 = swell (rises then falls).
   */
  pulse(strong: number, weak: number, durationMs: number, delayMs = 0, shape = 0): void {
    if (this.hapPulses.length > 48) this.hapPulses.shift();
    this.hapPulses.push({ t0: performance.now() + delayMs, dur: Math.max(16, durationMs), s: strong, w: weak, shape });
  }

  /** A rhythm of pulses: [delayMs, strong, weak, durationMs][] */
  pattern(steps: Array<[number, number, number, number]>): void {
    for (const [d, s, w, ms] of steps) this.pulse(s, w, ms, d);
  }

  /** Continuous rumble for this frame only (call every frame while it should play). */
  hold(strong: number, weak: number): void {
    if (strong > this.hapHoldS) this.hapHoldS = strong;
    if (weak > this.hapHoldW) this.hapHoldW = weak;
  }

  /** Stop everything now (pause menus, leaving a match). */
  stopHaptics(): void {
    this.hapPulses.length = 0;
    this.hapHoldS = this.hapHoldW = 0;
    if (this.hapSentS + this.hapSentW > 0) this.sendRumble(0, 0, 0);
  }

  /** Mix and stream the rumble. Call once per frame after gameplay has queued its effects. */
  updateHaptics(): void {
    const now = performance.now();
    let s = this.hapHoldS;
    let w = this.hapHoldW;
    this.hapHoldS = this.hapHoldW = 0;
    for (let i = this.hapPulses.length - 1; i >= 0; i--) {
      const p = this.hapPulses[i];
      const age = now - p.t0;
      if (age < 0) continue;
      if (age > p.dur) {
        this.hapPulses.splice(i, 1);
        continue;
      }
      const u = age / p.dur;
      const env = p.shape === 1 ? 1 : p.shape === 2 ? Math.sin(Math.PI * u) : Math.min(1, age / 18) * Math.pow(1 - u, 1.4);
      if (p.s * env > s) s = p.s * env;
      if (p.w * env > w) w = p.w * env;
    }
    const k = this.hapticScale;
    s = Math.min(1, s * k);
    w = Math.min(1, w * k);
    if (!this.lastDeviceWasGamepad || k <= 0) {
      if (this.hapSentS + this.hapSentW > 0) this.sendRumble(0, 0, 0);
      return;
    }
    if (s + w < 0.015) {
      if (this.hapSentS + this.hapSentW > 0) this.sendRumble(0, 0, 0);
      return;
    }
    const changed = Math.abs(s - this.hapSentS) > 0.05 || Math.abs(w - this.hapSentW) > 0.05;
    if (changed || now - this.hapSentAt > 80) this.sendRumble(s, w, 130);
  }

  private sendRumble(strong: number, weak: number, durationMs: number): void {
    this.hapSentS = strong;
    this.hapSentW = weak;
    this.hapSentAt = performance.now();
    const gp = this.getActiveGamepad() as (Gamepad & { vibrationActuator?: { playEffect?: (t: string, p: object) => Promise<unknown>; reset?: () => Promise<unknown> } }) | null;
    const act = gp?.vibrationActuator;
    if (!act?.playEffect) return;
    if (strong + weak <= 0) {
      if (act.reset) act.reset().catch(() => {});
      else act.playEffect('dual-rumble', { startDelay: 0, duration: 10, strongMagnitude: 0, weakMagnitude: 0 }).catch(() => {});
      return;
    }
    act
      .playEffect('dual-rumble', {
        startDelay: 0,
        duration: Math.max(10, Math.min(1000, durationMs)),
        strongMagnitude: Math.max(0, Math.min(1, strong)),
        weakMagnitude: Math.max(0, Math.min(1, weak)),
      })
      .catch(() => {});
  }

  private getActiveGamepad(): Gamepad | null {
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    for (let i = 0; i < pads.length; i++) {
      const p = pads[i];
      if (p && p.connected) return p;
    }
    return null;
  }

  private readKbmToken(tok: InputToken | null): number {
    if (!tok) return 0;
    if (tok.kind === 'key') return this.keys.has(tok.code) ? 1 : 0;
    if (tok.kind === 'mouse') {
      return this.settings.mouseButtonsEnabled && this.mouseButtons.has(tok.button) ? 1 : 0;
    }
    return 0;
  }

  private readGpTokenAnalog(
    tok: InputToken | null,
    gp: Gamepad | null,
    lsDeadzoned: [number, number],
    rsDeadzoned: [number, number]
  ): number {
    if (!tok || !gp) return 0;
    if (tok.kind === 'gpButton') {
      const btn = gp.buttons[tok.index];
      if (!btn) return 0;
      if (tok.index === 6 || tok.index === 7) {
        // Exact RL trigger axis deadzone = 0.10 (GamepadDeadzones)
        const v = btn.value ?? 0;
        return v > 0.1 ? (v - 0.1) / 0.9 : 0;
      }
      return btn.pressed ? 1 : 0;
    }
    if (tok.kind === 'gpAxis') {
      let v = 0;
      if (tok.index === 0) v = lsDeadzoned[0];
      else if (tok.index === 1) v = lsDeadzoned[1];
      else if (tok.index === 2) v = rsDeadzoned[0];
      else if (tok.index === 3) v = rsDeadzoned[1];
      else v = gp.axes[tok.index] ?? 0;
      return tok.sign > 0 ? Math.max(0, v) : Math.max(0, -v);
    }
    return 0;
  }

  private readGpTokenDigital(
    tok: InputToken | null,
    gp: Gamepad | null,
    lsDeadzoned: [number, number],
    rsDeadzoned: [number, number]
  ): boolean {
    if (!tok || !gp) return false;
    if (tok.kind === 'gpButton') {
      const btn = gp.buttons[tok.index];
      if (!btn) return false;
      if (tok.index === 6 || tok.index === 7) {
        // Exact RL digital trigger threshold > 30/255 (~0.12)
        return (btn.value ?? 0) > 30 / 255;
      }
      return btn.pressed;
    }
    if (tok.kind === 'gpAxis') {
      return this.readGpTokenAnalog(tok, gp, lsDeadzoned, rsDeadzoned) > 0.5;
    }
    return false;
  }

  private readActionAnalog(
    id: ActionId,
    gp: Gamepad | null,
    ls: [number, number],
    rs: [number, number]
  ): [number, number] {
    const s = this.keybinds[id];
    const kbm = Math.max(this.readKbmToken(s.kbmPrimary), this.readKbmToken(s.kbmSecondary));
    const pad = this.readGpTokenAnalog(s.gpPrimary, gp, ls, rs);
    return [kbm, pad];
  }

  private readActionDigital(
    id: ActionId,
    gp: Gamepad | null,
    ls: [number, number],
    rs: [number, number]
  ): boolean {
    const s = this.keybinds[id];
    const kbm = this.readKbmToken(s.kbmPrimary) > 0.5 || this.readKbmToken(s.kbmSecondary) > 0.5;
    const pad = this.readGpTokenDigital(s.gpPrimary, gp, ls, rs);
    if (pad) this.lastDeviceWasGamepad = true;
    return kbm || pad;
  }

  /** Prevent a held gamepad A button (used to skip a replay) from triggering an immediate jump on respawn. */
  suppressJumpUntilConfirmRelease(): void {
    if (this.prevGamepadConfirm) this.suppressConfirmJump = true;
  }

  poll(carOnGround = true): CarControlsInput {
    const c = this.current;
    c.throttle = 0;
    c.steer = 0;
    c.pitch = 0;
    c.yaw = 0;
    c.roll = 0;
    c.jump = false;
    c.boost = false;
    c.handbrake = false;
    this.swivelX = 0;
    this.swivelY = 0;
    this.rearView = false;
    this.airPitchSafetyActive = false;
    this.gamepadConfirmEdge = false;

    const gp = this.getActiveGamepad();
    if (gp) {
      this.gamepadConnected = true;
      this.gamepadName = gp.id;
      this.gamepadStyle = detectGamepadStyle(gp.id);
    }
    const gpConfirmNow = !!(gp?.buttons[0]?.pressed);
    if (gpConfirmNow) this.lastDeviceWasGamepad = true;
    else this.suppressConfirmJump = false;
    this.gamepadConfirmEdge = !this.isCapturing && gpConfirmNow && !this.prevGamepadConfirm;
    this.prevGamepadConfirm = gpConfirmNow;

    if (this.controlsLocked || this.isCapturing) return c;

    let ls: [number, number] = [0, 0];
    let rs: [number, number] = [0, 0];
    if (gp) {
      ls = applyStickDeadzoneRaw(
        gp.axes[0] ?? 0,
        gp.axes[1] ?? 0,
        this.settings.controllerDeadzone,
        this.settings.deadzoneShape
      );
      rs = applyStickDeadzoneRaw(
        gp.axes[2] ?? 0,
        gp.axes[3] ?? 0,
        Math.max(0.1, this.settings.controllerDeadzone),
        this.settings.deadzoneShape
      );
      if (Math.abs(ls[0]) > 0.05 || Math.abs(ls[1]) > 0.05 || Math.abs(rs[0]) > 0.05 || Math.abs(rs[1]) > 0.05) {
        this.lastDeviceWasGamepad = true;
      }
    }

    const combineAxis = (posId: ActionId, negId: ActionId): number => {
      const [kPos, gPos] = this.readActionAnalog(posId, gp, ls, rs);
      const [kNeg, gNeg] = this.readActionAnalog(negId, gp, ls, rs);
      if (gPos > 0.02 || gNeg > 0.02) this.lastDeviceWasGamepad = true;
      const kVal = kPos - kNeg;
      const gVal = gPos - gNeg;
      return clamp(kVal + gVal, -1, 1);
    };

    // Touch stick: x steers / yaws, y pitches like W/S. Throttle is either "hold to drive"
    // (forward while held, pull down past the middle to brake and reverse) or straight from the stick.
    const t = this.touch;
    let touchThrottle = 0;
    if (t.stick) {
      if (t.holdToDrive) touchThrottle = t.y < 0.2 ? 1 : t.y > 0.7 ? -1 : 1 - (2 * (t.y - 0.2)) / 0.5;
      else touchThrottle = -t.y;
    }

    // 1. Ground driving axes
    c.throttle = clamp(combineAxis('driveForward', 'driveBackward') + touchThrottle, -1, 1);
    c.steer = clamp(combineAxis('steerRight', 'steerLeft') + t.x, -1, 1);

    // 2. Aerial axes (RAW post-deadzone, pre-sensitivity! C++ ShapeInput scales air torque cleanly)
    // In RL: pitch = -1 nose down (W / LS Up), pitch = +1 nose up (S / LS Down)
    c.pitch = clamp(combineAxis('airPitchUp', 'airPitchDown') + t.y, -1, 1);
    let rawYaw = clamp(combineAxis('airYawRight', 'airYawLeft') + t.x, -1, 1);
    let rawRoll = combineAxis('airRollRight', 'airRollLeft');

    // Exact RL PlayerInput_TA.PlayerInput: Free Air Roll REPLACES directional roll and zeroes yaw!
    const freeAirRoll = this.readActionDigital('airRoll', gp, ls, rs) || t.drift;
    if (freeAirRoll) {
      rawRoll = rawYaw;
      rawYaw = 0;
    }
    c.yaw = rawYaw;
    c.roll = rawRoll;

    // 3. Exact RL KBM ApplyAirPitchSafety state machine
    if (carOnGround) {
      this.hasPitchedOrRolledInAir = false;
      this.airPitchSafetyActive = false;
    } else if (this.settings.airPitchSafety && !this.lastDeviceWasGamepad && !this.hasPitchedOrRolledInAir) {
      if (c.pitch >= 0 || Math.abs(c.roll) > 0.01) {
        this.hasPitchedOrRolledInAir = true;
        this.airPitchSafetyActive = false;
      } else {
        // Holding W leaving the ground: suppress air pitch torque in C++ while keeping DodgeForward = -pitch intact!
        this.airPitchSafetyActive = true;
      }
    } else {
      this.airPitchSafetyActive = false;
    }

    // 4. Core digital actions
    c.jump = !this.suppressConfirmJump && (this.readActionDigital('jump', gp, ls, rs) || t.jump);
    c.boost = this.readActionDigital('boost', gp, ls, rs) || t.boost;
    c.handbrake = this.readActionDigital('powerslide', gp, ls, rs) || t.drift;

    // 5. Camera swivel & Rear View
    this.swivelX = combineAxis('swivelRight', 'swivelLeft');
    // Positive swivelY = look UP (swivelUp - swivelDown)
    this.swivelY = combineAxis('swivelUp', 'swivelDown');
    this.rearView = this.readActionDigital('rearView', gp, ls, rs);

    // 6. Ball Cam (Toggle or Hold mode)
    const ballCamNow = this.readActionDigital('ballCam', gp, ls, rs) || t.ballCam;
    const ballCamLatched = this.pendingEdgeActions.has('ballCam');
    if (this.ballCamMode === 'hold') {
      this.callbacks.onSetBallCam(ballCamNow);
    } else if ((ballCamNow && !this.prevActionPressed.ballCam) || ballCamLatched) {
      this.callbacks.onToggleBallCam();
    }
    this.prevActionPressed.ballCam = ballCamNow;

    // 7. Edge-triggered commands (unified across keyboard, mouse & gamepad)
    const checkEdge = (id: ActionId, fn: () => void) => {
      const now = this.readActionDigital(id, gp, ls, rs);
      if ((now && !this.prevActionPressed[id]) || this.pendingEdgeActions.has(id)) fn();
      this.prevActionPressed[id] = now;
    };

    checkEdge('resetShot', () => this.callbacks.onReset());
    checkEdge('toggleDebug', () => this.callbacks.onToggleDebug());
    checkEdge('fpDribble', () => this.callbacks.onFreeplayAction(1));
    checkEdge('fpPass', () => this.callbacks.onFreeplayAction(2));
    checkEdge('fpPop', () => this.callbacks.onFreeplayAction(3));
    checkEdge('fpShot', () => this.callbacks.onFreeplayAction(4));
    checkEdge('fpWall', () => this.callbacks.onFreeplayAction(5));
    checkEdge('fpAerialPass', () => this.callbacks.onFreeplayAction(6));
    checkEdge('fpPossession', () => this.callbacks.onFreeplayAction(7));

    this.pendingEdgeActions.clear();

    return c;
  }
}
