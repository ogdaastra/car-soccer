/**
 * Combustion-pulse engine voice (AudioWorklet).
 *
 * Each cylinder firing injects a short pressure pulse (a thump plus a little combustion noise) into
 * a bank of resonators that model the exhaust pipe / intake. Cylinders differ slightly in strength and
 * timing, which gives the uneven "burble" of a real engine instead of a clean oscillator buzz.
 *
 * AudioParams: rpm, load (0..1). Options via processorOptions / port: { cylinders, formants: [Hz...], q: [..] }
 */
class EnginePulseProcessor extends AudioWorkletProcessor {
  static get parameterDescriptors() {
    return [
      { name: 'rpm', defaultValue: 900, minValue: 0, maxValue: 20000, automationRate: 'k-rate' },
      { name: 'load', defaultValue: 0, minValue: 0, maxValue: 1, automationRate: 'k-rate' },
    ];
  }

  constructor(options) {
    super();
    const o = (options && options.processorOptions) || {};
    this.configure(o);
    this.phase = 0;
    this.cyl = 0;
    this.port.onmessage = (e) => this.configure(e.data || {});
  }

  configure(o) {
    this.cylinders = Math.max(1, o.cylinders || 4);
    const formants = o.formants || [95, 260, 720];
    const qs = o.q || [4, 3, 2.5];
    const gains = o.gains || [1, 0.6, 0.3];
    // per-cylinder strength / timing offsets (fixed per engine so it sounds consistent)
    this.cylGain = [];
    this.cylJitter = [];
    let seed = (o.seed || 7) >>> 0;
    const rnd = () => ((seed = (seed * 1664525 + 1013904223) >>> 0) / 4294967296);
    for (let i = 0; i < this.cylinders; i++) {
      this.cylGain.push(0.8 + rnd() * 0.4);
      this.cylJitter.push((rnd() - 0.5) * 0.12);
    }
    this.res = formants.map((f, i) => ({ f, q: qs[i] || 2, g: gains[i] || 0.3, x1: 0, x2: 0, y1: 0, y2: 0, b0: 0, a1: 0, a2: 0 }));
    this.updateCoefs();
    this.pulseEnv = 0;
    this.noiseEnv = 0;
    this.lp = 0;
    // Output trim: resonators have high gain at their peaks, so scale down before the soft clip
    this.outGain = o.outGain || 1.0;
  }

  updateCoefs() {
    for (const r of this.res) {
      // True 2-pole bandpass at f (bandwidth f/q): zeros at DC and Nyquist, ~unity gain at the peak,
      // so the always-positive pulse train doesn't build up a huge DC offset
      const w = (2 * Math.PI * r.f) / sampleRate;
      const R = Math.exp(-Math.PI * (r.f / r.q) / sampleRate);
      r.a1 = 2 * R * Math.cos(w);
      r.a2 = -R * R;
      r.b0 = (1 - R * R) / 2;
    }
  }

  process(_inputs, outputs, params) {
    const out = outputs[0][0];
    if (!out) return true;
    const rpm = params.rpm[0];
    const load = params.load[0];
    // four-stroke: each cylinder fires once every two revolutions
    const firingHz = Math.max(4, (rpm / 60) * (this.cylinders / 2));
    const inc = firingHz / sampleRate;
    const pulseDecay = Math.exp(-1 / (sampleRate * (0.0025 + 0.004 * (1 - load))));
    const noiseDecay = Math.exp(-1 / (sampleRate * 0.0018));
    const strength = 0.35 + load * 0.65;
    for (let i = 0; i < out.length; i++) {
      this.phase += inc;
      const nextFire = 1 + this.cylJitter[this.cyl] * 0.5;
      if (this.phase >= nextFire) {
        this.phase -= nextFire;
        this.cyl = (this.cyl + 1) % this.cylinders;
        const g = this.cylGain[this.cyl] * strength;
        this.pulseEnv += g;
        this.noiseEnv += g * (0.25 + load * 0.5);
      }
      // excitation: smooth thump + a little combustion noise
      const exc = this.pulseEnv + (Math.random() * 2 - 1) * this.noiseEnv * 0.6;
      this.pulseEnv *= pulseDecay;
      this.noiseEnv *= noiseDecay;
      let y = 0;
      for (const r of this.res) {
        const v = r.b0 * (exc - r.x2) + r.a1 * r.y1 + r.a2 * r.y2;
        r.x2 = r.x1;
        r.x1 = exc;
        r.y2 = r.y1;
        r.y1 = v;
        y += v * r.g;
      }
      // gentle low-pass and soft clip
      this.lp += (y - this.lp) * 0.35;
      out[i] = Math.tanh(this.lp * this.outGain);
    }
    for (let ch = 1; ch < outputs[0].length; ch++) outputs[0][ch].set(out);
    return true;
  }
}

registerProcessor('engine-pulse', EnginePulseProcessor);
