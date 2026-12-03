// Commits new goal horns from the live site into horn-gallery/ (run by the
// "Goal horn gallery sync" GitHub Action; see api/src/hornsCore.js).
//
//   SITE_URL=https://<your-site> node scripts/sync-horn-gallery.mjs
//
// Everything fetched from the site is validated again here before it's written.
import { createRequire } from 'node:module';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync, appendFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const core = require('../api/src/hornsCore.js');

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const site = String(process.env.SITE_URL || '').replace(/\/+$/, '');
if (!/^https?:\/\//.test(site)) {
  console.error('SITE_URL must be set, e.g. https://example.azurestaticapps.net');
  process.exit(1);
}

const indexFile = join(root, core.GALLERY_DIR, 'index.json');
const readIndex = () => {
  try {
    const j = JSON.parse(readFileSync(indexFile, 'utf8'));
    return (Array.isArray(j.clips) ? j.clips : []).map(core.sanitizeMeta).filter(Boolean);
  } catch {
    return [];
  }
};

async function getJson(url) {
  const res = await fetch(url, { headers: { 'Cache-Control': 'no-cache' } });
  if (!res.ok) throw new Error(`${url} -> ${res.status}`);
  return res.json();
}

const state = await getJson(`${site}/api/horns?sync=1`);
const clips = Array.isArray(state.clips) ? state.clips : [];
const deletes = Array.isArray(state.deletes) ? state.deletes.filter(core.isId) : [];

let index = readIndex();
let added = 0;
let removed = 0;

for (const id of deletes) {
  const meta = index.find((m) => m.id === id);
  if (!meta) continue;
  index = index.filter((m) => m.id !== id);
  const file = join(root, core.clipPath(meta));
  if (existsSync(file)) unlinkSync(file);
  removed++;
}

for (const raw of clips) {
  const meta = core.sanitizeMeta(raw);
  if (!meta || deletes.includes(meta.id) || index.some((m) => m.id === meta.id)) continue;
  if (index.length >= core.MAX_TOTAL_CLIPS) {
    console.warn('gallery full, skipping', meta.id);
    continue;
  }
  const res = await fetch(`${site}/api/horns?id=${meta.id}`);
  if (!res.ok) {
    console.warn('could not fetch', meta.id, res.status);
    continue;
  }
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.length < 64 || bytes.length > core.MAX_BYTES || core.sniffMime(bytes) !== meta.mime) {
    console.warn('rejected', meta.id, 'bad audio');
    continue;
  }
  const file = join(root, core.clipPath(meta));
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, bytes);
  index.push({ ...meta, size: bytes.length });
  added++;
}

if (added || removed) {
  index.sort((a, b) => a.createdAt - b.createdAt);
  mkdirSync(dirname(indexFile), { recursive: true });
  writeFileSync(indexFile, JSON.stringify({ version: 1, clips: index }, null, 1) + '\n');
}
console.log(`horn gallery: +${added} -${removed} (${index.length} total)`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${added || removed ? 'true' : 'false'}\n`);
