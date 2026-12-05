/** Typed client for the admin endpoints (`/api/manage/*`). Only admins get anything but 401/403. */
import type { CrateTier, ProgressView } from '../../progress/rules';
import type { PlayerTagId } from '../../account/tags';

export type BetaMode = 'auto' | 'granted' | 'revoked';
export type BetaSource = 'granted' | 'revoked' | 'early' | 'device' | 'none';

export interface AdminUserTags {
  dev: boolean;
  contributor: boolean;
  beta: BetaMode;
}

export interface AdminUser {
  id: string;
  name: string;
  provider: string;
  firstSeen: number;
  lastSeen: number;
  visits: number;
  beta: BetaMode;
  betaSource: BetaSource;
  hasBeta: boolean;
  deviceBeta: number | null;
  horns: BetaMode;
  canUploadHorns: boolean;
  tags?: AdminUserTags;
  unlockedTags?: PlayerTagId[];
  activeTags?: PlayerTagId[];
  galaxyName?: boolean;
  banned: boolean;
  ban: { reason: string; by: string; at: number; until: number | null } | null;
  note: string;
  /** level, XP, unopened crates and earned garage items ("slot:id") */
  progress?: ProgressView;
}

export interface UserList {
  users: AdminUser[];
  total: number;
  stats: { players: number; beta: number; banned: number; activeToday: number; hornUploaders: number };
  store: { durable: boolean; kind: string };
  betaCutoff: number;
  you: { userId: string; name: string };
}

export interface AuditEntry {
  at: number;
  by: string;
  byId: string;
  action: string;
  target: string;
  targetName: string;
  detail: string;
}

export type UserAction =
  | { action: 'ban'; userId: string; reason: string; days: number | null }
  | { action: 'unban'; userId: string }
  | { action: 'beta'; userId: string; mode: BetaMode }
  | { action: 'horns'; userId: string; mode: BetaMode }
  | { action: 'tag'; userId: string; tag: PlayerTagId; mode: BetaMode | 'none' }
  | { action: 'note'; userId: string; note: string }
  | { action: 'items'; userId: string; add: string[]; remove: string[] }
  | { action: 'crate'; userId: string; tier: CrateTier; count: number }
  | { action: 'clearCrates'; userId: string }
  | { action: 'level'; userId: string; level: number; xp: number }
  | { action: 'resetProgress'; userId: string };

export class AdminApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(path, { credentials: 'same-origin', cache: 'no-store', ...init });
  } catch {
    throw new AdminApiError('Could not reach the server.', 0);
  }
  const isJson = (res.headers.get('content-type') ?? '').includes('json');
  const data = isJson ? ((await res.json().catch(() => null)) as (T & { error?: string }) | null) : null;
  if (!res.ok || !data) {
    const msg =
      data?.error ??
      (res.status === 401 ? 'Sign in first.' : res.status === 403 ? 'Admins only.' : res.status === 404 ? 'The admin API is not available on this host.' : `Request failed (${res.status}).`);
    throw new AdminApiError(msg, res.status);
  }
  return data;
}

export interface BugReport {
  id: string;
  at: number;
  text: string;
  name: string;
  signedIn: boolean;
  status: 'open' | 'resolved';
  context: { mode: string; map: string; online: boolean; screen: string; agent: string; quality: string };
}

export const adminApi = {
  listUsers: () => call<UserList>('/api/manage/users'),
  updateUser: (a: UserAction) =>
    call<{ ok: boolean; changed: boolean; user: AdminUser | null }>('/api/manage/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(a),
    }),
  bugs: () => call<{ reports: BugReport[]; durable: boolean }>('/api/manage/bugs'),
  bugAction: (id: string, action: 'resolve' | 'reopen' | 'remove') =>
    call<{ reports: BugReport[]; durable: boolean }>('/api/manage/bugs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, action }),
    }),
  audit: () => call<{ entries: AuditEntry[]; store: { durable: boolean; kind: string } }>('/api/manage/audit'),
};

export type AdminApi = typeof adminApi;
