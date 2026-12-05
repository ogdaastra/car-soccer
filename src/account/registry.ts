/**
 * Talks to the player registry (`/api/users/me`, Azure Functions) after sign-in.
 *
 * The server decides whether the player has the beta rewards, whether they're banned and whether
 * they're an admin. On hosts without the API (local dev, Vercel) every call returns null and the
 * game falls back to the per-device beta grant.
 */

import { PlayerTagId, sanitizeTagList } from './tags';

export interface PlayerBan {
  reason: string;
  /** ms timestamp, or null for a permanent ban */
  until: number | null;
}

export interface ServerAccountStatus {
  registered: boolean;
  beta: boolean;
  betaSource: 'granted' | 'revoked' | 'early' | 'device' | 'none';
  banned: boolean;
  ban: PlayerBan | null;
  isAdmin: boolean;
  /** true only for the verified GitHub `ogdaastra` account */
  galaxyName: boolean;
  /** tags the player has unlocked (DEV, BETA, CONTRIBUTOR) */
  unlockedTags: PlayerTagId[];
  /** unlocked tags the player currently has toggled ON */
  activeTags: PlayerTagId[];
  /** false while the registry has no durable storage configured (it resets when the API restarts) */
  durable: boolean;
  /** may upload horns to the gallery (beta, unless an admin changed it) */
  canUploadHorns: boolean;
  /** level, XP, crates and earned garage items (see progress/progressService) */
  progress: unknown;
}

export async function syncAccount(deviceBeta: boolean): Promise<ServerAccountStatus | null> {
  try {
    const res = await fetch('/api/users/me', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ deviceBeta }),
    });
    if (!res.ok) return null;
    if (!(res.headers.get('content-type') ?? '').includes('json')) return null; // SPA fallback
    const d = (await res.json()) as Partial<ServerAccountStatus> & { signedIn?: boolean };
    if (!d.signedIn) return null;
    const unlockedTags = sanitizeTagList(d.unlockedTags);
    const unlockedSet = new Set(unlockedTags);
    const activeTags = sanitizeTagList(d.activeTags).filter((t) => unlockedSet.has(t));
    return {
      registered: !!d.registered,
      beta: !!d.beta,
      betaSource: (d.betaSource as ServerAccountStatus['betaSource']) ?? 'none',
      banned: !!d.banned,
      ban: d.banned && d.ban ? { reason: String(d.ban.reason ?? ''), until: d.ban.until == null ? null : Number(d.ban.until) } : null,
      isAdmin: !!d.isAdmin,
      galaxyName: !!d.galaxyName,
      unlockedTags,
      activeTags,
      durable: !!d.durable,
      canUploadHorns: !!d.canUploadHorns,
      progress: (d as { progress?: unknown }).progress ?? null,
    };
  } catch {
    return null;
  }
}

export async function setTagEnabled(
  tag: PlayerTagId,
  enabled: boolean
): Promise<{ unlockedTags: PlayerTagId[]; activeTags: PlayerTagId[] } | null> {
  try {
    const res = await fetch('/api/users/tags', {
      method: 'POST',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ tag, enabled }),
    });
    if (!res.ok) return null;
    if (!(res.headers.get('content-type') ?? '').includes('json')) return null;
    const d = (await res.json()) as { unlockedTags?: unknown; activeTags?: unknown };
    const unlockedTags = sanitizeTagList(d.unlockedTags);
    const unlockedSet = new Set(unlockedTags);
    return {
      unlockedTags,
      activeTags: sanitizeTagList(d.activeTags).filter((t) => unlockedSet.has(t)),
    };
  } catch {
    return null;
  }
}

export function describeBan(ban: PlayerBan): string {
  const until = ban.until
    ? `until ${new Date(ban.until).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' })}`
    : 'permanently';
  return `Your account is banned ${until}.`;
}
