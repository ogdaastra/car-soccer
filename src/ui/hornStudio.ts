import {
  GalleryList,
  HornClip,
  MAX_CLIP_SEC,
  MIN_CLIP_SEC,
  clipIdFromHorn,
  deleteClip,
  encodeSection,
  HORN_MAX_BYTES,
  hornFromClipId,
  listGallery,
  uploadClip,
  waveformPeaks,
} from '../audio/hornGallery';
import { saveCustomHorn } from '../audio/customHorn';

export interface HornStudioCallbacks {
  getContext: () => AudioContext | null;
  previewSection: (buf: AudioBuffer, start: number, dur: number) => () => void;
  playClip: (id: string) => void;
  equip: (goalHorn: string) => void;
  equipped: () => string;
  account: () => { signedIn: boolean; available: boolean; canUpload: boolean };
  onSignIn: () => void;
  displayName: () => string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

function fmtTime(t: number): string {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return `${m}:${s.toFixed(1).padStart(4, '0')}`;
}

/**
 * Horn studio (inside the Garage's Goal Horn tab): pick a song, choose exactly which section plays
 * when you score on an overview + zoomed waveform, audition it, then save it to your account /
 * the public gallery (everyone hears it online) or keep it on this device only. Below that: your
 * saved horns and the community gallery, each playable and equippable.
 */
export class HornStudio {
  private buf: AudioBuffer | null = null;
  private fileName = '';
  private clipName = '';
  private start = 0;
  private dur = 6;
  private peaks: Float32Array | null = null;
  private share = true;
  private busy = false;
  private msg = '';
  private gallery: GalleryList | null = null;
  private galleryState: 'idle' | 'loading' | 'ready' | 'unavailable' = 'idle';
  private filter = '';
  private stopPreview: (() => void) | null = null;
  private previewT0 = 0;
  private raf = 0;
  private root: HTMLElement | null = null;
  private drag: { mode: 'move' | 'left' | 'right' | 'overview'; x0: number; s0: number; d0: number; canvas: HTMLCanvasElement } | null = null;

  constructor(private readonly cb: HornStudioCallbacks) {}

  /** (Re)draw into the Garage panel. */
  mount(container: HTMLElement): void {
    const wasMounted = this.root !== null;
    this.root = container;
    // pick up horns uploaded since the gallery was last loaded, without reloading the game
    if (this.galleryState === 'idle' || (!wasMounted && performance.now() - this.lastFetch > 4000)) void this.refreshGallery();
    if (!this.pollTimer) {
      this.pollTimer = window.setInterval(() => {
        if (this.root && document.visibilityState === 'visible' && !this.buf) void this.refreshGallery(false, true);
      }, 30000);
    }
    this.render();
  }

  unmount(): void {
    this.stop();
    this.root = null;
    if (this.pollTimer) window.clearInterval(this.pollTimer);
    this.pollTimer = 0;
  }

  private refreshing = false;
  private lastFetch = -1e9;
  private pollTimer = 0;

  /**
   * Fetch the gallery again. While refreshing, the current list stays on screen; with `announce`
   * the status line says how many new horns turned up.
   */
  private async refreshGallery(announce = false, quiet = false): Promise<void> {
    if (this.refreshing) return;
    this.refreshing = true;
    this.lastFetch = performance.now();
    const before = new Set((this.gallery?.items ?? []).map((c) => c.id));
    if (!this.gallery) this.galleryState = 'loading';
    else if (!quiet) this.render();
    const g = await listGallery();
    this.refreshing = false;
    if (g) {
      const prevIds = (this.gallery?.items ?? []).map((c) => c.id).join() + '|' + (this.gallery?.mine ?? []).map((c) => c.id).join();
      const nextIds = g.items.map((c) => c.id).join() + '|' + g.mine.map((c) => c.id).join();
      this.gallery = g;
      this.galleryState = 'ready';
      const fresh = g.items.filter((c) => !before.has(c.id)).length;
      if (announce) {
        this.msg = fresh ? `Found ${fresh} new horn${fresh === 1 ? '' : 's'}.` : 'No new horns yet. Check back soon!';
      } else if (quiet) {
        // background check: only redraw (which would interrupt typing) when the list changed
        if (prevIds === nextIds) return;
        if (fresh && before.size) this.msg = `${fresh} new horn${fresh === 1 ? '' : 's'} just uploaded.`;
      }
    } else if (!this.gallery) {
      this.galleryState = 'unavailable';
    } else if (announce) {
      this.msg = 'Could not reach the horn gallery. Try again in a moment.';
    }
    this.render();
  }

