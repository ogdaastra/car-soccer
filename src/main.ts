import * as THREE from 'three';
import './style.css';
import { RL_CONST } from './physics/constants';
import { RocketSimClient } from './physics/simClient';
import { InputManager } from './input/inputManager';
import { ArenaRenderer, buildStadiumEnvironmentMap } from './render/arenaRenderer';
import { CarRenderer } from './render/carRenderer';
import { BallRenderer } from './render/ballRenderer';
import { VFXManager } from './render/vfxManager';
import { CameraController } from './render/cameraController';
import { HudController } from './ui/hud';
import { SettingsDrawer, LabState } from './ui/settingsDrawer';

// Synthesized Web Audio cues (ball hit thud, jump/dodge pop, supersonic boom, boost thruster, pad pickup, goal fanfare)
class SoundEngine {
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
    // Filtered pink-ish noise rocket thruster + subtle low sub harmonic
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
    gain.gain.setValueAtTime(0.08 + intensity01 * 0.24, now);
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

  playGoal(): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    // Deep explosion sub drop + triumphant stadium horn triad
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
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const hudRoot = document.getElementById('hud-root') as HTMLElement;
  const drawerRoot = document.getElementById('drawer-root') as HTMLElement;
  const loadingOverlay = document.getElementById('loading-overlay') as HTMLElement;
  const loadingStatus = document.getElementById('loading-status') as HTMLElement;

  // 1. Initialize exact Bullet 3.24 + RocketSim Replay-Parity WASM physics engine
  const sim = new RocketSimClient();
  let arenaGeom;
  try {
    loadingStatus.textContent = 'Initializing 120Hz Replay-Parity Bullet 3.24 & DFH Stadium BVH…';
    arenaGeom = await sim.init();
  } catch (err) {
    loadingStatus.textContent = `Physics WASM failed to load: ${String(err)}`;
    console.error(err);
    return;
  }

