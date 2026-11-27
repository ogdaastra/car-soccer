import type { CarControlsInput } from '../physics/simClient';

export interface InputSettings {
  deadzoneShape: 'cross' | 'circle';
  controllerDeadzone: number; // default 0.07
  dodgeDeadzone: number;      // default 0.50
  steerSensitivity: number;   // default 1.30
  aerialSensitivity: number;  // default 1.30
  mouseButtonsEnabled: boolean; // default true (LMB boost, RMB jump)
}

export interface ActionCallbacks {
  onToggleBallCam: () => void;
  onReset: () => void;
  onFreeplayAction: (actionId: number) => void;
  onToggleDrawer: () => void;
  onToggleDebug: () => void;
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

// Exact Rocket League Cross / Circle deadzone mapping (verified by HalfwayDead / Rocket Science)
function applyStickDeadzone(
  rawX: number,
  rawY: number,
  deadzone: number,
  sensitivity: number,
  shape: 'cross' | 'circle'
): [number, number] {
  let x = 0;
  let y = 0;

  if (shape === 'cross') {
    const ax = Math.abs(rawX);
    const ay = Math.abs(rawY);
    if (ax > deadzone) {
      x = Math.sign(rawX) * ((ax - deadzone) / (1 - deadzone));
    }
    if (ay > deadzone) {
      y = Math.sign(rawY) * ((ay - deadzone) / (1 - deadzone));
    }
  } else {
    const mag = Math.hypot(rawX, rawY);
    if (mag > deadzone) {
      const scaled = (mag - deadzone) / (1 - deadzone);
      x = (rawX / mag) * scaled;
      y = (rawY / mag) * scaled;
    }
  }

  return [clamp(x * sensitivity, -1, 1), clamp(y * sensitivity, -1, 1)];
}

export class InputManager {
  private keys = new Set<string>();
  private mouseLeft = false;
  private mouseRight = false;
  private prevGpButtons: boolean[] = [];

  public gamepadConnected = false;
  public gamepadName = '';
  public swivelX = 0;
  public swivelY = 0;
  public rearView = false;
  public controlsLocked = false;

