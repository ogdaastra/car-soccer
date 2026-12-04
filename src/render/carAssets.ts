import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import octaneGlbUrl from '../assets/octane.glb?url';
import dominusGlbUrl from '../assets/dominus.glb?url';
import fennecGlbUrl from '../assets/fennec.glb?url';

export interface GlbWheelPart {
  rimGeo: THREE.BufferGeometry;
  treadGeo: THREE.BufferGeometry;
}

export interface GlbCarTemplate {
  bodyGeo: THREE.BufferGeometry;
  trimGeo: THREE.BufferGeometry;
  chassisGeo: THREE.BufferGeometry;
  windowGeo: THREE.BufferGeometry;
  headlightsGeo: THREE.BufferGeometry | null;
  wheelRight: GlbWheelPart;
  wheelLeft: GlbWheelPart;
  chassisMap: THREE.Texture | null;
  bodyAoMap: THREE.Texture | null;
  rimMap: THREE.Texture | null;
  rimNormalMap: THREE.Texture | null;
  treadMap: THREE.Texture | null;
  treadNormalMap: THREE.Texture | null;
}

interface GlbCarAssetSpec {
  url: string;
  label: string;
  bodyNode: string;
  trimNode: string;
  chassisNode: string;
  windowNode: string;
  headlightsNode?: string;
}

const GLB_CAR_ASSETS: Record<number, GlbCarAssetSpec> = {
  0: {
    url: octaneGlbUrl,
    label: 'Octane',
    bodyNode: 'OctaneBody',
    trimNode: 'OctaneTrim',
    chassisNode: 'OctaneChassis',
    windowNode: 'OctaneWindow',
  },
  1: {
    url: dominusGlbUrl,
    label: 'Dominus',
    bodyNode: 'DominusBody',
    trimNode: 'DominusTrim',
    chassisNode: 'DominusChassis',
    windowNode: 'DominusWindow',
    headlightsNode: 'DominusHeadlights',
  },
  6: {
    url: fennecGlbUrl,
    label: 'Fennec',
    bodyNode: 'FennecBody',
    trimNode: 'FennecTrim',
    chassisNode: 'FennecChassis',
    windowNode: 'FennecWindow',
    headlightsNode: 'FennecHeadlights',
  },
};

const cachedTemplates = new Map<number, GlbCarTemplate>();
const loadPromises = new Map<number, Promise<GlbCarTemplate | null>>();
let preloadStarted = false;

function findMeshByName(root: THREE.Object3D, name: string): THREE.Mesh | null {
  let found: THREE.Mesh | null = null;
  root.traverse((obj) => {
    if (found) return;
    if ((obj as THREE.Mesh).isMesh && (obj.name === name || obj.parent?.name === name)) {
      found = obj as THREE.Mesh;
    }
  });
  return found;
}

function extractWheelPart(root: THREE.Object3D, nodeName: string): {
  part: GlbWheelPart;
  rimMat: THREE.MeshStandardMaterial | null;
  treadMat: THREE.MeshStandardMaterial | null;
} | null {
  const node = root.getObjectByName(nodeName);
  if (!node) return null;

  let rimGeo: THREE.BufferGeometry | null = null;
  let treadGeo: THREE.BufferGeometry | null = null;
  let rimMat: THREE.MeshStandardMaterial | null = null;
  let treadMat: THREE.MeshStandardMaterial | null = null;

  node.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (!mesh.isMesh) return;
    const mat = mesh.material as THREE.MeshStandardMaterial;
    const mName = mat?.name ?? '';
    if (mName.includes('Rim')) {
      rimGeo = mesh.geometry;
      rimMat = mat;
    } else if (mName.includes('Tread')) {
      treadGeo = mesh.geometry;
      treadMat = mat;
    }
  });

  if (!rimGeo || !treadGeo) return null;
  return {
    part: { rimGeo, treadGeo },
    rimMat,
    treadMat,
  };
}

function tuneTexture(tex: THREE.Texture | null | undefined, channel?: number): THREE.Texture | null {
  if (!tex) return null;
  tex.anisotropy = 4;
  if (channel !== undefined) tex.channel = channel;
  tex.needsUpdate = true;
  return tex;
}

