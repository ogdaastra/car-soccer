/**
 * Cosmetics catalog: every item is an original design for this game.
 * A loadout is one item id per slot; it's saved locally and (online) shared with other players.
 */
import { CAR_BODIES } from '../physics/constants';

export type CosmeticSlot =
  | 'boostTrail'
  | 'goalExplosion'
  | 'decal'
  | 'finish'
  | 'wheels'
  | 'topper'
  | 'engine'
  | 'goalHorn'
  | 'paint'
  | 'rimColor'
  | 'decalColor';

export interface CosmeticItem {
  id: string;
  name: string;
  /** Short flavour line shown in the Garage */
  blurb: string;
  /** Swatch colour(s) for the Garage tile (CSS colours) */
  swatch: string[];
  /** Only unlocked for certain players (e.g. 'beta' = signed in during the beta) */
  exclusive?: 'beta';
}

export interface SlotDef {
  id: CosmeticSlot;
  label: string;
  items: CosmeticItem[];
}

// ---------- Boost trails ----------
export interface BoostTrailStyle {
  /** Flame shader colours: nozzle core -> mid body -> tail tip (0..1 rgb) */
  core: [number, number, number];
  mid: [number, number, number];
  tail: [number, number, number];
  /** Use the car's team colour for mid/tail instead */
  teamTinted: boolean;
  /** Particle style emitted behind the car */
  particles: 'alpha' | 'embers' | 'smoke' | 'pixels' | 'rings' | 'ribbon' | 'sparks' | 'bubbles';
  /** Flame length multiplier */
  length: number;
  /** How many soft cloud puffs billow out (1 = normal, 3 = super poofy) */
  poof?: number;
  /** Cloud colour (0..1 rgb); defaults to a soft mix of mid/tail */
  cloud?: [number, number, number];
  /** A hand-built effect from boostFx.ts that replaces the generic particles and clouds */
  special?: SpecialBoostKind;
  /** Strength of bright shock-diamond bands in the flame (0..1) */
  diamonds?: number;
  /** Flame cone width multiplier */
  flameWidth?: number;
}

export type SpecialBoostKind = 'prototype' | 'hellfire' | 'frostbite' | 'storm' | 'starfall' | 'sakura' | 'prism';

