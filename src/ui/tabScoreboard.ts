import type { PlayerInfo, RoomStatePayload } from '../net/protocol';
import { notifyGalaxyVisibility, syncGalaxyNames } from './galaxyNameShader';
import { renderPlayerNameHtml, renderRankBadgeHtml } from './playerBadge';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Hold-Tab scoreboard: both teams with rank, galaxy/tag badges, points, goals, shots, saves, demos and ping. */
export class TabScoreboard {
  public visible = false;
  private el: HTMLElement;
  private structureKey = '';
  private statsKey = '';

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
    if (!v) {
      notifyGalaxyVisibility();
    } else {
      this.structureKey = '';
      this.statsKey = '';
    }
  }

  update(room: RoomStatePayload | null, clockText: string): void {
    if (!this.visible) return;
    if (!room || room.phase === 'lobby') {
      const key = 'none';
      if (key === this.structureKey) return;
      this.structureKey = key;
      this.statsKey = '';
      this.el.innerHTML = `<div class="tsb-empty">The scoreboard shows during matches.<br/>Start one from <strong>Play</strong> (vs bots) or <strong>Online</strong>.</div>`;
      notifyGalaxyVisibility();
      return;
    }

    const sortedTeam = (t: 0 | 1): PlayerInfo[] =>
      room.players.filter((p) => p.team === t).sort((a, b) => (b.score ?? 0) - (a.score ?? 0));
    const blue = sortedTeam(0);
    const orange = sortedTeam(1);
    const ordered = [...blue, ...orange];

    // Structural identity: only rebuild rows when roster, ordering, names, ranks, tags or galaxy status change.
    // Clock ticks and numeric stat changes patch in place so galaxy shaders & badge animations never reset!
    const nextStructure = JSON.stringify([
      room.yourId,
      blue.map((p) => [p.id, p.name, p.level ?? null, p.galaxyName ? 1 : 0, p.tags ?? []]),
      orange.map((p) => [p.id, p.name, p.level ?? null, p.galaxyName ? 1 : 0, p.tags ?? []]),
    ]);
    const nextStats = JSON.stringify([
      room.blueScore,
      room.orangeScore,
      clockText,
      ordered.map((p) => [p.id, p.score ?? 0, p.goals, p.shots ?? 0, p.saves ?? 0, p.demos, p.pingMs]),
    ]);

    if (nextStructure !== this.structureKey) {
      this.structureKey = nextStructure;
      this.statsKey = nextStats;
      const renderRows = (list: PlayerInfo[]) =>
        list
          .map(
            (p) => `<tr data-pid="${esc(p.id)}" class="${p.id === room.yourId ? 'you' : ''}">
              <td class="tsb-rank-cell">${renderRankBadgeHtml(p)}</td>
              <td class="tsb-name">${renderPlayerNameHtml(p.name, { galaxy: !!p.galaxyName, tags: p.tags })}</td>
              <td data-stat="score">${p.score ?? 0}</td>
              <td data-stat="goals">${p.goals}</td>
              <td data-stat="shots">${p.shots ?? 0}</td>
              <td data-stat="saves">${p.saves ?? 0}</td>
              <td data-stat="demos">${p.demos}</td>
              <td class="tsb-ping" data-stat="ping">${p.id.startsWith('bot-') ? '-' : p.pingMs}</td>
            </tr>`
          )
          .join('');
      const head = `<tr><th class="tsb-rank-col">Rank</th><th>Player</th><th>Score</th><th>Goals</th><th>Shots</th><th>Saves</th><th>Demos</th><th class="tsb-ping-col">Ping</th></tr>`;
      this.el.innerHTML = `
        <div class="tsb-top">
          <span class="tsb-score blue">${room.blueScore}</span>
          <span class="tsb-clock">${esc(clockText)}</span>
          <span class="tsb-score orange">${room.orangeScore}</span>
        </div>
        <table class="tsb-table blue"><thead>${head}</thead><tbody>${renderRows(blue)}</tbody></table>
        <table class="tsb-table orange"><thead>${head}</thead><tbody>${renderRows(orange)}</tbody></table>
        <div class="tsb-hint">Release <kbd>Tab</kbd> to close</div>`;
      syncGalaxyNames(this.el);
      return;
    }

    if (nextStats === this.statsKey) return;
    this.statsKey = nextStats;

    const blueEl = this.el.querySelector('.tsb-score.blue');
    if (blueEl) blueEl.textContent = String(room.blueScore);
    const orangeEl = this.el.querySelector('.tsb-score.orange');
    if (orangeEl) orangeEl.textContent = String(room.orangeScore);
    const clockEl = this.el.querySelector('.tsb-clock');
    if (clockEl) clockEl.textContent = clockText;

    const byId = new Map(ordered.map((p) => [p.id, p]));
    this.el.querySelectorAll<HTMLTableRowElement>('tr[data-pid]').forEach((tr) => {
      const p = byId.get(tr.dataset.pid ?? '');
      if (!p) return;
      const setStat = (key: string, val: string) => {
        const cell = tr.querySelector(`[data-stat="${key}"]`);
        if (cell && cell.textContent !== val) cell.textContent = val;
      };
      setStat('score', String(p.score ?? 0));
      setStat('goals', String(p.goals));
      setStat('shots', String(p.shots ?? 0));
      setStat('saves', String(p.saves ?? 0));
      setStat('demos', String(p.demos));
      setStat('ping', p.id.startsWith('bot-') ? '-' : String(p.pingMs));
    });
  }
}
