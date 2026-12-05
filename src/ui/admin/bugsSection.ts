import type { AdminContext, AdminSectionInstance } from './adminPanel';
import { AdminApiError, type BugReport } from './adminApi';
import { esc, fmtAgo, fmtDateTime } from './util';

/** Bug reports players sent from the game. Mark them fixed, reopen, or remove them. */
export class BugsSection implements AdminSectionInstance {
  private alive = true;
  private showResolved = false;
  private reports: BugReport[] = [];

  constructor(private readonly el: HTMLElement, private readonly ctx: AdminContext) {
    this.el.innerHTML = '<div class="adm-empty">Loading…</div>';
    this.el.addEventListener('click', (e) => {
      const t = (e.target as HTMLElement).closest<HTMLElement>('[data-bug-act]');
      if (t) void this.act(t.dataset.bugId!, t.dataset.bugAct as 'resolve' | 'reopen' | 'remove');
      if ((e.target as HTMLElement).closest('[data-bug-filter]')) {
        this.showResolved = !this.showResolved;
        this.draw();
      }
    });
    this.refresh();
  }

  destroy(): void {
    this.alive = false;
  }

  refresh(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const { reports } = await this.ctx.api.bugs();
      if (!this.alive) return;
      this.reports = reports;
      this.draw();
    } catch (e) {
      if (!this.alive) return;
      this.el.innerHTML = `<div class="adm-empty is-error">${esc(e instanceof AdminApiError ? e.message : 'Could not load bug reports.')}</div>`;
    }
  }

  private async act(id: string, action: 'resolve' | 'reopen' | 'remove'): Promise<void> {
    try {
      const { reports } = await this.ctx.api.bugAction(id, action);
      if (!this.alive) return;
      this.reports = reports;
      this.draw();
      this.ctx.toast(action === 'remove' ? 'Report removed' : action === 'resolve' ? 'Marked fixed' : 'Reopened');
    } catch (e) {
      this.ctx.toast(e instanceof AdminApiError ? e.message : 'Could not update the report.', 'error');
    }
  }

  private draw(): void {
    const open = this.reports.filter((r) => r.status === 'open');
    const shown = this.showResolved ? this.reports : open;
    this.ctx.setSubtitle(`${open.length} open · ${this.reports.length - open.length} fixed`);
    const filter = `<button class="adm-btn" data-bug-filter type="button">${this.showResolved ? 'Hide fixed reports' : 'Show fixed reports'}</button>`;
    if (!shown.length) {
      this.el.innerHTML = `<div class="adm-bugs-bar">${filter}</div><div class="adm-empty">${this.reports.length ? 'No open reports.' : 'No bug reports yet.'}</div>`;
      return;
    }
    this.el.innerHTML = `
      <div class="adm-bugs-bar">${filter}</div>
      <ol class="adm-audit adm-bugs">
        ${shown
          .map((r) => {
            const c = r.context;
            const where = [c.mode, c.map, c.online ? 'online' : '', c.screen, c.quality ? `${c.quality} graphics` : ''].filter(Boolean).join(', ');
            return `
          <li class="adm-audit-row adm-bug ${r.status === 'resolved' ? 'is-resolved' : ''}">
            <span class="adm-badge ${r.status === 'resolved' ? 'is-unban' : 'is-ban'}">${r.status === 'resolved' ? 'Fixed' : 'Open'}</span>
            <div class="adm-audit-text">
              <div class="adm-bug-text">${esc(r.text)}</div>
              <div class="adm-player-sub" title="${esc(fmtDateTime(r.at))}">
                ${esc(r.name)}${r.signedIn ? '' : ' (not signed in)'} · ${esc(fmtAgo(r.at))}${where ? ` · ${esc(where)}` : ''}
              </div>
              ${c.agent ? `<div class="adm-player-sub adm-bug-agent">${esc(c.agent)}</div>` : ''}
            </div>
            <div class="adm-bug-actions">
              ${
                r.status === 'open'
                  ? `<button class="adm-btn" type="button" data-bug-act="resolve" data-bug-id="${r.id}">Mark fixed</button>`
                  : `<button class="adm-btn" type="button" data-bug-act="reopen" data-bug-id="${r.id}">Reopen</button>`
              }
              <button class="adm-btn is-danger" type="button" data-bug-act="remove" data-bug-id="${r.id}">Remove</button>
            </div>
          </li>`;
          })
          .join('')}
      </ol>`;
  }
}