export const BOOST_TRAILS: Record<string, BoostTrailStyle & CosmeticItem> = {
  cumulus: {
    id: 'cumulus', name: 'Cumulus', blurb: 'Huge fluffy white clouds billow out behind you.',
    swatch: ['#ffffff', '#e2e8f0', '#94a3b8'],
    core: [1, 1, 1], mid: [0.92, 0.95, 1], tail: [0.7, 0.75, 0.85], teamTinted: false, particles: 'sparks', length: 0.8,
    poof: 3.2, cloud: [0.94, 0.95, 0.98],
  },
  nebula: {
    id: 'nebula', name: 'Nebula Drift', blurb: 'Swirling violet and teal star-clouds full of glitter.',
    swatch: ['#a855f7', '#22d3ee', '#fde68a'],
    core: [1, 0.95, 1], mid: [0.7, 0.4, 1], tail: [0.15, 0.8, 0.9], teamTinted: false, particles: 'sparks', length: 0.9,
    poof: 2.8, cloud: [0.55, 0.35, 0.85],
  },
  sunburst: {
    id: 'sunburst', name: 'Sunburst', blurb: 'Rolling golden clouds with white-hot sparkles.',
    swatch: ['#fff7d6', '#facc15', '#b45309'],
    core: [1, 1, 0.92], mid: [1, 0.82, 0.3], tail: [0.95, 0.55, 0.1], teamTinted: false, particles: 'embers', length: 0.85,
    poof: 3.0, cloud: [1, 0.78, 0.35],
  },
  standard: {
    id: 'standard', name: 'Gold Rush', blurb: 'Ultra-fine shimmering 24k gold dust.',
    swatch: ['#fffbe6', '#ffd24c', '#e07b08'],
    core: [1.0, 0.99, 0.9], mid: [1.0, 0.82, 0.28], tail: [0.92, 0.52, 0.05], teamTinted: false, particles: 'alpha', length: 0.72,
  },
  afterburner: {
    id: 'afterburner', name: 'Afterburner', blurb: 'Fine white-hot to amber micro-ember jet.',
    swatch: ['#fff3c4', '#ff8a1e', '#c81e06'],
    core: [1, 0.98, 0.9], mid: [1, 0.55, 0.1], tail: [0.85, 0.12, 0.03], teamTinted: false, particles: 'embers', length: 0.92,
  },
  plasma: {
    id: 'plasma', name: 'Plasma Jet', blurb: 'Ultra-fine blue-white ion stream.',
    swatch: ['#ffffff', '#7dd3fc', '#1d4ed8'],
    core: [0.95, 0.98, 1], mid: [0.45, 0.8, 1], tail: [0.12, 0.25, 0.95], teamTinted: false, particles: 'sparks', length: 0.9,
  },
  ember: {
    id: 'ember', name: 'Coal Burner', blurb: 'Smoky flame that sheds fine glowing embers.',
    swatch: ['#ffd27a', '#f97316', '#3f3f46'],
    core: [1, 0.85, 0.5], mid: [0.95, 0.4, 0.05], tail: [0.35, 0.08, 0.02], teamTinted: false, particles: 'smoke', length: 0.85,
  },
  pixel: {
    id: 'pixel', name: '8-Bit Thrust', blurb: 'Crisp retro micro-pixels spill out the back.',
    swatch: ['#a7f3d0', '#22c55e', '#065f46'],
    core: [0.85, 1, 0.9], mid: [0.25, 0.9, 0.45], tail: [0.05, 0.45, 0.25], teamTinted: false, particles: 'pixels', length: 0.8,
  },
  ribbon: {
    id: 'ribbon', name: 'Light Ribbon', blurb: 'A sleek glowing streak in your team colour.',
    swatch: ['#ffffff', '#38bdf8', '#f97316'],
    core: [1, 1, 1], mid: [1, 1, 1], tail: [1, 1, 1], teamTinted: true, particles: 'ribbon', length: 0.95,
  },
  shockwave: {
    id: 'shockwave', name: 'Pulse Drive', blurb: 'Rings pulse out of the exhaust.',
    swatch: ['#f5d0fe', '#c026d3', '#4c1d95'],
    core: [1, 0.9, 1], mid: [0.85, 0.3, 0.95], tail: [0.35, 0.1, 0.6], teamTinted: false, particles: 'rings', length: 0.85,
  },
  toxic: {
    id: 'toxic', name: 'Fizz', blurb: 'Bubbly lime-green chemical burn.',
    swatch: ['#ecfccb', '#a3e635', '#3f6212'],
    core: [0.95, 1, 0.8], mid: [0.65, 0.95, 0.2], tail: [0.25, 0.4, 0.05], teamTinted: false, particles: 'bubbles', length: 0.85,
  },
  prototype: {
    id: 'prototype', name: 'Prototype', exclusive: 'beta',
    blurb: 'Beta exclusive. Experimental warp drive: double-helix plasma, hex warp gates, glitching holographic afterimages and lightning.',
    swatch: ['#ffffff', '#22d3ee', '#d946ef'],
    core: [1, 1, 1], mid: [0.2, 0.9, 1.0], tail: [0.85, 0.15, 0.95], teamTinted: false, particles: 'sparks', length: 1.35,
    special: 'prototype', diamonds: 0.7, flameWidth: 1.2,
  },
  hellfire: {
    id: 'hellfire', name: 'Hellfire', blurb: 'Roaring flame tongues, a river of fire, black smoke and swirling embers.',
    swatch: ['#fff1b0', '#ff5a00', '#1c1917'],
    core: [1, 0.95, 0.7], mid: [1, 0.45, 0.05], tail: [0.6, 0.05, 0.02], teamTinted: false, particles: 'embers', length: 1.25,
    special: 'hellfire', flameWidth: 1.6,
  },
  frostbite: {
    id: 'frostbite', name: 'Frostbite', blurb: 'Tumbling ice shards, snowflakes, frost mist and crystal halos.',
    swatch: ['#ffffff', '#a5e8ff', '#3b82f6'],
    core: [1, 1, 1], mid: [0.7, 0.92, 1.0], tail: [0.25, 0.55, 1.0], teamTinted: false, particles: 'sparks', length: 1.05,
    special: 'frostbite', diamonds: 0.5, flameWidth: 1.2,
  },
  storm: {
    id: 'storm', name: 'Storm Chaser', blurb: 'A trail of thunderclouds that rains and throws lightning at the pitch.',
    swatch: ['#e0e7ff', '#818cf8', '#1e293b'],
    core: [1, 1, 1], mid: [0.65, 0.75, 1.0], tail: [0.45, 0.3, 0.95], teamTinted: false, particles: 'sparks', length: 1.05,
    special: 'storm', diamonds: 0.3, flameWidth: 1.2,
  },
  starfall: {
    id: 'starfall', name: 'Starfall', blurb: 'A nebula ribbon full of twinkling stars and shooting stars.',
    swatch: ['#fff1c4', '#a78bfa', '#2dd4bf'],
    core: [1, 0.97, 1], mid: [0.75, 0.55, 1.0], tail: [0.25, 0.75, 0.95], teamTinted: false, particles: 'sparks', length: 1.05,
    special: 'starfall', diamonds: 0.25, flameWidth: 1.2,
  },
  sakura: {
    id: 'sakura', name: 'Sakura Storm', blurb: 'A whirlwind of cherry blossom petals and golden pollen.',
    swatch: ['#fff2f7', '#f9a8d4', '#db2777'],
    core: [1, 0.96, 0.98], mid: [1, 0.62, 0.8], tail: [0.95, 0.35, 0.62], teamTinted: false, particles: 'sparks', length: 0.95,
    special: 'sakura', flameWidth: 1.1,
  },
  prism: {
    id: 'prism', name: 'Prism', blurb: 'White light split into a rainbow: spectral ribbon, rainbow shards and dispersion fans.',
    swatch: ['#f472b6', '#facc15', '#38bdf8'],
    core: [1, 1, 1], mid: [0.85, 0.75, 1.0], tail: [0.35, 0.8, 1.0], teamTinted: false, particles: 'sparks', length: 1.1,
    special: 'prism', diamonds: 0.4, flameWidth: 1.2,
  },
  team: {
    id: 'team', name: 'Team Spirit', blurb: 'Fine golden-white core fading into your team colour.',
    swatch: ['#fff7ed', '#60a5fa', '#fb923c'],
    core: [1, 0.97, 0.9], mid: [1, 1, 1], tail: [1, 1, 1], teamTinted: true, particles: 'embers', length: 0.85,
  },
};

