import type { AdminContext, AdminSectionInstance } from './adminPanel';
import { AdminApiError, AdminUser, BetaMode, UserList } from './adminApi';
import { esc, fmtAgo, fmtDateTime, fmtLeft, providerName } from './util';
import { GarageEditor } from './garageEditor';
import { CRATES, CRATE_TIERS, ITEM_RARITY, RARITIES, REWARDS, levelNeed } from '../../progress/rules';
import type { PlayerTagId } from '../../account/tags';
import { syncGalaxyNames } from '../galaxyNameShader';
import { renderPlayerNameHtml, renderTagBadgeHtml } from '../playerBadge';

type Filter = 'all' | 'beta' | 'nobeta' | 'banned';
type Sort = 'lastSeen' | 'firstSeen' | 'name';

const ROW_LIMIT = 200;
const BAN_LENGTHS: { label: string; days: number | null }[] = [
  { label: '1 day', days: 1 },
  { label: '3 days', days: 3 },
  { label: '7 days', days: 7 },
  { label: '30 days', days: 30 },
  { label: 'Permanent', days: null },
];

/** Players: list, search and filter everyone in the registry; ban, change beta, keep notes. */
export class UsersSection implements AdminSectionInstance {
  private data: UserList | null = null;
  private query = '';
  private filter: Filter = 'all';
  private sort: Sort = 'lastSeen';
  private selectedId: string | null = null;
  private busy = false;
  private banArmTimer = 0;
  private resetArmTimer = 0;
  private alive = true;
  private garageEditor: GarageEditor | null = null;

  constructor(private readonly el: HTMLElement, private readonly ctx: AdminContext) {
    this.el.innerHTML = `
      <div class="adm-banner-slot"></div>
      <div class="adm-stats"></div>
      <div class="adm-toolbar">
        <label class="adm-search">
          <span class="adm-visually-hidden">Search players</span>
          <input type="search" id="adm-q" placeholder="Search by name or id" autocomplete="off" spellcheck="false" />
        </label>
        <div class="adm-seg" role="radiogroup" aria-label="Filter">
          ${(['all', 'beta', 'nobeta', 'banned'] as Filter[])
            .map((f) => `<button role="radio" data-filter="${f}">${{ all: 'All', beta: 'Beta', nobeta: 'No beta', banned: 'Banned' }[f]}</button>`)
            .join('')}
        </div>
        <label class="adm-select">
          <span>Sort</span>
          <select id="adm-sort">
            <option value="lastSeen">Last seen</option>
            <option value="firstSeen">First seen</option>
            <option value="name">Name</option>
          </select>
        </label>
      </div>
      <div class="adm-split">
        <div class="adm-table-wrap"><div class="adm-empty">Loading players…</div></div>
        <aside class="adm-detail" hidden></aside>
      </div>`;
    const q = this.el.querySelector<HTMLInputElement>('#adm-q')!;
    q.addEventListener('input', () => {
      this.query = q.value.trim().toLowerCase();
      this.renderList();
    });
    this.el.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((b) =>
      b.addEventListener('click', () => {
        this.filter = b.dataset.filter as Filter;
        this.renderList();
      })
    );
    const sort = this.el.querySelector<HTMLSelectElement>('#adm-sort')!;
    sort.addEventListener('change', () => {
      this.sort = sort.value as Sort;
      this.renderList();
    });
    this.refresh();
  }

  destroy(): void {
    this.alive = false;
    window.clearTimeout(this.banArmTimer);
    window.clearTimeout(this.resetArmTimer);
    this.garageEditor?.close();
  }

  refresh(): void {
    void this.load();
  }

  private async load(): Promise<void> {
    try {
      const data = await this.ctx.api.listUsers();
      if (!this.alive) return;
      this.data = data;
      this.ctx.setStoreStatus(data.store.durable);
      this.renderBanner();
      this.renderStats();
      this.renderList();
      this.renderDetail();
    } catch (e) {
      if (!this.alive) return;
      const msg = e instanceof AdminApiError ? e.message : 'Could not load players.';
      this.el.querySelector('.adm-table-wrap')!.innerHTML = `<div class="adm-empty is-error">${esc(msg)}</div>`;
    }
  }

