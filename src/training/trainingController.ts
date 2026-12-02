import { RocketSimClient, SimSnapshot } from '../physics/simClient';
import { TRAINING_PACKS, TrainingPack } from './trainingPacks';

export interface TrainingCallbacks {
  /** A shot was placed (camera should snap, trails clear) */
  onShotLoaded: () => void;
  onResult: (success: boolean) => void;
  onExit: () => void;
}

type ShotResult = 'pending' | 'success' | 'fail';

/**
 * Runs a training pack in free play: places each shot, times it, decides success/failure,
 * and shows a small overlay plus an end-of-pack summary.
 */
export class TrainingController {
  public pack: TrainingPack | null = null;
  private index = 0;
  private results: ShotResult[] = [];
  private shotTime = 0;
  private resolvedAt = -1;
  private el: HTMLElement;

  constructor(parent: HTMLElement, private readonly sim: RocketSimClient, private readonly cb: TrainingCallbacks) {
    this.el = document.createElement('div');
    this.el.className = 'training-overlay hidden';
    parent.appendChild(this.el);
  }

  get isActive(): boolean {
    return this.pack !== null;
  }

  /** True while the end-of-pack summary is showing (driving paused) */
  get showingSummary(): boolean {
    return this.pack !== null && this.index >= this.pack.shots.length;
  }

  start(packId: string): boolean {
    const pack = TRAINING_PACKS.find((p) => p.id === packId);
    if (!pack) return false;
    this.pack = pack;
    this.index = 0;
    this.results = pack.shots.map(() => 'pending');
    this.sim.setGameMode('soccar');
    this.sim.setInfiniteBoost(false);
    return this.loadShot();
  }

  stop(): void {
    this.pack = null;
    this.el.classList.add('hidden');
  }

  restartShot(): void {
    if (!this.pack || this.showingSummary) return;
    this.results[this.index] = 'pending';
    this.loadShot();
  }

  private loadShot(): boolean {
    const pack = this.pack;
    if (!pack) return false;
    const shot = pack.shots[this.index];
    this.sim.clearGoal();
    const okCar = this.sim.setCarState(shot.car.pos, shot.car.yaw, shot.car.vel ?? [0, 0, 0], shot.car.boost ?? 100);
    const okBall = this.sim.setBallState(shot.ball.pos, shot.ball.vel, shot.ball.angVel ?? [0, 0, 0]);
    if (!okCar || !okBall) {
      this.el.classList.remove('hidden');
      this.el.innerHTML = `<div class="training-title">Training needs the latest physics build — hard refresh the page.</div>`;
      this.pack = null;
      return false;
    }
    this.shotTime = 0;
    this.resolvedAt = -1;
    this.cb.onShotLoaded();
    this.render();
    return true;
  }

  private resolve(success: boolean): void {
    if (!this.pack || this.resolvedAt >= 0) return;
    this.results[this.index] = success ? 'success' : 'fail';
    this.resolvedAt = this.shotTime;
    this.cb.onResult(success);
    this.render();
  }

  /** Call every frame after the sim has stepped. */
  update(st: SimSnapshot, dt: number): void {
    const pack = this.pack;
    if (!pack || this.showingSummary) return;
    this.shotTime += dt;
    const shot = pack.shots[this.index];

    if (this.resolvedAt < 0) {
      const scoredOrange = st.goalScoredTeam === 1; // ball in the orange (+Y) net
      const scoredBlue = st.goalScoredTeam === 0;
      if (pack.kind === 'goalie') {
        if (scoredBlue) this.resolve(false);
        else if (scoredOrange || this.shotTime >= shot.timeLimit) this.resolve(true);
        // Ball cleared well up the field = save
        else if (st.ballPosRL[1] > -1500 && st.ballVelRL[1] > 300 && this.shotTime > 0.6) this.resolve(true);
      } else {
        if (scoredOrange) this.resolve(true);
        else if (scoredBlue || this.shotTime >= shot.timeLimit) this.resolve(false);
      }
      if (Math.floor(this.shotTime * 4) !== Math.floor((this.shotTime - dt) * 4)) this.render();
    } else if (this.shotTime - this.resolvedAt > 1.6) {
      this.index++;
      if (this.index >= pack.shots.length) this.renderSummary();
      else this.loadShot();
    }
  }

  private render(): void {
    const pack = this.pack;
    if (!pack) return;
    const shot = pack.shots[this.index];
    const left = Math.max(0, shot.timeLimit - this.shotTime);
    const pips = this.results
      .map((r, i) => `<span class="tr-pip ${r} ${i === this.index ? 'current' : ''}"></span>`)
      .join('');
    const status =
      this.results[this.index] === 'success'
        ? `<span class="tr-flash ok">${pack.kind === 'goalie' ? 'SAVED!' : 'GOAL!'}</span>`
        : this.results[this.index] === 'fail'
          ? `<span class="tr-flash bad">${pack.kind === 'goalie' ? 'CONCEDED' : 'MISSED'}</span>`
          : `<span class="tr-time">${left.toFixed(1)}s</span>`;
    this.el.classList.remove('hidden');
    this.el.innerHTML = `
      <div class="training-title">${pack.name}</div>
      <div class="training-row">
        <span>Shot ${this.index + 1}/${pack.shots.length}</span>
        ${status}
      </div>
      <div class="tr-pips">${pips}</div>
      <div class="training-hint"><kbd>R</kbd> retry shot · <button class="tr-link" id="tr-exit">Exit</button></div>
    `;
    this.el.querySelector('#tr-exit')?.addEventListener('click', () => this.cb.onExit());
  }

  private renderSummary(): void {
    const pack = this.pack;
    if (!pack) return;
    const made = this.results.filter((r) => r === 'success').length;
    const pct = Math.round((made / pack.shots.length) * 100);
    const grade = pct >= 90 ? 'Elite' : pct >= 70 ? 'Great' : pct >= 50 ? 'Solid' : pct >= 25 ? 'Getting there' : 'Keep practising';
    this.el.classList.remove('hidden');
    this.el.innerHTML = `
      <div class="training-title">${pack.name} — complete</div>
      <div class="training-score">${made}/${pack.shots.length} <span>${grade}</span></div>
      <div class="tr-pips">${this.results.map((r) => `<span class="tr-pip ${r}"></span>`).join('')}</div>
      <div class="training-actions">
        <button class="hud-chip hud-chip-primary" id="tr-retry">Retry pack</button>
        <button class="hud-chip" id="tr-exit">Back to free play</button>
      </div>
    `;
    this.el.querySelector('#tr-retry')?.addEventListener('click', () => this.start(pack.id));
    this.el.querySelector('#tr-exit')?.addEventListener('click', () => this.cb.onExit());
  }
}
