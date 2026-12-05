'use strict';

/**
 * Progression rules: XP from wins, levels, Nitro crates and what they drop.
 *
 * The data (rarities, which item is which rarity, crate odds, XP amounts) lives in rewards.json,
 * which the game imports too, so the client and server always agree. The game has a copy of these
 * rules in src/progress/rules.ts for guests (progress kept on the device); for signed-in players
 * the server is the one that rolls crates and keeps the inventory.
 *
 * Level rewards: every level gives a crate. Level 1 and every 5th level give a Nitro Bottle
 * (medium), every 10th level a Nitro Tank (big), the rest a Nitro Can (small).
 */

const crypto = require('crypto');
const R = require('./rewards.json');

const RARITY_IDS = R.rarities.map((r) => r.id);
const TIERS = Object.keys(R.crates);

/** every item that can be owned, as "slot:id" → rarity */
const ITEM_RARITY = new Map();
for (const [slot, items] of Object.entries(R.items)) {
  for (const [id, rarity] of Object.entries(items)) ITEM_RARITY.set(`${slot}:${id}`, rarity);
}
const STARTER_KEYS = new Set(Object.entries(R.starters).map(([slot, id]) => `${slot}:${id}`));
/** items that crates can drop (everything with a rarity except the starters) */
const LOOT_KEYS = [...ITEM_RARITY.keys()].filter((k) => !STARTER_KEYS.has(k));
const LOOT_BY_RARITY = new Map(RARITY_IDS.map((r) => [r, LOOT_KEYS.filter((k) => ITEM_RARITY.get(k) === r)]));

function levelNeed(level) {
  return Math.min(R.xp.levelMax, R.xp.levelBase + R.xp.levelStep * Math.max(0, level));
}

/** The crate you get for reaching a level */
function crateTierForLevel(level) {
  if (level > 0 && level % 50 === 0) return 'vault';
  if (level > 0 && level % 10 === 0) return 'tank';
  if (level === 1 || (level > 0 && level % 5 === 0)) return 'bottle';
  return 'can';
}

function emptyProgress() {
  return { level: 0, xp: 0, totalXp: 0, wins: 0, opened: 0, owned: [], crates: [], lastWinAt: 0, day: '', dayWins: 0 };
}

function int(v, min, max) {
  const n = Math.round(Number(v));
  if (!Number.isFinite(n)) return min;
  return Math.max(min, Math.min(max, n));
}

function cleanId(v) {
  return String(v == null ? '' : v).replace(/[^a-z0-9]/gi, '').slice(0, 16);
}

function sanitizeCrate(c) {
  if (!c || typeof c !== 'object' || !TIERS.includes(c.tier)) return null;
  return {
    id: cleanId(c.id) || newCrateId(),
    tier: c.tier,
    level: int(c.level, 0, R.limits.maxLevel),
    src: c.src === 'admin' ? 'admin' : 'level',
    at: Number(c.at) || 0,
  };
}

function sanitizeProgress(p) {
  const out = emptyProgress();
  if (!p || typeof p !== 'object') return out;
  out.level = int(p.level, 0, R.limits.maxLevel);
  out.xp = int(p.xp, 0, 1e6);
  out.totalXp = int(p.totalXp, 0, 1e9);
  out.wins = int(p.wins, 0, 1e7);
  out.opened = int(p.opened, 0, 1e7);
  out.lastWinAt = Number(p.lastWinAt) || 0;
  out.day = typeof p.day === 'string' ? p.day.slice(0, 10) : '';
  out.dayWins = int(p.dayWins, 0, 1000);
  if (Array.isArray(p.owned)) out.owned = [...new Set(p.owned.filter((k) => typeof k === 'string' && ITEM_RARITY.has(k) && !STARTER_KEYS.has(k)))];
  if (Array.isArray(p.crates)) out.crates = p.crates.map(sanitizeCrate).filter(Boolean).slice(0, R.limits.maxCrates);
  return out;
}

function newCrateId() {
  return crypto.randomBytes(6).toString('hex');
}

/** Adds XP, levelling up as many times as it covers. Returns the crates earned. */
function addXp(p, amount, now = Date.now()) {
  const earned = [];
  amount = Math.max(0, Math.round(amount));
  p.xp += amount;
  p.totalXp += amount;
  while (p.level < R.limits.maxLevel && p.xp >= levelNeed(p.level)) {
    p.xp -= levelNeed(p.level);
    p.level++;
    const crate = { id: newCrateId(), tier: crateTierForLevel(p.level), level: p.level, src: 'level', at: now };
    if (p.crates.length < R.limits.maxCrates) {
      p.crates.push(crate);
      earned.push(crate);
    }
  }
  if (p.level >= R.limits.maxLevel) p.xp = 0;
  return earned;
}

