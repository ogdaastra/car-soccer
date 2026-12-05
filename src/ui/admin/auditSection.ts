import type { AdminContext, AdminSectionInstance } from './adminPanel';
import { AdminApiError } from './adminApi';
import { esc, fmtAgo, fmtDateTime } from './util';

const ACTION_LABEL: Record<string, string> = {
  ban: 'Ban',
  unban: 'Unban',
  beta: 'Beta',
  horns: 'Horns',
  tag: 'Tag',
  garage: 'Garage',
  crate: 'Crate',
  level: 'Level',
  progress: 'Progress',
  note: 'Note',
};

/** Audit log: every admin action, newest first. */
export class AuditSection implements AdminSectionInstance {
  private alive = true;

  constructor(private readonly el: HTMLElement, private readonly ctx: AdminContext) {
    this.el.innerHTML = '<div class="adm-empty">Loading…</div>';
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
      const { entries, store } = await this.ctx.api.audit();
      if (!this.alive) return;
      this.ctx.setStoreStatus(store.durable);
      if (!entries.length) {
        this.el.innerHTML = '<div class="adm-empty">No admin actions yet.</div>';
        return;
      }
      this.el.innerHTML = `
        <ol class="adm-audit">
          ${entries
            .map(
              (e) => `
            <li class="adm-audit-row">
              <span class="adm-badge is-${esc(e.action)}">${esc(ACTION_LABEL[e.action] ?? e.action)}</span>
              <div class="adm-audit-text">
                <div><strong>${esc(e.by)}</strong> → <strong>${esc(e.targetName || e.target)}</strong>${e.detail ? `: ${esc(e.detail)}` : ''}</div>
                <div class="adm-player-sub" title="${esc(fmtDateTime(e.at))}">${esc(fmtAgo(e.at))}</div>
              </div>
            </li>`
            )
            .join('')}
        </ol>`;
    } catch (e) {
      if (!this.alive) return;
      this.el.innerHTML = `<div class="adm-empty is-error">${esc(e instanceof AdminApiError ? e.message : 'Could not load the audit log.')}</div>`;
    }
  }
}
