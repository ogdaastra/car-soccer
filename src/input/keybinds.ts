import type { CameraSettings } from '../render/cameraController';
import type { GraphicsQuality } from '../ui/settingsDrawer';
import { detailForPreset, sanitizeDetail, TIMES_OF_DAY, type GraphicsDetail, type TimeOfDay } from '../render/graphicsSettings';

export type InputToken =
  | { kind: 'key'; code: string }
  | { kind: 'mouse'; button: 0 | 1 | 2 | 3 | 4 }
  | { kind: 'gpButton'; index: number }
  | { kind: 'gpAxis'; index: number; sign: -1 | 1 };

export type ActionCategory = 'Driving' | 'Core' | 'Aerial' | 'Camera' | 'Free Play' | 'Debug';
export type ActionKind = 'analog' | 'digital' | 'edge';
export type ActionDomain = 'ground' | 'air' | 'camera' | 'system' | 'always';

export type ActionId =
  | 'driveForward'
  | 'driveBackward'
  | 'steerLeft'
  | 'steerRight'
  | 'jump'
  | 'boost'
  | 'powerslide'
  | 'airPitchDown'
  | 'airPitchUp'
  | 'airYawLeft'
  | 'airYawRight'
  | 'airRoll'
  | 'airRollLeft'
  | 'airRollRight'
  | 'ballCam'
  | 'rearView'
  | 'swivelLeft'
  | 'swivelRight'
  | 'swivelUp'
  | 'swivelDown'
  | 'resetShot'
  | 'fpDribble'
  | 'fpPass'
  | 'fpPop'
  | 'fpShot'
  | 'fpWall'
  | 'fpAerialPass'
  | 'fpPossession'
  | 'toggleDebug';

export interface ActionDef {
  id: ActionId;
  label: string;
  shortLabel: string;
  category: ActionCategory;
  kind: ActionKind;
  domain: ActionDomain;
}

export interface ActionBindingSlots {
  kbmPrimary: InputToken | null;
  kbmSecondary: InputToken | null;
  gpPrimary: InputToken | null;
}

export type KeybindMap = Record<ActionId, ActionBindingSlots>;
export type BindSlotName = keyof ActionBindingSlots;
export type BindPresetId = 'hybrid' | 'classic_kbm' | 'keyboard_only' | 'modern_kbm' | 'pro_gamepad';

export interface InputSettings {
  deadzoneShape: 'cross' | 'circle';
  controllerDeadzone: number; // RL range 0.00..0.75 (default 0.07)
  dodgeDeadzone: number;      // RL range 0.10..1.00 (default 0.50)
  steerSensitivity: number;   // RL range 1.0..10.0 (default 1.30)
  aerialSensitivity: number;  // RL range 1.0..10.0 (default 1.30)
  mouseButtonsEnabled: boolean;
  airPitchSafety: boolean;    // RL KBM PlayerController_TA.ApplyAirPitchSafety (default true)
}

export interface PersistedLabSettingsV1 {
  version: 1;
  camera: CameraSettings;
  input: InputSettings;
  keybinds: KeybindMap;
  practice: {
    carBodyIndex: number;
    carPaintIndex: number;
    graphicsQuality: GraphicsQuality;
    graphicsDetail?: GraphicsDetail;
    mapTheme: 'day' | 'night' | 'neon' | 'snow';
    timeOfDay?: TimeOfDay;
    gameMode: 'soccar' | 'heatseeker' | 'dropshot' | 'snowday' | 'hoops';
    autoGoalReplay: boolean;
    infiniteBoost: boolean;
    soundEnabled: boolean;
    showTelemetry: boolean;
    lockToWindow: boolean;
  };
}

export const STORAGE_KEY = 'rl_physics_lab_v1';

