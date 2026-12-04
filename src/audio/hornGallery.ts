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

/** MP3 settings for shared horns: mono, 44.1 kHz, 128 kbps (about 16 KB per second). */
const MP3_RATE = 44100;
const MP3_KBPS = 128;
/** the server's limit, kept in sync with MAX_BYTES in api/src/hornsCore.js */
export const HORN_MAX_BYTES = 256 * 1024;

/**
 * Encode the chosen section as MP3 (the only format the gallery accepts). Runs in the browser with
 * a small LAME port that is only downloaded when someone saves a horn.
 */
export async function encodeSection(
  ctx: AudioContext,
  buf: AudioBuffer,
  start: number,
  dur: number,
  onProgress?: (p: number) => void
): Promise<Blob> {
  const { Mp3Encoder } = await import('@breezystack/lamejs');
  const clip = sliceMono(ctx, buf, start, dur, MP3_RATE).getChannelData(0);
  const pcm = new Int16Array(clip.length);
  for (let i = 0; i < clip.length; i++) pcm[i] = Math.max(-1, Math.min(1, clip[i])) * 0x7fff;
  const enc = new Mp3Encoder(1, MP3_RATE, MP3_KBPS);
  const parts: Uint8Array[] = [];
  const BLOCK = 1152 * 20;
  for (let i = 0; i < pcm.length; i += BLOCK) {
    const out = enc.encodeBuffer(pcm.subarray(i, i + BLOCK));
    if (out.length) parts.push(new Uint8Array(out));
    if ((i / BLOCK) % 8 === 0) {
      onProgress?.(i / pcm.length);
      await new Promise((r) => window.setTimeout(r, 0)); // keep the page responsive
    }
  }
  const tail = enc.flush();
  if (tail.length) parts.push(new Uint8Array(tail));
  onProgress?.(1);
  return new Blob(parts as BlobPart[], { type: 'audio/mpeg' });
}
