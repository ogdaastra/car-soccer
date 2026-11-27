import * as THREE from 'three';
import './style.css';
import { RL_CONST } from './physics/constants';
import { RocketSimClient } from './physics/simClient';
import { InputManager } from './input/inputManager';
import { ArenaRenderer } from './render/arenaRenderer';
import { CarRenderer } from './render/carRenderer';
import { BallRenderer } from './render/ballRenderer';
import { CameraController } from './render/cameraController';
import { HudController } from './ui/hud';
import { SettingsDrawer, LabState } from './ui/settingsDrawer';

// Subtle procedural Web Audio cues (ball hit thud, jump pop, goal chime, boost hum)
class SoundEngine {
  private ctx: AudioContext | null = null;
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

  playBallHit(intensity01: number): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'triangle';
    const baseFreq = 90 + intensity01 * 140;
    osc.frequency.setValueAtTime(baseFreq, now);
    osc.frequency.exponentialRampToValueAtTime(38, now + 0.12);
    gain.gain.setValueAtTime(0.08 + intensity01 * 0.22, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.13);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.14);
  }

  playJump(isSecond: boolean): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sine';
    osc.frequency.setValueAtTime(isSecond ? 240 : 165, now);
    osc.frequency.exponentialRampToValueAtTime(isSecond ? 440 : 280, now + 0.08);
    gain.gain.setValueAtTime(0.09, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.09);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.1);
  }

  playGoal(): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    [220, 330, 440].forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'sawtooth';
      osc.frequency.setValueAtTime(freq, now + idx * 0.04);
      gain.gain.setValueAtTime(0.07, now + idx * 0.04);
      gain.gain.exponentialRampToValueAtTime(0.001, now + 0.7);
      osc.connect(gain).connect(ctx.destination);
      osc.start(now + idx * 0.04);
      osc.stop(now + 0.72);
    });
  }
}

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const hudRoot = document.getElementById('hud-root') as HTMLElement;
  const drawerRoot = document.getElementById('drawer-root') as HTMLElement;
  const loadingOverlay = document.getElementById('loading-overlay') as HTMLElement;
  const loadingStatus = document.getElementById('loading-status') as HTMLElement;

  // 1. Initialize exact Bullet 3.24 + RocketSim WASM physics engine
  const sim = new RocketSimClient();
  let arenaGeom;
  try {
    loadingStatus.textContent = 'Initializing 120Hz Bullet 3.24 & DFH Stadium BVH…';
    arenaGeom = await sim.init();
  } catch (err) {
    loadingStatus.textContent = `Physics WASM failed to load: ${String(err)}`;
    console.error(err);
    return;
  }

  // 2. Three.js WebGL Scene Setup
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
  renderer.toneMappingExposure = 1.08;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x0f1a2b);
  scene.fog = new THREE.Fog(0x0f1a2b, 12500, 26000);

  const camera = new THREE.PerspectiveCamera(
    75,
    window.innerWidth / window.innerHeight,
    8,
    22000
  );

  // Even stadium overhead floodlighting from both sides so every ramp, corner, and backboard is crystal-clear
  const hemiLight = new THREE.HemisphereLight(0xe0f2fe, 0x1e293b, 1.35);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xffffff, 1.3);
  sunLight.position.set(1600, 3800, 1400);
  sunLight.castShadow = true;
  sunLight.shadow.mapSize.set(2048, 2048);
  sunLight.shadow.camera.near = 400;
  sunLight.shadow.camera.far = 9500;
  sunLight.shadow.camera.left = -4500;
  sunLight.shadow.camera.right = 4500;
  sunLight.shadow.camera.top = 5600;
  sunLight.shadow.camera.bottom = -5600;
  sunLight.shadow.bias = -0.0005;
  scene.add(sunLight);

  const fillLight = new THREE.DirectionalLight(0xcbd5e1, 0.72);
  fillLight.position.set(-1800, 2800, -1600);
  scene.add(fillLight);

  const blueAccent = new THREE.PointLight(0x38bdf8, 1.6, 4800, 1.1);
  blueAccent.position.set(0, 820, 4800);
  scene.add(blueAccent);

  const orangeAccent = new THREE.PointLight(0xf97316, 1.6, 4800, 1.1);
  orangeAccent.position.set(0, 820, -4800);
  scene.add(orangeAccent);

  const arenaRenderer = new ArenaRenderer(arenaGeom);
  scene.add(arenaRenderer.group);

  const carRenderer = new CarRenderer(scene);
  const ballRenderer = new BallRenderer(scene);
  const cameraController = new CameraController();
  const sound = new SoundEngine();

  // 3. State & UI Wiring
  let timeScale = 1.0;
  let goalResetTimer = -1;
  let lastHitTickSeen = 0;
  let prevHasJumped = false;
  let prevHasSecond = false;
  let prevGoalTeam = -1;

  const labState: LabState = {
    carBodyIndex: 0,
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
    sim.resetKickoff(preset);
    cameraController.snapToState(sim.state, camera);
  };

  const triggerFreeplayAction = (actionId: number) => {
    goalResetTimer = -1;
    prevGoalTeam = -1;
    sim.freeplayAction(actionId);
    if (actionId === 5 || actionId === 6) {
      cameraController.snapToState(sim.state, camera);
    }
  };

  const toggleDrawer = () => {
    const open = drawer.toggle();
    input.controlsLocked = open;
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
    onInfiniteBoostChange: (val) => sim.setInfiniteBoost(val),
    onTimeScaleChange: (scale) => {
      timeScale = scale;
    },
    onDebugHitboxChange: (val) => setDebugOverlay(val),
    onDebugArenaChange: (val) => arenaRenderer.setDebugWireframe(val),
    onTelemetryChange: (val) => hud.setTelemetryVisible(val),
    onSoundChange: (val) => {
      sound.enabled = val;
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
  carRenderer.update(sim.state, cameraController.ballCam, 0);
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

      // Audio cues on exact physics events
      if (st.lastBallHitTick > lastHitTickSeen) {
        lastHitTickSeen = st.lastBallHitTick;
        const extraSpd = Math.hypot(
          st.lastBallHitExtraVel[0],
          st.lastBallHitExtraVel[1],
          st.lastBallHitExtraVel[2]
        );
        sound.playBallHit(Math.min(extraSpd / 2000, 1));
      }
      if (st.hasJumped && !prevHasJumped) {
        sound.playJump(false);
      }
      const hasSecond = st.hasDoubleJumped || st.hasFlipped;
      if (hasSecond && !prevHasSecond) {
        sound.playJump(true);
      }
      prevHasJumped = st.hasJumped;
      prevHasSecond = hasSecond;

      // Auto-reset after goal scored (2.2s celebration, just like RL Free Play!)
      if (st.goalScoredTeam !== -1 && prevGoalTeam === -1) {
        prevGoalTeam = st.goalScoredTeam;
        goalResetTimer = 2.2;
        sound.playGoal();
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

    carRenderer.update(st, cameraController.ballCam, renderDt);
    ballRenderer.update(st);
    arenaRenderer.updateBoostPads(st.boostPads, renderDt);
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
