/**
 * Goal horn gallery client.
 *
 * Players cut a short section (up to 8 s) out of a song they own, it's re-encoded small in the
 * browser, and - when signed in - saved to their account on the site's /api/horns gallery, where
 * it can be shared for anyone to equip. An equipped clip travels in the online cosmetics string as
 * `clip:<id>`, so every player in the match fetches it and hears your horn when you score.
 */

export const MAX_CLIP_SEC = 8;
export const MIN_CLIP_SEC = 1;

export interface HornClip {
  id: string;
  name: string;
  ownerName: string;
  durationMs: number;
  createdAt: number;
  isPublic: boolean;
  mine: boolean;
}

export interface GalleryList {
  /** false when the server has no durable storage configured (clips vanish on restart) */
  durable: boolean;
  signedIn: boolean;
  items: HornClip[];
  mine: HornClip[];
}

const CLIP_PREFIX = 'clip:';

export function clipIdFromHorn(goalHorn: string): string | null {
  if (!goalHorn.startsWith(CLIP_PREFIX)) return null;
  const id = goalHorn.slice(CLIP_PREFIX.length);
  return /^[a-z0-9]{6,16}$/.test(id) ? id : null;
}

export function hornFromClipId(id: string): string {
  return CLIP_PREFIX + id;
}

/** Display names for clips seen in the gallery (so the Garage can label an equipped clip). */
const knownNames = new Map<string, string>();
export function clipName(id: string): string | null {
  return knownNames.get(id) ?? null;
}

export async function listGallery(): Promise<GalleryList | null> {
  try {
    const res = await fetch('/api/horns', { credentials: 'same-origin', cache: 'no-store' });
    if (!res.ok || !(res.headers.get('content-type') ?? '').includes('json')) return null;
    const data = (await res.json()) as GalleryList;
    for (const c of [...data.items, ...data.mine]) knownNames.set(c.id, c.name);
    return data;
  } catch {
    return null;
  }
}

export async function uploadClip(
  blob: Blob,
  opts: { name: string; durationMs: number; isPublic: boolean; by: string }
): Promise<{ ok: true; clip: HornClip; durable: boolean } | { ok: false; message: string }> {
  const q = new URLSearchParams({
    name: opts.name.slice(0, 40),
    dur: String(Math.round(opts.durationMs)),
    public: opts.isPublic ? '1' : '0',
    by: opts.by.slice(0, 24),
  });
  try {
    const res = await fetch(`/api/horns?${q}`, {
      method: 'POST',
      credentials: 'same-origin',
      headers: { 'Content-Type': blob.type || 'application/octet-stream' },
      body: blob,
    });
    const data = (await res.json().catch(() => ({}))) as { item?: HornClip; durable?: boolean; error?: string };
    if (!res.ok || !data.item) return { ok: false, message: data.error ?? `Upload failed (${res.status}).` };
    knownNames.set(data.item.id, data.item.name);
    return { ok: true, clip: data.item, durable: !!data.durable };
  } catch {
    return { ok: false, message: 'Could not reach the horn gallery.' };
  }
}

export async function deleteClip(id: string): Promise<boolean> {
  try {
    const res = await fetch(`/api/horns?id=${encodeURIComponent(id)}`, { method: 'DELETE', credentials: 'same-origin' });
    return res.ok;
  } catch {
    return false;
  }
}

const bytesCache = new Map<string, Promise<ArrayBuffer | null>>();

/** Raw clip bytes (cached; clips are immutable by id). */
export function fetchClipBytes(id: string): Promise<ArrayBuffer | null> {
  let p = bytesCache.get(id);
  if (!p) {
    p = fetch(`/api/horns?id=${encodeURIComponent(id)}`, { credentials: 'same-origin' })
      .then((r) => (r.ok ? r.arrayBuffer() : null))
      .catch(() => null);
    bytesCache.set(id, p);
    // a failed fetch can be retried later
    void p.then((b) => {
      if (!b) bytesCache.delete(id);
    });
  }
  return p;
}

// ------------------------------------------------------------------------------------------------
// Editing: waveform + encoding a section
// ------------------------------------------------------------------------------------------------

/** Peak envelope for drawing a waveform: `bins` values in 0..1. */
export function waveformPeaks(buf: AudioBuffer, bins: number): Float32Array {
  const out = new Float32Array(bins);
  const chans = Math.min(2, buf.numberOfChannels);
  const step = buf.length / bins;
  let max = 1e-6;
  for (let c = 0; c < chans; c++) {
    const d = buf.getChannelData(c);
    for (let b = 0; b < bins; b++) {
      const s0 = Math.floor(b * step);
      const s1 = Math.min(d.length, Math.floor((b + 1) * step));
      let pk = 0;
      // stride for speed on long songs
      const stride = Math.max(1, Math.floor((s1 - s0) / 400));
      for (let i = s0; i < s1; i += stride) pk = Math.max(pk, Math.abs(d[i]));
      out[b] = Math.max(out[b], pk);
      max = Math.max(max, out[b]);
    }
  }
  for (let b = 0; b < bins; b++) out[b] /= max;
  return out;
}