  private renderBanner(): void {
    const slot = this.el.querySelector('.adm-banner-slot')!;
    if (!this.data || this.data.store.durable) {
      slot.innerHTML = '';
      return;
    }
    slot.innerHTML = `
      <div class="adm-banner is-warn">
        <strong>Memory only.</strong> The player registry resets whenever the API restarts, and bans and beta changes go with it.
        Add a <code>USERS_BLOB_URL</code> app setting in Azure to keep it (see AZURE_DEPLOY.md).
      </div>`;
  }

  private renderStats(): void {
    if (!this.data) return;
    const s = this.data.stats;
    const cutoff = fmtDateTime(this.data.betaCutoff);
    const card = (label: string, value: number, hint: string, tone = '') =>
      `<div class="adm-stat ${tone}"><div class="adm-stat-value">${value.toLocaleString()}</div><div class="adm-stat-label">${label}</div><div class="adm-stat-hint">${hint}</div></div>`;
    this.el.querySelector('.adm-stats')!.innerHTML =
      card('Players', s.players, 'signed in at least once') +
      card('Active today', s.activeToday, 'seen in the last 24 h') +
      card('Beta players', s.beta, `cutoff ${esc(cutoff)}`, 'is-beta') +
      card('Banned', s.banned, 'bans in force now', s.banned ? 'is-danger' : '');
  }

