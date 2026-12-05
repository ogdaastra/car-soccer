import { CARS, CosmeticItem, GOAL_EXPLOSIONS, Loadout, REWARD_SLOTS, RewardSlot, carIdForBody, findRewardItem } from '../cosmetics/catalog';
import type { GoalExplosionKind } from '../cosmetics/catalog';
import { HornStudio } from './hornStudio';
import { BETA_RARITY, isBetaItem, rarityOf, sortByRarity } from '../progress/rules';

export interface GarageCallbacks {
  onLoadoutChange: (loadout: Loadout) => void;
  onPreviewGoalExplosion: (kind: GoalExplosionKind) => void;
  /** Play a goal horn by loadout value (a catalog id or a gallery "clip:<id>") */
  onPreviewHorn: (goalHorn: string) => void;
  /** Horn studio shown in the Goal Horn tab (cut a clip from a song, gallery) */
  hornStudio?: HornStudio;
  onPreviewEngine: () => void;
  onOpenChange: (open: boolean) => void;
  /** Whether the player owns an item (earned from crates, a starter, or a beta reward) */
  isUnlocked: (slot: RewardSlot, item: CosmeticItem) => boolean;
  /** A locked beta reward was clicked (opens the account panel) */
  onLockedClick: (slot: RewardSlot, item: CosmeticItem) => void;
  /** The car body you drive (an index into CAR_BODIES) */
  getBody: () => number;
  onSelectBody: (bodyIndex: number) => void;
  /** Level, crates waiting and how many parts are owned, for the header */
  getProgress: () => { level: number; crates: number; owned: number; total: number };
  onOpenCrates: () => void;
}

/** The Garage rail: slots grouped the way you'd build a car, with sentence-case names. */
const GROUPS: Array<{ name: string; slots: Array<[RewardSlot, string]> }> = [
  {
    name: 'Car',
    slots: [
      ['car', 'Body'],
      ['paint', 'Paint'],
      ['finish', 'Finish'],
      ['decal', 'Decal'],
      ['decalColor', 'Decal colour'],
      ['wheels', 'Wheels'],
      ['rimColor', 'Rim colour'],
      ['topper', 'Topper'],
    ],
  },
  { name: 'Effects', slots: [['boostTrail', 'Boost'], ['goalExplosion', 'Goal explosion']] },
  { name: 'Sound', slots: [['engine', 'Engine'], ['goalHorn', 'Goal horn']] },
];

const SLOT_LABEL = new Map(GROUPS.flatMap((g) => g.slots));

/** Rarity (or beta) shown on an item */
function rarityTag(slot: RewardSlot, it: CosmeticItem): { name: string; color: string } | null {
  if (isBetaItem(slot, it.id)) return BETA_RARITY;
  return rarityOf(slot, it.id);
}

const CHECK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="m5.5 12.5 4 4 9-9" /></svg>';
const LOCK_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M7 11V8a5 5 0 0 1 10 0v3M5.5 11h13v9h-13z" /></svg>';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function swatchCss(it: CosmeticItem): string {
  return it.swatch.length > 1 ? `linear-gradient(135deg, ${it.swatch.join(', ')})` : it.swatch[0];
}

/**
 * Garage: a side panel over the live 3D scene. While it's open the camera frames your car (see main.ts),
 * boost previews fire the equipped trail, and goal explosions/horns can be previewed in place.
 */
export class Garage {
  public isOpen = false;
  /** Force the boost flame on in the preview */
  public previewBoost = true;
  private root: HTMLElement;
  private activeSlot: RewardSlot = 'boostTrail';
  private loadout: Loadout;

  constructor(parent: HTMLElement, loadout: Loadout, private readonly cb: GarageCallbacks) {
    this.loadout = { ...loadout };
    this.root = document.createElement('div');
    this.root.className = 'garage-panel hidden';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-labelledby', 'garage-title');
    parent.appendChild(this.root);
    this.render();
  }

  setOpen(open: boolean): void {
    if (open === this.isOpen) return;
    this.isOpen = open;
    this.root.classList.toggle('hidden', !open);
    if (open) this.render();
    else this.cb.hornStudio?.unmount();
    this.cb.onOpenChange(open);
  }

  toggle(): void {
    this.setOpen(!this.isOpen);
  }

  getLoadout(): Loadout {
    return this.loadout;
  }