export const ACTION_DEFS: readonly ActionDef[] = [
  { id: 'driveForward', label: 'Drive Forward (Throttle)', shortLabel: 'Forward', category: 'Driving', kind: 'analog', domain: 'ground' },
  { id: 'driveBackward', label: 'Drive Backwards (Brake)', shortLabel: 'Reverse', category: 'Driving', kind: 'analog', domain: 'ground' },
  { id: 'steerLeft', label: 'Steer Left', shortLabel: 'Left', category: 'Driving', kind: 'analog', domain: 'ground' },
  { id: 'steerRight', label: 'Steer Right', shortLabel: 'Right', category: 'Driving', kind: 'analog', domain: 'ground' },

  { id: 'jump', label: 'Jump / Double Jump / Dodge', shortLabel: 'Jump', category: 'Core', kind: 'digital', domain: 'always' },
  { id: 'boost', label: 'Boost', shortLabel: 'Boost', category: 'Core', kind: 'digital', domain: 'always' },
  { id: 'powerslide', label: 'Powerslide (Drift)', shortLabel: 'Drift', category: 'Core', kind: 'digital', domain: 'ground' },

  { id: 'airPitchDown', label: 'Air Pitch Down (Nose Down)', shortLabel: 'Pitch Down', category: 'Aerial', kind: 'analog', domain: 'air' },
  { id: 'airPitchUp', label: 'Air Pitch Up (Nose Up)', shortLabel: 'Pitch Up', category: 'Aerial', kind: 'analog', domain: 'air' },
  { id: 'airYawLeft', label: 'Air Yaw Left', shortLabel: 'Yaw Left', category: 'Aerial', kind: 'analog', domain: 'air' },
  { id: 'airYawRight', label: 'Air Yaw Right', shortLabel: 'Yaw Right', category: 'Aerial', kind: 'analog', domain: 'air' },
  { id: 'airRoll', label: 'Air Roll (Free Modifier)', shortLabel: 'Free Roll', category: 'Aerial', kind: 'digital', domain: 'air' },
  { id: 'airRollLeft', label: 'Air Roll Left (DAR-L)', shortLabel: 'DAR Left', category: 'Aerial', kind: 'digital', domain: 'air' },
  { id: 'airRollRight', label: 'Air Roll Right (DAR-R)', shortLabel: 'DAR Right', category: 'Aerial', kind: 'digital', domain: 'air' },

  { id: 'ballCam', label: 'Ball Cam (Toggle / Hold)', shortLabel: 'Ball Cam', category: 'Camera', kind: 'digital', domain: 'camera' },
  { id: 'rearView', label: 'Rear View (Hold)', shortLabel: 'Rear View', category: 'Camera', kind: 'digital', domain: 'camera' },
  { id: 'swivelLeft', label: 'Camera Swivel Left', shortLabel: 'Swivel L', category: 'Camera', kind: 'analog', domain: 'camera' },
  { id: 'swivelRight', label: 'Camera Swivel Right', shortLabel: 'Swivel R', category: 'Camera', kind: 'analog', domain: 'camera' },
  { id: 'swivelUp', label: 'Camera Swivel Up', shortLabel: 'Swivel U', category: 'Camera', kind: 'analog', domain: 'camera' },
  { id: 'swivelDown', label: 'Camera Swivel Down', shortLabel: 'Swivel D', category: 'Camera', kind: 'analog', domain: 'camera' },

  { id: 'resetShot', label: 'Reset Shot / Kickoff', shortLabel: 'Reset', category: 'Free Play', kind: 'edge', domain: 'system' },
  { id: 'fpDribble', label: 'Start Dribble', shortLabel: 'Dribble', category: 'Free Play', kind: 'edge', domain: 'system' },
  { id: 'fpPass', label: 'Pass Ball', shortLabel: 'Pass', category: 'Free Play', kind: 'edge', domain: 'system' },
  { id: 'fpPop', label: 'Pop / Launch Ball', shortLabel: 'Pop', category: 'Free Play', kind: 'edge', domain: 'system' },
  { id: 'fpShot', label: 'Defend Shot', shortLabel: 'Shot', category: 'Free Play', kind: 'edge', domain: 'system' },
  { id: 'fpWall', label: 'Wall-to-Air Setup', shortLabel: 'Wall', category: 'Free Play', kind: 'edge', domain: 'system' },
  { id: 'fpAerialPass', label: 'Aerial Redirect Pass', shortLabel: 'Aerial', category: 'Free Play', kind: 'edge', domain: 'system' },
  { id: 'fpPossession', label: 'Take Possession', shortLabel: 'Possess', category: 'Free Play', kind: 'edge', domain: 'system' },

  { id: 'toggleDebug', label: 'Toggle Hitbox & Wheel Rays', shortLabel: 'Hitbox', category: 'Debug', kind: 'edge', domain: 'system' },
] as const;

