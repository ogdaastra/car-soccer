import { RewardSlot, findRewardItem, REWARD_SLOTS } from '../cosmetics/catalog';
import type { OpenResult, ProgressService } from '../progress/progressService';
import {
  CRATES,
  CrateTier,
  DropItem,
  ITEM_RARITY,
  RARITIES,
  RARITY_BY_ID,
  REWARDS,
  crateTierForLevel,
} from '../progress/rules';
import { crateSvg } from './crateArt';

const CLOSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>';

export const SLOT_NAMES: Record<RewardSlot, string> = {
  car: 'Car',
  boostTrail: 'Boost',
  goalExplosion: 'Goal explosion',
  decal: 'Decal',
  decalColor: 'Decal colour',
  finish: 'Finish',
  wheels: 'Wheels',
  rimColor: 'Rim colour',
  topper: 'Topper',
  engine: 'Engine',
  goalHorn: 'Goal horn',
  paint: 'Paint',
};

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

function swatchOf(slot: RewardSlot, id: string): string {
  const it = findRewardItem(slot, id);
  if (!it) return '#2a2d35';
  return it.swatch.length > 1 ? `linear-gradient(135deg, ${it.swatch.join(', ')})` : it.swatch[0];
}

const reducedMotion = () => window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
const wait = (ms: number) => new Promise<void>((r) => window.setTimeout(r, ms));

export interface CratesPanelCallbacks {
  onOpenChange: (open: boolean) => void;
  onEquip: (slot: RewardSlot, id: string) => void;
  isEquipped: (slot: RewardSlot, id: string) => boolean;
  /** signed in and saved to the account (vs. kept on this device) */
  isSignedIn: () => boolean;
  onSignIn: () => void;
  /** a crate burst: lets the game play a sound in the best item's rarity */
  onBurst?: (rarityRank: number) => void;
}

/** Level, XP, unopened Nitro crates and the crate-opening moment. */
export class CratesPanel {
  public isOpen = false;
  private root: HTMLElement;
  private busy = false;
  private stage: 'list' | 'open' = 'list';
  private error = '';

