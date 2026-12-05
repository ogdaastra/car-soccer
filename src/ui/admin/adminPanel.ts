import { adminApi, AdminApi } from './adminApi';
import { esc, icon } from './util';
import { UsersSection } from './usersSection';
import { AuditSection } from './auditSection';
import { BugsSection } from './bugsSection';
import { notifyGalaxyVisibility } from '../galaxyNameShader';

/**
 * Admin panel shell.
 *
 * Tools live in ADMIN_SECTIONS: each is a nav entry plus a `mount` that renders into the main area.
 * To add a management tool later, write a section (see usersSection.ts) and add it to the list;
 * entries marked `soon` show in the nav as placeholders.
 */

export interface AdminContext {
  api: AdminApi;
  /** short message at the bottom of the panel */
  toast: (msg: string, kind?: 'ok' | 'error') => void;
  /** set the header's subtitle line for the current section */
  setSubtitle: (text: string) => void;
  /** the store kind reported by the server (for the status pill) */
  setStoreStatus: (durable: boolean) => void;
  /** notifies the game when an admin updates a player (so self changes reflect right away) */
  onUserUpdated?: (userId: string) => void;
}

export interface AdminSectionInstance {
  refresh(): void;
  destroy?(): void;
}

export interface AdminSection {
  id: string;
  label: string;
  icon: string;
  description: string;
  soon?: boolean;
  mount?: (el: HTMLElement, ctx: AdminContext) => AdminSectionInstance;
}

export const ADMIN_SECTIONS: AdminSection[] = [
  {
    id: 'users',
    label: 'Players',
    icon: 'users',
    description: 'Everyone who has signed in. Ban players, change beta, grant tags, manage levels, crates and garages, and keep notes.',
    mount: (el, ctx) => new UsersSection(el, ctx),
  },
  {
    id: 'bugs',
    label: 'Bug reports',
    icon: 'flag',
    description: 'What players sent with Report a bug, newest first.',
    mount: (el, ctx) => new BugsSection(el, ctx),
  },
  {
    id: 'audit',
    label: 'Audit log',
    icon: 'audit',
    description: 'Every admin action, newest first.',
    mount: (el, ctx) => new AuditSection(el, ctx),
  },
  { id: 'rooms', label: 'Live rooms', icon: 'rooms', description: '', soon: true },
  { id: 'horns', label: 'Horn gallery', icon: 'horns', description: '', soon: true },
  { id: 'announce', label: 'Announcements', icon: 'megaphone', description: '', soon: true },

];

export interface AdminPanelCallbacks {
  onOpenChange: (open: boolean) => void;
  onUserUpdated?: (userId: string) => void;
}

export class AdminPanel {
  public isOpen = false;
  private root: HTMLElement;
  private current: { section: AdminSection; inst: AdminSectionInstance } | null = null;
  private toastTimer = 0;
  private ctx: AdminContext;
  private adminName = '';