const ACTION_DEF_MAP: Record<ActionId, ActionDef> = Object.fromEntries(
  ACTION_DEFS.map((d) => [d.id, d])
) as Record<ActionId, ActionDef>;

const K = (code: string): InputToken => ({ kind: 'key', code });
const M = (button: 0 | 1 | 2 | 3 | 4): InputToken => ({ kind: 'mouse', button });
const B = (index: number): InputToken => ({ kind: 'gpButton', index });
const A = (index: number, sign: -1 | 1): InputToken => ({ kind: 'gpAxis', index, sign });

export function createDefaultKeybinds(): KeybindMap {
  return {
    driveForward: { kbmPrimary: K('KeyW'), kbmSecondary: K('ArrowUp'), gpPrimary: B(7) },
    driveBackward: { kbmPrimary: K('KeyS'), kbmSecondary: K('ArrowDown'), gpPrimary: B(6) },
    steerLeft: { kbmPrimary: K('KeyA'), kbmSecondary: K('ArrowLeft'), gpPrimary: A(0, -1) },
    steerRight: { kbmPrimary: K('KeyD'), kbmSecondary: K('ArrowRight'), gpPrimary: A(0, 1) },

    jump: { kbmPrimary: K('Space'), kbmSecondary: M(2), gpPrimary: B(0) },
    boost: { kbmPrimary: K('KeyJ'), kbmSecondary: M(0), gpPrimary: B(1) },
    powerslide: { kbmPrimary: K('ShiftLeft'), kbmSecondary: null, gpPrimary: B(2) },

    airPitchDown: { kbmPrimary: K('KeyW'), kbmSecondary: K('ArrowUp'), gpPrimary: A(1, -1) },
    airPitchUp: { kbmPrimary: K('KeyS'), kbmSecondary: K('ArrowDown'), gpPrimary: A(1, 1) },
    airYawLeft: { kbmPrimary: K('KeyA'), kbmSecondary: K('ArrowLeft'), gpPrimary: A(0, -1) },
    airYawRight: { kbmPrimary: K('KeyD'), kbmSecondary: K('ArrowRight'), gpPrimary: A(0, 1) },
    airRoll: { kbmPrimary: K('ShiftLeft'), kbmSecondary: null, gpPrimary: B(2) },
    airRollLeft: { kbmPrimary: K('KeyQ'), kbmSecondary: null, gpPrimary: B(4) },
    airRollRight: { kbmPrimary: K('KeyE'), kbmSecondary: null, gpPrimary: B(5) },

    ballCam: { kbmPrimary: K('KeyF'), kbmSecondary: K('KeyC'), gpPrimary: B(3) },
    rearView: { kbmPrimary: K('KeyV'), kbmSecondary: M(1), gpPrimary: B(11) },
    swivelLeft: { kbmPrimary: null, kbmSecondary: null, gpPrimary: A(2, -1) },
    swivelRight: { kbmPrimary: null, kbmSecondary: null, gpPrimary: A(2, 1) },
    swivelUp: { kbmPrimary: null, kbmSecondary: null, gpPrimary: A(3, -1) },
    swivelDown: { kbmPrimary: null, kbmSecondary: null, gpPrimary: A(3, 1) },

    resetShot: { kbmPrimary: K('KeyR'), kbmSecondary: K('Backspace'), gpPrimary: B(8) },
    fpDribble: { kbmPrimary: K('Digit1'), kbmSecondary: null, gpPrimary: B(12) },
    fpPass: { kbmPrimary: K('Digit2'), kbmSecondary: null, gpPrimary: B(14) },
    fpPop: { kbmPrimary: K('Digit3'), kbmSecondary: null, gpPrimary: B(13) },
    fpShot: { kbmPrimary: K('Digit4'), kbmSecondary: null, gpPrimary: B(15) },
    fpWall: { kbmPrimary: K('Digit5'), kbmSecondary: null, gpPrimary: null },
    fpAerialPass: { kbmPrimary: K('Digit6'), kbmSecondary: null, gpPrimary: null },
    fpPossession: { kbmPrimary: K('Digit7'), kbmSecondary: null, gpPrimary: null },

    toggleDebug: { kbmPrimary: K('KeyH'), kbmSecondary: null, gpPrimary: null },
  };
}

