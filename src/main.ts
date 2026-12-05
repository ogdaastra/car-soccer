import * as THREE from 'three';
import './style.css';
import './ui/menus.css';
import './ui/touch.css';
import './ui/crates.css';
import { GameModeId, MapLightingTheme, RL_CONST } from './physics/constants';
import { RocketSimClient, CarControlsInput, SimSnapshot } from './physics/simClient';
import { InputManager } from './input/inputManager';
import { TouchControls } from './input/touchControls';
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
import { preloadGlbCarModels } from './render/carAssets';
import { BallRenderer } from './render/ballRenderer';
import { VFXManager } from './render/vfxManager';
import { CameraController, CameraSettings } from './render/cameraController';
import { FreeCam } from './render/freeCam';
import { PhotoModeBar } from './ui/photoMode';
import { BugReportDialog } from './ui/bugReport';
import { HudController } from './ui/hud';
import { SettingsDrawer, LabState } from './ui/settingsDrawer';
import { OnlineModal } from './ui/onlineModal';
import { OnlineManager, LocalPlayerProfile } from './net/onlineManager';
import { isBossId } from './net/matchHost';
import { GoalEventPayload } from './net/protocol';
import { ReplayCameraMode, ReplayManager, SerializedReplayFile } from './replay/replayManager';
import { WindowLock } from './input/windowLock';
import { SoundEngine } from './audio/soundEngine';
import { Garage } from './ui/garage';
import { tickCosmeticTime } from './cosmetics/carCosmetics';
import { HornStudio } from './ui/hornStudio';
import { clipIdFromHorn } from './audio/hornGallery';
import { GarageCamera } from './render/garageCamera';
import { PostFX } from './render/postFX';
import { installShaderSafety } from './render/shaderSafety';
installShaderSafety();
import { detailForPreset, nativeTimeOfDay, type GraphicsDetail, type TimeOfDay } from './render/graphicsSettings';
import { PlayMenu } from './ui/playMenu';
import { TrainingController } from './training/trainingController';
import { AccountPanel } from './ui/accountPanel';
import { TabScoreboard } from './ui/tabScoreboard';
import { PointPopups, PointEvent } from './ui/pointPopups';
import { fetchAccount, AccountStatus } from './account/account';
import { BotPause } from './ui/botPause';
import { hasDeviceGrant, resolveBeta } from './account/beta';
import { syncAccount, setTagEnabled, PlayerBan } from './account/registry';
import { PlayerTagId, resolvePlayerTags, writeLocalHiddenTags } from './account/tags';
import { AdminPanel } from './ui/admin/adminPanel';
import { ProgressService, WinResult } from './progress/progressService';
import { CRATES, ITEM_RARITY, REWARDS, WinReport } from './progress/rules';
import { CratesPanel } from './ui/cratesPanel';
import { crateSvg } from './ui/crateArt';
import { BanNotice } from './ui/banNotice';
import {
  CARS,
  ENGINES,
  enforceUnlocks,
  GOAL_EXPLOSIONS,
  GOAL_HORNS,
  Loadout,
  decodeLoadout,
  encodeLoadout,
  loadLoadout,
  saveLoadout,
} from './cosmetics/catalog';
import type { GoalExplosionKind } from './cosmetics/catalog';