// ---------- Goal explosions ----------
export type GoalExplosionKind =
  | 'classic'
  | 'fireworks'
  | 'dome'
  | 'confetti'
  | 'lightning'
  | 'implode'
  | 'shapes'
  | 'splash'
  | 'dragons'
  | 'reaper'
  | 'butterflies'
  | 'groundzero';
export const GOAL_EXPLOSIONS: Record<string, CosmeticItem & { kind: GoalExplosionKind }> = {
  classic: { id: 'classic', kind: 'classic', name: 'Standard Blast', blurb: 'Team-coloured flash and sparks.', swatch: ['#fde68a', '#f97316'] },
  fireworks: { id: 'fireworks', kind: 'fireworks', name: 'Finale', blurb: 'Rockets burst into a fireworks show.', swatch: ['#f472b6', '#facc15', '#60a5fa'] },
  dome: { id: 'dome', kind: 'dome', name: 'Shock Dome', blurb: 'A crackling energy dome expands from the net.', swatch: ['#e0f2fe', '#38bdf8'] },
  confetti: { id: 'confetti', kind: 'confetti', name: 'Party Cannon', blurb: 'Confetti everywhere.', swatch: ['#f43f5e', '#22c55e', '#eab308'] },
  lightning: { id: 'lightning', kind: 'lightning', name: 'Thunderclap', blurb: 'Lightning bolts strike the goal.', swatch: ['#f8fafc', '#a78bfa'] },
  shapes: { id: 'shapes', kind: 'shapes', name: 'Shape Storm', blurb: 'A blue plasma blast that hurls glowing triangles, squares, circles and crosses everywhere.', swatch: ['#e0f2fe', '#38bdf8', '#1d4ed8'] },
  implode: { id: 'implode', kind: 'implode', name: 'Singularity', blurb: 'Everything collapses into a black hole, then pops.', swatch: ['#0f172a', '#7c3aed'] },
  splash: { id: 'splash', kind: 'splash', name: 'Tidal Splash', blurb: 'The net bursts into a towering wall of water that crashes across the whole pitch and rains down on the stadium.', swatch: ['#e0f7ff', '#22d3ee', '#0369a1'] },
  dragons: { id: 'dragons', kind: 'dragons', name: 'Twin Dragons', blurb: 'Two fire-breathing dragons tear out of a blast and duel around the stadium, raining fireworks and flame.', swatch: ['#fde68a', '#ef4444', '#7f1d1d'] },
  reaper: { id: 'reaper', kind: 'reaper', name: 'Reaper\'s Harvest', blurb: 'The lights die, a giant reaper rises over the goal and its scythe slashes the arena in two.', swatch: ['#a3e635', '#14532d', '#020617'] },
  butterflies: { id: 'butterflies', kind: 'butterflies', name: 'Butterfly Bloom', blurb: 'Glowing roots race across the pitch, flowers burst open everywhere and a huge swarm of butterflies takes off.', swatch: ['#fbcfe8', '#c084fc', '#22c55e'] },
  groundzero: { id: 'groundzero', kind: 'groundzero', name: 'Ground Zero', blurb: 'A blinding flash, a ground shock across the pitch and a towering white mushroom cloud that rolls up out of the net.', swatch: ['#ffffff', '#e2e8f0', '#94a3b8'] },
};

// ---------- Decals ----------
export type DecalPattern = 'none' | 'stripes' | 'flames' | 'number' | 'camo' | 'tiger' | 'checker' | 'circuit' | 'beta' | 'squall';
export const DECALS: Record<string, CosmeticItem & { pattern: DecalPattern }> = {
  none: { id: 'none', pattern: 'none', name: 'None', blurb: 'Clean paint.', swatch: ['#64748b'] },
  stripes: { id: 'stripes', pattern: 'stripes', name: 'Racing Stripes', blurb: 'Twin stripes nose to tail.', swatch: ['#f8fafc', '#1e293b'] },
  flames: { id: 'flames', pattern: 'flames', name: 'Hot Rod', blurb: 'Flames licking back from the nose.', swatch: ['#facc15', '#ef4444'] },
  number: { id: 'number', pattern: 'number', name: 'Race Number', blurb: 'A big number roundel on each side.', swatch: ['#ffffff', '#111827'] },
  camo: { id: 'camo', pattern: 'camo', name: 'Woodland', blurb: 'Splotchy camouflage.', swatch: ['#3f6212', '#78350f', '#1c1917'] },
  tiger: { id: 'tiger', pattern: 'tiger', name: 'Prowler', blurb: 'Jagged tiger stripes.', swatch: ['#f59e0b', '#111827'] },
  checker: { id: 'checker', pattern: 'checker', name: 'Finish Line', blurb: 'Checkered flag fade.', swatch: ['#ffffff', '#000000'] },
  circuit: { id: 'circuit', pattern: 'circuit', name: 'Circuitry', blurb: 'Glowing circuit traces.', swatch: ['#0ea5e9', '#0f172a'] },
  squall: { id: 'squall', pattern: 'squall', name: 'Squall Line', blurb: 'Clean and fast: an anodized bar along the shoulders that breaks up into the wind at the front, chrome pinlines and an off-centre roof bar. The anodizing shifts colour with the angle. Black by default; pick any colour with Decal 2nd Colour. Built around the Fennec.', swatch: ['#0d1117', '#d9dfe7', '#7c3aed'] },
  beta: { id: 'beta', pattern: 'beta', name: "Founder's Mark", blurb: 'Beta exclusive. A living galaxy infects your paint: deep space, spiral arms and glowing veins spreading from gold Founder chevrons.', swatch: ['#fde047', '#7c3aed', '#05030f'], exclusive: 'beta' },
};