  constructor(parent: HTMLElement, private readonly progress: ProgressService, private readonly cb: CratesPanelCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'play-menu-backdrop crates-backdrop hidden';
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root && !this.busy) this.setOpen(false);
    });
    parent.appendChild(this.root);
    progress.onChange(() => {
      if (this.isOpen && this.stage === 'list' && !this.busy) this.render();
    });
  }

  setOpen(open: boolean): void {
    if (open === this.isOpen) return;
    if (!open && this.busy) return;
    this.isOpen = open;
    this.root.classList.toggle('hidden', !open);
    if (open) {
      this.stage = 'list';
      this.error = '';
      this.render();
      window.setTimeout(() => this.root.querySelector<HTMLElement>('[data-open], #crates-close')?.focus(), 30);
    }
    this.cb.onOpenChange(open);
  }

  /** Esc: back from the reveal to the list, then close */
  back(): void {
    if (this.busy) return;
    if (this.stage === 'open') {
      this.stage = 'list';
      this.render();
    } else this.setOpen(false);
  }

  private render(): void {
    const p = this.progress.progress;
    const pct = p.need ? Math.min(100, (p.xp / p.need) * 100) : 0;
    const road = Array.from({ length: 10 }, (_, i) => p.level + 1 + i)
      .map((lv) => {
        const tier = crateTierForLevel(lv);
        return `<li class="crates-road-step is-${tier} ${lv === p.level + 1 ? 'is-next' : ''}" title="Level ${lv}: ${esc(CRATES[tier].name)}">
          ${crateSvg(tier, 'is-mini')}
          <span class="crates-road-lv">${lv}</span>
        </li>`;
      })
      .join('');

    const crates = p.crates
      .slice()
      .reverse()
      .map(
        (c, i) => `<li class="crates-row is-${c.tier}">
          <span class="crates-row-art">${crateSvg(c.tier)}</span>
          <span class="crates-row-text">
            <span class="crates-row-name">${esc(CRATES[c.tier].name)}</span>
            <span class="crates-row-sub">${c.src === 'admin' ? 'A gift from the Nitrokick team' : `Level ${c.level} reward`} · ${esc(CRATES[c.tier].blurb)}</span>
          </span>
          <button type="button" class="hud-chip ${i === 0 ? 'hud-chip-primary' : ''} crates-open-btn" data-open="${esc(c.id)}">Open</button>
        </li>`
      )
      .join('');

    const owned = new Set(p.owned);
    const collection = RARITIES.map((r) => {
      const keys = [...ITEM_RARITY.entries()].filter(([, v]) => v === r.id).map(([k]) => k);
      const starters = Object.entries(REWARDS.starters).filter(([slot, id]) => ITEM_RARITY.get(`${slot}:${id}`) === r.id).length;
      const have = keys.filter((k) => owned.has(k)).length + starters;
      return `<li class="crates-col" style="--r:${r.color}">
        <span class="crates-col-name">${esc(r.name)}</span>
        <span class="crates-col-bar"><i style="width:${keys.length ? (have / keys.length) * 100 : 0}%"></i></span>
        <span class="crates-col-num">${have} / ${keys.length}</span>
      </li>`;
    }).join('');

    const odds = (Object.keys(CRATES) as CrateTier[])
      .map((tier) => {
        const def = CRATES[tier];
        const rows = def.rolls
          .map((roll, i) => {
            const table = typeof roll === 'string' ? roll : roll.table;
            const chance = typeof roll === 'string' ? 1 : roll.chance;
            const w = REWARDS.odds[table];
            const sum = Object.values(w).reduce<number>((a, b) => a + (b ?? 0), 0) / chance;
            const cells = RARITIES.filter((r) => w[r.id]).map((r) => `<span style="--r:${r.color}">${esc(r.name)} ${(((w[r.id] ?? 0) / sum) * 100).toFixed(((w[r.id] ?? 0) / sum) * 100 < 1 ? 2 : 0)}%</span>`).join('');
            return `<div class="crates-odds-roll"><span class="crates-odds-n">Part ${i + 1}</span>${cells}</div>`;
          })
          .join('');
        return `<div class="crates-odds-crate"><div class="crates-odds-name">${esc(def.name)}</div>${rows}</div>`;
      })
      .join('');

    const signedIn = this.cb.isSignedIn();
    const total = ITEM_RARITY.size;
    const ownedCount = p.owned.length + Object.keys(REWARDS.starters).length;

    this.root.innerHTML = `
      <div class="play-menu nk-dialog crates-menu" role="dialog" aria-modal="true" aria-labelledby="crates-title">
        <header class="nk-dialog-head">
          <h2 class="nk-title" id="crates-title">Crates</h2>
          <button type="button" class="nk-close" id="crates-close" aria-label="Close" title="Close (Esc)">${CLOSE_ICON}</button>
        </header>
        <div class="crates-body">
          <section class="crates-level" aria-label="Level">
            <div class="crates-level-num"><span>Level</span><strong>${p.level}</strong></div>
            <div class="crates-level-track">
              <div class="crates-xp" role="progressbar" aria-label="XP to the next level" aria-valuemin="0" aria-valuemax="${p.need}" aria-valuenow="${p.xp}"><i style="width:${pct}%"></i></div>
              <div class="crates-xp-text"><span>${p.xp} / ${p.need} XP</span><span>${p.wins} win${p.wins === 1 ? '' : 's'}</span></div>
            </div>
          </section>
          <section aria-label="Level rewards">
            <h3 class="nk-h crates-h">Every level is a crate <span class="crates-h-sub">Bigger ones at level 1, every 5th and every 10th</span></h3>
            <ol class="crates-road">${road}</ol>
          </section>
          ${this.error ? `<p class="crates-error" role="alert">${esc(this.error)}</p>` : ''}
          <section aria-label="Unopened crates">
            <h3 class="nk-h crates-h">Unopened <span class="crates-h-sub">${p.crates.length}</span></h3>
            ${
              p.crates.length
                ? `<ul class="crates-list">${crates}</ul>`
                : `<p class="crates-empty">No crates waiting. Win a match to earn XP: a win vs Pro bots is ${REWARDS.xp.win.pro} XP, plus ${REWARDS.xp.perGoal} for each goal you score.</p>`
            }
          </section>
          <section aria-label="Collection">
            <h3 class="nk-h crates-h">Collection <span class="crates-h-sub">${ownedCount} of ${total} parts</span></h3>
            <ul class="crates-collection">${collection}</ul>
          </section>
          <details class="crates-odds">
            <summary>Drop rates</summary>
            <p>Crates only drop parts you don't own yet. If a rarity is complete, the part comes from the next rarity up. Once you own everything, each part pays ${REWARDS.xp.ownAllXp} XP instead.</p>
            ${odds}
          </details>
          <p class="crates-note">${
            signedIn
              ? 'Saved to your account.'
              : 'Saved on this device. <button type="button" class="crates-link" id="crates-signin">Sign in</button> to keep progress on your account (guest progress stays on this device).'
          }</p>
        </div>
      </div>`;

    this.root.querySelector('#crates-close')!.addEventListener('click', () => this.setOpen(false));
    this.root.querySelector('#crates-signin')?.addEventListener('click', () => {
      this.setOpen(false);
      this.cb.onSignIn();
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-open]').forEach((b) => b.addEventListener('click', () => void this.open(b.dataset.open!)));
  }

  /** The opening moment: the canister shakes, vents in the best part's colour, then the parts land */
  async open(crateId: string): Promise<void> {
    if (this.busy) return;
    const crate = this.progress.progress.crates.find((c) => c.id === crateId);
    if (!crate) return;
    this.busy = true;
    this.stage = 'open';
    this.error = '';
    const dialog = this.root.querySelector<HTMLElement>('.crates-menu')!;
    dialog.classList.add('is-opening');
    const body = dialog.querySelector<HTMLElement>('.crates-body')!;
    body.innerHTML = `
      <div class="crates-stage is-${crate.tier}" aria-live="polite">
        <div class="crates-stage-glow"></div>
        <div class="crates-stage-rays"></div>
        <div class="crates-stage-can">${crateSvg(crate.tier, 'is-hero')}<span class="crates-frost"><i></i><i></i><i></i></span></div>
        <div class="crates-stage-flash"></div>
        <p class="crates-stage-label">Opening ${esc(CRATES[crate.tier].name)}…</p>
      </div>`;
    const stage = body.querySelector<HTMLElement>('.crates-stage')!;
    const calm = reducedMotion();
    stage.classList.add('is-charging');

    let result: OpenResult;
    try {
      [result] = await Promise.all([this.progress.openCrate(crateId), wait(calm ? 0 : 1300)]);
    } catch (e) {
      this.busy = false;
      this.stage = 'list';
      this.error = e instanceof Error ? e.message : 'Could not open that crate.';
      dialog.classList.remove('is-opening');
      this.render();
      return;
    }
    const best = result.items.reduce((m, it) => Math.max(m, RARITIES.findIndex((r) => r.id === it.rarity)), 0);
    const bestColor = RARITIES[best]?.color ?? '#eeece7';
    stage.style.setProperty('--burst', bestColor);
    stage.classList.remove('is-charging');
    stage.classList.add('is-burst', `burst-${RARITIES[best]?.id ?? 'stock'}`);
    this.cb.onBurst?.(best);
    if (!calm) await wait(520);
    this.busy = false;
    this.renderReveal(crate.tier, result);
  }

  private renderReveal(tier: CrateTier, result: OpenResult): void {
    const body = this.root.querySelector<HTMLElement>('.crates-body');
    if (!body) return;
    const next = this.progress.progress.crates;
    const cards = result.items.map((it, i) => this.cardHtml(it, i)).join('');
    const bonus = result.bonusXp
      ? `<p class="crates-bonus">You own every part this crate could drop, so it paid <strong>${result.bonusXp} XP</strong>.</p>`
      : '';
    const extra = result.crates.length ? `<p class="crates-bonus">That XP took you to level ${this.progress.progress.level}: ${result.crates.length} more crate${result.crates.length === 1 ? '' : 's'}.</p>` : '';
    body.innerHTML = `
      <div class="crates-reveal is-${tier}">
        <p class="crates-reveal-kicker">${esc(CRATES[tier].name)}</p>
        <div class="crates-cards">${cards}</div>
        ${bonus}${extra}
        <div class="crates-reveal-actions">
          ${next.length ? `<button type="button" class="hud-chip hud-chip-primary" id="crates-next">Open next <span class="nk-count">${next.length}</span></button>` : ''}
          <button type="button" class="hud-chip" id="crates-back">${next.length ? 'Back to crates' : 'Done'}</button>
        </div>
      </div>`;
    this.root.querySelector('.crates-menu')?.classList.remove('is-opening');
    body.querySelectorAll<HTMLButtonElement>('[data-equip]').forEach((b) =>
      b.addEventListener('click', () => {
        const [slot, id] = b.dataset.equip!.split(':') as [RewardSlot, string];
        this.cb.onEquip(slot, id);
        body.querySelectorAll<HTMLButtonElement>('[data-equip]').forEach((x) => {
          const [s2, i2] = x.dataset.equip!.split(':') as [RewardSlot, string];
          const on = this.cb.isEquipped(s2, i2);
          x.textContent = on ? 'Equipped' : 'Equip';
          x.disabled = on;
        });
      })
    );
    body.querySelector('#crates-next')?.addEventListener('click', () => {
      const c = this.progress.progress.crates;
      if (c.length) void this.open(c[c.length - 1].id);
    });
    body.querySelector('#crates-back')?.addEventListener('click', () => {
      this.stage = 'list';
      this.render();
    });
    window.setTimeout(() => body.querySelector<HTMLElement>('#crates-next, [data-equip]:not(:disabled), #crates-back')?.focus(), 60);
  }

  private cardHtml(it: DropItem, i: number): string {
    const item = findRewardItem(it.slot, it.id);
    const r = RARITY_BY_ID.get(it.rarity)!;
    const equipped = this.cb.isEquipped(it.slot, it.id);
    return `<div class="crates-card rarity-${r.id}" style="--r:${r.color}; --i:${i}">
      <span class="crates-card-swatch" style="background:${swatchOf(it.slot, it.id)}"></span>
      <span class="crates-card-rarity">${esc(r.name)}</span>
      <span class="crates-card-name">${esc(item?.name ?? it.id)}</span>
      <span class="crates-card-slot">${esc(SLOT_NAMES[it.slot] ?? REWARD_SLOTS.find((s) => s.id === it.slot)?.label ?? it.slot)}</span>
      <button type="button" class="hud-chip crates-equip" data-equip="${it.slot}:${esc(it.id)}" ${equipped ? 'disabled' : ''}>${equipped ? 'Equipped' : 'Equip'}</button>
    </div>`;
  }
}