export function cloneKeybinds(map: KeybindMap): KeybindMap {
  const out = {} as KeybindMap;
  for (const def of ACTION_DEFS) {
    const src = map[def.id];
    out[def.id] = {
      kbmPrimary: src.kbmPrimary ? { ...src.kbmPrimary } : null,
      kbmSecondary: src.kbmSecondary ? { ...src.kbmSecondary } : null,
      gpPrimary: src.gpPrimary ? { ...src.gpPrimary } : null,
    };
  }
  return out;
}

export function applyBindPreset(current: KeybindMap, preset: BindPresetId): KeybindMap {
  const next = cloneKeybinds(current);
  if (preset === 'hybrid') {
    return createDefaultKeybinds();
  }
  if (preset === 'classic_kbm') {
    const def = createDefaultKeybinds();
    for (const d of ACTION_DEFS) {
      next[d.id].kbmPrimary = def[d.id].kbmPrimary;
      next[d.id].kbmSecondary = def[d.id].kbmSecondary;
    }
    next.jump = { ...next.jump, kbmPrimary: M(2), kbmSecondary: null };
    next.boost = { ...next.boost, kbmPrimary: M(0), kbmSecondary: null };
    next.ballCam = { ...next.ballCam, kbmPrimary: K('Space'), kbmSecondary: K('KeyF') };
    next.rearView = { ...next.rearView, kbmPrimary: M(1), kbmSecondary: K('KeyV') };
    next.powerslide = { ...next.powerslide, kbmPrimary: K('ShiftLeft'), kbmSecondary: null };
    next.airRoll = { ...next.airRoll, kbmPrimary: K('ShiftLeft'), kbmSecondary: null };
    next.resetShot = { ...next.resetShot, kbmPrimary: K('Backspace'), kbmSecondary: K('KeyR') };
    return next;
  }
  if (preset === 'keyboard_only') {
    const def = createDefaultKeybinds();
    for (const d of ACTION_DEFS) {
      next[d.id].kbmPrimary = def[d.id].kbmPrimary;
      next[d.id].kbmSecondary = def[d.id].kbmSecondary;
    }
    next.jump = { ...next.jump, kbmPrimary: K('Space'), kbmSecondary: K('KeyK') };
    next.boost = { ...next.boost, kbmPrimary: K('KeyJ'), kbmSecondary: K('ShiftRight') };
    next.ballCam = { ...next.ballCam, kbmPrimary: K('KeyF'), kbmSecondary: K('KeyC') };
    next.rearView = { ...next.rearView, kbmPrimary: K('KeyV'), kbmSecondary: null };
    return next;
  }
  if (preset === 'modern_kbm') {
    const def = createDefaultKeybinds();
    for (const d of ACTION_DEFS) {
      next[d.id].kbmPrimary = def[d.id].kbmPrimary;
      next[d.id].kbmSecondary = def[d.id].kbmSecondary;
    }
    next.jump = { ...next.jump, kbmPrimary: K('Space'), kbmSecondary: M(0) };
    next.boost = { ...next.boost, kbmPrimary: K('ShiftLeft'), kbmSecondary: null };
    next.powerslide = { ...next.powerslide, kbmPrimary: M(2), kbmSecondary: null };
    next.airRoll = { ...next.airRoll, kbmPrimary: M(2), kbmSecondary: null };
    next.ballCam = { ...next.ballCam, kbmPrimary: M(1), kbmSecondary: K('KeyF') };
    next.rearView = { ...next.rearView, kbmPrimary: K('ControlLeft'), kbmSecondary: K('KeyV') };
    return next;
  }
  // pro_gamepad: only updates gamepad slots (RB Boost, LB Drift+FreeAirRoll, X DAR-L, B DAR-R)
  next.jump.gpPrimary = B(0);
  next.boost.gpPrimary = B(5);
  next.powerslide.gpPrimary = B(4);
  next.airRoll.gpPrimary = B(4);
  next.airRollLeft.gpPrimary = B(2);
  next.airRollRight.gpPrimary = B(1);
  next.ballCam.gpPrimary = B(3);
  next.rearView.gpPrimary = B(11);
  next.driveForward.gpPrimary = B(7);
  next.driveBackward.gpPrimary = B(6);
  return next;
}

