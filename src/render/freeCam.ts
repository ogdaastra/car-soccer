import * as THREE from 'three';
import { RL_CONST } from '../physics/constants';

/**
 * A fly-anywhere camera, shared by photo mode and the replay free camera.
 *
 * Keyboard: WASD / arrows move, E rises, Q or C sink, Shift goes fast, Alt goes slow.
 * Mouse: drag to look, wheel to zoom (field of view). Touch: one finger looks, two fingers move.
 * Gamepad: left stick moves, right stick looks, triggers rise and sink.
 *
 * With noclip off the camera stays inside the arena (walls, floor, ceiling, goal boxes).
 * Works in three.js space, where 1 unit = 1 UU and x = -RL x, y = RL z, z = -RL y.
 */
export class FreeCam {
  active = false;
  noclip = false;
  /** vertical field of view, in degrees */
  fov = 70;
  readonly position = new THREE.Vector3();
  yaw = 0;
  pitch = 0;

  private keys = new Set<string>();
  private vel = new THREE.Vector3();
  private dragging: { id: number; x: number; y: number } | null = null;
  private touches = new Map<number, { x: number; y: number }>();
  private lookDX = 0;
  private lookDY = 0;
  private moveTouch = new THREE.Vector2();
  private readonly fwd = new THREE.Vector3();
  private readonly right = new THREE.Vector3();
  private readonly wish = new THREE.Vector3();

  constructor(surface: HTMLElement) {
    window.addEventListener('keydown', (e) => {
      if (!this.active || this.isTyping(e)) return;
      this.keys.add(e.code);
      if (/^(Key[WASDQEC]|Arrow|Shift|Alt)/.test(e.code)) e.preventDefault();
    });
    window.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());

