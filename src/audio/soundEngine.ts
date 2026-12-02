import { EngineVoice, HornVoice } from '../cosmetics/catalog';

// Synthesized Web Audio cues (ball hit thud, jump/dodge pop, supersonic boom, boost thruster, pad pickup, goal fanfare, countdown, demo boom)
export class SoundEngine {
  private ctx: AudioContext | null = null;
  private boostGain: GainNode | null = null;
  private boostActive = false;
  public enabled = true;

  private ensureCtx(): AudioContext | null {
    if (!this.enabled) return null;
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

  playBallHit(intensity01: number): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const baseFreq = 88 + intensity01 * 155;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(34, now + 0.13);
    gain.gain.setValueAtTime(0.05 + intensity01 * 0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.14);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.15);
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
  private engineNodes: { oscs: OscillatorNode[]; gain: GainNode; filter: BiquadFilterNode | null; noise: AudioBufferSourceNode | null; whistle: OscillatorNode | null; whistleGain: GainNode | null } | null = null;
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
    if (!n) return;
    const stopAt = (this.ctx?.currentTime ?? 0) + 0.05;
    n.gain.gain.setTargetAtTime(0.0001, this.ctx?.currentTime ?? 0, 0.02);
    for (const o of n.oscs) o.stop(stopAt);
    n.noise?.stop(stopAt);
    n.whistle?.stop(stopAt);
    this.engineNodes = null;
  }

  private buildEngine(ctx: AudioContext): void {
    const gain = ctx.createGain();
    gain.gain.value = 0.0001;
    gain.connect(ctx.destination);
    const oscs: OscillatorNode[] = [];
    let filter: BiquadFilterNode | null = null;
    let noise: AudioBufferSourceNode | null = null;
    let whistle: OscillatorNode | null = null;
    let whistleGain: GainNode | null = null;
    const osc = (type: OscillatorType, freq: number) => {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = freq;
      oscs.push(o);
      return o;
    };
    switch (this.engineVoice) {
      case 'v8': {
        filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 380;
        filter.Q.value = 2.5;
        osc('sawtooth', 40).connect(filter);
        osc('sawtooth', 20).connect(filter);
        osc('square', 60).connect(filter);
        filter.connect(gain);
        break;
      }
      case 'turbo': {
        filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = 600;
        filter.Q.value = 1.2;
        osc('square', 60).connect(filter);
        osc('sawtooth', 121).connect(filter);
        filter.connect(gain);
        whistle = ctx.createOscillator();
        whistle.type = 'sine';
        whistle.frequency.value = 1800;
        whistleGain = ctx.createGain();
        whistleGain.gain.value = 0;
        whistle.connect(whistleGain).connect(gain);
        break;
      }
      case 'electric': {
        filter = ctx.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = 2400;
        osc('sine', 200).connect(filter);
        osc('triangle', 401).connect(filter);
        filter.connect(gain);
        break;
      }
      case 'buzz': {
        filter = ctx.createBiquadFilter();
        filter.type = 'highpass';
        filter.frequency.value = 180;
        osc('square', 80).connect(filter);
        osc('sawtooth', 161).connect(filter);
        filter.connect(gain);
        break;
      }
      case 'jet': {
        filter = ctx.createBiquadFilter();
        filter.type = 'bandpass';
        filter.frequency.value = 500;
        filter.Q.value = 0.7;
        noise = this.loopNoise(ctx);
        noise.connect(filter);
        osc('sine', 300).connect(filter);
        filter.connect(gain);
        break;
      }
      default:
        return;
    }
    for (const o of oscs) o.start();
    noise?.start();
    whistle?.start();
    this.engineNodes = { oscs, gain, filter, noise, whistle, whistleGain };
  }

  /** Call every frame with the local car's state. */
  updateEngine(speedUU: number, throttle: number, active: boolean): void {
    if (!this.enabled || this.engineVoice === 'silent' || !active) {
      if (this.engineNodes && this.ctx) this.engineNodes.gain.gain.setTargetAtTime(0.0001, this.ctx.currentTime, 0.08);
      return;
    }
    const ctx = this.ctx;
    if (!ctx || ctx.state !== 'running') return; // wait for a user gesture to unlock audio
    if (!this.engineNodes) this.buildEngine(ctx);
    const n = this.engineNodes;
    if (!n) return;
    const now = ctx.currentTime;
    const s = Math.min(Math.abs(speedUU) / 2300, 1);
    const load = Math.min(Math.abs(throttle), 1);
    const base = { v8: 34, turbo: 55, electric: 140, buzz: 70, jet: 220, silent: 0 }[this.engineVoice];
    const span = { v8: 85, turbo: 140, electric: 620, buzz: 190, jet: 900, silent: 0 }[this.engineVoice];
    const f = base + span * s;
    n.oscs.forEach((o, i) => {
      const ratio = this.engineVoice === 'v8' ? [1, 0.5, 1.5][i] ?? 1 : i === 0 ? 1 : 2.01;
      o.frequency.setTargetAtTime(f * ratio, now, 0.05);
    });
    if (n.filter) {
      const fBase = this.engineVoice === 'jet' ? 400 + s * 2600 : this.engineVoice === 'v8' ? 260 + s * 520 + load * 200 : n.filter.frequency.value;
      n.filter.frequency.setTargetAtTime(fBase, now, 0.06);
    }
    if (n.whistle && n.whistleGain) {
      n.whistle.frequency.setTargetAtTime(1500 + s * 2200, now, 0.08);
      n.whistleGain.gain.setTargetAtTime(0.25 * s * load, now, 0.1);
    }
    const vol = (0.018 + 0.03 * s + 0.022 * load) * this.engineVolume * (this.engineVoice === 'jet' ? 1.4 : 1);
    n.gain.gain.setTargetAtTime(vol, now, 0.06);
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

  playGoalHorn(voice: HornVoice): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const tone = (type: OscillatorType, freq: number, start: number, dur: number, vol: number, endFreq?: number) => {
      const o = ctx.createOscillator();
      const g = ctx.createGain();
      o.type = type;
      o.frequency.setValueAtTime(freq, now + start);
      if (endFreq) o.frequency.exponentialRampToValueAtTime(endFreq, now + start + dur);
      g.gain.setValueAtTime(0.0001, now + start);
      g.gain.exponentialRampToValueAtTime(vol, now + start + 0.03);
      g.gain.setValueAtTime(vol, now + start + dur * 0.7);
      g.gain.exponentialRampToValueAtTime(0.0001, now + start + dur);
      o.connect(g).connect(ctx.destination);
      o.start(now + start);
      o.stop(now + start + dur + 0.02);
    };
    switch (voice) {
      case 'airhorn':
        for (const [st, d] of [[0, 0.25], [0.32, 0.25], [0.64, 0.9]]) {
          tone('sawtooth', 466, st, d, 0.07);
          tone('sawtooth', 587, st, d, 0.05);
        }
        break;
      case 'synth':
        [261.6, 329.6, 392, 523.3, 659.3, 784].forEach((f, i) => tone('square', f, i * 0.09, 0.5, 0.035));
        tone('sawtooth', 130.8, 0, 1.2, 0.04);
        break;
      case 'bell':
        [1046, 1318, 1568, 2093].forEach((f, i) => {
          tone('sine', f, i * 0.18, 1.6, 0.06);
          tone('sine', f * 2.76, i * 0.18, 0.6, 0.012);
        });
        break;
      case 'choir':
        [261.6, 329.6, 392, 523.3].forEach((f) => {
          tone('triangle', f, 0, 2.4, 0.04);
          tone('sine', f * 1.003, 0.05, 2.3, 0.03);
        });
        break;
      case 'retro':
        [523.3, 659.3, 784, 1046.5, 784, 1046.5].forEach((f, i) => tone('square', f, i * 0.1, 0.12, 0.05));
        break;
      case 'stadium':
      default:
        tone('sawtooth', 174.6, 0, 1.6, 0.08);
        tone('sawtooth', 220, 0, 1.6, 0.06);
        tone('sawtooth', 261.6, 0, 1.6, 0.05);
        break;
    }
  }
}