export function tokensEqual(a: InputToken | null, b: InputToken | null): boolean {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === 'key' && b.kind === 'key') return a.code === b.code;
  if (a.kind === 'mouse' && b.kind === 'mouse') return a.button === b.button;
  if (a.kind === 'gpButton' && b.kind === 'gpButton') return a.index === b.index;
  if (a.kind === 'gpAxis' && b.kind === 'gpAxis') return a.index === b.index && a.sign === b.sign;
  return false;
}

export function classifySharedBinding(a: ActionId, b: ActionId): 'compatible' | 'conflict' {
  const da = ACTION_DEF_MAP[a].domain;
  const db = ACTION_DEF_MAP[b].domain;
  if ((da === 'ground' && db === 'air') || (da === 'air' && db === 'ground')) {
    return 'compatible';
  }
  return 'conflict';
}

export interface SharedBindInfo {
  otherAction: ActionId;
  otherLabel: string;
  kind: 'compatible' | 'conflict';
}

export function findSharedBindings(map: KeybindMap, actionId: ActionId, token: InputToken | null): SharedBindInfo[] {
  if (!token) return [];
  const results: SharedBindInfo[] = [];
  for (const def of ACTION_DEFS) {
    if (def.id === actionId) continue;
    const slots = map[def.id];
    if (
      tokensEqual(slots.kbmPrimary, token) ||
      tokensEqual(slots.kbmSecondary, token) ||
      tokensEqual(slots.gpPrimary, token)
    ) {
      results.push({
        otherAction: def.id,
        otherLabel: def.shortLabel,
        kind: classifySharedBinding(actionId, def.id),
      });
    }
  }
  return results;
}

export function detectGamepadStyle(name: string): 'xbox' | 'ps' {
  return /dualsense|dualshock|054c|sony|playstation|ps4|ps5/i.test(name) ? 'ps' : 'xbox';
}

const XBOX_BTNS = [
  'A', 'B', 'X', 'Y', 'LB', 'RB', 'LT', 'RT',
  'View', 'Menu', 'L3', 'R3', 'D↑', 'D↓', 'D←', 'D→', 'Guide', 'Touch',
];
const PS_BTNS = [
  '✕', '○', '□', '△', 'L1', 'R1', 'L2', 'R2',
  'Share', 'Opts', 'L3', 'R3', 'D↑', 'D↓', 'D←', 'D→', 'PS', 'Pad',
];

export function formatInputToken(token: InputToken | null, gpStyle: 'xbox' | 'ps' = 'xbox'): string {
  if (!token) return '—';
  if (token.kind === 'key') {
    const c = token.code;
    if (c.startsWith('Key')) return c.slice(3);
    if (c.startsWith('Digit')) return c.slice(5);
    if (c.startsWith('Numpad')) return `Num ${c.slice(6)}`;
    switch (c) {
      case 'ShiftLeft': return 'LShift';
      case 'ShiftRight': return 'RShift';
      case 'ControlLeft': return 'LCtrl';
      case 'ControlRight': return 'RCtrl';
      case 'AltLeft': return 'LAlt';
      case 'AltRight': return 'RAlt';
      case 'ArrowUp': return '↑';
      case 'ArrowDown': return '↓';
      case 'ArrowLeft': return '←';
      case 'ArrowRight': return '→';
      case 'Space': return 'Space';
      case 'Backspace': return 'Bksp';
      case 'Tab': return 'Tab';
      case 'Enter': return 'Enter';
      case 'BracketLeft': return '[';
      case 'BracketRight': return ']';
      case 'Backquote': return '`';
      case 'Minus': return '-';
      case 'Equal': return '=';
      case 'Comma': return ',';
      case 'Period': return '.';
      case 'Slash': return '/';
      case 'Semicolon': return ';';
      case 'Quote': return "'";
      default: return c;
    }
  }
  if (token.kind === 'mouse') {
    switch (token.button) {
      case 0: return 'LMB';
      case 1: return 'MMB';
      case 2: return 'RMB';
      case 3: return 'M4';
      case 4: return 'M5';
    }
  }
  if (token.kind === 'gpButton') {
    const labels = gpStyle === 'ps' ? PS_BTNS : XBOX_BTNS;
    return labels[token.index] ?? `Btn ${token.index}`;
  }
  // gpAxis
  if (token.index === 0) return token.sign < 0 ? 'LS ←' : 'LS →';
  if (token.index === 1) return token.sign < 0 ? 'LS ↑' : 'LS ↓';
  if (token.index === 2) return token.sign < 0 ? 'RS ←' : 'RS →';
  if (token.index === 3) return token.sign < 0 ? 'RS ↑' : 'RS ↓';
  return `Axis ${token.index}${token.sign < 0 ? '-' : '+'}`;
}