    surface.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      if (e.pointerType === 'touch') {
        this.touches.set(e.pointerId, { x: e.clientX, y: e.clientY });
      } else if (!this.dragging) {
        this.dragging = { id: e.pointerId, x: e.clientX, y: e.clientY };
      }
      surface.setPointerCapture?.(e.pointerId);
      e.preventDefault();
    });
    surface.addEventListener('pointermove', (e) => {
      if (!this.active) return;
      if (e.pointerType === 'touch') {
        const t = this.touches.get(e.pointerId);
        if (!t) return;
        const dx = e.clientX - t.x;
        const dy = e.clientY - t.y;
        t.x = e.clientX;
        t.y = e.clientY;
        if (this.touches.size >= 2) {
          // two fingers: drag to move (averaged over both fingers)
          this.moveTouch.x += dx / this.touches.size;
          this.moveTouch.y += dy / this.touches.size;
        } else {
          this.lookDX += dx;
          this.lookDY += dy;
        }
        return;
      }
      if (!this.dragging || this.dragging.id !== e.pointerId) return;
      this.lookDX += e.clientX - this.dragging.x;
      this.lookDY += e.clientY - this.dragging.y;
      this.dragging.x = e.clientX;
      this.dragging.y = e.clientY;
    });
    const end = (e: PointerEvent) => {
      this.touches.delete(e.pointerId);
      if (this.dragging?.id === e.pointerId) this.dragging = null;
    };
    surface.addEventListener('pointerup', end);
    surface.addEventListener('pointercancel', end);
    surface.addEventListener(
      'wheel',
      (e) => {
        if (!this.active) return;
        this.fov = THREE.MathUtils.clamp(this.fov + Math.sign(e.deltaY) * 3, 15, 110);
        e.preventDefault();
      },
      { passive: false }
    );
  }

  private isTyping(e: KeyboardEvent): boolean {
    const t = e.target;
    return t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement || t instanceof HTMLSelectElement;
  }

  /** Start from wherever the game camera is looking. */
  startFrom(camera: THREE.PerspectiveCamera): void {
    this.position.copy(camera.position);
    camera.getWorldDirection(this.fwd);
    this.yaw = Math.atan2(-this.fwd.x, -this.fwd.z);
    this.pitch = Math.asin(THREE.MathUtils.clamp(this.fwd.y, -1, 1));
    this.fov = THREE.MathUtils.clamp(camera.fov, 15, 110);
    this.vel.set(0, 0, 0);
    this.keys.clear();
    this.touches.clear();
    this.dragging = null;
    this.lookDX = this.lookDY = 0;
    this.moveTouch.set(0, 0);
    this.clampToArena();
  }

  setActive(on: boolean): void {
    if (on === this.active) return;
    this.active = on;
    if (!on) {
      this.keys.clear();
      this.touches.clear();
      this.dragging = null;
    }
  }

  update(camera: THREE.PerspectiveCamera, dt: number): void {
    dt = Math.min(dt, 0.1);
    const pad = this.readPad();

    // look
    const lookSpeed = 0.0032 * (this.fov / 70);
    this.yaw -= this.lookDX * lookSpeed + pad.lookX * 2.4 * dt * (this.fov / 70);
    this.pitch -= this.lookDY * lookSpeed + pad.lookY * 1.8 * dt * (this.fov / 70);
    this.lookDX = this.lookDY = 0;
    const k = this.keys;
    if (k.has('KeyJ')) this.yaw += 1.6 * dt;
    if (k.has('KeyL')) this.yaw -= 1.6 * dt;
    if (k.has('KeyI')) this.pitch += 1.2 * dt;
    if (k.has('KeyK')) this.pitch -= 1.2 * dt;
    this.pitch = THREE.MathUtils.clamp(this.pitch, -1.55, 1.55);

    // move
    this.fwd.set(-Math.sin(this.yaw) * Math.cos(this.pitch), Math.sin(this.pitch), -Math.cos(this.yaw) * Math.cos(this.pitch));
    this.right.set(Math.cos(this.yaw), 0, -Math.sin(this.yaw));
    const f = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0) - pad.moveY - this.moveTouch.y * 0.02;
    const r = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0) + pad.moveX + this.moveTouch.x * 0.02;
    const u = (k.has('KeyE') ? 1 : 0) - (k.has('KeyQ') || k.has('KeyC') ? 1 : 0) + pad.up;
    this.moveTouch.set(0, 0);
    this.wish.set(0, 0, 0).addScaledVector(this.fwd, f).addScaledVector(this.right, r);
    this.wish.y += u;
    if (this.wish.lengthSq() > 1) this.wish.normalize();
    const speed = k.has('ShiftLeft') || k.has('ShiftRight') || pad.fast ? 2600 : k.has('AltLeft') || k.has('AltRight') ? 220 : 900;
    // smooth acceleration and glide, so moving shots look like a camera dolly
    const blend = 1 - Math.exp(-dt * 6);
    this.vel.lerp(this.wish.multiplyScalar(speed), blend);
    this.position.addScaledVector(this.vel, dt);
    if (!this.noclip) this.clampToArena();

    camera.position.copy(this.position);
    camera.up.set(0, 1, 0);
    camera.lookAt(this.position.x + this.fwd.x, this.position.y + this.fwd.y, this.position.z + this.fwd.z);
    if (Math.abs(camera.fov - this.fov) > 0.01) {
      camera.fov = this.fov;
      camera.updateProjectionMatrix();
    }
  }

  /** Keep the camera inside the field: walls, floor, ceiling, and the goal boxes at each end. */
  private clampToArena(): void {
    const m = 40;
    const p = this.position;
    const halfX = RL_CONST.ARENA_EXTENT_X - m;
    const halfZ = RL_CONST.ARENA_EXTENT_Y - m;
    p.y = THREE.MathUtils.clamp(p.y, 18, RL_CONST.ARENA_HEIGHT - m);
    const inGoalMouth = Math.abs(p.x) < RL_CONST.GOAL_HALF_WIDTH - m && p.y < RL_CONST.GOAL_HEIGHT - m;
    if (Math.abs(p.z) > halfZ) {
      if (inGoalMouth) {
        p.z = THREE.MathUtils.clamp(p.z, -(halfZ + RL_CONST.GOAL_DEPTH), halfZ + RL_CONST.GOAL_DEPTH);
      } else {
        // behind the goal line but outside the mouth: inside the goal box keep its walls,
        // otherwise push back onto the field
        const insideBox = Math.abs(p.x) < RL_CONST.GOAL_HALF_WIDTH + m && p.y < RL_CONST.GOAL_HEIGHT + m;
        if (insideBox) {
          p.x = THREE.MathUtils.clamp(p.x, -(RL_CONST.GOAL_HALF_WIDTH - m), RL_CONST.GOAL_HALF_WIDTH - m);
          p.y = Math.min(p.y, RL_CONST.GOAL_HEIGHT - m);
          p.z = THREE.MathUtils.clamp(p.z, -(halfZ + RL_CONST.GOAL_DEPTH), halfZ + RL_CONST.GOAL_DEPTH);
        } else {
          p.z = THREE.MathUtils.clamp(p.z, -halfZ, halfZ);
        }
      }
    }
    if (Math.abs(p.z) <= halfZ) {
      p.x = THREE.MathUtils.clamp(p.x, -halfX, halfX);
      // the arena's corners are cut at 45 degrees
      const corner = 8064 - 2 * m * Math.SQRT2;
      const s = Math.abs(p.x) + Math.abs(p.z);
      if (s > corner) {
        const over = (s - corner) / 2;
        p.x -= Math.sign(p.x) * over;
        p.z -= Math.sign(p.z) * over;
      }
    }
  }

  private readPad(): { moveX: number; moveY: number; lookX: number; lookY: number; up: number; fast: boolean } {
    const out = { moveX: 0, moveY: 0, lookX: 0, lookY: 0, up: 0, fast: false };
    const pads = navigator.getGamepads?.() ?? [];
    const dz = (v: number) => (Math.abs(v) < 0.15 ? 0 : v);
    for (const gp of pads) {
      if (!gp) continue;
      out.moveX = dz(gp.axes[0] ?? 0);
      out.moveY = dz(gp.axes[1] ?? 0);
      out.lookX = dz(gp.axes[2] ?? 0);
      out.lookY = dz(gp.axes[3] ?? 0);
      out.up = (gp.buttons[7]?.value ?? 0) - (gp.buttons[6]?.value ?? 0);
      out.fast = !!gp.buttons[10]?.pressed;
      break;
    }
    return out;
  }
}
