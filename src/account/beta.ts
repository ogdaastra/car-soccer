import type { Account } from './account';
import type { ServerAccountStatus } from './registry';

/**
 * Beta rewards.
 *
 * A player earns the beta rewards by having signed in to an account before BETA_ENDS_AT, or by
 * being listed in BETA_TESTERS. When the player registry (/api/users/me) is reachable it has the
 * final say: it knows when each account first signed in, honours rewards a device earned before the
 * registry existed, and lets admins grant or revoke beta. Without it (local dev, other hosts) the
 * per-device grant below is used on its own.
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

/** True if this device earned the beta reward for this account (before the cutoff). */
export function hasDeviceGrant(account: Account | null): boolean {
  return !!account && readGrants().includes(account.userId);
}

function setDeviceGrant(account: Account, on: boolean): void {
  const grants = readGrants().filter((id) => id !== account.userId);
  if (on) grants.push(account.userId);
  try {
    window.localStorage.setItem(GRANTS_KEY, JSON.stringify(grants));
  } catch {
    /* storage blocked */
  }
}

/**
 * Final beta decision. The registry wins when it answered (and the device grant is updated to
 * match, so an admin's grant or revoke sticks); otherwise fall back to the device grant.
 */
export function resolveBeta(account: Account | null, server: ServerAccountStatus | null): boolean {
  if (!account) return false;
  if (!server || !server.registered) return claimBeta(account); // registry unavailable: keep this device's answer
  setDeviceGrant(account, server.beta);
  return server.beta;
}