  /** Replace the loadout from outside (e.g. after unlocks change) and redraw */
  setLoadout(l: Loadout): void {
    this.loadout = { ...l };
    if (this.isOpen) this.render();
  }

  refresh(): void {
    if (this.isOpen) this.render();
  }

  /** What's equipped in a slot (the car body isn't part of the loadout) */
  private current(slot: RewardSlot): string {
    return slot === 'car' ? carIdForBody(this.cb.getBody()) : this.loadout[slot];
  }

  private equip(slot: RewardSlot, id: string): void {
    const item = findRewardItem(slot, id);
    if (item && !this.cb.isUnlocked(slot, item)) {
      if (isBetaItem(slot, id)) this.cb.onLockedClick(slot, item);
      else this.flashLocked(id);
      return;
    }
    if (slot === 'car') {
      const car = CARS[id];
      if (car) this.cb.onSelectBody(car.bodyIndex);
      this.render();
      return;
    }
    this.loadout = { ...this.loadout, [slot]: id };
    this.cb.onLoadoutChange(this.loadout);
    if (slot === 'goalExplosion') this.cb.onPreviewGoalExplosion(GOAL_EXPLOSIONS[id]?.kind ?? 'classic');
    if (slot === 'goalHorn') this.cb.onPreviewHorn(id);
    if (slot === 'engine') this.cb.onPreviewEngine();
    this.render();
  }

  /** A locked part was clicked: shake it and say where it comes from */
  private flashLocked(id: string): void {
    const el = this.root.querySelector<HTMLElement>(`[data-item="${CSS.escape(id)}"]`);
    if (el) {
      el.classList.remove('is-denied');
      void el.offsetWidth;
      el.classList.add('is-denied');
    }
    const status = this.root.querySelector<HTMLElement>('#garage-spot-status');
    if (status) {
      status.classList.remove('is-flash');
      void status.offsetWidth;
      status.classList.add('is-flash');
    }
  }

  /** Equip a goal horn from the horn studio (catalog id or "clip:<id>") */
  equipHorn(value: string): void {
    this.equip('goalHorn', value);
  }

  /** Name + swatch of what's equipped in a slot (gallery horns aren't in the catalog) */
  private equippedInfo(slot: RewardSlot): { name: string; blurb: string; swatch: string } {
    const id = this.current(slot);
    const it = findRewardItem(slot, id);
    if (it) return { name: it.name, blurb: it.blurb, swatch: swatchCss(it) };
    if (slot === 'goalHorn' && id?.startsWith('clip:')) {
      return { name: 'Community horn', blurb: 'A clip from the horn gallery. It plays when you score.', swatch: 'linear-gradient(135deg, #ffb224, #ff7a1a)' };
    }
    return { name: 'Default', blurb: '', swatch: '#2a2d35' };
  }

  private renderedSlot: RewardSlot | null = null;

  private render(): void {
    const slot = REWARD_SLOTS.find((s) => s.id === this.activeSlot) ?? REWARD_SLOTS[1];
    // keep scroll positions when re-rendering the same category (e.g. after equipping)
    const prevMain = this.root.querySelector<HTMLElement>('.garage-main')?.scrollTop ?? 0;
    const prevRail = this.root.querySelector<HTMLElement>('.garage-rail');
    const prevRailPos = prevRail ? [prevRail.scrollLeft, prevRail.scrollTop] : [0, 0];
    const sameSlot = this.renderedSlot === slot.id;
    this.renderedSlot = slot.id;
    const slotLabel = SLOT_LABEL.get(slot.id) ?? slot.label;
    const focusedItem = document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement)
      ? (document.activeElement.dataset.item ? `[data-item="${CSS.escape(document.activeElement.dataset.item)}"]`
        : document.activeElement.dataset.slot ? `[data-slot="${CSS.escape(document.activeElement.dataset.slot)}"]` : '')
      : '';

    const rail = GROUPS.map(
      (g) => `<div class="garage-group" role="presentation">
          <div class="garage-group-name" aria-hidden="true">${g.name}</div>
          ${g.slots
            .map(([id, label]) => {
              const info = this.equippedInfo(id);
              const active = id === slot.id;
              return `<button type="button" class="garage-tab ${active ? 'active' : ''}" data-slot="${id}" role="tab" aria-selected="${active}" aria-controls="garage-main" tabindex="${active ? 0 : -1}">
                <span class="garage-tab-swatch" style="background:${info.swatch}" aria-hidden="true"></span>
                <span class="garage-tab-text">
                  <span class="garage-tab-name">${label}</span>
                  <span class="garage-tab-value">${esc(info.name)}</span>
                </span>
              </button>`;
            })
            .join('')}
        </div>`
    ).join('');

