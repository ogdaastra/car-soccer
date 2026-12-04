import type { GoalExplosionKind } from '../cosmetics/catalog';

/**
 * Synthesized goal-explosion sounds (all original, built from oscillators and noise).
 * Each one plays into the given bus; the caller swaps buses so a new explosion fades the
 * previous one out instead of stacking on top of it.
 */

interface Kit {
  ctx: AudioContext;
  out: AudioNode;
  noise: AudioBuffer;
  t0: number;
}

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

function env(_k: Kit, g: GainNode, at: number, attack: number, peak: number, hold: number, release: number): void {
  const p = g.gain;
  p.setValueAtTime(0.0001, at);
  p.linearRampToValueAtTime(peak, at + attack);
  p.setValueAtTime(peak, at + attack + hold);
  p.exponentialRampToValueAtTime(0.0001, at + attack + hold + release);
}

function pan(k: Kit, x: number): AudioNode {
  if (typeof k.ctx.createStereoPanner !== 'function') return k.out;
  const p = k.ctx.createStereoPanner();
  p.pan.value = Math.max(-1, Math.min(1, x));
  p.connect(k.out);
  return p;
}

/** Filtered noise burst. */
function noiseHit(
  k: Kit,
  at: number,
  dur: number,
  type: BiquadFilterType,
  f0: number,
  f1: number,
  q: number,
  peak: number,
  attack = 0.005,
  dest: AudioNode = k.out
): void {
  const src = k.ctx.createBufferSource();
  src.buffer = k.noise;
  src.loop = true;
  const f = k.ctx.createBiquadFilter();
  f.type = type;
  f.Q.value = q;
  f.frequency.setValueAtTime(Math.max(20, f0), at);
  f.frequency.exponentialRampToValueAtTime(Math.max(20, f1), at + dur);
  const g = k.ctx.createGain();
  env(k, g, at, attack, peak, 0, Math.max(0.02, dur - attack));
  src.connect(f).connect(g).connect(dest);
  src.start(at, Math.random() * 1.5);
  src.stop(at + dur + 0.05);
}

/** Pitched tone with a frequency glide. */
function tone(
  k: Kit,
  at: number,
  dur: number,
  type: OscillatorType,
  f0: number,
  f1: number,
  peak: number,
  attack = 0.01,
  dest: AudioNode = k.out,
  lp = 0
): OscillatorNode {
  const o = k.ctx.createOscillator();
  o.type = type;
  o.frequency.setValueAtTime(f0, at);
  if (f1 !== f0) o.frequency.exponentialRampToValueAtTime(Math.max(1, f1), at + dur);
  const g = k.ctx.createGain();
  env(k, g, at, attack, peak, 0, Math.max(0.02, dur - attack));
  if (lp > 0) {
    const f = k.ctx.createBiquadFilter();
    f.type = 'lowpass';
    f.frequency.value = lp;
    o.connect(f).connect(g).connect(dest);
  } else {
    o.connect(g).connect(dest);
  }
  o.start(at);
  o.stop(at + dur + 0.05);
  return o;
}

/** Deep sub thump: the "weight" every explosion starts with. */
function boom(k: Kit, at: number, peak = 0.32, from = 120, to = 26, dur = 0.8): void {
  tone(k, at, dur, 'sine', from, to, peak, 0.004);
  noiseHit(k, at, 0.35, 'lowpass', 1800, 120, 0.7, peak * 0.55, 0.002);
}

function distortion(ctx: AudioContext, amount: number): WaveShaperNode {
  const ws = ctx.createWaveShaper();
  const n = 1024;
  const curve = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1)) * 2 - 1;
    curve[i] = ((1 + amount) * x) / (1 + amount * Math.abs(x));
  }
  ws.curve = curve;
  return ws;
}

