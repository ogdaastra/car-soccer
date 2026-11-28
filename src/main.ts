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

  // 2. High-Performance Three.js WebGL Setup (detect software WebGL / SwiftShader for automatic max-FPS mode!)
  const detectSoftwareWebGL = (): boolean => {
    try {
      const probe = document.createElement('canvas');
      const gl = (probe.getContext('webgl2') || probe.getContext('webgl')) as WebGLRenderingContext | null;
      if (!gl) return false;
      const dbg = gl.getExtension('WEBGL_debug_renderer_info');
      const name = String(dbg ? gl.getParameter(dbg.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER));
      gl.getExtension('WEBGL_lose_context')?.loseContext();
      return /swiftshader|llvmpipe|software|mesa offscreen|microsoft basic/i.test(name);
    } catch {
      return false;
    }
  };
  const isSoftwareGL = detectSoftwareWebGL();

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: !isSoftwareGL,
    powerPreference: 'high-performance',
    stencil: false,
  });
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.shadowMap.enabled = false;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.12;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x091526);
  scene.fog = new THREE.FogExp2(0x11243d, 0.000038);

  // Scoped PMREM stadium floodlight reflections — applied ONLY to Car & Ball (NOT globally to scene!)
  const stadiumEnvMap = isSoftwareGL ? null : buildStadiumEnvironmentMap(renderer);

  const camera = new THREE.PerspectiveCamera(
    75,
    window.innerWidth / window.innerHeight,
    8,
    24000
  );

  // Lean 3-light stadium rig (down from 8 realtime lights!): Hemisphere + Dusk Key Sun + 1 shared dynamic FX PointLight
  const hemiLight = new THREE.HemisphereLight(0xdbeafe, 0x1d402f, 1.35);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfff4e6, 1.55);
  sunLight.position.set(-2800, 3900, -2600);
  sunLight.castShadow = false;
  sunLight.shadow.mapSize.set(1024, 1024);
  sunLight.shadow.camera.near = 1000;
  sunLight.shadow.camera.far = 9500;
  sunLight.shadow.camera.left = -2200;
  sunLight.shadow.camera.right = 2200;
  sunLight.shadow.camera.top = 2200;
  sunLight.shadow.camera.bottom = -2200;
  sunLight.shadow.bias = -0.0006;
  scene.add(sunLight);
  scene.add(sunLight.target);

  // Single shared dynamic PointLight for boost exhaust glow & goal explosion flash
  const fxLight = new THREE.PointLight(0xff8c1a, 0, 560, 1.4);
  scene.add(fxLight);

  const arenaRenderer = new ArenaRenderer(arenaGeom);
  scene.add(arenaRenderer.group);

  const carRenderer = new CarRenderer(scene, stadiumEnvMap);
  const ballRenderer = new BallRenderer(scene, stadiumEnvMap);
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
  let currentPixelRatio = 1.0;
  let cachedEnvMap: THREE.Texture | null = stadiumEnvMap;

  const labState: LabState = {
    carBodyIndex: 0,
    carPaintIndex: 0,
    graphicsQuality: isSoftwareGL ? 'performance' : 'balanced',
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

  const setRenderScale = (pr: number) => {
    currentPixelRatio = pr;
    renderer.setPixelRatio(pr);
    renderer.setSize(window.innerWidth, window.innerHeight);
    vfxManager.setPixelRatio(pr);
  };

  const applyGraphicsQuality = (quality: LabState['graphicsQuality']) => {
    const dpr = window.devicePixelRatio || 1;
    let targetPr = 1.0;
    let useShadows = false;
    let useEnv = true;
    const isFast = quality === 'performance';

    if (quality === 'performance') {
      targetPr = isSoftwareGL ? 0.72 : 1.0;
      useShadows = false;
      useEnv = false;
    } else if (quality === 'balanced') {
      targetPr = Math.min(dpr, 1.25);
      useShadows = false;
      useEnv = true;
    } else {
      targetPr = Math.min(dpr, 1.75);
      useShadows = true;
      useEnv = true;
    }

    if (useEnv && !cachedEnvMap) {
      cachedEnvMap = buildStadiumEnvironmentMap(renderer);
    }

    const shadowsChanged = renderer.shadowMap.enabled !== useShadows;
    setRenderScale(targetPr);
    renderer.shadowMap.enabled = useShadows;
    sunLight.castShadow = useShadows;
    renderer.shadowMap.needsUpdate = useShadows;
    arenaRenderer.setPerformanceMode(isFast);
    carRenderer.setEnvMap(useEnv ? cachedEnvMap : null);
    ballRenderer.setEnvMap(useEnv ? cachedEnvMap : null);
    if (shadowsChanged) {
      scene.traverse((obj) => {
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => (m.needsUpdate = true));
        else if (mat) mat.needsUpdate = true;
      });
    }
  };
  applyGraphicsQuality(labState.graphicsQuality);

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
    onQualityChange: (q) => applyGraphicsQuality(q),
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
  let lowFpsAccum = 0;

  // Lightweight runtime performance diagnostics handle
  const perfStats = {
    calls: 0,
    triangles: 0,
    fps: 60,
    simMs: 0,
    renderMs: 0,
    pixelRatio: currentPixelRatio,
    softwareGL: isSoftwareGL,
  };
  (window as unknown as { __perf?: typeof perfStats }).__perf = perfStats;

  function frame(now: number): void {
    requestAnimationFrame(frame);

    const frameSec = (now - lastTime) / 1000;
    const rawDt = Math.min(frameSec, 0.0833);
    lastTime = now;
    if (frameSec > 0.0005 && frameSec < 0.5) {
      smoothFps = smoothFps * 0.9 + (1 / frameSec) * 0.1;
    }

    // Automatic dynamic resolution guard: if sustained FPS < 40 on weak GPUs, smoothly step down render scale
    if (!drawer.isOpen && labState.graphicsQuality !== 'high') {
      if (smoothFps < 40) {
        lowFpsAccum += rawDt;
        if (lowFpsAccum > 1.5 && currentPixelRatio > 0.65) {
          lowFpsAccum = 0;
          const nextPr = Math.max(0.65, Math.round((currentPixelRatio - 0.15) * 100) / 100);
          setRenderScale(nextPr);
          arenaRenderer.setPerformanceMode(true);
        }
      } else {
        lowFpsAccum = Math.max(0, lowFpsAccum - rawDt * 0.5);
      }
    }

    const controls = input.poll();

    const tSim0 = performance.now();
    if (!drawer.isOpen) {
      sim.setControls(controls);
      accumulator += rawDt * timeScale;

      // Batch all fixed 120Hz physics ticks into a SINGLE WASM call & state read per frame!
      const maxStepsPerFrame = 10;
      const steps = Math.min(Math.floor(accumulator / RL_CONST.DT), maxStepsPerFrame);
      if (steps > 0) {
        sim.step(steps);
        accumulator = steps === maxStepsPerFrame ? 0 : accumulator - steps * RL_CONST.DT;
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

      // Auto-reset after goal scored (2.2s celebration with Goal Explosion VFX & camera shake)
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
    const simMs = performance.now() - tSim0;

    const st = sim.state;
    const renderDt = drawer.isOpen ? 0 : rawDt * timeScale;
    const isBraking =
      controls.throttle < -0.05 && (st.forwardSpeedUU > 30 || controls.throttle < -0.5);

    const tRen0 = performance.now();
    carRenderer.update(st, cameraController.ballCam, renderDt, isBraking);
    ballRenderer.update(st);
    arenaRenderer.updateBoostPads(st.boostPads, renderDt);
    vfxManager.update(st, carRenderer, renderDt);

    // Update single shared dynamic FX PointLight (goal flash takes priority, else boost underglow)
    if (vfxManager.goalFlashIntensity > 0.05) {
      fxLight.position.copy(vfxManager.goalFlashPos);
      fxLight.color.setHex(vfxManager.goalFlashColor);
      fxLight.distance = 4500;
      fxLight.intensity = vfxManager.goalFlashIntensity;
    } else if (st.isBoosting) {
      fxLight.position.copy(carRenderer.boostLightWorldPos);
      fxLight.color.setHex(0xff8c1a);
      fxLight.distance = 420;
      fxLight.intensity = 3.6;
    } else {
      fxLight.intensity = 0;
    }

    // In High quality mode, center the tight shadow frustum between the car and ball
    if (sunLight.castShadow) {
      const mx = (carRenderer.group.position.x + ballRenderer.ballMesh.position.x) * 0.5;
      const mz = (carRenderer.group.position.z + ballRenderer.ballMesh.position.z) * 0.5;
      sunLight.target.position.set(mx, 0, mz);
      sunLight.position.set(mx - 2200, 3400, mz - 2100);
    }

    cameraController.update(
      st,
      camera,
      rawDt,
      input.swivelX,
      input.swivelY,
      input.rearView
    );
    hud.update(st, cameraController.ballCam, input.gamepadConnected, smoothFps, timeScale, now);

    renderer.render(scene, camera);
    perfStats.calls = renderer.info.render.calls;
    perfStats.triangles = renderer.info.render.triangles;
    perfStats.fps = smoothFps;
    perfStats.simMs = simMs;
    perfStats.renderMs = performance.now() - tRen0;
    perfStats.pixelRatio = currentPixelRatio;
  }

  requestAnimationFrame(frame);
}

bootstrap();