  private setMsg(m: string): void {
    this.msg = m;
    const el = this.root?.querySelector('.hs-msg');
    if (el) el.textContent = m;
  }

  private render(): void {
    const root = this.root;
    if (!root) return;
    const acct = this.cb.account();
    const equipped = this.cb.equipped();
    const eqClip = clipIdFromHorn(equipped);
    const songDur = this.buf?.duration ?? 0;

    const editor = this.buf
      ? `
      <div class="hs-editor">
        <div class="hs-file" title="${esc(this.fileName)}">${esc(this.fileName)} · ${fmtTime(songDur)}</div>
        <canvas class="hs-overview" height="34" aria-hidden="true"></canvas>
        <canvas class="hs-detail" height="76" aria-hidden="true"></canvas>
        <div class="hs-times"><span class="hs-range">${fmtTime(this.start)} → ${fmtTime(this.start + this.dur)}</span><span class="hs-len">${this.dur.toFixed(1)} s</span></div>
        <label class="hs-slider">Start <input type="range" class="hs-start" min="0" max="${Math.max(0, songDur - this.dur).toFixed(2)}" step="0.05" value="${this.start.toFixed(2)}" aria-label="Clip start time" /></label>
        <label class="hs-slider">Length <input type="range" class="hs-dur" min="${MIN_CLIP_SEC}" max="${Math.min(MAX_CLIP_SEC, songDur).toFixed(1)}" step="0.1" value="${this.dur.toFixed(1)}" aria-label="Clip length in seconds" /></label>
        <div class="hs-row">
          <button class="hud-chip hs-play" type="button">${this.stopPreview ? '■ Stop' : '▶ Play section'}</button>
          <input class="hs-name" type="text" maxlength="40" value="${esc(this.clipName)}" placeholder="Name your horn" aria-label="Horn name" />
        </div>
        ${acct.signedIn && acct.canUpload ? `<label class="garage-check hs-share"><input type="checkbox" class="hs-share-box" ${this.share ? 'checked' : ''}/> Share in the public gallery</label>` : ''}
        <div class="hs-row">
          ${
            acct.signedIn && acct.canUpload
              ? `<button class="hud-chip hs-save" type="button" ${this.busy ? 'disabled' : ''}>Save to my account</button>`
              : acct.signedIn
                ? `<button class="hud-chip hs-save" type="button" disabled title="An admin turned off horn uploads for your account">Uploads turned off</button>`
              : `<button class="hud-chip hs-signin" type="button">${acct.available ? 'Sign in to save &amp; share' : 'Sharing needs the Azure site'}</button>`
          }
          <button class="hud-chip hs-local" type="button" ${this.busy ? 'disabled' : ''}>Use on this device only</button>
        </div>
      </div>`
      : '';

    const clipRow = (c: HornClip, own: boolean) => `
      <li class="hs-clip ${eqClip === c.id ? 'equipped' : ''}">
        <button class="hs-icon" type="button" data-play="${c.id}" aria-label="Play ${esc(c.name)}">▶</button>
        <span class="hs-clip-main"><span class="hs-clip-name">${esc(c.name)}</span><span class="hs-clip-by">${own ? (c.isPublic ? 'Shared' : 'Private') : 'by ' + esc(c.ownerName)} · ${(c.durationMs / 1000).toFixed(1)} s</span></span>
        ${eqClip === c.id ? '<span class="garage-equipped-tag">Equipped</span>' : `<button class="hud-chip" type="button" data-equip="${c.id}">Equip</button>`}
        ${own ? `<button class="hs-icon" type="button" data-del="${c.id}" aria-label="Delete ${esc(c.name)}">✕</button>` : ''}
      </li>`;

    let galleryHtml = '';
    if (this.galleryState === 'loading' || this.galleryState === 'idle') galleryHtml = '<div class="hs-note">Loading the horn gallery…</div>';
    else if (this.galleryState === 'unavailable' || !this.gallery)
      galleryHtml = `<div class="hs-note">The shared horn gallery is available on the Azure site.</div>`;
    else {
      const g = this.gallery;
      const f = this.filter.toLowerCase();
      const items = g.items.filter((c) => !f || c.name.toLowerCase().includes(f) || c.ownerName.toLowerCase().includes(f));
      galleryHtml = `
        ${g.durable ? '' : '<div class="hs-note warn">Gallery storage isn’t configured on this server yet, so clips may disappear when it restarts.</div>'}
        ${g.mine.length ? `<div class="hs-sub">My horns</div><ul class="hs-list">${g.mine.map((c) => clipRow(c, true)).join('')}</ul>` : ''}
        <div class="hs-sub">Community gallery
          <input class="hs-filter" type="search" placeholder="Search" value="${esc(this.filter)}" aria-label="Search the horn gallery" /></div>
        ${items.length ? `<ul class="hs-list">${items.map((c) => clipRow(c, false)).join('')}</ul>` : '<div class="hs-note">No shared horns yet. Be the first!</div>'}`;
    }

    root.innerHTML = `
      <div class="hs-head">
        <div class="hs-title">Horn studio</div>
        <button class="hud-chip hs-refresh ${this.refreshing ? 'spinning' : ''}" type="button" ${this.refreshing ? 'disabled' : ''} title="Check for newly uploaded horns" aria-label="Check for newly uploaded horns"><span class="hs-refresh-icon" aria-hidden="true">⟳</span> ${this.refreshing ? 'Checking…' : 'Check for new horns'}</button>
        <label class="hud-chip garage-upload">${this.buf ? 'Choose another song…' : 'Make a horn from a song…'}<input type="file" accept=".mp3,audio/mpeg" class="hs-file-input" hidden /></label>
      </div>
      <div class="hs-note">Pick the exact section that plays when you score (up to ${MAX_CLIP_SEC} s). Saved horns are heard by everyone in online matches. Only upload audio you have the rights to share.</div>
      ${editor}
      <div class="hs-msg" role="status">${esc(this.msg)}</div>
      ${galleryHtml}`;

    this.bind();
    this.drawWaves();
  }