/** A short echo send (feedback delay) for shimmer and big-room tails. */
function echo(k: Kit, time: number, feedback: number, wet: number): AudioNode {
  const input = k.ctx.createGain();
  const d = k.ctx.createDelay(1.5);
  d.delayTime.value = time;
  const fb = k.ctx.createGain();
  fb.gain.value = feedback;
  const w = k.ctx.createGain();
  w.gain.value = wet;
  const tilt = k.ctx.createBiquadFilter();
  tilt.type = 'lowpass';
  tilt.frequency.value = 4200;
  input.connect(k.out);
  input.connect(d);
  d.connect(tilt).connect(fb).connect(d);
  tilt.connect(w).connect(k.out);
  return input;
}

// ------------------------------------------------------------------------------------------------
// Existing explosions
// ------------------------------------------------------------------------------------------------
/** Standard Blast: a big rolling boom, a bright team-coloured chord and debris rattling down. */
function classic(k: Kit): void {
  const t = k.t0;
  const room = echo(k, 0.11, 0.3, 0.3);
  noiseHit(k, t, 0.09, 'highpass', 5000, 1800, 0.6, 0.35, 0.001);
  boom(k, t, 0.38, 120, 24, 1.1);
  noiseHit(k, t + 0.02, 1.6, 'lowpass', 900, 70, 0.6, 0.22, 0.03, room);
  [220, 277.18, 329.63, 440, 554.37].forEach((f, i) => tone(k, t + i * 0.03, 1.1, 'sawtooth', f, f * 0.98, 0.045, 0.01, room, 1800));
  for (let i = 0; i < 16; i++) noiseHit(k, t + 0.25 + Math.random() * 1.1, rnd(0.03, 0.08), 'bandpass', rnd(1500, 4500), rnd(600, 1500), 2, rnd(0.03, 0.07), 0.001, pan(k, rnd(-1, 1)));
}

/** Finale: a launch thump, rockets whistling up all round, then a barrage of crackling bursts. */
function fireworks(k: Kit): void {
  const t = k.t0;
  const room = echo(k, 0.17, 0.35, 0.35);
  boom(k, t, 0.3, 140, 30, 0.7);
  for (let i = 0; i < 9; i++) {
    const at = t + 0.08 + i * 0.11;
    const x = rnd(-0.9, 0.9);
    tone(k, at, 0.5, 'sine', rnd(450, 650), rnd(1800, 2800), 0.03, 0.02, pan(k, x));
    const pop = at + 0.52;
    boom(k, pop, 0.12, 180, 50, 0.4);
    noiseHit(k, pop, 0.35, 'bandpass', 2800, 500, 0.8, 0.2, 0.002, room);
    for (let c = 0; c < 12; c++) noiseHit(k, pop + 0.08 + c * rnd(0.025, 0.06), 0.04, 'highpass', 5200, 5200, 0.5, 0.05, 0.001, pan(k, x + rnd(-0.35, 0.35)));
  }
}

/** Shock Dome: a deep electric whomp, a humming force-field swell and crackling arcs. */
function dome(k: Kit): void {
  const t = k.t0;
  const room = echo(k, 0.09, 0.4, 0.3);
  boom(k, t, 0.36, 90, 22, 1.3);
  tone(k, t, 0.5, 'square', 1800, 90, 0.05, 0.002, room, 3000);
  tone(k, t, 2.0, 'sawtooth', 55, 110, 0.07, 0.25, room, 650);
  tone(k, t, 2.0, 'sawtooth', 55.6, 111, 0.06, 0.25, room, 650);
  tone(k, t + 0.1, 1.8, 'sine', 880, 1760, 0.02, 0.4, room);
  for (let i = 0; i < 28; i++) noiseHit(k, t + 0.08 + Math.random() * 1.7, rnd(0.03, 0.07), 'highpass', 3500, 6500, 1.2, rnd(0.05, 0.1), 0.001, pan(k, rnd(-1, 1)));
}

