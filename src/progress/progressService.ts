/**
 * Level, XP, Nitro crates and the garage items a player owns.
 *
 * Signed-in players (on the Azure site with the player registry up) keep their progress on the
 * server: wins are reported to /api/progress/win and crates are opened by the server. Everyone else
 * (guests, local dev, other hosts) keeps progress on this device with the same rules.
 */
import type { CosmeticSlot, Loadout, RewardSlot } from '../cosmetics/catalog';
import { carIdForBody } from '../cosmetics/catalog';
import { DEFAULT_LOADOUT } from '../cosmetics/catalog';
import {
  Crate,
  DropItem,
  ProgressRecord,
  ProgressView,
  WinReport,
  WinXp,
  applyWinLocal,
  emptyRecord,
  isBetaItem,
  isFreeItem,
  isStarter,
  itemKey,
  openCrateLocal,
  rarityOf,
  sanitizeCrate,
  sanitizeRecord,
  sanitizeView,
  toView,
} from './rules';

const LOCAL_KEY = 'nk_progress_v1';
/** last known progress (either mode), so the garage and level badge are right before the account check */
const CACHE_KEY = 'nk_progress_cache_v1';

export type ProgressMode = 'local' | 'server';

export interface WinResult {
  counted: boolean;
  xp: WinXp | null;
  crates: Crate[];
  levelBefore: number;
  xpBefore: number;
  needBefore: number;
  progress: ProgressView;
  /** why it wasn't counted */
  message?: string;
}

export interface OpenResult {
  crate: Crate;
  items: DropItem[];
  bonusXp: number;
  crates: Crate[];
}

export class ProgressError extends Error {}

function readJson(key: string): unknown {
  try {
    const raw = window.localStorage.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function writeJson(key: string, v: unknown): void {
  try {
    window.localStorage.setItem(key, JSON.stringify(v));
  } catch {
    /* storage blocked: progress lasts for this visit only */
  }
}

async function api<T>(path: string, body?: unknown): Promise<{ status: number; data: (T & { error?: string }) | null }> {
  try {
    const res = await fetch(path, {
      method: body === undefined ? 'GET' : 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const isJson = (res.headers.get('content-type') ?? '').includes('json');
    return { status: res.status, data: isJson ? ((await res.json().catch(() => null)) as T & { error?: string }) : null };
  } catch {
    return { status: 0, data: null };
  }
}

export class ProgressService {
  mode: ProgressMode = 'local';
  hasBeta = false;
  private view: ProgressView;
  private owned: Set<string>;
  private local: ProgressRecord;
  private listeners = new Set<() => void>();
  private resolveReady!: () => void;
  /** resolves once the account check has decided local or server */
  readonly ready = new Promise<void>((r) => (this.resolveReady = r));

  constructor() {
    this.local = sanitizeRecord(readJson(LOCAL_KEY));
    const cached = readJson(CACHE_KEY);
    this.view = cached ? sanitizeView(cached) : toView(this.local);
    this.owned = new Set(this.view.owned);
  }

  get progress(): ProgressView {
    return this.view;
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private set(view: ProgressView): void {
    this.view = view;
    this.owned = new Set(view.owned);
    writeJson(CACHE_KEY, view);
    this.listeners.forEach((fn) => fn());
  }

  /** Guests and hosts without the registry */
  useLocal(): void {
    this.mode = 'local';
    this.set(toView(this.local));
    this.resolveReady();
  }

  /** Signed in: the registry's copy (from /api/users/me) */
  useServer(raw: unknown): void {
    this.mode = 'server';
    this.set(sanitizeView(raw));
    this.resolveReady();
  }

  setBeta(on: boolean): void {
    if (this.hasBeta === on) return;
    this.hasBeta = on;
    this.listeners.forEach((fn) => fn());
  }

  /** Can the player equip this item? Starters, free items and anything outside the reward table always. */
  owns(slot: RewardSlot, id: string): boolean {
    if (isBetaItem(slot, id)) return this.hasBeta;
    if (isFreeItem(slot, id) || isStarter(slot, id) || !rarityOf(slot, id)) return true;
    return this.owned.has(itemKey(slot, id));
  }

  /** The loadout with anything the player doesn't own swapped for the starter item */
  enforce(l: Loadout): Loadout {
    const out = { ...l };
    for (const slot of Object.keys(DEFAULT_LOADOUT) as CosmeticSlot[]) {
      if (!this.owns(slot, out[slot])) out[slot] = DEFAULT_LOADOUT[slot];
    }
    return out;
  }

  /** Can the player drive this car body? (Dominus and Fennec are Contraband crate drops) */
  ownsBody(bodyIndex: number): boolean {
    return this.owns('car', carIdForBody(bodyIndex));
  }

  ownedCount(): number {
    return this.owned.size;
  }

  private saveLocal(): void {
    writeJson(LOCAL_KEY, this.local);
    if (this.mode === 'local') this.set(toView(this.local));
  }

  async reportWin(report: WinReport): Promise<WinResult> {
    await this.ready;
    const before = this.view;
    const base = { levelBefore: before.level, xpBefore: before.xp, needBefore: before.need };
    if (this.mode === 'local') {
      const out = applyWinLocal(this.local, report);
      this.saveLocal();
      return out.ok
        ? { ...base, counted: true, xp: out.xp, crates: out.crates, progress: this.view }
        : { ...base, counted: false, xp: null, crates: [], progress: this.view, message: out.message };
    }
    const { status, data } = await api<{ xp: WinXp; crates: unknown[]; progress: unknown }>('/api/progress/win', report);
    if (data?.progress) this.set(sanitizeView(data.progress));
    if (status === 200 && data) {
      return { ...base, counted: true, xp: data.xp, crates: (data.crates ?? []).map(sanitizeCrate).filter((c): c is Crate => !!c), progress: this.view };
    }
    return { ...base, counted: false, xp: null, crates: [], progress: this.view, message: data?.error ?? 'Could not reach the server, so this win was not counted.' };
  }

  async openCrate(crateId: string): Promise<OpenResult> {
    await this.ready;
    if (this.mode === 'local') {
      const out = openCrateLocal(this.local, crateId);
      if (!out) throw new ProgressError('That crate has already been opened.');
      this.saveLocal();
      return out;
    }
    const { status, data } = await api<{ crate: unknown; items: DropItem[]; bonusXp: number; crates: unknown[]; progress: unknown }>('/api/progress/open', { crateId });
    if (data?.progress) this.set(sanitizeView(data.progress));
    if (status !== 200 || !data) throw new ProgressError(data?.error ?? 'Could not reach the server. Try again in a moment.');
    const crate = sanitizeCrate(data.crate);
    if (!crate) throw new ProgressError('The server sent something odd. Try again.');
    return {
      crate,
      items: (data.items ?? []).filter((it) => it && rarityOf(it.slot, it.id)),
      bonusXp: Number(data.bonusXp) || 0,
      crates: (data.crates ?? []).map(sanitizeCrate).filter((c): c is Crate => !!c),
    };
  }

  /** Re-read the server copy (e.g. after an admin changed it) */
  async refresh(): Promise<void> {
    if (this.mode !== 'server') return;
    const { status, data } = await api<{ progress: unknown }>('/api/progress');
    if (status === 200 && data?.progress) this.set(sanitizeView(data.progress));
  }

  /** Dev helper: wipe guest progress */
  resetLocal(): void {
    this.local = emptyRecord();
    this.saveLocal();
  }
}