  private bind(): void {
    const root = this.root!;
    root.querySelector<HTMLInputElement>('.hs-file-input')?.addEventListener('change', (e) => {
      const file = (e.target as HTMLInputElement).files?.[0];
      if (file) void this.loadFile(file);
    });
    root.querySelector<HTMLInputElement>('.hs-start')?.addEventListener('input', (e) => {
      this.start = Number((e.target as HTMLInputElement).value);
      this.selectionChanged();
    });
    root.querySelector<HTMLInputElement>('.hs-dur')?.addEventListener('input', (e) => {
      this.dur = Number((e.target as HTMLInputElement).value);
      this.clampSel();
      this.selectionChanged(true);
    });
    root.querySelector('.hs-play')?.addEventListener('click', () => (this.stopPreview ? this.stop() : this.play()));
    root.querySelector<HTMLInputElement>('.hs-name')?.addEventListener('input', (e) => (this.clipName = (e.target as HTMLInputElement).value));
    root.querySelector<HTMLInputElement>('.hs-share-box')?.addEventListener('change', (e) => (this.share = (e.target as HTMLInputElement).checked));
    root.querySelector('.hs-save')?.addEventListener('click', () => void this.save(true));
    root.querySelector('.hs-local')?.addEventListener('click', () => void this.save(false));
    root.querySelector('.hs-signin')?.addEventListener('click', () => this.cb.onSignIn());
    root.querySelectorAll('.hs-refresh').forEach((b) => b.addEventListener('click', () => void this.refreshGallery(true)));
    root.querySelector<HTMLInputElement>('.hs-filter')?.addEventListener('input', (e) => {
      this.filter = (e.target as HTMLInputElement).value;
      const pos = (e.target as HTMLInputElement).selectionStart ?? this.filter.length;
      this.render();
      const el = this.root?.querySelector<HTMLInputElement>('.hs-filter');
      el?.focus();
      el?.setSelectionRange(pos, pos);
    });
    root.querySelectorAll<HTMLButtonElement>('[data-play]').forEach((b) => b.addEventListener('click', () => this.cb.playClip(b.dataset.play!)));
    root.querySelectorAll<HTMLButtonElement>('[data-equip]').forEach((b) =>
      b.addEventListener('click', () => {
        this.cb.equip(hornFromClipId(b.dataset.equip!));
      })
    );
    root.querySelectorAll<HTMLButtonElement>('[data-del]').forEach((b) =>
      b.addEventListener('click', async () => {
        const id = b.dataset.del!;
        if (!window.confirm('Delete this horn from your account?')) return;
        const ok = await deleteClip(id);
        this.setMsg(ok ? 'Horn deleted.' : 'Could not delete that horn.');
        if (ok && clipIdFromHorn(this.cb.equipped()) === id) this.cb.equip('stadium');
        void this.refreshGallery();
      })
    );
    for (const c of root.querySelectorAll<HTMLCanvasElement>('.hs-overview, .hs-detail')) {
      c.addEventListener('pointerdown', (e) => this.onPointerDown(e, c));
      c.addEventListener('pointermove', (e) => this.onPointerMove(e));
      c.addEventListener('pointerup', () => (this.drag = null));
      c.addEventListener('pointercancel', () => (this.drag = null));
    }
  }