/** Copy [start, start+dur) into a mono buffer with short fades so the clip never clicks. */
function sliceMono(ctx: BaseAudioContext, buf: AudioBuffer, start: number, dur: number, rate: number): AudioBuffer {
  const srcRate = buf.sampleRate;
  const n = Math.max(1, Math.floor(dur * rate));
  const out = ctx.createBuffer(1, n, rate);
  const o = out.getChannelData(0);
  const chans = Math.min(2, buf.numberOfChannels);
  const data = Array.from({ length: chans }, (_, c) => buf.getChannelData(c));
  for (let i = 0; i < n; i++) {
    const t = start + i / rate;
    const si = t * srcRate;
    const i0 = Math.floor(si);
    const f = si - i0;
    let v = 0;
    for (let c = 0; c < chans; c++) {
      const d = data[c];
      const a = d[i0] ?? 0;
      const b = d[i0 + 1] ?? a;
      v += a + (b - a) * f;
    }
    o[i] = v / chans;
  }
  const fadeIn = Math.min(n, Math.floor(rate * 0.015));
  const fadeOut = Math.min(n, Math.floor(rate * 0.35));
  for (let i = 0; i < fadeIn; i++) o[i] *= i / fadeIn;
  for (let i = 0; i < fadeOut; i++) o[n - 1 - i] *= i / fadeOut;
  return out;
}

function encodeWav(buf: AudioBuffer): Blob {
  const d = buf.getChannelData(0);
  const rate = buf.sampleRate;
  const bytes = 44 + d.length * 2;
  const ab = new ArrayBuffer(bytes);
  const v = new DataView(ab);
  const str = (o: number, s: string) => [...s].forEach((ch, i) => v.setUint8(o + i, ch.charCodeAt(0)));
  str(0, 'RIFF');
  v.setUint32(4, bytes - 8, true);
  str(8, 'WAVE');
  str(12, 'fmt ');
  v.setUint32(16, 16, true);
  v.setUint16(20, 1, true);
  v.setUint16(22, 1, true);
  v.setUint32(24, rate, true);
  v.setUint32(28, rate * 2, true);
  v.setUint16(32, 2, true);
  v.setUint16(34, 16, true);
  str(36, 'data');
  v.setUint32(40, d.length * 2, true);
  for (let i = 0; i < d.length; i++) v.setInt16(44 + i * 2, Math.max(-1, Math.min(1, d[i])) * 0x7fff, true);
  return new Blob([ab], { type: 'audio/wav' });
}

function pickRecorderMime(): string | null {
  if (typeof MediaRecorder === 'undefined') return null;
  for (const m of ['audio/webm;codecs=opus', 'audio/ogg;codecs=opus', 'audio/mp4']) {
    if (MediaRecorder.isTypeSupported(m)) return m;
  }
  return null;
}

/**
 * Encode the chosen section small enough to share: Opus via MediaRecorder where available (the
 * clip is played silently into a recorder in real time, so this takes as long as the clip), else
 * 16-bit mono 22 kHz WAV.
 */
export async function encodeSection(
  ctx: AudioContext,
  buf: AudioBuffer,
  start: number,
  dur: number,
  onProgress?: (p: number) => void
): Promise<Blob> {
  const mime = pickRecorderMime();
  if (!mime) return encodeWav(sliceMono(ctx, buf, start, dur, 22050));
  const clip = sliceMono(ctx, buf, start, dur, ctx.sampleRate);
  const dest = ctx.createMediaStreamDestination();
  const src = ctx.createBufferSource();
  src.buffer = clip;
  src.connect(dest);
  const rec = new MediaRecorder(dest.stream, { mimeType: mime, audioBitsPerSecond: 64000 });
  const chunks: Blob[] = [];
  rec.ondataavailable = (e) => {
    if (e.data.size) chunks.push(e.data);
  };
  const done = new Promise<void>((resolve) => (rec.onstop = () => resolve()));
  if (ctx.state === 'suspended') await ctx.resume().catch(() => undefined);
  rec.start();
  src.start();
  const t0 = performance.now();
  const timer = window.setInterval(() => onProgress?.(Math.min(1, (performance.now() - t0) / 1000 / dur)), 120);
  await new Promise<void>((resolve) => (src.onended = () => resolve()));
  // let the encoder flush the tail
  await new Promise((r) => window.setTimeout(r, 120));
  rec.stop();
  await done;
  window.clearInterval(timer);
  src.disconnect();
  const blob = new Blob(chunks, { type: mime.split(';')[0] });
  // A broken recording falls back to WAV
  if (blob.size < 200) return encodeWav(sliceMono(ctx, buf, start, dur, 22050));
  return blob;
}