export function formatActionPrimaryKbm(map: KeybindMap, actionId: ActionId): string {
  const s = map[actionId];
  if (s.kbmPrimary) return formatInputToken(s.kbmPrimary);
  if (s.kbmSecondary) return formatInputToken(s.kbmSecondary);
  return '—';
}

export function formatActionKbmPair(map: KeybindMap, actionId: ActionId): string {
  const s = map[actionId];
  const a = s.kbmPrimary ? formatInputToken(s.kbmPrimary) : '';
  const b = s.kbmSecondary ? formatInputToken(s.kbmSecondary) : '';
  if (a && b) return `${a} / ${b}`;
  return a || b || 'Unbound';
}

function isValidToken(v: unknown): v is InputToken {
  if (!v || typeof v !== 'object') return false;
  const o = v as Record<string, unknown>;
  if (o.kind === 'key') return typeof o.code === 'string' && o.code.length > 0 && o.code.length < 40;
  if (o.kind === 'mouse') return typeof o.button === 'number' && o.button >= 0 && o.button <= 4 && Number.isInteger(o.button);
  if (o.kind === 'gpButton') return typeof o.index === 'number' && o.index >= 0 && o.index <= 24 && Number.isInteger(o.index);
  if (o.kind === 'gpAxis') return typeof o.index === 'number' && o.index >= 0 && o.index <= 8 && (o.sign === -1 || o.sign === 1);
  return false;
}

function clampNum(v: unknown, lo: number, hi: number, fallback: number): number {
  return typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
}

