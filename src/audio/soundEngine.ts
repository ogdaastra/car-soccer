import { EngineVoice, HornVoice } from '../cosmetics/catalog';
import { loadCustomHorn } from './customHorn';
import { fetchClipBytes } from './hornGallery';
import { playExplosionSfx } from './explosionSfx';
import type { GoalExplosionKind } from '../cosmetics/catalog';

// Synthesized Web Audio cues (ball hit thud, jump/dodge pop, supersonic boom, boost thruster, pad pickup, goal fanfare, countdown, demo boom)
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private boostGain: GainNode | null = null;
  private boostActive = false;
  public enabled = true;

  private ensureCtx(): AudioContext | null {
    if (!this.enabled) return null;
    // Ground Zero: every other sound is cut while the ears ring
    if (this.deafened) return null;
    if (!this.ctx && typeof AudioContext !== 'undefined') {
      this.ctx = new AudioContext();
    }
    if (this.ctx && this.ctx.state === 'suspended') {
      this.ctx.resume().catch(() => {});
    }
    return this.ctx;
  }

  private ensureBoostLoop(ctx: AudioContext): void {
    if (this.boostGain) return;
    const bufferSize = ctx.sampleRate * 2;
    const buffer = ctx.createBuffer(1, bufferSize, ctx.sampleRate);
    const data = buffer.getChannelData(0);
    let last = 0;
    for (let i = 0; i < bufferSize; i++) {
      const white = Math.random() * 2 - 1;
      last = (last + 0.08 * white) / 1.08;
      data[i] = last * 2.8;
    }

    const noise = ctx.createBufferSource();
    noise.buffer = buffer;
    noise.loop = true;

    const filter = ctx.createBiquadFilter();
    filter.type = 'bandpass';
    filter.frequency.value = 520;
    filter.Q.value = 0.85;

    const gain = ctx.createGain();
    gain.gain.value = 0.0001;

    noise.connect(filter).connect(gain).connect(ctx.destination);
    noise.start();
    this.boostGain = gain;
  }

  setBoosting(boosting: boolean): void {
    if (!this.enabled) boosting = false;
    if (boosting === this.boostActive) return;
    this.boostActive = boosting;

    if (!this.ctx && !boosting) return;
    const ctx = boosting ? this.ensureCtx() : this.ctx;
    if (!ctx) return;
    this.ensureBoostLoop(ctx);
    if (!this.boostGain) return;

    const now = ctx.currentTime;
    this.boostGain.gain.cancelScheduledValues(now);
    this.boostGain.gain.setTargetAtTime(boosting ? 0.095 : 0.0001, now, boosting ? 0.03 : 0.05);
  }

  private lastBallHitAt = 0;

  // Modest, measured ball touch: a short felt "thock" (band-passed noise click in the
  // 0.9–2 kHz range so it reads on laptop speakers) over a soft pitched body thump.
  // Volume scales gently with impact and distance; rapid repeats are ducked.
  playBallHit(intensity01: number, distance01 = 0): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const i = Math.max(0, Math.min(1, intensity01));
    const since = now - this.lastBallHitAt;
    this.lastBallHitAt = now;
    const duck = since < 0.09 ? 0.45 : 1;
    const dist = 1 - Math.max(0, Math.min(1, distance01)) * 0.7;
    const level = (0.045 + i * 0.11) * duck * dist;

    const out = ctx.createGain();
    out.gain.value = level;
    const tone = ctx.createBiquadFilter();
    tone.type = 'lowpass';
    tone.frequency.value = 2600 + i * 2400;
    out.connect(tone).connect(ctx.destination);

    // Click / contact transient
    const click = ctx.createBufferSource();
    click.buffer = this.getNoise(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.frequency.value = 950 + i * 900;
    bp.Q.value = 1.3;
    const cg = ctx.createGain();
    cg.gain.setValueAtTime(0.0001, now);
    cg.gain.linearRampToValueAtTime(0.9, now + 0.002);
    cg.gain.exponentialRampToValueAtTime(0.001, now + 0.035 + i * 0.02);
    click.connect(bp).connect(cg).connect(out);
    click.start(now, Math.random() * 1.5);
    click.stop(now + 0.07);

    // Body: a short rounded thump an octave above the laptop-speaker cutoff
    const osc = ctx.createOscillator();
    osc.type = 'sine';
    const f0 = 210 + i * 70;
    osc.frequency.setValueAtTime(f0, now);
    osc.frequency.exponentialRampToValueAtTime(f0 * 0.55, now + 0.09);
    const og = ctx.createGain();
    og.gain.setValueAtTime(0.0001, now);
    og.gain.linearRampToValueAtTime(0.75, now + 0.004);
    og.gain.exponentialRampToValueAtTime(0.001, now + 0.11 + i * 0.05);
    osc.connect(og).connect(out);
    osc.start(now);
    osc.stop(now + 0.18);
  }

  playJump(isSecond: boolean): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isSecond ? 245 : 168, now);
    osc.frequency.exponentialRampToValueAtTime(isSecond ? 450 : 285, now + 0.08);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  playSupersonicBoom(): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(140, now);
    osc.frequency.exponentialRampToValueAtTime(42, now + 0.22);
    gain.gain.setValueAtTime(0.14, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.24);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.25);
  }

  playCountdown(isGo: boolean): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const freqs = isGo ? [523.25, 659.25, 783.99] : [440];
    for (const f of freqs) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isGo ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, now);
      gain.gain.setValueAtTime(isGo ? 0.09 : 0.11, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (isGo ? 0.34 : 0.16));
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + (isGo ? 0.36 : 0.18));
    }
  }

  playDemoBoom(): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(128, now);
    osc.frequency.exponentialRampToValueAtTime(24, now + 0.38);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.44);
  }

  playGoal(): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const sub = ctx.createOscillator();
    const subGain = ctx.createGain();
    sub.type = 'sine';
    sub.frequency.setValueAtTime(115, now);
    sub.frequency.exponentialRampToValueAtTime(28, now + 0.55);
    subGain.gain.setValueAtTime(0.22, now);
    subGain.gain.exponentialRampToValueAtTime(0.001, now + 0.6);
    sub.connect(subGain).connect(ctx.destination);
    sub.start(now);
    sub.stop(now + 0.62);

    [220, 277.18, 329.63, 440].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      const filter = ctx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.value = 1400;
      osc.frequency.setValueAtTime(freq, now + idx * 0.035);
      gain.gain.setValueAtTime(0.055, now + idx * 0.035);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.78);
      osc.connect(filter).connect(gain).connect(ctx.destination);
      osc.start(now + idx * 0.035);
      osc.stop(now + 0.8);
    });
  }

  // ------------------------------------------------------------------------------------------
  // Engine audio (selectable voice), tyre squeal, crowd reactions & goal horns — all synthesized.
  // ------------------------------------------------------------------------------------------
  private engineVoice: EngineVoice = 'v8';
  private engineNodes: {
    main: OscillatorNode;
    sub: OscillatorNode;
    /** Combustion-pulse worklet voice (used instead of main/sub when available) */
    pulse: AudioWorkletNode | null;
    oscStarted: boolean;
    shaper: WaveShaperNode;
    filter: BiquadFilterNode;
    gain: GainNode;
    intake: AudioBufferSourceNode;
    intakeFilter: BiquadFilterNode;
    intakeGain: GainNode;
    whine: OscillatorNode | null;
    whineGain: GainNode | null;
  } | null = null;
  private roadGain: GainNode | null = null;
  private windGain: GainNode | null = null;
  private windFilter: BiquadFilterNode | null = null;
  private rpm = 900;
  private gear = 1;
  private lastThrottle = 0;
  private lastPopAt = 0;
  private squealGain: GainNode | null = null;
  private squealFilter: BiquadFilterNode | null = null;
  private crowdBed: GainNode | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  public engineVolume = 1;

  private getNoise(ctx: AudioContext): AudioBuffer {
    if (this.noiseBuffer) return this.noiseBuffer;
    const len = ctx.sampleRate * 2;
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = buf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.noiseBuffer = buf;
    return buf;
  }

  private loopNoise(ctx: AudioContext): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = this.getNoise(ctx);
    src.loop = true;
    return src;
  }

  setEngineVoice(voice: EngineVoice): void {
    if (voice === this.engineVoice && this.engineNodes) return;
    this.engineVoice = voice;
    this.teardownEngine();
  }

  private teardownEngine(): void {
    const n = this.engineNodes;
    if (!n || !this.ctx) {
      this.engineNodes = null;
      return;
    }
    const now = this.ctx.currentTime;
    n.gain.gain.setTargetAtTime(0.0001, now, 0.02);
    n.intakeGain.gain.setTargetAtTime(0.0001, now, 0.02);
    if (n.oscStarted) {
      n.main.stop(now + 0.1);
      n.sub.stop(now + 0.1);
    }
    for (const node of [n.intake, n.whine]) node?.stop(now + 0.1);
    if (n.pulse) {
      const p = n.pulse;
      window.setTimeout(() => p.disconnect(), 200);
    }
    this.engineNodes = null;
  }

  /** Per-voice character: cylinders (firing pulses per rev), redline, filter brightness, drive. */
  private voiceSpec() {
    switch (this.engineVoice) {
      case 'turbo': return { pulsesPerRev: 2, idle: 950, redline: 7800, bright: 1.25, drive: 3.2, mainWave: 'sawtooth' as OscillatorType, subWave: 'square' as OscillatorType };
      case 'buzz': return { pulsesPerRev: 1, idle: 1800, redline: 11000, bright: 1.6, drive: 4.5, mainWave: 'square' as OscillatorType, subWave: 'sawtooth' as OscillatorType };
      case 'jet': return { pulsesPerRev: 3, idle: 2500, redline: 9500, bright: 1.0, drive: 1.5, mainWave: 'triangle' as OscillatorType, subWave: 'sine' as OscillatorType };
      case 'electric': return { pulsesPerRev: 6, idle: 0, redline: 14000, bright: 1.4, drive: 1.1, mainWave: 'sine' as OscillatorType, subWave: 'triangle' as OscillatorType };
      case 'v8':
      default: return { pulsesPerRev: 4, idle: 800, redline: 7000, bright: 0.9, drive: 2.6, mainWave: 'sawtooth' as OscillatorType, subWave: 'square' as OscillatorType };
    }
  }

  private buildEngine(ctx: AudioContext): void {
    const spec = this.voiceSpec();
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    gain.connect(ctx.destination);
    const filter = ctx.createBiquadFilter();
    filter.type = 'lowpass';
    filter.Q.value = 1.4;
    const shaper = ctx.createWaveShaper();
    const curve = new Float32Array(2048);
    for (let i = 0; i < curve.length; i++) {
      const x = (i / (curve.length - 1)) * 2 - 1;
      curve[i] = Math.tanh(x * spec.drive) / Math.tanh(spec.drive);
    }
    shaper.curve = curve;
    shaper.oversample = '2x';
    const main = ctx.createOscillator();
    main.type = spec.mainWave;
    const sub = ctx.createOscillator();
    sub.type = spec.subWave;
    const subGain = ctx.createGain();
    subGain.gain.value = 0.55;
    // Prefer the combustion-pulse worklet for piston engines; oscillators are the fallback
    let pulse: AudioWorkletNode | null = null;
    const pulseCfg = this.pulseConfig();
    if (pulseCfg && this.workletState === 'ready') {
      try {
        pulse = new AudioWorkletNode(ctx, 'engine-pulse', { processorOptions: pulseCfg, outputChannelCount: [1] });
        const pre = ctx.createGain();
        pre.gain.value = pulseCfg.level;
        pulse.connect(pre).connect(filter);
        filter.connect(gain);
      } catch {
        pulse = null;
      }
    } else if (pulseCfg && this.workletState === 'none') {
      this.loadWorklet(ctx);
    }
    if (!pulse) {
      main.connect(shaper);
      sub.connect(subGain).connect(shaper);
      shaper.connect(filter).connect(gain);
    }
    // Intake / exhaust breath: noise band-passed around the firing frequency
    const intake = this.loopNoise(ctx);
    const intakeFilter = ctx.createBiquadFilter();
    intakeFilter.type = 'bandpass';
    intakeFilter.Q.value = 2.2;
    const intakeGain = ctx.createGain();
    intakeGain.gain.value = 0.0001;
    intake.connect(intakeFilter).connect(intakeGain).connect(ctx.destination);
    let whine: OscillatorNode | null = null;
    let whineGain: GainNode | null = null;
    if (this.engineVoice === 'turbo' || this.engineVoice === 'electric' || this.engineVoice === 'jet') {
      whine = ctx.createOscillator();
      whine.type = 'sine';
      whineGain = ctx.createGain();
      whineGain.gain.value = 0;
      whine.connect(whineGain).connect(ctx.destination);
      whine.start();
    }
    if (!pulse) {
      main.start();
      sub.start();
    }
    intake.start();
    this.engineNodes = { main, sub, pulse, oscStarted: !pulse, shaper, filter, gain, intake, intakeFilter, intakeGain, whine, whineGain };
  }

  private workletState: 'none' | 'loading' | 'ready' | 'failed' = 'none';

  private loadWorklet(ctx: AudioContext): void {
    if (!ctx.audioWorklet) {
      this.workletState = 'failed';
      return;
    }
    this.workletState = 'loading';
    ctx.audioWorklet
      .addModule(`${import.meta.env.BASE_URL}audio/engine-worklet.js`)
      .then(() => {
        this.workletState = 'ready';
        this.teardownEngine(); // rebuild with the pulse voice on the next frame
      })
      .catch(() => {
        this.workletState = 'failed';
      });
  }

  /** Cylinders + exhaust/intake resonances per engine voice (null = no piston engine). */
  private pulseConfig(): { cylinders: number; formants: number[]; q: number[]; gains: number[]; seed: number; level: number } | null {
    switch (this.engineVoice) {
      case 'v8': return { cylinders: 8, formants: [70, 190, 520, 1400], q: [3, 3.5, 3, 2], gains: [1.0, 0.7, 0.35, 0.12], seed: 8, level: 4.0 };
      case 'turbo': return { cylinders: 4, formants: [110, 330, 900, 2200], q: [3, 3, 2.5, 2], gains: [0.8, 0.7, 0.45, 0.18], seed: 4, level: 3.6 };
      case 'buzz': return { cylinders: 2, formants: [180, 520, 1600], q: [4, 3, 2], gains: [0.8, 0.6, 0.35], seed: 2, level: 3.6 };
      default: return null;
    }
  }

  private ensureRoadWind(ctx: AudioContext): void {
    if (this.roadGain) return;
    // Tyre roar on the surface: low rumble
    const road = this.loopNoise(ctx);
    const roadF = ctx.createBiquadFilter();
    roadF.type = 'lowpass';
    roadF.frequency.value = 320;
    const roadG = ctx.createGain();
    roadG.gain.value = 0.0001;
    road.connect(roadF).connect(roadG).connect(ctx.destination);
    road.start();
    // Wind rush at speed
    const wind = this.loopNoise(ctx);
    const windF = ctx.createBiquadFilter();
    windF.type = 'bandpass';
    windF.frequency.value = 900;
    windF.Q.value = 0.5;
    const windG = ctx.createGain();
    windG.gain.value = 0.0001;
    wind.connect(windF).connect(windG).connect(ctx.destination);
    wind.start();
    this.roadGain = roadG;
    this.windGain = windG;
    this.windFilter = windF;
  }

  /** Gear for a given ground speed (UU/s); the car tops out around 2300 UU/s. */
  private static gearFor(speed: number): { gear: number; lo: number; hi: number } {
    const shifts = [0, 520, 950, 1380, 1820, 2400];
    for (let g = 1; g < shifts.length; g++) {
      if (speed < shifts[g] || g === shifts.length - 1) return { gear: g, lo: shifts[g - 1], hi: shifts[g] };
    }
    return { gear: 5, lo: 1820, hi: 2400 };
  }

  /** Call every frame with the local car's state. */
  updateEngine(speedUU: number, throttle: number, active: boolean, onGround = true, dt = 1 / 60): void {
    let ctx = this.ctx;
    const silent = !this.enabled || !active;
    if (ctx && this.roadGain && this.windGain) {
      const now = ctx.currentTime;
      const s = Math.min(Math.abs(speedUU) / 2300, 1);
      this.roadGain.gain.setTargetAtTime(silent || !onGround ? 0.0001 : 0.002 + 0.05 * s * s, now, 0.08);
      this.windGain.gain.setTargetAtTime(silent ? 0.0001 : 0.03 * s * s * s, now, 0.12);
      this.windFilter?.frequency.setTargetAtTime(600 + s * 1400, now, 0.1);
    }
    if (silent || this.engineVoice === 'silent') {
      if (this.engineNodes && ctx) {
        this.engineNodes.gain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.08);
        this.engineNodes.intakeGain.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.08);
      }
      if (silent) return;
    }
    // Create/resume the audio context ourselves (it used to wait for another sound to create it)
    const live = this.ensureCtx();
    if (!live || live.state !== 'running') return; // still waiting for a user gesture to unlock audio
    ctx = live;
    this.ensureRoadWind(ctx);
    if (this.engineVoice === 'silent') return;
    if (!this.engineNodes) this.buildEngine(ctx);
    const n = this.engineNodes;
    if (!n) return;
    const spec = this.voiceSpec();
    const now = ctx.currentTime;
    const speed = Math.abs(speedUU);
    const load = Math.min(Math.abs(throttle), 1);

    // ---- RPM model ----
    let targetRpm: number;
    if (this.engineVoice === 'electric') {
      targetRpm = (speed / 2300) * spec.redline; // direct drive: pitch follows speed
    } else if (!onGround) {
      // Wheels in the air: engine free-revs with the throttle
      targetRpm = spec.idle + load * (spec.redline - spec.idle) * 0.9;
    } else {
      const g = SoundEngine.gearFor(speed);
      if (g.gear !== this.gear) {
        // Gear change: brief dip / flare like a real shift
        this.rpm *= g.gear > this.gear ? 0.68 : 1.25;
        this.gear = g.gear;
      }
      const frac = Math.min(1, Math.max(0, (speed - g.lo) / (g.hi - g.lo)));
      const low = g.gear === 1 ? spec.idle : spec.redline * 0.55;
      targetRpm = low + frac * (spec.redline * 0.97 - low) + load * 350;
    }
    // Engine inertia: rpm rises faster than it falls
    const rate = targetRpm > this.rpm ? 9 : 5;
    this.rpm += (targetRpm - this.rpm) * Math.min(1, rate * dt);
    // Rev limiter bounce near the redline
    let rpm = this.rpm;
    if (rpm > spec.redline * 0.985 && load > 0.5) rpm *= 0.97 + 0.03 * Math.sin(now * 60);

    const firing = Math.max(18, (rpm / 60) * spec.pulsesPerRev);
    if (n.pulse) {
      n.pulse.parameters.get('rpm')?.setTargetAtTime(rpm, now, 0.02);
      n.pulse.parameters.get('load')?.setTargetAtTime(load, now, 0.05);
    } else {
      n.main.frequency.setTargetAtTime(firing, now, 0.015);
      n.sub.frequency.setTargetAtTime(firing * 0.5, now, 0.015);
    }
    const cutoff = n.pulse ? 900 + firing * 4 + load * 3200 : (250 + firing * 3.2 + load * 1800) * spec.bright;
    n.filter.frequency.setTargetAtTime(cutoff, now, 0.03);
    n.intakeFilter.frequency.setTargetAtTime(firing * 2, now, 0.03);
    n.intakeGain.gain.setTargetAtTime(0.004 + load * 0.02, now, 0.05);
    const rpmNorm = rpm / spec.redline;
    const vol = (0.02 + 0.035 * rpmNorm + 0.03 * load) * this.engineVolume;
    n.gain.gain.setTargetAtTime(vol, now, 0.04);
    if (n.whine && n.whineGain) {
      const whineF = this.engineVoice === 'electric' ? 300 + rpmNorm * 3200 : 1200 + rpmNorm * 4200;
      n.whine.frequency.setTargetAtTime(whineF, now, 0.05);
      n.whineGain.gain.setTargetAtTime((this.engineVoice === 'electric' ? 0.02 : 0.012) * (0.3 + load) * rpmNorm, now, 0.06);
    }

    // Lift-off: turbo blow-off hiss, or exhaust pops on combustion engines
    const lifted = this.lastThrottle > 0.6 && load < 0.15 && rpmNorm > 0.55;
    if (lifted && now - this.lastPopAt > 0.6) {
      this.lastPopAt = now;
      if (this.engineVoice === 'turbo') this.burst(ctx, 0.22, 0.05, 'highpass', 2500);
      else if (this.engineVoice === 'v8' || this.engineVoice === 'buzz') {
        for (let i = 0; i < 3; i++) window.setTimeout(() => this.burst(ctx, 0.05, 0.08, 'lowpass', 900), 60 + i * 90 + Math.random() * 40);
      }
    }
    this.lastThrottle = load;
  }

  private burst(ctx: AudioContext, dur: number, peak: number, type: BiquadFilterType, freq: number): void {
    const now = ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.getNoise(ctx);
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = ctx.createGain();
    g.gain.setValueAtTime(peak, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(f).connect(g).connect(ctx.destination);
    src.start(now, Math.random());
    src.stop(now + dur + 0.02);
  }

  /** Suspension thump when the car lands (impact speed in UU/s). */
  playLand(impactSpeed: number): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const k = Math.min(1, impactSpeed / 1200);
    const now = ctx.currentTime;
    const o = ctx.createOscillator();
    o.type = 'sine';
    o.frequency.setValueAtTime(90, now);
    o.frequency.exponentialRampToValueAtTime(38, now + 0.12);
    const g = ctx.createGain();
    g.gain.setValueAtTime(0.05 + 0.2 * k, now);
    g.gain.exponentialRampToValueAtTime(0.0001, now + 0.16);
    o.connect(g).connect(ctx.destination);
    o.start(now);
    o.stop(now + 0.2);
    this.burst(ctx, 0.08, 0.02 + 0.06 * k, 'lowpass', 600);
  }

  /** 0..1 squeal intensity (powersliding at speed). */
  setTireSqueal(intensity: number): void {
    if (!this.enabled) intensity = 0;
    const ctx = intensity > 0 ? this.ensureCtx() : this.ctx;
    if (!ctx) return;
    if (!this.squealGain) {
      const src = this.loopNoise(ctx);
      const bp = ctx.createBiquadFilter();
      bp.type = 'bandpass';
      bp.frequency.value = 2300;
      bp.Q.value = 9;
      const g = ctx.createGain();
      g.gain.value = 0.0001;
      src.connect(bp).connect(g).connect(ctx.destination);
      src.start();
      this.squealGain = g;
      this.squealFilter = bp;
    }
    const now = ctx.currentTime;
    this.squealGain.gain.setTargetAtTime(Math.max(0.0001, intensity * 0.06), now, 0.05);
    this.squealFilter?.frequency.setTargetAtTime(2000 + intensity * 900 + Math.random() * 200, now, 0.03);
  }

  /** Low crowd murmur that sits under everything once audio is unlocked. */
  private ensureCrowdBed(ctx: AudioContext): void {
    if (this.crowdBed) return;
    const src = this.loopNoise(ctx);
    const lp = ctx.createBiquadFilter();
    lp.type = 'bandpass';
    lp.frequency.value = 700;
    lp.Q.value = 0.6;
    const g = ctx.createGain();
    g.gain.value = 0.006;
    src.connect(lp).connect(g).connect(ctx.destination);
    src.start();
    this.crowdBed = g;
  }

  /** Crowd reaction swell: 'cheer' (goal), 'ooh' (near miss / big save), 'gasp' (demo / huge hit). */
  playCrowd(kind: 'cheer' | 'ooh' | 'gasp', intensity = 1): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    this.ensureCrowdBed(ctx);
    const now = ctx.currentTime;
    const src = this.loopNoise(ctx);
    const bp = ctx.createBiquadFilter();
    bp.type = 'bandpass';
    bp.Q.value = kind === 'cheer' ? 0.5 : 1.1;
    const g = ctx.createGain();
    const peak = (kind === 'cheer' ? 0.16 : kind === 'ooh' ? 0.09 : 0.08) * intensity;
    const dur = kind === 'cheer' ? 3.2 : kind === 'ooh' ? 1.3 : 0.9;
    bp.frequency.setValueAtTime(kind === 'ooh' ? 420 : 900, now);
    if (kind === 'ooh') bp.frequency.linearRampToValueAtTime(320, now + dur);
    if (kind === 'gasp') bp.frequency.linearRampToValueAtTime(1400, now + 0.25);
    g.gain.setValueAtTime(0.0001, now);
    g.gain.exponentialRampToValueAtTime(peak, now + (kind === 'gasp' ? 0.06 : 0.25));
    g.gain.exponentialRampToValueAtTime(0.0001, now + dur);
    src.connect(bp).connect(g).connect(ctx.destination);
    src.start(now);
    src.stop(now + dur + 0.05);
  }

  // ------------------------------------------------------------------------------------------
  // Goal songs: a tiny step sequencer plays short original compositions (drums, bass, chords, lead).
  // "duck" plays a clip of Kevin MacLeod's "Fluffing a Duck" (CC BY 4.0, credited in THIRD_PARTY_LICENSES).
  // ------------------------------------------------------------------------------------------
  private songBus: GainNode | null = null;
  private duckBuffer: AudioBuffer | null = null;
  private duckLoading: Promise<AudioBuffer | null> | null = null;

  private nextSongGain = 0.9;

  /**
   * Run a horn call very quietly and briefly (an epic save's nod to your goal horn). It doesn't
   * cut off a full-volume song that's already playing.
   */
  playFaint(play: () => void, volume = 0.1, seconds = 3.2): void {
    const ctx = this.ensureCtx();
    if (!ctx || (this.songBus && this.songBus.gain.value > 0.5)) return;
    this.nextSongGain = volume;
    play();
    this.nextSongGain = 0.9;
    const bus = this.songBus;
    if (!bus) return;
    bus.gain.setValueAtTime(volume, ctx.currentTime + Math.max(0, seconds - 1.2));
    bus.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + seconds);
    window.setTimeout(() => {
      if (this.songBus === bus) this.songBus = null;
      bus.disconnect();
    }, seconds * 1000 + 300);
  }

  private freshSongBus(ctx: AudioContext): GainNode {
    if (this.songBus) {
      const old = this.songBus;
      old.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.05);
      window.setTimeout(() => old.disconnect(), 400);
    }
    const bus = ctx.createGain();
    bus.gain.value = this.nextSongGain;
    bus.connect(ctx.destination);
    this.songBus = bus;
    return bus;
  }

  private loadDuck(ctx: AudioContext): Promise<AudioBuffer | null> {
    if (this.duckBuffer) return Promise.resolve(this.duckBuffer);
    if (!this.duckLoading) {
      const url = `${import.meta.env.BASE_URL}audio/goal-fluffing-a-duck.mp3`;
      this.duckLoading = fetch(url)
        .then((r) => (r.ok ? r.arrayBuffer() : Promise.reject(new Error(String(r.status)))))
        .then((ab) => ctx.decodeAudioData(ab))
        .then((buf) => (this.duckBuffer = buf))
        .catch(() => null);
    }
    return this.duckLoading;
  }

  /** Audio context for the horn editor (created on demand after a user gesture). */
  getContext(): AudioContext | null {
    return this.ensureCtx();
  }

  private clipBuffers = new Map<string, Promise<AudioBuffer | null>>();

  /** Fetch + decode a gallery clip ahead of time (e.g. when a player with that horn joins). */
  prefetchClip(id: string): Promise<AudioBuffer | null> {
    const ctx = this.ensureCtx();
    if (!ctx) return Promise.resolve(null);
    let p = this.clipBuffers.get(id);
    if (!p) {
      p = fetchClipBytes(id)
        .then((ab) => (ab ? ctx.decodeAudioData(ab.slice(0)) : null))
        .catch(() => null);
      this.clipBuffers.set(id, p);
      void p.then((b) => {
        if (!b) this.clipBuffers.delete(id);
      });
    }
    return p;
  }

  private playBufferOnBus(ctx: AudioContext, bus: GainNode, buf: AudioBuffer, offset = 0, maxDur = 10): AudioBufferSourceNode {
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const g = ctx.createGain();
    const dur = Math.max(0.05, Math.min(buf.duration - offset, maxDur));
    g.gain.value = 0.85;
    g.gain.setValueAtTime(0.85, ctx.currentTime + Math.max(0, dur - 0.4));
    g.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + dur);
    src.connect(g).connect(bus);
    src.start(ctx.currentTime, offset, dur);
    return src;
  }

  /** A gallery horn clip (falls back to the stadium song if it can't be loaded). */
  playClipHorn(id: string): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const bus = this.freshSongBus(ctx);
    void this.prefetchClip(id).then((buf) => {
      if (this.songBus !== bus) return;
      if (!buf) playSong(ctx, bus, SONGS.stadium);
      else this.playBufferOnBus(ctx, bus, buf);
    });
  }

  /** Horn editor: audition a section of a decoded song. Returns a stop function. */
  previewSection(buf: AudioBuffer, start: number, dur: number): () => void {
    const ctx = this.ensureCtx();
    if (!ctx) return () => undefined;
    const bus = this.freshSongBus(ctx);
    const src = this.playBufferOnBus(ctx, bus, buf, start, dur);
    return () => {
      try {
        src.stop();
      } catch {
        /* already stopped */
      }
    };
  }

  private fxBus: GainNode | null = null;
  private deafened = false;
  private deafenTimer = 0;

  /**
   * Ground Zero: cut every sound in the game and play only a loud ringing, like your ears after a
   * blast. The game's own audio context is suspended (so engines, crowd and music all stop) and the
   * ringing plays from a separate one; after `sec` seconds the game's audio comes back.
   */
  deafen(sec = 5.5): void {
    if (!this.enabled || typeof AudioContext === 'undefined') return;
    this.deafened = true;
    window.clearTimeout(this.deafenTimer);
    this.ctx?.suspend().catch(() => {});
    const rc = new AudioContext();
    const now = rc.currentTime;
    const out = rc.createGain();
    out.gain.setValueAtTime(0.0001, now);
    out.gain.exponentialRampToValueAtTime(0.5, now + 0.04);
    out.gain.setValueAtTime(0.5, now + 1.2);
    out.gain.exponentialRampToValueAtTime(0.12, now + sec * 0.75);
    out.gain.exponentialRampToValueAtTime(0.0001, now + sec);
    out.connect(rc.destination);
    // two close high tones beat against each other, plus a quieter one an octave down
    const tones: [number, number][] = [[6150, 0.55], [6190, 0.4], [3080, 0.12], [8400, 0.08]];
    for (const [f, v] of tones) {
      const o = rc.createOscillator();
      o.type = 'sine';
      o.frequency.setValueAtTime(f, now);
      o.frequency.linearRampToValueAtTime(f * 0.985, now + sec);
      const g = rc.createGain();
      g.gain.value = v;
      o.connect(g).connect(out);
      o.start(now);
      o.stop(now + sec + 0.1);
    }
    // a slow wobble so it feels like it's inside your head
    const lfo = rc.createOscillator();
    const lg = rc.createGain();
    lfo.frequency.value = 0.7;
    lg.gain.value = 0.12;
    lfo.connect(lg).connect(out.gain);
    lfo.start(now);
    lfo.stop(now + sec + 0.1);
    this.deafenTimer = window.setTimeout(() => {
      this.deafened = false;
      rc.close().catch(() => {});
      if (this.enabled) this.ctx?.resume().catch(() => {});
    }, sec * 1000 + 150);
  }

  /**
   * The goal-explosion sound for `kind`. A new one fades out whatever explosion sound is still
   * playing, so previews in the Garage never stack.
   */
  playGoalExplosion(kind: GoalExplosionKind): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    if (this.fxBus) {
      const old = this.fxBus;
      old.gain.setTargetAtTime(0.0001, ctx.currentTime, 0.05);
      window.setTimeout(() => old.disconnect(), 400);
    }
    const bus = ctx.createGain();
    bus.gain.value = 1;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -14;
    comp.ratio.value = 4;
    bus.connect(comp).connect(ctx.destination);
    this.fxBus = bus;
    playExplosionSfx(ctx, bus, this.getNoise(ctx), kind);
  }

  /** Cut the explosion sound short (e.g. a replay was skipped). */
  stopGoalExplosion(): void {
    if (!this.fxBus || !this.ctx) return;
    const old = this.fxBus;
    old.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.05);
    window.setTimeout(() => old.disconnect(), 400);
    this.fxBus = null;
  }

  /** Fade out whatever goal song is playing (replay skipped, kickoff, reset). */
  stopGoalSong(): void {
    if (!this.songBus || !this.ctx) return;
    const old = this.songBus;
    old.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.06);
    window.setTimeout(() => old.disconnect(), 500);
    this.songBus = null;
  }

  playGoalHorn(voice: HornVoice): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const bus = this.freshSongBus(ctx);
    if (voice === 'custom') {
      void loadCustomHorn()
        .then((f) => (f ? f.blob.arrayBuffer().then((ab) => ctx.decodeAudioData(ab)) : null))
        .then((buf) => {
          if (this.songBus !== bus) return;
          if (!buf) {
            playSong(ctx, bus, SONGS.stadium); // no file picked yet
            return;
          }
          const src = ctx.createBufferSource();
          src.buffer = buf;
          const g = ctx.createGain();
          g.gain.value = 0.85;
          // Cap at 10 s with a short fade so long files don't drag on
          const dur = Math.min(buf.duration, 10);
          g.gain.setValueAtTime(0.85, ctx.currentTime + Math.max(0, dur - 0.6));
          g.gain.linearRampToValueAtTime(0.0001, ctx.currentTime + dur);
          src.connect(g).connect(bus);
          src.start(ctx.currentTime, 0, dur);
        })
        .catch(() => playSong(ctx, bus, SONGS.stadium));
      return;
    }
    if (voice === 'duck') {
      void this.loadDuck(ctx).then((buf) => {
        if (!buf || this.songBus !== bus) return;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        const g = ctx.createGain();
        g.gain.value = 0.8;
        src.connect(g).connect(bus);
        src.start();
      });
      return;
    }
    playSong(ctx, bus, SONGS[voice] ?? SONGS.stadium);
  }
}

