import type { CrateTier } from '../progress/rules';

/**
 * Nitro crate artwork: a nitrous canister drawn in SVG. Small = a squat steel can, medium = a
 * tall blue bottle with a valve, big = a red twin tank on a bracket, mega = a gold vault with
 * a wheel-lock door, every 50 levels.
 */

const TONES: Record<CrateTier, { a: string; b: string; c: string; band: string; ink: string }> = {
  can: { a: '#4a4f58', b: '#e3e6ea', c: '#9aa1ad', band: '#eeece7', ink: '#16181e' },
  bottle: { a: '#123a8c', b: '#8fb6ff', c: '#2f6fed', band: '#eeece7', ink: '#0f2f73' },
  tank: { a: '#5c0c12', b: '#ff8a8f', c: '#d8323c', band: '#16181e', ink: '#ffcf4d' },
  vault: { a: '#5a3a06', b: '#ffe7a3', c: '#e0a526', band: '#16181e', ink: '#ffcf4d' },
};

function grad(id: string, t: (typeof TONES)[CrateTier]): string {
  return `<linearGradient id="${id}" x1="0" x2="1" y1="0" y2="0">
    <stop offset="0" stop-color="${t.a}"/><stop offset="0.32" stop-color="${t.b}"/>
    <stop offset="0.58" stop-color="${t.c}"/><stop offset="1" stop-color="${t.a}"/></linearGradient>`;
}

const METAL = `<linearGradient id="nkc-metal" x1="0" x2="1"><stop offset="0" stop-color="#5a5f68"/><stop offset="0.4" stop-color="#f1f2f4"/><stop offset="1" stop-color="#6b707a"/></linearGradient>`;

/** One bottle at x (width w), body from y to 128 */
function bottle(x: number, w: number, y: number, fill: string, t: (typeof TONES)[CrateTier], mark: boolean): string {
  const cx = x + w / 2;
  const r = w / 2;
  const neckW = Math.max(8, w * 0.26);
  return `
    <path d="M${x} ${y + r} A${r} ${r * 0.9} 0 0 1 ${x + w} ${y + r} V${120} Q${x + w} 128 ${x + w - 8} 128 H${x + 8} Q${x} 128 ${x} 120 Z" fill="${fill}"/>
    <rect x="${x}" y="${y + r + 22}" width="${w}" height="${Math.max(16, w * 0.42)}" fill="${t.band}" opacity="0.94"/>
    ${mark ? `<path d="M${cx - 7} ${y + r + 22 + Math.max(16, w * 0.42) / 2 + 6} l3.2 -12 h3 l2.6 7 2.4 -7 h3 l-3.2 12 h-3 l-2.6 -7 -2.4 7z" fill="${t.ink}"/>` : ''}
    <rect x="${cx - neckW / 2}" y="${y - 8}" width="${neckW}" height="${12}" rx="2" fill="url(#nkc-metal)"/>
    <rect x="${cx - neckW / 2 - 4}" y="${y - 15}" width="${neckW + 8}" height="${8}" rx="3" fill="url(#nkc-metal)"/>
    <path d="M${x + 5} ${y + r + 4} V118" stroke="rgba(255,255,255,0.35)" stroke-width="2.4" stroke-linecap="round"/>`;
}

export function crateSvg(tier: CrateTier, cls = ''): string {
  const t = TONES[tier];
  const g = `nkc-${tier}`;
  let body = '';
  if (tier === 'can') {
    body = bottle(24, 52, 56, `url(#${g})`, t, true);
  } else if (tier === 'bottle') {
    body = `${bottle(32, 36, 34, `url(#${g})`, t, true)}
      <circle cx="62" cy="24" r="7" fill="none" stroke="url(#nkc-metal)" stroke-width="3"/>
      <path d="M55 24h-5" stroke="url(#nkc-metal)" stroke-width="3"/>`;
  } else if (tier === 'vault') {
    const spokes = [0, 60, 120]
      .map((a) => `<path d="M50 78 l${(Math.cos((a * Math.PI) / 180) * 17).toFixed(2)} ${(Math.sin((a * Math.PI) / 180) * 17).toFixed(2)} M50 78 l${(-Math.cos((a * Math.PI) / 180) * 17).toFixed(2)} ${(-Math.sin((a * Math.PI) / 180) * 17).toFixed(2)}" stroke="url(#nkc-metal)" stroke-width="3.4" stroke-linecap="round"/>`)
      .join('');
    body = `<rect x="8" y="30" width="84" height="98" rx="9" fill="url(#${g})"/>
      <rect x="8" y="30" width="84" height="98" rx="9" fill="none" stroke="#16181e" stroke-opacity="0.55" stroke-width="2"/>
      <rect x="4" y="44" width="6" height="16" rx="2" fill="url(#nkc-metal)"/><rect x="4" y="98" width="6" height="16" rx="2" fill="url(#nkc-metal)"/>
      <circle cx="50" cy="78" r="31" fill="#16181e" opacity="0.88"/>
      <circle cx="50" cy="78" r="27" fill="none" stroke="${t.c}" stroke-width="2.4"/>
      ${spokes}
      <circle cx="50" cy="78" r="7" fill="url(#nkc-metal)"/>
      <path d="M43 52 l3.2 -12 h3 l2.6 7 2.4 -7 h3 l-3.2 12 h-3 l-2.6 -7 -2.4 7z" transform="translate(0 -3)" fill="#16181e"/>
      <path d="M14 38 V120" stroke="rgba(255,255,255,0.4)" stroke-width="2.4" stroke-linecap="round"/>`;
  } else {
    body = `${bottle(12, 34, 40, `url(#${g})`, t, true)}${bottle(54, 34, 40, `url(#${g})`, t, true)}
      <path d="M29 25 V18 H71 V25" fill="none" stroke="url(#nkc-metal)" stroke-width="3.2" stroke-linejoin="round"/>
      <circle cx="50" cy="18" r="5.5" fill="url(#nkc-metal)"/>
      <rect x="8" y="98" width="84" height="6" rx="2" fill="#1b1d22" opacity="0.9"/>`;
  }
  return `<svg class="nk-crate ${cls}" viewBox="0 0 100 140" aria-hidden="true">
    <defs>${grad(g, t)}${METAL}</defs>
    <ellipse cx="50" cy="131" rx="38" ry="5" fill="rgba(0,0,0,0.38)"/>
    ${body}
  </svg>`;
}
