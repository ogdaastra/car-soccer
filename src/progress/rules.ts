/**
 * Progression rules on the client: rarities, level rewards and crate rolls.
 *
 * The data comes from api/src/rewards.json, the same file the server reads. Signed-in players'
 * crates are rolled by the server (api/src/progressCore.js); these rules roll them for guests,
 * whose progress lives on the device. Keep the two in step if you change how rolls work.
 */
import rewardsJson from '../../api/src/rewards.json';
import type { RewardSlot } from '../cosmetics/catalog';

export type RarityId = 'stock' | 'primer' | 'chopshop' | 'rally' | 'pro' | 'concept' | 'contraband';
export type CrateTier = 'can' | 'bottle' | 'tank' | 'vault';

export interface Rarity {
  id: RarityId;
  name: string;
  color: string;
}

export interface CrateDef {
  name: string;
  size: string;
  blurb: string;
  rolls: (string | { table: string; chance: number })[];
}

interface RewardsData {
  rarities: Rarity[];
  beta: { name: string; color: string; items: Partial<Record<RewardSlot, string[]>> };
  starters: Partial<Record<RewardSlot, string>>;
  free: Partial<Record<RewardSlot, string[]>>;
  items: Partial<Record<RewardSlot, Record<string, RarityId>>>;
  crates: Record<CrateTier, CrateDef>;
  odds: Record<string, Partial<Record<RarityId, number>>>;
  xp: {
    win: { rookie: number; pro: number; allstar: number; online: number };
    boss: number;
    perGoal: number;
    maxGoalBonus: number;
    levelBase: number;
    levelStep: number;
    levelMax: number;
    ownAllXp: number;
  };
  limits: { minWinGapSec: number; maxWinsPerDay: number; maxCrates: number; maxLevel: number };
}

export const REWARDS = rewardsJson as unknown as RewardsData;
export const RARITIES: Rarity[] = REWARDS.rarities;
export const RARITY_BY_ID = new Map(RARITIES.map((r) => [r.id, r]));
export const CRATES = REWARDS.crates;
export const CRATE_TIERS = Object.keys(REWARDS.crates) as CrateTier[];
export const BETA_RARITY = { name: REWARDS.beta.name, color: REWARDS.beta.color };

export const itemKey = (slot: RewardSlot, id: string): string => `${slot}:${id}`;

/** Every ownable item ("slot:id") and its rarity */
export const ITEM_RARITY = new Map<string, RarityId>();
for (const [slot, items] of Object.entries(REWARDS.items)) {
  for (const [id, rarity] of Object.entries(items)) ITEM_RARITY.set(`${slot}:${id}`, rarity);
}
const STARTER_KEYS = new Set(Object.entries(REWARDS.starters).map(([slot, id]) => `${slot}:${id}`));
const BETA_KEYS = new Set(Object.entries(REWARDS.beta.items).flatMap(([slot, ids]) => (ids ?? []).map((id) => `${slot}:${id}`)));
const FREE_KEYS = new Set(Object.entries(REWARDS.free).flatMap(([slot, ids]) => (ids ?? []).map((id) => `${slot}:${id}`)));
/** Items crates can drop */
export const LOOT_KEYS = [...ITEM_RARITY.keys()].filter((k) => !STARTER_KEYS.has(k));
const LOOT_BY_RARITY = new Map<RarityId, string[]>(RARITIES.map((r) => [r.id, LOOT_KEYS.filter((k) => ITEM_RARITY.get(k) === r.id)]));

export function rarityOf(slot: RewardSlot, id: string): Rarity | null {
  const r = ITEM_RARITY.get(itemKey(slot, id));
  return r ? RARITY_BY_ID.get(r) ?? null : null;
}
/** Sort position for a rarity: free/unrated parts first, then Stock up to Contraband, then beta rewards. */
export function rarityRank(slot: RewardSlot, id: string): number {
  if (BETA_KEYS.has(itemKey(slot, id))) return RARITIES.length;
  const r = ITEM_RARITY.get(itemKey(slot, id));
  return r ? RARITIES.findIndex((x) => x.id === r) : -1;
}
/** Items in rarity order, keeping the catalog order within each rarity. */
export function sortByRarity<T extends { id: string }>(slot: RewardSlot, items: T[]): T[] {
  return items
    .map((it, i) => ({ it, i, r: rarityRank(slot, it.id) }))
    .sort((a, b) => a.r - b.r || a.i - b.i)
    .map((x) => x.it);
}
export const isStarter = (slot: RewardSlot, id: string): boolean => STARTER_KEYS.has(itemKey(slot, id));
export const isBetaItem = (slot: RewardSlot, id: string): boolean => BETA_KEYS.has(itemKey(slot, id));
export const isFreeItem = (slot: RewardSlot, id: string): boolean => FREE_KEYS.has(itemKey(slot, id));