// ---------- Paint finishes ----------
export type FinishKind = 'gloss' | 'matte' | 'pearl' | 'chrome' | 'carbon' | 'shift' | 'glow' | 'satin';
export const FINISHES: Record<string, CosmeticItem & { kind: FinishKind }> = {
  gloss: { id: 'gloss', kind: 'gloss', name: 'Clear Coat', blurb: 'Deep glossy metallic.', swatch: ['#3b82f6', '#dbeafe'] },
  matte: { id: 'matte', kind: 'matte', name: 'Matte', blurb: 'Flat, no reflections.', swatch: ['#334155'] },
  satin: { id: 'satin', kind: 'satin', name: 'Satin', blurb: 'Soft low-sheen.', swatch: ['#475569', '#94a3b8'] },
  pearl: { id: 'pearl', kind: 'pearl', name: 'Pearlescent', blurb: 'Iridescent sheen at glancing angles.', swatch: ['#f5f3ff', '#c4b5fd', '#a5f3fc'] },
  chrome: { id: 'chrome', kind: 'chrome', name: 'Mirror Chrome', blurb: 'Tinted liquid metal.', swatch: ['#e2e8f0', '#64748b'] },
  carbon: { id: 'carbon', kind: 'carbon', name: 'Carbon Weave', blurb: 'Woven carbon fibre under clear coat.', swatch: ['#1f2937', '#4b5563'] },
  shift: { id: 'shift', kind: 'shift', name: 'Colour Shift', blurb: 'Changes hue as you turn.', swatch: ['#22d3ee', '#a855f7', '#f43f5e'] },
  glow: { id: 'glow', kind: 'glow', name: 'Neon Edge', blurb: 'Glowing edges in your accent colour.', swatch: ['#0f172a', '#22d3ee'] },
};

// ---------- Wheels ----------
export type WheelStyle =
  | 'star5'
  | 'split'
  | 'mesh'
  | 'turbine'
  | 'dish'
  | 'tri'
  | 'neon'
  | 'offroad'
  | 'deepdish'
  | 'honeycomb'
  | 'gear'
  | 'blade';
export const WHEELS: Record<string, CosmeticItem & { style: WheelStyle }> = {
  stock: { id: 'stock', style: 'star5', name: 'Stock', blurb: "The car's own wheels (Diecis on Octane, Cristianos on Dominus, Goldstones on Fennec, Five Star on the rest).", swatch: ['#fde68a', '#cbd5e1'] },
  star5: { id: 'star5', style: 'star5', name: 'Five Star', blurb: 'Classic five-spoke alloy.', swatch: ['#cbd5e1'] },
  split: { id: 'split', style: 'split', name: 'Split Ten', blurb: 'Five pairs of slim twin spokes.', swatch: ['#e2e8f0', '#475569'] },
  mesh: { id: 'mesh', style: 'mesh', name: 'Lattice', blurb: 'Fine cross-spoke mesh.', swatch: ['#e5e7eb', '#9ca3af'] },
  turbine: { id: 'turbine', style: 'turbine', name: 'Turbofan', blurb: 'Curved fan blades.', swatch: ['#fbbf24', '#78350f'] },
  dish: { id: 'dish', style: 'dish', name: 'Moon Disc', blurb: 'Smooth solid disc with vents.', swatch: ['#f8fafc'] },
  tri: { id: 'tri', style: 'tri', name: 'Tri-Blade', blurb: 'Three chunky blades.', swatch: ['#ef4444', '#111827'] },
  neon: { id: 'neon', style: 'neon', name: 'Neon Rim', blurb: 'Glowing ring around the tyre.', swatch: ['#22d3ee', '#0f172a'] },
  offroad: { id: 'offroad', style: 'offroad', name: 'Mud Plugger', blurb: 'Fat knobbly tyres, steel rims.', swatch: ['#57534e', '#a8a29e'] },
  deepdish: { id: 'deepdish', style: 'deepdish', name: 'Deep Dish', blurb: 'Wide polished lip, eight slim spokes.', swatch: ['#f1f5f9', '#94a3b8'] },
  honeycomb: { id: 'honeycomb', style: 'honeycomb', name: 'Honeycomb', blurb: 'Hexagonal cut-outs.', swatch: ['#facc15', '#1f2937'] },
  gear: { id: 'gear', style: 'gear', name: 'Cogwheel', blurb: 'Machined gear teeth around the face.', swatch: ['#a1a1aa', '#3f3f46'] },
  blade: { id: 'blade', style: 'blade', name: 'Razor', blurb: 'Twelve thin swept blades.', swatch: ['#c4b5fd', '#312e81'] },
};

