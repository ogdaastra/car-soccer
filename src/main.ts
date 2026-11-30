import * as THREE from 'three';
import './style.css';
import { RL_CONST } from './physics/constants';
import { RocketSimClient, CarControlsInput } from './physics/simClient';
import { InputManager } from './input/inputManager';
import {
  KeybindMap,
  PersistedLabSettingsV1,
  cloneKeybinds,
  createDefaultKeybinds,
  loadPersistedSettings,
  savePersistedSettings,
} from './input/keybinds';
import { ArenaRenderer, buildStadiumEnvironmentMap } from './render/arenaRenderer';
import { CarRenderer } from './render/carRenderer';
import { BallRenderer } from './render/ballRenderer';
import { VFXManager } from './render/vfxManager';
import { CameraController, CameraSettings } from './render/cameraController';
import { HudController } from './ui/hud';
import { SettingsDrawer, LabState } from './ui/settingsDrawer';
import { OnlineModal } from './ui/onlineModal';
import { OnlineManager, LocalPlayerProfile } from './net/onlineManager';

// Synthesized Web Audio cues (ball hit thud, jump/dodge pop, supersonic boom, boost thruster, pad pickup, goal fanfare, countdown, demo boom)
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

  playCountdown(isGo: boolean): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const freqs = isGo ? [523.25, 659.25, 783.99] : [440];
    for (const f of freqs) {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = isGo ? 'triangle' : 'sine';
      osc.frequency.setValueAtTime(f, now);
      gain.gain.setValueAtTime(isGo ? 0.09 : 0.11, now);
      gain.gain.exponentialRampToValueAtTime(0.001, now + (isGo ? 0.34 : 0.16));
      osc.connect(gain).connect(ctx.destination);
      osc.start(now);
      osc.stop(now + (isGo ? 0.36 : 0.18));
    }
  }

  playDemoBoom(): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = 'sawtooth';
    osc.frequency.setValueAtTime(128, now);
    osc.frequency.exponentialRampToValueAtTime(24, now + 0.38);
    gain.gain.setValueAtTime(0.24, now);
    gain.gain.exponentialRampToValueAtTime(0.001, now + 0.42);
    osc.connect(gain).connect(ctx.destination);
    osc.start(now);
    osc.stop(now + 0.44);
  }

  playGoal(): void {
    const ctx = this.ensureCtx();
    if (!ctx) return;
    const now = ctx.currentTime;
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
  const onlineRoot = document.getElementById('online-root') as HTMLElement;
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
  const remoteCarRenderers: CarRenderer[] = [];
  const ballRenderer = new BallRenderer(scene, stadiumEnvMap);
  const vfxManager = new VFXManager(scene);
  const cameraController = new CameraController();
  const sound = new SoundEngine();

  const ensureRemoteCarRenderer = (idx: number): CarRenderer => {
    while (remoteCarRenderers.length <= idx) {
      const r = new CarRenderer(scene, currentEnvMapRef());
      r.setVisible(false);
      remoteCarRenderers.push(r);
    }
    return remoteCarRenderers[idx];
  };

  // 3. State, Persistence & UI Wiring
  let timeScale = 1.0;
  let lastHitTickSeen = 0;
  let prevHasJumped = false;
  let prevHasSecond = false;
  let prevSupersonic = false;
  let prevGoalTeam = -1;
  let prevMatchPhase = 'lobby';
  let prevCountdownNum = 0;
  let currentPixelRatio = 1.0;
  let cachedEnvMap: THREE.Texture | null = stadiumEnvMap;
  let activeEnvMap: THREE.Texture | null = stadiumEnvMap;
  const currentEnvMapRef = () => activeEnvMap;

  const defaultPersisted: PersistedLabSettingsV1 = {
    version: 1,
    camera: { ...cameraController.settings },
    input: {
      deadzoneShape: 'cross',
      controllerDeadzone: 0.07,
      dodgeDeadzone: 0.5,
      steerSensitivity: 1.3,
      aerialSensitivity: 1.3,
      mouseButtonsEnabled: true,
      airPitchSafety: true,
    },
    keybinds: createDefaultKeybinds(),
    practice: {
      carBodyIndex: 0,
      carPaintIndex: 0,
      graphicsQuality: isSoftwareGL ? 'performance' : 'balanced',
      infiniteBoost: true,
      soundEnabled: true,
      showTelemetry: false,
    },
  };
  const persisted = loadPersistedSettings(defaultPersisted);

  const labState: LabState = {
    carBodyIndex: persisted.practice.carBodyIndex,
    carPaintIndex: persisted.practice.carPaintIndex,
    graphicsQuality: isSoftwareGL && persisted.practice.graphicsQuality === 'high' ? 'performance' : persisted.practice.graphicsQuality,
    infiniteBoost: persisted.practice.infiniteBoost,
    timeScale: 1.0,
    debugHitbox: false,
    debugArenaWireframe: false,
    showTelemetry: persisted.practice.showTelemetry,
    soundEnabled: persisted.practice.soundEnabled,
    camera: { ...persisted.camera },
    input: { ...persisted.input },
    keybinds: cloneKeybinds(persisted.keybinds),
  };

  const persistNow = () => {
    savePersistedSettings({
      version: 1,
      camera: { ...labState.camera },
      input: { ...labState.input },
      keybinds: cloneKeybinds(labState.keybinds),
      practice: {
        carBodyIndex: labState.carBodyIndex,
        carPaintIndex: labState.carPaintIndex,
        graphicsQuality: labState.graphicsQuality,
        infiniteBoost: labState.infiniteBoost,
        soundEnabled: labState.soundEnabled,
        showTelemetry: labState.showTelemetry,
      },
    });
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
    activeEnvMap = useEnv ? cachedEnvMap : null;
    carRenderer.setEnvMap(activeEnvMap);
    for (const r of remoteCarRenderers) r.setEnvMap(activeEnvMap);
    ballRenderer.setEnvMap(activeEnvMap);
    if (shadowsChanged) {
      scene.traverse((obj) => {
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => (m.needsUpdate = true));
        else if (mat) mat.needsUpdate = true;
      });
    }
  };

  // Apply persisted settings to engine, renderer, camera, and audio
  applyGraphicsQuality(labState.graphicsQuality);
  cameraController.settings = { ...labState.camera };
  if (labState.carBodyIndex !== 0) sim.setCarBody(labState.carBodyIndex);
  if (labState.carPaintIndex !== 0) carRenderer.setPaintPreset(labState.carPaintIndex);
  sim.setInfiniteBoost(labState.infiniteBoost);
  sim.setDodgeDeadzone(labState.input.dodgeDeadzone);
  sim.setSensitivities(labState.input.steerSensitivity, labState.input.aerialSensitivity);
  sound.enabled = labState.soundEnabled;

  let drawer!: SettingsDrawer;
  let onlineModal!: OnlineModal;
  let online!: OnlineManager;
  let input!: InputManager;

  const syncControlsLock = () => {
    const locked = drawer.isOpen || onlineModal.isOpen;
    input.controlsLocked = locked;
    if (locked) {
      sound.setBoosting(false);
    } else {
      input.flushInputs();
    }
  };

  const setDebugOverlay = (val: boolean) => {
    labState.debugHitbox = val;
    carRenderer.setDebugVisible(val);
    ballRenderer.setDebugVisible(val);
    drawer.syncDebugToggle(val);
  };

  const resetFreePlay = (preset = 5) => {
    if (online?.isInMatch) return;
    prevGoalTeam = -1;
    prevSupersonic = false;
    sim.resetKickoff(preset);
    vfxManager.clearTrails();
    carRenderer.update(sim.state, cameraController.ballCam, 0, false);
    ballRenderer.update(sim.state, 0);
    cameraController.snapToState(sim.state, camera);
  };

  const triggerFreeplayAction = (actionId: number) => {
    if (online?.isInMatch) return;
    prevGoalTeam = -1;
    sim.freeplayAction(actionId);
    ballRenderer.update(sim.state, 0);
    if (actionId === 5 || actionId === 6) {
      vfxManager.clearTrails();
      carRenderer.update(sim.state, cameraController.ballCam, 0, false);
      cameraController.snapToState(sim.state, camera);
    }
  };

  const restoreOfflineFreePlay = () => {
    for (const r of remoteCarRenderers) {
      r.setVisible(false);
      r.setNameplate(null, 0);
    }
    hud.setOnlineGoalEvent(null);
    prevMatchPhase = 'lobby';
    prevCountdownNum = 0;
    sim.clearCars();
    sim.addCar(0, labState.carBodyIndex);
    sim.setLocalSlot(0);
    sim.setCarsFrozen(false);
    sim.setInfiniteBoost(labState.infiniteBoost);
    sim.setDodgeDeadzone(labState.input.dodgeDeadzone);
    sim.setSensitivities(labState.input.steerSensitivity, labState.input.aerialSensitivity);
    carRenderer.setPaintPreset(labState.carPaintIndex);
    carRenderer.setVisible(true);
    resetFreePlay(5);
  };

  const setDrawerOpen = (open: boolean) => {
    if (open && onlineModal.isOpen) onlineModal.setOpen(false);
    drawer.setOpen(open);
    syncControlsLock();
  };

  const setOnlineModalOpen = (open: boolean) => {
    if (open && drawer.isOpen) drawer.setOpen(false);
    onlineModal.setOpen(open);
    syncControlsLock();
  };

  const toggleDrawer = () => {
    if (onlineModal.isOpen) {
      setOnlineModalOpen(false);
      return;
    }
    setDrawerOpen(!drawer.isOpen);
  };

  const setInfiniteBoostMode = (infinite: boolean) => {
    if (online?.isInMatch) return;
    labState.infiniteBoost = infinite;
    sim.setInfiniteBoost(infinite);
    drawer.syncInfiniteBoost(infinite);
    persistNow();
  };

  const getLocalProfile = (nameOverride?: string): LocalPlayerProfile => ({
    name: nameOverride ?? onlineModal.playerName,
    bodyIndex: labState.carBodyIndex,
    paintIndex: labState.carPaintIndex,
    dodgeDeadzone: labState.input.dodgeDeadzone,
    steerSens: labState.input.steerSensitivity,
    aerialSens: labState.input.aerialSensitivity,
  });

  const hud = new HudController(hudRoot, {
    onFreeplayAction: triggerFreeplayAction,
    onReset: () => resetFreePlay(5),
    onToggleBallCam: () => cameraController.toggleBallCam(),
    onToggleInfiniteBoost: () => setInfiniteBoostMode(!labState.infiniteBoost),
    onToggleDebug: () => setDebugOverlay(!labState.debugHitbox),
    onToggleDrawer: toggleDrawer,
    onOpenOnline: () => setOnlineModalOpen(!onlineModal.isOpen),
    onRematch: () => online.rematch(),
    onReturnLobby: () => {
      online.returnToLobby();
      setOnlineModalOpen(true);
    },
    onLeaveOnline: () => {
      online.disconnect();
      setOnlineModalOpen(false);
    },
  });
  hud.setTelemetryVisible(labState.showTelemetry);
  hud.updateKeybindHints(labState.keybinds);

  online = new OnlineManager(sim, {
    onRoomState: (state) => {
      onlineModal.setRoomState(state);
      if (state) {
        const myP = state.players.find((p) => p.id === state.yourId);
        if (myP && (state.phase === 'countdown' || state.phase === 'playing')) {
          carRenderer.setPaintPreset(myP.paintIndex);
        }
        if (state.phase === 'countdown' && prevMatchPhase !== 'countdown') {
          prevGoalTeam = -1;
          prevCountdownNum = 4;
          hud.setOnlineGoalEvent(null);
          vfxManager.clearTrails();
          ballRenderer.update(sim.state, 0);
          cameraController.snapToState(sim.state, camera);
        }
        prevMatchPhase = state.phase;
      }
      syncControlsLock();
    },
    onQueueStatus: (q) => onlineModal.setQueueStatus(q),
    onStatusChange: (msg, isErr) => onlineModal.setStatus(msg, isErr),
    onGoalEvent: (ev) => {
      hud.setOnlineGoalEvent(ev);
    },
    onDemoEvent: (ev) => {
      hud.showDemoEvent(ev);
      vfxManager.triggerDemoExplosion(ev.posRL, ev.victimTeam);
      sound.playDemoBoom();
      cameraController.triggerShake(5.5);
    },
    onDisconnect: () => {
      restoreOfflineFreePlay();
    },
  });

  onlineModal = new OnlineModal(onlineRoot, {
    onCreateP2P: (fmt, name) => online.createP2PRoom(fmt, getLocalProfile(name)),
    onJoinP2P: (code, name) => online.joinP2PRoom(code, getLocalProfile(name)),
    onWsCreateRoom: (url, fmt, name) => online.connectWsCreateRoom(url, fmt, getLocalProfile(name)),
    onWsJoinRoom: (url, code, name) => online.connectWsJoinRoom(url, code, getLocalProfile(name)),
    onWsQuickMatch: (url, fmt, name) => online.connectWsQuickMatch(url, fmt, getLocalProfile(name)),
    onCancelQueue: () => online.cancelQueue(),
    onSwitchTeam: (team) => online.switchTeam(team),
    onSetFormat: (fmt) => online.setFormat(fmt),
    onStartMatch: () => online.startMatch(),
    onRematch: () => online.rematch(),
    onReturnLobby: () => online.returnToLobby(),
    onLeave: () => {
      online.disconnect();
      setOnlineModalOpen(false);
    },
    onClose: () => setOnlineModalOpen(false),
  });

  input = new InputManager(canvas, {
    onToggleBallCam: () => cameraController.toggleBallCam(),
    onSetBallCam: (active) => cameraController.setBallCam(active),
    onReset: () => resetFreePlay(5),
    onFreeplayAction: triggerFreeplayAction,
    onToggleDrawer: toggleDrawer,
    onToggleDebug: () => setDebugOverlay(!labState.debugHitbox),
  });
  input.settings = { ...labState.input };
  input.ballCamMode = labState.camera.ballCamMode;
  input.setKeybinds(cloneKeybinds(labState.keybinds));

  drawer = new SettingsDrawer(drawerRoot, labState, {
    onSelectBody: (idx) => {
      sim.setCarBody(idx);
      online.updateLocalProfile({ bodyIndex: idx });
      persistNow();
    },
    onSelectPaint: (idx) => {
      carRenderer.setPaintPreset(idx);
      online.updateLocalProfile({ paintIndex: idx });
      persistNow();
    },
    onQualityChange: (q) => {
      applyGraphicsQuality(q);
      persistNow();
    },
    onInfiniteBoostChange: (val) => setInfiniteBoostMode(val),
    onTimeScaleChange: (scale) => {
      timeScale = scale;
    },
    onDebugHitboxChange: (val) => setDebugOverlay(val),
    onDebugArenaChange: (val) => arenaRenderer.setDebugWireframe(val),
    onTelemetryChange: (val) => {
      hud.setTelemetryVisible(val);
      persistNow();
    },
    onSoundChange: (val) => {
      sound.enabled = val;
      if (!val) sound.setBoosting(false);
      persistNow();
    },
    onCameraChange: (cam) => {
      labState.camera = { ...cam };
      cameraController.settings = { ...cam };
      input.ballCamMode = cam.ballCamMode;
      persistNow();
    },
    onInputChange: (inp) => {
      labState.input = { ...inp };
      input.settings = { ...inp };
      sim.setDodgeDeadzone(inp.dodgeDeadzone);
      sim.setSensitivities(inp.steerSensitivity, inp.aerialSensitivity);
      online.updateLocalProfile({
        dodgeDeadzone: inp.dodgeDeadzone,
        steerSens: inp.steerSensitivity,
        aerialSens: inp.aerialSensitivity,
      });
      persistNow();
    },
    onKeybindsChange: (kb) => {
      labState.keybinds = cloneKeybinds(kb);
      input.setKeybinds(cloneKeybinds(kb));
      hud.updateKeybindHints(labState.keybinds);
      persistNow();
    },
    onStartCapture: (cb) => input.startCapture(cb),
    onCancelCapture: () => input.cancelCapture(),
    getGamepadStyle: () => input.gamepadStyle,
    onKickoffPreset: (preset) => resetFreePlay(preset),
    onFreeplayAction: (actionId) => triggerFreeplayAction(actionId),
    onClose: () => setDrawerOpen(false),
  });

  // Auto-open Online Lobby if launched via a friend's ?room=XXXXXX invite link!
  const urlParams = new URLSearchParams(window.location.search);
  const inviteRoom = urlParams.get('room');
  const inviteWs = urlParams.get('ws') ?? undefined;
  if (inviteRoom) {
    onlineModal.prefillJoinCode(inviteRoom, inviteWs);
    setOnlineModalOpen(true);
  }

  // Initial snap
  cameraController.snapToState(sim.state, camera);
  carRenderer.update(sim.state, cameraController.ballCam, 0, false);
  ballRenderer.update(sim.state, 0);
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

  // Zero-overhead test & inspection hook (window.__rlLab)
  const rlLabHandle = {
    ready: true,
    snapshot: () => ({
      tickCount: sim.state.tickCount,
      carPosRL: [...sim.state.carPosRL],
      carVelRL: [...sim.state.carVelRL],
      carAngVelRL: [...sim.state.carAngVelRL],
      carFwdRL: [...sim.state.carFwdRL],
      carUpRL: [...sim.state.carUpRL],
      carBoost: sim.state.carBoost,
      isOnGround: sim.state.isOnGround,
      isSupersonic: sim.state.isSupersonic,
      isBoosting: sim.state.isBoosting,
      hasJumped: sim.state.hasJumped,
      hasDoubleJumped: sim.state.hasDoubleJumped,
      hasFlipped: sim.state.hasFlipped,
      isFlipping: sim.state.isFlipping,
      ballPosRL: [...sim.state.ballPosRL],
      ballVelRL: [...sim.state.ballVelRL],
      ballAngVelRL: [...sim.state.ballAngVelRL],
      ballFwdRL: [...sim.state.ballFwdRL],
      ballRightRL: [...sim.state.ballRightRL],
      ballUpRL: [...sim.state.ballUpRL],
      goalScoredTeam: sim.state.goalScoredTeam,
      goalSpeedKmh: sim.state.goalSpeedKmh,
      ballExploded: sim.state.ballExploded,
      goalExplosionActive: sim.state.goalExplosionActive,
      goalExplosionOriginRL: [...sim.state.goalExplosionOriginRL],
      goalExplosionRadius: sim.state.goalExplosionRadius,
      goalExplosionLifeTime: sim.state.goalExplosionLifeTime,
      goalExplosionHitCar: sim.state.goalExplosionHitCar,
      postGoalTicks: sim.state.postGoalTicks,
      postGoalTimeDilation: sim.state.postGoalTimeDilation,
      groundNormalRL: [...sim.state.groundNormalRL],
    }),
    getBinds: () => cloneKeybinds(labState.keybinds),
    setBinds: (kb: KeybindMap) => {
      labState.keybinds = cloneKeybinds(kb);
      input.setKeybinds(cloneKeybinds(kb));
      hud.updateKeybindHints(labState.keybinds);
      persistNow();
    },
    resetBinds: () => {
      labState.keybinds = createDefaultKeybinds();
      input.setKeybinds(cloneKeybinds(labState.keybinds));
      hud.updateKeybindHints(labState.keybinds);
      persistNow();
    },
    getCameraState: () => cameraController.getCameraState(),
    setCameraSettings: (partial: Partial<CameraSettings>) => {
      labState.camera = { ...labState.camera, ...partial };
      cameraController.settings = { ...labState.camera };
      input.ballCamMode = labState.camera.ballCamMode;
      persistNow();
    },
    ballVisualState: () => ({
      meshVisible: ballRenderer.ballMesh.visible,
      indicatorVisible: ballRenderer.groundIndicator.visible,
    }),
    action: (name: string) => {
      if (name === 'reset') resetFreePlay(5);
      else if (name.startsWith('kickoff:')) resetFreePlay(Number(name.split(':')[1]));
      else if (name.startsWith('fp:')) triggerFreeplayAction(Number(name.split(':')[1]));
      else if (name === 'toggleBallCam') cameraController.toggleBallCam();
      else if (name === 'toggleDrawer') toggleDrawer();
    },
    stepTicks: (ticks: number, ctrl?: Partial<CarControlsInput>) => {
      if (ctrl) {
        sim.setControls({
          throttle: ctrl.throttle ?? 0,
          steer: ctrl.steer ?? 0,
          pitch: ctrl.pitch ?? 0,
          yaw: ctrl.yaw ?? 0,
          roll: ctrl.roll ?? 0,
          jump: ctrl.jump ?? false,
          boost: ctrl.boost ?? false,
          handbrake: ctrl.handbrake ?? false,
        });
      }
      sim.step(ticks);
    },
    stats: () => ({ ...perfStats }),
    online: {
      state: () => ({
        mode: online.mode,
        pingMs: online.pingMs,
        statusText: online.statusText,
        roomState: online.roomState,
        clock: online.getLatestMatchClock(),
      }),
      openModal: () => setOnlineModalOpen(true),
      closeModal: () => setOnlineModalOpen(false),
      connectWsCreate: (url: string, fmt: '1v1' | '2v2' | '3v3', name: string) =>
        online.connectWsCreateRoom(url, fmt, getLocalProfile(name)),
      connectWsJoin: (url: string, code: string, name: string) =>
        online.connectWsJoinRoom(url, code, getLocalProfile(name)),
      connectWsQuickMatch: (url: string, fmt: '1v1' | '2v2' | '3v3', name: string) =>
        online.connectWsQuickMatch(url, fmt, getLocalProfile(name)),
      createP2P: (fmt: '1v1' | '2v2' | '3v3', name: string, sigUrl?: string) =>
        online.createP2PRoom(fmt, getLocalProfile(name), sigUrl),
      joinP2P: (code: string, name: string, sigUrl?: string) =>
        online.joinP2PRoom(code, getLocalProfile(name), sigUrl),
      startMatch: () => online.startMatch(),
      disconnect: () => online.disconnect(),
    },
  };
  (window as unknown as { __rlLab?: typeof rlLabHandle }).__rlLab = rlLabHandle;

  // Scratch controls copy for single-tick jump latch without GC allocations
  const latchedControls: CarControlsInput = {
    throttle: 0,
    steer: 0,
    pitch: 0,
    yaw: 0,
    roll: 0,
    jump: true,
    boost: false,
    handbrake: false,
  };

  let prevRemoteSnapPhase = 'lobby';

  function frame(now: number): void {
    requestAnimationFrame(frame);

    const frameSec = (now - lastTime) / 1000;
    const rawDt = Math.max(0, Math.min(frameSec, 0.0833));
    lastTime = now;
    if (frameSec > 0.0005 && frameSec < 0.5) {
      smoothFps = smoothFps * 0.9 + (1 / frameSec) * 0.1;
    }

    // Automatic dynamic resolution guard: if sustained FPS < 40 on weak GPUs, smoothly step down render scale
    if (!drawer.isOpen && !onlineModal.isOpen && labState.graphicsQuality !== 'high') {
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

    // Input polling stays real-time even during PostGoalScored slow motion (RL MR-6.6)
    const controls = input.poll(sim.state.isOnGround);

    const tSim0 = performance.now();
    const isOnlineActive = online.isOnline && online.roomState !== null;
    const isOnlineMatch = online.isInMatch;
    const isRemoteClient = online.mode === 'p2p_guest' || online.mode === 'ws_client';
    const effectiveTimeScale = isOnlineMatch ? 1.0 : timeScale;
    const slomo = sim.state.goalScoredTeam !== -1 ? sim.state.postGoalTimeDilation : 1.0;
    const simPaused = !isOnlineMatch && (drawer.isOpen || onlineModal.isOpen);
    const worldDt = simPaused ? 0 : rawDt * effectiveTimeScale * slomo;

    let prevSnap: ReturnType<typeof online.tickRemoteClient> = null;
    if (isRemoteClient && online.roomState && online.roomState.phase !== 'lobby') {
      // Guest (WebRTC P2P or Dedicated WS): send 60Hz binary inputs & hydrate interpolated state
      if (input.hasJumpLatch()) {
        latchedControls.throttle = controls.throttle;
        latchedControls.steer = controls.steer;
        latchedControls.pitch = controls.pitch;
        latchedControls.yaw = controls.yaw;
        latchedControls.roll = controls.roll;
        latchedControls.jump = true;
        latchedControls.boost = controls.boost;
        latchedControls.handbrake = controls.handbrake;
        prevSnap = online.tickRemoteClient(latchedControls, input.airPitchSafetyActive, sim.state, now);
        input.consumeJumpLatch();
      } else {
        prevSnap = online.tickRemoteClient(controls, input.airPitchSafetyActive, sim.state, now);
      }
      if (prevSnap && prevSnap.phase === 'countdown' && prevRemoteSnapPhase !== 'countdown') {
        vfxManager.clearTrails();
        ballRenderer.update(sim.state, 0);
        cameraController.snapToState(sim.state, camera);
      }
      if (prevSnap) prevRemoteSnapPhase = prevSnap.phase;
    } else if (online.mode === 'p2p_host' && online.roomState && online.roomState.phase !== 'lobby') {
      // Authoritative WebRTC P2P Host: run 120Hz RocketSim match + broadcast 60Hz binary snapshots
      accumulator += worldDt;
      const maxStepsPerFrame = 10;
      const steps = Math.min(Math.floor(accumulator / RL_CONST.DT), maxStepsPerFrame);
      if (steps > 0) {
        if (input.hasJumpLatch()) {
          latchedControls.throttle = controls.throttle;
          latchedControls.steer = controls.steer;
          latchedControls.pitch = controls.pitch;
          latchedControls.yaw = controls.yaw;
          latchedControls.roll = controls.roll;
          latchedControls.jump = true;
          latchedControls.boost = controls.boost;
          latchedControls.handbrake = controls.handbrake;
          online.stepHostMatch(1, rawDt, latchedControls, input.airPitchSafetyActive, now);
          input.consumeJumpLatch();
          if (steps > 1) {
            online.stepHostMatch(steps - 1, 0, controls, input.airPitchSafetyActive, now);
          }
        } else {
          online.stepHostMatch(steps, rawDt, controls, input.airPitchSafetyActive, now);
        }
        accumulator = steps === maxStepsPerFrame ? 0 : accumulator - steps * RL_CONST.DT;
      } else {
        online.stepHostMatch(0, rawDt, controls, input.airPitchSafetyActive, now);
      }
    } else if (!simPaused) {
      // Single-player Free Play (100% original 120Hz loop)
      sim.setAirPitchSafety(input.airPitchSafetyActive);
      accumulator += worldDt;
      const maxStepsPerFrame = 10;
      const steps = Math.min(Math.floor(accumulator / RL_CONST.DT), maxStepsPerFrame);
      if (steps > 0) {
        if (input.hasJumpLatch()) {
          latchedControls.throttle = controls.throttle;
          latchedControls.steer = controls.steer;
          latchedControls.pitch = controls.pitch;
          latchedControls.yaw = controls.yaw;
          latchedControls.roll = controls.roll;
          latchedControls.jump = true;
          latchedControls.boost = controls.boost;
          latchedControls.handbrake = controls.handbrake;
          sim.setControls(latchedControls);
          sim.step(1);
          input.consumeJumpLatch();
          if (steps > 1) {
            sim.setControls(controls);
            sim.step(steps - 1);
          }
        } else {
          sim.setControls(controls);
          sim.step(steps);
        }
        accumulator = steps === maxStepsPerFrame ? 0 : accumulator - steps * RL_CONST.DT;
      }
    }

    const st = sim.state;

    // Audio & VFX triggers on exact physics events (works identically in Free Play & Online!)
    if (!simPaused) {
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
      sound.setBoosting(st.isBoosting && !st.isDemoed);
      prevHasJumped = st.hasJumped;
      prevHasSecond = hasSecond;
      prevSupersonic = st.isSupersonic;

      // Kickoff 3-2-1-GO audio cue in online matches
      if (isOnlineMatch && online.roomState) {
        const clk = online.getLatestMatchClock();
        if (online.roomState.phase === 'countdown') {
          const n = Math.max(1, Math.ceil(clk.countdownSec));
          if (n !== prevCountdownNum) {
            prevCountdownNum = n;
            sound.playCountdown(false);
          }
        } else if (online.roomState.phase === 'playing' && prevCountdownNum > 0) {
          prevCountdownNum = 0;
          sound.playCountdown(true);
        }
      }

      // Exact RL PostGoalScored flow: 3.0 game s (360 ticks) with ScoreSlomoCurve & Explosion_Large shake
      if (st.goalScoredTeam !== -1 && prevGoalTeam === -1) {
        prevGoalTeam = st.goalScoredTeam;
        sound.playGoal();
        vfxManager.triggerGoalExplosion(st);
        cameraController.triggerGoalExplosionShake(st.goalExplosionOriginRL);
      }
      if (st.goalScoredTeam === -1 && prevGoalTeam !== -1) {
        prevGoalTeam = -1;
      }
      if (!isOnlineMatch && st.goalScoredTeam !== -1 && st.postGoalTicks >= 360) {
        resetFreePlay(5);
      }
    }
    const simMs = performance.now() - tSim0;

    const isBraking =
      controls.throttle < -0.05 && (st.forwardSpeedUU > 30 || controls.throttle < -0.5);

    const tRen0 = performance.now();
    carRenderer.update(st, cameraController.ballCam, worldDt, isBraking);

    // Update remote multiplayer cars + floating 3D team nameplates (zero overhead in Free Play!)
    const localSlot = isOnlineActive ? (online.roomState?.yourSlot ?? 0) : 0;
    let remoteUsed = 0;
    if (isOnlineActive && online.roomState && online.roomState.phase !== 'lobby' && st.carCount > 1) {
      for (let i = 0; i < st.carCount; i++) {
        const c = st.cars[i];
        if (c.slot === localSlot) continue;
        const r = ensureRemoteCarRenderer(remoteUsed++);
        const player = online.roomState.players.find((p) => p.slot === c.slot);
        const paint = player?.paintIndex ?? (c.team === 0 ? 0 : 1);
        r.setPaintPreset(paint);
        r.setVisible(true);
        r.setNameplate(player?.name ?? `P${c.slot + 1}`, c.team);
        r.updateFromMultiCar(c, worldDt);
        vfxManager.emitRemoteBoost(r, c.isBoosting && !c.isDemoed, worldDt);
      }
    }
    for (let i = remoteUsed; i < remoteCarRenderers.length; i++) {
      remoteCarRenderers[i].setVisible(false);
    }

    ballRenderer.update(st, simPaused ? 0 : rawDt);
    arenaRenderer.updateBoostPads(st.boostPads, worldDt);
    vfxManager.update(st, carRenderer, worldDt);

    // Update single shared dynamic FX PointLight (goal flash takes priority, else boost underglow)
    if (vfxManager.goalFlashIntensity > 0.05) {
      fxLight.position.copy(vfxManager.goalFlashPos);
      fxLight.color.setHex(vfxManager.goalFlashColor);
      fxLight.distance = 4500;
      fxLight.intensity = vfxManager.goalFlashIntensity;
    } else if (st.isBoosting && !st.isDemoed) {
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

    // Camera follow & shake use dilated worldDt; camera swivel uses real rawDt (RL MR-6.6)
    cameraController.update(
      st,
      camera,
      simPaused ? 0 : worldDt,
      input.swivelX,
      input.swivelY,
      input.rearView,
      simPaused ? 0 : rawDt
    );

    const clk = online.getLatestMatchClock();
    hud.update(st, cameraController.ballCam, input.gamepadConnected, smoothFps, effectiveTimeScale * slomo, now, {
      isOnline: isOnlineActive,
      isHost: online.isHost,
      roomState: online.roomState,
      matchTimeSec: clk.matchTimeSec,
      countdownSec: clk.countdownSec,
      overtime: clk.overtime,
      pingMs: online.pingMs,
    });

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