export function levelNeed(level: number): number {
  return Math.min(REWARDS.xp.levelMax, REWARDS.xp.levelBase + REWARDS.xp.levelStep * Math.max(0, level));
}

/** Level 1 and every 5th level: medium. Every 10th: big. Otherwise small. */
export function crateTierForLevel(level: number): CrateTier {
  if (level > 0 && level % 50 === 0) return 'vault';
  if (level > 0 && level % 10 === 0) return 'tank';
  if (level === 1 || (level > 0 && level % 5 === 0)) return 'bottle';
  return 'can';
}

export interface Crate {
  id: string;
  tier: CrateTier;
  level: number;
  src: 'level' | 'admin';
  at: number;
}

export interface DropItem {
  slot: RewardSlot;
  id: string;
  rarity: RarityId;
}

/** What the game shows: same shape the server sends */
export interface ProgressView {
  level: number;
  xp: number;
  need: number;
  totalXp: number;
  wins: number;
  opened: number;
  owned: string[];
  crates: Crate[];
}

/** The full record kept on the device for guests (adds the win rate-limit fields) */
export interface ProgressRecord extends Omit<ProgressView, 'need'> {
  lastWinAt: number;
  day: string;
  dayWins: number;
}

export interface WinReport {
  mode: 'bot' | 'online';
  difficulty?: 'rookie' | 'pro' | 'allstar';
  boss?: boolean;
  goals: number;
}

export interface WinXp {
  total: number;
  base: number;
  boss: number;
  goals: number;
}

export function emptyRecord(): ProgressRecord {
  return { level: 0, xp: 0, totalXp: 0, wins: 0, opened: 0, owned: [], crates: [], lastWinAt: 0, day: '', dayWins: 0 };
}

const num = (v: unknown, min: number, max: number): number => {
  const n = Math.round(Number(v));
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : min;
};

export function sanitizeRecord(raw: unknown): ProgressRecord {
  const out = emptyRecord();
  if (!raw || typeof raw !== 'object') return out;
  const p = raw as Record<string, unknown>;
  out.level = num(p.level, 0, REWARDS.limits.maxLevel);
  out.xp = num(p.xp, 0, 1e6);
  out.totalXp = num(p.totalXp, 0, 1e9);
  out.wins = num(p.wins, 0, 1e7);
  out.opened = num(p.opened, 0, 1e7);
  out.lastWinAt = Number(p.lastWinAt) || 0;
  out.day = typeof p.day === 'string' ? p.day.slice(0, 10) : '';
  out.dayWins = num(p.dayWins, 0, 1000);
  if (Array.isArray(p.owned)) out.owned = [...new Set(p.owned.filter((k): k is string => typeof k === 'string' && ITEM_RARITY.has(k) && !STARTER_KEYS.has(k)))];
  if (Array.isArray(p.crates)) out.crates = p.crates.map(sanitizeCrate).filter((c): c is Crate => !!c).slice(0, REWARDS.limits.maxCrates);
  return out;
}

export function sanitizeCrate(raw: unknown): Crate | null {
  if (!raw || typeof raw !== 'object') return null;
  const c = raw as Record<string, unknown>;
  if (!CRATE_TIERS.includes(c.tier as CrateTier)) return null;
  return {
    id: String(c.id ?? '').replace(/[^a-z0-9]/gi, '').slice(0, 16) || newCrateId(),
    tier: c.tier as CrateTier,
    level: num(c.level, 0, REWARDS.limits.maxLevel),
    src: c.src === 'admin' ? 'admin' : 'level',
    at: Number(c.at) || 0,
  };
}

/** Accepts the server's view (or anything shaped like it) */
export function sanitizeView(raw: unknown): ProgressView {
  const r = sanitizeRecord(raw);
  return { level: r.level, xp: r.xp, need: levelNeed(r.level), totalXp: r.totalXp, wins: r.wins, opened: r.opened, owned: r.owned, crates: r.crates };
}

export function toView(r: ProgressRecord): ProgressView {
  return { level: r.level, xp: r.xp, need: levelNeed(r.level), totalXp: r.totalXp, wins: r.wins, opened: r.opened, owned: r.owned.slice(), crates: r.crates.map((c) => ({ ...c })) };
}

