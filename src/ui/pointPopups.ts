/**
 * Animated stat popups ("SAVE +50", "GOAL +100"...) with original SVG icons.
 * Each card slams in with a ring burst and a shine sweep, stacks with the others, then floats away.
 */

export type PointEvent = 'goal' | 'save' | 'epicSave' | 'shot' | 'clear' | 'demo' | 'assist';

const EVENTS: Record<PointEvent, { title: string; points: number; color: string; icon: string }> = {
  goal: {
    title: 'GOAL', points: 100, color: '#facc15',
    // starburst around a ball
    icon: `<path d="M24 3l4.6 9.3 10.2-3-3 10.2L45 24l-9.2 4.5 3 10.2-10.2-3L24 45l-4.6-9.3-10.2 3 3-10.2L3 24l9.2-4.5-3-10.2 10.2 3z" fill="currentColor" opacity=".35"/><circle cx="24" cy="24" r="10" fill="none" stroke="currentColor" stroke-width="3"/><path d="M24 14v6m0 8v6m-10-10h6m8 0h6" stroke="currentColor" stroke-width="2.4"/>`,
  },
  save: {
    title: 'SAVE', points: 50, color: '#38bdf8',
    // shield with check
    icon: `<path d="M24 4l16 6v12c0 10-7 18-16 22C15 40 8 32 8 22V10z" fill="currentColor" opacity=".25" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M16 24l6 6 11-12" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/>`,
  },
  epicSave: {
    title: 'EPIC SAVE', points: 75, color: '#c084fc',
    // shield with lightning bolt
    icon: `<path d="M24 4l16 6v12c0 10-7 18-16 22C15 40 8 32 8 22V10z" fill="currentColor" opacity=".25" stroke="currentColor" stroke-width="3" stroke-linejoin="round"/><path d="M26 12l-9 14h7l-3 11 10-15h-7z" fill="currentColor"/>`,
  },
  shot: {
    title: 'SHOT ON GOAL', points: 20, color: '#fb923c',
    // crosshair
    icon: `<circle cx="24" cy="24" r="15" fill="none" stroke="currentColor" stroke-width="3"/><circle cx="24" cy="24" r="6" fill="currentColor"/><path d="M24 3v8m0 26v8M3 24h8m26 0h8" stroke="currentColor" stroke-width="3" stroke-linecap="round"/>`,
  },
  clear: {
    title: 'CLEAR', points: 20, color: '#34d399',
    // sweeping arrow
    icon: `<path d="M8 34c6-14 16-20 30-20" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round"/><path d="M32 7l8 7-9 6" fill="none" stroke="currentColor" stroke-width="3.4" stroke-linecap="round" stroke-linejoin="round"/><path d="M8 40h20" stroke="currentColor" stroke-width="3" stroke-linecap="round" opacity=".5"/>`,
  },
  demo: {
    title: 'DEMOLITION', points: 25, color: '#f43f5e',
    // blast
    icon: `<path d="M24 5l3.5 9 9-5-3 10 10 2-8 6 7 7-10-1 1 10-7-7-5 9-2-10-10 4 5-9-9-5 10-2-4-9 9 4z" fill="currentColor" opacity=".35" stroke="currentColor" stroke-width="2.2" stroke-linejoin="round"/><circle cx="24" cy="25" r="5" fill="currentColor"/>`,
  },
  assist: {
    title: 'ASSIST', points: 50, color: '#a3e635',
    // two arrows passing
    icon: `<path d="M8 30h22l-6-6m6 6l-6 6" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/><path d="M40 18H18l6-6m-6 6l6 6" fill="none" stroke="currentColor" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round" opacity=".6"/>`,
  },
};

/** Seconds before the same reward can pop again (each reward has its own timer). */
const COOLDOWN_SEC: Record<PointEvent, number> = {
  goal: 0,
  save: 3,
  epicSave: 3,
  shot: 5,
  clear: 4,
  demo: 1,
  assist: 3,
};

export class PointPopups {
  private root: HTMLElement;
  private lastShown = new Map<PointEvent, number>();

  constructor(parent: HTMLElement) {
    this.root = document.createElement('div');
    this.root.className = 'pp-stack';
    this.root.setAttribute('aria-live', 'polite');
    parent.appendChild(this.root);
  }

  show(kind: PointEvent): void {
    const now = performance.now();
    const last = this.lastShown.get(kind) ?? -Infinity;
    if (now - last < COOLDOWN_SEC[kind] * 1000) return;
    this.lastShown.set(kind, now);
    const e = EVENTS[kind];
    const card = document.createElement('div');
    card.className = `pp-card pp-${kind}`;
    card.style.setProperty('--pp', e.color);
    card.innerHTML = `
      <div class="pp-icon">
        <span class="pp-ring"></span>
        <svg viewBox="0 0 48 48" aria-hidden="true">${e.icon}</svg>
      </div>
      <div class="pp-text">
        <div class="pp-title">${e.title}</div>
        <div class="pp-points">+${e.points}</div>
      </div>
      <span class="pp-shine"></span>`;
    // sparkle burst particles around the icon
    for (let i = 0; i < 10; i++) {
      const sp = document.createElement('span');
      sp.className = 'pp-spark';
      const a = (i / 10) * Math.PI * 2;
      sp.style.setProperty('--dx', `${Math.cos(a) * (38 + Math.random() * 18)}px`);
      sp.style.setProperty('--dy', `${Math.sin(a) * (38 + Math.random() * 18)}px`);
      sp.style.animationDelay = `${0.08 + Math.random() * 0.06}s`;
      card.querySelector('.pp-icon')!.appendChild(sp);
    }
    this.root.prepend(card);
    // Keep at most 4 on screen
    while (this.root.children.length > 4) this.root.lastElementChild?.remove();
    window.setTimeout(() => card.classList.add('pp-out'), 2600);
    window.setTimeout(() => card.remove(), 3200);
  }
}