  private async loadFile(file: File): Promise<void> {
    if (!/\.mp3$/i.test(file.name) && file.type !== 'audio/mpeg') {
      this.setMsg('Only MP3 files are accepted.');
      return;
    }
    if (file.size > 30 * 1024 * 1024) {
      this.setMsg('That MP3 is too big (30 MB max).');
      return;
    }
    const ctx = this.cb.getContext();
    if (!ctx) {
      this.setMsg('Audio is not available in this browser.');
      return;
    }
    this.stop();
    this.setMsg('Reading song…');
    try {
      const ab = await file.arrayBuffer();
      if (!looksLikeMp3(new Uint8Array(ab, 0, Math.min(ab.byteLength, 4)))) throw new Error('not mp3');
      const buf = await ctx.decodeAudioData(ab);
      this.buf = buf;
      this.fileName = file.name;
      this.clipName = file.name.replace(/\.[a-z0-9]+$/i, '').slice(0, 40);
      this.dur = Math.min(6, buf.duration);
      // start on the loudest stretch, a decent guess at the chorus / drop
      this.peaks = waveformPeaks(buf, 1600);
      this.start = this.guessHighlight();
      this.msg = 'Drag the highlighted window to pick your section.';
    } catch {
      this.buf = null;
      this.msg = 'Could not read that file. Make sure it is a real MP3.';
    }
    this.render();
  }

  private guessHighlight(): number {
    const buf = this.buf!;
    const p = this.peaks!;
    const bins = p.length;
    const win = Math.max(1, Math.round((this.dur / buf.duration) * bins));
    let best = 0;
    let bestE = -1;
    let e = 0;
    for (let i = 0; i < bins; i++) {
      e += p[i];
      if (i >= win) e -= p[i - win];
      // skip the first few seconds of intro
      if (i >= win && (i - win) / bins * buf.duration > 4 && e > bestE) {
        bestE = e;
        best = i - win + 1;
      }
    }
    return Math.max(0, Math.min(buf.duration - this.dur, (best / bins) * buf.duration));
  }

  private clampSel(): void {
    const total = this.buf?.duration ?? 0;
    this.dur = Math.max(Math.min(MIN_CLIP_SEC, total), Math.min(MAX_CLIP_SEC, this.dur, total));
    this.start = Math.max(0, Math.min(total - this.dur, this.start));
  }

  private selectionChanged(durChanged = false): void {
    this.clampSel();
    const root = this.root;
    if (!root) return;
    const range = root.querySelector('.hs-range');
    if (range) range.textContent = `${fmtTime(this.start)} → ${fmtTime(this.start + this.dur)}`;
    const len = root.querySelector('.hs-len');
    if (len) len.textContent = `${this.dur.toFixed(1)} s`;
    const st = root.querySelector<HTMLInputElement>('.hs-start');
    if (st) {
      if (durChanged) st.max = Math.max(0, (this.buf?.duration ?? 0) - this.dur).toFixed(2);
      st.value = this.start.toFixed(2);
    }
    const du = root.querySelector<HTMLInputElement>('.hs-dur');
    if (du) du.value = this.dur.toFixed(1);
    this.drawWaves();
  }