// ---------------------------------------------------------------------------------------------
// Song data + synth voices
// ---------------------------------------------------------------------------------------------
type Note = [step: number, midi: number, len: number];
interface Song {
  bpm: number;
  steps: number; // 16th-note steps
  kick?: number[];
  snare?: number[];
  hat?: number[];
  clap?: number[];
  timpani?: number[];
  bass?: Note[];
  chords?: Array<[step: number, midis: number[], len: number]>;
  lead?: Note[];
  leadWave: OscillatorType;
  chordWave: OscillatorType;
  bassWave?: OscillatorType;
  bells?: boolean;
  airhorn?: number[];
  distort?: boolean;
}

const mtof = (m: number) => 440 * Math.pow(2, (m - 69) / 12);
const range = (from: number, to: number, every: number) => {
  const out: number[] = [];
  for (let i = from; i < to; i += every) out.push(i);
  return out;
};

// All melodies below are original compositions for this game.
const SONGS: Record<Exclude<HornVoice, 'duck' | 'custom'>, Song> = {
  // Stadium rock: E5 power chords, E-C#m-A-B, big snare on 2 & 4
  stadium: {
    bpm: 132, steps: 48, leadWave: 'sawtooth', chordWave: 'sawtooth', bassWave: 'sawtooth', distort: true,
    kick: [0, 8, 10, 16, 24, 26, 32, 40, 42], snare: [4, 12, 20, 28, 36, 44], hat: range(0, 48, 2),
    chords: [[0, [40, 47, 52], 8], [8, [37, 44, 49], 8], [16, [45, 52, 57], 8], [24, [47, 54, 59], 8], [32, [40, 47, 52], 16]],
    bass: [[0, 28, 8], [8, 25, 8], [16, 33, 8], [24, 35, 8], [32, 28, 16]],
    lead: [[0, 64, 3], [3, 66, 3], [6, 68, 2], [8, 71, 6], [14, 69, 2], [16, 68, 4], [20, 66, 4], [24, 71, 4], [28, 73, 4], [32, 76, 14]],
  },
  // Dance drop: four-on-the-floor, offbeat bass, air-horn stabs
  airhorn: {
    bpm: 128, steps: 48, leadWave: 'square', chordWave: 'sawtooth', bassWave: 'square',
    kick: range(0, 48, 4), clap: [4, 12, 20, 28, 36, 44], hat: range(2, 48, 4),
    bass: range(2, 48, 4).map((st, i) => [st, [33, 33, 36, 31][Math.floor(i / 3) % 4], 2] as Note),
    chords: [[0, [57, 60, 64], 12], [12, [60, 64, 67], 12], [24, [55, 59, 62], 12], [36, [57, 60, 64], 12]],
    airhorn: [0, 3, 6, 24, 27, 30],
  },
  // Synthwave: 16th arpeggios over Am-F-C-G with gated pads
  synth: {
    bpm: 112, steps: 64, leadWave: 'sawtooth', chordWave: 'triangle', bassWave: 'sawtooth',
    kick: range(0, 64, 8), snare: range(4, 64, 8), hat: range(0, 64, 2),
    chords: [[0, [57, 60, 64], 16], [16, [53, 57, 60], 16], [32, [48, 52, 55], 16], [48, [55, 59, 62], 16]],
    bass: range(0, 64, 2).map((st) => [st, [33, 29, 24, 31][Math.floor(st / 16)] + (st % 4 === 2 ? 12 : 0), 2] as Note),
    lead: range(0, 64, 1).map((st) => {
      const chord = [[69, 72, 76, 81], [65, 69, 72, 77], [60, 64, 67, 72], [67, 71, 74, 79]][Math.floor(st / 16)];
      return [st, chord[st % 4], 1] as Note;
    }),
  },
  // Bells: sparkly melody on a skipping beat
  bell: {
    bpm: 120, steps: 48, leadWave: 'sine', chordWave: 'triangle', bells: true,
    kick: [0, 6, 12, 18, 24, 30, 36], snare: [8, 20, 32], hat: range(0, 48, 3),
    chords: [[0, [60, 64, 67], 12], [12, [65, 69, 72], 12], [24, [67, 71, 74], 12], [36, [60, 64, 67, 72], 12]],
    lead: [[0, 79, 2], [2, 84, 2], [4, 83, 2], [6, 79, 2], [8, 76, 4], [12, 77, 2], [14, 81, 2], [16, 84, 4], [20, 81, 4], [24, 83, 2], [26, 86, 2], [28, 83, 4], [32, 79, 4], [36, 84, 12]],
  },
  // Orchestral: brass chord swells with timpani
  choir: {
    bpm: 84, steps: 32, leadWave: 'sawtooth', chordWave: 'sawtooth', bassWave: 'triangle',
    timpani: [0, 1, 2, 3, 8, 16, 17, 18, 19, 24],
    chords: [[0, [48, 55, 60, 64], 8], [8, [53, 57, 60, 65], 8], [16, [55, 59, 62, 67], 8], [24, [48, 55, 60, 64, 72], 8]],
    bass: [[0, 36, 8], [8, 41, 8], [16, 43, 8], [24, 36, 8]],
    lead: [[0, 72, 6], [6, 74, 2], [8, 77, 6], [14, 76, 2], [16, 79, 8], [24, 84, 8]],
  },
  // Chiptune: square lead, triangle bass, noise drums
  retro: {
    bpm: 150, steps: 64, leadWave: 'square', chordWave: 'square', bassWave: 'triangle',
    kick: range(0, 64, 8), snare: range(4, 64, 8), hat: range(2, 64, 4),
    bass: range(0, 64, 4).map((st) => [st, [48, 48, 53, 55][Math.floor(st / 16)], 3] as Note),
    lead: [[0, 72, 2], [2, 76, 2], [4, 79, 2], [6, 84, 4], [10, 79, 2], [12, 84, 4],
      [16, 77, 2], [18, 81, 2], [20, 84, 2], [22, 89, 4], [26, 84, 2], [28, 89, 4],
      [32, 79, 2], [34, 83, 2], [36, 86, 2], [38, 91, 4], [42, 86, 2], [44, 91, 4],
      [48, 84, 2], [50, 84, 2], [52, 84, 2], [54, 88, 2], [56, 91, 8]],
  },
};

