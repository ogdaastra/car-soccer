import type { BotDifficulty } from '../bots/botBrain';
import type { MatchFormat } from '../net/protocol';
import type { GameModeId } from '../physics/constants';
import { TRAINING_PACKS } from '../training/trainingPacks';

export interface PlayMenuCallbacks {
  onStartBotMatch: (format: MatchFormat, mode: GameModeId, difficulty: BotDifficulty, boss: boolean) => void;
  onStartTraining: (packId: string) => void;
  onOpenChange: (open: boolean) => void;
}

/** "Play" menu: offline matches vs bots, and training packs. */
export class PlayMenu {
  public isOpen = false;
  private root: HTMLElement;
  private format: MatchFormat = '1v1';
  private mode: GameModeId = 'soccar';
  private difficulty: BotDifficulty = 'pro';
  private boss = false;

  constructor(parent: HTMLElement, private readonly cb: PlayMenuCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'play-menu-backdrop hidden';
    this.root.addEventListener('click', (e) => {
      if (e.target === this.root) this.setOpen(false);
    });
    parent.appendChild(this.root);
  }

  setOpen(open: boolean): void {
    if (open === this.isOpen) return;
    this.isOpen = open;
    this.root.classList.toggle('hidden', !open);
    if (open) this.render();
    this.cb.onOpenChange(open);
  }

  private seg<T extends string>(name: string, options: Array<[T, string]>, current: T): string {
    return `<div class="play-seg" role="radiogroup" aria-label="${name}">${options
      .map(([v, label]) => `<button class="play-seg-btn ${v === current ? 'active' : ''}" data-${name}="${v}" aria-pressed="${v === current}">${label}</button>`)
      .join('')}</div>`;
  }

  private render(): void {
    const packs = TRAINING_PACKS.map(
      (p) => `<button class="play-pack" data-pack="${p.id}">
        <span class="play-pack-kind ${p.kind}">${p.kind}</span>
        <span class="play-pack-name">${p.name}</span>
        <span class="play-pack-blurb">${p.blurb}</span>
        <span class="play-pack-count">${p.shots.length} shots</span>
      </button>`
    ).join('');
    this.root.innerHTML = `
      <div class="play-menu" role="dialog" aria-label="Play">
        <div class="play-head">
          <div class="garage-title">Play</div>
          <button class="hud-chip" id="play-close">Close</button>
        </div>
        <section class="play-section">
          <h3>Match vs bots</h3>
          <div class="play-row"><span>Team size</span>${this.seg<MatchFormat>('format', [['1v1', '1v1'], ['2v2', '2v2'], ['3v3', '3v3'], ['4v4', '4v4']], this.format)}</div>
          <div class="play-row"><span>Mode</span>${this.seg<GameModeId>('mode', [['soccar', 'Soccar'], ['heatseeker', 'Heatseeker'], ['snowday', 'Snow Day'], ['hoops', 'Hoops'], ['dropshot', 'Dropshot']], this.mode)}</div>
          <div class="play-row"><span>Bot skill</span>${this.seg<BotDifficulty>('diff', [['rookie', 'Rookie'], ['pro', 'Pro'], ['allstar', 'All-Star']], this.difficulty)}</div>
          <div class="play-row"><span>Boss</span>${this.seg<'off' | 'on'>('boss', [['off', 'Off'], ['on', 'RuofanGPT']], this.boss ? 'on' : 'off')}</div>
          ${this.boss ? '<p class="play-boss-note">RuofanGPT joins the other team in a huge truck. It is a little slower, but it wrecks you on any touch and hunts you before it goes for the ball.</p>' : ''}
          <button class="hud-chip hud-chip-primary play-start" id="play-start">Start match</button>
        </section>
        <section class="play-section">
          <h3>Training packs</h3>
          <div class="play-packs">${packs}</div>
        </section>
      </div>
    `;
    this.root.querySelector('#play-close')!.addEventListener('click', () => this.setOpen(false));
    this.root.querySelectorAll<HTMLButtonElement>('[data-format]').forEach((b) =>
      b.addEventListener('click', () => { this.format = b.dataset.format as MatchFormat; this.render(); })
    );
    this.root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) =>
      b.addEventListener('click', () => { this.mode = b.dataset.mode as GameModeId; this.render(); })
    );
    this.root.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((b) =>
      b.addEventListener('click', () => { this.difficulty = b.dataset.diff as BotDifficulty; this.render(); })
    );
    this.root.querySelectorAll<HTMLButtonElement>('[data-boss]').forEach((b) =>
      b.addEventListener('click', () => { this.boss = b.dataset.boss === 'on'; this.render(); })
    );
    this.root.querySelector('#play-start')!.addEventListener('click', () => {
      this.setOpen(false);
      this.cb.onStartBotMatch(this.format, this.mode, this.difficulty, this.boss);
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-pack]').forEach((b) =>
      b.addEventListener('click', () => {
        this.setOpen(false);
        this.cb.onStartTraining(b.dataset.pack!);
      })
    );
  }
}
