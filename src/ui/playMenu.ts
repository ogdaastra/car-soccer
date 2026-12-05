import type { BotDifficulty } from '../bots/botBrain';
import type { MatchFormat } from '../net/protocol';
import type { GameModeId, MapLightingTheme } from '../physics/constants';
import { MAPS } from './onlineModal';
import { TRAINING_PACKS } from '../training/trainingPacks';

export interface PlayMenuCallbacks {
  onStartBotMatch: (format: MatchFormat, mode: GameModeId, difficulty: BotDifficulty, boss: boolean, map: MapLightingTheme) => void;
  /** the map you're on now, so the picker starts there */
  getMap: () => MapLightingTheme;
  onStartTraining: (packId: string) => void;
  onOpenChange: (open: boolean) => void;
}

const MODES: Array<{ id: GameModeId; name: string; desc: string }> = [
  { id: 'soccar', name: 'Soccar', desc: 'Most goals in five minutes wins.' },
  { id: 'heatseeker', name: 'Heatseeker', desc: 'Hit the ball and it homes in on a goal.' },
  { id: 'snowday', name: 'Snow Day', desc: 'Ice hockey on wheels, played with a puck.' },
  { id: 'hoops', name: 'Hoops', desc: 'Drop the ball through a raised ring.' },
  { id: 'dropshot', name: 'Dropshot', desc: 'Crack the floor tiles, then drop the ball through.' },
];

const SKILLS: Array<[BotDifficulty, string]> = [['rookie', 'Rookie'], ['pro', 'Pro'], ['allstar', 'All-Star']];
const FORMATS: MatchFormat[] = ['1v1', '2v2', '3v3', '4v4'];

const CLOSE_ICON = '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M6 6l12 12M18 6 6 18" /></svg>';

