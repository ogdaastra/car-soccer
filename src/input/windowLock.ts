/**
 * "Lock to window": stops browser shortcuts (Ctrl+W, Ctrl+T, Ctrl+N, Ctrl+R, Ctrl+S, Ctrl+D...) from
 * closing or leaving the tab mid-game when they're pressed alongside driving keys.
 *
 * Browsers do not let a normal page cancel Ctrl+W. Two mechanisms do work:
 *  1. Fullscreen + Keyboard Lock API (`navigator.keyboard.lock()`, Chrome/Edge/Opera): while the page is
 *     fullscreen, every key, Ctrl+W included, goes to the game. Press and HOLD Esc to leave fullscreen.
 *  2. A `beforeunload` guard as the fallback on every browser (Firefox/Safari have no Keyboard Lock): if
 *     the tab still tries to close, the browser asks "Leave site?" instead of closing straight away.
 */

interface KeyboardLockApi {
  lock?: (keyCodes?: string[]) => Promise<void>;
  unlock?: () => void;
}

export class WindowLock {
  public enabled: boolean;
  private keyboardLocked = false;

  constructor(private readonly gameSurface: HTMLElement, enabled: boolean) {
    this.enabled = enabled;

    // Re-engage on every click into the game surface (a user gesture is required for fullscreen).
    this.gameSurface.addEventListener('pointerdown', () => {
      if (this.enabled) void this.engage();
    });

    window.addEventListener('beforeunload', (e) => {
      if (!this.enabled) return;
      e.preventDefault();
      // Legacy browsers need returnValue set to show the confirmation prompt
      e.returnValue = '';
    });

    // Swallow the browser shortcuts that CAN be cancelled (Ctrl+S save, Ctrl+D bookmark, Ctrl+R reload,
    // Ctrl+P print, Ctrl+F find, Ctrl+H history...) so a driving combo never fires them.
    window.addEventListener(
      'keydown',
      (e) => {
        if (!this.enabled) return;
        if (!(e.ctrlKey || e.metaKey)) return;
        if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
        // Leave clipboard shortcuts alone
        if (e.code === 'KeyC' || e.code === 'KeyV' || e.code === 'KeyX' || e.code === 'KeyA') return;
        e.preventDefault();
      },
      { capture: true }
    );

    document.addEventListener('fullscreenchange', () => {
      if (!document.fullscreenElement) {
        this.releaseKeyboard();
      } else if (this.enabled) {
        void this.lockKeyboard();
      }
    });
  }

  get isSupported(): boolean {
    return typeof (navigator as Navigator & { keyboard?: KeyboardLockApi }).keyboard?.lock === 'function';
  }

  get isEngaged(): boolean {
    return !!document.fullscreenElement && this.keyboardLocked;
  }

  setEnabled(val: boolean): void {
    this.enabled = val;
    if (!val) {
      this.releaseKeyboard();
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    }
  }

  /** Enter fullscreen and capture all keys. Must be called from a user gesture. */
  async engage(): Promise<void> {
    try {
      if (!document.fullscreenElement && document.documentElement.requestFullscreen) {
        await document.documentElement.requestFullscreen({ navigationUI: 'hide' });
      }
    } catch {
      // Fullscreen denied (iframe without allowfullscreen, etc.): the beforeunload guard still applies
    }
    await this.lockKeyboard();
  }

  private async lockKeyboard(): Promise<void> {
    const kb = (navigator as Navigator & { keyboard?: KeyboardLockApi }).keyboard;
    if (!kb?.lock || !document.fullscreenElement) return;
    try {
      await kb.lock(); // no args = every key, including Ctrl+W / Ctrl+T / Ctrl+N
      this.keyboardLocked = true;
    } catch {
      this.keyboardLocked = false;
    }
  }

  private releaseKeyboard(): void {
    const kb = (navigator as Navigator & { keyboard?: KeyboardLockApi }).keyboard;
    try {
      kb?.unlock?.();
    } catch {
      /* ignore */
    }
    this.keyboardLocked = false;
  }
}