export function hasGlbCarModel(bodyIndex: number): boolean {
  return Object.prototype.hasOwnProperty.call(GLB_CAR_ASSETS, bodyIndex);
}

export function getGlbCarTemplateSync(bodyIndex: number): GlbCarTemplate | null {
  return cachedTemplates.get(bodyIndex) ?? null;
}

export function loadGlbCarTemplate(bodyIndex: number): Promise<GlbCarTemplate | null> {
  const spec = GLB_CAR_ASSETS[bodyIndex];
  if (!spec) return Promise.resolve(null);

  const cached = cachedTemplates.get(bodyIndex);
  if (cached) return Promise.resolve(cached);

  const existing = loadPromises.get(bodyIndex);
  if (existing) return existing;

  const promise = (async (): Promise<GlbCarTemplate | null> => {
    try {
      const res = await fetch(spec.url);
      if (!res.ok) {
        throw new Error(`HTTP ${res.status} fetching ${spec.url}`);
      }
      const buf = await res.arrayBuffer();
      const loader = new GLTFLoader();
      const gltf = await loader.parseAsync(buf, '');
      const root = gltf.scene;

      const bodyMesh = findMeshByName(root, spec.bodyNode);
      const trimMesh = findMeshByName(root, spec.trimNode);
      const chassisMesh = findMeshByName(root, spec.chassisNode);
      const windowMesh = findMeshByName(root, spec.windowNode);
      const headlightsMesh = spec.headlightsNode ? findMeshByName(root, spec.headlightsNode) : null;
      const rightW = extractWheelPart(root, 'WheelRight');
      const leftW = extractWheelPart(root, 'WheelLeft');

      if (
        !bodyMesh ||
        !trimMesh ||
        !chassisMesh ||
        !windowMesh ||
        (spec.headlightsNode && !headlightsMesh) ||
        !rightW ||
        !leftW
      ) {
        console.warn(`[CarAssets] Missing expected nodes in ${spec.label} GLB`);
        loadPromises.delete(bodyIndex);
        return null;
      }

      const bodyMat = bodyMesh.material as THREE.MeshStandardMaterial;
      const chassisMat = chassisMesh.material as THREE.MeshStandardMaterial;
      const template: GlbCarTemplate = {
        bodyGeo: bodyMesh.geometry,
        trimGeo: trimMesh.geometry,
        chassisGeo: chassisMesh.geometry,
        windowGeo: windowMesh.geometry,
        headlightsGeo: headlightsMesh ? headlightsMesh.geometry : null,
        wheelRight: rightW.part,
        wheelLeft: leftW.part,
        chassisMap: tuneTexture(chassisMat?.map),
        bodyAoMap: tuneTexture(bodyMat?.aoMap, 0),
        rimMap: tuneTexture(rightW.rimMat?.map),
        rimNormalMap: tuneTexture(rightW.rimMat?.normalMap),
        treadMap: tuneTexture(rightW.treadMat?.map),
        treadNormalMap: tuneTexture(rightW.treadMat?.normalMap),
      };

      cachedTemplates.set(bodyIndex, template);
      return template;
    } catch (err) {
      console.warn(`[CarAssets] Failed to load ${spec.label} GLB, falling back to procedural model:`, err);
      loadPromises.delete(bodyIndex);
      return null;
    }
  })();

  loadPromises.set(bodyIndex, promise);
  return promise;
}

/**
 * Warm the active 3D car GLB first, then quietly preload the remaining GLB bodies in the
 * background so switching between Octane, Dominus, and Fennec is instant with no placeholder flash.
 */
export function preloadGlbCarModels(priorityBodyIndex = 0): void {
  if (preloadStarted) return;
  preloadStarted = true;
  const allIds = Object.keys(GLB_CAR_ASSETS).map(Number);
  const first = hasGlbCarModel(priorityBodyIndex) ? priorityBodyIndex : allIds[0];
  const rest = allIds.filter((id) => id !== first);
  void loadGlbCarTemplate(first).then(() => {
    for (const id of rest) {
      void loadGlbCarTemplate(id);
    }
  });
}
