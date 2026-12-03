/**
 * Accounts via Azure Static Web Apps built-in authentication.
 *
 * On the Azure site, `/.auth/login/<provider>` signs the player in (GitHub or Microsoft) and
 * `/.auth/me` returns who they are. No backend code or database is needed for sign-in itself.
 * On other hosts (local dev, Vercel) `/.auth/me` doesn't exist, so accounts show as unavailable.
 */

export type AuthProvider = 'github' | 'aad';

export interface Account {
  userId: string;
  name: string;
  provider: string;
}

export interface AccountStatus {
  /** false when this host has no /.auth endpoints (e.g. local dev or Vercel) */
  available: boolean;
  account: Account | null;
}

export async function fetchAccount(): Promise<AccountStatus> {
  try {
    const res = await fetch('/.auth/me', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok) return { available: false, account: null };
    const type = res.headers.get('content-type') ?? '';
    if (!type.includes('json')) return { available: false, account: null }; // SPA fallback served HTML
    const data = (await res.json()) as {
      clientPrincipal?: { userId?: string; userDetails?: string; identityProvider?: string } | null;
    };
    const p = data.clientPrincipal;
    if (!p || !p.userId) return { available: true, account: null };
    return {
      available: true,
      account: {
        userId: String(p.userId),
        // Microsoft sign-ins report an email address here; never show that to other players
        name: String(p.userDetails ?? 'Player').split('@')[0].slice(0, 32) || 'Player',
        provider: String(p.identityProvider ?? ''),
      },
    };
  } catch {
    return { available: false, account: null };
  }
}

export function loginUrl(provider: AuthProvider): string {
  const back = window.location.pathname + window.location.search;
  return `/.auth/login/${provider}?post_login_redirect_uri=${encodeURIComponent(back)}`;
}

export function logoutUrl(): string {
  return `/.auth/logout?post_logout_redirect_uri=${encodeURIComponent(window.location.pathname)}`;
}

export function providerLabel(provider: string): string {
  if (provider === 'github') return 'GitHub';
  if (provider === 'aad') return 'Microsoft';
  return provider || 'account';
}
