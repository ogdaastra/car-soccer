import * as THREE from 'three';

type ViewPreset = { yaw: number; pitch: number; dist: number; label: string };

/** Car-relative view presets (yaw 0 = looking at the front bumper) */
const PRESETS: Record<string, ViewPreset> = {
  hero: { yaw: 0.72, pitch: 0.2, dist: 390, label: '3/4' },
  front: { yaw: 0, pitch: 0.1, dist: 330, label: 'Front' },
  side: { yaw: Math.PI / 2, pitch: 0.08, dist: 360, label: 'Side' },
  rear: { yaw: Math.PI, pitch: 0.14, dist: 340, label: 'Rear' },
  top: { yaw: 0.3, pitch: 1.35, dist: 420, label: 'Top' },
  wheel: { yaw: 1.15, pitch: -0.02, dist: 190, label: 'Wheel' },
};

/**
 * Still showcase camera for the Garage: the view never drifts on its own.
 * Drag to look around the car, scroll / pinch to zoom, right-drag (or Shift-drag) to pan,
 * double-click to reset, plus one-click view presets. Motion is eased so it feels like a turntable rig.
 */
export class GarageCamera {
  private yaw = PRESETS.hero.yaw;
  private pitch = PRESETS.hero.pitch;
  private dist = PRESETS.hero.dist;
  private pan = new THREE.Vector3();
  private tYaw = this.yaw;
  private tPitch = this.pitch;
  private tDist = this.dist;
  private tPan = new THREE.Vector3();
  private active = false;
  private dragMode: 'none' | 'orbit' | 'pan' = 'none';
  private lastX = 0;
  private lastY = 0;
  private pointers = new Map<number, { x: number; y: number }>();
  private pinchDist = 0;
  private readonly bar: HTMLDivElement;
  /** Projection shift (px) that centres the car in the space the Garage panel leaves free */
  private frameX = 0;
  private frameY = 0;
  private frameDirty = true;
  private viewCam: THREE.PerspectiveCamera | null = null;
  private readonly hint: HTMLDivElement;
  private readonly tmpFwd = new THREE.Vector3();
  private readonly tmpRight = new THREE.Vector3();
  private readonly tmpUp = new THREE.Vector3(0, 1, 0);