  constructor(parent: HTMLElement, private readonly cb: AdminPanelCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'adm-backdrop hidden';
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.setOpen(false);
    });
    this.root.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        e.stopPropagation();
        this.setOpen(false);
      }
    });
    parent.appendChild(this.root);
    this.ctx = {
      api: adminApi,
      toast: (msg, kind = 'ok') => this.toast(msg, kind),
      setSubtitle: (t) => {
        const el = this.root.querySelector('.adm-sub');
        if (el) el.textContent = t;
      },
      setStoreStatus: (durable) => {
        const el = this.root.querySelector<HTMLElement>('.adm-store');
        if (!el) return;
        el.className = `adm-store ${durable ? 'is-ok' : 'is-warn'}`;
        el.textContent = durable ? 'Saved to storage' : 'Memory only';
        el.title = durable
          ? 'The player registry is saved to Azure Storage.'
          : 'No storage configured: the registry resets whenever the API restarts. Set USERS_BLOB_URL in the Azure app settings.';
      },
      onUserUpdated: (userId) => this.cb.onUserUpdated?.(userId),
    };
  }

  /** Name shown in the sidebar footer. */
  setAdminName(name: string): void {
    this.adminName = name;
  }

  toggle(): void {
    this.setOpen(!this.isOpen);
  }

  setOpen(open: boolean): void {
    if (open === this.isOpen) return;
    this.isOpen = open;
    this.root.classList.toggle('hidden', !open);
    if (open) {
      this.render();
      this.show(this.current?.section.id ?? ADMIN_SECTIONS[0].id);
    } else {
      this.current?.inst.destroy?.();
      this.current = null;
      this.root.innerHTML = '';
      notifyGalaxyVisibility();
    }
    this.cb.onOpenChange(open);
  }

  private render(): void {
    const nav = ADMIN_SECTIONS.map(
      (s) => `
        <button class="adm-nav-item" data-section="${s.id}" ${s.soon ? 'disabled aria-disabled="true"' : ''}>
          ${icon(s.icon)}<span>${esc(s.label)}</span>${s.soon ? '<span class="adm-soon">Soon</span>' : ''}
        </button>`
    ).join('');
    this.root.innerHTML = `
      <div class="adm-shell" role="dialog" aria-modal="true" aria-label="Admin panel">
        <aside class="adm-nav">
          <div class="adm-brand">
            <div class="adm-brand-mark" aria-hidden="true">A</div>
            <div>
              <div class="adm-brand-title">Admin</div>
              <div class="adm-brand-sub">Nitrokick</div>
            </div>
          </div>
          <nav class="adm-nav-list">${nav}</nav>
          <div class="adm-nav-foot">
            <span class="adm-store">Checking storage…</span>
            ${this.adminName ? `<div class="adm-you">Signed in as <strong>${esc(this.adminName)}</strong></div>` : ''}
          </div>
        </aside>
        <section class="adm-main">
          <header class="adm-head">
            <div>
              <h2 class="adm-title"></h2>
              <p class="adm-sub"></p>
            </div>
            <div class="adm-head-actions">
              <button class="adm-btn" id="adm-refresh" title="Refresh">${icon('refresh')}<span>Refresh</span></button>
              <button class="adm-btn adm-btn-icon" id="adm-close" title="Close (Esc)" aria-label="Close">${icon('close')}</button>
            </div>
          </header>
          <div class="adm-body"></div>
          <div class="adm-toast" role="status" aria-live="polite"></div>
        </section>
      </div>`;
    this.root.querySelectorAll<HTMLButtonElement>('.adm-nav-item').forEach((b) =>
      b.addEventListener('click', () => this.show(b.dataset.section!))
    );
    this.root.querySelector('#adm-close')!.addEventListener('click', () => this.setOpen(false));
    this.root.querySelector('#adm-refresh')!.addEventListener('click', () => this.current?.inst.refresh());
    this.root.querySelector<HTMLElement>('.adm-shell')!.tabIndex = -1;
    this.root.querySelector<HTMLElement>('.adm-shell')!.focus();
  }

  private show(id: string): void {
    const section = ADMIN_SECTIONS.find((s) => s.id === id && !s.soon && s.mount);
    if (!section) return;
    this.current?.inst.destroy?.();
    this.root.querySelectorAll<HTMLButtonElement>('.adm-nav-item').forEach((b) =>
      b.classList.toggle('is-active', b.dataset.section === id)
    );
    this.root.querySelector('.adm-title')!.textContent = section.label;
    this.root.querySelector('.adm-sub')!.textContent = section.description;
    const body = this.root.querySelector<HTMLElement>('.adm-body')!;
    body.innerHTML = '';
    body.scrollTop = 0;
    this.current = { section, inst: section.mount!(body, this.ctx) };
  }

  private toast(msg: string, kind: 'ok' | 'error'): void {
    const el = this.root.querySelector<HTMLElement>('.adm-toast');
    if (!el) return;
    el.textContent = msg;
    el.className = `adm-toast is-shown ${kind === 'error' ? 'is-error' : ''}`;
    window.clearTimeout(this.toastTimer);
    this.toastTimer = window.setTimeout(() => el.classList.remove('is-shown'), 3200);
  }
}