/** "Play" menu: offline matches vs bots, and training packs. */
export class PlayMenu {
  public isOpen = false;
  private root: HTMLElement;
  private format: MatchFormat = '1v1';
  private mode: GameModeId = 'soccar';
  private difficulty: BotDifficulty = 'pro';
  private boss = false;
  private map: MapLightingTheme = 'day';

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
    if (open) {
      this.map = this.cb.getMap();
      this.render();
      this.root.querySelector<HTMLElement>('#play-start')?.focus({ preventScroll: true });
    }
    this.cb.onOpenChange(open);
  }

  private seg<T extends string>(name: string, label: string, options: Array<[T, string]>, current: T): string {
    return `<div class="nk-seg" role="group" aria-label="${label}">${options
      .map(([v, text]) => `<button type="button" class="nk-seg-btn ${v === current ? 'active' : ''}" data-${name}="${v}" aria-pressed="${v === current}">${text}</button>`)
      .join('')}</div>`;
  }

  private render(): void {
    // keep keyboard focus on the same control across re-renders
    const focused = document.activeElement instanceof HTMLElement && this.root.contains(document.activeElement)
      ? [...document.activeElement.attributes].find((a) => a.name.startsWith('data-'))
      : undefined;

    const modeName = MODES.find((m) => m.id === this.mode)?.name ?? 'Soccar';
    const skillName = SKILLS.find(([v]) => v === this.difficulty)?.[1] ?? 'Pro';
    const modes = MODES.map(
      (m) => `<button type="button" class="play-mode ${m.id === this.mode ? 'active' : ''}" data-mode="${m.id}" aria-pressed="${m.id === this.mode}">
          <span class="play-mode-name">${m.name}</span>
          <span class="play-mode-desc">${m.desc}</span>
        </button>`
    ).join('');
    const packs = TRAINING_PACKS.map((p) => {
      const [group, title] = p.name.includes(': ') ? p.name.split(': ') : ['', p.name];
      return `<button type="button" class="play-pack" data-pack="${p.id}" data-kind="${p.kind}">
          <span class="play-pack-top">
            <span class="play-pack-name">${title}</span>
            <span class="play-pack-count">${p.shots.length} shots</span>
          </span>
          ${group ? `<span class="play-pack-kind">${group}</span>` : ''}
          <span class="play-pack-blurb">${p.blurb}</span>
        </button>`;
    }).join('');

    this.root.innerHTML = `
      <div class="play-menu nk-dialog" role="dialog" aria-modal="true" aria-labelledby="play-title">
        <header class="nk-dialog-head">
          <h2 class="nk-title" id="play-title">Play</h2>
          <button type="button" class="nk-close" id="play-close" aria-label="Close" title="Close (Esc)">${CLOSE_ICON}</button>
        </header>
        <div class="play-body">
          <section class="play-match" aria-labelledby="play-match-h">
            <h3 class="nk-h" id="play-match-h">Match vs bots</h3>
            <div class="play-modes">${modes}</div>
            <div class="play-fields">
              <div class="play-field"><span class="play-label">Team size</span>${this.seg<MatchFormat>('format', 'Team size', FORMATS.map((f) => [f, f]), this.format)}</div>
              <div class="play-field"><span class="play-label">Map</span>${this.seg<MapLightingTheme>('map', 'Map', MAPS.map((m) => [m.id, m.name]), this.map)}</div>
              <div class="play-field"><span class="play-label">Bot skill</span>${this.seg<BotDifficulty>('diff', 'Bot skill', SKILLS, this.difficulty)}</div>
            </div>
            <button type="button" class="play-boss ${this.boss ? 'on' : ''}" data-boss="toggle" role="switch" aria-checked="${this.boss}">
              <span class="nk-switch" aria-hidden="true"></span>
              <span class="play-boss-text">
                <span class="play-boss-name">Add the RuofanGPT boss</span>
                <span class="play-boss-desc">${this.boss
                  ? 'It joins the other team in a huge truck: a little slower, but it wrecks you on any touch and hunts you before the ball.'
                  : 'A giant truck joins the other team and hunts you down.'}</span>
              </span>
            </button>
            <button type="button" class="nk-cta play-start" id="play-start">
              <span class="nk-cta-main">Start ${this.format} ${modeName}</span>
              <span class="nk-cta-sub">vs ${skillName} bots${this.boss ? ' and RuofanGPT' : ''}</span>
            </button>
          </section>
          <section class="play-training" aria-labelledby="play-training-h">
            <h3 class="nk-h" id="play-training-h">Training packs</h3>
            <p class="play-training-note">Preset shots against the clock. Press R to retry a shot.</p>
            <div class="play-packs">${packs}</div>
          </section>
        </div>
      </div>
    `;
    this.root.querySelector('#play-close')!.addEventListener('click', () => this.setOpen(false));
    this.root.querySelectorAll<HTMLButtonElement>('[data-format]').forEach((b) =>
      b.addEventListener('click', () => { this.format = b.dataset.format as MatchFormat; this.render(); })
    );
    this.root.querySelectorAll<HTMLButtonElement>('[data-mode]').forEach((b) =>
      b.addEventListener('click', () => { this.mode = b.dataset.mode as GameModeId; this.render(); })
    );
    this.root.querySelectorAll<HTMLButtonElement>('[data-map]').forEach((b) =>
      b.addEventListener('click', () => { this.map = b.dataset.map as MapLightingTheme; this.render(); })
    );
    this.root.querySelectorAll<HTMLButtonElement>('[data-diff]').forEach((b) =>
      b.addEventListener('click', () => { this.difficulty = b.dataset.diff as BotDifficulty; this.render(); })
    );
    this.root.querySelector<HTMLButtonElement>('[data-boss]')!.addEventListener('click', () => {
      this.boss = !this.boss;
      this.render();
    });
    this.root.querySelector('#play-start')!.addEventListener('click', () => {
      this.setOpen(false);
      this.cb.onStartBotMatch(this.format, this.mode, this.difficulty, this.boss, this.map);
    });
    this.root.querySelectorAll<HTMLButtonElement>('[data-pack]').forEach((b) =>
      b.addEventListener('click', () => {
        this.setOpen(false);
        this.cb.onStartTraining(b.dataset.pack!);
      })
    );
    if (focused) {
      const sel = focused.name === 'data-boss' ? '[data-boss]' : `[${focused.name}="${CSS.escape(focused.value)}"]`;
      this.root.querySelector<HTMLElement>(sel)?.focus({ preventScroll: true });
    }
  }
}
