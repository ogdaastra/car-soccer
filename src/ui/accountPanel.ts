import { Account, AccountStatus, loginUrl, logoutUrl, providerLabel } from '../account/account';
import { BETA_ENDS_AT, isBetaActive } from '../account/beta';
import { describeBan, PlayerBan } from '../account/registry';
import { SLOTS } from '../cosmetics/catalog';

const CLOSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>';

/** Beta reward rows: every exclusive item in the catalog, with its swatch and slot. */
function rewardList(unlocked: boolean): string {
  const rows = SLOTS.flatMap((slot) =>
    slot.items
      .filter((it) => it.exclusive === 'beta')
      .map((it) => {
        const sw = it.swatch.length > 1 ? `linear-gradient(135deg, ${it.swatch.join(', ')})` : it.swatch[0];
        const kind = slot.id === 'decal' ? 'Decal' : slot.id === 'boostTrail' ? 'Boost' : slot.label;
        return `<li class="acct-reward ${unlocked ? 'is-unlocked' : ''}">
          <span class="acct-reward-swatch" style="background:${sw}" aria-hidden="true"></span>
          <span class="acct-reward-text"><span class="acct-reward-name">${it.name}</span><span class="acct-reward-kind">${kind}</span></span>
          <span class="acct-reward-state">${unlocked ? 'Unlocked' : 'Locked'}</span>
        </li>`;
      })
  );
  return rows.length ? `<ul class="acct-rewards" aria-label="Beta rewards">${rows.join('')}</ul>` : '';
}

export interface AccountPanelCallbacks {
  onOpenChange: (open: boolean) => void;
  onOpenGarage: () => void;
  onOpenAdmin: () => void;
}

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Sign in / out and see your account + beta rewards. */
export class AccountPanel {
  public isOpen = false;
  private root: HTMLElement;
  private status: AccountStatus = { available: false, account: null };
  private hasBeta = false;
  private isAdmin = false;
  private ban: PlayerBan | null = null;

  constructor(parent: HTMLElement, private readonly cb: AccountPanelCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'play-menu-backdrop hidden';
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.setOpen(false);
    });
    parent.appendChild(this.root);
  }

  setStatus(status: AccountStatus, hasBeta: boolean): void {
    this.status = status;
    this.hasBeta = hasBeta;
    if (this.isOpen) this.render();
  }

  /** Extra details from the player registry: admin access and any ban in force. */
  setRegistryInfo(isAdmin: boolean, ban: PlayerBan | null): void {
    this.isAdmin = isAdmin;
    this.ban = ban;
    if (this.isOpen) this.render();
  }

  get account(): Account | null {
    return this.status.account;
  }

  setOpen(open: boolean): void {
    if (open === this.isOpen) return;
    this.isOpen = open;
    this.root.classList.toggle('hidden', !open);
    if (open) this.render();
    this.cb.onOpenChange(open);
  }

  private render(): void {
    const { available, account } = this.status;
    const betaEnd = new Date(BETA_ENDS_AT).toLocaleString(undefined, { year: 'numeric', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const betaLine = isBetaActive()
      ? `Sign in before <strong>${betaEnd}</strong> to unlock the beta-only <strong>Founder's Mark</strong> decal and <strong>Prototype</strong> boost.`
      : `Beta sign-ups closed at ${betaEnd}. Beta rewards stay unlocked for players who signed in before then.`;

    let body: string;
    if (!available) {
      body = `
        <p class="acct-note">Accounts use the Azure site's built-in sign-in, which isn't available on this host (local dev or another mirror). Open the game on its Azure address to sign in.</p>
        <p class="acct-note">${betaLine}</p>
        ${rewardList(false)}`;
    } else if (!account) {
      body = `
        <p class="acct-note">Sign in to keep your name and unlock rewards. ${betaLine}</p>
        ${rewardList(false)}
        <div class="acct-actions">
          <a class="hud-chip hud-chip-primary acct-btn" href="${loginUrl('github')}">Sign in with GitHub</a>
          <a class="hud-chip acct-btn" href="${loginUrl('aad')}">Sign in with Microsoft</a>
        </div>`;
    } else {
      body = `
        <div class="acct-card">
          <div class="acct-avatar" aria-hidden="true">${esc(account.name.slice(0, 1).toUpperCase())}</div>
          <div>
            <div class="acct-name">${esc(account.name)} ${this.hasBeta ? '<span class="acct-beta">Beta player</span>' : ''}</div>
            <div class="acct-sub">Signed in with ${esc(providerLabel(account.provider))}</div>
          </div>
        </div>
        ${this.ban ? `<p class="acct-note acct-banned">${esc(describeBan(this.ban))}${this.ban.reason ? ` Reason: ${esc(this.ban.reason)}` : ''} Online play is off for this account.</p>` : ''}
        <p class="acct-note">${
          this.hasBeta
            ? 'Your beta rewards are unlocked. Equip them in the Garage.'
            : betaLine
        }</p>
        ${rewardList(this.hasBeta)}
        <div class="acct-actions">
          ${this.hasBeta ? '<button class="hud-chip hud-chip-primary acct-btn" id="acct-garage">Open Garage</button>' : ''}
          ${this.isAdmin ? '<button class="hud-chip acct-btn acct-admin-btn" id="acct-admin">Admin panel</button>' : ''}
          <a class="hud-chip acct-btn" href="${logoutUrl()}">Sign out</a>
        </div>`;
    }

    this.root.innerHTML = `
      <div class="play-menu acct-menu nk-dialog" role="dialog" aria-modal="true" aria-labelledby="acct-title">
        <header class="nk-dialog-head">
          <h2 class="nk-title" id="acct-title">Account</h2>
          <button type="button" class="nk-close" id="acct-close" aria-label="Close" title="Close (Esc)">${CLOSE_ICON}</button>
        </header>
        <section class="acct-body">${body}</section>
      </div>`;
    this.root.querySelector('#acct-close')!.addEventListener('click', () => this.setOpen(false));
    this.root.querySelector('#acct-garage')?.addEventListener('click', () => {
      this.setOpen(false);
      this.cb.onOpenGarage();
    });
    this.root.querySelector('#acct-admin')?.addEventListener('click', () => {
      this.setOpen(false);
      this.cb.onOpenAdmin();
    });
  }
}
