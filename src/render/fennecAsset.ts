import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import fennecGlbUrl from '../assets/fennec.glb?url';

export interface FennecWheelPart {
  rimGeo: THREE.BufferGeometry;
  treadGeo: THREE.BufferGeometry;
}

export interface FennecTemplate {
  bodyGeo: THREE.BufferGeometry;
  trimGeo: THREE.BufferGeometry;
  chassisGeo: THREE.BufferGeometry;
  windowGeo: THREE.BufferGeometry;
  headlightsGeo: THREE.BufferGeometry;
  wheelRight: FennecWheelPart;
  wheelLeft: FennecWheelPart;
  chassisMap: THREE.Texture | null;
  rimMap: THREE.Texture | null;
  rimNormalMap: THREE.Texture | null;
  treadNormalMap: THREE.Texture | null;
}

let cachedTemplate: FennecTemplate | null = null;
let loadPromise: Promise<FennecTemplate | null> | null = null;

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
  part: FennecWheelPart;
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
    if (mat?.name === 'AlphaRim') {
      rimGeo = mesh.geometry;
      rimMat = mat;
    } else if (mat?.name === 'DieciTread') {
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

function tuneTexture(tex: THREE.Texture | null | undefined): THREE.Texture | null {
  if (!tex) return null;
  tex.anisotropy = 4;
  tex.needsUpdate = true;
  return tex;
}

export function getFennecTemplateSync(): FennecTemplate | null {
  return cachedTemplate;
}

export function loadFennecTemplate(): Promise<FennecTemplate | null> {
  if (cachedTemplate) return Promise.resolve(cachedTemplate);
  if (loadPromise) return loadPromise;

  const loader = new GLTFLoader();
  loadPromise = new Promise<FennecTemplate | null>((resolve) => {
    loader.load(
      fennecGlbUrl,
      (gltf) => {
        const root = gltf.scene;
        const bodyMesh = findMeshByName(root, 'FennecBody');
        const trimMesh = findMeshByName(root, 'FennecTrim');
        const chassisMesh = findMeshByName(root, 'FennecChassis');
        const windowMesh = findMeshByName(root, 'FennecWindow');
        const headlightsMesh = findMeshByName(root, 'FennecHeadlights');
        const rightW = extractWheelPart(root, 'WheelRight');
        const leftW = extractWheelPart(root, 'WheelLeft');

        if (
          !bodyMesh ||
          !trimMesh ||
          !chassisMesh ||
          !windowMesh ||
          !headlightsMesh ||
          !rightW ||
          !leftW
        ) {
          console.warn('[FennecAsset] Missing expected nodes in fennec.glb');
          resolve(null);
          return;
        }

        const chassisMat = chassisMesh.material as THREE.MeshStandardMaterial;
        const template: FennecTemplate = {
          bodyGeo: bodyMesh.geometry,
          trimGeo: trimMesh.geometry,
          chassisGeo: chassisMesh.geometry,
          windowGeo: windowMesh.geometry,
          headlightsGeo: headlightsMesh.geometry,
          wheelRight: rightW.part,
          wheelLeft: leftW.part,
          chassisMap: tuneTexture(chassisMat?.map),
          rimMap: tuneTexture(rightW.rimMat?.map),
          rimNormalMap: tuneTexture(rightW.rimMat?.normalMap),
          treadNormalMap: tuneTexture(rightW.treadMat?.normalMap),
        };

        cachedTemplate = template;
        resolve(template);
      },
      undefined,
      (err) => {
        console.warn('[FennecAsset] Failed to load fennec.glb, falling back to procedural Fennec:', err);
        loadPromise = null;
        resolve(null);
      }
    );
  });

  return loadPromise;
}
