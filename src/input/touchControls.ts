import type { InputManager, TouchButtonId } from './inputManager';

export type TouchMode = 'auto' | 'on' | 'off';
/** hold: holding the stick drives forward (pull down to reverse). stick: push up to drive, like W/S. */
export type TouchDrive = 'hold' | 'stick';

export interface TouchSettings {
  mode: TouchMode;
  drive: TouchDrive;
  /** 0.8 .. 1.3 */
  size: number;
}

const STORAGE_KEY = 'nk_touch_v1';
const HINT_KEY = 'nk_touch_hint_v1';
const DEFAULTS: TouchSettings = { mode: 'auto', drive: 'hold', size: 1 };

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}

export function loadTouchSettings(): TouchSettings {
  try {
    const raw = JSON.parse(localStorage.getItem(STORAGE_KEY) || 'null') as Partial<TouchSettings> | null;
    if (raw && typeof raw === 'object') {
      return {
        mode: raw.mode === 'on' || raw.mode === 'off' ? raw.mode : 'auto',
        drive: raw.drive === 'stick' ? 'stick' : 'hold',
        size: clamp(Number(raw.size) || 1, 0.8, 1.3),
      };
    }
  } catch {
    /* storage blocked */
  }
  return { ...DEFAULTS };
}

function saveTouchSettings(s: TouchSettings): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(s));
  } catch {
    /* storage blocked */
  }
}

const ICONS = {
  jump: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 14.5 12 8.5l6 6" /></svg>',
  drift: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 16.5a8 8 0 0 1 13.2-7.6" /><path d="M18.8 4.5v4.8H14" /></svg>',
  cam: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="7.5" /><circle class="tc-cam-dot" cx="12" cy="12" r="2.6" /></svg>',
  fullscreen: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5" /></svg>',
};

/** Fraction of the stick radius that already gives full input on an axis, so diagonals reach 1. */
const STICK_FULL = 0.78;
const STICK_DEADZONE = 0.08;

function capture(el: HTMLElement, pointerId: number): void {
  try {
    el.setPointerCapture(pointerId);
  } catch {
    /* pointer already gone */
  }
}

type FsDoc = Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => Promise<void> };
type FsEl = HTMLElement & { webkitRequestFullscreen?: () => Promise<void> };

/**
 * On-screen controls for phones and tablets: a floating joystick on the left half of the screen,
 * and a thumb arc of buttons on the right (Jump, Boost with the boost meter, Drift / Air roll, Ball cam).
 * Feeds InputManager directly, so physics sees touch exactly like a keyboard or pad.
 */
export class TouchControls {
  settings: TouchSettings;
  /** Called when the controls appear or disappear (not when a menu temporarily covers them). */
  onActiveChange?: (active: boolean) => void;

  private layer: HTMLElement;
  private zone: HTMLElement;
  private stick: HTMLElement;
  private knob: HTMLElement;
  private stickBase: HTMLElement;
  private hint: HTMLElement;
  private rotateEl: HTMLElement;
  private fsBtn: HTMLElement | null = null;
  private btns: Record<TouchButtonId, HTMLElement>;
  private boostVal: HTMLElement;
  private boostArc: SVGCircleElement;
  private driftLabel: HTMLElement;

  private stickId: number | null = null;
  private originX = 0;
  private originY = 0;
  private btnPointers = new Map<number, TouchButtonId>();
  private pressed = new Set<TouchButtonId>();
  private btnCircles: Array<{ id: TouchButtonId; x: number; y: number; r: number }> = [];

  private lastWasTouch: boolean;
  private active = false;
  private suspended = false;
  private hintDone = false;

  private lastBoost = -1;
  private lastInf: boolean | null = null;
  private lastLow: boolean | null = null;
  private lastCam: boolean | null = null;
  private lastAir: boolean | null = null;

