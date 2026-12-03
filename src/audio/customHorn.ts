/**
 * "Your Own Horn": an audio file the player picks from their device. It's stored only in this
 * browser (IndexedDB) and played only for them - it is never uploaded or sent to other players.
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

export async function saveCustomHorn(file: File): Promise<{ ok: boolean; message: string }> {
  if (!file.type.startsWith('audio/') && !/\.(mp3|wav|ogg|m4a|aac|webm)$/i.test(file.name)) {
    return { ok: false, message: 'That file is not an audio file.' };
  }
  if (file.size > MAX_BYTES) return { ok: false, message: 'Audio files must be under 8 MB.' };
  try {
    const db = await openDb();
    await new Promise<void>((resolve, reject) => {
      const tx = db.transaction(STORE, 'readwrite');
      tx.objectStore(STORE).put({ name: file.name, blob: file }, KEY);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    return { ok: true, message: `Saved "${file.name}" as your goal horn.` };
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
