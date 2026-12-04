import { Account, AccountStatus, loginUrl, logoutUrl, providerLabel } from '../account/account';
import { BETA_ENDS_AT, isBetaActive } from '../account/beta';
import { describeBan, PlayerBan } from '../account/registry';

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
        <p class="acct-note">${betaLine}</p>`;
    } else if (!account) {
      body = `
        <p class="acct-note">Sign in to keep your name and unlock rewards. ${betaLine}</p>
        <div class="acct-actions">
          <a class="hud-chip hud-chip-primary acct-btn" href="${loginUrl('github')}">Sign in with GitHub</a>
          <a class="hud-chip acct-btn" href="${loginUrl('aad')}">Sign in with Microsoft</a>
        </div>`;
    } else {
      body = `
        <div class="acct-card">
          <div class="acct-avatar" aria-hidden="true">${esc(account.name.slice(0, 1).toUpperCase())}</div>
          <div>
            <div class="acct-name">${esc(account.name)} ${this.hasBeta ? '<span class="garage-beta-tag">Beta player</span>' : ''}</div>
            <div class="acct-sub">Signed in with ${esc(providerLabel(account.provider))}</div>
          </div>
        </div>
        ${this.ban ? `<p class="acct-note acct-banned">${esc(describeBan(this.ban))}${this.ban.reason ? ` Reason: ${esc(this.ban.reason)}` : ''} Online play is off for this account.</p>` : ''}
        <p class="acct-note">${
          this.hasBeta
            ? "Your beta rewards are unlocked: the <strong>Founder's Mark</strong> decal and the <strong>Prototype</strong> boost. Equip them in the Garage."
            : betaLine
        }</p>
        <div class="acct-actions">
          ${this.hasBeta ? '<button class="hud-chip hud-chip-primary acct-btn" id="acct-garage">Open Garage</button>' : ''}
          ${this.isAdmin ? '<button class="hud-chip acct-btn acct-admin-btn" id="acct-admin">Admin panel</button>' : ''}
          <a class="hud-chip acct-btn" href="${logoutUrl()}">Sign out</a>
        </div>`;
    }

    this.root.innerHTML = `
      <div class="play-menu acct-menu" role="dialog" aria-label="Account">
        <div class="play-head">
          <div class="garage-title">Account</div>
          <button class="hud-chip" id="acct-close">Close</button>
        </div>
        <section class="play-section">${body}</section>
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