  /** zoomed window shown in the detail view */
  private detailRange(): [number, number] {
    const total = this.buf!.duration;
    const span = Math.min(total, 22);
    const c = this.start + this.dur / 2;
    const a = Math.max(0, Math.min(total - span, c - span / 2));
    return [a, a + span];
  }

  private drawWaves(): void {
    const root = this.root;
    if (!root || !this.buf || !this.peaks) return;
    const total = this.buf.duration;
    const playT = this.stopPreview ? this.start + (performance.now() - this.previewT0) / 1000 : -1;
    const draw = (c: HTMLCanvasElement | null, t0: number, t1: number, edges: boolean) => {
      if (!c) return;
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = Math.max(10, c.clientWidth);
      const h = c.height / (c.dataset.dpr ? Number(c.dataset.dpr) : 1);
      if (c.width !== Math.round(w * dpr)) {
        c.width = Math.round(w * dpr);
        c.height = Math.round(h * dpr);
        c.dataset.dpr = String(dpr);
      }
      const g = c.getContext('2d')!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      g.fillStyle = 'rgba(255,255,255,0.05)';
      g.fillRect(0, 0, w, h);
      const p = this.peaks!;
      const sx = (t: number) => ((t - t0) / (t1 - t0)) * w;
      const selA = sx(this.start);
      const selB = sx(this.start + this.dur);
      for (let x = 0; x < w; x++) {
        const t = t0 + (x / w) * (t1 - t0);
        const tn = t0 + ((x + 1) / w) * (t1 - t0);
        const b0 = Math.floor((t / total) * p.length);
        const b1 = Math.max(b0 + 1, Math.floor((tn / total) * p.length));
        let pk = 0;
        for (let b = b0; b < b1 && b < p.length; b++) pk = Math.max(pk, p[b]);
        const bh = Math.max(1, pk * (h - 6));
        g.fillStyle = x >= selA && x <= selB ? '#ffb224' : 'rgba(238,236,231,0.38)';
        g.fillRect(x, (h - bh) / 2, 1, bh);
      }
      g.fillStyle = 'rgba(255,178,36,0.12)';
      g.fillRect(selA, 0, selB - selA, h);
      g.strokeStyle = '#ffb224';
      g.lineWidth = edges ? 2 : 1.5;
      g.strokeRect(selA + 0.5, 0.5, Math.max(1, selB - selA - 1), h - 1);
      if (edges) {
        g.fillStyle = '#eeece7';
        for (const ex of [selA, selB]) g.fillRect(ex - 3, h / 2 - 12, 6, 24);
      }
      if (playT >= 0) {
        g.fillStyle = '#ffffff';
        g.fillRect(sx(playT) - 1, 0, 2, h);
      }
    };
    draw(root.querySelector('.hs-overview'), 0, total, false);
    const [a, b] = this.detailRange();
    draw(root.querySelector('.hs-detail'), a, b, true);
  }

  private timeAt(c: HTMLCanvasElement, clientX: number): number {
    const r = c.getBoundingClientRect();
    const f = Math.max(0, Math.min(1, (clientX - r.left) / Math.max(1, r.width)));
    if (c.classList.contains('hs-overview')) return f * this.buf!.duration;
    const [a, b] = this.detailRange();
    return a + f * (b - a);
  }

  private onPointerDown(e: PointerEvent, c: HTMLCanvasElement): void {
    if (!this.buf) return;
    c.setPointerCapture(e.pointerId);
    const t = this.timeAt(c, e.clientX);
    if (c.classList.contains('hs-overview')) {
      this.drag = { mode: 'overview', x0: e.clientX, s0: this.start, d0: this.dur, canvas: c };
      this.start = t - this.dur / 2;
      this.selectionChanged();
      return;
    }
    const r = c.getBoundingClientRect();
    const [a, b] = this.detailRange();
    const pxPerSec = r.width / (b - a);
    const edgeL = Math.abs((t - this.start) * pxPerSec);
    const edgeR = Math.abs((t - (this.start + this.dur)) * pxPerSec);
    let mode: 'move' | 'left' | 'right' = 'move';
    if (edgeL < 10) mode = 'left';
    else if (edgeR < 10) mode = 'right';
    else if (t < this.start || t > this.start + this.dur) {
      this.start = t - this.dur / 2;
      this.selectionChanged();
    }
    // freeze the zoom window while dragging so the waveform doesn't slide under the cursor
    this.drag = { mode, x0: e.clientX, s0: this.start, d0: this.dur, canvas: c };
    this.frozenDetail = this.detailRange();
  }