// ---------- Rim colours ----------
export interface RimColorDef extends CosmeticItem {
  /** null = the rim style's own colour; 'team' = your team colour */
  hex: number | null | 'team';
  metalness: number;
  roughness: number;
}
const rim = (id: string, name: string, hex: number | null | 'team', swatch: string, metalness = 0.85, roughness = 0.22, blurb = ''): RimColorDef => ({
  id,
  name,
  hex,
  metalness,
  roughness,
  swatch: [swatch],
  blurb: blurb || `${name} rims.`,
});
export const RIM_COLORS: Record<string, RimColorDef> = {
  stock: rim('stock', 'Stock', null, '#cbd5e1', 0.85, 0.22, "The wheel's own colour."),
  team: rim('team', 'Team Colour', 'team', '#38bdf8', 0.7, 0.25, 'Blue or orange to match your team.'),
  silver: rim('silver', 'Silver', 0xd4d9e0, '#d4d9e0'),
  chrome: rim('chrome', 'Chrome', 0xf8fafc, '#f8fafc', 1.0, 0.05, 'Mirror-polished.'),
  gunmetal: rim('gunmetal', 'Gunmetal', 0x3f4650, '#3f4650', 0.8, 0.3),
  black: rim('black', 'Satin Black', 0x15171c, '#15171c', 0.5, 0.45),
  white: rim('white', 'White', 0xf1f5f9, '#f1f5f9', 0.2, 0.35),
  gold: rim('gold', 'Gold', 0xe5b33a, '#e5b33a', 1.0, 0.18),
  bronze: rim('bronze', 'Bronze', 0xa8662f, '#a8662f', 0.95, 0.28),
  red: rim('red', 'Red', 0xdc2626, '#dc2626', 0.6, 0.3),
  orange: rim('orange', 'Orange', 0xf97316, '#f97316', 0.6, 0.3),
  yellow: rim('yellow', 'Yellow', 0xfacc15, '#facc15', 0.6, 0.3),
  lime: rim('lime', 'Lime', 0x84cc16, '#84cc16', 0.6, 0.3),
  green: rim('green', 'Racing Green', 0x166534, '#166534', 0.7, 0.3),
  cyan: rim('cyan', 'Cyan', 0x06b6d4, '#06b6d4', 0.6, 0.3),
  blue: rim('blue', 'Blue', 0x2563eb, '#2563eb', 0.6, 0.3),
  purple: rim('purple', 'Purple', 0x7c3aed, '#7c3aed', 0.6, 0.3),
  pink: rim('pink', 'Pink', 0xec4899, '#ec4899', 0.6, 0.3),
};

// ---------- Toppers / antennas ----------
export type TopperKind = 'none' | 'antennaFlag' | 'antennaBall' | 'goldNugget' | 'cone' | 'halo' | 'crown' | 'shark' | 'propeller';
export const TOPPERS: Record<string, CosmeticItem & { kind: TopperKind }> = {
  none: { id: 'none', kind: 'none', name: 'None', blurb: 'Nothing on top.', swatch: ['#64748b'] },
  antennaFlag: { id: 'antennaFlag', kind: 'antennaFlag', name: 'Team Pennant', blurb: 'Whip antenna with a team flag.', swatch: ['#38bdf8', '#f97316'] },
  antennaBall: { id: 'antennaBall', kind: 'antennaBall', name: 'Bobble Ball', blurb: 'Antenna with a bouncy ball on top.', swatch: ['#facc15'] },
  goldNugget: { id: 'goldNugget', kind: 'goldNugget', name: 'Gold Nugget', blurb: 'A lumpy solid-gold nugget flying on your antenna.', swatch: ['#fde68a', '#b45309'] },
  cone: { id: 'cone', kind: 'cone', name: 'Traffic Cone', blurb: 'Safety first.', swatch: ['#f97316', '#ffffff'] },
  halo: { id: 'halo', kind: 'halo', name: 'Halo', blurb: 'A floating golden ring.', swatch: ['#fde047'] },
  crown: { id: 'crown', kind: 'crown', name: 'Crown', blurb: 'For the MVP.', swatch: ['#facc15', '#b45309'] },
  shark: { id: 'shark', kind: 'shark', name: 'Shark Fin', blurb: 'Circling the pitch.', swatch: ['#64748b', '#cbd5e1'] },
  propeller: { id: 'propeller', kind: 'propeller', name: 'Beanie Prop', blurb: 'Spins faster the faster you go.', swatch: ['#ef4444', '#3b82f6', '#facc15'] },
};

