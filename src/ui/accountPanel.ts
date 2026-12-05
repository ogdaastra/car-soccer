import { Account, AccountStatus, loginUrl, logoutUrl, providerLabel } from '../account/account';
import { BETA_ENDS_AT, isBetaActive } from '../account/beta';
import { describeBan, PlayerBan } from '../account/registry';
import { SLOTS } from '../cosmetics/catalog';
import type { ProgressView } from '../progress/rules';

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
  onOpenCrates: () => void;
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
  private progress: ProgressView | null = null;
  private progressOnServer = false;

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

  setProgress(p: ProgressView, onServer: boolean): void {
    this.progress = p;
    this.progressOnServer = onServer;
    if (this.isOpen) this.render();
  }

  private progressCard(): string {
    const p = this.progress;
    if (!p) return '';
    const pct = p.need ? Math.min(100, (p.xp / p.need) * 100) : 0;
    return `<button type="button" class="acct-progress" id="acct-crates">
        <span class="acct-progress-lv"><span>Level</span><strong>${p.level}</strong></span>
        <span class="acct-progress-main">
          <span class="crates-xp" aria-hidden="true"><i style="width:${pct}%"></i></span>
          <span class="acct-progress-text">${p.xp} / ${p.need} XP · ${p.crates.length ? `${p.crates.length} crate${p.crates.length === 1 ? '' : 's'} to open` : `${p.wins} win${p.wins === 1 ? '' : 's'}`}</span>
          <span class="acct-progress-where">${this.progressOnServer ? 'Saved to your account' : 'Saved on this device'}</span>
        </span>
      </button>`;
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
        ${this.progressCard()}
        <p class="acct-note">Accounts use the Azure site's built-in sign-in, which isn't available on this host (local dev or another mirror). Open the game on its Azure address to sign in.</p>
        <p class="acct-note">${betaLine}</p>
        ${rewardList(false)}`;
    } else if (!account) {
      body = `
        ${this.progressCard()}
        <p class="acct-note">Sign in to keep your level, crates and parts on your account. Progress you earn as a guest stays on this device. ${betaLine}</p>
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
        ${this.progressCard()}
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
    this.root.querySelector('#acct-crates')?.addEventListener('click', () => {
      this.setOpen(false);
      this.cb.onOpenCrates();
    });
    this.root.querySelector('#acct-admin')?.addEventListener('click', () => {
      this.setOpen(false);
      this.cb.onOpenAdmin();
    });
  }
}