/** Party Cannon: a cannon pop, a party-horn squeal and a long rustle of confetti. */
function confetti(k: Kit): void {
  const t = k.t0;
  boom(k, t, 0.32, 170, 40, 0.5);
  noiseHit(k, t, 0.15, 'bandpass', 1800, 700, 1, 0.38, 0.001);
  tone(k, t + 0.12, 0.6, 'square', 520, 1250, 0.03, 0.02, pan(k, -0.4), 2200);
  tone(k, t + 0.2, 0.6, 'square', 640, 1500, 0.025, 0.02, pan(k, 0.4), 2200);
  noiseHit(k, t + 0.15, 2.6, 'highpass', 6500, 2800, 0.4, 0.08, 0.15);
  for (let i = 0; i < 22; i++) noiseHit(k, t + 0.3 + Math.random() * 2, 0.06, 'bandpass', rnd(3000, 7000), rnd(2000, 4000), 3, 0.03, 0.002, pan(k, rnd(-1, 1)));
}

/** Thunderclap: a blinding crack, a huge boom and thunder rolling round the stadium. */
function lightning(k: Kit): void {
  const t = k.t0;
  const room = echo(k, 0.21, 0.4, 0.35);
  noiseHit(k, t, 0.2, 'highpass', 4500, 1100, 0.6, 0.5, 0.001);
  boom(k, t + 0.02, 0.4, 90, 20, 1.5);
  noiseHit(k, t + 0.1, 3.4, 'lowpass', 420, 50, 0.5, 0.32, 0.12, room);
  noiseHit(k, t + 0.6, 0.14, 'highpass', 3500, 1500, 0.6, 0.22, 0.001, pan(k, 0.7));
  noiseHit(k, t + 1.1, 0.12, 'highpass', 3800, 1500, 0.6, 0.18, 0.001, pan(k, -0.7));
  boom(k, t + 1.12, 0.18, 80, 24, 1.0);
}

/** Shape Storm: a plasma blast and a flurry of chirping, bleeping shapes flying past. */
function shapes(k: Kit): void {
  const t = k.t0;
  const room = echo(k, 0.12, 0.35, 0.3);
  boom(k, t, 0.36, 140, 28, 1.0);
  tone(k, t, 0.7, 'sawtooth', 2400, 120, 0.06, 0.002, room, 4000);
  for (let i = 0; i < 18; i++) {
    const at = t + 0.05 + i * 0.07;
    tone(k, at, 0.22, i % 3 === 0 ? 'square' : i % 3 === 1 ? 'triangle' : 'sawtooth', rnd(900, 2000), rnd(120, 320), 0.04, 0.003, pan(k, rnd(-1, 1)), 3200);
  }
}

/** Singularity: everything is sucked in with a rising roar, a moment of silence, then it pops. */
function implode(k: Kit): void {
  const t = k.t0;
  const room = echo(k, 0.15, 0.4, 0.35);
  noiseHit(k, t, 0.6, 'lowpass', 180, 5000, 1.2, 0.24, 0.55);
  tone(k, t, 0.6, 'sine', 50, 420, 0.1, 0.55);
  tone(k, t, 0.6, 'sawtooth', 30, 240, 0.04, 0.55, k.out, 900);
  boom(k, t + 0.66, 0.42, 140, 20, 1.4);
  noiseHit(k, t + 0.66, 1.4, 'lowpass', 2400, 90, 0.7, 0.2, 0.002, room);
  tone(k, t + 0.66, 1.4, 'sine', 1200, 300, 0.03, 0.003, room);
}

// ------------------------------------------------------------------------------------------------
// New explosions
// ------------------------------------------------------------------------------------------------
/** Tidal Splash: a heavy body-slam into water, a towering crown of spray, droplets raining back down. */
function splash(k: Kit): void {
  const t = k.t0;
  const room = echo(k, 0.13, 0.35, 0.35);
  boom(k, t, 0.36, 95, 22, 1.2);
  // the slap of the water surface
  noiseHit(k, t, 0.22, 'bandpass', 1400, 500, 0.9, 0.38, 0.001, room);
  // the column of water rushing up, then the wave crashing down and across
  noiseHit(k, t + 0.04, 1.2, 'bandpass', 600, 2600, 0.7, 0.2, 0.2, room);
  noiseHit(k, t + 0.9, 2.2, 'lowpass', 2400, 250, 0.4, 0.26, 0.15, room);
  noiseHit(k, t + 1.1, 1.8, 'bandpass', 900, 300, 0.5, 0.12, 0.3, pan(k, -0.7));
  noiseHit(k, t + 1.25, 1.8, 'bandpass', 900, 300, 0.5, 0.12, 0.3, pan(k, 0.7));
  // bubbles gurgling under the surface
  for (let i = 0; i < 26; i++) {
    const at = t + 0.2 + Math.random() * 1.6;
    const f = rnd(300, 900);
    tone(k, at, rnd(0.05, 0.12), 'sine', f, f * rnd(1.8, 2.6), 0.035, 0.004, pan(k, rnd(-0.8, 0.8)));
  }
  // droplets pattering back down
  for (let i = 0; i < 60; i++) {
    const at = t + 1.0 + Math.pow(Math.random(), 0.7) * 2.6;
    const f = rnd(1400, 3600);
    tone(k, at, 0.07, 'sine', f, f * 0.55, rnd(0.01, 0.03), 0.002, pan(k, rnd(-1, 1)));
  }
  noiseHit(k, t + 1.0, 3.0, 'highpass', 7000, 4000, 0.3, 0.05, 0.4);
}

