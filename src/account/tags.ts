import type { Account } from './account';
import type { ServerAccountStatus } from './registry';

/**
 * Special scoreboard name tags and the account-bound galaxy name.
 *
 * - DEV and CONTRIBUTOR are only unlockable through the admin panel.
 * - BETA is awarded automatically to beta testers (and can also be granted or revoked by an admin).
 * - Unlocked tags are hidden unless unlocked and can be toggled on or off by the player.
 * - Only the GitHub account `ogdaastra` gets the rippling galaxy shader name.
 */
export type PlayerTagId = 'dev' | 'beta' | 'contributor';

export const PLAYER_TAG_IDS: readonly PlayerTagId[] = ['dev', 'beta', 'contributor'];

export interface PlayerTagMeta {
  id: PlayerTagId;
  label: string;
  title: string;
  description: string;
}

export const PLAYER_TAGS: Record<PlayerTagId, PlayerTagMeta> = {
  dev: {
    id: 'dev',
    label: 'DEV',
    title: 'Developer',
    description: 'Prismatic rainbow developer tag awarded by an admin.',
  },
  beta: {
    id: 'beta',
    label: 'BETA',
    title: 'Beta tester',
    description: 'Cyber-plasma prototype tag awarded to beta testers.',
  },
  contributor: {
    id: 'contributor',
    label: 'CONTRIBUTOR',
    title: 'Contributor',
    description: 'Solar aurora contributor tag awarded by an admin.',
  },
};

export interface ResolvedPlayerTags {
  unlocked: PlayerTagId[];
  active: PlayerTagId[];
  galaxyName: boolean;
}

const HIDDEN_TAGS_KEY = 'nk_hidden_tags_v1';

export function isPlayerTagId(v: unknown): v is PlayerTagId {
  return v === 'dev' || v === 'beta' || v === 'contributor';
}

/** Keeps only known tag ids, deduplicated and in canonical display order. */
export function sanitizeTagList(raw: unknown): PlayerTagId[] {
  if (!Array.isArray(raw)) return [];
  const set = new Set<PlayerTagId>();
  for (const item of raw) {
    if (isPlayerTagId(item)) set.add(item);
  }
  return PLAYER_TAG_IDS.filter((id) => set.has(id));
}

function readHiddenMap(): Record<string, PlayerTagId[]> {
  try {
    const raw = window.localStorage.getItem(HIDDEN_TAGS_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return {};
    const out: Record<string, PlayerTagId[]> = {};
    for (const [k, v] of Object.entries(parsed)) {
      out[k] = sanitizeTagList(v);
    }
    return out;
  } catch {
    return {};
  }
}

export function readLocalHiddenTags(userId: string): PlayerTagId[] {
  return readHiddenMap()[userId] ?? [];
}

export function writeLocalHiddenTags(userId: string, hidden: readonly PlayerTagId[]): void {
  try {
    const map = readHiddenMap();
    map[userId] = sanitizeTagList(hidden);
    window.localStorage.setItem(HIDDEN_TAGS_KEY, JSON.stringify(map));
  } catch {
    /* storage blocked */
  }
}

/** True only for the verified GitHub `ogdaastra` account. */
export function isGalaxyAccount(account: Account | null): boolean {
  return !!account && account.provider.toLowerCase() === 'github' && account.name.toLowerCase() === 'ogdaastra';
}

/**
 * Resolves the player's unlocked tags, active (toggled-on) tags, and galaxy name status.
 * The server registry wins whenever it answered; otherwise falls back to the local beta grant
 * and local hidden-tag preferences.
 */
export function resolvePlayerTags(
  account: Account | null,
  server: ServerAccountStatus | null,
  hasBeta: boolean
): ResolvedPlayerTags {
  const storageId = account?.userId ?? 'guest';
  let unlocked: PlayerTagId[];
  let active: PlayerTagId[];
  let galaxyName: boolean;

  if (server?.registered) {
    unlocked = sanitizeTagList(server.unlockedTags);
    const activeSet = new Set(sanitizeTagList(server.activeTags));
    active = unlocked.filter((t) => activeSet.has(t));
    galaxyName = !!server.galaxyName;
    writeLocalHiddenTags(
      storageId,
      unlocked.filter((t) => !activeSet.has(t))
    );
  } else {
    unlocked = hasBeta ? ['beta'] : [];
    const hidden = new Set(readLocalHiddenTags(storageId));
    active = unlocked.filter((t) => !hidden.has(t));
    galaxyName = !!server?.galaxyName || isGalaxyAccount(account);
  }

  // Dev-only local preview overrides (stripped completely from production builds)
  if (import.meta.env.DEV) {
    try {
      if (window.localStorage.getItem('rl_dbg_galaxy') === '1') galaxyName = true;
      const dbgTags = window.localStorage.getItem('rl_dbg_tags');
      if (dbgTags) {
        const extra = sanitizeTagList(dbgTags.split(',').map((s) => s.trim().toLowerCase()));
        if (extra.length) {
          unlocked = sanitizeTagList([...unlocked, ...extra]);
          const hidden = new Set(readLocalHiddenTags(storageId));
          active = unlocked.filter((t) => !hidden.has(t));
        }
      }
    } catch {
      /* ignore */
    }
  }

  return { unlocked, active, galaxyName };
}
