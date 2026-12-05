import { REWARD_SLOTS, RewardSlot } from '../../cosmetics/catalog';
import { BETA_RARITY, ITEM_RARITY, RARITY_BY_ID, REWARDS, isBetaItem, isFreeItem, isStarter, itemKey, sortByRarity } from '../../progress/rules';
import { SLOT_NAMES } from '../cratesPanel';
import type { AdminContext } from './adminPanel';
import { AdminApiError, AdminUser } from './adminApi';
import { esc } from './util';

type Filter = 'all' | 'owned' | 'missing';

const STARTERS = Object.keys(REWARDS.starters).length;

/** a selector that finds the same control again after the editor re-renders */
function focusSelector(el: HTMLElement): string | null {
  if (el.id) return `#${CSS.escape(el.id)}`;
  for (const attr of ['data-key', 'data-slot', 'data-filter']) {
    const v = el.getAttribute(attr);
    if (v) return `[${attr}="${CSS.escape(v)}"]`;
  }
  return null;
}

function swatchCss(sw: string[]): string {
  return sw.length > 1 ? `linear-gradient(135deg, ${sw.join(', ')})` : sw[0];
}

/**
 * One player's garage: every part in the game, which ones they own, and toggles to give or take
 * parts away. Changes are staged and saved together. Starter parts can't be removed, and beta
 * rewards follow the player's beta setting (on the Players page), not this list.
 */
export class GarageEditor {
  private root: HTMLElement;
  private slot: RewardSlot = 'boostTrail';
  private filter: Filter = 'all';
  private add = new Set<string>();
  private remove = new Set<string>();
  private saving = false;
  private readonly onKey = (e: KeyboardEvent) => {
    if (e.key !== 'Escape') return;
    e.stopPropagation();
    e.preventDefault();
    this.close();
  };