/** Twin Dragons: two dragons roar out of a fireworks blast, breathing fire as they circle. */
function dragons(k: Kit): void {
  const t = k.t0;
  const room = echo(k, 0.21, 0.32, 0.3);
  boom(k, t, 0.34, 110, 24, 1.0);
  noiseHit(k, t, 0.6, 'bandpass', 2200, 400, 0.6, 0.22, 0.002, room);
  const roar = (at: number, x: number, base: number) => {
    const dest = pan(k, x);
    const shaper = distortion(k.ctx, 8);
    const formant = k.ctx.createBiquadFilter();
    formant.type = 'bandpass';
    formant.frequency.setValueAtTime(500, at);
    formant.frequency.linearRampToValueAtTime(1100, at + 0.4);
    formant.frequency.linearRampToValueAtTime(380, at + 1.5);
    formant.Q.value = 2.2;
    const g = k.ctx.createGain();
    env(k, g, at, 0.12, 0.13, 0.6, 0.9);
    shaper.connect(formant).connect(g).connect(dest);
    g.connect(room);
    for (const det of [1, 1.013, 0.497]) {
      const o = k.ctx.createOscillator();
      o.type = 'sawtooth';
      o.frequency.setValueAtTime(base * det, at);
      o.frequency.linearRampToValueAtTime(base * 1.6 * det, at + 0.35);
      o.frequency.exponentialRampToValueAtTime(base * 0.7 * det, at + 1.6);
      // throaty growl
      const lfo = k.ctx.createOscillator();
      lfo.frequency.value = rnd(22, 30);
      const lg = k.ctx.createGain();
      lg.gain.value = base * 0.12;
      lfo.connect(lg).connect(o.frequency);
      o.connect(shaper);
      o.start(at);
      lfo.start(at);
      o.stop(at + 1.7);
      lfo.stop(at + 1.7);
    }
    // breath noise under the roar
    noiseHit(k, at, 1.5, 'bandpass', 900, 500, 0.8, 0.1, 0.1, dest);
  };
  roar(t + 0.35, -0.7, 95);
  roar(t + 1.25, 0.7, 120);
  // fire breath whooshes
  noiseHit(k, t + 0.9, 1.0, 'bandpass', 300, 1800, 0.6, 0.2, 0.15, pan(k, -0.4));
  noiseHit(k, t + 1.8, 1.0, 'bandpass', 300, 1800, 0.6, 0.2, 0.15, pan(k, 0.4));
  // wing beats
  for (let i = 0; i < 8; i++) noiseHit(k, t + 0.6 + i * 0.32, 0.18, 'lowpass', 500, 120, 0.7, 0.12, 0.04, pan(k, Math.sin(i) * 0.8));
  // firework crackle around them
  for (let i = 0; i < 40; i++) noiseHit(k, t + 0.2 + Math.random() * 2.8, 0.035, 'highpass', 5000, 5000, 0.5, 0.05, 0.001, pan(k, rnd(-1, 1)));
  // a final clash
  boom(k, t + 2.7, 0.24, 140, 30, 0.9);
}

