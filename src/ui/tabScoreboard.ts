import type { RoomStatePayload } from '../net/protocol';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Hold-Tab scoreboard: both teams with points, goals, shots, saves, demos and ping. */
export class TabScoreboard {
  public visible = false;
  private el: HTMLElement;
  private lastKey = '';

  constructor(parent: HTMLElement) {
    this.el = document.createElement('div');
    this.el.className = 'tab-scoreboard hidden';
    this.el.setAttribute('role', 'dialog');
    this.el.setAttribute('aria-label', 'Scoreboard');
    parent.appendChild(this.el);
  }

  setVisible(v: boolean): void {
    if (v === this.visible) return;
    this.visible = v;
    this.el.classList.toggle('hidden', !v);
    this.lastKey = '';
  }

  update(room: RoomStatePayload | null, clockText: string): void {
    if (!this.visible) return;
    if (!room || room.phase === 'lobby') {
      const key = 'none';
      if (key === this.lastKey) return;
      this.lastKey = key;
      this.el.innerHTML = `<div class="tsb-empty">The scoreboard shows during matches.<br/>Start one from <strong>Play</strong> (vs bots) or <strong>Online</strong>.</div>`;
      return;
    }
    const key = JSON.stringify([room.blueScore, room.orangeScore, clockText, room.players.map((p) => [p.id, p.score, p.goals, p.shots, p.saves, p.demos, p.pingMs])]);
    if (key === this.lastKey) return;
    this.lastKey = key;
    const team = (t: 0 | 1) =>
      room.players
        .filter((p) => p.team === t)
        .sort((a, b) => (b.score ?? 0) - (a.score ?? 0))
        .map(
          (p) => `<tr class="${p.id === room.yourId ? 'you' : ''}">
            <td class="tsb-name">${esc(p.name)}${p.id.startsWith('bot-') ? ' <span class="tsb-bot">BOT</span>' : ''}</td>
            <td>${p.score ?? 0}</td><td>${p.goals}</td><td>${p.shots ?? 0}</td><td>${p.saves ?? 0}</td><td>${p.demos}</td>
            <td class="tsb-ping">${p.id.startsWith('bot-') ? '-' : p.pingMs}</td>
          </tr>`
        )
        .join('');
    const head = `<tr><th>Player</th><th>Score</th><th>Goals</th><th>Shots</th><th>Saves</th><th>Demos</th><th>Ping</th></tr>`;
    this.el.innerHTML = `
      <div class="tsb-top">
        <span class="tsb-score blue">${room.blueScore}</span>
        <span class="tsb-clock">${esc(clockText)}</span>
        <span class="tsb-score orange">${room.orangeScore}</span>
      </div>
      <table class="tsb-table blue"><thead>${head}</thead><tbody>${team(0)}</tbody></table>
      <table class="tsb-table orange"><thead>${head}</thead><tbody>${team(1)}</tbody></table>
      <div class="tsb-hint">Release <kbd>Tab</kbd> to close</div>`;
  }
}