  // 2. Three.js WebGL Scene Setup with PBR PMREM Stadium Lighting
  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    powerPreference: 'high-performance',
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x091526);
  scene.fog = new THREE.FogExp2(0x11243d, 0.000042);

  // Glossy PMREM stadium floodlight reflections for metallic clearcoat car paint, rims, and ball!
  scene.environment = buildStadiumEnvironmentMap(renderer);

  const camera = new THREE.PerspectiveCamera(
    75,
    window.innerWidth / window.innerHeight,
    8,
    24000
  );

  // Stadium twilight/floodlight 3-point + team endzone lighting rig
  const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1a3829, 1.15);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfff4e6, 1.45);
  sunLight.position.set(-2800, 3900, -2600);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 500;
  sunLight.shadow.camera.far = 11000;
  sunLight.shadow.camera.left = -4600;
  sunLight.shadow.camera.right = 4600;
  sunLight.shadow.camera.top = 5600;
  sunLight.shadow.camera.bottom = -5600;
  sunLight.shadow.bias = -0.00045;
  scene.add(sunLight);

  const fillLight = new THREE.DirectionalLight(0xbfe0ff, 0.78);
  fillLight.position.set(2600, 3100, 2200);
  scene.add(fillLight);

  const blueAccent = new THREE.PointLight(0x38bdf8, 2.2, 5400, 1.15);
  blueAccent.position.set(0, 880, 4950);
  scene.add(blueAccent);

  const orangeAccent = new THREE.PointLight(0xf97316, 2.2, 5400, 1.15);
  orangeAccent.position.set(0, 880, -4950);
  scene.add(orangeAccent);

  const arenaRenderer = new ArenaRenderer(arenaGeom);
  scene.add(arenaRenderer.group);

  const carRenderer = new CarRenderer(scene);
  const ballRenderer = new BallRenderer(scene);
  const vfxManager = new VFXManager(scene);
  const cameraController = new CameraController();
  const sound = new SoundEngine();

  // 3. State & UI Wiring
  let timeScale = 1.0;
  let goalResetTimer = -1;
  let lastHitTickSeen = 0;
  let prevHasJumped = false;
  let prevHasSecond = false;
  let prevSupersonic = false;
  let prevGoalTeam = -1;

  const labState: LabState = {
    carBodyIndex: 0,
    carPaintIndex: 0,
    infiniteBoost: true,
    timeScale: 1.0,
    debugHitbox: false,
    debugArenaWireframe: false,
    showTelemetry: false,
    soundEnabled: true,
    camera: { ...cameraController.settings },
    input: {
      deadzoneShape: 'cross',
      controllerDeadzone: 0.07,
      dodgeDeadzone: 0.5,
      steerSensitivity: 1.3,
      aerialSensitivity: 1.3,
      mouseButtonsEnabled: true,
    },
  };

  let drawer!: SettingsDrawer;
  let input!: InputManager;

  const setDebugOverlay = (val: boolean) => {
    labState.debugHitbox = val;
    carRenderer.setDebugVisible(val);
    ballRenderer.setDebugVisible(val);
    drawer.syncDebugToggle(val);
  };

  const resetFreePlay = (preset = 5) => {
    goalResetTimer = -1;
    prevGoalTeam = -1;
    prevSupersonic = false;
    sim.resetKickoff(preset);
    vfxManager.clearTrails();
    cameraController.snapToState(sim.state, camera);
  };

  const triggerFreeplayAction = (actionId: number) => {
    goalResetTimer = -1;
    prevGoalTeam = -1;
    sim.freeplayAction(actionId);
    if (actionId === 5 || actionId === 6) {
      vfxManager.clearTrails();
      cameraController.snapToState(sim.state, camera);
    }
  };

  const toggleDrawer = () => {
    const open = drawer.toggle();
    input.controlsLocked = open;
    if (open) sound.setBoosting(false);
  };

  const hud = new HudController(hudRoot, {
    onFreeplayAction: triggerFreeplayAction,
    onReset: () => resetFreePlay(5),
    onToggleBallCam: () => cameraController.toggleBallCam(),
    onToggleDebug: () => setDebugOverlay(!labState.debugHitbox),
    onToggleDrawer: toggleDrawer,
  });

  input = new InputManager(canvas, {
    onToggleBallCam: () => cameraController.toggleBallCam(),
    onReset: () => resetFreePlay(5),
    onFreeplayAction: triggerFreeplayAction,
    onToggleDrawer: toggleDrawer,
    onToggleDebug: () => setDebugOverlay(!labState.debugHitbox),
  });
  input.settings = { ...labState.input };

  drawer = new SettingsDrawer(drawerRoot, labState, {
    onSelectBody: (idx) => sim.setCarBody(idx),
    onSelectPaint: (idx) => carRenderer.setPaintPreset(idx),
    onInfiniteBoostChange: (val) => sim.setInfiniteBoost(val),
    onTimeScaleChange: (scale) => {
      timeScale = scale;
    },
    onDebugHitboxChange: (val) => setDebugOverlay(val),
    onDebugArenaChange: (val) => arenaRenderer.setDebugWireframe(val),
    onTelemetryChange: (val) => hud.setTelemetryVisible(val),
    onSoundChange: (val) => {
      sound.enabled = val;
      if (!val) sound.setBoosting(false);
    },
    onCameraChange: (cam) => {
      cameraController.settings = cam;
    },
    onInputChange: (inp) => {
      input.settings = inp;
      sim.setDodgeDeadzone(inp.dodgeDeadzone);
    },
    onKickoffPreset: (preset) => resetFreePlay(preset),
    onFreeplayAction: (actionId) => triggerFreeplayAction(actionId),
    onClose: () => {
      drawer.setOpen(false);
      input.controlsLocked = false;
    },
  });

  // Initial snap
  cameraController.snapToState(sim.state, camera);
  carRenderer.update(sim.state, cameraController.ballCam, 0, false);
  ballRenderer.update(sim.state);
  arenaRenderer.updateBoostPads(sim.state.boostPads, 0);

  // Fade out loading screen
  loadingOverlay.classList.add('fade-out');
  setTimeout(() => loadingOverlay.remove(), 400);

  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / window.innerHeight;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
  });

  // 4. Deterministic 120Hz Fixed-Timestep Simulation & Render Loop
  let lastTime = performance.now();
  let accumulator = 0;
  let smoothFps = 60;

  function frame(now: number): void {
    requestAnimationFrame(frame);

    const rawDt = Math.min((now - lastTime) / 1000, 0.05);
    lastTime = now;
    if (rawDt > 0.0005) {
      smoothFps = smoothFps * 0.92 + (1 / rawDt) * 0.08;
    }

    const controls = input.poll();

    if (!drawer.isOpen) {
      sim.setControls(controls);
      accumulator += rawDt * timeScale;

      let steps = 0;
      const maxStepsPerFrame = 8;
      while (accumulator >= RL_CONST.DT && steps < maxStepsPerFrame) {
        sim.step(1);
        accumulator -= RL_CONST.DT;
        steps++;
      }
      if (steps === maxStepsPerFrame) {
        accumulator = 0;
      }

      const st = sim.state;

      // Audio & VFX triggers on exact 120Hz physics events
      if (st.lastBallHitTick > lastHitTickSeen) {
        lastHitTickSeen = st.lastBallHitTick;
        const extraSpd = Math.hypot(
          st.lastBallHitExtraVel[0],
          st.lastBallHitExtraVel[1],
          st.lastBallHitExtraVel[2]
        );
        const intensity = Math.min(extraSpd / 1900, 1);
        sound.playBallHit(intensity);
        vfxManager.triggerBallHit(st, intensity);
        if (intensity > 0.55) {
          cameraController.triggerShake(intensity * 6.5);
        }
      }
      if (st.hasJumped && !prevHasJumped) {
        sound.playJump(false);
      }
      const hasSecond = st.hasDoubleJumped || st.hasFlipped;
      if (hasSecond && !prevHasSecond) {
        sound.playJump(true);
      }
      if (st.isSupersonic && !prevSupersonic) {
        sound.playSupersonicBoom();
      }
      sound.setBoosting(st.isBoosting);
      prevHasJumped = st.hasJumped;
      prevHasSecond = hasSecond;
      prevSupersonic = st.isSupersonic;

      // Auto-reset after goal scored (2.2s celebration with Goal Explosion VFX & camera shake!)
      if (st.goalScoredTeam !== -1 && prevGoalTeam === -1) {
        prevGoalTeam = st.goalScoredTeam;
        goalResetTimer = 2.2;
        sound.playGoal();
        vfxManager.triggerGoalExplosion(st);
        cameraController.triggerShake(15);
      }
      if (goalResetTimer > 0) {
        goalResetTimer -= rawDt;
        if (goalResetTimer <= 0) {
          resetFreePlay(5);
        }
      }
    }

    const st = sim.state;
    const renderDt = drawer.isOpen ? 0 : rawDt * timeScale;
    const isBraking =
      controls.throttle < -0.05 && (st.forwardSpeedUU > 30 || controls.throttle < -0.5);

    carRenderer.update(st, cameraController.ballCam, renderDt, isBraking);
    ballRenderer.update(st);
    arenaRenderer.updateBoostPads(st.boostPads, renderDt);
    vfxManager.update(st, carRenderer, renderDt);
    cameraController.update(
      st,
      camera,
      rawDt,
      input.swivelX,
      input.swivelY,
      input.rearView
    );
    hud.update(st, cameraController.ballCam, input.gamepadConnected, smoothFps, timeScale);

    renderer.render(scene, camera);
  }

  requestAnimationFrame(frame);
}

bootstrap();