/** Reaper's Harvest: the lights die, a bell tolls, a scythe swings through the stadium. */
function reaper(k: Kit): void {
  const t = k.t0;
  const room = echo(k, 0.33, 0.45, 0.42);
  boom(k, t, 0.36, 70, 18, 1.6);
  // dread drone
  for (const f of [36.7, 37.2, 55, 73.4]) tone(k, t, 4.2, 'sawtooth', f, f * 0.94, 0.045, 0.6, room, 380);
  // wind
  noiseHit(k, t, 4.0, 'bandpass', 400, 900, 3, 0.07, 1.0, room);
  // the bell: inharmonic partials, struck twice
  const bell = (at: number, base: number, peak: number) => {
    for (const [r, a] of [[1, 1], [2.01, 0.6], [2.42, 0.45], [3.0, 0.3], [4.18, 0.22], [5.43, 0.12]] as Array<[number, number]>) {
      tone(k, at, 3.4 / r + 0.6, 'sine', base * r, base * r, peak * a, 0.003, room);
    }
  };
  bell(t + 0.15, 110, 0.12);
  bell(t + 1.85, 98, 0.1);
  // ghostly choir "oooh" with vibrato
  for (const f of [220, 261.6, 329.6]) {
    const o = k.ctx.createOscillator();
    o.type = 'triangle';
    o.frequency.value = f;
    const vib = k.ctx.createOscillator();
    vib.frequency.value = 5.2;
    const vg = k.ctx.createGain();
    vg.gain.value = f * 0.012;
    vib.connect(vg).connect(o.frequency);
    const form = k.ctx.createBiquadFilter();
    form.type = 'bandpass';
    form.frequency.value = 700;
    form.Q.value = 3;
    const g = k.ctx.createGain();
    env(k, g, t + 0.8, 0.9, 0.03, 1.4, 1.4);
    o.connect(form).connect(g).connect(room);
    o.start(t + 0.8);
    vib.start(t + 0.8);
    o.stop(t + 4.6);
    vib.stop(t + 4.6);
  }
  // scythe swings: fast metallic swish left to right, then the slash
  noiseHit(k, t + 1.2, 0.5, 'bandpass', 1200, 7000, 4, 0.22, 0.2, pan(k, -0.8));
  noiseHit(k, t + 1.55, 0.5, 'bandpass', 7000, 1500, 4, 0.22, 0.02, pan(k, 0.8));
  tone(k, t + 1.6, 1.2, 'sine', 2600, 2400, 0.04, 0.002, room);
  boom(k, t + 1.6, 0.3, 100, 20, 1.3);
  // souls whispering away
  for (let i = 0; i < 6; i++) noiseHit(k, t + 2.0 + i * 0.3, 0.8, 'bandpass', rnd(1500, 3000), rnd(500, 900), 6, 0.04, 0.3, pan(k, rnd(-1, 1)));
}

/** Butterfly Bloom: roots crackle across the pitch, flowers burst open, a swarm of butterflies takes off. */
function butterflies(k: Kit): void {
  const t = k.t0;
  const shimmer = echo(k, 0.19, 0.48, 0.5);
  boom(k, t, 0.24, 100, 30, 0.8);
  noiseHit(k, t, 0.4, 'bandpass', 900, 2600, 0.6, 0.16, 0.002, shimmer);
  // roots creaking and cracking through the ground
  for (let i = 0; i < 34; i++) {
    const at = t + 0.05 + Math.pow(Math.random(), 0.8) * 1.6;
    noiseHit(k, at, rnd(0.02, 0.06), 'bandpass', rnd(250, 700), rnd(150, 400), 3, rnd(0.04, 0.09), 0.001, pan(k, rnd(-1, 1)));
  }
  tone(k, t + 0.1, 1.5, 'sawtooth', 70, 48, 0.03, 0.4, k.out, 240);
  // flowers opening: a rising pentatonic arpeggio of bells
  const scale = [523.25, 587.33, 659.25, 783.99, 880, 1046.5, 1174.66, 1318.5, 1568, 1760];
  for (let i = 0; i < 18; i++) {
    const f = scale[(i * 3 + (i >> 2)) % scale.length];
    const at = t + 0.55 + i * 0.07;
    const x = Math.sin(i * 1.7) * 0.8;
    tone(k, at, 1.2, 'sine', f, f, 0.05, 0.004, pan(k, x));
    tone(k, at, 0.6, 'triangle', f * 2, f * 2, 0.012, 0.004, shimmer);
  }
  // bloom pad
  for (const f of [261.6, 329.6, 392, 523.25]) tone(k, t + 0.6, 3.2, 'triangle', f, f, 0.03, 0.7, shimmer, 2200);
  // butterflies: hundreds of tiny wing flutters
  for (let i = 0; i < 70; i++) {
    const at = t + 1.0 + Math.random() * 2.4;
    noiseHit(k, at, 0.05, 'bandpass', rnd(2500, 6000), rnd(1500, 3000), 2, 0.025, 0.004, pan(k, rnd(-1, 1)));
  }
  // twinkles
  for (let i = 0; i < 24; i++) {
    const at = t + 1.2 + Math.random() * 2.6;
    const f = rnd(2400, 4200);
    tone(k, at, 0.3, 'sine', f, f * 1.02, 0.015, 0.002, shimmer);
  }
}