// ---------- Engine sounds ----------
export type EngineVoice = 'v8' | 'electric' | 'turbo' | 'buzz' | 'jet' | 'silent';
export const ENGINES: Record<string, CosmeticItem & { voice: EngineVoice }> = {
  v8: { id: 'v8', voice: 'v8', name: 'Muscle', blurb: 'Deep rumbling growl.', swatch: ['#7f1d1d'] },
  turbo: { id: 'turbo', voice: 'turbo', name: 'Turbo Four', blurb: 'Raspy with a turbo whistle.', swatch: ['#1d4ed8'] },
  electric: { id: 'electric', voice: 'electric', name: 'Volt', blurb: 'Futuristic electric whine.', swatch: ['#22d3ee'] },
  buzz: { id: 'buzz', voice: 'buzz', name: 'Kart', blurb: 'Buzzy little two-stroke.', swatch: ['#facc15'] },
  jet: { id: 'jet', voice: 'jet', name: 'Jet Turbine', blurb: 'Spooling turbine roar.', swatch: ['#94a3b8'] },
  silent: { id: 'silent', voice: 'silent', name: 'Stealth', blurb: 'No engine sound.', swatch: ['#0f172a'] },
};

// ---------- Goal horns ----------
export type HornVoice = 'stadium' | 'airhorn' | 'synth' | 'bell' | 'choir' | 'retro' | 'duck' | 'custom';
/** Goal songs. All are original compositions except "Fluffing a Duck" (Kevin MacLeod, CC BY 4.0). */
export const GOAL_HORNS: Record<string, CosmeticItem & { voice: HornVoice }> = {
  stadium: { id: 'stadium', voice: 'stadium', name: 'Victory Lap', blurb: 'Stadium rock anthem: power chords and big drums.', swatch: ['#f97316'] },
  airhorn: { id: 'airhorn', voice: 'airhorn', name: 'Party Starter', blurb: 'Four-on-the-floor dance drop with air-horn stabs.', swatch: ['#ef4444'] },
  synth: { id: 'synth', voice: 'synth', name: 'Neon Nights', blurb: 'Synthwave arpeggios over a driving beat.', swatch: ['#a855f7'] },
  bell: { id: 'bell', voice: 'bell', name: 'Chime Time', blurb: 'Bright bell melody with a bouncy groove.', swatch: ['#facc15'] },
  choir: { id: 'choir', voice: 'choir', name: 'Glory', blurb: 'Orchestral brass swell with timpani rolls.', swatch: ['#f8fafc'] },
  retro: { id: 'retro', voice: 'retro', name: '8-Bit Champion', blurb: 'Chiptune victory tune.', swatch: ['#22c55e'] },
  duck: { id: 'duck', voice: 'duck', name: 'Fluffing a Duck', blurb: 'Kevin MacLeod (incompetech.com), CC BY 4.0.', swatch: ['#fde68a', '#a3e635'] },
  custom: { id: 'custom', voice: 'custom', name: 'Your Own Horn (device)', blurb: 'The section you cut from a song, saved on this device only. Only you hear it.', swatch: ['#94a3b8', '#f8fafc'] },
};

// ---------- Decal secondary colour ----------
export interface DecalColorDef extends CosmeticItem {
  /** null = the decal's own second colour; 'team' = your team colour; 'trim' = your paint's trim */
  hex: number | null | 'team' | 'trim';
}
const dcol = (id: string, name: string, hex: number | null | 'team' | 'trim', swatch: string, blurb = ''): DecalColorDef => ({
  id,
  name,
  hex,
  swatch: [swatch],
  blurb: blurb || `${name} as the decal's second colour.`,
});
/** Recolours the second colour of the equipped decal (stripes' outline, flames' tips, tiger stripes...). */
export const DECAL_COLORS: Record<string, DecalColorDef> = {
  auto: dcol('auto', 'Decal Default', null, '#94a3b8', "The decal's own second colour."),
  trim: dcol('trim', 'Paint Trim', 'trim', '#0c1b33', "Matches your paint's dark trim."),
  team: dcol('team', 'Team Colour', 'team', '#38bdf8', 'Blue or orange to match your team.'),
  white: dcol('white', 'White', 0xf8fafc, '#f8fafc'),
  black: dcol('black', 'Black', 0x0b0f17, '#0b0f17'),
  silver: dcol('silver', 'Silver', 0xb8c0cc, '#b8c0cc'),
  gold: dcol('gold', 'Gold', 0xe5b33a, '#e5b33a'),
  red: dcol('red', 'Red', 0xdc2626, '#dc2626'),
  orange: dcol('orange', 'Orange', 0xf97316, '#f97316'),
  yellow: dcol('yellow', 'Yellow', 0xfacc15, '#facc15'),
  lime: dcol('lime', 'Lime', 0x84cc16, '#84cc16'),
  green: dcol('green', 'Green', 0x16a34a, '#16a34a'),
  teal: dcol('teal', 'Teal', 0x14b8a6, '#14b8a6'),
  cyan: dcol('cyan', 'Cyan', 0x06b6d4, '#06b6d4'),
  blue: dcol('blue', 'Blue', 0x2563eb, '#2563eb'),
  purple: dcol('purple', 'Purple', 0x7c3aed, '#7c3aed'),
  pink: dcol('pink', 'Pink', 0xec4899, '#ec4899'),
  crimson: dcol('crimson', 'Crimson', 0x9f1239, '#9f1239'),
  brown: dcol('brown', 'Brown', 0x7c4a1e, '#7c4a1e'),
};

