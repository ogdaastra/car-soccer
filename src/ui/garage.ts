import { CosmeticItem, CosmeticSlot, GOAL_EXPLOSIONS, Loadout, SLOTS, findItem } from '../cosmetics/catalog';
import type { GoalExplosionKind } from '../cosmetics/catalog';
import { HornStudio } from './hornStudio';

export interface GarageCallbacks {
  onLoadoutChange: (loadout: Loadout) => void;
  onPreviewGoalExplosion: (kind: GoalExplosionKind) => void;
  /** Play a goal horn by loadout value (a catalog id or a gallery "clip:<id>") */
  onPreviewHorn: (goalHorn: string) => void;
  /** Horn studio shown in the Goal Horn tab (cut a clip from a song, gallery) */
  hornStudio?: HornStudio;
  onPreviewEngine: () => void;
  onOpenChange: (open: boolean) => void;
  /** Whether the player owns an exclusive item (beta rewards) */
  isUnlocked: (item: CosmeticItem) => boolean;
  /** Shown when a locked item is clicked */
  onLockedClick: (item: CosmeticItem) => void;
}

/**
 * Garage: a side panel over the live 3D scene. While it's open the camera orbits your car (see main.ts),
 * boost previews fire the equipped trail, and goal explosions/horns can be previewed in place.
 */
export class Garage {
  public isOpen = false;
  /** Force the boost flame on in the preview */
  public previewBoost = true;
  private root: HTMLElement;
  private activeSlot: CosmeticSlot = 'boostTrail';
  private loadout: Loadout;

  constructor(parent: HTMLElement, loadout: Loadout, private readonly cb: GarageCallbacks) {
    this.loadout = { ...loadout };
    this.root = document.createElement('div');
    this.root.className = 'garage-panel hidden';
    this.root.setAttribute('role', 'dialog');
    this.root.setAttribute('aria-label', 'Garage');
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

  private equip(slot: CosmeticSlot, id: string): void {
    const item = findItem(slot, id);
    if (item && item.exclusive && !this.cb.isUnlocked(item)) {
      this.cb.onLockedClick(item);
      return;
    }
    this.loadout = { ...this.loadout, [slot]: id };
    this.cb.onLoadoutChange(this.loadout);
    if (slot === 'goalExplosion') this.cb.onPreviewGoalExplosion(GOAL_EXPLOSIONS[id]?.kind ?? 'classic');
    if (slot === 'goalHorn') this.cb.onPreviewHorn(id);
    if (slot === 'engine') this.cb.onPreviewEngine();
    this.render();
  }

  /** Equip a goal horn from the horn studio (catalog id or "clip:<id>") */
  equipHorn(value: string): void {
    this.equip('goalHorn', value);
  }

  private render(): void {
    const slot = SLOTS.find((s) => s.id === this.activeSlot) ?? SLOTS[0];
    const tabs = SLOTS.map(
      (s) =>
        `<button class="garage-tab ${s.id === slot.id ? 'active' : ''}" data-slot="${s.id}" role="tab" aria-selected="${s.id === slot.id}">${s.label}</button>`
    ).join('');
    const items = slot.items
      .map((it) => {
        const equipped = this.loadout[slot.id] === it.id;
        const locked = !!it.exclusive && !this.cb.isUnlocked(it);
        const sw = it.swatch.length > 1
          ? `linear-gradient(135deg, ${it.swatch.join(', ')})`
          : it.swatch[0];
        return `<button class="garage-item ${equipped ? 'equipped' : ''} ${locked ? 'locked' : ''} ${it.exclusive ? 'exclusive' : ''}" data-item="${it.id}" aria-pressed="${equipped}" ${locked ? 'aria-disabled="true"' : ''}>
          <span class="garage-swatch" style="background:${sw}"></span>
          <span class="garage-item-name">${it.name}</span>
          <span class="garage-item-blurb">${it.blurb}</span>
          ${equipped ? '<span class="garage-equipped-tag">Equipped</span>' : ''}
          ${it.exclusive ? `<span class="garage-beta-tag">${locked ? 'Locked · ' : ''}Beta</span>` : ''}
        </button>`;
      })
      .join('');
    const previewRow =
      slot.id === 'goalExplosion'
        ? `<button class="hud-chip" data-preview="goal">Replay explosion</button>`
        : slot.id === 'goalHorn'
          ? `<button class="hud-chip" data-preview="horn">Play horn</button>`
          : slot.id === 'engine'
            ? `<button class="hud-chip" data-preview="engine">Rev engine</button>`
          : slot.id === 'boostTrail'
            ? `<label class="garage-check"><input type="checkbox" id="garage-boost-preview" ${this.previewBoost ? 'checked' : ''}/> Show boost</label>`
            : '';

    this.root.innerHTML = `
      <div class="garage-head">
        <div>
          <div class="garage-title">Garage</div>
          <div class="garage-sub">Saved on this device · other players see your look online</div>
        </div>
        <button class="hud-chip" id="garage-close" title="Close Garage (G)">Done</button>
      </div>
      <div class="garage-tabs" role="tablist">${tabs}</div>
      <div class="garage-preview-row">${previewRow}</div>
      <div class="garage-grid">${slot.id === 'goalHorn' && this.cb.hornStudio ? '<div class="horn-studio"></div>' : ''}${items}</div>
    `;
    const studioEl = this.root.querySelector<HTMLElement>('.horn-studio');
    if (studioEl) this.cb.hornStudio!.mount(studioEl);
    else this.cb.hornStudio?.unmount();

    this.root.querySelector('#garage-close')!.addEventListener('click', () => this.setOpen(false));
    this.root.querySelectorAll<HTMLButtonElement>('[data-slot]').forEach((b) =>
      b.addEventListener('click', () => {
        this.activeSlot = b.dataset.slot as CosmeticSlot;
        this.render();
      })
    );
    this.root.querySelectorAll<HTMLButtonElement>('[data-item]').forEach((b) =>
      b.addEventListener('click', () => this.equip(slot.id, b.dataset.item!))
    );
    this.root.querySelector('[data-preview="goal"]')?.addEventListener('click', () =>
      this.cb.onPreviewGoalExplosion(GOAL_EXPLOSIONS[this.loadout.goalExplosion]?.kind ?? 'classic')
    );
    this.root.querySelector('[data-preview="horn"]')?.addEventListener('click', () => this.cb.onPreviewHorn(this.loadout.goalHorn));
    this.root.querySelector('[data-preview="engine"]')?.addEventListener('click', () => this.cb.onPreviewEngine());
    this.root.querySelector<HTMLInputElement>('#garage-boost-preview')?.addEventListener('change', (e) => {
      this.previewBoost = (e.target as HTMLInputElement).checked;
    });
  }
}
