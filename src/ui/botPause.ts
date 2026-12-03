/**
 * Pause for offline bot matches: a small HUD button (or the P key) freezes the whole match and shows
 * a Resume / Leave overlay. Online matches can't pause (other people are playing).
 */
export class BotPause {
  public onLeave: () => void = () => {};
  public onChange: () => void = () => {};
  private paused = false;
  private available = false;
  private readonly button: HTMLButtonElement;
  private readonly overlay: HTMLDivElement;

  constructor(parent: HTMLElement) {
    this.button = document.createElement('button');
    this.button.className = 'hud-chip bot-pause-btn hidden';
    this.button.type = 'button';
    this.button.title = 'Pause (P)';
    this.button.setAttribute('aria-label', 'Pause match');
    this.button.innerHTML = '<span class="bot-pause-icon" aria-hidden="true"></span>Pause';
    this.button.addEventListener('click', () => this.setPaused(true));
    parent.appendChild(this.button);

    this.overlay = document.createElement('div');
    this.overlay.className = 'bot-pause-overlay hidden';
    this.overlay.setAttribute('role', 'dialog');
    this.overlay.setAttribute('aria-label', 'Match paused');
    this.overlay.innerHTML = `
      <div class="bot-pause-card">
        <div class="bot-pause-title">Paused</div>
        <div class="bot-pause-sub">The match is frozen. Press P to resume.</div>
        <button class="hud-chip bot-pause-resume" type="button">Resume</button>
        <button class="hud-chip bot-pause-leave" type="button">Leave match</button>
      </div>`;
    this.overlay.querySelector('.bot-pause-resume')!.addEventListener('click', () => this.setPaused(false));
    this.overlay.querySelector('.bot-pause-leave')!.addEventListener('click', () => {
      this.setPaused(false);
      this.onLeave();
    });
    parent.appendChild(this.overlay);

    window.addEventListener('keydown', (e) => {
      if (e.code !== 'KeyP' || e.repeat || !this.available) return;
      const t = e.target as HTMLElement | null;
      if (t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.isContentEditable)) return;
      e.preventDefault();
      this.setPaused(!this.paused);
    });
  }

  isPaused(): boolean {
    return this.paused;
  }

  /** Call every frame: whether a bot match is currently running */
  setAvailable(v: boolean): void {
    if (v === this.available) return;
    this.available = v;
    this.button.classList.toggle('hidden', !v);
    if (!v && this.paused) this.setPaused(false);
  }

  setPaused(p: boolean): void {
    if (p && !this.available) return;
    if (p === this.paused) return;
    this.paused = p;
    this.overlay.classList.toggle('hidden', !p);
    this.button.classList.toggle('hidden', p || !this.available);
    if (p) (this.overlay.querySelector('.bot-pause-resume') as HTMLButtonElement).focus();
    this.onChange();
  }
}