  constructor(private readonly canvas: HTMLCanvasElement) {
    this.bar = document.createElement('div');
    this.bar.className = 'garage-view-bar hidden';
    this.bar.setAttribute('role', 'toolbar');
    this.bar.setAttribute('aria-label', 'Garage camera views');
    for (const [key, p] of Object.entries(PRESETS)) {
      const b = document.createElement('button');
      b.type = 'button';
      b.textContent = p.label;
      b.dataset.view = key;
      b.addEventListener('click', () => this.goTo(key));
      this.bar.appendChild(b);
    }
    this.hint = document.createElement('div');
    this.hint.className = 'garage-view-hint';
    this.hint.textContent = 'Drag to look around, scroll to zoom, right-drag to pan, double-click to reset';
    this.bar.appendChild(this.hint);
    document.body.appendChild(this.bar);

    window.addEventListener('resize', () => { this.frameDirty = true; });
    canvas.addEventListener('pointerdown', this.onDown);
    window.addEventListener('pointermove', this.onMove);
    window.addEventListener('pointerup', this.onUp);
    window.addEventListener('pointercancel', this.onUp);
    canvas.addEventListener('wheel', this.onWheel, { passive: false });
    canvas.addEventListener('dblclick', this.onDbl);
    canvas.addEventListener('contextmenu', (e) => {
      if (this.active) e.preventDefault();
    });
  }

  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    this.bar.classList.toggle('hidden', !on);
    this.frameDirty = true;
    if (!on) this.viewCam?.clearViewOffset();
    if (on) {
      // Always open on the hero shot, already settled (no swoop)
      this.snapTo('hero');
    } else {
      this.dragMode = 'none';
      this.pointers.clear();
    }
  }

  goTo(key: string): void {
    const p = PRESETS[key];
    if (!p) return;
    // take the short way round
    let dy = p.yaw - this.tYaw;
    dy = Math.atan2(Math.sin(dy), Math.cos(dy));
    this.tYaw += dy;
    this.tPitch = p.pitch;
    this.tDist = p.dist;
    this.tPan.set(0, 0, 0);
    this.bar.querySelectorAll('button').forEach((b) => b.classList.toggle('active', (b as HTMLElement).dataset.view === key));
  }

  private snapTo(key: string): void {
    this.goTo(key);
    this.yaw = this.tYaw;
    this.pitch = this.tPitch;
    this.dist = this.tDist;
    this.pan.copy(this.tPan);
  }

  private clearPresetHighlight(): void {
    this.bar.querySelectorAll('button.active').forEach((b) => b.classList.remove('active'));
  }

  private onDown = (e: PointerEvent): void => {
    if (!this.active) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      this.pinchDist = Math.hypot(a.x - b.x, a.y - b.y);
      this.dragMode = 'pan';
    } else {
      this.dragMode = e.button === 2 || e.button === 1 || e.shiftKey ? 'pan' : 'orbit';
    }
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    try {
      this.canvas.setPointerCapture(e.pointerId);
    } catch {
      /* ignore */
    }
    e.preventDefault();
  };

  private onMove = (e: PointerEvent): void => {
    if (!this.active || this.dragMode === 'none' || !this.pointers.has(e.pointerId)) return;
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
    if (this.pointers.size === 2) {
      const [a, b] = [...this.pointers.values()];
      const d = Math.hypot(a.x - b.x, a.y - b.y);
      if (this.pinchDist > 0) this.zoomBy(this.pinchDist / Math.max(1, d));
      this.pinchDist = d;
    }
    const dx = e.clientX - this.lastX;
    const dy = e.clientY - this.lastY;
    this.lastX = e.clientX;
    this.lastY = e.clientY;
    this.clearPresetHighlight();
    if (this.dragMode === 'orbit') {
      this.tYaw -= dx * 0.0085;
      this.tPitch = THREE.MathUtils.clamp(this.tPitch + dy * 0.0065, -0.12, 1.45);
    } else {
      const s = this.tDist * 0.0016;
      // pan in the camera's screen plane; tPan is car-local (x = right, z = forward, y = up).
      // Screen-right in car-local coords for a camera at this yaw is (−cos yaw, sin yaw).
      this.tPan.x -= -Math.cos(this.tYaw) * dx * s;
      this.tPan.z -= Math.sin(this.tYaw) * dx * s;
      this.tPan.y = THREE.MathUtils.clamp(this.tPan.y + dy * s, -40, 160);
      this.tPan.x = THREE.MathUtils.clamp(this.tPan.x, -220, 220);
      this.tPan.z = THREE.MathUtils.clamp(this.tPan.z, -220, 220);
    }
  };

  private onUp = (e: PointerEvent): void => {
    this.pointers.delete(e.pointerId);
    if (this.pointers.size === 0) this.dragMode = 'none';
    this.pinchDist = 0;
  };

  private zoomBy(f: number): void {
    this.tDist = THREE.MathUtils.clamp(this.tDist * f, 150, 900);
  }

  private onWheel = (e: WheelEvent): void => {
    if (!this.active) return;
    e.preventDefault();
    this.clearPresetHighlight();
    this.zoomBy(Math.exp(e.deltaY * 0.0012));
  };

  private onDbl = (): void => {
    if (this.active) this.goTo('hero');
  };

  /**
   * Place the camera around the car. Car-local frame comes from the car group's orientation so
   * "Front" always means the front bumper, but the camera itself holds still unless you move it.
   */
  /** Measure the open Garage panel and shift the projection so the car sits in the free space beside / above it. */
  private applyFraming(camera: THREE.PerspectiveCamera): void {
    const w = window.innerWidth;
    const h = window.innerHeight;
    if (this.frameDirty) {
      this.frameDirty = false;
      const panel = document.querySelector<HTMLElement>('.garage-panel:not(.hidden)');
      this.frameX = 0;
      this.frameY = 0;
      if (panel && panel.offsetWidth > 0) {
        // offset* ignores the panel's slide-in transform, so this is its resting position
        const left = panel.offsetLeft;
        const top = panel.offsetTop;
        if (left > w * 0.35 && panel.offsetHeight > h * 0.5) this.frameX = Math.round((w - left) / 2);
        else if (top > h * 0.25) this.frameY = Math.round((h - top) / 2);
      }
      if (this.frameX || this.frameY) camera.setViewOffset(w, h, this.frameX, this.frameY, w, h);
      else camera.clearViewOffset();
    } else if ((this.frameX || this.frameY) && !camera.view?.enabled) {
      camera.setViewOffset(w, h, this.frameX, this.frameY, w, h);
    }
  }

  update(camera: THREE.PerspectiveCamera, car: THREE.Object3D, dt: number): void {
    this.viewCam = camera;
    this.applyFraming(camera);
    const k = 1 - Math.exp(-Math.min(dt, 0.1) * 9);
    this.yaw += (this.tYaw - this.yaw) * k;
    this.pitch += (this.tPitch - this.pitch) * k;
    this.dist += (this.tDist - this.dist) * k;
    this.pan.lerp(this.tPan, k);

    // Car forward (three: −Z local) flattened onto the ground plane
    this.tmpFwd.set(0, 0, -1).applyQuaternion(car.quaternion);
    this.tmpFwd.y = 0;
    if (this.tmpFwd.lengthSq() < 1e-6) this.tmpFwd.set(0, 0, -1);
    this.tmpFwd.normalize();
    this.tmpRight.crossVectors(this.tmpFwd, this.tmpUp).normalize();

    const cp = car.position;
    const cy = Math.cos(this.pitch);
    // yaw 0 = in front of the car looking back at it
    const ox = Math.sin(this.yaw) * cy;
    const oz = Math.cos(this.yaw) * cy;
    const oy = Math.sin(this.pitch);
    const tx = cp.x + this.tmpRight.x * this.pan.x + this.tmpFwd.x * this.pan.z;
    const tz = cp.z + this.tmpRight.z * this.pan.x + this.tmpFwd.z * this.pan.z;
    const ty = cp.y + 28 + this.pan.y;
    camera.position.set(
      tx + (this.tmpFwd.x * oz + this.tmpRight.x * ox) * this.dist,
      Math.max(cp.y + 6, ty + oy * this.dist),
      tz + (this.tmpFwd.z * oz + this.tmpRight.z * ox) * this.dist
    );
    camera.lookAt(tx, ty, tz);
  }
}
