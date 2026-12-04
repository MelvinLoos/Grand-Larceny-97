# Grand Larceny '97

> Steal cars. Cause havoc. Blame the '90s.

An original top-down 2.5D crime and driving sandbox that runs in the browser. Keyboard or touch, no install.
A parody homage to '90s top-down crime games, not affiliated with any publisher.

## Controls

| Input         | Action                            |
| ------------- | --------------------------------- |
| WASD / arrows | Walk and steer                    |
| Enter / F / E | Jack the nearest car, or bail out |
| Space         | Handbrake drift, or shoot on foot |
| Click / Ctrl  | Fire                              |
| Q / 1–4       | Switch weapon                     |
| H             | Horn (siren in a cop car)         |
| L             | Headlights on/off (night stealth) |
| Esc / P       | Pause and open the manual         |

On touch devices, use the on-screen pad and buttons.

## Development

Requires Node 24+ — `.nvmrc` pins the major and CI runs the same one.

```sh
npm install
npm run dev            # dev server
npm run build          # production build into dist/
npm run preview        # serve the production build
npm run lint           # ESLint (also enforces the determinism + layer rules)
npm run typecheck      # tsc --noEmit over the // @ts-check modules
npm run test           # Vitest, watch mode
npm run test:run       # full suite, once
npm run test:e2e       # Playwright smoke test (headless Chromium)
npm run format         # Prettier
```

### Debug tools

#### `F3` — live telemetry overlay

A dev readout, hidden until you press **F3** (desktop only; press it again to hide). It costs one boolean test per
frame while hidden and the DOM node is not created until the first press, so it is safe to leave wired up.

```
fps  144   6.9 ms
cars 67   peds 75   fire 0
stuck 0   zoom 1.00
draw 41   webgl
```

- **fps / ms** — smoothed frame time, from the loop's own clock (spikes above 1 s are ignored).
- **cars / peds / fire** — live entity counts (`cars`, `peds`, `firePools`).
- **stuck** — cars blocked long enough to be considered stuck (`stuckT > 1.8`, the same threshold the traffic AI
  uses for its impatience step). A rising number means a junction is jammed.
- **zoom / draw / renderer** — camera zoom, draw calls issued last frame and the active backend.

#### `window.__gl` — scripted poking (dev builds only)

`npm run dev` exposes the simulation on the console. Everything here is stripped from production builds.

| Access                       | What you get                                            |
| ---------------------------- | ------------------------------------------------------- |
| `__gl.state`                 | the live simulation state (player, cars, peds, pickups) |
| `__gl.city`, `__gl.river`    | world geometry                                          |
| `__gl.LANDMARKS`             | named landmarks, parking lots, turf zones               |
| `__gl.heat`, `__gl.lawforce` | wanted level and the police response                    |
| `__gl.emergency`             | dispatch, casualties and active blazes                  |
| `__gl.stunts`, `__gl.audio`  | stunt scoring helpers and the audio mixer               |

| Helper                 | Effect                                              |
| ---------------------- | --------------------------------------------------- |
| `__gl.setWanted(n)`    | jump straight to `n` stars and refresh the HUD      |
| `__gl.popTires(n = 2)` | blow `n` tyres on the car you are currently driving |
| `__gl.roadblock()`     | spawn a police roadblock ahead                      |
| `__gl.wreckNear()`     | destroy the nearest car and return its `typeKey`    |
| `__gl.killPeds(n = 2)` | kill the `n` nearest civilians                      |

Because it reaches into real state, it is the quickest way to reproduce a bug: set a wanted level, wreck a car, and
watch the dispatch logic react without driving there first.

#### `window.__pixiStats` — renderer timings

Published by the Pixi backend every frame; the F3 overlay reads it from here rather than importing the renderer
chunk.

| Field      | Meaning                                            |
| ---------- | -------------------------------------------------- |
| `build`    | ms spent building the scene, as a running average  |
| `scene`    | ms spent on lights, shockwave, rain and CCTV       |
| `draw`     | ms spent inside `renderer.render()`                |
| `calls`    | draw calls issued last frame — **dev builds only** |
| `renderer` | backend name, e.g. `webgl`                         |

`calls` is dev-only on purpose: it works by patching `drawElements`/`drawArrays`, which is exactly the kind of
overhead a shipped build should not carry.

#### URL parameters

| Parameter | Effect                                                          |
| --------- | --------------------------------------------------------------- |
| `?tod=22` | Pin the hour (0–24) — for screenshots and night-time art checks |
| `?rain=1` | Pin the rain strength (0–1)                                     |

Both are read once at boot and then held, so the HUD clock and the wet-road traction still agree with each other.

### Layout

- `index.html` — markup (HUD, title screen, manual) and SVG icon sprite
- `src/styles/` — CSS split by area
- `src/*.js` — ES modules: `config`, `palette`, `grime` (procedural art), `audio`, `state`, `city`, `entities`, `ai`, `combat`, `missions` (adapter), `update`, `render`, `hud`, `ui`, `telemetry`, `main`
- `src/sim/` — headless simulation: RNG, clock, timers, traffic, citizens, parking, weather
- `src/sim/missions/` — declarative missions: `schema`, `contacts`, `spots`, `registry`, `data/`, the dialogue walker, the stage runner and the stage primitives
- `src/dialogue/` — the shell presentation: modal briefing frame, comms barks, the typewriter, portraits and story persistence
- `src/world/` — city geometry, signals, lanes, barriers, decals and the spatial hash
- `src/ecs/` — bitECS components plus the car/ped/player/bullet stores
- `src/render/` — the Pixi v8 backend, lighting, particles and HUD sprites
- `src/types.d.ts` — domain records used by the `// @ts-check` modules (see `tsconfig.json`)
- `src/assets/sprites/` — optional PNG overrides (see `src/grime.js`)
- `tests/` — Vitest suites (`golden`, `soak`, `traffic`, `missions`, …) and their snapshots
- `e2e/` — Playwright smoke + dialogue specs, driven by `playwright.config.js`
- `scripts/` — `missions-graph.mjs` (storyline validator + `docs/storyline.md` generator)
- `public/` — icons, social image, `robots.txt`

`src/sim/`, `src/world/` and `src/ecs/` are headless: ESLint forbids them from importing the browser shell or Pixi,
and from calling `Math.random` (the sim must replay exactly from a seed — `tests/golden.test.js` locks that).

## Deploying to GitHub Pages

1. In the repository settings, open **Pages** and set **Source** to **GitHub Actions**.
2. Push to `main`. `.github/workflows/deploy.yml` runs three gates in parallel — `checks` (`lint`, `format:check`,
   `typecheck`, `build`), the Vitest suite split across three shards, and the Playwright smoke test — and only
   deploys `dist/` if all of them passed. The same gates run on every pull request, so a red build never reaches
   `main`.

The build uses a relative base, so it works under `user.github.io/<repo>/` and on custom domains. A service
worker makes the game installable and playable offline.

## Licenses

Code: MIT, see `LICENSE`. Fonts (Archivo, Barlow Condensed) are licensed under the SIL Open Font License 1.1.