  private frozenDetail: [number, number] | null = null;

  private onPointerMove(e: PointerEvent): void {
    const d = this.drag;
    if (!d || !this.buf) return;
    if (d.mode === 'overview') {
      this.start = this.timeAt(d.canvas, e.clientX) - this.dur / 2;
      this.selectionChanged();
      return;
    }
    const r = d.canvas.getBoundingClientRect();
    const [a, b] = this.frozenDetail ?? this.detailRange();
    const dt = ((e.clientX - d.x0) / Math.max(1, r.width)) * (b - a);
    if (d.mode === 'move') this.start = d.s0 + dt;
    else if (d.mode === 'left') {
      const end = d.s0 + d.d0;
      this.start = Math.min(end - MIN_CLIP_SEC, Math.max(end - MAX_CLIP_SEC, d.s0 + dt));
      this.dur = end - this.start;
    } else {
      this.dur = Math.max(MIN_CLIP_SEC, Math.min(MAX_CLIP_SEC, d.d0 + dt));
    }
    this.selectionChanged(d.mode !== 'move');
  }

  private play(): void {
    if (!this.buf) return;
    this.stop();
    this.stopPreview = this.cb.previewSection(this.buf, this.start, this.dur);
    this.previewT0 = performance.now();
    const btn = this.root?.querySelector('.hs-play');
    if (btn) btn.textContent = '■ Stop';
    const tick = () => {
      if (!this.stopPreview) return;
      if (performance.now() - this.previewT0 > this.dur * 1000) {
        this.stop();
        return;
      }
      this.drawWaves();
      this.raf = requestAnimationFrame(tick);
    };
    this.raf = requestAnimationFrame(tick);
  }

  private stop(): void {
    cancelAnimationFrame(this.raf);
    if (this.stopPreview) {
      this.stopPreview();
      this.stopPreview = null;
    }
    const btn = this.root?.querySelector('.hs-play');
    if (btn) btn.textContent = '▶ Play section';
    this.drawWaves();
  }

  private async save(toAccount: boolean): Promise<void> {
    if (!this.buf || this.busy) return;
    const ctx = this.cb.getContext();
    if (!ctx) return;
    this.stop();
    this.busy = true;
    this.render();
    const name = this.clipName.trim() || 'My horn';
    try {
      this.setMsg('Encoding your clip…');
      const blob = await encodeSection(ctx, this.buf, this.start, this.dur, (p) => this.setMsg(`Encoding your clip… ${Math.round(p * 100)}%`));
      if (toAccount) {
        if (blob.size > HORN_MAX_BYTES) {
          this.setMsg(`That clip came out too big (${Math.round(blob.size / 1024)} KB, max ${HORN_MAX_BYTES / 1024} KB). Make it shorter.`);
          this.busy = false;
          this.render();
          return;
        }
        this.setMsg('Uploading…');
        const res = await uploadClip(blob, { name, durationMs: this.dur * 1000, isPublic: this.share, by: this.cb.displayName() });
        if (!res.ok) {
          this.setMsg(res.message);
        } else {
          this.cb.equip(hornFromClipId(res.clip.id));
          this.msg = `Saved “${res.clip.name}” to your account${this.share ? ' and shared it in the gallery' : ''}. Equipped!`;
          await this.refreshGallery();
        }
      } else {
        const res = await saveCustomHorn(blob, name);
        if (res.ok) this.cb.equip('custom');
        this.msg = res.message;
      }
    } catch {
      this.msg = 'Something went wrong while saving your horn.';
    }
    this.busy = false;
    this.render();
  }
}

/** ID3 tag or an MPEG audio frame header */
function looksLikeMp3(b: Uint8Array): boolean {
  if (b.length < 3) return false;
  if (b[0] === 0x49 && b[1] === 0x44 && b[2] === 0x33) return true;
  return b[0] === 0xff && (b[1] & 0xe0) === 0xe0;
}
