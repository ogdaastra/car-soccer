import { PLAYER_TAGS, PlayerTagId, sanitizeTagList } from '../account/tags';

function esc(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
}

/** Colour tier matching Nitrokick's 7 rarity colours as a player's level climbs. */
export function rankTierClass(level: number): string {
  if (level >= 250) return 'is-tier-6';
  if (level >= 100) return 'is-tier-5';
  if (level >= 50) return 'is-tier-4';
  if (level >= 30) return 'is-tier-3';
  if (level >= 15) return 'is-tier-2';
  if (level >= 5) return 'is-tier-1';
  return 'is-tier-0';
}

/** Rank badge shown on scoreboards: BOT for bots, or the player's level badge. */
export function renderRankBadgeHtml(player: { id: string; level?: number }): string {
  if (player.id.startsWith('bot-')) {
    return '<span class="tsb-rank is-bot" title="AI Bot">BOT</span>';
  }
  if (typeof player.level === 'number' && Number.isFinite(player.level)) {
    const lv = Math.max(0, Math.round(player.level));
    return `<span class="tsb-rank ${rankTierClass(lv)}" title="Level ${lv}">LV ${lv}</span>`;
  }
  return '<span class="tsb-rank is-unknown" title="Rank unavailable">—</span>';
}

/** Styled animated badge for DEV, BETA, or CONTRIBUTOR. */
export function renderTagBadgeHtml(tag: PlayerTagId, compact = false): string {
  const meta = PLAYER_TAGS[tag];
  return `<span class="nk-tag nk-tag-${tag}${compact ? ' is-compact' : ''}" title="${esc(meta.title)}"><span class="nk-tag-text">${esc(meta.label)}</span></span>`;
}

/** Player name (plain or rippling galaxy shader) followed by any enabled tag badges. */
export function renderPlayerNameHtml(
  name: string,
  opts?: { galaxy?: boolean; tags?: readonly PlayerTagId[]; compactTags?: boolean }
): string {
  const safeName = esc(name);
  const nameHtml = opts?.galaxy
    ? `<span class="nk-galaxy-name" data-galaxy-name="${safeName}"><span class="nk-galaxy-fallback">${safeName}</span><canvas class="nk-galaxy-canvas" aria-hidden="true"></canvas></span>`
    : `<span class="nk-player-name">${safeName}</span>`;
  const tags = sanitizeTagList(opts?.tags);
  if (!tags.length) return nameHtml;
  const tagsHtml = tags.map((t) => renderTagBadgeHtml(t, opts?.compactTags)).join('');
  return `<span class="nk-name-with-tags">${nameHtml}<span class="nk-tag-list">${tagsHtml}</span></span>`;
}