/** XP for a win. mode: 'bot' (with difficulty + boss) or 'online'. */
function winXp({ mode, difficulty, boss, goals }) {
  const base = mode === 'online' ? R.xp.win.online : R.xp.win[difficulty] || R.xp.win.pro;
  const bossBonus = mode === 'bot' && boss ? R.xp.boss : 0;
  const goalBonus = Math.min(R.xp.maxGoalBonus, int(goals, 0, 99) * R.xp.perGoal);
  return { total: base + bossBonus + goalBonus, base, boss: bossBonus, goals: goalBonus };
}

function pickWeighted(weights, rng) {
  const entries = Object.entries(weights);
  const sum = entries.reduce((a, [, w]) => a + w, 0);
  let x = rng() * sum;
  for (const [k, w] of entries) {
    x -= w;
    if (x < 0) return k;
  }
  return entries[entries.length - 1][0];
}

/**
 * Rolls a crate's contents. Only items the player doesn't own yet drop; if a rarity has nothing
 * left, the roll moves up a rarity (then down). When every item is owned, each roll pays XP instead.
 */
function rollCrate(p, tier, rng = Math.random) {
  const def = R.crates[tier];
  if (!def) return { items: [], bonusXp: 0 };
  const owned = new Set(p.owned);
  const items = [];
  let bonusXp = 0;
  for (const roll of def.rolls) {
    // a roll is a table name, or { table, chance } for a part that only drops sometimes
    const table = typeof roll === 'string' ? roll : roll.table;
    if (typeof roll !== 'string' && rng() >= roll.chance) continue;
    const rarity = pickWeighted(R.odds[table], rng);
    const start = RARITY_IDS.indexOf(rarity);
    const order = [...RARITY_IDS.slice(start), ...RARITY_IDS.slice(0, start).reverse()];
    let got = null;
    for (const r of order) {
      const pool = LOOT_BY_RARITY.get(r).filter((k) => !owned.has(k));
      if (pool.length) {
        got = pool[Math.floor(rng() * pool.length)];
        break;
      }
    }
    if (!got) {
      bonusXp += R.xp.ownAllXp;
      continue;
    }
    owned.add(got);
    const [slot, id] = got.split(':');
    items.push({ slot, id, rarity: ITEM_RARITY.get(got) });
  }
  return { items, bonusXp };
}

/** Opens one crate in place. Returns { items, bonusXp, crates } or null if the crate isn't there. */
function openCrate(p, crateId, rng = Math.random, now = Date.now()) {
  const i = p.crates.findIndex((c) => c.id === crateId);
  if (i < 0) return null;
  const crate = p.crates[i];
  p.crates.splice(i, 1);
  const { items, bonusXp } = rollCrate(p, crate.tier, rng);
  for (const it of items) p.owned.push(`${it.slot}:${it.id}`);
  p.opened++;
  const crates = bonusXp ? addXp(p, bonusXp, now) : [];
  return { crate, items, bonusXp, crates };
}

function utcDay(now) {
  return new Date(now).toISOString().slice(0, 10);
}

/**
 * Applies a reported win. Wins can only be counted so often (a match lasts five minutes), so a
 * spammed report earns nothing. Returns { ok, xp, crates } or { ok: false, reason, retryInSec }.
 */
function applyWin(p, report, now = Date.now()) {
  const gapMs = R.limits.minWinGapSec * 1000;
  if (p.lastWinAt && now - p.lastWinAt < gapMs) {
    return { ok: false, reason: 'too_soon', retryInSec: Math.ceil((gapMs - (now - p.lastWinAt)) / 1000) };
  }
  const day = utcDay(now);
  if (p.day !== day) {
    p.day = day;
    p.dayWins = 0;
  }
  if (p.dayWins >= R.limits.maxWinsPerDay) return { ok: false, reason: 'daily_cap', retryInSec: 0 };
  const xp = winXp(report);
  p.lastWinAt = now;
  p.dayWins++;
  p.wins++;
  const crates = addXp(p, xp.total, now);
  return { ok: true, xp, crates };
}

/** What the game sees */
function publicProgress(p) {
  return {
    level: p.level,
    xp: p.xp,
    need: levelNeed(p.level),
    totalXp: p.totalXp,
    wins: p.wins,
    opened: p.opened,
    owned: p.owned.slice(),
    crates: p.crates.map((c) => ({ id: c.id, tier: c.tier, level: c.level, src: c.src, at: c.at })),
  };
}

function isItemKey(k) {
  return typeof k === 'string' && ITEM_RARITY.has(k);
}

function isStarterKey(k) {
  return STARTER_KEYS.has(k);
}

function itemLabel(k) {
  return k.replace(':', ' ');
}

module.exports = {
  R,
  TIERS,
  LOOT_KEYS,
  ITEM_RARITY,
  levelNeed,
  crateTierForLevel,
  emptyProgress,
  sanitizeProgress,
  addXp,
  winXp,
  rollCrate,
  openCrate,
  applyWin,
  publicProgress,
  isItemKey,
  isStarterKey,
  itemLabel,
  newCrateId,
};