  public settings: InputSettings = {
    deadzoneShape: 'cross',
    controllerDeadzone: 0.07,
    dodgeDeadzone: 0.5,
    steerSensitivity: 1.3,
    aerialSensitivity: 1.3,
    mouseButtonsEnabled: true,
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

  constructor(canvas: HTMLCanvasElement, callbacks: ActionCallbacks) {
    this.canvas = canvas;
    this.callbacks = callbacks;
    this.bindEvents();
  }

  private bindEvents(): void {
    window.addEventListener('keydown', (e) => {
      // Allow typing in inputs if any exist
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

      if (this.controlsLocked) return;

      const gameCodes = [
        'Space', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight',
        'KeyW', 'KeyA', 'KeyS', 'KeyD', 'KeyQ', 'KeyE', 'KeyR', 'KeyF', 'KeyC',
        'KeyJ', 'KeyK', 'ShiftLeft', 'ShiftRight', 'Backspace',
        'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7',
      ];
      if (gameCodes.includes(e.code)) {
        e.preventDefault();
      }

      if (!e.repeat) {
        if (e.code === 'KeyF' || e.code === 'Tab' || e.code === 'KeyC') {
          this.callbacks.onToggleBallCam();
        } else if (e.code === 'KeyR' || e.code === 'Backspace') {
          this.callbacks.onReset();
        } else if (e.code === 'KeyH') {
          this.callbacks.onToggleDebug();
        } else if (e.code === 'Digit1') {
          this.callbacks.onFreeplayAction(1); // Start dribble
        } else if (e.code === 'Digit2') {
          this.callbacks.onFreeplayAction(2); // Pass ball
        } else if (e.code === 'Digit3') {
          this.callbacks.onFreeplayAction(3); // Pop / Launch ball
        } else if (e.code === 'Digit4') {
          this.callbacks.onFreeplayAction(4); // Defend shot
        } else if (e.code === 'Digit5') {
          this.callbacks.onFreeplayAction(5); // Wall-to-air setup
        } else if (e.code === 'Digit6') {
          this.callbacks.onFreeplayAction(6); // Aerial pass setup
        } else if (e.code === 'Digit7') {
          this.callbacks.onFreeplayAction(7); // Take possession
        }
      }

      this.keys.add(e.code);
    });

    window.addEventListener('keyup', (e) => {
      this.keys.delete(e.code);
    });

    window.addEventListener('blur', () => {
      this.keys.clear();
      this.mouseLeft = false;
      this.mouseRight = false;
    });

    this.canvas.addEventListener('mousedown', (e) => {
      if (this.controlsLocked || !this.settings.mouseButtonsEnabled) return;
      if (e.button === 0) this.mouseLeft = true;
      if (e.button === 2) this.mouseRight = true;
    });

    window.addEventListener('mouseup', (e) => {
      if (e.button === 0) this.mouseLeft = false;
      if (e.button === 2) this.mouseRight = false;
    });

    this.canvas.addEventListener('contextmenu', (e) => {
      e.preventDefault();
    });

    window.addEventListener('gamepadconnected', (e) => {
      this.gamepadConnected = true;
      this.gamepadName = e.gamepad.id;
    });

    window.addEventListener('gamepaddisconnected', () => {
      this.gamepadConnected = false;
      this.gamepadName = '';
      this.prevGpButtons = [];
    });
  }

  poll(): CarControlsInput {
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

    if (this.controlsLocked) return c;

    // 1. Keyboard + Mouse (supports both standard RL KBM and keyboard-only play)
    const w = this.keys.has('KeyW') || this.keys.has('ArrowUp');
    const s = this.keys.has('KeyS') || this.keys.has('ArrowDown');
    const a = this.keys.has('KeyA') || this.keys.has('ArrowLeft');
    const d = this.keys.has('KeyD') || this.keys.has('ArrowRight');
    const q = this.keys.has('KeyQ');
    const e = this.keys.has('KeyE');
    const lShift = this.keys.has('ShiftLeft');
    const boostKey =
      this.keys.has('KeyJ') ||
      this.keys.has('ShiftRight') ||
      (this.settings.mouseButtonsEnabled && this.mouseLeft);
    const jumpKey =
      this.keys.has('Space') ||
      this.keys.has('KeyK') ||
      (this.settings.mouseButtonsEnabled && this.mouseRight);

    const kThrottle = (w ? 1 : 0) - (s ? 1 : 0);
    const kSteer = (d ? 1 : 0) - (a ? 1 : 0);
    // In Rocket League: W pitches nose DOWN (-1) and triggers forward dodge; S pitches nose UP (+1)
    const kPitch = (s ? 1 : 0) - (w ? 1 : 0);
    let kYaw = kSteer;
    let kRoll = (e ? 1 : 0) - (q ? 1 : 0);

    // Holding ShiftLeft in the air acts as Free Air Roll (remaps A/D from yaw to roll)
    if (lShift) {
      kRoll = clamp(kRoll + kSteer, -1, 1);
      kYaw = 0;
    }

    c.throttle = kThrottle;
    c.steer = kSteer;
    c.pitch = kPitch;
    c.yaw = kYaw;
    c.roll = kRoll;
    c.jump = jumpKey;
    c.boost = boostKey;
    c.handbrake = lShift;
    this.rearView = this.keys.has('KeyV');

    // 2. Gamepad API (Standard Mapping: Xbox / PlayStation / DualSense / Pro Controller)
    const pads = navigator.getGamepads ? navigator.getGamepads() : [];
    let gp: Gamepad | null = null;
    for (let i = 0; i < pads.length; i++) {
      if (pads[i] && pads[i]!.connected) {
        gp = pads[i];
        break;
      }
    }

    if (gp) {
      this.gamepadConnected = true;
      this.gamepadName = gp.id;

      const btn = (idx: number): boolean => (gp!.buttons[idx]?.pressed ?? false);
      const val = (idx: number): number => (gp!.buttons[idx]?.value ?? 0);
      const justPressed = (idx: number): boolean => btn(idx) && !(this.prevGpButtons[idx] ?? false);

      // Standard RL controller layout:
      // RT (7): Throttle, LT (6): Brake/Reverse
      // LS (axes 0, 1): Steer / Pitch / Yaw
      // A/Cross (0): Jump, B/Circle (1): Boost, X/Square (2): Powerslide + Free Air Roll
      // Y/Triangle (3): Ball Cam
      // LB/L1 (4): Air Roll Left + Powerslide, RB/R1 (5): Air Roll Right
      // Back/Select (8): Reset Shot
      // RS Click (11): Rear View
      // D-Pad (12 Up, 13 Down, 14 Left, 15 Right): Free Play ball controls
      const rt = val(7);
      const lt = val(6);
      const rawLx = gp.axes[0] ?? 0;
      const rawLy = gp.axes[1] ?? 0; // Up on stick is -1, Down is +1 (matches RL pitch!)
      const rawRx = gp.axes[2] ?? 0;
      const rawRy = gp.axes[3] ?? 0;

      const [gSteer] = applyStickDeadzone(
        rawLx,
        rawLy,
        this.settings.controllerDeadzone,
        this.settings.steerSensitivity,
        this.settings.deadzoneShape
      );
      const [gAirX, gAirY] = applyStickDeadzone(
        rawLx,
        rawLy,
        this.settings.controllerDeadzone,
        this.settings.aerialSensitivity,
        this.settings.deadzoneShape
      );

      const gpThrottle = rt - lt;
      const freeAirRoll = btn(2); // X / Square
      const arl = btn(4) ? -1 : 0; // LB / L1
      const arr = btn(5) ? 1 : 0;  // RB / R1

      if (Math.abs(gpThrottle) > 0.02) c.throttle = clamp(gpThrottle, -1, 1);
      if (Math.abs(gSteer) > 0.001) c.steer = gSteer;
      if (Math.abs(gAirY) > 0.001) c.pitch = gAirY;

      let gpRoll = arl + arr;
      let gpYaw = gAirX;
      if (freeAirRoll) {
        gpRoll = clamp(gpRoll + gAirX, -1, 1);
        gpYaw = 0;
      }

      if (Math.abs(gpYaw) > 0.001) c.yaw = gpYaw;
      if (Math.abs(gpRoll) > 0.001) c.roll = gpRoll;

      c.jump = c.jump || btn(0);
      c.boost = c.boost || btn(1);
      c.handbrake = c.handbrake || btn(2) || btn(4);
      this.rearView = this.rearView || btn(11);

      // Right stick camera swivel
      if (Math.hypot(rawRx, rawRy) > 0.12) {
        this.swivelX = rawRx;
        this.swivelY = rawRy;
      }

      // Edge-triggered gamepad actions
      if (justPressed(3)) this.callbacks.onToggleBallCam();
      if (justPressed(8)) this.callbacks.onReset();
      if (justPressed(12)) this.callbacks.onFreeplayAction(1); // D-Pad Up: Dribble
      if (justPressed(13)) this.callbacks.onFreeplayAction(3); // D-Pad Down: Launch Ball
      if (justPressed(14)) this.callbacks.onFreeplayAction(2); // D-Pad Left: Pass Ball
      if (justPressed(15)) this.callbacks.onFreeplayAction(4); // D-Pad Right: Defend Shot

      this.prevGpButtons = gp.buttons.map((b) => b.pressed);
    }

    return c;
  }
}