function playSong(ctx: AudioContext, bus: AudioNode, song: Song): void {
  const t0 = ctx.currentTime + 0.05;
  const stepDur = 60 / song.bpm / 4;
  const at = (step: number) => t0 + step * stepDur;
  let noise: AudioBuffer | null = null;
  const getNoise = () => {
    if (noise) return noise;
    noise = ctx.createBuffer(1, ctx.sampleRate, ctx.sampleRate);
    const d = noise.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    return noise;
  };
  // Light drive for the rock song
  let out: AudioNode = bus;
  if (song.distort) {
    const ws = ctx.createWaveShaper();
    const curve = new Float32Array(1024);
    for (let i = 0; i < 1024; i++) {
      const x = (i / 1023) * 2 - 1;
      curve[i] = Math.tanh(x * 3.5);
    }
    ws.curve = curve;
    const pre = ctx.createGain();
    pre.gain.value = 0.7;
    pre.connect(ws).connect(bus);
    out = pre;
  }
  const env = (g: GainNode, t: number, peak: number, attack: number, dur: number) => {
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(peak, t + attack);
    g.gain.setValueAtTime(peak, t + Math.max(attack, dur * 0.6));
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
  };
  const tone = (dest: AudioNode, type: OscillatorType, freq: number, t: number, dur: number, peak: number, cutoff?: number, detune = 0) => {
    const o = ctx.createOscillator();
    o.type = type;
    o.frequency.value = freq;
    o.detune.value = detune;
    const g = ctx.createGain();
    env(g, t, peak, 0.01, dur);
    let node: AudioNode = o;
    if (cutoff) {
      const f = ctx.createBiquadFilter();
      f.type = 'lowpass';
      f.frequency.value = cutoff;
      o.connect(f);
      node = f;
    }
    node.connect(g).connect(dest);
    o.start(t);
    o.stop(t + dur + 0.05);
  };
  const noiseHit = (t: number, dur: number, peak: number, type: BiquadFilterType, freq: number) => {
    const src = ctx.createBufferSource();
    src.buffer = getNoise();
    const f = ctx.createBiquadFilter();
    f.type = type;
    f.frequency.value = freq;
    const g = ctx.createGain();
    env(g, t, peak, 0.002, dur);
    src.connect(f).connect(g).connect(bus);
    src.start(t);
    src.stop(t + dur + 0.05);
  };
  const kick = (t: number) => {
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(150, t);
    o.frequency.exponentialRampToValueAtTime(42, t + 0.12);
    const g = ctx.createGain();
    env(g, t, 0.55, 0.003, 0.22);
    o.connect(g).connect(bus);
    o.start(t);
    o.stop(t + 0.3);
  };

  song.kick?.forEach((s) => kick(at(s)));
  song.snare?.forEach((s) => {
    noiseHit(at(s), 0.16, 0.28, 'bandpass', 1800);
    tone(bus, 'triangle', 190, at(s), 0.08, 0.18);
  });
  song.clap?.forEach((s) => {
    noiseHit(at(s), 0.12, 0.3, 'bandpass', 1300);
    noiseHit(at(s) + 0.012, 0.1, 0.2, 'bandpass', 1300);
  });
  song.hat?.forEach((s) => noiseHit(at(s), 0.04, 0.09, 'highpass', 7000));
  song.timpani?.forEach((s) => {
    const o = ctx.createOscillator();
    o.frequency.setValueAtTime(98, at(s));
    o.frequency.exponentialRampToValueAtTime(82, at(s) + 0.4);
    const g = ctx.createGain();
    env(g, at(s), 0.4, 0.005, 0.6);
    o.connect(g).connect(bus);
    o.start(at(s));
    o.stop(at(s) + 0.7);
  });
  song.bass?.forEach(([s, m, l]) => tone(out, song.bassWave ?? 'sawtooth', mtof(m), at(s), l * stepDur * 0.95, 0.22, 700));
  song.chords?.forEach(([s, ms, l]) => {
    for (const m of ms) {
      tone(out, song.chordWave, mtof(m), at(s), l * stepDur, 0.05, 2600, -6);
      tone(out, song.chordWave, mtof(m), at(s), l * stepDur, 0.05, 2600, 6);
    }
  });
  song.lead?.forEach(([s, m, l]) => {
    if (song.bells) {
      tone(bus, 'sine', mtof(m), at(s), 0.9, 0.14);
      tone(bus, 'sine', mtof(m) * 2.76, at(s), 0.35, 0.03);
    } else {
      tone(out, song.leadWave, mtof(m), at(s), l * stepDur * 0.92, 0.09, 3800);
    }
  });
  song.airhorn?.forEach((s) => {
    for (const f of [466, 554, 698]) tone(bus, 'sawtooth', f, at(s), stepDur * 2.6, 0.06, 2400);
  });
}