    let ownedInSlot = 0;
    const items = sortByRarity(slot.id, slot.items)
      .map((it) => {
        const equipped = this.current(slot.id) === it.id;
        const locked = !this.cb.isUnlocked(slot.id, it);
        if (!locked) ownedInSlot++;
        const tag = rarityTag(slot.id, it);
        const label = `${it.name}${tag ? `, ${tag.name}` : ''}${equipped ? ', equipped' : ''}${locked ? ', locked' : ''}`;
        return `<button type="button" class="garage-item ${equipped ? 'equipped' : ''} ${locked ? 'locked' : ''} ${it.exclusive ? 'exclusive' : ''}" data-item="${it.id}" aria-pressed="${equipped}" aria-label="${esc(label)}" ${locked ? 'aria-disabled="true"' : ''} ${tag ? `style="--r:${tag.color}"` : ''}>
          <span class="garage-swatch ${tag ? 'has-rarity' : ''}" style="background:${swatchCss(it)}">
            ${equipped ? `<span class="garage-badge is-equipped">${CHECK_ICON}</span>` : locked ? `<span class="garage-badge is-locked">${LOCK_ICON}</span>` : ''}
          </span>
          <span class="garage-item-name">${esc(it.name)}</span>
          ${tag ? `<span class="garage-item-rarity">${esc(tag.name)}</span>` : ''}
        </button>`;
      })
      .join('');
    const prog = this.cb.getProgress();

    const preview =
      slot.id === 'goalExplosion'
        ? `<button type="button" class="hud-chip" data-preview="goal">Replay explosion</button>`
        : slot.id === 'goalHorn'
          ? `<button type="button" class="hud-chip" data-preview="horn">Play horn</button>`
          : slot.id === 'engine'
            ? `<button type="button" class="hud-chip" data-preview="engine">Rev engine</button>`
            : slot.id === 'boostTrail'
              ? `<label class="garage-check"><input type="checkbox" id="garage-boost-preview" ${this.previewBoost ? 'checked' : ''}/><span class="nk-switch" aria-hidden="true"></span> Show boost</label>`
              : '';
    const eq = this.equippedInfo(slot.id);

    this.root.innerHTML = `
      <header class="nk-dialog-head garage-head">
        <div>
          <h2 class="nk-title" id="garage-title">Garage</h2>
          <p class="garage-sub">Level ${prog.level} · ${prog.owned} of ${prog.total} parts. Win matches to earn Nitro crates.</p>
        </div>
        <div class="garage-head-actions">
          <button type="button" class="hud-chip garage-crates ${prog.crates ? 'has-crates' : ''}" id="garage-crates" title="Open your Nitro crates">Crates${prog.crates ? ` <span class="nk-count">${prog.crates}</span>` : ''}</button>
          <button type="button" class="hud-chip garage-done" id="garage-close" title="Close Garage (G)">Done</button>
        </div>
      </header>
      <div class="garage-body">
        <nav class="garage-rail" role="tablist" aria-label="Garage categories" aria-orientation="vertical">${rail}</nav>
        <div class="garage-main" id="garage-main" role="tabpanel" aria-label="${slotLabel}">
          <div class="garage-spot" aria-live="polite">
            <div class="garage-spot-slot">${slotLabel} <span class="garage-spot-count">${ownedInSlot} of ${slot.items.length} owned</span></div>
            <div class="garage-spot-name" id="garage-spot-name">${esc(eq.name)}</div>
            <div class="garage-spot-status" id="garage-spot-status"></div>
            <p class="garage-spot-blurb" id="garage-spot-blurb">${esc(eq.blurb)}</p>
            ${preview ? `<div class="garage-spot-actions">${preview}</div>` : ''}
          </div>
          <div class="garage-grid">${slot.id === 'goalHorn' && this.cb.hornStudio ? '<div class="horn-studio"></div>' : ''}${items}</div>
        </div>
      </div>
    `;
    const studioEl = this.root.querySelector<HTMLElement>('.horn-studio');
    if (studioEl) this.cb.hornStudio!.mount(studioEl);
    else this.cb.hornStudio?.unmount();

