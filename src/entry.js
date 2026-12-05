import { parseMode } from './platform/mode.js';

// One static page, two programs. A phone opened with ?pad=CODE (or #pad=CODE) becomes a lightweight controller and never
// loads the game: no world generation, no Pixi, no audio. Everything else boots the full game. Query / hash routing
// only: GitHub Pages serves a single index.html, so path routes would 404.
let search = '';
let hash = '';
try {
    search = location.search;
    hash = location.hash;
} catch {
    // sandboxed frame: boot the game
}
const { pad } = parseMode({ search, hash });
if (pad) import('./pad/client.js').then((m) => m.bootPad(pad));
else import('./main.js');
