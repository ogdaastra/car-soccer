import type { Account } from './account';

/**
 * Beta rewards.
 *
 * A player earns the beta rewards by signing in to an account while the beta is running
 * (before BETA_ENDS_AT), or by being listed in BETA_TESTERS. Once earned on a device, the reward
 * stays unlocked for that account on that device after the beta ends.
 *
 * Edit these two values to control who counts as a beta player.
 */
/** 2:30 pm UK time (GMT) on Friday 4 December 2026: only accounts that signed in before this are beta players */
export const BETA_ENDS_AT = Date.parse('2026-12-04T14:30:00Z');

/** Account usernames (as shown after sign-in, e.g. a GitHub username) that always get beta rewards */
export const BETA_TESTERS: string[] = [];

const GRANTS_KEY = 'rl_physics_lab_beta_grants_v1';

function readGrants(): string[] {
  try {
    const raw = window.localStorage.getItem(GRANTS_KEY);
    const v = raw ? JSON.parse(raw) : [];
    return Array.isArray(v) ? v.filter((x) => typeof x === 'string') : [];
  } catch {
    return [];
  }
}

export function isBetaActive(now = Date.now()): boolean {
  return now < BETA_ENDS_AT;
}

/** Records the beta reward for this account if it signs in during the beta. Returns true if it has it. */
export function claimBeta(account: Account | null): boolean {
  if (!account) return false;
  const grants = readGrants();
  if (grants.includes(account.userId)) return true;
  const listed = BETA_TESTERS.some((n) => n.toLowerCase() === account.name.toLowerCase());
  if (listed || isBetaActive()) {
    grants.push(account.userId);
    try {
      window.localStorage.setItem(GRANTS_KEY, JSON.stringify(grants));
    } catch {
      /* storage blocked: still unlocked for this session */
    }
    return true;
  }
  return false;
}