export function loadPersistedSettings(defaults: PersistedLabSettingsV1): PersistedLabSettingsV1 {
  const result: PersistedLabSettingsV1 = {
    version: 1,
    camera: { ...defaults.camera },
    input: { ...defaults.input },
    keybinds: cloneKeybinds(defaults.keybinds),
    practice: { ...defaults.practice },
  };
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return result;
    const parsed = JSON.parse(raw) as Partial<PersistedLabSettingsV1>;
    if (!parsed || typeof parsed !== 'object') return result;

    if (parsed.camera && typeof parsed.camera === 'object') {
      const c = parsed.camera as Partial<CameraSettings>;
      result.camera.fov = clampNum(c.fov, 60, 110, defaults.camera.fov);
      result.camera.distance = clampNum(c.distance, 100, 400, defaults.camera.distance);
      result.camera.height = clampNum(c.height, 40, 200, defaults.camera.height);
      result.camera.angleDeg = clampNum(c.angleDeg, -15, 0, defaults.camera.angleDeg);
      result.camera.stiffness = clampNum(c.stiffness, 0, 1, defaults.camera.stiffness);
      result.camera.swivelSpeed = clampNum(c.swivelSpeed, 1, 10, defaults.camera.swivelSpeed);
      result.camera.transitionSpeed = clampNum(c.transitionSpeed, 1, 2, defaults.camera.transitionSpeed);
      if (typeof c.invertSwivel === 'boolean') result.camera.invertSwivel = c.invertSwivel;
      if (typeof c.cameraShake === 'boolean') result.camera.cameraShake = c.cameraShake;
      if (c.ballCamMode === 'toggle' || c.ballCamMode === 'hold') result.camera.ballCamMode = c.ballCamMode;
    }

    if (parsed.input && typeof parsed.input === 'object') {
      const i = parsed.input as Partial<InputSettings>;
      if (i.deadzoneShape === 'cross' || i.deadzoneShape === 'circle') result.input.deadzoneShape = i.deadzoneShape;
      result.input.controllerDeadzone = clampNum(i.controllerDeadzone, 0, 0.75, defaults.input.controllerDeadzone);
      result.input.dodgeDeadzone = clampNum(i.dodgeDeadzone, 0.1, 1.0, defaults.input.dodgeDeadzone);
      result.input.steerSensitivity = clampNum(i.steerSensitivity, 1.0, 10.0, defaults.input.steerSensitivity);
      result.input.aerialSensitivity = clampNum(i.aerialSensitivity, 1.0, 10.0, defaults.input.aerialSensitivity);
      if (typeof i.mouseButtonsEnabled === 'boolean') result.input.mouseButtonsEnabled = i.mouseButtonsEnabled;
      if (typeof i.airPitchSafety === 'boolean') result.input.airPitchSafety = i.airPitchSafety;
    }

    if (parsed.keybinds && typeof parsed.keybinds === 'object') {
      const kb = parsed.keybinds as Partial<Record<ActionId, Partial<ActionBindingSlots>>>;
      for (const def of ACTION_DEFS) {
        const entry = kb[def.id];
        if (!entry || typeof entry !== 'object') continue;
        if (entry.kbmPrimary === null || isValidToken(entry.kbmPrimary)) {
          result.keybinds[def.id].kbmPrimary = entry.kbmPrimary ? { ...entry.kbmPrimary } : null;
        }
        if (entry.kbmSecondary === null || isValidToken(entry.kbmSecondary)) {
          result.keybinds[def.id].kbmSecondary = entry.kbmSecondary ? { ...entry.kbmSecondary } : null;
        }
        if (entry.gpPrimary === null || isValidToken(entry.gpPrimary)) {
          result.keybinds[def.id].gpPrimary = entry.gpPrimary ? { ...entry.gpPrimary } : null;
        }
      }
    }

    if (parsed.practice && typeof parsed.practice === 'object') {
      const p = parsed.practice as Partial<PersistedLabSettingsV1['practice']>;
      result.practice.carBodyIndex = Math.round(clampNum(p.carBodyIndex, 0, 6, defaults.practice.carBodyIndex));
      result.practice.carPaintIndex = Math.round(clampNum(p.carPaintIndex, 0, 7, defaults.practice.carPaintIndex));
      if (p.graphicsQuality === 'performance' || p.graphicsQuality === 'balanced' || p.graphicsQuality === 'high' || p.graphicsQuality === 'custom') {
        result.practice.graphicsQuality = p.graphicsQuality;
      }
      const presetDetail = detailForPreset(result.practice.graphicsQuality === 'custom' ? 'balanced' : result.practice.graphicsQuality);
      result.practice.graphicsDetail = sanitizeDetail(p.graphicsDetail, presetDetail);
      if (TIMES_OF_DAY.includes(p.timeOfDay as TimeOfDay)) result.practice.timeOfDay = p.timeOfDay;
      if (p.mapTheme === 'day' || p.mapTheme === 'night' || p.mapTheme === 'neon' || p.mapTheme === 'snow') {
        result.practice.mapTheme = p.mapTheme;
      }
      if (p.gameMode === 'soccar' || p.gameMode === 'heatseeker' || p.gameMode === 'dropshot' || p.gameMode === 'snowday' || p.gameMode === 'hoops') {
        result.practice.gameMode = p.gameMode;
      }
      if (typeof p.autoGoalReplay === 'boolean') result.practice.autoGoalReplay = p.autoGoalReplay;
      if (typeof p.infiniteBoost === 'boolean') result.practice.infiniteBoost = p.infiniteBoost;
      if (typeof p.soundEnabled === 'boolean') result.practice.soundEnabled = p.soundEnabled;
      if (typeof p.showTelemetry === 'boolean') result.practice.showTelemetry = p.showTelemetry;
      if (typeof p.lockToWindow === 'boolean') result.practice.lockToWindow = p.lockToWindow;
    }
  } catch {
    // Ignore corrupt or unavailable localStorage
  }
  return result;
}

export function savePersistedSettings(data: PersistedLabSettingsV1): void {
  try {
    window.localStorage.setItem(STORAGE_KEY, JSON.stringify(data));
  } catch {
    // Ignore private-mode / quota errors
  }
}
