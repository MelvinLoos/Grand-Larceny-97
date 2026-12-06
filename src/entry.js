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
// Two statements, never one `pad ? import(a) : import(b)` expression: the production build folds that into a single
// preload call carrying only main.js's dependencies, so a phone loaded the game's CSS and never pad.css.
async function boot() {
    if (pad) {
        const m = await import('./pad/client.js');
        m.bootPad(pad);
        return;
    }
    await import('./main.js');
}
boot();
