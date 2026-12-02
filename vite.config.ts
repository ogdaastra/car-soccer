import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { defineConfig } from 'vite';

function computeWasmHash(): string {
  const hash = crypto.createHash('sha256');
  for (const rel of ['public/rocketsim.wasm', 'public/rocketsim.js']) {
    const abs = path.resolve(__dirname, rel);
    if (fs.existsSync(abs)) {
      hash.update(fs.readFileSync(abs));
    }
  }
  return hash.digest('hex').slice(0, 12);
}

export default defineConfig({
  define: {
    __WASM_VERSION__: JSON.stringify(computeWasmHash()),
  },
  server: {
    port: 5173,
    headers: {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    },
  },
  build: {
    target: 'es2022',
    sourcemap: false,
  },
});