// ---------- Paint ----------
export interface PaintColour {
  primary: number;
  secondary: number;
  accent: number;
}
const paint = (id: string, name: string, primary: number, secondary: number, accent: number, blurb: string): CosmeticItem & PaintColour => ({
  id, name, blurb, primary, secondary, accent,
  swatch: ['#' + primary.toString(16).padStart(6, '0'), '#' + accent.toString(16).padStart(6, '0')],
});
/** Body colour in Free Play / training; in team matches the body stays in team colour and this becomes the trim. */
export const PAINTS: Record<string, CosmeticItem & PaintColour> = {
  cobalt: paint('cobalt', 'Cobalt', 0x0b7be6, 0x0c1b33, 0x38bdf8, 'Classic deep blue.'),
  crimson: paint('crimson', 'Crimson', 0xc81e3a, 0x1f0a10, 0xfb7185, 'Bold racing red.'),
  sunset: paint('sunset', 'Sunset', 0xea580c, 0x1c120d, 0xfbbf24, 'Burnt orange.'),
  lemon: paint('lemon', 'Lemon', 0xf5d90a, 0x1d1a05, 0xfff7a8, 'Bright yellow.'),
  lime: paint('lime', 'Lime', 0x65d00f, 0x0f1d05, 0xd9f99d, 'Zesty green.'),
  emerald: paint('emerald', 'Emerald', 0x059669, 0x071f17, 0x34d399, 'Rich jewel green.'),
  teal: paint('teal', 'Teal', 0x0d9488, 0x06201e, 0x5eead4, 'Blue-green.'),
  sky: paint('sky', 'Sky', 0x38bdf8, 0x0b2233, 0xe0f2fe, 'Light summer blue.'),
  royal: paint('royal', 'Royal Purple', 0x6d28d9, 0x150a2b, 0xc4b5fd, 'Deep violet.'),
  pink: paint('pink', 'Hot Pink', 0xec4899, 0x2a0a1a, 0xfbcfe8, 'Loud and proud.'),
  burgundy: paint('burgundy', 'Burgundy', 0x7f1d3a, 0x1a060c, 0xf9a8d4, 'Dark wine red.'),
  bronze: paint('bronze', 'Bronze', 0xa16207, 0x1c1305, 0xfcd34d, 'Warm metallic brown.'),
  sand: paint('sand', 'Sand', 0xd6c09a, 0x2a2418, 0xfff3d6, 'Desert beige.'),
  white: paint('white', 'Pearl White', 0xe8edf3, 0x1e293b, 0x38bdf8, 'Clean white.'),
  silver: paint('silver', 'Silver', 0x9aa4b2, 0x1e2530, 0xe2e8f0, 'Cool grey metal.'),
  graphite: paint('graphite', 'Graphite', 0x374151, 0x0b0f17, 0xf97316, 'Dark grey with orange trim.'),
  black: paint('black', 'Midnight Black', 0x111318, 0x05060a, 0xa3e635, 'Stealthy black.'),
  gold: paint('gold', 'Gold', 0xd4a017, 0x2a1d04, 0xfff1a8, 'Solid gold. Concept.'),
  forest: paint('forest', 'Forest', 0x166534, 0x07160d, 0xbbf7d0, 'Dark woodland green.'),
};

export const SLOTS: SlotDef[] = [
  { id: 'boostTrail', label: 'Boost', items: Object.values(BOOST_TRAILS) },
  { id: 'goalExplosion', label: 'Goal Explosion', items: Object.values(GOAL_EXPLOSIONS) },
  { id: 'decal', label: 'Decal', items: Object.values(DECALS) },
  { id: 'decalColor', label: 'Decal 2nd Colour', items: Object.values(DECAL_COLORS) },
  { id: 'finish', label: 'Paint Finish', items: Object.values(FINISHES) },
  { id: 'wheels', label: 'Wheels', items: Object.values(WHEELS) },
  { id: 'rimColor', label: 'Rim Colour', items: Object.values(RIM_COLORS) },
  { id: 'topper', label: 'Topper', items: Object.values(TOPPERS) },
  { id: 'engine', label: 'Engine Audio', items: Object.values(ENGINES) },
  { id: 'goalHorn', label: 'Goal Horn', items: Object.values(GOAL_HORNS) },
  { id: 'paint', label: 'Paint', items: Object.values(PAINTS) },
];

export type Loadout = Record<CosmeticSlot, string>;

export const DEFAULT_LOADOUT: Loadout = {
  boostTrail: 'standard',
  goalExplosion: 'classic',
  decal: 'none',
  finish: 'gloss',
  wheels: 'stock',
  topper: 'none',
  engine: 'v8',
  goalHorn: 'stadium',
  paint: 'cobalt',
  rimColor: 'stock',
  // appended last so older online loadout strings still decode slot by slot
  decalColor: 'auto',
};

