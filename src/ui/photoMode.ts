/**
 * Photo mode toolbar: fly the camera anywhere, freeze time, hide the interface and take a picture.
 * The camera itself lives in render/freeCam.ts; this is only the on-screen controls.
 */
export interface PhotoModeCallbacks {
  onExit: () => void;
  onCapture: () => void;
  onNoclipChange: (on: boolean) => void;
  onFreezeChange: (on: boolean) => void;
  onFovChange: (fov: number) => void;
}

export interface PhotoModeState {
  noclip: boolean;
  freeze: boolean;
  fov: number;
}

const ICONS = {
  noclip: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 12h16M14 6l6 6-6 6" /><path d="M8 4v16" stroke-dasharray="2 2.5" /></svg>',
  freeze: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3v18M4.2 7.5l15.6 9M4.2 16.5l15.6-9" /></svg>',
  hide: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M3 12s3.5-6 9-6 9 6 9 6-3.5 6-9 6-9-6-9-6Z" /><circle cx="12" cy="12" r="2.5" /></svg>',
  shot: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M4 8h3l2-2.5h6L17 8h3v11H4Z" /><circle cx="12" cy="13" r="3.5" /></svg>',
};

export class PhotoModeBar {
  isOpen = false;
  /** interface hidden for a clean shot; any tap or H brings it back */
  uiHidden = false;
  private root: HTMLElement;
  private state: PhotoModeState = { noclip: false, freeze: true, fov: 70 };

  constructor(parent: HTMLElement, private readonly cb: PhotoModeCallbacks) {
    this.root = document.createElement('div');
    this.root.className = 'photo-bar hidden';
    this.root.setAttribute('role', 'toolbar');
    this.root.setAttribute('aria-label', 'Photo mode');
    parent.appendChild(this.root);

    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.isOpen || e.repeat || e.ctrlKey || e.metaKey) return;
        const t = e.target;
        if (t instanceof HTMLInputElement && t.type !== 'range') return;
        if (e.code === 'Escape') {
          if (this.uiHidden) this.setHidden(false);
          else this.cb.onExit();
        } else if (e.code === 'KeyH') {
          this.setHidden(!this.uiHidden);
        } else if (e.code === 'KeyN') {
          this.setNoclip(!this.state.noclip);
        } else if (e.code === 'KeyT') {
          this.setFreeze(!this.state.freeze);
        } else if (e.code === 'Enter' || e.code === 'F12') {
          this.cb.onCapture();
        } else return;
        e.preventDefault();
        e.stopImmediatePropagation();
      },
      true
    );
    // a tap while the interface is hidden brings it back
    window.addEventListener('pointerup', (e) => {
      if (this.isOpen && this.uiHidden && e.pointerType === 'touch') this.setHidden(false);
    });
  }

  open(state: PhotoModeState): void {
    this.state = { ...state };
    this.isOpen = true;
    this.uiHidden = false;
    this.render();
    this.root.classList.remove('hidden');
    document.body.classList.add('photo-mode');
    document.body.classList.remove('photo-ui-hidden');
  }

  close(): void {
    this.isOpen = false;
    this.uiHidden = false;
    this.root.classList.add('hidden');
    document.body.classList.remove('photo-mode', 'photo-ui-hidden');
  }

  setHidden(hidden: boolean): void {
    this.uiHidden = hidden;
    document.body.classList.toggle('photo-ui-hidden', hidden);
  }

  /** brief flash so a capture is visible */
  flash(): void {
    const f = document.createElement('div');
    f.className = 'photo-flash';
    document.body.appendChild(f);
    window.setTimeout(() => f.remove(), 450);
  }

  syncFov(fov: number): void {
    this.state.fov = Math.round(fov);
    const s = this.root.querySelector<HTMLInputElement>('#photo-fov');
    const v = this.root.querySelector('#photo-fov-val');
    if (s && document.activeElement !== s) s.value = String(this.state.fov);
    if (v) v.textContent = `${this.state.fov}°`;
  }

  private setNoclip(on: boolean): void {
    this.state.noclip = on;
    this.cb.onNoclipChange(on);
    this.render();
  }

  private setFreeze(on: boolean): void {
    this.state.freeze = on;
    this.cb.onFreezeChange(on);
    this.render();
  }

  private render(): void {
    const s = this.state;
    const toggle = (id: string, on: boolean, icon: string, label: string, key: string, title: string) =>
      `<button type="button" class="photo-btn photo-toggle ${on ? 'is-on' : ''}" id="${id}" aria-pressed="${on}" title="${title}">
        ${icon}<span>${label}</span><kbd>${key}</kbd></button>`;
    this.root.innerHTML = `
      <div class="photo-bar-head">
        <span class="photo-bar-title">Photo mode</span>
        <span class="photo-bar-hint">Drag to look · WASD to fly · E/Q up and down · Shift fast</span>
      </div>
      <div class="photo-bar-row">
        ${toggle('photo-noclip', s.noclip, ICONS.noclip, 'Noclip', 'N', 'Fly through walls, the floor and the ceiling')}
        ${toggle('photo-freeze', s.freeze, ICONS.freeze, 'Freeze time', 'T', 'Stop the ball and cars while you frame the shot')}
        <label class="photo-fov" title="Field of view (mouse wheel)">
          <span>FOV</span>
          <input type="range" id="photo-fov" min="15" max="110" step="1" value="${Math.round(s.fov)}" aria-label="Field of view" />
          <output id="photo-fov-val">${Math.round(s.fov)}°</output>
        </label>
        <button type="button" class="photo-btn" id="photo-hide" title="Hide the interface (H, tap to show)">${ICONS.hide}<span>Hide UI</span><kbd>H</kbd></button>
        <button type="button" class="photo-btn photo-shot" id="photo-shot" title="Save a picture (Enter)">${ICONS.shot}<span>Take photo</span><kbd>Enter</kbd></button>
        <button type="button" class="photo-btn photo-exit" id="photo-exit" title="Leave photo mode (Esc)"><span>Exit</span><kbd>Esc</kbd></button>
      </div>`;
    this.root.querySelector('#photo-noclip')!.addEventListener('click', () => this.setNoclip(!this.state.noclip));
    this.root.querySelector('#photo-freeze')!.addEventListener('click', () => this.setFreeze(!this.state.freeze));
    this.root.querySelector('#photo-hide')!.addEventListener('click', () => this.setHidden(true));
    this.root.querySelector('#photo-shot')!.addEventListener('click', () => this.cb.onCapture());
    this.root.querySelector('#photo-exit')!.addEventListener('click', () => this.cb.onExit());
    const fov = this.root.querySelector<HTMLInputElement>('#photo-fov')!;
    fov.addEventListener('input', () => {
      this.state.fov = Number(fov.value);
      this.root.querySelector('#photo-fov-val')!.textContent = `${fov.value}°`;
      this.cb.onFovChange(this.state.fov);
    });
    // keep keyboard flying working after clicking a toolbar button
    this.root.querySelectorAll('button').forEach((b) => b.addEventListener('pointerup', () => b.blur()));
  }
}