  constructor(parent: HTMLElement, private readonly input: InputManager) {
    this.settings = loadTouchSettings();
    this.lastWasTouch = window.matchMedia?.('(pointer: coarse)').matches ?? false;
    try {
      this.hintDone = localStorage.getItem(HINT_KEY) === '1';
    } catch {
      /* storage blocked */
    }

    const canFullscreen =
      !!(document.fullscreenEnabled || (document as Document & { webkitFullscreenEnabled?: boolean }).webkitFullscreenEnabled) &&
      !window.matchMedia?.('(display-mode: fullscreen), (display-mode: standalone)').matches;

    this.layer = document.createElement('div');
    this.layer.className = 'tc-layer is-hidden';
    this.layer.setAttribute('aria-hidden', 'true');
    this.layer.innerHTML = `
      <div class="tc-zone"></div>
      <div class="tc-stick is-idle">
        <div class="tc-stick-base"></div>
        <div class="tc-stick-knob"></div>
        <span class="tc-hint">Hold to drive, slide to steer</span>
      </div>
      <div class="tc-btn tc-jump" data-btn="jump">${ICONS.jump}<span class="tc-label">Jump</span></div>
      <div class="tc-btn tc-boost" data-btn="boost">
        <svg class="tc-ring" viewBox="0 0 100 100" aria-hidden="true">
          <defs>
            <mask id="tc-ring-mask" maskUnits="userSpaceOnUse" x="0" y="0" width="100" height="100">
              <circle cx="50" cy="50" r="46" fill="none" stroke="#fff" stroke-width="6" pathLength="100" stroke-dasharray="8.4 1.6" />
            </mask>
          </defs>
          <g mask="url(#tc-ring-mask)">
            <circle class="tc-ring-track" cx="50" cy="50" r="46" pathLength="100" />
            <circle class="tc-ring-arc" cx="50" cy="50" r="46" pathLength="100" stroke-dasharray="100 100" stroke-dashoffset="0" />
          </g>
        </svg>
        <span class="tc-boost-val">100</span><span class="tc-label">Boost</span>
      </div>
      <div class="tc-btn tc-drift" data-btn="drift">${ICONS.drift}<span class="tc-label">Drift</span></div>
      <div class="tc-btn tc-cam" data-btn="cam">${ICONS.cam}<span class="tc-label">Ball cam</span></div>
      ${canFullscreen ? `<div class="tc-fs" role="button" title="Full screen">${ICONS.fullscreen}</div>` : ''}
      <div class="tc-rotate">Turn your phone sideways for more room</div>
    `;
    parent.appendChild(this.layer);

    this.zone = this.layer.querySelector('.tc-zone')!;
    this.stick = this.layer.querySelector('.tc-stick')!;
    this.knob = this.layer.querySelector('.tc-stick-knob')!;
    this.stickBase = this.layer.querySelector('.tc-stick-base')!;
    this.hint = this.layer.querySelector('.tc-hint')!;
    this.rotateEl = this.layer.querySelector('.tc-rotate')!;
    this.boostVal = this.layer.querySelector('.tc-boost-val')!;
    this.boostArc = this.layer.querySelector('.tc-ring-arc')!;
    this.btns = {
      jump: this.layer.querySelector('.tc-jump')!,
      boost: this.layer.querySelector('.tc-boost')!,
      drift: this.layer.querySelector('.tc-drift')!,
      cam: this.layer.querySelector('.tc-cam')!,
    };
    this.driftLabel = this.btns.drift.querySelector('.tc-label')!;
    if (this.hintDone) this.hint.remove();

    this.bindStick();
    this.bindButtons();
    this.fsBtn = this.layer.querySelector('.tc-fs');
    this.fsBtn?.addEventListener('pointerup', (e) => {
      e.preventDefault();
      this.toggleFullscreen();
    });

    // iOS: stop long-press callouts, the magnifier and double-tap zoom on the controls
    for (const ev of ['touchstart', 'touchmove'] as const) {
      this.layer.addEventListener(ev, (e) => { if (e.cancelable) e.preventDefault(); }, { passive: false });
    }
    this.layer.addEventListener('contextmenu', (e) => e.preventDefault());
    document.addEventListener('gesturestart', (e) => { if (this.active) e.preventDefault(); });

    // Auto mode follows the last thing the player touched: the screen, or a keyboard/mouse
    window.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'touch' || e.pointerType === 'pen') {
        this.lastWasTouch = true;
        this.input.markTouchUsed();
      } else if (e.pointerType === 'mouse') {
        this.lastWasTouch = false;
      }
      this.refresh();
    }, true);
    window.addEventListener('keydown', (e) => {
      const t = e.target;
      if (t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement) return;
      if (e.key === 'Shift' || e.key === 'Control' || e.key === 'Alt' || e.key === 'Meta') return;
      this.lastWasTouch = false;
      this.refresh();
    }, true);
    window.addEventListener('blur', () => this.releaseAll());
    window.addEventListener('resize', () => this.updateRotateHint());
    this.applySize();
    this.refresh();
  }

  get isActive(): boolean {
    return this.active;
  }

  setSettings(s: TouchSettings): void {
    this.settings = { mode: s.mode, drive: s.drive, size: clamp(s.size, 0.8, 1.3) };
    saveTouchSettings(this.settings);
    this.applySize();
    this.refresh();
  }

  /** A menu, the garage or a replay theater is covering the game: hide the controls and let go. */
  setSuspended(suspended: boolean): void {
    if (suspended === this.suspended) return;
    this.suspended = suspended;
    if (suspended) this.releaseAll();
    this.layer.classList.toggle('is-suspended', suspended);
  }

  /** Per frame: boost meter, ball cam state, and the Drift / Air roll label. */
  update(boost: number, infinite: boolean, ballCam: boolean, onGround: boolean): void {
    if (!this.active) return;
    // Auto mode hides the controls once a gamepad takes over, and brings them back on the next touch
    if (this.settings.mode === 'auto' && this.input.usingGamepad && this.pressed.size === 0 && this.stickId === null) {
      this.refresh();
      return;
    }
    const b = Math.ceil(clamp(boost, 0, 100));
    if (infinite !== this.lastInf) {
      this.lastInf = infinite;
      this.btns.boost.classList.toggle('is-infinite', infinite);
      if (infinite) {
        this.boostVal.textContent = '∞';
        this.boostArc.style.strokeDashoffset = '0';
      } else {
        this.lastBoost = -1;
      }
    }
    if (!infinite && b !== this.lastBoost) {
      this.lastBoost = b;
      this.boostVal.textContent = String(b);
      this.boostArc.style.strokeDashoffset = String(100 - b);
    }
    const low = !infinite && b < 20;
    if (low !== this.lastLow) {
      this.lastLow = low;
      this.btns.boost.classList.toggle('is-low', low);
    }
    if (ballCam !== this.lastCam) {
      this.lastCam = ballCam;
      this.btns.cam.classList.toggle('is-on', ballCam);
    }
    const air = !onGround;
    if (air !== this.lastAir) {
      this.lastAir = air;
      this.driftLabel.textContent = air ? 'Air roll' : 'Drift';
    }
  }

  // ---------------- visibility ----------------

  private refresh(): void {
    const m = this.settings.mode;
    const want = m === 'on' || (m === 'auto' && this.lastWasTouch && !this.input.usingGamepad);
    if (want === this.active) return;
    this.active = want;
    if (!want) this.releaseAll();
    this.layer.classList.toggle('is-hidden', !want);
    document.body.classList.toggle('nk-touch', want);
    this.updateRotateHint();
    this.onActiveChange?.(want);
  }

  private applySize(): void {
    this.layer.style.setProperty('--tc-user', String(this.settings.size));
    if (this.hint.isConnected) {
      this.hint.textContent = this.settings.drive === 'hold' ? 'Hold to drive, slide to steer' : 'Push up to drive, slide to steer';
    }
  }

  private updateRotateHint(): void {
    const portraitPhone = window.innerHeight > window.innerWidth && window.innerWidth < 600;
    this.rotateEl.classList.toggle('is-shown', this.active && portraitPhone);
  }

  private toggleFullscreen(): void {
    const doc = document as FsDoc;
    const el = document.documentElement as FsEl;
    const inFs = !!(doc.fullscreenElement || doc.webkitFullscreenElement);
    if (inFs) {
      (doc.exitFullscreen?.() ?? doc.webkitExitFullscreen?.())?.catch(() => {});
      return;
    }
    const req = el.requestFullscreen?.({ navigationUI: 'hide' }) ?? el.webkitRequestFullscreen?.();
    Promise.resolve(req)
      .then(() => {
        const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
        return o?.lock?.('landscape');
      })
      .catch(() => {});
  }

  private releaseAll(): void {
    if (this.stickId !== null) this.endStick();
    if (this.pressed.size) {
      for (const id of this.pressed) {
        this.btns[id].classList.remove('is-down');
        this.input.setTouchButton(id, false);
      }
      this.pressed.clear();
    }
    this.btnPointers.clear();
    this.input.clearTouch();
  }

  // ---------------- joystick ----------------

  private stickRadius(): number {
    // the drawn size (portrait phones draw the controls a little smaller than the setting)
    const w = this.stickBase.getBoundingClientRect().width;
    return w > 0 ? w / 2 : 66 * this.settings.size;
  }

  private placeStick(cx: number, cy: number, kx: number, ky: number): void {
    this.stick.style.transform = `translate(${cx}px, ${cy}px)`;
    this.knob.style.transform = `translate(${kx}px, ${ky}px)`;
  }

  private bindStick(): void {
    this.zone.addEventListener('pointerdown', (e) => {
      if (this.stickId !== null) return;
      e.preventDefault();
      this.stickId = e.pointerId;
      capture(this.zone, e.pointerId);
      const R = this.stickRadius();
      // the stick appears under the thumb, kept fully on screen
      this.originX = clamp(e.clientX, R + 10, window.innerWidth - R - 10);
      this.originY = clamp(e.clientY, R + 10, window.innerHeight - R - 10);
      this.stick.classList.remove('is-idle');
      this.stick.classList.add('is-live');
      this.moveStick(e.clientX, e.clientY);
      if (!this.hintDone) {
        this.hintDone = true;
        this.hint.remove();
        try {
          localStorage.setItem(HINT_KEY, '1');
        } catch {
          /* storage blocked */
        }
      }
    });
    this.zone.addEventListener('pointermove', (e) => {
      if (e.pointerId !== this.stickId) return;
      this.moveStick(e.clientX, e.clientY);
    });
    const end = (e: PointerEvent) => {
      if (e.pointerId === this.stickId) this.endStick();
    };
    this.zone.addEventListener('pointerup', end);
    this.zone.addEventListener('pointercancel', end);
    this.zone.addEventListener('lostpointercapture', end);
  }

  private moveStick(px: number, py: number): void {
    const R = this.stickRadius();
    let dx = px - this.originX;
    let dy = py - this.originY;
    let d = Math.hypot(dx, dy);
    // drag past the rim and the stick follows the thumb, so it never runs out of travel
    const follow = R * 1.25;
    if (d > follow) {
      const k = (d - follow) / d;
      this.originX += dx * k;
      this.originY += dy * k;
      dx = px - this.originX;
      dy = py - this.originY;
      d = follow;
    }
    const lim = d > R ? R / d : 1;
    this.placeStick(this.originX, this.originY, dx * lim, dy * lim);

    const full = R * STICK_FULL;
    let x = clamp(dx / full, -1, 1);
    let y = clamp(dy / full, -1, 1);
    const mag = Math.hypot(dx, dy) / full;
    if (mag < STICK_DEADZONE) {
      x = 0;
      y = 0;
    }
    this.input.setTouchStick(x, y, true, this.settings.drive === 'hold');
  }

  private endStick(): void {
    this.stickId = null;
    this.stick.classList.remove('is-live');
    this.stick.classList.add('is-idle');
    this.stick.style.transform = '';
    this.knob.style.transform = '';
    this.input.setTouchStick(0, 0, false, this.settings.drive === 'hold');
  }

  // ---------------- buttons ----------------

  private bindButtons(): void {
    for (const id of Object.keys(this.btns) as TouchButtonId[]) {
      const el = this.btns[id];
      el.addEventListener('pointerdown', (e) => {
        e.preventDefault();
        capture(el, e.pointerId);
        this.measureButtons();
        this.btnPointers.set(e.pointerId, id);
        this.syncButtons();
      });
      // a thumb can slide from one button onto another (boost -> jump) without lifting
      el.addEventListener('pointermove', (e) => {
        const cur = this.btnPointers.get(e.pointerId);
        if (!cur) return;
        const next = this.buttonAt(e.clientX, e.clientY, cur);
        if (next !== cur) {
          this.btnPointers.set(e.pointerId, next);
          this.syncButtons();
        }
      });
      const end = (e: PointerEvent) => {
        if (!this.btnPointers.delete(e.pointerId)) return;
        this.syncButtons();
      };
      el.addEventListener('pointerup', end);
      el.addEventListener('pointercancel', end);
      el.addEventListener('lostpointercapture', end);
    }
  }

  private measureButtons(): void {
    this.btnCircles = (Object.keys(this.btns) as TouchButtonId[]).map((id) => {
      const r = this.btns[id].getBoundingClientRect();
      return { id, x: r.left + r.width / 2, y: r.top + r.height / 2, r: r.width / 2 };
    });
  }

  /** Which button a sliding thumb is on. It keeps its button until it reaches another one or strays well away. */
  private buttonAt(x: number, y: number, current: TouchButtonId): TouchButtonId {
    let best: TouchButtonId | null = null;
    let bestD = Infinity;
    for (const c of this.btnCircles) {
      const d = Math.hypot(x - c.x, y - c.y) / c.r;
      if (d < 1.05 && d < bestD) {
        best = c.id;
        bestD = d;
      }
    }
    return best ?? current;
  }

  private syncButtons(): void {
    const now = new Set(this.btnPointers.values());
    for (const id of Object.keys(this.btns) as TouchButtonId[]) {
      const on = now.has(id);
      if (on === this.pressed.has(id)) continue;
      if (on) this.pressed.add(id);
      else this.pressed.delete(id);
      this.btns[id].classList.toggle('is-down', on);
      this.input.setTouchButton(id, on);
      if (on && (id === 'jump' || id === 'boost') && this.input.hapticScale > 0 && 'vibrate' in navigator) {
        try {
          navigator.vibrate(id === 'jump' ? 12 : 6);
        } catch {
          /* not allowed */
        }
      }
    }
  }
}
