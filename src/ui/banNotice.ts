import { describeBan, PlayerBan } from '../account/registry';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Tells a banned player why, and that online play is off for them (offline play still works). */
export class BanNotice {
  public isOpen = false;
  private root: HTMLElement;

  constructor(parent: HTMLElement, private readonly onOpenChange: (open: boolean) => void) {
    this.root = document.createElement('div');
    this.root.className = 'play-menu-backdrop hidden';
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.setOpen(false);
    });
    parent.appendChild(this.root);
  }

  show(ban: PlayerBan): void {
    this.root.innerHTML = `
      <div class="play-menu ban-notice" role="alertdialog" aria-labelledby="ban-title" aria-describedby="ban-body">
        <div class="play-head">
          <div class="garage-title" id="ban-title">Account banned</div>
        </div>
        <section class="play-section" id="ban-body">
          <p class="ban-lead">${esc(describeBan(ban))}</p>
          ${ban.reason ? `<p class="ban-reason"><span>Reason</span>${esc(ban.reason)}</p>` : ''}
          <p class="acct-note">You can still play offline (free play, training and bot matches), but online rooms and the horn gallery are off for this account.</p>
          <div class="acct-actions"><button class="hud-chip hud-chip-primary acct-btn" id="ban-ok">OK</button></div>
        </section>
      </div>`;
    this.root.querySelector('#ban-ok')!.addEventListener('click', () => this.setOpen(false));
    this.setOpen(true);
    this.root.querySelector<HTMLButtonElement>('#ban-ok')!.focus();
  }

  setOpen(open: boolean): void {
    if (open === this.isOpen) return;
    this.isOpen = open;
    this.root.classList.toggle('hidden', !open);
    this.onOpenChange(open);
  }
}
