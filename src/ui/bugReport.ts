/**
 * "Report a bug": a short form that sends what went wrong (plus where you were: mode, map,
 * graphics, browser) to /api/bugs, where the admin reads it in the admin panel.
 */
export interface BugReportContext {
  mode: string;
  map: string;
  online: boolean;
  screen: string;
  quality: string;
}

export interface BugReportCallbacks {
  getContext: () => BugReportContext;
  getName: () => string;
  onOpenChange: (open: boolean) => void;
}

export class BugReportDialog {
  isOpen = false;
  private root: HTMLElement;
  private sending = false;

  constructor(parent: HTMLElement, private readonly cb: BugReportCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'bug-backdrop hidden';
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.setOpen(false);
    });
    this.root.addEventListener('keydown', (e) => {
      e.stopPropagation(); // typing must not drive the car
      if (e.key === 'Escape') this.setOpen(false);
    });
    this.root.addEventListener('keyup', (e) => e.stopPropagation());
    parent.appendChild(this.root);
  }

  setOpen(open: boolean): void {
    if (open === this.isOpen) return;
    this.isOpen = open;
    this.root.classList.toggle('hidden', !open);
    if (open) this.render();
    else this.root.innerHTML = '';
    this.cb.onOpenChange(open);
  }

  private render(): void {
    const c = this.cb.getContext();
    const where = [c.mode, c.map, c.online ? 'online' : '', `${c.quality} graphics`].filter(Boolean).join(', ');
    this.root.innerHTML = `
      <form class="bug-dialog" role="dialog" aria-modal="true" aria-labelledby="bug-title">
        <h2 id="bug-title">Report a bug</h2>
        <p class="bug-lede">What happened, and what were you doing just before? Steps to make it happen again help the most.</p>
        <textarea class="bug-text" maxlength="2000" rows="6" required placeholder="e.g. I picked the Founder's Mark decal, changed my paint, then the decal turned grey"></textarea>
        <p class="bug-meta">Sent with your report: ${escapeHtml(where)}, and your browser version.</p>
        <p class="bug-status" role="status" aria-live="polite"></p>
        <div class="bug-actions">
          <button type="button" class="hud-chip bug-cancel">Cancel</button>
          <button type="submit" class="hud-chip bug-send">Send report</button>
        </div>
      </form>`;
    const form = this.root.querySelector<HTMLFormElement>('form')!;
    const text = this.root.querySelector<HTMLTextAreaElement>('.bug-text')!;
    this.root.querySelector('.bug-cancel')!.addEventListener('click', () => this.setOpen(false));
    form.addEventListener('submit', (e) => {
      e.preventDefault();
      void this.send(text.value);
    });
    window.setTimeout(() => text.focus(), 30);
  }

  private async send(raw: string): Promise<void> {
    if (this.sending) return;
    const status = this.root.querySelector<HTMLElement>('.bug-status')!;
    const btn = this.root.querySelector<HTMLButtonElement>('.bug-send')!;
    const text = raw.trim();
    if (text.length < 5) {
      status.textContent = 'Tell us a little more about the bug.';
      status.className = 'bug-status is-error';
      return;
    }
    this.sending = true;
    btn.disabled = true;
    btn.textContent = 'Sending…';
    const c = this.cb.getContext();
    let message = 'Could not reach the server. Check your connection and try again.';
    let ok = false;
    try {
      const res = await fetch('/api/bugs', {
        method: 'POST',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ text, name: this.cb.getName(), context: { ...c, agent: navigator.userAgent.slice(0, 200) } }),
      });
      const data = (await res.json().catch(() => null)) as { ok?: boolean; error?: string } | null;
      ok = res.ok && !!data?.ok;
      if (!ok) message = data?.error ?? (res.status === 404 ? 'Bug reports only work on the live site.' : `Could not send the report (${res.status}).`);
    } catch {
      /* message stays */
    }
    this.sending = false;
    if (!this.isOpen) return;
    if (ok) {
      const form = this.root.querySelector('form')!;
      form.innerHTML = `
        <h2 id="bug-title">Report sent</h2>
        <p class="bug-lede">Thanks. The report is with the developer.</p>
        <div class="bug-actions"><button type="button" class="hud-chip bug-send bug-done">Close</button></div>`;
      form.querySelector('.bug-done')!.addEventListener('click', () => this.setOpen(false));
      return;
    }
    status.textContent = message;
    status.className = 'bug-status is-error';
    btn.disabled = false;
    btn.textContent = 'Send report';
  }
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
}