const SLOT_TABLES: Record<CosmeticSlot, Record<string, unknown>> = {
  boostTrail: BOOST_TRAILS,
  goalExplosion: GOAL_EXPLOSIONS,
  decal: DECALS,
  finish: FINISHES,
  wheels: WHEELS,
  topper: TOPPERS,
  engine: ENGINES,
  goalHorn: GOAL_HORNS,
  paint: PAINTS,
  rimColor: RIM_COLORS,
  decalColor: DECAL_COLORS,
};

/** Look up any item by slot + id */
export function findItem(slot: CosmeticSlot, id: string): CosmeticItem | undefined {
  return (SLOT_TABLES[slot] as Record<string, CosmeticItem>)[id];
}

/** Swap any exclusive items the player hasn't unlocked back to the defaults. */
export function enforceUnlocks(l: Loadout, hasBeta: boolean): Loadout {
  const out = { ...l };
  for (const slot of Object.keys(DEFAULT_LOADOUT) as CosmeticSlot[]) {
    const item = findItem(slot, out[slot]);
    if (item?.exclusive === 'beta' && !hasBeta) out[slot] = DEFAULT_LOADOUT[slot];
  }
  return out;
}

/** Returns a loadout where every slot holds a known item id (unknown/missing -> default). */
export function sanitizeLoadout(raw: unknown): Loadout {
  const out: Loadout = { ...DEFAULT_LOADOUT };
  if (!raw || typeof raw !== 'object') return out;
  const r = raw as Record<string, unknown>;
  for (const slot of Object.keys(DEFAULT_LOADOUT) as CosmeticSlot[]) {
    const v = r[slot];
    if (typeof v === 'string' && Object.prototype.hasOwnProperty.call(SLOT_TABLES[slot], v)) out[slot] = v;
    // gallery horn clips: "clip:<id>"
    else if (slot === 'goalHorn' && typeof v === 'string' && /^clip:[a-z0-9]{6,16}$/.test(v)) out[slot] = v;
  }
  return out;
}

const LOADOUT_KEY = 'rl_physics_lab_loadout_v1';

export function loadLoadout(): Loadout {
  try {
    const raw = window.localStorage.getItem(LOADOUT_KEY);
    return sanitizeLoadout(raw ? JSON.parse(raw) : null);
  } catch {
    return { ...DEFAULT_LOADOUT };
  }
}

export function saveLoadout(l: Loadout): void {
  try {
    window.localStorage.setItem(LOADOUT_KEY, JSON.stringify(l));
  } catch {
    /* storage blocked: loadout just won't persist */
  }
}

/** Compact wire form for online play: 8 slot ids joined, e.g. "plasma|fireworks|...". */
export function encodeLoadout(l: Loadout): string {
  return (Object.keys(DEFAULT_LOADOUT) as CosmeticSlot[]).map((s) => l[s]).join('|');
}

export function decodeLoadout(s: unknown): Loadout {
  if (typeof s !== 'string') return { ...DEFAULT_LOADOUT };
  const parts = s.split('|');
  const obj: Record<string, string> = {};
  (Object.keys(DEFAULT_LOADOUT) as CosmeticSlot[]).forEach((slot, i) => {
    obj[slot] = parts[i] ?? '';
  });
  return sanitizeLoadout(obj);
}

export const TEAM_RGB: Record<0 | 1, [number, number, number]> = {
  0: [0.22, 0.55, 1.0],
  1: [1.0, 0.5, 0.12],
};

// ---------- Cars (bodies) ----------
/**
 * Car bodies as reward items. A body isn't part of the cosmetic loadout (it changes the hitbox,
 * so it lives in the practice settings and the online profile), but Dominus and Fennec are earned
 * from crates like any other part. "car" is the reward slot for them.
 */
export type RewardSlot = CosmeticSlot | 'car';

export interface CarItem extends CosmeticItem {
  bodyIndex: number;
}

const CAR_SWATCHES: Record<string, string[]> = {
  octane: ['#0b7be6', '#0c1b33'],
  dominus: ['#ff4b3e', '#1a0a0a', '#ffb224'],
  plank: ['#64748b', '#0f172a'],
  breakout: ['#22c55e', '#052e16'],
  hybrid: ['#a855f7', '#1e1b4b'],
  merc: ['#94a3b8', '#1f2937'],
  fennec: ['#ff4b3e', '#1a0a0a', '#e5e7eb'],
};

export const CARS: Record<string, CarItem> = Object.fromEntries(
  CAR_BODIES.map((b) => {
    const id = b.name.toLowerCase();
    return [id, { id, name: b.name, blurb: b.tagline, swatch: CAR_SWATCHES[id] ?? ['#475569'], bodyIndex: b.id }];
  })
);

export function carIdForBody(bodyIndex: number): string {
  return Object.values(CARS).find((c) => c.bodyIndex === bodyIndex)?.id ?? 'octane';
}

/** Every slot that has reward items: the car body first, then the cosmetic slots. */
export const REWARD_SLOTS: Array<{ id: RewardSlot; label: string; items: CosmeticItem[] }> = [
  { id: 'car', label: 'Car', items: Object.values(CARS) },
  ...SLOTS,
];

/** findItem, plus car bodies */
export function findRewardItem(slot: RewardSlot, id: string): CosmeticItem | undefined {
  return slot === 'car' ? CARS[id] : findItem(slot, id);
}
