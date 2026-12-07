import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import { missionStudioApi } from './studio/server/plugin.js';

// Mission Studio: a dev-only tool with its own config, entry and port. It is never part of `vite build` (the game's
// vite.config.js has no React plugin and `index.html` as its only entry) and its write API only exists while this dev
// server runs. Bound to localhost on purpose: the API writes to src/data.
const ROOT = dirname(fileURLToPath(import.meta.url));

export default defineConfig({
    root: resolve(ROOT, 'studio'),
    plugins: [react(), missionStudioApi({ root: ROOT })],
    resolve: { alias: { '@game': resolve(ROOT, 'src') } },
    define: { __BUILD__: JSON.stringify('studio') },
    server: { host: 'localhost', port: 5180, strictPort: true, fs: { allow: [ROOT] } },
    cacheDir: resolve(ROOT, '.cache/vite-studio')
});