  private visibleUsers(): AdminUser[] {
    if (!this.data) return [];
    const q = this.query;
    const list = this.data.users.filter((u) => {
      if (this.filter === 'beta' && !u.hasBeta) return false;
      if (this.filter === 'nobeta' && u.hasBeta) return false;
      if (this.filter === 'banned' && !u.banned) return false;
      if (q && !u.name.toLowerCase().includes(q) && !u.id.toLowerCase().includes(q)) return false;
      return true;
    });
    if (this.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name));
    else if (this.sort === 'firstSeen') list.sort((a, b) => b.firstSeen - a.firstSeen);
    else list.sort((a, b) => b.lastSeen - a.lastSeen);
    return list;
  }

  private betaBadge(u: AdminUser): string {
    if (u.betaSource === 'revoked') return '<span class="adm-badge is-revoked">Revoked</span>';
    if (!u.hasBeta) return '<span class="adm-muted">None</span>';
    const why = { granted: 'granted', early: 'early', device: 'device', none: '', revoked: '' }[u.betaSource];
    return `<span class="adm-badge is-beta">Beta</span><span class="adm-badge-why">${why}</span>`;
  }

  private statusBadge(u: AdminUser): string {
    if (!u.banned) return '<span class="adm-badge is-ok">Active</span>';
    return `<span class="adm-badge is-danger">Banned</span><span class="adm-badge-why">${u.ban?.until ? `<span title="until ${esc(fmtDateTime(u.ban.until))}">${esc(fmtLeft(u.ban.until))}</span>` : 'permanent'}</span>`;
  }

  private renderList(): void {
    this.el.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((b) => {
      const on = b.dataset.filter === this.filter;
      b.classList.toggle('is-on', on);
      b.setAttribute('aria-checked', String(on));
    });
    const wrap = this.el.querySelector('.adm-table-wrap')!;
    if (!this.data) return;
    const users = this.visibleUsers();
    if (!this.data.users.length) {
      wrap.innerHTML = `<div class="adm-empty">No players yet. Players appear here the first time they sign in to the game.</div>`;
      return;
    }
    if (!users.length) {
      wrap.innerHTML = `<div class="adm-empty">No players match.</div>`;
      return;
    }
    const rows = users
      .slice(0, ROW_LIMIT)
      .map(
        (u) => `
        <tr data-id="${esc(u.id)}" class="${u.id === this.selectedId ? 'is-selected' : ''}" tabindex="0">
          <td>
            <div class="adm-player">
              <div class="adm-avatar ${u.galaxyName ? 'is-galaxy' : ''}" aria-hidden="true">${esc(u.name.slice(0, 1).toUpperCase())}</div>
              <div>
                <div class="adm-player-name">${renderPlayerNameHtml(u.name, { galaxy: !!u.galaxyName, tags: u.unlockedTags, compactTags: true })}${u.id === this.data!.you.userId ? ' <span class="adm-you-tag">you</span>' : ''}</div>
                <div class="adm-player-sub">${esc(providerName(u.provider))}${u.note ? ' · has note' : ''}</div>
              </div>
            </div>
          </td>
          <td class="adm-num">${u.progress ? `<span class="adm-level">${u.progress.level}</span>${u.progress.crates.length ? `<span class="adm-badge-why">${u.progress.crates.length} crate${u.progress.crates.length === 1 ? '' : 's'}</span>` : ''}` : '<span class="adm-muted">—</span>'}</td>
          <td title="${esc(fmtDateTime(u.firstSeen))}">${esc(fmtAgo(u.firstSeen))}</td>
          <td title="${esc(fmtDateTime(u.lastSeen))}">${esc(fmtAgo(u.lastSeen))}</td>
          <td>${this.betaBadge(u)}</td>
          <td>${u.canUploadHorns ? `<span class="adm-badge is-ok">Upload</span>${u.horns === 'granted' ? '<span class="adm-badge-why">allowed</span>' : ''}` : u.horns === 'revoked' ? '<span class="adm-badge is-revoked">Blocked</span>' : '<span class="adm-muted">—</span>'}</td>
          <td>${this.statusBadge(u)}</td>
        </tr>`
      )
      .join('');
    wrap.innerHTML = `
      <table class="adm-table">
        <thead><tr><th>Player</th><th>Level</th><th>First seen</th><th>Last seen</th><th>Beta</th><th>Horns</th><th>Status</th></tr></thead>
        <tbody>${rows}</tbody>
      </table>
      ${users.length > ROW_LIMIT ? `<div class="adm-more">Showing ${ROW_LIMIT} of ${users.length}. Search to narrow it down.</div>` : ''}`;
    wrap.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach((tr) => {
      const open = () => this.select(tr.dataset.id!);
      tr.addEventListener('click', open);
      tr.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          open();
        }
      });
    });
    syncGalaxyNames(wrap);
  }

  private select(id: string | null): void {
    this.selectedId = id;
    this.el.querySelectorAll<HTMLTableRowElement>('tbody tr').forEach((tr) => tr.classList.toggle('is-selected', tr.dataset.id === id));
    this.renderDetail();
  }

  private betaExplain(u: AdminUser): string {
    const cutoff = this.data ? fmtDateTime(this.data.betaCutoff) : '';
    switch (u.betaSource) {
      case 'granted':
        return 'Has beta: granted by an admin.';
      case 'revoked':
        return 'No beta: revoked by an admin.';
      case 'early':
        return `Has beta: first signed in ${fmtDateTime(u.firstSeen)}, before the cutoff (${cutoff}).`;
      case 'device':
        return `Has beta: their device earned it before the cutoff (${cutoff}). Revoke it if that looks wrong.`;
      default:
        return `No beta: first signed in after the cutoff (${cutoff}).`;
    }
  }

  private hornExplain(u: AdminUser): string {
    if (u.banned) return 'Can\'t upload horns while banned.';
    if (u.horns === 'granted') return 'Can upload horns: allowed by an admin.';
    if (u.horns === 'revoked') return 'Can\'t upload horns: blocked by an admin.';
    return u.hasBeta ? 'Can upload horns: beta players get this automatically.' : 'Can\'t upload horns: it\'s a beta reward.';
  }

  private tagsExplain(u: AdminUser): string {
    const unlocked = u.unlockedTags ?? [];
    if (!unlocked.length) return 'No tags unlocked. BETA unlocks automatically for beta testers; DEV and CONTRIBUTOR are only granted here.';
    const active = new Set(u.activeTags ?? unlocked);
    const hidden = unlocked.filter((t) => !active.has(t));
    const list = unlocked.map((t) => t.toUpperCase()).join(', ');
    return hidden.length
      ? `Unlocked: ${list} (player toggled off: ${hidden.map((t) => t.toUpperCase()).join(', ')}).`
      : `Unlocked and shown next to name: ${list}.`;
  }

  private renderDetail(): void {
    const aside = this.el.querySelector<HTMLElement>('.adm-detail')!;
    const u = this.data?.users.find((x) => x.id === this.selectedId);
    if (!u) {
      aside.hidden = true;
      aside.innerHTML = '';
      this.el.querySelector('.adm-split')!.classList.remove('has-detail');
      return;
    }
    this.el.querySelector('.adm-split')!.classList.add('has-detail');
    aside.hidden = false;
    const isYou = u.id === this.data!.you.userId;
    const tags = u.tags ?? { dev: false, contributor: false, beta: 'auto' as BetaMode };
    const modeBtn = (mode: BetaMode, label: string) =>
      `<button role="radio" data-beta="${mode}" class="${u.beta === mode ? 'is-on' : ''}" aria-checked="${u.beta === mode}">${label}</button>`;
    const hornBtn = (mode: BetaMode, label: string) =>
      `<button role="radio" data-horns="${mode}" class="${u.horns === mode ? 'is-on' : ''}" aria-checked="${u.horns === mode}">${label}</button>`;
    const tagGrantBtn = (tag: 'dev' | 'contributor', granted: boolean, label: string) => {
      const mode = granted ? 'granted' : 'none';
      const on = tags[tag] === granted;
      return `<button role="radio" data-tag="${tag}" data-tag-mode="${mode}" class="${on ? 'is-on' : ''}" aria-checked="${on}">${label}</button>`;
    };
    const tagBetaBtn = (mode: BetaMode, label: string) => {
      const on = tags.beta === mode;
      return `<button role="radio" data-tag="beta" data-tag-mode="${mode}" class="${on ? 'is-on' : ''}" aria-checked="${on}">${label}</button>`;
    };
    const banBlock = u.banned
      ? `
        <div class="adm-ban-card">
          <div class="adm-ban-title">Banned ${u.ban?.until ? `until ${esc(fmtDateTime(u.ban.until))}` : 'permanently'}</div>
          <div class="adm-ban-reason">${esc(u.ban?.reason ?? '')}</div>
          <div class="adm-ban-meta">by ${esc(u.ban?.by ?? '?')} · ${esc(fmtDateTime(u.ban?.at ?? 0))}</div>
          <button class="adm-btn" id="adm-unban">Unban</button>
        </div>`
      : isYou
        ? '<p class="adm-muted">This is your account.</p>'
        : `
        <div class="adm-field">
          <label for="adm-ban-reason">Reason (shown to the player)</label>
          <input id="adm-ban-reason" type="text" maxlength="200" placeholder="e.g. Griefing in online matches" />
        </div>
        <div class="adm-field-row">
          <label class="adm-select"><span>Length</span>
            <select id="adm-ban-days">${BAN_LENGTHS.map((b, i) => `<option value="${i}" ${b.days === 7 ? 'selected' : ''}>${b.label}</option>`).join('')}</select>
          </label>
          <button class="adm-btn is-danger" id="adm-ban">Ban player</button>
        </div>
        <p class="adm-hint">Banned players can still play offline, but can't host or join online rooms or add horns to the gallery.</p>`;

    aside.innerHTML = `
      <div class="adm-detail-head">
        <div class="adm-avatar is-lg ${u.galaxyName ? 'is-galaxy' : ''}" aria-hidden="true">${esc(u.name.slice(0, 1).toUpperCase())}</div>
        <div class="adm-detail-id">
          <div class="adm-detail-name">${renderPlayerNameHtml(u.name, { galaxy: !!u.galaxyName, tags: u.unlockedTags, compactTags: true })}</div>
          <div class="adm-player-sub">${esc(providerName(u.provider))}${u.galaxyName ? ' · Galaxy name' : ''}</div>
        </div>
        <button class="adm-btn adm-btn-icon" id="adm-detail-close" aria-label="Close details">×</button>
      </div>
      <dl class="adm-facts">
        <div><dt>First seen</dt><dd>${esc(fmtDateTime(u.firstSeen))}</dd></div>
        <div><dt>Last seen</dt><dd>${esc(fmtDateTime(u.lastSeen))}</dd></div>
        <div><dt>Visits</dt><dd>${u.visits.toLocaleString()}</dd></div>
        <div><dt>User id</dt><dd><code class="adm-code" title="Click to copy" id="adm-copy-id">${esc(u.id)}</code></dd></div>
      </dl>

      <section class="adm-card">
        <h3>Beta rewards</h3>
        <div class="adm-seg is-wide" role="radiogroup" aria-label="Beta status">
          ${modeBtn('auto', 'Automatic')}${modeBtn('granted', 'Granted')}${modeBtn('revoked', 'Revoked')}
        </div>
        <p class="adm-hint ${u.hasBeta ? 'is-good' : ''}">${esc(this.betaExplain(u))}</p>
      </section>

      <section class="adm-card">
        <h3>Scoreboard tags</h3>
        <div class="adm-tag-rows">
          <div class="adm-tag-row">
            <div class="adm-tag-label">${renderTagBadgeHtml('dev')}</div>
            <div class="adm-seg" role="radiogroup" aria-label="DEV tag">
              ${tagGrantBtn('dev', false, 'Locked')}${tagGrantBtn('dev', true, 'Granted')}
            </div>
          </div>
          <div class="adm-tag-row">
            <div class="adm-tag-label">${renderTagBadgeHtml('beta')}</div>
            <div class="adm-seg" role="radiogroup" aria-label="BETA tag">
              ${tagBetaBtn('auto', 'Auto')}${tagBetaBtn('granted', 'Granted')}${tagBetaBtn('revoked', 'Revoked')}
            </div>
          </div>
          <div class="adm-tag-row">
            <div class="adm-tag-label">${renderTagBadgeHtml('contributor')}</div>
            <div class="adm-seg" role="radiogroup" aria-label="CONTRIBUTOR tag">
              ${tagGrantBtn('contributor', false, 'Locked')}${tagGrantBtn('contributor', true, 'Granted')}
            </div>
          </div>
        </div>
        <p class="adm-hint ${(u.unlockedTags?.length ?? 0) > 0 ? 'is-good' : ''}">${esc(this.tagsExplain(u))}</p>
      </section>

      <section class="adm-card">
        <h3>Goal horn uploads</h3>
        <div class="adm-seg is-wide" role="radiogroup" aria-label="Horn upload access">
          ${hornBtn('auto', 'Automatic')}${hornBtn('granted', 'Allowed')}${hornBtn('revoked', 'Blocked')}
        </div>
        <p class="adm-hint ${u.canUploadHorns ? 'is-good' : ''}">${esc(this.hornExplain(u))}</p>
      </section>

      ${this.progressCards(u)}

      <section class="adm-card">
        <h3>Ban</h3>
        ${banBlock}
      </section>

      <section class="adm-card">
        <h3>Admin note</h3>
        <textarea id="adm-note" maxlength="500" rows="3" placeholder="Only admins see this">${esc(u.note)}</textarea>
        <div class="adm-field-row is-end"><button class="adm-btn" id="adm-note-save">Save note</button></div>
      </section>`;

    aside.querySelector('#adm-detail-close')!.addEventListener('click', () => this.select(null));
    aside.querySelector('#adm-copy-id')!.addEventListener('click', () => {
      void navigator.clipboard?.writeText(u.id).then(
        () => this.ctx.toast('User id copied'),
        () => undefined
      );
    });
    aside.querySelectorAll<HTMLButtonElement>('[data-beta]').forEach((b) =>
      b.addEventListener('click', () => {
        const mode = b.dataset.beta as BetaMode;
        if (mode === u.beta) return;
        void this.act({ action: 'beta', userId: u.id, mode }, `Beta set to ${b.textContent} for ${u.name}`);
      })
    );
    aside.querySelectorAll<HTMLButtonElement>('[data-tag]').forEach((b) =>
      b.addEventListener('click', () => {
        const tag = b.dataset.tag as PlayerTagId;
        const mode = b.dataset.tagMode as BetaMode | 'none';
        if (tag === 'beta' && mode === tags.beta) return;
        if (tag !== 'beta' && (mode === 'granted') === tags[tag]) return;
        void this.act({ action: 'tag', userId: u.id, tag, mode }, `${tag.toUpperCase()} tag updated for ${u.name}`);
      })
    );
    aside.querySelectorAll<HTMLButtonElement>('[data-horns]').forEach((b) =>
      b.addEventListener('click', () => {
        const mode = b.dataset.horns as BetaMode;
        if (mode === u.horns) return;
        void this.act({ action: 'horns', userId: u.id, mode }, `Horn uploads set to ${b.textContent} for ${u.name}`);
      })
    );
    aside.querySelector('#adm-unban')?.addEventListener('click', () => void this.act({ action: 'unban', userId: u.id }, `${u.name} unbanned`));
    const banBtn = aside.querySelector<HTMLButtonElement>('#adm-ban');
    banBtn?.addEventListener('click', () => {
      // two-step: the first click arms the button for a few seconds
      if (!banBtn.classList.contains('is-armed')) {
        banBtn.classList.add('is-armed');
        banBtn.textContent = 'Click again to ban';
        window.clearTimeout(this.banArmTimer);
        this.banArmTimer = window.setTimeout(() => {
          banBtn.classList.remove('is-armed');
          banBtn.textContent = 'Ban player';
        }, 4000);
        return;
      }
      const reason = (aside.querySelector<HTMLInputElement>('#adm-ban-reason')!.value || '').trim();
      const len = BAN_LENGTHS[Number(aside.querySelector<HTMLSelectElement>('#adm-ban-days')!.value)] ?? BAN_LENGTHS[2];
      void this.act({ action: 'ban', userId: u.id, reason: reason || 'Breaking the rules', days: len.days }, `${u.name} banned (${len.label.toLowerCase()})`);
    });
    this.bindProgress(aside, u);
    aside.querySelector('#adm-note-save')!.addEventListener('click', () => {
      const note = aside.querySelector<HTMLTextAreaElement>('#adm-note')!.value;
      void this.act({ action: 'note', userId: u.id, note }, 'Note saved');
    });
    syncGalaxyNames(aside);
  }

  private progressCards(u: AdminUser): string {
    const p = u.progress;
    if (!p) return '';
    const pct = p.need ? Math.min(100, (p.xp / p.need) * 100) : 0;
    const crateCounts = CRATE_TIERS.map((t) => [t, p.crates.filter((c) => c.tier === t).length] as const).filter(([, n]) => n);
    const owned = new Set(p.owned);
    const starters = Object.entries(REWARDS.starters);
    const bars = RARITIES.map((r) => {
      const keys = [...ITEM_RARITY.entries()].filter(([, v]) => v === r.id).map(([k]) => k);
      const have = keys.filter((k) => owned.has(k)).length + starters.filter(([s, id]) => ITEM_RARITY.get(`${s}:${id}`) === r.id).length;
      return `<div class="adm-rar" style="--r:${r.color}" title="${esc(r.name)}: ${have} of ${keys.length}"><span>${esc(r.name)}</span><i><b style="width:${keys.length ? (have / keys.length) * 100 : 0}%"></b></i><em>${have}/${keys.length}</em></div>`;
    }).join('');
    return `
      <section class="adm-card">
        <h3>Level and crates</h3>
        <div class="adm-prog">
          <div class="adm-prog-lv"><span>Level</span><strong>${p.level}</strong></div>
          <div class="adm-prog-main">
            <div class="adm-xp"><i style="width:${pct}%"></i></div>
            <div class="adm-prog-text">${p.xp} / ${p.need} XP · ${p.wins} win${p.wins === 1 ? '' : 's'} · ${p.opened} opened</div>
          </div>
        </div>
        <div class="adm-field-row adm-level-row">
          <label class="adm-select"><span>Set level</span><input type="number" id="adm-level" min="0" max="${REWARDS.limits.maxLevel}" value="${p.level}" inputmode="numeric" /></label>
          <button class="adm-btn" id="adm-level-save">Set</button>
        </div>
        <p class="adm-hint">${
          p.crates.length
            ? `Unopened: ${crateCounts.map(([t, n]) => `${n} × ${esc(CRATES[t].name)}`).join(', ')}.`
            : 'No unopened crates.'
        } Setting a level doesn't give the crates for the levels skipped.</p>
        <div class="adm-crate-btns">
          ${CRATE_TIERS.map((t) => `<button class="adm-btn" data-give-crate="${t}" title="${esc(CRATES[t].blurb)}">Give ${esc(CRATES[t].name)}</button>`).join('')}
          ${p.crates.length ? '<button class="adm-btn" id="adm-crates-clear">Remove crates</button>' : ''}
        </div>
      </section>

      <section class="adm-card">
        <h3>Garage</h3>
        <p class="adm-hint adm-hint-top">${p.owned.length + starters.length} of ${ITEM_RARITY.size} parts, ${starters.length} of them starters.</p>
        <div class="adm-rars">${bars}</div>
        <div class="adm-field-row">
          <button class="adm-btn is-primary" id="adm-garage-open">Edit garage</button>
          <button class="adm-btn is-danger" id="adm-prog-reset">Reset progress</button>
        </div>
      </section>`;
  }

  private bindProgress(aside: HTMLElement, u: AdminUser): void {
    if (!u.progress) return;
    aside.querySelector('#adm-level-save')?.addEventListener('click', () => {
      const lv = Math.round(Number(aside.querySelector<HTMLInputElement>('#adm-level')!.value));
      if (!Number.isFinite(lv) || lv < 0 || lv > REWARDS.limits.maxLevel) {
        this.ctx.toast(`Level must be 0 to ${REWARDS.limits.maxLevel}.`, 'error');
        return;
      }
      const xp = lv === u.progress!.level ? u.progress!.xp : 0;
      void this.act({ action: 'level', userId: u.id, level: lv, xp: Math.min(xp, levelNeed(lv) - 1) }, `${u.name} is now level ${lv}`);
    });
    aside.querySelectorAll<HTMLButtonElement>('[data-give-crate]').forEach((b) =>
      b.addEventListener('click', () => {
        const tier = b.dataset.giveCrate as (typeof CRATE_TIERS)[number];
        void this.act({ action: 'crate', userId: u.id, tier, count: 1 }, `Gave ${u.name} a ${CRATES[tier].name}`);
      })
    );
    aside.querySelector('#adm-crates-clear')?.addEventListener('click', () => void this.act({ action: 'clearCrates', userId: u.id }, `Removed ${u.name}'s crates`));
    aside.querySelector('#adm-garage-open')?.addEventListener('click', () => this.openGarage(u));
    const reset = aside.querySelector<HTMLButtonElement>('#adm-prog-reset');
    reset?.addEventListener('click', () => {
      if (!reset.classList.contains('is-armed')) {
        reset.classList.add('is-armed');
        reset.textContent = 'Click again to reset';
        window.clearTimeout(this.resetArmTimer);
        this.resetArmTimer = window.setTimeout(() => {
          reset.classList.remove('is-armed');
          reset.textContent = 'Reset progress';
        }, 4000);
        return;
      }
      void this.act({ action: 'resetProgress', userId: u.id }, `${u.name} is back to level 0 with the starter kit`);
    });
  }

  private openGarage(u: AdminUser): void {
    if (this.garageEditor) return;
    const host = this.el.closest<HTMLElement>('.adm-main') ?? this.el;
    this.garageEditor = new GarageEditor(
      host,
      u,
      this.ctx,
      (updated) => {
        if (!this.data) return;
        const i = this.data.users.findIndex((x) => x.id === updated.id);
        if (i >= 0) this.data.users[i] = updated;
        this.renderList();
        this.renderDetail();
      },
      () => {
        this.garageEditor = null;
        this.el.querySelector<HTMLElement>('#adm-garage-open')?.focus();
      }
    );
  }

  private async act(a: Parameters<AdminContext['api']['updateUser']>[0], okMsg: string): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    this.el.querySelector('.adm-detail')?.classList.add('is-busy');
    try {
      const res = await this.ctx.api.updateUser(a);
      if (!this.alive) return;
      if (res.user && this.data) {
        const i = this.data.users.findIndex((x) => x.id === res.user!.id);
        if (i >= 0) this.data.users[i] = res.user;
      }
      if (res.changed) this.ctx.onUserUpdated?.(a.userId);
      this.ctx.toast(res.changed ? okMsg : 'Nothing to change');
      this.renderList();
      this.renderDetail();
      void this.load(); // refresh the counts in the background
    } catch (e) {
      this.ctx.toast(e instanceof AdminApiError ? e.message : 'That did not work.', 'error');
    } finally {
      this.busy = false;
      this.el.querySelector('.adm-detail')?.classList.remove('is-busy');
    }
  }
}