export function newCrateId(): string {
  const a = new Uint8Array(6);
  crypto.getRandomValues(a);
  return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function addXp(p: ProgressRecord, amount: number, now = Date.now()): Crate[] {
  const earned: Crate[] = [];
  amount = Math.max(0, Math.round(amount));
  p.xp += amount;
  p.totalXp += amount;
  while (p.level < REWARDS.limits.maxLevel && p.xp >= levelNeed(p.level)) {
    p.xp -= levelNeed(p.level);
    p.level++;
    const crate: Crate = { id: newCrateId(), tier: crateTierForLevel(p.level), level: p.level, src: 'level', at: now };
    if (p.crates.length < REWARDS.limits.maxCrates) {
      p.crates.push(crate);
      earned.push(crate);
    }
  }
  if (p.level >= REWARDS.limits.maxLevel) p.xp = 0;
  return earned;
}

export function winXp(r: WinReport): WinXp {
  const base = r.mode === 'online' ? REWARDS.xp.win.online : REWARDS.xp.win[r.difficulty ?? 'pro'] ?? REWARDS.xp.win.pro;
  const boss = r.mode === 'bot' && r.boss ? REWARDS.xp.boss : 0;
  const goals = Math.min(REWARDS.xp.maxGoalBonus, num(r.goals, 0, 99) * REWARDS.xp.perGoal);
  return { total: base + boss + goals, base, boss, goals };
}

function pickWeighted(weights: Partial<Record<RarityId, number>>, rng: () => number): RarityId {
  const entries = Object.entries(weights) as [RarityId, number][];
  const sum = entries.reduce((a, [, w]) => a + w, 0);
  let x = rng() * sum;
  for (const [k, w] of entries) {
    x -= w;
    if (x < 0) return k;
  }
  return entries[entries.length - 1][0];
}

const RARITY_IDS = RARITIES.map((r) => r.id);

export function rollCrate(owned: string[], tier: CrateTier, rng: () => number = Math.random): { items: DropItem[]; bonusXp: number } {
  const def = REWARDS.crates[tier];
  const have = new Set(owned);
  const items: DropItem[] = [];
  let bonusXp = 0;
  for (const roll of def.rolls as (string | { table: string; chance: number })[]) {
    const table = typeof roll === 'string' ? roll : roll.table;
    if (typeof roll !== 'string' && rng() >= roll.chance) continue;
    const rarity = pickWeighted(REWARDS.odds[table as keyof typeof REWARDS.odds], rng);
    const start = RARITY_IDS.indexOf(rarity);
    const order = [...RARITY_IDS.slice(start), ...RARITY_IDS.slice(0, start).reverse()];
    let got: string | null = null;
    for (const r of order) {
      const pool = (LOOT_BY_RARITY.get(r) ?? []).filter((k) => !have.has(k));
      if (pool.length) {
        got = pool[Math.floor(rng() * pool.length)];
        break;
      }
    }
    if (!got) {
      bonusXp += REWARDS.xp.ownAllXp;
      continue;
    }
    have.add(got);
    const [slot, id] = got.split(':') as [RewardSlot, string];
    items.push({ slot, id, rarity: ITEM_RARITY.get(got)! });
  }
  return { items, bonusXp };
}

export function openCrateLocal(p: ProgressRecord, crateId: string, now = Date.now()): { crate: Crate; items: DropItem[]; bonusXp: number; crates: Crate[] } | null {
  const i = p.crates.findIndex((c) => c.id === crateId);
  if (i < 0) return null;
  const crate = p.crates[i];
  p.crates.splice(i, 1);
  const { items, bonusXp } = rollCrate(p.owned, crate.tier);
  for (const it of items) p.owned.push(itemKey(it.slot, it.id));
  p.opened++;
  const crates = bonusXp ? addXp(p, bonusXp, now) : [];
  return { crate, items, bonusXp, crates };
}

export type WinOutcome =
  | { ok: true; xp: WinXp; crates: Crate[] }
  | { ok: false; reason: 'too_soon' | 'daily_cap' | 'error'; message: string };

export function applyWinLocal(p: ProgressRecord, r: WinReport, now = Date.now()): WinOutcome {
  const gap = REWARDS.limits.minWinGapSec * 1000;
  if (p.lastWinAt && now - p.lastWinAt < gap && now >= p.lastWinAt) {
    return { ok: false, reason: 'too_soon', message: 'XP counts one win every few minutes.' };
  }
  const day = new Date(now).toISOString().slice(0, 10);
  if (p.day !== day) {
    p.day = day;
    p.dayWins = 0;
  }
  if (p.dayWins >= REWARDS.limits.maxWinsPerDay) return { ok: false, reason: 'daily_cap', message: 'You have earned all the XP you can today.' };
  const xp = winXp(r);
  p.lastWinAt = now;
  p.dayWins++;
  p.wins++;
  return { ok: true, xp, crates: addXp(p, xp.total, now) };
}