/** Ground Zero: a sharp crack, a huge sub-bass blast, then a long rolling rumble and roaring wind. */
function groundzero(k: Kit): void {
  const t = k.t0;
  const room = echo(k, 0.21, 0.42, 0.4);
  // the crack of the flash
  noiseHit(k, t, 0.12, 'highpass', 5200, 2200, 0.6, 0.4, 0.001, room);
  // the blast: two stacked sub booms with a distorted body
  boom(k, t, 0.42, 110, 18, 2.2);
  boom(k, t + 0.06, 0.3, 70, 16, 2.8);
  const dist = distortion(k.ctx, 6);
  const dg = k.ctx.createGain();
  dg.gain.value = 0.5;
  dist.connect(dg).connect(room);
  noiseHit(k, t + 0.01, 1.1, 'lowpass', 2600, 160, 0.8, 0.34, 0.004, dist);
  // the shock front sweeping past, left to right
  noiseHit(k, t + 0.18, 0.9, 'bandpass', 1800, 400, 0.8, 0.16, 0.05, pan(k, -0.8));
  noiseHit(k, t + 0.3, 0.9, 'bandpass', 1800, 400, 0.8, 0.16, 0.05, pan(k, 0.8));
  // long rolling thunder of the rising cloud
  for (let i = 0; i < 9; i++) {
    const at = t + 0.5 + i * rnd(0.32, 0.5);
    noiseHit(k, at, rnd(0.9, 1.5), 'lowpass', rnd(500, 900), 90, 0.6, 0.16 * (1 - i / 11), 0.12, pan(k, rnd(-0.6, 0.6)));
    tone(k, at, 1.2, 'sine', rnd(46, 60), 28, 0.1 * (1 - i / 11), 0.08);
  }
  // roaring updraft wind
  noiseHit(k, t + 0.6, 4.2, 'bandpass', 300, 1400, 0.5, 0.12, 1.2, room);
  // debris pattering back down
  for (let i = 0; i < 40; i++) {
    const at = t + 0.8 + Math.pow(Math.random(), 0.8) * 2.6;
    noiseHit(k, at, 0.05, 'bandpass', rnd(1800, 4200), rnd(900, 1800), 2, rnd(0.015, 0.045), 0.001, pan(k, rnd(-1, 1)));
  }
}

const KITS: Record<GoalExplosionKind, (k: Kit) => void> = {
  classic,
  fireworks,
  dome,
  confetti,
  lightning,
  shapes,
  implode,
  splash,
  dragons,
  reaper,
  butterflies,
  groundzero,
};

/** Play the explosion sound for `kind` into `bus`. */
export function playExplosionSfx(ctx: AudioContext, bus: AudioNode, noise: AudioBuffer, kind: GoalExplosionKind): void {
  const k: Kit = { ctx, out: bus, noise, t0: ctx.currentTime + 0.01 };
  (KITS[kind] ?? classic)(k);
}