  constructor(
    host: HTMLElement,
    private user: AdminUser,
    private readonly ctx: AdminContext,
    private readonly onSaved: (u: AdminUser) => void,
    private readonly onClose: () => void
  ) {
    this.root = document.createElement('div');
    this.root.className = 'adm-garage';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', `${user.name}'s garage`);
    this.root.tabIndex = -1;
    this.root.addEventListener('keydown', this.onKey);
    host.appendChild(this.root);
    this.render();
    this.root.focus();
  }

  private owned(): Set<string> {
    return new Set(this.user.progress?.owned ?? []);
  }

  /** what the player will own after saving */
  private has(key: string): boolean {
    if (this.add.has(key)) return true;
    if (this.remove.has(key)) return false;
    return this.owned().has(key);
  }

  private toggle(key: string): void {
    const now = this.owned().has(key);
    if (this.add.has(key)) this.add.delete(key);
    else if (this.remove.has(key)) this.remove.delete(key);
    else if (now) this.remove.add(key);
    else this.add.add(key);
    this.render();
  }

  private setMany(keys: string[], on: boolean): void {
    const owned = this.owned();
    for (const k of keys) {
      this.add.delete(k);
      this.remove.delete(k);
      if (on && !owned.has(k)) this.add.add(k);
      if (!on && owned.has(k)) this.remove.add(k);
    }
    this.render();
  }

  /** parts that can be given or taken (everything with a rarity except the starters) */
  private lootKeys(slot?: RewardSlot): string[] {
    return [...ITEM_RARITY.keys()].filter((k) => {
      const [s, id] = k.split(':') as [RewardSlot, string];
      return (!slot || s === slot) && !isStarter(s, id);
    });
  }

  close(): void {
    if (this.saving) return;
    if ((this.add.size || this.remove.size) && !this.root.querySelector('#adm-g-close')?.classList.contains('is-armed')) {
      const b = this.root.querySelector<HTMLButtonElement>('#adm-g-close');
      if (b) {
        b.classList.add('is-armed');
        b.textContent = 'Discard changes?';
        window.setTimeout(() => {
          b.classList.remove('is-armed');
          b.textContent = 'Close';
        }, 3500);
        return;
      }
    }
    this.root.removeEventListener('keydown', this.onKey);
    this.root.remove();
    this.onClose();
  }

  private render(): void {
    // re-rendering replaces every button: keep keyboard focus and the grid's scroll position, so Esc
    // still reaches this editor (and its unsaved-changes guard) after a click
    const active = document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement) ? document.activeElement : null;
    const focusSel = active && active !== this.root ? focusSelector(active) : null;
    const gridScroll = this.root.querySelector('.adm-g-grid')?.scrollTop ?? 0;
    this.draw();
    const grid = this.root.querySelector('.adm-g-grid');
    if (grid) grid.scrollTop = gridScroll;
    if (active) {
      const target = focusSel ? this.root.querySelector<HTMLElement>(focusSel) : null;
      (target && !(target as HTMLButtonElement).disabled ? target : this.root).focus({ preventScroll: true });
    }
  }

  private draw(): void {
    const owned = this.owned();
    const allLoot = this.lootKeys();
    const ownedNow = allLoot.filter((k) => this.has(k)).length;
    const def = REWARD_SLOTS.find((s) => s.id === this.slot) ?? REWARD_SLOTS[1];
    const tabs = REWARD_SLOTS.map((s) => {
      const keys = this.lootKeys(s.id);
      const n = keys.filter((k) => this.has(k)).length;
      const dirty = keys.some((k) => this.add.has(k) || this.remove.has(k));
      return `<button type="button" class="adm-g-tab ${s.id === this.slot ? 'is-on' : ''}" data-slot="${s.id}">
        <span>${esc(SLOT_NAMES[s.id] ?? s.label)}${dirty ? ' <i class="adm-g-dot" aria-label="unsaved"></i>' : ''}</span>
        <span class="adm-g-tab-n">${n} / ${keys.length}</span>
      </button>`;
    }).join('');

    const items = sortByRarity(def.id, def.items)
      .map((it) => {
        const key = itemKey(def.id, it.id);
        const beta = isBetaItem(def.id, it.id);
        const free = isFreeItem(def.id, it.id);
        const starter = isStarter(def.id, it.id);
        const r = beta ? BETA_RARITY : RARITY_BY_ID.get(ITEM_RARITY.get(key)!) ?? null;
        const fixed = beta || free || starter;
        const on = beta ? this.user.hasBeta : fixed || this.has(key);
        if (this.filter === 'owned' && !on) return '';
        if (this.filter === 'missing' && on) return '';
        const state = this.add.has(key) ? 'is-adding' : this.remove.has(key) ? 'is-removing' : '';
        const note = starter ? 'Starter' : free ? 'Everyone' : beta ? (this.user.hasBeta ? 'Beta: has it' : 'Beta: no') : this.add.has(key) ? 'Will add' : this.remove.has(key) ? 'Will remove' : on ? 'Owned' : 'Not owned';
        return `<button type="button" class="adm-g-item ${on ? 'is-owned' : ''} ${state} ${fixed ? 'is-fixed' : ''}" data-key="${esc(key)}" ${fixed ? 'disabled' : ''}
            aria-pressed="${on}" style="${r ? `--r:${r.color}` : ''}" title="${fixed ? (beta ? 'Beta rewards follow the beta setting on the player page' : 'Everyone has this') : on ? 'Click to remove' : 'Click to give'}">
          <span class="adm-g-swatch" style="background:${swatchCss(it.swatch)}"></span>
          <span class="adm-g-name">${esc(it.name)}</span>
          <span class="adm-g-meta"><span class="adm-g-rarity">${r ? esc(r.name) : ''}</span><span class="adm-g-state">${note}</span></span>
        </button>`;
      })
      .join('');

    const pending = this.add.size + this.remove.size;
    const slotLoot = this.lootKeys(def.id);
    this.root.innerHTML = `
      <header class="adm-g-head">
        <div>
          <div class="adm-g-title">${esc(this.user.name)}'s garage</div>
          <div class="adm-g-sub">${ownedNow + STARTERS} of ${ITEM_RARITY.size} parts owned (${STARTERS} starters). Starters can't be removed; beta parts follow the beta setting.</div>
        </div>
        <button type="button" class="adm-btn" id="adm-g-close">Close</button>
      </header>
      <div class="adm-g-body">
        <nav class="adm-g-tabs" aria-label="Part types">${tabs}</nav>
        <div class="adm-g-main">
          <div class="adm-g-tools">
            <div class="adm-seg" role="radiogroup" aria-label="Show">
              ${(['all', 'owned', 'missing'] as Filter[]).map((f) => `<button role="radio" data-filter="${f}" class="${this.filter === f ? 'is-on' : ''}" aria-checked="${this.filter === f}">${{ all: 'All', owned: 'Owned', missing: 'Not owned' }[f]}</button>`).join('')}
            </div>
            <span class="adm-g-spacer"></span>
            <button type="button" class="adm-btn" id="adm-g-slot-all" ${slotLoot.every((k) => this.has(k)) ? 'disabled' : ''}>Give all ${esc((SLOT_NAMES[def.id] ?? def.label).toLowerCase())}</button>
            <button type="button" class="adm-btn" id="adm-g-slot-none" ${slotLoot.some((k) => this.has(k)) ? '' : 'disabled'}>Remove all</button>
          </div>
          <div class="adm-g-grid">${items || '<div class="adm-empty">Nothing here.</div>'}</div>
        </div>
      </div>
      <footer class="adm-g-foot ${pending ? 'is-dirty' : ''}">
        <div class="adm-g-pending">${
          pending
            ? `<strong>${this.add.size}</strong> to give, <strong>${this.remove.size}</strong> to remove`
            : `No changes. ${owned.size} earned part${owned.size === 1 ? '' : 's'}.`
        }</div>
        <button type="button" class="adm-btn" id="adm-g-everything">Give everything</button>
        <button type="button" class="adm-btn" id="adm-g-starters">Back to starters</button>
        <span class="adm-g-spacer"></span>
        <button type="button" class="adm-btn" id="adm-g-discard" ${pending ? '' : 'disabled'}>Discard</button>
        <button type="button" class="adm-btn is-primary" id="adm-g-save" ${pending ? '' : 'disabled'}>Save changes</button>
      </footer>`;

    this.root.querySelector('#adm-g-close')!.addEventListener('click', () => this.close());
    this.root.querySelectorAll<HTMLButtonElement>('[data-slot]').forEach((b) =>
      b.addEventListener('click', () => {
        this.slot = b.dataset.slot as RewardSlot;
        this.render();
      })
    );
    this.root.querySelectorAll<HTMLButtonElement>('[data-filter]').forEach((b) =>
      b.addEventListener('click', () => {
        this.filter = b.dataset.filter as Filter;
        this.render();
      })
    );
    this.root.querySelectorAll<HTMLButtonElement>('.adm-g-item:not(:disabled)').forEach((b) => b.addEventListener('click', () => this.toggle(b.dataset.key!)));
    this.root.querySelector('#adm-g-slot-all')!.addEventListener('click', () => this.setMany(slotLoot, true));
    this.root.querySelector('#adm-g-slot-none')!.addEventListener('click', () => this.setMany(slotLoot, false));
    this.root.querySelector('#adm-g-everything')!.addEventListener('click', () => this.setMany(allLoot, true));
    this.root.querySelector('#adm-g-starters')!.addEventListener('click', () => this.setMany(allLoot, false));
    this.root.querySelector('#adm-g-discard')!.addEventListener('click', () => {
      this.add.clear();
      this.remove.clear();
      this.render();
    });
    this.root.querySelector('#adm-g-save')!.addEventListener('click', () => void this.save());
  }

  private async save(): Promise<void> {
    if (this.saving || !(this.add.size + this.remove.size)) return;
    this.saving = true;
    this.root.classList.add('is-busy');
    const added = this.add.size;
    const removed = this.remove.size;
    try {
      const res = await this.ctx.api.updateUser({ action: 'items', userId: this.user.id, add: [...this.add], remove: [...this.remove] });
      if (res.user) {
        this.user = res.user;
        this.onSaved(res.user);
      }
      this.add.clear();
      this.remove.clear();
      const parts = [added ? `gave ${added}` : '', removed ? `removed ${removed}` : ''].filter(Boolean).join(', ');
      this.ctx.toast(`Garage saved: ${parts}`);
    } catch (e) {
      this.ctx.toast(e instanceof AdminApiError ? e.message : 'Could not save the garage.', 'error');
    } finally {
      this.saving = false;
      this.root.classList.remove('is-busy');
      this.render();
    }
  }
}