    this.root.querySelector('#garage-close')!.addEventListener('click', () => this.setOpen(false));
    this.root.querySelector('#garage-crates')!.addEventListener('click', () => this.cb.onOpenCrates());
    const tabs = [...this.root.querySelectorAll<HTMLButtonElement>('[data-slot]')];
    tabs.forEach((b, i) => {
      b.addEventListener('click', () => {
        this.activeSlot = b.dataset.slot as RewardSlot;
        this.render();
      });
      // roving focus between categories with the arrow keys
      b.addEventListener('keydown', (e) => {
        const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : e.key === 'ArrowUp' || e.key === 'ArrowLeft' ? -1 : 0;
        if (!step) return;
        e.preventDefault();
        const next = tabs[(i + step + tabs.length) % tabs.length];
        this.activeSlot = next.dataset.slot as RewardSlot;
        this.render();
        this.root.querySelector<HTMLElement>(`[data-slot="${next.dataset.slot}"]`)?.focus();
      });
    });

    // hovering or focusing an item shows its name and description in the spotlight
    const spotName = this.root.querySelector<HTMLElement>('#garage-spot-name')!;
    const spotBlurb = this.root.querySelector<HTMLElement>('#garage-spot-blurb')!;
    const spot = this.root.querySelector<HTMLElement>('.garage-spot')!;
    const spotStatus = this.root.querySelector<HTMLElement>('#garage-spot-status')!;
    const equippedItem = findRewardItem(slot.id, this.current(slot.id)) ?? null;
    const showSpot = (it: CosmeticItem | null) => {
      const shown = it ?? null;
      const isEquipped = !shown || this.current(slot.id) === shown.id;
      spotName.textContent = shown ? shown.name : eq.name;
      spotBlurb.textContent = shown ? shown.blurb : eq.blurb;
      const subject = shown ?? equippedItem;
      const tag = subject ? rarityTag(slot.id, subject) : null;
      const locked = !!subject && !this.cb.isUnlocked(slot.id, subject);
      const where = subject && isBetaItem(slot.id, subject.id) ? 'Beta reward for early players' : 'Drops from Nitro crates';
      spotStatus.innerHTML = tag
        ? `<span class="garage-rarity-pill" style="--r:${tag.color}">${esc(tag.name)}</span>${locked ? `<span class="garage-spot-lock">Locked. ${where}.</span>` : ''}`
        : '';
      spot.classList.toggle('is-peek', !isEquipped);
      spot.classList.toggle('is-locked', locked);
    };
    showSpot(null);
    this.root.querySelectorAll<HTMLButtonElement>('[data-item]').forEach((b) => {
      const it = slot.items.find((x) => x.id === b.dataset.item) ?? null;
      b.addEventListener('click', () => this.equip(slot.id, b.dataset.item!));
      b.addEventListener('pointerenter', () => showSpot(it));
      b.addEventListener('focus', () => showSpot(it));
      b.addEventListener('pointerleave', () => showSpot(null));
      b.addEventListener('blur', () => showSpot(null));
    });

    this.root.querySelector('[data-preview="goal"]')?.addEventListener('click', () =>
      this.cb.onPreviewGoalExplosion(GOAL_EXPLOSIONS[this.loadout.goalExplosion]?.kind ?? 'classic')
    );
    this.root.querySelector('[data-preview="horn"]')?.addEventListener('click', () => this.cb.onPreviewHorn(this.loadout.goalHorn));
    this.root.querySelector('[data-preview="engine"]')?.addEventListener('click', () => this.cb.onPreviewEngine());
    this.root.querySelector<HTMLInputElement>('#garage-boost-preview')?.addEventListener('change', (e) => {
      this.previewBoost = (e.target as HTMLInputElement).checked;
    });
    const railEl = this.root.querySelector<HTMLElement>('.garage-rail')!;
    railEl.scrollLeft = prevRailPos[0];
    railEl.scrollTop = prevRailPos[1];
    if (sameSlot) this.root.querySelector<HTMLElement>('.garage-main')!.scrollTop = prevMain;
    if (focusedItem) this.root.querySelector<HTMLElement>(focusedItem)?.focus({ preventScroll: true });
  }
}