async function bootstrap(): Promise<void> {
  const canvas = document.getElementById('game-canvas') as HTMLCanvasElement;
  const hudRoot = document.getElementById('hud-root') as HTMLElement;
  const drawerRoot = document.getElementById('drawer-root') as HTMLElement;
  const onlineRoot = document.getElementById('online-root') as HTMLElement;
  const loadingOverlay = document.getElementById('loading-overlay') as HTMLElement;
  const loadingStatus = document.getElementById('loading-status') as HTMLElement;

  // 1. Initialize exact Bullet 3.24 + RocketSim Replay-Parity WASM physics engine (Soccar + Heatseeker + Dropshot)
  const sim = new RocketSimClient();
  let arenaBundle;
  try {
    loadingStatus.textContent = 'Building the arena and warming up the physics…';
    arenaBundle = await sim.init();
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
  // DEV: rl_dbg_gpu=1 treats a software renderer as a real GPU, for screenshot checks
  const isSoftwareGL = detectSoftwareWebGL() && !(import.meta.env.DEV && localStorage.getItem('rl_dbg_gpu') === '1');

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
  renderer.toneMappingExposure = 1.06;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(0x8ec8f5);
  scene.fog = new THREE.Fog(0xbadcf8, 12500, 32000);

  const camera = new THREE.PerspectiveCamera(
    75,
    window.innerWidth / window.innerHeight,
    8,
    24000
  );

  // Lean 3-light stadium rig (Hemisphere + Sun/Floodlight Key + 1 shared dynamic FX PointLight)
  const hemiLight = new THREE.HemisphereLight(0x9bd0ff, 0x2f6c42, 1.25);
  scene.add(hemiLight);

  const sunLight = new THREE.DirectionalLight(0xfff7e8, 2.15);
  sunLight.position.set(-2800, 4400, -2400);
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
  // Stadium mood for the big goal explosions: dims and tints the arena lights while one plays,
  // then puts them back exactly as they were.
  let moodActive = false;
  const moodBase = { hemiI: 0, sunI: 0, hemiC: new THREE.Color(), hemiG: new THREE.Color(), sunC: new THREE.Color(), fog: new THREE.Color() };
  const moodTmp = new THREE.Color();
  const moodSky = new THREE.Color();
  const endStadiumMood = () => {
    if (!moodActive) return;
    moodActive = false;
    hemiLight.intensity = moodBase.hemiI;
    sunLight.intensity = moodBase.sunI;
    hemiLight.color.copy(moodBase.hemiC);
    hemiLight.groundColor.copy(moodBase.hemiG);
    sunLight.color.copy(moodBase.sunC);
    if (scene.fog) scene.fog.color.copy(moodBase.fog);
    arenaRenderer.setSkyMood(moodTmp.setRGB(1, 1, 1));
  };
  const applyStadiumMood = () => {
    const st = vfxManager.stadium;
    const on = st.dim > 0.001 || st.tintAmt > 0.001;
    if (!on) {
      endStadiumMood();
      return;
    }
    if (!moodActive) {
      moodActive = true;
      moodBase.hemiI = hemiLight.intensity;
      moodBase.sunI = sunLight.intensity;
      moodBase.hemiC.copy(hemiLight.color);
      moodBase.hemiG.copy(hemiLight.groundColor);
      moodBase.sunC.copy(sunLight.color);
      if (scene.fog) moodBase.fog.copy(scene.fog.color);
    }
    hemiLight.intensity = moodBase.hemiI * (1 - st.dim * 0.85);
    sunLight.intensity = moodBase.sunI * (1 - st.dim * 0.92);
    hemiLight.color.copy(moodBase.hemiC).lerp(moodTmp.copy(moodBase.hemiC).multiply(st.tint), st.tintAmt);
    hemiLight.groundColor.copy(moodBase.hemiG).lerp(moodTmp.copy(moodBase.hemiG).multiply(st.tint), st.tintAmt);
    sunLight.color.copy(moodBase.sunC).lerp(moodTmp.copy(moodBase.sunC).multiply(st.tint), st.tintAmt);
    if (scene.fog) scene.fog.color.copy(moodBase.fog).lerp(moodTmp.copy(moodBase.fog).multiply(st.tint), st.tintAmt).multiplyScalar(1 - st.dim * 0.8);
    moodTmp.setRGB(1, 1, 1).lerp(moodSky.copy(st.tint), st.tintAmt).multiplyScalar(1 - st.dim * 0.9);
    arenaRenderer.setSkyMood(moodTmp);
  };
  const shakeOffset = new THREE.Vector3();
  let replayWasPlaying = false;
  /** Garage engine preview clock (seconds since it started, -1 = off). */
  let enginePreviewT = -1;
  const ENGINE_PREVIEW_LEN = 3.6;
  /** Virtual road speed + throttle for the garage engine preview at time t. */
  const enginePreviewCurve = (t: number): [number, number] => {
    if (t < 0.3) return [0, 0];
    if (t < 2.3) {
      const u = (t - 0.3) / 2.0;
      return [2250 * (1 - Math.pow(1 - u, 1.7)), 1];
    }
    return [2250 * Math.exp(-(t - 2.3) * 2.6), 0];
  };

  const cameraController = new CameraController();
  const garageCam = new GarageCamera(renderer.domElement);
  const sound = new SoundEngine();
  const replayManager = new ReplayManager();

  // Load persisted settings early so initial mapTheme ('day' default) is used immediately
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
      graphicsDetail: detailForPreset(isSoftwareGL ? 'performance' : 'balanced'),
      mapTheme: 'day',
      timeOfDay: 'day',
      gameMode: 'soccar',
      autoGoalReplay: true,
      infiniteBoost: true,
      soundEnabled: true,
      showTelemetry: false,
      lockToWindow: true,
    },
  };
  const persisted = loadPersistedSettings(defaultPersisted);

  const labState: LabState = {
    carBodyIndex: persisted.practice.carBodyIndex,
    carPaintIndex: persisted.practice.carPaintIndex,
    graphicsQuality: isSoftwareGL && persisted.practice.graphicsQuality === 'high' ? 'performance' : persisted.practice.graphicsQuality,
    graphicsDetail:
      isSoftwareGL && persisted.practice.graphicsQuality === 'high'
        ? detailForPreset('performance')
        : persisted.practice.graphicsDetail ?? detailForPreset(persisted.practice.graphicsQuality === 'custom' ? 'balanced' : persisted.practice.graphicsQuality),
    mapTheme: persisted.practice.mapTheme,
    timeOfDay:
      persisted.practice.mapTheme === 'night'
        ? 'night'
        : persisted.practice.mapTheme === 'day' && persisted.practice.timeOfDay === 'night'
          ? 'day'
          : persisted.practice.timeOfDay ?? nativeTimeOfDay(persisted.practice.mapTheme),
    gameMode: persisted.practice.gameMode,
    autoGoalReplay: persisted.practice.autoGoalReplay,
    infiniteBoost: persisted.practice.infiniteBoost,
    timeScale: 1.0,
    debugHitbox: false,
    debugArenaWireframe: false,
    showTelemetry: persisted.practice.showTelemetry,
    soundEnabled: persisted.practice.soundEnabled,
    lockToWindow: persisted.practice.lockToWindow,
    camera: { ...persisted.camera },
    input: { ...persisted.input },
    keybinds: cloneKeybinds(persisted.keybinds),
  };

  const windowLock = new WindowLock(canvas, labState.lockToWindow);

  // Scoped PMREM stadium reflections — applied ONLY to Car & Ball (NOT globally to scene!)
  let cachedEnvMap: THREE.Texture | null = isSoftwareGL ? null : buildStadiumEnvironmentMap(renderer, labState.mapTheme);
  let cachedEnvTheme: MapLightingTheme = labState.mapTheme;
  let activeEnvMap: THREE.Texture | null = cachedEnvMap;
  const currentEnvMapRef = () => activeEnvMap;

  const arenaRenderer = new ArenaRenderer(arenaBundle, labState.mapTheme);
  scene.add(arenaRenderer.group);

  const carRenderer = new CarRenderer(scene, activeEnvMap);
  preloadGlbCarModels(labState.carBodyIndex);
  const remoteCarRenderers: CarRenderer[] = [];
  const snowContactBuf = new Float32Array(16);
  const snowBodyBuf = new Float32Array(6);
  const ballRenderer = new BallRenderer(scene, activeEnvMap);
  const vfxManager = new VFXManager(scene);
  const postFX = new PostFX();
  let loadout: Loadout = loadLoadout();
  let localTeam: 0 | 1 = 0;
  carRenderer.setLoadout(loadout, 0);
  let garage: Garage | null = null;
  let playMenu: PlayMenu | null = null;
  let training: TrainingController | null = null;
  let accountPanel: AccountPanel | null = null;
  let adminPanel: AdminPanel | null = null;
  let bugReport: BugReportDialog | null = null;
  let banNotice: BanNotice | null = null;
  let accountBan: PlayerBan | null = null;
  let isAdminUser = false;
  let hasBeta = false;
  let currentAccountStatus: AccountStatus = { available: false, account: null };
  let registryConnected = false;
  let localUnlockedTags: PlayerTagId[] = [];
  let localActiveTags: PlayerTagId[] = [];
  let localGalaxyName = false;
  let lastSentMetaKey = '';
  let cratesPanel: CratesPanel | null = null;
  // Level, XP, crates and the garage items this player owns (guest: this device; signed in: server)
  const progress = new ProgressService();
  // Beta items and anything not earned yet stay locked until the account check says otherwise
  loadout = progress.enforce(enforceUnlocks(loadout, false));
  carRenderer.setLoadout(loadout, 0);
  let prevLocalBoost = -1;
  let lastCrowdOohAt = 0;
  // Decoding a cosmetics string allocates; remote cars ask every frame, so memoise by string
  const loadoutCache = new Map<string, Loadout>();
  const decodeCached = (code: string | undefined): Loadout => {
    const key = code ?? '';
    let l = loadoutCache.get(key);
    if (!l) {
      l = decodeLoadout(code);
      // someone's gallery horn: fetch it now so it's ready the moment they score
      const clip = clipIdFromHorn(l.goalHorn);
      if (clip) void sound.prefetchClip(clip);
      if (loadoutCache.size > 64) loadoutCache.clear();
      loadoutCache.set(key, l);
    }
    return l;
  };
  const pointPopups = new PointPopups(document.body);
  let myStatBaseline: { goals: number; shots: number; saves: number; epicSaves: number; demos: number } | null = null;
  const fpPrevBall = { pos: [0, 0, 93] as [number, number, number], vel: [0, 0, 0] as [number, number, number] };
  /** Where (x) and when the ball crosses goal line y = goalY, ignoring bounces; null if not heading there. */
  const crossing = (pos: [number, number, number], vel: [number, number, number], goalY: number) => {
    const dy = goalY - pos[1];
    if (Math.abs(vel[1]) < 1 || Math.sign(dy) !== Math.sign(vel[1])) return null;
    const t = dy / vel[1];
    return { x: pos[0] + vel[0] * t, t };
  };
  /** Shots only count when struck inside the opponent's penalty box (pitch markings: 3200 wide x 1280 deep, small grace margin). */
  const inAttackBox = (pos: [number, number, number], enemyGoalY: number): boolean =>
    Math.abs(pos[0]) < 1600 + 160 && Math.abs(pos[1]) > 5120 - 1280 - 220 && Math.sign(pos[1]) === Math.sign(enemyGoalY);
  /** Free Play / training: classify the local player's touch (Blue attacks +Y) */
  const classifyFreePlayTouch = (pos: [number, number, number], vel: [number, number, number]): PointEvent | null => {
    const before = crossing(fpPrevBall.pos, fpPrevBall.vel, -5120);
    const stillIn = crossing(pos, vel, -5120);
    if (before && before.t < 1.6 && Math.abs(before.x) < 950 && !(stillIn && stillIn.t < 2 && Math.abs(stillIn.x) < 950)) {
      // epic = a close save: about to cross, right at the line, or a rocket
      return before.t < 0.4 || Math.abs(fpPrevBall.pos[1]) > 4650 || Math.hypot(...fpPrevBall.vel) > 2500 ? 'epicSave' : 'save';
    }
    const after = crossing(pos, vel, 5120);
    if (after && after.t < 2.5 && Math.abs(after.x) < 1000 && inAttackBox(pos, 5120)) return 'shot';
    if (fpPrevBall.pos[1] < -2600 && vel[1] > 1300) return 'clear';
    return null;
  };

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
  let lastSoftHitAudioAt = 0;
  // Online / bot-match touch audio: the snapshot's hit tick isn't per-player, so detect
  // touches from the ball's velocity impulse and attribute them to the nearest car.
  const prevBallVelForHit: [number, number, number] = [0, 0, 0];
  let prevBallVelValid = false;
  let lastNetHitAudioAt = 0;
  let prevBallVelAt = 0;
  let prevHasJumped = false;
  let prevHasSecond = false;
  let prevOnGround = true;
  const prevCarVelRL: [number, number, number] = [0, 0, 0];
  let prevSupersonic = false;
  let prevGoalTeam = -1;
  let prevMatchPhase = 'lobby';
  let prevCountdownNum = 0;
  let currentPixelRatio = 1.0;
  let lastOnlineGoalEvent: GoalEventPayload | null = null;
  let lastArenaRenderedMode: GameModeId = 'soccar';

  // Zero-GC fixed-timestep render interpolation (120Hz physics -> silky-smooth 60/75/120/144Hz flips!)
  const interpMat = new THREE.Matrix4();
  const currCarQuat = new THREE.Quaternion();
  const currBallQuat = new THREE.Quaternion();
  const tmpCarQuat = new THREE.Quaternion();
  const tmpBallQuat = new THREE.Quaternion();

  const basisRLToQuat = (
    fwd: [number, number, number],
    right: [number, number, number],
    up: [number, number, number],
    outQ: THREE.Quaternion
  ) => {
    interpMat.set(
      fwd[0], right[0], up[0], 0,
      fwd[1], right[1], up[1], 0,
      fwd[2], right[2], up[2], 0,
      0, 0, 0, 1
    );
    outQ.setFromRotationMatrix(interpMat);
  };

  const quatToBasisRL = (
    q: THREE.Quaternion,
    fwd: [number, number, number],
    right: [number, number, number],
    up: [number, number, number]
  ) => {
    interpMat.makeRotationFromQuaternion(q);
    const e = interpMat.elements;
    fwd[0] = e[0]; fwd[1] = e[1]; fwd[2] = e[2];
    right[0] = e[4]; right[1] = e[5]; right[2] = e[6];
    up[0] = e[8]; up[1] = e[9]; up[2] = e[10];
  };

  const prevPose = {
    valid: false,
    carPos: [0, 0, 0] as [number, number, number],
    carQuat: new THREE.Quaternion(),
    ballPos: [0, 0, 0] as [number, number, number],
    ballQuat: new THREE.Quaternion(),
    wheelSusp: [0, 0, 0, 0],
    wheelSteer: [0, 0, 0, 0],
  };

  const capturePrevPose = (s: SimSnapshot) => {
    prevPose.valid = true;
    prevPose.carPos[0] = s.carPosRL[0];
    prevPose.carPos[1] = s.carPosRL[1];
    prevPose.carPos[2] = s.carPosRL[2];
    basisRLToQuat(s.carFwdRL, s.carRightRL, s.carUpRL, prevPose.carQuat);
    prevPose.ballPos[0] = s.ballPosRL[0];
    prevPose.ballPos[1] = s.ballPosRL[1];
    prevPose.ballPos[2] = s.ballPosRL[2];
    basisRLToQuat(s.ballFwdRL, s.ballRightRL, s.ballUpRL, prevPose.ballQuat);
    for (let i = 0; i < 4; i++) {
      prevPose.wheelSusp[i] = s.wheels[i].suspensionLength;
      prevPose.wheelSteer[i] = s.wheels[i].steerAngle;
    }
  };

  // Reusable interpolated snapshot (allocated once; mutated in-place per frame!)
  const renderSnap: SimSnapshot = {
    ...sim.state,
    carPosRL: [...sim.state.carPosRL] as [number, number, number],
    carFwdRL: [...sim.state.carFwdRL] as [number, number, number],
    carRightRL: [...sim.state.carRightRL] as [number, number, number],
    carUpRL: [...sim.state.carUpRL] as [number, number, number],
    ballPosRL: [...sim.state.ballPosRL] as [number, number, number],
    ballFwdRL: [...sim.state.ballFwdRL] as [number, number, number],
    ballRightRL: [...sim.state.ballRightRL] as [number, number, number],
    ballUpRL: [...sim.state.ballUpRL] as [number, number, number],
    wheels: sim.state.wheels.map((w) => ({
      ...w,
      hardPointRL: [...w.hardPointRL] as [number, number, number],
      contactPointRL: [...w.contactPointRL] as [number, number, number],
    })) as SimSnapshot['wheels'],
  };

  const buildInterpolatedRenderState = (curr: SimSnapshot, alpha: number): SimSnapshot => {
    renderSnap.tickCount = curr.tickCount;
    renderSnap.carVelRL = curr.carVelRL;
    renderSnap.carAngVelRL = curr.carAngVelRL;
    renderSnap.carBoost = curr.carBoost;
    renderSnap.isOnGround = curr.isOnGround;
    renderSnap.isSupersonic = curr.isSupersonic;
    renderSnap.isBoosting = curr.isBoosting;
    renderSnap.isJumping = curr.isJumping;
    renderSnap.hasJumped = curr.hasJumped;
    renderSnap.hasDoubleJumped = curr.hasDoubleJumped;
    renderSnap.hasFlipped = curr.hasFlipped;
    renderSnap.isFlipping = curr.isFlipping;
    renderSnap.handbrakeVal = curr.handbrakeVal;
    renderSnap.worldContact = curr.worldContact;
    renderSnap.isDemoed = curr.isDemoed;
    renderSnap.demoRespawnTimer = curr.demoRespawnTimer;
    renderSnap.carBodyIndex = curr.carBodyIndex;
    renderSnap.forwardSpeedUU = curr.forwardSpeedUU;
    renderSnap.groundNormalRL = curr.groundNormalRL;
    renderSnap.ballVelRL = curr.ballVelRL;
    renderSnap.ballAngVelRL = curr.ballAngVelRL;
    renderSnap.lastBallHitTick = curr.lastBallHitTick;
    renderSnap.lastBallHitRelPosRL = curr.lastBallHitRelPosRL;
    renderSnap.lastBallHitExtraVel = curr.lastBallHitExtraVel;
    renderSnap.goalScoredTeam = curr.goalScoredTeam;
    renderSnap.goalSpeedKmh = curr.goalSpeedKmh;
    renderSnap.ballExploded = curr.ballExploded;
    renderSnap.goalExplosionActive = curr.goalExplosionActive;
    renderSnap.goalExplosionOriginRL = curr.goalExplosionOriginRL;
    renderSnap.goalExplosionRadius = curr.goalExplosionRadius;
    renderSnap.goalExplosionLifeTime = curr.goalExplosionLifeTime;
    renderSnap.goalExplosionHitCar = curr.goalExplosionHitCar;
    renderSnap.postGoalTicks = curr.postGoalTicks;
    renderSnap.postGoalTimeDilation = curr.postGoalTimeDilation;
    renderSnap.boostPads = curr.boostPads;
    renderSnap.carCount = curr.carCount;
    renderSnap.cars = curr.cars;
    renderSnap.gameMode = curr.gameMode;
    renderSnap.hsTargetSpeed = curr.hsTargetSpeed;
    renderSnap.hsTargetDir = curr.hsTargetDir;
    renderSnap.dsChargeLevel = curr.dsChargeLevel;
    renderSnap.dsAbsorbedForce = curr.dsAbsorbedForce;
    renderSnap.dsTargetDir = curr.dsTargetDir;
    renderSnap.ballRadius = curr.ballRadius;
    renderSnap.dropshotTiles = curr.dropshotTiles;

    const useInterp = prevPose.valid && alpha < 0.999 && !curr.isDemoed;
    let carA = 1.0;
    let ballA = 1.0;
    if (useInterp) {
      const cdx = curr.carPosRL[0] - prevPose.carPos[0];
      const cdy = curr.carPosRL[1] - prevPose.carPos[1];
      const cdz = curr.carPosRL[2] - prevPose.carPos[2];
      if (cdx * cdx + cdy * cdy + cdz * cdz < 340 * 340) carA = alpha;

      const bdx = curr.ballPosRL[0] - prevPose.ballPos[0];
      const bdy = curr.ballPosRL[1] - prevPose.ballPos[1];
      const bdz = curr.ballPosRL[2] - prevPose.ballPos[2];
      if (!curr.ballExploded && bdx * bdx + bdy * bdy + bdz * bdz < 500 * 500) ballA = alpha;
    }

    if (carA < 0.999) {
      const inv = 1 - carA;
      renderSnap.carPosRL[0] = prevPose.carPos[0] * inv + curr.carPosRL[0] * carA;
      renderSnap.carPosRL[1] = prevPose.carPos[1] * inv + curr.carPosRL[1] * carA;
      renderSnap.carPosRL[2] = prevPose.carPos[2] * inv + curr.carPosRL[2] * carA;
      basisRLToQuat(curr.carFwdRL, curr.carRightRL, curr.carUpRL, currCarQuat);
      tmpCarQuat.copy(prevPose.carQuat).slerp(currCarQuat, carA);
      quatToBasisRL(tmpCarQuat, renderSnap.carFwdRL, renderSnap.carRightRL, renderSnap.carUpRL);
      for (let i = 0; i < 4; i++) {
        const wOut = renderSnap.wheels[i];
        const wCur = curr.wheels[i];
        wOut.inContact = wCur.inContact;
        wOut.suspensionLength = prevPose.wheelSusp[i] * inv + wCur.suspensionLength * carA;
        wOut.steerAngle = prevPose.wheelSteer[i] * inv + wCur.steerAngle * carA;
        wOut.hardPointRL = wCur.hardPointRL;
        wOut.contactPointRL = wCur.contactPointRL;
      }
    } else {
      renderSnap.carPosRL[0] = curr.carPosRL[0];
      renderSnap.carPosRL[1] = curr.carPosRL[1];
      renderSnap.carPosRL[2] = curr.carPosRL[2];
      renderSnap.carFwdRL[0] = curr.carFwdRL[0];
      renderSnap.carFwdRL[1] = curr.carFwdRL[1];
      renderSnap.carFwdRL[2] = curr.carFwdRL[2];
      renderSnap.carRightRL[0] = curr.carRightRL[0];
      renderSnap.carRightRL[1] = curr.carRightRL[1];
      renderSnap.carRightRL[2] = curr.carRightRL[2];
      renderSnap.carUpRL[0] = curr.carUpRL[0];
      renderSnap.carUpRL[1] = curr.carUpRL[1];
      renderSnap.carUpRL[2] = curr.carUpRL[2];
      for (let i = 0; i < 4; i++) {
        const wOut = renderSnap.wheels[i];
        const wCur = curr.wheels[i];
        wOut.inContact = wCur.inContact;
        wOut.suspensionLength = wCur.suspensionLength;
        wOut.steerAngle = wCur.steerAngle;
        wOut.hardPointRL = wCur.hardPointRL;
        wOut.contactPointRL = wCur.contactPointRL;
      }
    }

    if (ballA < 0.999) {
      const inv = 1 - ballA;
      renderSnap.ballPosRL[0] = prevPose.ballPos[0] * inv + curr.ballPosRL[0] * ballA;
      renderSnap.ballPosRL[1] = prevPose.ballPos[1] * inv + curr.ballPosRL[1] * ballA;
      renderSnap.ballPosRL[2] = prevPose.ballPos[2] * inv + curr.ballPosRL[2] * ballA;
      basisRLToQuat(curr.ballFwdRL, curr.ballRightRL, curr.ballUpRL, currBallQuat);
      tmpBallQuat.copy(prevPose.ballQuat).slerp(currBallQuat, ballA);
      quatToBasisRL(tmpBallQuat, renderSnap.ballFwdRL, renderSnap.ballRightRL, renderSnap.ballUpRL);
    } else {
      renderSnap.ballPosRL[0] = curr.ballPosRL[0];
      renderSnap.ballPosRL[1] = curr.ballPosRL[1];
      renderSnap.ballPosRL[2] = curr.ballPosRL[2];
      renderSnap.ballFwdRL[0] = curr.ballFwdRL[0];
      renderSnap.ballFwdRL[1] = curr.ballFwdRL[1];
      renderSnap.ballFwdRL[2] = curr.ballFwdRL[2];
      renderSnap.ballRightRL[0] = curr.ballRightRL[0];
      renderSnap.ballRightRL[1] = curr.ballRightRL[1];
      renderSnap.ballRightRL[2] = curr.ballRightRL[2];
      renderSnap.ballUpRL[0] = curr.ballUpRL[0];
      renderSnap.ballUpRL[1] = curr.ballUpRL[1];
      renderSnap.ballUpRL[2] = curr.ballUpRL[2];
    }

    return renderSnap;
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
        graphicsDetail: { ...labState.graphicsDetail },
        mapTheme: personalMap?.theme ?? labState.mapTheme,
        timeOfDay: personalMap?.tod ?? labState.timeOfDay,
        gameMode: labState.gameMode,
        autoGoalReplay: labState.autoGoalReplay,
        infiniteBoost: labState.infiniteBoost,
        soundEnabled: labState.soundEnabled,
        showTelemetry: labState.showTelemetry,
        lockToWindow: labState.lockToWindow,
      },
    });
  };

  const setRenderScale = (pr: number) => {
    currentPixelRatio = pr;
    renderer.setPixelRatio(pr);
    renderer.setSize(window.innerWidth, window.innerHeight);
    vfxManager.setPixelRatio(pr);
  };

  const syncEnvMaps = (useEnv: boolean) => {
    if (useEnv && (!cachedEnvMap || cachedEnvTheme !== labState.mapTheme)) {
      cachedEnvMap?.dispose();
      cachedEnvMap = buildStadiumEnvironmentMap(renderer, labState.mapTheme);
      cachedEnvTheme = labState.mapTheme;
    }
    activeEnvMap = useEnv ? cachedEnvMap : null;
    carRenderer.setEnvMap(activeEnvMap);
    for (const r of remoteCarRenderers) r.setEnvMap(activeEnvMap);
    ballRenderer.setEnvMap(activeEnvMap);
  };

  /** Light the map for a time of day it doesn't natively have (the sky is re-graded by the arena). */
  const TOD_LIGHT: Record<TimeOfDay, { hemi: number; hemiGround: number; hemiI: number; sun: number; sunI: number; fog: number; bg: number; exposure: number; rays: number }> = {
    dawn: { hemi: 0xb0bfe0, hemiGround: 0x4d4a48, hemiI: 1.05, sun: 0xffc49a, sunI: 1.4, fog: 0xd9c2bd, bg: 0xc7b3c0, exposure: 1.02, rays: 0xffc79a },
    day: { hemi: 0xbfd6ff, hemiGround: 0x4a4560, hemiI: 1.25, sun: 0xfff1e0, sunI: 1.75, fog: 0xcdd7ee, bg: 0x9cc6f0, exposure: 1.0, rays: 0xfff3dc },
    sunset: { hemi: 0xd49a90, hemiGround: 0x3a2c34, hemiI: 1.0, sun: 0xff944c, sunI: 1.55, fog: 0xd9906f, bg: 0xcf8a74, exposure: 1.04, rays: 0xffa25a },
    night: { hemi: 0x5f7aa8, hemiGround: 0x1a2233, hemiI: 0.85, sun: 0xbcd2ff, sunI: 1.1, fog: 0x1a2640, bg: 0x0b1426, exposure: 1.12, rays: 0x9fbcff },
  };
  const applyTimeOfDayGrade = () => {
    endStadiumMood();
    const theme = labState.mapTheme;
    const tod = labState.timeOfDay;
    arenaRenderer.setTimeOfDay(tod);
    const sky = arenaRenderer.skySunDir;
    postFX.lightDir.copy(sky).normalize();
    const native = tod === nativeTimeOfDay(theme);
    const g = TOD_LIGHT[tod];
    postFX.rayColor.setHex(native ? (theme === 'neon' ? 0xc79bff : theme === 'night' ? 0x9fc2ff : 0xfff1d6) : g.rays);
    postFX.rayStrength = tod === 'night' ? 0.32 : tod === 'day' ? 0.42 : 0.6;
    postFX.bloomThreshold = tod === 'night' ? 0.75 : 0.95;
    postFX.bloomStrength = tod === 'night' ? 0.55 : 0.38;
    vfxManager.spotlights.setStrength(tod === 'night' ? 0.85 : tod === 'day' ? 1.7 : 1.25);
    if (native) return;
    // snow throws coloured light everywhere, so its tints are kept gentler
    const soft = theme === 'snow' ? (tod === 'night' ? 0.0 : 0.45) : 0;
    const white = new THREE.Color(1, 1, 1);
    hemiLight.color.setHex(g.hemi).lerp(white, soft);
    hemiLight.groundColor.setHex(g.hemiGround);
    hemiLight.intensity = g.hemiI * (theme === 'snow' ? (tod === 'night' ? 0.55 : 0.85) : 1);
    sunLight.color.setHex(g.sun).lerp(white, soft);
    sunLight.intensity = g.sunI * (theme === 'snow' ? (tod === 'night' ? 0.6 : 0.8) : 1);
    if (tod !== 'night') sunLight.position.copy(sky).multiplyScalar(5200).setY(Math.max(1600, sky.y * 5200));
    if (scene.fog) scene.fog.color.setHex(g.fog);
    scene.background = new THREE.Color(g.bg);
    renderer.toneMappingExposure = g.exposure;
  };

  const applyTextureQuality = () => {
    const level = labState.graphicsDetail.textures;
    const max = Math.min(16, renderer.capabilities.getMaxAnisotropy());
    const aniso = level === 'low' ? 1 : level === 'medium' ? Math.min(4, max) : max;
    const seen = new Set<THREE.Texture>();
    const visit = (t: unknown) => {
      if (!(t instanceof THREE.Texture) || seen.has(t) || t instanceof THREE.DataTexture || (t as THREE.Texture & { isRenderTargetTexture?: boolean }).isRenderTargetTexture) return;
      seen.add(t);
      if (t.anisotropy !== aniso) {
        t.anisotropy = aniso;
        t.needsUpdate = true;
      }
    };
    scene.traverse((obj) => {
      const mats = (obj as THREE.Mesh).material;
      if (!mats) return;
      for (const m of Array.isArray(mats) ? mats : [mats]) {
        const rec = m as unknown as Record<string, unknown>;
        for (const k of ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'emissiveMap', 'aoMap', 'bumpMap', 'alphaMap']) visit(rec[k]);
        const uniforms = (m as THREE.ShaderMaterial).uniforms;
        if (uniforms) for (const u of Object.values(uniforms)) visit(u?.value);
      }
    });
  };

  /** While a room's host map is shown, the player's own map waits here to be restored. */
  let personalMap: { theme: MapLightingTheme; tod: TimeOfDay } | null = null;
  let applyingRoomMap = false;
  const showRoomMap = (theme: MapLightingTheme | undefined, tod: TimeOfDay | undefined) => {
    if (!theme) return;
    const t = tod ?? nativeTimeOfDay(theme);
    if (theme === labState.mapTheme && t === labState.timeOfDay) return;
    const saved = personalMap ?? { theme: labState.mapTheme, tod: labState.timeOfDay };
    applyingRoomMap = true;
    labState.timeOfDay = t;
    applyMapTheme(theme, false);
    applyingRoomMap = false;
    personalMap = saved;
    drawer?.syncTimeOfDay(t);
  };
  const restorePersonalMap = () => {
    if (!personalMap) return;
    const p = personalMap;
    applyingRoomMap = true;
    labState.timeOfDay = p.tod;
    applyMapTheme(p.theme, false);
    applyingRoomMap = false;
    personalMap = null;
    drawer?.syncTimeOfDay(p.tod);
  };

  /** Pick a map from a menu: its own native time of day, and (when hosting) the room's map too. */
  const selectMap = (theme: MapLightingTheme) => {
    if (theme === labState.mapTheme) {
      online?.setLocalMap(theme, labState.timeOfDay);
      return;
    }
    labState.timeOfDay = nativeTimeOfDay(theme);
    applyMapTheme(theme);
    drawer?.syncTimeOfDay(labState.timeOfDay);
  };

  const applyMapTheme = (theme: MapLightingTheme, persist = true) => {
    endStadiumMood();
    labState.mapTheme = theme;
    const isDay = theme === 'day';
    arenaRenderer.setTheme(theme);
    vfxManager.spotlights.setRimScale(theme === 'snow' ? 1.14 : 1);
    // the winter valley's mountains sit up to ~25k uu out: see them from anywhere on the pitch
    camera.far = theme === 'snow' ? 42000 : 24000;
    camera.updateProjectionMatrix();

    if (isDay) {
      scene.background = new THREE.Color(0x8ec8f5);
      scene.fog = new THREE.Fog(0xbadcf8, 12500, 32000);
      hemiLight.color.setHex(0x9bd0ff);
      hemiLight.groundColor.setHex(0x2f6c42);
      hemiLight.intensity = 1.25;
      sunLight.color.setHex(0xfff7e8);
      sunLight.intensity = 2.15;
      sunLight.position.set(-2800, 4400, -2400);
      renderer.toneMappingExposure = 1.06;
    } else if (theme === 'snow') {
      // overcast winter afternoon: soft cool sky light, low haze, gentle sun
      scene.background = new THREE.Color(0xc4d1df);
      scene.fog = new THREE.Fog(0xd3dde9, 9000, 36000);
      hemiLight.color.setHex(0xe4eeff);
      hemiLight.groundColor.setHex(0x8696a8);
      hemiLight.intensity = 1.3;
      sunLight.color.setHex(0xfff3e6);
      sunLight.intensity = 1.55;
      sunLight.position.set(-2600, 3600, -2900);
      renderer.toneMappingExposure = 0.98;
    } else if (theme === 'neon') {
      scene.background = new THREE.Color(0x0a0420);
      scene.fog = new THREE.FogExp2(0x1a0b33, 0.000022);
      hemiLight.color.setHex(0xc58bff);
      hemiLight.groundColor.setHex(0x1b2d4a);
      hemiLight.intensity = 1.2;
      sunLight.color.setHex(0xffd6f5);
      sunLight.intensity = 1.6;
      sunLight.position.set(-2600, 3900, -2400);
      renderer.toneMappingExposure = 1.16;
    } else {
      scene.background = new THREE.Color(0x0b1629);
      scene.fog = new THREE.FogExp2(0x0f203b, 0.000028);
      hemiLight.color.setHex(0x7fb4eb);
      hemiLight.groundColor.setHex(0x1e3f2f);
      hemiLight.intensity = 1.15;
      sunLight.color.setHex(0xe8f3ff);
      sunLight.intensity = 1.75;
      sunLight.position.set(-2600, 3900, -2400);
      renderer.toneMappingExposure = 1.14;
    }

    applyTimeOfDayGrade();
    // our own choice (not a room's) is what we share when hosting
    if (!applyingRoomMap) {
      personalMap = null;
      online?.setLocalMap(theme, labState.timeOfDay);
    }
    syncEnvMaps(labState.graphicsDetail.reflections !== 'off');
    applyTextureQuality();
    if (hud) hud.syncThemeButton(theme);
    if (drawer) drawer.syncMapTheme(theme);
    if (persist) persistNow();
  };

  const applyGraphicsQuality = (quality: LabState['graphicsQuality']) => {
    labState.graphicsQuality = quality;
    if (quality !== 'custom') labState.graphicsDetail = detailForPreset(quality);
    drawer?.syncGraphics(labState.graphicsQuality, labState.graphicsDetail);
    applyGraphicsDetail();
  };

  const applyGraphicsDetail = () => {
    const quality = labState.graphicsQuality;
    const d = labState.graphicsDetail;
    const dpr = window.devicePixelRatio || 1;
    const isFast = quality === 'performance';
    const targetPr = quality === 'performance' ? (isSoftwareGL ? 0.72 : 1.0) : quality === 'high' ? Math.min(dpr, 1.75) : Math.min(dpr, 1.25);

    const useShadows = d.shadows !== 'off' && !isSoftwareGL;
    const shadowType = d.shadows === 'high' ? THREE.PCFSoftShadowMap : THREE.PCFShadowMap;
    const shadowSize = d.shadows === 'high' ? 2048 : 1024;
    const shadowsChanged = renderer.shadowMap.enabled !== useShadows || (useShadows && renderer.shadowMap.type !== shadowType);
    setRenderScale(targetPr);
    renderer.shadowMap.enabled = useShadows;
    renderer.shadowMap.type = shadowType;
    if (sunLight.shadow.mapSize.x !== shadowSize) {
      sunLight.shadow.mapSize.set(shadowSize, shadowSize);
      sunLight.shadow.map?.dispose();
      sunLight.shadow.map = null;
    }
    sunLight.castShadow = useShadows;
    renderer.shadowMap.needsUpdate = useShadows;

    arenaRenderer.setPerformanceMode(isFast);
    arenaRenderer.neonSkyline.setReflections(d.reflections === 'high');
    vfxManager.celWave.setQuality(!isFast);
    syncEnvMaps(d.reflections !== 'off');
    applyTextureQuality();
    postFX.configure(isSoftwareGL ? 'off' : d.bloom, isSoftwareGL ? 'off' : d.rays, !isFast && quality !== 'balanced');
    if (shadowsChanged) {
      scene.traverse((obj) => {
        const mat = (obj as THREE.Mesh).material;
        if (Array.isArray(mat)) mat.forEach((m) => (m.needsUpdate = true));
        else if (mat) mat.needsUpdate = true;
      });
    }
  };

  let hud!: HudController;
  let drawer!: SettingsDrawer;
  let onlineModal!: OnlineModal;
  let online!: OnlineManager;
  let input!: InputManager;
  let touchControls: TouchControls | null = null;
  let touchSuspended = false;

  const ensureArenaMode = (mode: GameModeId) => {
    if (mode !== lastArenaRenderedMode) {
      lastArenaRenderedMode = mode;
      arenaRenderer.setGameMode(mode);
    }
  };

  let prevUiLocked = false;
  const botPause = new BotPause(document.body);
  // ---------- Photo mode: a free camera over a frozen (or running) world ----------
  const freeCam = new FreeCam(canvas);
  let photoMode = false;
  let photoFreeze = true;
  let photoCaptureQueued = false;
  const photoBar = new PhotoModeBar(document.getElementById('app') ?? document.body, {
    onExit: () => setPhotoMode(false),
    onCapture: () => {
      photoCaptureQueued = true;
    },
    onNoclipChange: (on) => {
      freeCam.noclip = on;
    },
    onFreezeChange: (on) => {
      photoFreeze = on;
    },
    onFovChange: (fov) => {
      freeCam.fov = fov;
    },
  });
  function setPhotoMode(on: boolean): void {
    if (on === photoMode) return;
    if (on) {
      // not in online or bot matches (the world can't stop for everyone), and not during a replay
      if (online?.isInMatch || replayManager.isPlaying) return;
      if (garage?.isOpen) garage.toggle();
      if (playMenu?.isOpen) playMenu.setOpen(false);
      if (drawer?.isOpen) drawer.setOpen(false);
      if (accountPanel?.isOpen) accountPanel.setOpen(false);
      if (cratesPanel?.isOpen) cratesPanel.setOpen(false);
      photoMode = true;
      freeCam.startFrom(camera);
      freeCam.setActive(true);
      photoBar.open({ noclip: freeCam.noclip, freeze: photoFreeze, fov: freeCam.fov });
    } else {
      photoMode = false;
      freeCam.setActive(false);
      photoBar.close();
      cameraController.snapToState(sim.state, camera);
    }
    syncControlsLock();
  }

  const syncControlsLock = () => {
    // "UI lock" = a menu, modal or chat input has focus: keys pressed there must not leak into driving.
    const uiLocked =
      drawer.isOpen ||
      onlineModal.isOpen ||
      hud.isChatInputFocused() ||
      !!garage?.isOpen ||
      !!playMenu?.isOpen ||
      !!accountPanel?.isOpen ||
      !!cratesPanel?.isOpen ||
      !!adminPanel?.isOpen ||
      !!bugReport?.isOpen ||
      !!banNotice?.isOpen ||
      botPause.isPaused() ||
      photoMode ||
      !!training?.showingSummary;
    // Replays also lock driving, but (like RL) keep tracking held keys/buttons so a player can hold
    // boost/throttle through the replay + kickoff countdown and launch instantly at GO.
    const locked = uiLocked || replayManager.isPlaying;
    touchSuspended = uiLocked;
    touchControls?.setSuspended(uiLocked || replayManager.kind === 'theater');
    input.controlsLocked = locked;
    input.trackHeldWhileLocked = !uiLocked;
    if (locked) {
      sound.setBoosting(false);
    }
    // Only flush on a real UI-lock -> unlocked transition (closing a menu/chat). Previously this flushed on
    // EVERY room-state change (e.g. countdown -> GO!), wiping held keys & mouse buttons so players holding
    // boost/throttle through the kickoff countdown didn't move at GO.
    if (prevUiLocked && !uiLocked) {
      input.flushInputs();
    }
    prevUiLocked = uiLocked;
  };

  const setDebugOverlay = (val: boolean) => {
    labState.debugHitbox = val;
    carRenderer.setDebugVisible(val);
    ballRenderer.setDebugVisible(val);
    drawer.syncDebugToggle(val);
  };

  const resetFreePlay = (preset = 5) => {
    if (online?.isInMatch) return;
    if (replayManager.isPlaying) {
      replayManager.stop();
      hud.updateReplayUI({
        kind: 'none',
        paused: false,
        speed: 1,
        cameraMode: replayManager.cameraMode,
        currentTimeSec: 0,
        durationSec: 0,
        meta: null,
      });
    }
    prevGoalTeam = -1;
    prevSupersonic = false;
    prevHasJumped = false;
    prevHasSecond = false;
    prevOnGround = true;
    prevPose.valid = false;
    sound.stopGoalSong();
    sim.resetKickoff(preset);
    if (sim.state.gameMode === 'dropshot') {
      sim.resetDropshotTiles();
      arenaRenderer.updateDropshotTiles(sim.state.dropshotTiles);
    }
    ensureArenaMode(sim.state.gameMode);
    vfxManager.clearTrails();
    carRenderer.update(sim.state, cameraController.ballCam, 0, false);
    ballRenderer.update(sim.state, 0);
    cameraController.snapToState(sim.state, camera);
    syncControlsLock();
  };

  const applyGameMode = (mode: GameModeId, persist = true) => {
    if (online?.isInMatch) {
      drawer.syncGameMode(sim.state.gameMode);
      return;
    }
    labState.gameMode = mode;
    training?.stop();
    sim.setGameMode(mode);
    sim.setInfiniteBoost(mode === 'heatseeker' ? true : labState.infiniteBoost);
    ensureArenaMode(mode);
    replayManager.clearRing();
    resetFreePlay(5);
    drawer.syncGameMode(mode);
    if (persist) persistNow();
  };

  const triggerFreeplayAction = (actionId: number) => {
    if (online?.isInMatch || replayManager.isPlaying) return;
    prevGoalTeam = -1;
    prevPose.valid = false;
    sim.freeplayAction(actionId);
    ballRenderer.update(sim.state, 0);
    if (actionId === 5 || actionId === 6) {
      vfxManager.clearTrails();
      carRenderer.update(sim.state, cameraController.ballCam, 0, false);
      cameraController.snapToState(sim.state, camera);
    }
  };

  const restoreOfflineFreePlay = () => {
    myStatBaseline = null;
    replayManager.stop();
    if (localTeam !== 0) {
      localTeam = 0;
      carRenderer.setLoadout(loadout, 0, false);
    }
    hud.updateReplayUI({
      kind: 'none',
      paused: false,
      speed: 1,
      cameraMode: replayManager.cameraMode,
      currentTimeSec: 0,
      durationSec: 0,
      meta: null,
    });
    hud.clearChat();
    lastOnlineGoalEvent = null;
    for (const r of remoteCarRenderers) {
      r.setVisible(false);
      r.setNameplate(null, 0);
    }
    hud.setOnlineGoalEvent(null);
    prevMatchPhase = 'lobby';
    prevCountdownNum = 0;
    sim.setGameMode(labState.gameMode);
    sim.clearCars();
    sim.addCar(0, labState.carBodyIndex);
    sim.setLocalSlot(0);
    sim.setCarsFrozen(false);
    sim.setInfiniteBoost(labState.gameMode === 'heatseeker' ? true : labState.infiniteBoost);
    sim.setDodgeDeadzone(labState.input.dodgeDeadzone);
    sim.setSensitivities(labState.input.steerSensitivity, labState.input.aerialSensitivity);
    carRenderer.setPaintPreset(labState.carPaintIndex);
    carRenderer.setVisible(true);
    ensureArenaMode(labState.gameMode);
    replayManager.clearRing();
    resetFreePlay(5);
  };

  const openReplayTheater = () => {
    if (online?.isInMatch) return;
    if (drawer.isOpen) drawer.setOpen(false);
    if (onlineModal.isOpen) onlineModal.setOpen(false);
    const title = `${labState.gameMode.toUpperCase()} Free Play Replay`;
    if (replayManager.startTheaterFromBuffer(title, 0)) {
      cameraController.resetDirector();
      vfxManager.clearTrails();
      syncControlsLock();
    }
  };

  const exitReplay = () => {
    sound.stopGoalSong();
    if (!replayManager.isPlaying) return;
    const prevKind = replayManager.kind;
    if (prevKind === 'goal_instant' && online?.isInMatch) {
      online.skipGoalReplay();
      return;
    }
    replayManager.stop();
    hud.updateReplayUI({
      kind: 'none',
      paused: false,
      speed: 1,
      cameraMode: replayManager.cameraMode,
      currentTimeSec: 0,
      durationSec: 0,
      meta: null,
    });
    if (prevKind === 'goal_instant') {
      resetFreePlay(5);
    } else {
      ensureArenaMode(sim.state.gameMode);
      if (sim.state.gameMode === 'dropshot') {
        arenaRenderer.updateDropshotTiles(sim.state.dropshotTiles);
      }
      for (const r of remoteCarRenderers) r.setVisible(false);
      carRenderer.setPaintPreset(labState.carPaintIndex);
      cameraController.snapToState(sim.state, camera);
      syncControlsLock();
    }
  };

  const skipOrExitGoalReplay = () => {
    sound.stopGoalSong();
    if (replayManager.kind !== 'goal_instant') return;
    if (online?.isInMatch) {
      online.skipGoalReplay();
    } else {
      exitReplay();
    }
  };

  const saveReplayFile = () => {
    const file = replayManager.exportCurrentOrRecentReplay();
    if (!file) return;
    const blob = new Blob([JSON.stringify(file)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const stamp = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.href = url;
    a.download = `rl-replay-${file.meta.gameMode}-${stamp}.rlreplay.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  const replayFileInput = document.createElement('input');
  replayFileInput.type = 'file';
  replayFileInput.accept = '.json,.rlreplay.json,application/json';
  replayFileInput.style.display = 'none';
  document.body.appendChild(replayFileInput);
  replayFileInput.addEventListener('change', () => {
    const f = replayFileInput.files?.[0];
    replayFileInput.value = '';
    if (!f) return;
    f.text()
      .then((txt) => {
        const parsed = JSON.parse(txt) as SerializedReplayFile;
        if (replayManager.startTheaterFromFile(parsed)) {
          if (drawer.isOpen) drawer.setOpen(false);
          if (onlineModal.isOpen) onlineModal.setOpen(false);
          cameraController.resetDirector();
          vfxManager.clearTrails();
          syncControlsLock();
        }
      })
      .catch(() => {});
  });

  const loadReplayFile = () => {
    if (online?.isInMatch) return;
    replayFileInput.click();
  };

  const cycleReplayCamera = () => {
    const order: ReplayCameraMode[] = ['director', 'ball_cam', 'car_cam', 'free'];
    const idx = order.indexOf(replayManager.cameraMode);
    replayManager.cameraMode = order[(idx + 1) % order.length];
    if (replayManager.cameraMode === 'free') {
      // fly from wherever the previous camera was looking
      freeCam.startFrom(camera);
    } else if (replayManager.cameraMode === 'director') {
      cameraController.resetDirector();
    } else {
      cameraController.setBallCam(replayManager.cameraMode === 'ball_cam');
      cameraController.snapToState(replayManager.replaySnapshot, camera);
    }
  };

  const setDrawerOpen = (open: boolean) => {
    if (open && onlineModal.isOpen) onlineModal.setOpen(false);
    drawer.setOpen(open);
    syncControlsLock();
  };

  const setOnlineModalOpen = (open: boolean) => {
    // banned accounts can't play online: explain why instead of opening the lobby
    if (open && accountBan) {
      banNotice?.show(accountBan);
      return;
    }
    if (open && drawer.isOpen) drawer.setOpen(false);
    onlineModal.setOpen(open);
    syncControlsLock();
  };

  const toggleDrawer = () => {
    // Esc closes the Garage / Play menu first instead of opening the Lab drawer
    if (cratesPanel?.isOpen) {
      cratesPanel.back();
      return;
    }
    if (garage?.isOpen) {
      garage.setOpen(false);
      return;
    }
    if (playMenu?.isOpen) {
      playMenu.setOpen(false);
      return;
    }
    if (adminPanel?.isOpen) {
      adminPanel.setOpen(false);
      return;
    }
    if (banNotice?.isOpen) {
      banNotice.setOpen(false);
      return;
    }
    if (accountPanel?.isOpen) {
      accountPanel.setOpen(false);
      return;
    }
    if (hud.isChatInputFocused()) {
      hud.closeChatInput();
      return;
    }
    if (replayManager.kind === 'theater') {
      exitReplay();
      return;
    }
    if (onlineModal.isOpen) {
      setOnlineModalOpen(false);
      return;
    }
    setDrawerOpen(!drawer.isOpen);
  };

  const setInfiniteBoostMode = (infinite: boolean) => {
    if (online?.isInMatch) return;
    labState.infiniteBoost = infinite;
    sim.setInfiniteBoost(labState.gameMode === 'heatseeker' ? true : infinite);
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
    cosmetics: encodeLoadout(loadout),
    level: progress.progress.level,
    tags: localActiveTags.length ? localActiveTags.slice() : undefined,
    galaxyName: localGalaxyName || undefined,
  });

  hud = new HudController(hudRoot, {
    onFreeplayAction: triggerFreeplayAction,
    onReset: () => (training?.isActive ? training.restartShot() : resetFreePlay(5)),
    onToggleBallCam: () => cameraController.toggleBallCam(),
    onToggleInfiniteBoost: () => setInfiniteBoostMode(!labState.infiniteBoost),
    onToggleDebug: () => setDebugOverlay(!labState.debugHitbox),
    onToggleTheme: () => {
      const next: MapLightingTheme = labState.mapTheme === 'day' ? 'night' : labState.mapTheme === 'night' ? 'neon' : labState.mapTheme === 'neon' ? 'snow' : 'day';
      labState.timeOfDay = nativeTimeOfDay(next);
      applyMapTheme(next);
      drawer?.syncTimeOfDay(labState.timeOfDay);
    },
    onOpenReplayTheater: openReplayTheater,
    onOpenPhotoMode: () => setPhotoMode(true),
    onReportBug: () => bugReport?.setOpen(true),
    onToggleDrawer: toggleDrawer,
    onOpenOnline: () => setOnlineModalOpen(!onlineModal.isOpen),
    onOpenGarage: () => garage?.toggle(),
    onOpenPlay: () => playMenu?.setOpen(!playMenu.isOpen),
    onOpenAccount: () => accountPanel?.setOpen(!accountPanel.isOpen),
    onOpenCrates: () => cratesPanel?.setOpen(true),
    onRematch: () => online.rematch(),
    onReturnLobby: () => {
      online.returnToLobby();
      if (!online.isBotMatch) setOnlineModalOpen(true);
    },
    onLeaveOnline: () => {
      online.disconnect();
      setOnlineModalOpen(false);
    },
    onSendChat: (text, isQuick) => online.sendChat(text, isQuick),
    onChatFocusChange: () => syncControlsLock(),
    onSkipGoalReplay: skipOrExitGoalReplay,
    onReplayTogglePause: () => {
      if (replayManager.kind === 'theater') {
        replayManager.paused = !replayManager.paused;
      }
    },
    onReplaySeek: (timeSec) => replayManager.seek(timeSec),
    onReplaySetSpeed: (speed) => {
      replayManager.speed = speed;
    },
    onReplayCycleCamera: cycleReplayCamera,
    onReplayToggleNoclip: () => {
      freeCam.noclip = !freeCam.noclip;
    },
    onReplaySave: saveReplayFile,
    onReplayLoad: loadReplayFile,
    onReplayExit: exitReplay,
  });
  hud.setTelemetryVisible(labState.showTelemetry);
  hud.updateKeybindHints(labState.keybinds);
  hud.syncThemeButton(labState.mapTheme);

  online = new OnlineManager(sim, {
    onRoomState: (state) => {
      onlineModal.setRoomState(state);
      // everyone in a room plays on the host's map; ours comes back when we leave
      if (state && state.hostId !== state.yourId) showRoomMap(state.mapTheme, state.timeOfDay);
      else if (!state) restorePersonalMap();
      if (state) {
        const roomMode: GameModeId = state.gameMode ?? 'soccar';
        if (state.phase !== 'lobby') {
          ensureArenaMode(roomMode);
        }
        const myP = state.players.find((p) => p.id === state.yourId);
        if (myP && (state.phase === 'countdown' || state.phase === 'playing')) {
          carRenderer.setPaintPreset(myP.paintIndex);
        }
        if (training?.isActive) training.stop();
        if (myP) {
          localTeam = myP.team;
          // +points popups from our own stat changes (bots & online)
          const now = { goals: myP.goals, shots: myP.shots ?? 0, saves: myP.saves ?? 0, epicSaves: myP.epicSaves ?? 0, demos: myP.demos };
          if (myStatBaseline && now.goals + now.shots + now.saves + now.demos >= myStatBaseline.goals + myStatBaseline.shots + myStatBaseline.saves + myStatBaseline.demos) {
            if (now.goals > myStatBaseline.goals) pointPopups.show('goal');
            if (now.epicSaves > myStatBaseline.epicSaves) {
              pointPopups.show('epicSave');
              playEpicSaveHorn();
            } else if (now.saves > myStatBaseline.saves) pointPopups.show('save');
            if (now.shots > myStatBaseline.shots) pointPopups.show('shot');
            if (now.demos > myStatBaseline.demos) pointPopups.show('demo');
          }
          myStatBaseline = now;
          // In rooms the body uses the team colour; your Garage paint becomes the trim (no-op unless changed)
          carRenderer.setLoadout(loadout, localTeam, true);
          // Share our cosmetics, level, tags & galaxy status with the room (loop-safe for older hosts)
          const code = encodeLoadout(loadout);
          const myLevel = progress.progress.level;
          const desiredTags = localActiveTags.length ? localActiveTags.slice() : [];
          const curTags = myP.tags ?? [];
          const tagsDiffer = curTags.length !== desiredTags.length || curTags.some((t, i) => t !== desiredTags[i]);
          const metaKey = JSON.stringify([state.roomCode, state.yourId, code, myLevel, desiredTags, localGalaxyName]);
          if (
            metaKey !== lastSentMetaKey &&
            (myP.cosmetics !== code || myP.level !== myLevel || tagsDiffer || !!myP.galaxyName !== localGalaxyName)
          ) {
            lastSentMetaKey = metaKey;
            online.updateLocalProfile({
              cosmetics: code,
              level: myLevel,
              tags: desiredTags,
              galaxyName: localGalaxyName,
            });
          }
        }
        if (state.phase === 'goal_replay' && prevMatchPhase !== 'goal_replay') {
          const ev = lastOnlineGoalEvent;
          const ok = replayManager.captureGoalClip({
            title: 'Goal Replay',
            scorerName: ev?.scorerName || state.lastScorerName || 'PLAYER',
            speedKmh: ev?.speedKmh ?? sim.state.goalSpeedKmh,
            scoringTeam: ev?.scoringTeam ?? state.lastScorerTeam,
            focusSlot: ev?.scorerSlot ?? -1,
            gameMode: roomMode,
          });
          if (ok && replayManager.startGoalReplay()) {
            cameraController.resetDirector();
            vfxManager.clearTrails();
          }
        } else if (state.phase !== 'goal_replay' && replayManager.kind === 'goal_instant') {
          replayManager.stop();
          hud.updateReplayUI({
            kind: 'none',
            paused: false,
            speed: 1,
            cameraMode: replayManager.cameraMode,
            currentTimeSec: 0,
            durationSec: 0,
            meta: null,
          });
        }
        if (state.phase === 'countdown' && prevMatchPhase !== 'countdown') {
          sound.stopGoalSong();
          prevGoalTeam = -1;
          prevCountdownNum = 4;
          hud.setOnlineGoalEvent(null);
          lastOnlineGoalEvent = null;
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
      lastOnlineGoalEvent = ev;
      hud.setOnlineGoalEvent(ev);
    },
    onDemoEvent: (ev) => {
      const players = online.roomState?.players ?? [];
      const attacker = players.find((p) => p.slot === ev.attackerSlot);
      const byBoss = !!attacker && isBossId(attacker.id);
      const victimIsMe = ev.victimSlot === (online.roomState?.yourSlot ?? -2);
      hud.showDemoEvent(ev, performance.now(), byBoss, victimIsMe);
      vfxManager.triggerDemoExplosion(ev.posRL, ev.victimTeam);
      sound.playDemoBoom();
      sound.playCrowd('gasp', 0.8);
      const iDemoed = ev.attackerSlot === (online.roomState?.yourSlot ?? -2);
      if (victimIsMe) input.pattern([[0, 1, 1, 320], [340, 0.6, 0.4, 280]]);
      else if (iDemoed) input.pattern([[0, 0.8, 0.9, 200], [220, 0.4, 0.6, 120]]);
      else input.pulse(0.35, 0.3, 160);
      cameraController.triggerShake(5.5);
    },
    onChatMessage: (msg) => {
      hud.pushChatMessage(msg);
    },
    onDisconnect: () => {
      lastSentMetaKey = '';
      restoreOfflineFreePlay();
    },
  });

  onlineModal = new OnlineModal(onlineRoot, {
    onCreateAzure: (fmt, mode, name, pref) => void online.createAzureRoom(fmt, getLocalProfile(name), pref, mode),
    onJoinAzure: (code, name, pref) => void online.joinAzureRoom(code, getLocalProfile(name), pref),
    onRefreshAzureRooms: () => online.listAzureRooms(),
    onWsCreateRoom: (url, fmt, mode, name) => online.connectWsCreateRoom(url, fmt, getLocalProfile(name), mode),
    onWsJoinRoom: (url, code, name) => online.connectWsJoinRoom(url, code, getLocalProfile(name)),
    onWsQuickMatch: (url, fmt, name) => online.connectWsQuickMatch(url, fmt, getLocalProfile(name)),
    onCancelQueue: () => online.cancelQueue(),
    onSwitchTeam: (team) => online.switchTeam(team),
    onSetFormat: (fmt) => online.setFormat(fmt),
    onSetGameMode: (mode) => online.setGameMode(mode),
    onSetFillBots: (fill) => online.setFillWithBots(fill),
    onSetMap: (theme) => selectMap(theme),
    onHostAdmin: (cmd) => online.hostAdmin(cmd),
    onStartMatch: () => online.startMatch(),
    onRematch: () => online.rematch(),
    onReturnLobby: () => online.returnToLobby(),
    onLeave: () => {
      online.disconnect();
      setOnlineModalOpen(false);
    },
    onClose: () => setOnlineModalOpen(false),
  });

  // Non-blocking same-origin probe for Azure SWA /api/signal and/or Dedicated Azure WS /health
  void online.detectBackendCapabilities().then((caps) => onlineModal.applyBackendCapabilities(caps));

  input = new InputManager(canvas, {
    onToggleBallCam: () => cameraController.toggleBallCam(),
    onSetBallCam: (active) => cameraController.setBallCam(active),
    onReset: () => (training?.isActive ? training.restartShot() : resetFreePlay(5)),
    onFreeplayAction: triggerFreeplayAction,
    onToggleDrawer: toggleDrawer,
    onToggleDebug: () => setDebugOverlay(!labState.debugHitbox),
  });
  input.settings = { ...labState.input };
  touchControls = new TouchControls(hudRoot, input);

  // ---------- Car bodies: Dominus and Fennec are Contraband crate drops ----------
  // The body you picked is remembered separately, so a body you lose access to (signed out, an admin
  // took it away) comes back once you own it again; meanwhile you drive the Octane.
  const WANTED_BODY_KEY = 'nk_body_wanted_v1';
  let wantedBody = labState.carBodyIndex;
  try {
    const raw = localStorage.getItem(WANTED_BODY_KEY);
    if (raw !== null && Number.isInteger(Number(raw))) wantedBody = Number(raw);
  } catch {
    /* storage blocked */
  }
  const setActiveBody = (idx: number) => {
    if (labState.carBodyIndex === idx && sim.state.carBodyIndex === idx) return;
    labState.carBodyIndex = idx;
    sim.setCarBody(idx);
    online.updateLocalProfile({ bodyIndex: idx });
    drawer?.syncBody(idx);
  };
  const selectBody = (idx: number) => {
    if (!progress.ownsBody(idx)) return;
    wantedBody = idx;
    try {
      localStorage.setItem(WANTED_BODY_KEY, String(idx));
    } catch {
      /* storage blocked */
    }
    setActiveBody(idx);
    drawer?.syncBody(idx);
    garage?.refresh();
    persistNow();
  };
  const enforceBody = () => {
    setActiveBody(progress.ownsBody(wantedBody) ? wantedBody : 0);
    drawer?.syncBody(labState.carBodyIndex);
  };

  // ---------- Garage, Play menu (bots + training) ----------
  const applyLoadout = (next: Loadout) => {
    loadout = next;
    saveLoadout(loadout);
    carRenderer.setLoadout(loadout, localTeam);
    sound.setEngineVoice(ENGINES[loadout.engine]?.voice ?? 'v8');
    if (online.isOnline) online.updateLocalProfile({ cosmetics: encodeLoadout(loadout) });
  };
  sound.setEngineVoice(ENGINES[loadout.engine]?.voice ?? 'v8');

  /** Cosmetics of whoever just scored (yours in free play / training; the scorer's online or vs bots). */
  const scorerLoadout = (): Loadout => {
    const room = online.roomState;
    const slot = lastOnlineGoalEvent?.scorerSlot ?? -1;
    if (room && slot >= 0 && slot !== room.yourSlot) {
      const p = room.players.find((x) => x.slot === slot);
      if (p) return decodeLoadout(p.cosmetics);
    }
    return loadout;
  };
  /** Gallery clips are heard by everyone; a device-only horn file only by its owner (others get the stadium song). */
  const playHorn = (goalHorn: string, mine: boolean) => {
    const clip = clipIdFromHorn(goalHorn);
    if (clip) {
      sound.playClipHorn(clip);
      return;
    }
    const hv = GOAL_HORNS[goalHorn]?.voice ?? 'stadium';
    sound.playGoalHorn(hv === 'custom' && !mine ? 'stadium' : hv);
  };
  /** An epic save gets a very faint few seconds of your own goal horn. */
  const playEpicSaveHorn = () => {
    if (!labState.soundEnabled) return;
    sound.playFaint(() => playHorn(garage?.getLoadout().goalHorn ?? loadout.goalHorn, true), 0.09, 3.0);
  };
  let accountAvailable = false;
  let signedIn = false;
  /** beta players (or players an admin granted it to) can upload horns; the server checks again */
  let hornUploadAllowed = false;
  const hornStudio = new HornStudio({
    getContext: () => sound.getContext(),
    previewSection: (buf, start, dur) => sound.previewSection(buf, start, dur),
    playClip: (id) => sound.playClipHorn(id),
    equip: (h) => garage?.equipHorn(h),
    equipped: () => garage?.getLoadout().goalHorn ?? loadout.goalHorn,
    account: () => ({ signedIn, available: accountAvailable, canUpload: hornUploadAllowed }),
    onSignIn: () => accountPanel?.setOpen(true),
    displayName: () => onlineModal.playerName || 'Player',
  });
  /**
   * Ground Zero: a blinding white flash, a crack of the blast, then nothing but ringing ears while
   * every car on the pitch is blown up. Each client plays this from the same goal event, so online
   * everyone sees every car go; cars come back at the kickoff as usual.
   */
  let groundZeroDemoed = false;
  const groundZeroBlast = (force = false) => {
    const flash = document.createElement('div');
    flash.className = 'gz-flash';
    document.body.appendChild(flash);
    window.setTimeout(() => flash.remove(), 4200);
    window.setTimeout(() => sound.deafen(5.5), 140);
    input.pattern([[0, 1, 1, 900]]);
    window.setTimeout(() => {
      if (!force && sim.state.goalScoredTeam === -1) return;
      const st = sim.state;
      const blow = (pos: [number, number, number], team: number) =>
        vfxManager.triggerDemoExplosion(pos, (team === 1 ? 1 : 0) as 0 | 1);
      if (st.carCount > 1) for (let i = 0; i < st.carCount; i++) blow(st.cars[i].posRL, st.cars[i].team);
      else blow(st.carPosRL, 0);
      groundZeroDemoed = true;
      // back for the kickoff even if the goal-cleared edge is missed (online, bot matches, skips)
      window.setTimeout(clearGroundZero, 4300);
      carRenderer.forceDemoed = true;
      for (const r of remoteCarRenderers) r.forceDemoed = true;
    }, 650);
  };
  const clearGroundZero = () => {
    if (!groundZeroDemoed) return;
    groundZeroDemoed = false;
    carRenderer.forceDemoed = false;
    for (const r of remoteCarRenderers) r.forceDemoed = false;
  };

  const celebrateGoal = (snap: typeof sim.state) => {
    const l = scorerLoadout();
    const kind = GOAL_EXPLOSIONS[l.goalExplosion]?.kind ?? 'classic';
    vfxManager.triggerGoalExplosion(snap, kind);
    // the explosion's own sound only: the goal horn waits for the replay
    sound.playGoalExplosion(kind);
    sound.playCrowd('cheer', 1);
    if (kind === 'groundzero') groundZeroBlast();
    // boom, then the crowd's rhythm
    input.pattern([[0, 1, 0.9, 420], [480, 0.45, 0.6, 150], [700, 0.55, 0.7, 150], [920, 0.8, 0.9, 320]]);
  };

  const goalPreviewState = () => {
    // Fire the preview explosion a little in front of the car
    const st = sim.state;
    const f = st.carFwdRL;
    return {
      ...st,
      goalScoredTeam: 1,
      goalExplosionRadius: 0,
      goalExplosionActive: false,
      goalExplosionOriginRL: [st.carPosRL[0] + f[0] * 700, st.carPosRL[1] + f[1] * 700, 260] as [number, number, number],
    };
  };

  garage = new Garage(document.body, loadout, {
    onLoadoutChange: applyLoadout,
    onPreviewGoalExplosion: (kind) => {
      // one preview at a time: wipe the last one (visuals and sound) before firing the next
      vfxManager.clearGoalEffects();
      vfxManager.triggerGoalExplosion(goalPreviewState(), kind);
      sound.playGoalExplosion(kind);
    },
    onPreviewHorn: (h) => playHorn(h, true),
    hornStudio,
    onPreviewEngine: () => {
      // rev on the spot: the wheels spin and the engine climbs through the gears, the car stays put
      enginePreviewT = 0;
    },
    isUnlocked: (slot, item) => progress.owns(slot, item.id),
    onLockedClick: () => accountPanel?.setOpen(true),
    getBody: () => labState.carBodyIndex,
    onSelectBody: selectBody,
    getProgress: () => ({
      level: progress.progress.level,
      crates: progress.progress.crates.length,
      owned: progress.progress.owned.length + Object.keys(REWARDS.starters).length,
      total: ITEM_RARITY.size,
    }),
    onOpenCrates: () => cratesPanel?.setOpen(true),
    onOpenChange: (open) => {
      carRenderer.forceBoostVisual = false;
      vfxManager.previewBoost = false;
      if (!open) cameraController.snapToState(sim.state, camera);
      syncControlsLock();
    },
  });

  const startTraining = (packId: string) => {
    if (online.isOnline) online.disconnect();
    if (replayManager.isPlaying) replayManager.stop();
    sim.setGameMode('soccar');
    ensureArenaMode('soccar');
    training?.start(packId);
    syncControlsLock();
  };

  training = new TrainingController(hudRoot, sim, {
    onShotLoaded: () => {
      prevGoalTeam = -1;
      prevPose.valid = false;
      vfxManager.clearTrails();
      ballRenderer.update(sim.state, 0);
      carRenderer.update(sim.state, cameraController.ballCam, 0, false);
      cameraController.snapToState(sim.state, camera);
      syncControlsLock();
    },
    onResult: (ok) => {
      if (ok) sound.playCrowd('cheer', 0.6);
      else sound.playCrowd('ooh', 0.7);
      syncControlsLock();
    },
    onExit: () => {
      training?.stop();
      sim.setInfiniteBoost(labState.gameMode === 'heatseeker' ? true : labState.infiniteBoost);
      sim.setGameMode(labState.gameMode);
      ensureArenaMode(labState.gameMode);
      resetFreePlay(5);
      syncControlsLock();
    },
  });

  botPause.onLeave = () => {
    online.disconnect();
    syncControlsLock();
  };
  botPause.onChange = () => syncControlsLock();

  let botMatchBoss = false;
  playMenu = new PlayMenu(document.body, {
    onStartBotMatch: (format, mode, difficulty, boss, map) => {
      botMatchBoss = boss;
      selectMap(map);
      training?.stop();
      if (replayManager.isPlaying) replayManager.stop();
      online.startBotMatch(format, mode, getLocalProfile(onlineModal.playerName || 'You'), difficulty, encodeLoadout(loadout), boss);
      syncControlsLock();
    },
    onStartTraining: startTraining,
    getMap: () => labState.mapTheme,
    onOpenChange: () => syncControlsLock(),
  });

  // ---------- Hold Tab: scoreboard ----------
  const tabScoreboard = new TabScoreboard(document.body);
  const formatClock = () => {
    const c = online.getLatestMatchClock();
    const t = Math.max(0, Math.ceil(c.matchTimeSec));
    return `${c.overtime ? '+' : ''}${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
  };
  window.addEventListener('keydown', (e) => {
    if (e.code !== 'Tab') return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement) return;
    e.preventDefault();
    tabScoreboard.setVisible(true);
    tabScoreboard.update(online.roomState, formatClock());
  });
  window.addEventListener('keyup', (e) => {
    if (e.code === 'Tab') tabScoreboard.setVisible(false);
  });
  window.addEventListener('blur', () => tabScoreboard.setVisible(false));
  // Touch: tap the score at the top to show or hide the full scoreboard
  document.getElementById('match-scoreboard')?.addEventListener('click', () => {
    if (!touchControls?.isActive) return;
    tabScoreboard.setVisible(!tabScoreboard.visible);
    tabScoreboard.update(online.roomState, formatClock());
  });
  window.setInterval(() => tabScoreboard.update(online.roomState, formatClock()), 250);

  // ---------- Accounts (Azure Static Web Apps sign-in) + beta rewards + scoreboard tags ----------
  const syncLocalMetaToRoom = () => {
    if (!online.isOnline) return;
    lastSentMetaKey = '';
    online.updateLocalProfile({
      level: progress.progress.level,
      tags: localActiveTags.slice(),
      galaxyName: localGalaxyName,
    });
    tabScoreboard.update(online.roomState, formatClock());
  };

  let accountSyncPromise: Promise<void> | null = null;
  const syncAccountAndTags = async (status: AccountStatus, isInitial: boolean): Promise<void> => {
    currentAccountStatus = status;
    // the player registry decides beta / bans / admin / tags when the API is there; null elsewhere
    const server = status.account ? await syncAccount(hasDeviceGrant(status.account)) : null;
    if (!isInitial && status.account && (!server || !server.registered)) {
      // Transient failure during a background refresh: preserve the already-loaded account & tag state
      return;
    }
    registryConnected = !!server?.registered;
    hasBeta = resolveBeta(status.account, server) || (import.meta.env.DEV && localStorage.getItem('rl_dbg_beta') === '1');
    progress.setBeta(hasBeta);
    // signed in with the registry up: progress lives on the server; otherwise on this device
    if (server?.registered && server.progress) progress.useServer(server.progress);
    else if (isInitial) progress.useLocal();

    const resolvedTags = resolvePlayerTags(status.account, server, hasBeta);
    localUnlockedTags = resolvedTags.unlocked;
    localActiveTags = resolvedTags.active;
    localGalaxyName = resolvedTags.galaxyName;

    accountBan = server?.banned ? server.ban ?? { reason: '', until: null } : null;
    const isAdmin = !!server?.isAdmin;
    isAdminUser = isAdmin;
    accountAvailable = status.available;
    signedIn = !!status.account;
    hornUploadAllowed = !accountBan && (server?.registered ? server.canUploadHorns : signedIn);

    accountPanel?.setStatus(status, hasBeta);
    accountPanel?.setRegistryInfo(isAdmin, accountBan);
    accountPanel?.setTagState(localUnlockedTags, localActiveTags, localGalaxyName, status.account?.name || onlineModal.playerName);
    if (isAdmin && status.account) {
      adminPanel?.setAdminName(status.account.name);
      if (isInitial && window.location.hash === '#admin') adminPanel?.setOpen(true);
    }
    if (accountBan) {
      // a banned player who got into an online room before the check finished is taken out of it
      if (online.isOnline && !online.isBotMatch) online.disconnect();
      if (onlineModal.isOpen) onlineModal.setOpen(false);
      banNotice?.show(accountBan);
    }
    if (status.account) {
      hud.setAccountLabel(status.account.name, hasBeta);
      onlineModal.adoptAccountName(status.account.name);
    } else {
      hud.setAccountLabel('Sign in', false);
    }
    syncLocalMetaToRoom();
  };

  const refreshAccountFromServer = () => {
    if (!currentAccountStatus.account || accountSyncPromise) return;
    accountSyncPromise = syncAccountAndTags(currentAccountStatus, false).finally(() => {
      accountSyncPromise = null;
    });
  };

  accountPanel = new AccountPanel(document.body, {
    onOpenChange: () => syncControlsLock(),
    onOpenGarage: () => garage?.setOpen(true),
    onOpenAdmin: () => adminPanel?.setOpen(true),
    onOpenCrates: () => cratesPanel?.setOpen(true),
    onRefreshAccount: refreshAccountFromServer,
    onToggleTag: (tag, enabled) => {
      if (!localUnlockedTags.includes(tag)) return;
      const activeSet = new Set(localActiveTags);
      if (enabled) activeSet.add(tag);
      else activeSet.delete(tag);
      localActiveTags = localUnlockedTags.filter((t) => activeSet.has(t));
      const storageId = currentAccountStatus.account?.userId ?? 'guest';
      writeLocalHiddenTags(
        storageId,
        localUnlockedTags.filter((t) => !activeSet.has(t))
      );
      accountPanel?.setTagState(localUnlockedTags, localActiveTags, localGalaxyName, currentAccountStatus.account?.name || onlineModal.playerName);
      syncLocalMetaToRoom();
      if (registryConnected && currentAccountStatus.account) {
        void setTagEnabled(tag, enabled).then((res) => {
          if (!res) return;
          localUnlockedTags = res.unlockedTags;
          localActiveTags = res.activeTags;
          accountPanel?.setTagState(localUnlockedTags, localActiveTags, localGalaxyName, currentAccountStatus.account?.name || onlineModal.playerName);
          syncLocalMetaToRoom();
        });
      }
    },
  });
  adminPanel = new AdminPanel(document.body, {
    onOpenChange: () => syncControlsLock(),
    onUserUpdated: (userId) => {
      if (currentAccountStatus.account?.userId === userId) refreshAccountFromServer();
    },
  });
  bugReport = new BugReportDialog(document.body, {
    onOpenChange: () => syncControlsLock(),
    getName: () => onlineModal.playerName || 'Guest',
    getContext: () => {
      const room = online.roomState;
      const inRoom = !!room && room.phase !== 'lobby';
      return {
        mode: inRoom ? `${room.gameMode ?? labState.gameMode} ${room.format ?? ''}`.trim() : training?.isActive ? 'training' : labState.gameMode,
        map: labState.mapTheme,
        online: inRoom && !online.isHost,
        screen: `${window.innerWidth}x${window.innerHeight}`,
        quality: String(labState.graphicsQuality),
      };
    },
  });

  // ---------- Progression: XP from wins, levels, Nitro crates ----------
  cratesPanel = new CratesPanel(document.body, progress, {
    onOpenChange: () => syncControlsLock(),
    onEquip: (slot, id) => {
      if (!progress.owns(slot, id)) return;
      if (slot === 'car') {
        if (CARS[id]) selectBody(CARS[id].bodyIndex);
        return;
      }
      applyLoadout({ ...loadout, [slot]: id });
      garage?.setLoadout(loadout);
    },
    isEquipped: (slot, id) => (slot === 'car' ? CARS[id]?.bodyIndex === labState.carBodyIndex : loadout[slot] === id),
    isSignedIn: () => progress.mode === 'server',
    onSignIn: () => accountPanel?.setOpen(true),
    onBurst: (rank) => {
      if (rank >= 3) sound.playSupersonicBoom();
      if (rank >= 4) sound.playCrowd('cheer', rank >= 5 ? 1 : 0.5);
    },
  });
  let lastSyncedLevel = -1;
  const onProgressChange = () => {
    const p = progress.progress;
    hud.setProgress(p.level, p.crates.length);
    accountPanel?.setProgress(p, progress.mode === 'server');
    if (p.level !== lastSyncedLevel) {
      lastSyncedLevel = p.level;
      if (online.isOnline) {
        lastSentMetaKey = '';
        online.updateLocalProfile({ level: p.level });
      }
    }
    // an admin can take items away: anything no longer owned goes back to the starter
    const gated = progress.enforce(loadout);
    if (JSON.stringify(gated) !== JSON.stringify(loadout)) {
      applyLoadout(gated);
      garage?.setLoadout(gated);
    }
    enforceBody();
    garage?.refresh();
  };
  progress.onChange(onProgressChange);
  onProgressChange();
  // the server copy can change while the game is open (an admin gave a crate): re-read it now and then
  window.setInterval(() => {
    if (document.visibilityState === 'visible' && !cratesPanel?.isOpen) void progress.refresh();
  }, 120_000);

  /** Full time: a win reports XP (once per match) and the result card shows what it earned */
  let lastMatchPhase = '';
  const rewardHtml = (r: WinResult): string => {
    const p = r.progress;
    if (!r.counted || !r.xp) {
      return `<p class="pm-reward-note">${r.message ?? 'This win was not counted.'}</p>`;
    }
    const bits = [`Win ${r.xp.base}`];
    if (r.xp.boss) bits.push(`Boss ${r.xp.boss}`);
    if (r.xp.goals) bits.push(`Goals ${r.xp.goals}`);
    const levelLine = p.level > r.levelBefore ? `Level ${r.levelBefore} → ${p.level}` : `Level ${p.level}`;
    const waiting = p.crates.length;
    const crates = r.crates.length
      ? `<div class="pm-reward-crates">${crateSvg(r.crates[r.crates.length - 1].tier)}
          <span class="pm-reward-crates-text">${r.crates.length === 1 ? `${CRATES[r.crates[0].tier].name} earned` : `${r.crates.length} crates earned`}</span>
          <button class="hud-chip hud-chip-primary" id="btn-pm-crates" type="button">Open${waiting > 1 ? ` <span class="nk-count">${waiting}</span>` : ''}</button>
        </div>`
      : waiting
        ? `<div class="pm-reward-crates"><span class="pm-reward-crates-text">${waiting} crate${waiting === 1 ? '' : 's'} waiting</span><button class="hud-chip" id="btn-pm-crates" type="button">Open crates</button></div>`
        : '';
    return `<div class="pm-reward-top"><span class="pm-reward-xp">+${r.xp.total} XP</span><span class="pm-reward-level">${levelLine}</span></div>
      <div class="crates-xp" aria-hidden="true"><i style="width:${p.need ? Math.min(100, (p.xp / p.need) * 100) : 0}%"></i></div>
      <div class="pm-reward-bits">${bits.map((b) => `<span>${b}</span>`).join('')}<span>${p.xp} / ${p.need} to level ${p.level + 1}</span></div>
      ${crates}`;
  };
  const checkMatchEnd = () => {
    const room = online.roomState;
    const phase = online.isOnline && room ? room.phase : '';
    if (phase === lastMatchPhase) return;
    const was = lastMatchPhase;
    lastMatchPhase = phase;
    if (phase !== 'post_match' || was === 'post_match' || !room) return;
    const me = room.players.find((pl) => pl.id === room.yourId);
    if (!me || me.slot < 0) {
      hud.setPostMatchReward('');
      return;
    }
    if (room.winnerTeam !== me.team) {
      hud.setPostMatchReward(`<p class="pm-reward-note">Win a match to earn XP. Every level up gives you a Nitro crate.</p>`);
      return;
    }
    const humanRivals = room.players.some((pl) => pl.team !== me.team && pl.slot >= 0 && !pl.id.startsWith('bot-'));
    const report: WinReport =
      online.isBotMatch || !humanRivals
        ? { mode: 'bot', difficulty: online.isBotMatch ? online.currentBotDifficulty : 'pro', boss: online.isBotMatch && botMatchBoss, goals: me.goals }
        : { mode: 'online', goals: me.goals };
    hud.setPostMatchReward(`<p class="pm-reward-note">Adding up your XP…</p>`);
    void progress.reportWin(report).then((r) => hud.setPostMatchReward(rewardHtml(r)));
  };
  banNotice = new BanNotice(document.body, () => syncControlsLock());
  // #admin opens the admin panel (admins only)
  window.addEventListener('hashchange', () => {
    if (window.location.hash === '#admin' && isAdminUser) adminPanel?.setOpen(true);
  });
  // Equipped beta items saved before the account check finishes
  const savedLoadout = loadLoadout();
  void fetchAccount().then(async (status) => {
    await syncAccountAndTags(status, true);
    // Restore the items the player had equipped, if they own them
    const restored = progress.enforce(savedLoadout);
    if (JSON.stringify(restored) !== JSON.stringify(loadout)) {
      applyLoadout(restored);
      garage?.setLoadout(restored);
    }
    enforceBody();
    garage?.refresh();
  });

  window.addEventListener('keydown', (e) => {
    if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) return;
    if (drawer.isOpen || onlineModal.isOpen || hud.isChatInputFocused() || input.isCapturing) return;
    if (adminPanel?.isOpen || banNotice?.isOpen) return;
    if (e.code === 'KeyG' && !playMenu?.isOpen) {
      garage?.toggle();
      e.preventDefault();
    } else if (e.code === 'KeyO' && !garage?.isOpen && !playMenu?.isOpen) {
      setPhotoMode(!photoMode);
      e.preventDefault();
    } else if (e.code === 'KeyP' && !garage?.isOpen && !(online.isBotMatch && online.isInMatch)) {
      // (in a bot match P pauses instead; see BotPause)
      playMenu?.setOpen(!playMenu.isOpen);
      e.preventDefault();
    }
  });
  input.ballCamMode = labState.camera.ballCamMode;
  input.setKeybinds(cloneKeybinds(labState.keybinds));

  drawer = new SettingsDrawer(drawerRoot, labState, {
    onSelectBody: (idx) => selectBody(idx),
    isBodyUnlocked: (idx) => progress.ownsBody(idx),
    onSelectPaint: (idx) => {
      carRenderer.setPaintPreset(idx);
      online.updateLocalProfile({ paintIndex: idx });
      persistNow();
    },
    onQualityChange: (q) => {
      applyGraphicsQuality(q);
      persistNow();
    },
    onGraphicsDetailChange: (detail: GraphicsDetail) => {
      labState.graphicsQuality = 'custom';
      labState.graphicsDetail = { ...detail };
      applyGraphicsDetail();
      persistNow();
    },
    onMapThemeChange: (theme) => applyMapTheme(theme),
    onTimeOfDayChange: (tod: TimeOfDay) => {
      labState.timeOfDay = tod;
      // DFH has separate day and night stadium looks
      if (labState.mapTheme === 'day' && tod === 'night') applyMapTheme('night');
      else if (labState.mapTheme === 'night' && tod !== 'night') applyMapTheme('day');
      else applyMapTheme(labState.mapTheme);
    },
    onGameModeChange: (mode) => applyGameMode(mode),
    onAutoGoalReplayChange: (val) => {
      labState.autoGoalReplay = val;
      persistNow();
    },
    onOpenReplayTheater: openReplayTheater,
    onLoadReplayFile: loadReplayFile,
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
    onLockToWindowChange: (val) => {
      labState.lockToWindow = val;
      windowLock.setEnabled(val);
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
    getTouchSettings: () => touchControls?.settings ?? null,
    onTouchSettingsChange: (s) => touchControls?.setSettings(s),
    onCancelCapture: () => input.cancelCapture(),
    getGamepadStyle: () => input.gamepadStyle,
    onKickoffPreset: (preset) => resetFreePlay(preset),
    onFreeplayAction: (actionId) => triggerFreeplayAction(actionId),
    onClose: () => setDrawerOpen(false),
  });

  // Apply persisted settings to engine, renderer, lighting, mode, camera, and audio
  applyMapTheme(labState.mapTheme, false);
  applyGraphicsQuality(labState.graphicsQuality);
  cameraController.settings = { ...labState.camera };
  if (labState.gameMode !== 'soccar') {
    sim.setGameMode(labState.gameMode);
    ensureArenaMode(labState.gameMode);
  }
  if (!progress.ownsBody(labState.carBodyIndex)) labState.carBodyIndex = 0;
  if (labState.carBodyIndex !== 0) sim.setCarBody(labState.carBodyIndex);
  if (labState.carPaintIndex !== 0) carRenderer.setPaintPreset(labState.carPaintIndex);
  sim.setInfiniteBoost(labState.gameMode === 'heatseeker' ? true : labState.infiniteBoost);
  sim.setDodgeDeadzone(labState.input.dodgeDeadzone);
  sim.setSensitivities(labState.input.steerSensitivity, labState.input.aerialSensitivity);
  sound.enabled = labState.soundEnabled;

  // Global keyboard shortcuts for Online Chat (T / Enter) & Replay Skip / Pause (Space)
  window.addEventListener('keydown', (e) => {
    if (input.isCapturing || hud.isChatInputFocused()) return;
    if (e.target instanceof HTMLInputElement || e.target instanceof HTMLTextAreaElement || e.target instanceof HTMLSelectElement) {
      return;
    }
    if (!drawer.isOpen && !onlineModal.isOpen) {
      if ((e.code === 'KeyT' || e.code === 'Enter') && online.isOnline) {
        e.preventDefault();
        hud.openChatInput();
        return;
      }
      if (e.code === 'Space' && replayManager.kind === 'goal_instant') {
        e.preventDefault();
        skipOrExitGoalReplay();
        return;
      }
      if (e.code === 'KeyN' && replayManager.isPlaying && replayManager.cameraMode === 'free') {
        e.preventDefault();
        freeCam.noclip = !freeCam.noclip;
        return;
      }
      if (e.code === 'Space' && replayManager.kind === 'theater') {
        e.preventDefault();
        replayManager.paused = !replayManager.paused;
        return;
      }
    }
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
  if (sim.state.gameMode === 'dropshot') {
    arenaRenderer.updateDropshotTiles(sim.state.dropshotTiles);
  }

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
    /** dev builds only: play the Ground Zero blast without scoring */
    debugGroundZero: import.meta.env.DEV ? () => groundZeroBlast(true) : undefined,
    debugClearGroundZero: import.meta.env.DEV ? () => clearGroundZero() : undefined,
    debugAudio: import.meta.env.DEV ? () => ({ ctx: sound.getContext()?.state ?? 'none' }) : undefined,
    snapshot: () => ({
      tickCount: sim.state.tickCount,
      gameMode: sim.state.gameMode,
      mapTheme: labState.mapTheme,
      carBodyIndex: sim.state.carBodyIndex,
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
      hsTargetSpeed: sim.state.hsTargetSpeed,
      hsTargetDir: sim.state.hsTargetDir,
      dsChargeLevel: sim.state.dsChargeLevel,
      dsTargetDir: sim.state.dsTargetDir,
      ballRadius: sim.state.ballRadius,
      dropshotTiles: Array.from(sim.state.dropshotTiles),
    }),
    setBody: (idx: number) => {
      labState.carBodyIndex = idx;
      sim.setCarBody(idx);
      online.updateLocalProfile({ bodyIndex: idx });
      carRenderer.update(sim.state, cameraController.ballCam, 0, false);
    },
    setPaint: (idx: number) => {
      labState.carPaintIndex = idx;
      carRenderer.setPaintPreset(idx);
      online.updateLocalProfile({ paintIndex: idx });
    },
    setTheme: (theme: MapLightingTheme) => applyMapTheme(theme, false),
    setMode: (mode: GameModeId) => applyGameMode(mode, false),
    getActiveShockwaves: () => vfxManager.getActiveShockwaveCount(),
    getReplayState: () => ({
      kind: replayManager.kind,
      paused: replayManager.paused,
      speed: replayManager.speed,
      cameraMode: replayManager.cameraMode,
      currentTimeSec: replayManager.currentTimeSec,
      durationSec: replayManager.durationSec,
      recordedDurationSec: replayManager.recordedDurationSec,
    }),
    openReplay: () => openReplayTheater(),
    exitReplay: () => exitReplay(),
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
      prevPose.valid = false;
      sim.step(ticks);
    },
    stats: () => ({ ...perfStats }),
    online: {
      state: () => ({
        mode: online.mode,
        transportKind: online.transportKind,
        connectionLabel: online.activeConnectionLabel,
        pingMs: online.pingMs,
        statusText: online.statusText,
        roomState: online.roomState,
        clock: online.getLatestMatchClock(),
      }),
      openModal: () => setOnlineModalOpen(true),
      closeModal: () => setOnlineModalOpen(false),
      createAzure: (
        fmt: '1v1' | '2v2' | '3v3',
        name: string,
        pref: 'auto' | 'relay' = 'auto',
        mode: GameModeId = 'soccar'
      ) => online.createAzureRoom(fmt, getLocalProfile(name), pref, mode),
      joinAzure: (code: string, name: string, pref: 'auto' | 'relay' = 'auto') =>
        online.joinAzureRoom(code, getLocalProfile(name), pref),
      listAzureRooms: () => online.listAzureRooms(),
      connectWsCreate: (url: string, fmt: '1v1' | '2v2' | '3v3', name: string, mode: GameModeId = 'soccar') =>
        online.connectWsCreateRoom(url, fmt, getLocalProfile(name), mode),
      connectWsJoin: (url: string, code: string, name: string) =>
        online.connectWsJoinRoom(url, code, getLocalProfile(name)),
      connectWsQuickMatch: (url: string, fmt: '1v1' | '2v2' | '3v3', name: string) =>
        online.connectWsQuickMatch(url, fmt, getLocalProfile(name)),
      createP2P: (fmt: '1v1' | '2v2' | '3v3', name: string, sigUrl?: string) =>
        online.createP2PRoom(fmt, getLocalProfile(name), sigUrl),
      joinP2P: (code: string, name: string, sigUrl?: string) =>
        online.joinP2PRoom(code, getLocalProfile(name), sigUrl),
      setGameMode: (mode: GameModeId) => online.setGameMode(mode),
      sendChat: (text: string, isQuick = false) => online.sendChat(text, isQuick),
      skipReplay: () => online.skipGoalReplay(),
      startMatch: () => online.startMatch(),
      disconnect: () => online.disconnect(),
    },
    /** Dev builds only: set loadout slots directly (skips ownership checks), for render tests. */
    cosmetics: {
      get: () => ({ ...loadout }),
      set: (patch: Partial<Loadout>) => {
        if (!import.meta.env.DEV) return false;
        const next = { ...loadout, ...patch };
        applyLoadout(next);
        garage?.setLoadout(next);
        return true;
      },
    },
    /** Level, XP and crates. In dev builds `endBotMatch` fast-forwards a bot match to full time. */
    progress: {
      state: () => progress.progress,
      mode: () => progress.mode,
      openCrates: () => cratesPanel?.setOpen(true),
      endBotMatch: (blue: number, orange: number) => {
        if (!import.meta.env.DEV) return false;
        const e = (online as unknown as { hostEngine: { blueScore: number; orangeScore: number; matchTimeSec: number } | null }).hostEngine;
        if (!e || !online.isBotMatch) return false;
        e.blueScore = blue;
        e.orangeScore = orange;
        e.matchTimeSec = 0.02;
        return true;
      },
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
    tickCosmeticTime(now / 1000);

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

    // Gamepad A (Xbox button 0 / PS Cross) skips instant goal replays just like Space
    if (
      input.gamepadConfirmEdge &&
      replayManager.kind === 'goal_instant' &&
      !drawer.isOpen &&
      !onlineModal.isOpen &&
      !hud.isChatInputFocused() &&
      !garage?.isOpen &&
      !playMenu?.isOpen &&
      !accountPanel?.isOpen &&
      !cratesPanel?.isOpen &&
      !adminPanel?.isOpen &&
      !banNotice?.isOpen &&
      !botPause.isPaused()
    ) {
      input.suppressJumpUntilConfirmRelease();
      skipOrExitGoalReplay();
    }

    checkMatchEnd();
    const tSim0 = performance.now();
    const isOnlineActive = online.isOnline && online.roomState !== null;
    const isOnlineMatch = online.isInMatch;
    const isRemoteClient = online.mode === 'p2p_guest' || online.mode === 'ws_client';
    const isReplayActive = replayManager.isPlaying;
    const effectiveTimeScale = isOnlineMatch ? 1.0 : timeScale;
    const slomo = sim.state.goalScoredTeam !== -1 ? sim.state.postGoalTimeDilation : 1.0;
    botPause.setAvailable(online.isBotMatch && online.isInMatch);
    const botPausedNow = botPause.isPaused();
    const simPaused =
      botPausedNow || (!isOnlineMatch && ((photoMode && photoFreeze) || drawer.isOpen || onlineModal.isOpen || isReplayActive || !!garage?.isOpen || !!playMenu?.isOpen || !!training?.showingSummary));
    const worldDt = simPaused ? 0 : rawDt * effectiveTimeScale * slomo;

    let usedLocalSim = false;
    let sawJumpBurstThisFrame = false;
    let sawSecondBurstThisFrame = false;

    const recordStepJumpEvents = () => {
      const cur = sim.state;
      if (cur.hasJumped && !prevHasJumped) {
        sawJumpBurstThisFrame = true;
      }
      const curSecond = cur.hasDoubleJumped || cur.hasFlipped;
      if (curSecond && !prevHasSecond) {
        sawSecondBurstThisFrame = true;
      }
      prevHasJumped = cur.hasJumped;
      prevHasSecond = curSecond;
    };

    const fillLatched = (jumpVal: boolean) => {
      latchedControls.throttle = controls.throttle;
      latchedControls.steer = controls.steer;
      latchedControls.pitch = controls.pitch;
      latchedControls.yaw = controls.yaw;
      latchedControls.roll = controls.roll;
      latchedControls.jump = jumpVal;
      latchedControls.boost = controls.boost;
      latchedControls.handbrake = controls.handbrake;
    };

    let prevSnap: ReturnType<typeof online.tickRemoteClient> = null;
    if (isRemoteClient && online.roomState && online.roomState.phase !== 'lobby') {
      prevPose.valid = false;
      // Guest (WebRTC P2P or Dedicated WS): send 60Hz binary inputs & hydrate interpolated state
      if (input.hasJumpQueue()) {
        const jVal = input.shiftJumpTickOverride();
        fillLatched(jVal ?? controls.jump);
        prevSnap = online.tickRemoteClient(latchedControls, input.airPitchSafetyActive, sim.state, now);
      } else {
        prevSnap = online.tickRemoteClient(controls, input.airPitchSafetyActive, sim.state, now);
      }
      if (!isReplayActive) recordStepJumpEvents();
      if (prevSnap && prevSnap.phase === 'countdown' && prevRemoteSnapPhase !== 'countdown') {
        sound.stopGoalSong();
        vfxManager.clearTrails();
        ballRenderer.update(sim.state, 0);
        cameraController.snapToState(sim.state, camera);
      }
      if (prevSnap) prevRemoteSnapPhase = prevSnap.phase;
    } else if (botPausedNow) {
      // Bot match paused: nothing advances (sim, match clock, bots)
      accumulator = 0;
    } else if (online.mode === 'p2p_host' && online.roomState && online.roomState.phase !== 'lobby') {
      const hostRealDt = Math.max(0, Math.min(frameSec, 0.35));
      if (online.roomState.phase === 'goal_replay' || online.roomState.phase === 'countdown') {
        // Keep countdown & goal_replay wall timers accurate even on low-FPS or backgrounded tabs
        online.stepHostMatch(0, hostRealDt, controls, input.airPitchSafetyActive, now);
      } else {
        usedLocalSim = true;
        // Authoritative WebRTC P2P Host: run 120Hz RocketSim match + broadcast 60Hz binary snapshots
        accumulator += worldDt;
        const maxStepsPerFrame = 10;
        const steps = Math.min(Math.floor(accumulator / RL_CONST.DT), maxStepsPerFrame);
        if (steps > 0) {
          if (input.hasJumpQueue()) {
            for (let s = 0; s < steps; s++) {
              if (s === steps - 1) capturePrevPose(sim.state);
              const jOverride = input.shiftJumpTickOverride();
              if (jOverride !== undefined) {
                fillLatched(jOverride);
                online.stepHostMatch(1, s === 0 ? rawDt : 0, latchedControls, input.airPitchSafetyActive, now);
              } else {
                online.stepHostMatch(1, s === 0 ? rawDt : 0, controls, input.airPitchSafetyActive, now);
              }
              recordStepJumpEvents();
            }
          } else {
            if (steps > 1) {
              online.stepHostMatch(steps - 1, rawDt, controls, input.airPitchSafetyActive, now);
              recordStepJumpEvents();
            }
            capturePrevPose(sim.state);
            online.stepHostMatch(1, steps === 1 ? rawDt : 0, controls, input.airPitchSafetyActive, now);
            recordStepJumpEvents();
          }
          accumulator = steps === maxStepsPerFrame ? 0 : accumulator - steps * RL_CONST.DT;
        } else {
          online.stepHostMatch(0, rawDt, controls, input.airPitchSafetyActive, now);
        }
      }
    } else if (!simPaused) {
      usedLocalSim = true;
      // Single-player Free Play (120Hz authoritative Bullet/RocketSim with sub-frame jump edge queue)
      sim.setAirPitchSafety(input.airPitchSafetyActive);
      accumulator += worldDt;
      const maxStepsPerFrame = 10;
      const steps = Math.min(Math.floor(accumulator / RL_CONST.DT), maxStepsPerFrame);
      if (steps > 0) {
        if (input.hasJumpQueue()) {
          for (let s = 0; s < steps; s++) {
            if (s === steps - 1) capturePrevPose(sim.state);
            const jOverride = input.shiftJumpTickOverride();
            if (jOverride !== undefined) {
              fillLatched(jOverride);
              sim.setControls(latchedControls);
            } else {
              sim.setControls(controls);
            }
            sim.step(1);
            recordStepJumpEvents();
          }
        } else {
          sim.setControls(controls);
          if (steps > 1) {
            sim.step(steps - 1);
            recordStepJumpEvents();
          }
          capturePrevPose(sim.state);
          sim.step(1);
          recordStepJumpEvents();
        }
        accumulator = steps === maxStepsPerFrame ? 0 : accumulator - steps * RL_CONST.DT;
      }
    }

    const st = sim.state;

    // Audio, VFX & 60Hz Replay Ring Buffer recording during live gameplay
    if (!simPaused && !replayManager.isPlaying) {
      replayManager.recordSample(st, rawDt, labState.carPaintIndex);

      if (st.lastBallHitTick > lastHitTickSeen && !isOnlineMatch) {
        const ev = classifyFreePlayTouch(st.ballPosRL, st.ballVelRL);
        if (ev) pointPopups.show(ev);
        if (ev === 'epicSave') {
          playEpicSaveHorn();
          input.pattern([[0, 0.5, 0.8, 140], [170, 0.3, 0.5, 120]]);
        }
      }
      if (st.lastBallHitTick > lastHitTickSeen) {
        lastHitTickSeen = st.lastBallHitTick;
        const extraSpd = Math.hypot(
          st.lastBallHitExtraVel[0],
          st.lastBallHitExtraVel[1],
          st.lastBallHitExtraVel[2]
        );
        const intensity = Math.min(extraSpd / 1900, 1);
        if (isOnlineMatch) {
          // handled by the impulse detector below
        } else if (extraSpd >= 240) {
          sound.playBallHit(intensity);
        } else if (now - lastSoftHitAudioAt >= 260) {
          // Gentle roof-dribble carry: quiet soft touch only, never machine-gun thuds
          lastSoftHitAudioAt = now;
          sound.playBallHit(0.05);
        }
        vfxManager.triggerBallHit(st, intensity);
        if (!isReplayActive) {
          if (extraSpd < 240) input.pulse(0, 0.1, 35);
          else {
            // a sharp crack on the small motor, then a heavy thump for real shots
            input.pulse(intensity * 0.25, 0.35 + intensity * 0.65, 45 + intensity * 40);
            if (intensity > 0.3) input.pulse(intensity * 0.95, intensity * 0.35, 110 + intensity * 190, 12);
          }
        }
        if (intensity > 0.55) {
          cameraController.triggerShake(intensity * 6.5);
        }
      }
      if (isOnlineMatch && st.carCount > 0) {
        const bv = st.ballVelRL;
        if (prevBallVelValid) {
          const dvx = bv[0] - prevBallVelForHit[0];
          const dvy = bv[1] - prevBallVelForHit[1];
          const dvz = bv[2] - prevBallVelForHit[2];
          const dv = Math.hypot(dvx, dvy, dvz);
          if (dv > 260 && now - lastNetHitAudioAt > 110) {
            const bp = st.ballPosRL;
            const reach = (st.ballRadius ?? 92) + 190;
            let bestD = Infinity;
            let bestSlot = -1;
            for (let ci = 0; ci < st.carCount; ci++) {
              const c = st.cars[ci];
              if (c.isDemoed) continue;
              const d = Math.hypot(c.posRL[0] - bp[0], c.posRL[1] - bp[1], c.posRL[2] - bp[2]);
              if (d < bestD) { bestD = d; bestSlot = c.slot; }
            }
            if (bestSlot >= 0 && bestD < reach + 140) {
              lastNetHitAudioAt = now;
              const mySlot = online.roomState?.yourSlot ?? 0;
              const camD = Math.hypot(
                camera.position.x + bp[0], camera.position.y - bp[2], camera.position.z + bp[1]
              );
              const dist01 = bestSlot === mySlot ? 0 : Math.min(1, camD / 6000);
              sound.playBallHit(Math.min(1, (dv - 200) / 1900), dist01);
            }
          }
        }
        // Compare against a ~45ms-old reference so interpolated snapshots (which smear an
        // impulse over several render frames) still register as one touch.
        if (!prevBallVelValid || now - prevBallVelAt >= 45 || now - lastNetHitAudioAt < 1) {
          prevBallVelForHit[0] = bv[0]; prevBallVelForHit[1] = bv[1]; prevBallVelForHit[2] = bv[2];
          prevBallVelAt = now;
        }
        prevBallVelValid = true;
      } else {
        prevBallVelValid = false;
      }
      if (sawJumpBurstThisFrame) {
        sound.playJump(false);
        vfxManager.triggerJumpBurst(st, false);
        if (!isReplayActive) input.pulse(0.05, 0.28, 65);
      }
      if (sawSecondBurstThisFrame) {
        sound.playJump(true);
        vfxManager.triggerJumpBurst(st, true);
        if (!isReplayActive) input.pulse(0.3, 0.6, 110);
      }
      if (st.isOnGround && !prevOnGround && !st.isDemoed) {
        const gn = st.groundNormalRL;
        const impactSpd = -(prevCarVelRL[0] * gn[0] + prevCarVelRL[1] * gn[1] + prevCarVelRL[2] * gn[2]);
        if (impactSpd > 165) {
          vfxManager.triggerLandingDust(st, impactSpd);
          sound.playLand(impactSpd);
          if (!isReplayActive) input.pulse(Math.min(0.85, impactSpd / 1400), Math.min(1, impactSpd / 900) * 0.7, 80 + Math.min(140, impactSpd / 9));
        }
      }
      if (st.isSupersonic && !prevSupersonic) {
        sound.playSupersonicBoom();
        vfxManager.triggerSupersonicBurst(st);
        if (!isReplayActive) input.pulse(0.35, 0.55, 220, 0, 2);
      }
      sound.setBoosting(st.isBoosting && !st.isDemoed);
      // continuous controller rumble: boost buzz, powerslide grind, supersonic hum, road texture
      if (!st.isDemoed && !isReplayActive && !garage?.isOpen) {
        if (st.isBoosting) input.hold(0.05, 0.2);
        if (st.isSupersonic) input.hold(0.04, 0.1);
        const spd = Math.abs(st.forwardSpeedUU);
        const slide = st.isOnGround && controls.handbrake && spd > 450 ? Math.min(1, (spd - 450) / 1200) : 0;
        if (slide > 0) input.hold(0.08 + slide * 0.16, 0.14 + slide * 0.26);
        if (st.isOnGround && spd > 1400) input.hold(0, 0.03 + Math.min(1, (spd - 1400) / 900) * 0.05);
      }
      sound.updateEngine(st.forwardSpeedUU, st.isBoosting ? 1 : controls.throttle, !st.isDemoed, st.isOnGround, rawDt);
      sound.setTireSqueal(
        st.isOnGround && controls.handbrake && Math.abs(st.forwardSpeedUU) > 450 && !st.isDemoed
          ? Math.min(1, (Math.abs(st.forwardSpeedUU) - 450) / 1200)
          : 0
      );
      // "+12" / "+100" boost pickup popups (pads only: skip infinite boost & the Dropshot trickle)
      if (prevLocalBoost >= 0 && !st.infiniteBoost && st.carBoost - prevLocalBoost >= 8 && !st.isDemoed) {
        const bigPad = st.carBoost - prevLocalBoost >= 40;
        hud.showBoostPickup(bigPad ? 100 : 12);
        if (bigPad) input.pulse(0.25, 0.45, 130);
        else input.pulse(0, 0.22, 50);
      }
      prevLocalBoost = st.carBoost;
      // Crowd "ooh" on a near miss: fast ball skimming past either goal mouth
      if (
        st.goalScoredTeam === -1 &&
        Math.abs(st.ballPosRL[1]) > 4700 &&
        Math.abs(st.ballPosRL[0]) < 1500 &&
        Math.abs(st.ballPosRL[0]) > 850 &&
        st.ballPosRL[2] < 1000 &&
        Math.hypot(st.ballVelRL[0], st.ballVelRL[1]) > 1200 &&
        now - lastCrowdOohAt > 4000
      ) {
        lastCrowdOohAt = now;
        sound.playCrowd('ooh', 0.9);
      }
      if (usedLocalSim && training?.isActive) training.update(st, worldDt);
      prevSupersonic = st.isSupersonic;
      prevOnGround = st.isOnGround;
      prevCarVelRL[0] = st.carVelRL[0];
      prevCarVelRL[1] = st.carVelRL[1];
      prevCarVelRL[2] = st.carVelRL[2];

      // Kickoff 3-2-1-GO audio cue in online matches
      if (isOnlineMatch && online.roomState) {
        const clk = online.getLatestMatchClock();
        if (online.roomState.phase === 'countdown') {
          const n = Math.max(1, Math.ceil(clk.countdownSec));
          if (n !== prevCountdownNum) {
            prevCountdownNum = n;
            sound.playCountdown(false);
            input.pulse(0, 0.3, 70);
          }
        } else if (online.roomState.phase === 'playing' && prevCountdownNum > 0) {
          prevCountdownNum = 0;
          sound.playCountdown(true);
          input.pulse(0.6, 0.8, 260);
        }
      }

      // Extended PostGoalScored celebration: 5.0 game s (600 ticks, ~5.53s wall time) so the full goal explosion plays out
      if (st.goalScoredTeam !== -1 && prevGoalTeam === -1 && !isOnlineMatch && st.goalScoredTeam === 1) {
        pointPopups.show('goal');
      }
      if (st.goalScoredTeam !== -1 && prevGoalTeam === -1) {
        prevGoalTeam = st.goalScoredTeam;
        celebrateGoal(st);
        cameraController.triggerGoalExplosionShake(st.goalExplosionOriginRL);
      }
      if (st.goalScoredTeam === -1 && prevGoalTeam !== -1) {
        prevGoalTeam = -1;
        clearGroundZero();
      }
      if (!isOnlineMatch && !training?.isActive && st.goalScoredTeam !== -1 && st.postGoalTicks >= 600) {
        if (
          labState.autoGoalReplay &&
          replayManager.captureGoalClip({
            title: 'Goal Replay',
            scorerName: 'FREE PLAY',
            speedKmh: st.goalSpeedKmh,
            scoringTeam: st.goalScoredTeam === 1 ? 0 : 1,
            focusSlot: 0,
            gameMode: st.gameMode,
          }) &&
          replayManager.startGoalReplay()
        ) {
          cameraController.resetDirector();
          vfxManager.clearTrails();
          syncControlsLock();
        } else {
          resetFreePlay(5);
        }
      }
    } else if (botPausedNow) {
      // hush the car while the bot match is frozen
      sound.setBoosting(false);
      sound.updateEngine(0, 0, false, true, rawDt);
      sound.setTireSqueal(0);
    }
    fpPrevBall.pos = [st.ballPosRL[0], st.ballPosRL[1], st.ballPosRL[2]];
    fpPrevBall.vel = [st.ballVelRL[0], st.ballVelRL[1], st.ballVelRL[2]];
    const simMs = performance.now() - tSim0;

    // Advance active Instant Goal Replay or Interactive Replay Theater playback
    let activeReplayFinished = false;
    if (replayManager.isPlaying) {
      sound.setBoosting(false);
      activeReplayFinished = replayManager.stepPlayback(rawDt);
      if (activeReplayFinished && replayManager.kind === 'goal_instant' && !isOnlineMatch) {
        replayManager.stop();
        hud.updateReplayUI({
          kind: 'none',
          paused: false,
          speed: 1,
          cameraMode: replayManager.cameraMode,
          currentTimeSec: 0,
          durationSec: 0,
          meta: null,
        });
        resetFreePlay(5);
      }
    }

    const tRen0 = performance.now();
    const clk = online.getLatestMatchClock();

    // Wipe the live goal explosion the moment a replay starts (it replays when the
    // ball crosses the line again) and wipe the replay's one the moment it ends.
    if (replayManager.isPlaying !== replayWasPlaying) {
      replayWasPlaying = replayManager.isPlaying;
      vfxManager.clearGoalEffects();
      fxLight.intensity = 0;
      // the goal horn plays from the very first frame of the goal replay (and only there)
      if (replayManager.isPlaying && replayManager.kind === 'goal_instant' && labState.soundEnabled) {
        const repLoadout = scorerLoadout();
        playHorn(repLoadout.goalHorn, repLoadout === loadout);
      }
    }

    freeCam.setActive(photoMode || (replayManager.isPlaying && replayManager.cameraMode === 'free'));
    if (replayManager.isPlaying) {
      const repSt = replayManager.replaySnapshot;
      const repDt = replayManager.paused ? 0 : rawDt * replayManager.effectiveSpeed;
      ensureArenaMode(repSt.gameMode);

      if (replayManager.justTriggeredGoalExplosionInReplay) {
        const repLoadout = scorerLoadout();
        const repKind = GOAL_EXPLOSIONS[repLoadout.goalExplosion]?.kind ?? 'classic';
        vfxManager.triggerGoalExplosion(repSt, repKind);
        sound.playGoalExplosion(repKind);
      }

      const focusSlot = replayManager.activeMeta?.focusSlot ?? (repSt.cars[0]?.slot ?? 0);
      const focusCar = repSt.cars.find((c) => c.slot === focusSlot) ?? repSt.cars[0];
      if (focusCar) {
        carRenderer.setPaintPreset(focusCar.paintIndex);
      }
      clearGroundZero();
      carRenderer.update(repSt, replayManager.cameraMode === 'ball_cam', repDt, false);

      let remoteUsed = 0;
      for (let i = 0; i < repSt.carCount; i++) {
        const c = repSt.cars[i];
        if (focusCar && c.slot === focusCar.slot) continue;
        const r = ensureRemoteCarRenderer(remoteUsed++);
        r.setPaintPreset(c.paintIndex);
        r.setVisible(true);
        const player = online.roomState?.players.find((p) => p.slot === c.slot);
        r.setLoadout(player ? decodeCached(player.cosmetics) : loadout, c.team, !!online.roomState);
        r.setNameplate(player?.name ?? null, c.team);
        r.updateFromMultiCar(c, repDt);
        vfxManager.emitRemoteBoost(r, c.isBoosting && !c.isDemoed, repDt);
      }
      for (let i = remoteUsed; i < remoteCarRenderers.length; i++) {
        remoteCarRenderers[i].setVisible(false);
      }

      ballRenderer.update(repSt, repDt);
      arenaRenderer.updateGoalFields(ballRenderer.ballMesh.position, repDt);
      if (repSt.gameMode === 'dropshot') {
        arenaRenderer.updateDropshotTiles(repSt.dropshotTiles);
      } else {
        arenaRenderer.updateBoostPads(repSt.boostPads, repDt);
      }
      vfxManager.update(repSt, carRenderer, repDt);

      if (vfxManager.goalFlashIntensity > 0.05) {
        fxLight.position.copy(vfxManager.goalFlashPos);
        fxLight.color.setHex(vfxManager.goalFlashColor);
        fxLight.distance = 4500;
        fxLight.intensity = vfxManager.goalFlashIntensity;
      } else {
        fxLight.intensity = 0;
      }

      if (replayManager.cameraMode === 'free') {
        freeCam.update(camera, rawDt);
      } else if (replayManager.cameraMode === 'director') {
        cameraController.updateReplayDirector(repSt, camera, rawDt, focusCar?.slot ?? -1);
      } else {
        cameraController.setBallCam(replayManager.cameraMode === 'ball_cam');
        cameraController.update(repSt, camera, repDt, 0, 0, false, rawDt);
      }

      hud.updateReplayUI({
        kind: replayManager.kind,
        paused: replayManager.paused,
        speed: replayManager.speed,
        cameraMode: replayManager.cameraMode,
        noclip: freeCam.noclip,
        currentTimeSec: replayManager.currentTimeSec,
        durationSec: replayManager.durationSec,
        meta: replayManager.activeMeta,
        skipCount: online.roomState?.replaySkipCount,
        skipNeeded: online.roomState?.replaySkipNeeded,
      });

      touchControls?.setSuspended(touchSuspended || replayManager.kind === 'theater');
      hud.update(repSt, replayManager.cameraMode === 'ball_cam', input.gamepadConnected, smoothFps, replayManager.speed, now, {
        isOnline: isOnlineActive,
        isHost: online.isHost,
        roomState: online.roomState,
        matchTimeSec: clk.matchTimeSec,
        countdownSec: clk.countdownSec,
        overtime: clk.overtime,
        pingMs: online.pingMs,
      });
    } else {
      // Interpolate pose between prevTick and currTick for butter-smooth 60/75/120/144Hz flips!
      const alpha = usedLocalSim && !simPaused ? Math.min(1, Math.max(0, accumulator / RL_CONST.DT)) : 1.0;
      const renderSt = usedLocalSim ? buildInterpolatedRenderState(st, alpha) : st;
      ensureArenaMode(renderSt.gameMode);

      const isBraking =
        controls.throttle < -0.05 && (st.forwardSpeedUU > 30 || controls.throttle < -0.5);

      carRenderer.update(renderSt, cameraController.ballCam, worldDt, isBraking);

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
          r.setLoadout(decodeCached(player?.cosmetics), c.team, true);
          r.setVisible(true);
          r.setNameplate(player?.name ?? `P${c.slot + 1}`, c.team);
          r.updateFromMultiCar(c, worldDt);
          vfxManager.emitRemoteBoost(r, c.isBoosting && !c.isDemoed, worldDt);
        }
      }
      for (let i = remoteUsed; i < remoteCarRenderers.length; i++) {
        remoteCarRenderers[i].setVisible(false);
      }

      ballRenderer.update(renderSt, simPaused ? 0 : rawDt);
      if (renderSt.gameMode === 'dropshot') {
        arenaRenderer.updateDropshotTiles(renderSt.dropshotTiles);
      } else {
        arenaRenderer.updateBoostPads(st.boostPads, worldDt);
      }
      arenaRenderer.neonSkyline.update(rawDt);
      arenaRenderer.updateGoalFields(ballRenderer.ballMesh.position, rawDt);
      vfxManager.update(renderSt, carRenderer, worldDt);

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
        renderSt,
        camera,
        simPaused ? 0 : worldDt,
        input.swivelX,
        input.swivelY,
        input.rearView,
        simPaused ? 0 : rawDt
      );

      // Garage: slow showcase orbit around your car, with the boost trail running
      garageCam.setActive(!!garage?.isOpen);
      if (garage?.isOpen) {
        garageCam.update(camera, carRenderer.group, rawDt);
        const preview = garage.previewBoost && !isOnlineMatch;
        carRenderer.forceBoostVisual = preview;
        vfxManager.previewBoost = preview;
        if (preview) vfxManager.update(renderSt, carRenderer, rawDt);
        if (enginePreviewT >= 0 && !isOnlineMatch) {
          enginePreviewT += rawDt;
          if (enginePreviewT >= ENGINE_PREVIEW_LEN) {
            enginePreviewT = -1;
            sound.updateEngine(0, 0, false, true, rawDt);
          } else {
            const [v, thr] = enginePreviewCurve(enginePreviewT);
            sound.updateEngine(v, thr, true, true, rawDt);
            carRenderer.spinWheelsInPlace(v, rawDt);
          }
        } else if (!isOnlineMatch) {
          sound.updateEngine(0, 0, false, true, rawDt);
        }
      } else if (enginePreviewT >= 0) {
        enginePreviewT = -1;
      }
      if (photoMode) {
        freeCam.update(camera, rawDt);
        photoBar.syncFov(freeCam.fov);
      }

      hud.updateReplayUI({
        kind: 'none',
        paused: false,
        speed: 1,
        cameraMode: replayManager.cameraMode,
        currentTimeSec: 0,
        durationSec: 0,
        meta: null,
      });

      touchControls?.setSuspended(touchSuspended || replayManager.kind === 'theater');
      touchControls?.update(st.carBoost, st.infiniteBoost || st.gameMode === 'heatseeker', cameraController.ballCam, st.isOnGround);
      hud.update(st, cameraController.ballCam, input.gamepadConnected, smoothFps, effectiveTimeScale * slomo, now, {
        isOnline: isOnlineActive,
        isHost: online.isHost,
        roomState: online.roomState,
        matchTimeSec: clk.matchTimeSec,
        countdownSec: clk.countdownSec,
        overtime: clk.overtime,
        pingMs: online.pingMs,
      });
    }

    // Snowfall theme: tyres and the rolling ball carve tracks through the snow
    if (arenaRenderer.snow.active) {
      const snow = arenaRenderer.snow;
      const stampCar = (r: CarRenderer, key: number) => {
        snow.stampBuffer(key, snowContactBuf, r.getWheelContacts(snowContactBuf, 0), r.trackSlip);
        // turtling / lying on a side: the body itself ploughs through the snow
        if (r.getBodyContact(snowBodyBuf)) {
          snow.stampBody(snowBodyBuf[0], snowBodyBuf[1], snowBodyBuf[2], snowBodyBuf[3], snowBodyBuf[4], snowBodyBuf[5]);
        }
      };
      stampCar(carRenderer, 0);
      for (let i = 0; i < remoteCarRenderers.length; i++) stampCar(remoteCarRenderers[i], (i + 1) * 8);
      const bp = ballRenderer.ballMesh.position;
      if (ballRenderer.ballMesh.visible) {
        const isPuck = labState.gameMode === 'snowday';
        const r = isPuck ? 31.25 : 92.75 * ballRenderer.ballMesh.scale.x;
        snow.stamp(1000, bp.x, bp.y - r, bp.z, isPuck ? 104 : r * 0.62, isPuck ? 1 : 0.85, 0, 0);
      }
      arenaRenderer.updateSnow(renderer, camera, rawDt);
    }
    arenaRenderer.updateWinter(rawDt);
    if (import.meta.env.DEV) {
      // dev-only: window.__dbg.cam = [x, y, z, tx, ty, tz] pins the camera for visual checks
      const dbg = ((window as unknown as { __dbg?: { cam?: number[] } }).__dbg ??= {});
      if (dbg.cam) {
        camera.position.set(dbg.cam[0], dbg.cam[1], dbg.cam[2]);
        camera.lookAt(dbg.cam[3], dbg.cam[4], dbg.cam[5]);
      }
      (dbg as { carPos?: number[] }).carPos = [carRenderer.group.position.x, carRenderer.group.position.y, carRenderer.group.position.z];
      const gf = dbg as { goalFx?: { kind: string; t: number; team?: number }; fxFreeze?: boolean };
      if (gf.goalFx) {
        vfxManager.debugGoalFx(gf.goalFx.kind as GoalExplosionKind, gf.goalFx.team ?? 1, gf.goalFx.t);
        gf.goalFx = undefined;
      }
      vfxManager.fxTimeScale = gf.fxFreeze ? 0 : 1;
      (dbg as { vfx?: unknown }).vfx = vfxManager;
      const di = dbg as { impact?: { kind: string; pos: number[]; power?: number; t: number } };
      if (di.impact) {
        vfxManager.debugImpact(di.impact.kind, di.impact.pos, di.impact.power ?? 0.5, di.impact.t);
        di.impact = undefined;
      }
      const dw = dbg as { celWave?: number[]; celWaveDt?: number };
      if (dw.celWave) {
        vfxManager.celWave.trigger(new THREE.Vector3(dw.celWave[0], dw.celWave[1], dw.celWave[2]));
        if (dw.celWaveDt) vfxManager.celWave.update(dw.celWaveDt);
        dw.celWave = undefined;
      }
    }

    // Big goal explosions: stadium lights, lens and camera shake
    applyStadiumMood();
    const stFx = vfxManager.stadium;
    postFX.setLens(stFx.lens, stFx.lensAmt, stFx.lensPulse, now / 1000, stFx.dim, stFx.tint, stFx.tintAmt * 0.6);
    const shakeAmt = garage?.isOpen || freeCam.active ? 0 : stFx.shake;
    // big goal explosions rumble the pad in time with the stadium shake
    if (shakeAmt > 1) input.hold(Math.min(1, shakeAmt / 45), Math.min(1, shakeAmt / 60));
    input.updateHaptics();
    if (shakeAmt > 0.3) {
      const tt = now / 1000;
      shakeOffset.set(Math.sin(tt * 61.3) + Math.sin(tt * 37.1) * 0.6, Math.sin(tt * 53.7 + 1.3) * 0.8, Math.sin(tt * 47.9 + 2.1) * 0.6 + Math.sin(tt * 71.1) * 0.4).multiplyScalar(shakeAmt);
      camera.position.add(shakeOffset);
    } else shakeOffset.set(0, 0, 0);
    // Neon City puddles mirror the live scene (high graphics)
    arenaRenderer.neonSkyline.renderReflection(renderer, scene, camera);
    // Shape Storm toon wave renders the frame through its post-process; otherwise draw directly
    const postTarget = postFX.begin(renderer);
    const celActive = vfxManager.celWave.render(renderer, scene, camera, postTarget);
    if (!celActive) {
      renderer.setRenderTarget(postTarget);
      renderer.render(scene, camera);
      renderer.setRenderTarget(null);
    }
    if (postTarget) postFX.finish(renderer, camera, !celActive);
    if (photoCaptureQueued) {
      // read the canvas straight after drawing, while the frame is still in the buffer
      photoCaptureQueued = false;
      canvas.toBlob((blob) => {
        if (!blob) return;
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = `nitrokick-photo-${new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)}.png`;
        a.click();
        window.setTimeout(() => URL.revokeObjectURL(a.href), 4000);
      }, 'image/png');
      photoBar.flash();
    }
    camera.position.sub(shakeOffset);
    perfStats.calls = renderer.info.render.calls;
    perfStats.triangles = renderer.info.render.triangles;
    perfStats.fps = smoothFps;
    perfStats.simMs = simMs;
    perfStats.renderMs = performance.now() - tRen0;
    perfStats.pixelRatio = currentPixelRatio;
  }

  // build and compile the stadium goal explosions in the background so the first goal doesn't hitch
  window.setTimeout(() => {
    (['splash', 'dragons', 'reaper', 'butterflies', 'groundzero'] as const).forEach((k, i) =>
      window.setTimeout(() => vfxManager.prepareGoalExplosion(k, renderer, camera), i * 600)
    );
  }, 3500);

  requestAnimationFrame(frame);
}

bootstrap();
