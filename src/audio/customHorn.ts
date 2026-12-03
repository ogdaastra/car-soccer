/**
 * "Your Own Horn" (device-only): the section of a song the player cut in the horn editor, stored
 * only in this browser (IndexedDB) and played only for them. Signed-in players can instead save the
 * clip to their account / the shared gallery (see hornGallery.ts) so everyone hears it.
 */

const DB_NAME = 'rl-physics-lab';
const STORE = 'files';
const KEY = 'customGoalHorn';
const MAX_BYTES = 8 * 1024 * 1024;

function openDb(): Promise<IDBDatabase> {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export async function saveCustomHorn(file: Blob, name: string): Promise<{ ok: boolean; message: string }> {
  if (file.size > MAX_BYTES) return { ok: false, message: 'Audio files must be under 8 MB.' };
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ name, blob: file }, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return { ok: true, message: `Saved "${name}" as your goal horn on this device.` };
  } catch {
    return { ok: false, message: 'Your browser blocked saving the file (private window?).' };
  }
}

export async function loadCustomHorn(): Promise<{ name: string; blob: Blob } | null> {
  try {
    const db = await openDb();
    return await new Promise((resolve) => {
      const tx = db.transaction(STORE, 'readonly');
      const req = tx.objectStore(STORE).get(KEY);
      req.onsuccess = () => resolve((req.result as { name: string; blob: Blob } | undefined) ?? null);
      req.onerror = () => resolve(null);
    });
  } catch {
    return null;
  }
}
