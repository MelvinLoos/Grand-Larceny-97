import { watchTier } from './platform/tier.js';
import './styles/base.css';
import './styles/box.css';
import './styles/hud.css';
import './styles/layout.css';
import './styles/dialogue.css';
import './styles/touch.css';
import './styles/manual.css';
import './styles/responsive.css';
import './styles/tv.css';
import './styles/cutscene.css';
import * as city from './city.js';
import * as river from './river.js';
import * as emergency from './emergency.js';
import * as heat from './heat.js';
import * as lawforce from './lawforce.js';
import * as stunts from './stunts.js';
import { audio } from './audio.js';
import * as combat from './combat.js';
import { LANDMARKS, buildCity } from './city.js';
import { populateWorld } from './entities.js';
import { bakeFoliage, plantFoliage } from './foliage.js';
import { bakeVehicles } from './vehicles.js';
import { onDistrict, showBigBanner, showPager, showRadio, updateHUD } from './hud.js';
import * as missions from './sim/missions/index.js';
import { canvas } from './canvas.js';
import * as state from './state.js';
import { camera, game, pad, player, view } from './state.js';
import { handleResize, setCastMode, setupEvents } from './ui.js';
import { deliverToShell, drainToShell } from './shell.js';
import { initCutsceneView, syncCutsceneView } from './cutscene-view.js';
import { fastForward, skip } from './cutscene-skip.js';
import { drain } from './sim/events.js';
import { tickTelemetry } from './telemetry.js';
import { applyInterp, restoreInterp, snapshotPrev } from './sim/interp.js';
import { createStepper } from './sim/loop.js';
import { seedRandom } from './sim/rng.js';
import { weather } from './sim/weather.js';
import { worldClock } from './sim/worldclock.js';
import { life } from './sim/citizens.js';
import { update } from './update.js';
import { pollInputs, readSteerPreference } from './input/sources.js';
import { tvTierStep } from './platform/display.js';
import { parseMode } from './platform/mode.js';
import { getMapView } from './minimap.js';

const boxWindow = document.getElementById('box-window');

console.info(`Grand Larceny '97 build ${__BUILD__}`);

// --- UPDATES: look for a new release on focus and every 15 min. The new service worker announces
// itself with 'update-ready'; we acknowledge (so its 3s fallback reload stands down) and reload at a
// safe moment: title, paused / manual / map, dead, or a hidden tab. Mid-run we only show a pager notice ---
let updatePending = false;
const safeToReload = () => game.state !== 'play' || player.deadTimer > 0 || document.hidden;
function reloadIfReady() {
    if (updatePending && safeToReload()) location.reload();
}
if ('serviceWorker' in navigator) {
    const checkForUpdate = () =>
        navigator.serviceWorker
            .getRegistration()
            .then((reg) => reg?.update())
            .catch(() => {});
    document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') checkForUpdate();
        else reloadIfReady();
    });
    setInterval(checkForUpdate, 15 * 60 * 1000);
    navigator.serviceWorker.addEventListener('message', (e) => {
        if (e.data?.type !== 'update-ready') return;
        e.source?.postMessage({ type: 'update-ack' });
        if (updatePending) return;
        updatePending = true;
        if (safeToReload()) return reloadIfReady();
        showPager('NEW BUILD READY — PAUSE TO UPDATE');
    });
}

// --- AUTO QUALITY: step the render scale down if frames stay slow ---
function adaptQuality(raw, dt) {
    if (game.state !== 'play' || !(raw > 0) || raw > 100) return;
    game.frameEma += (raw - game.frameEma) * 0.05;
    const tier = tvTierStep(game, dt); // TV layouts: 1080p -> 720p ceiling, then a one-off "struggling" notice
    if (tier === 'down') handleResize();
    else if (tier === 'warn') showPager('THIS SCREEN IS STRUGGLING. TRY TV CAST MODE FROM THE PAUSE MENU');
    if (game.dprCap <= 1) return;
    game.slowTime = game.frameEma > 24 ? game.slowTime + dt : 0;
    if (game.slowTime > 3) {
        game.dprCap = game.dprCap > 1.5 ? 1.5 : 1;
        game.slowTime = 0;
        game.frameEma = 16;
        handleResize();
    }
}

// --- GAME LOOP ---
const stepper = createStepper();
function gameLoop(timestamp) {
    const raw = timestamp - game.lastFrameTime;
    const dt = Math.min(0.05, raw / 1000 || 0.016); // only for adaptQuality: the sim itself steps at a fixed 60 Hz
    game.lastFrameTime = timestamp;
    adaptQuality(raw, dt);
    pollInputs(dt); // gamepads: publishes state.pad for the sim and fires pad button actions / menu keys

    reloadIfReady();
    audio.setActive(game.state !== 'paused'); // paused / map / hidden tab: suspend every loop and the radio clock
    // A modal briefing freezes the simulation without pausing the audio graph: `game.state` stays 'play' so the
    // dialogue's voice blips and the dimmed live city keep running. `comms` barks never freeze anything.
    const modal = game.dialogue?.mode === 'modal';
    let alpha = 1; // render interpolation between the last two sim steps
    if (skip.requested && state.cutscene.active && !skip.running) skip.running = state.mission.step; // a confirmed cutscene skip
    if (skip.running) {
        // Skipping: run the scene's remaining ticks headless behind the black card (a few ms per frame), drop the sounds and
        // captions of ticks nobody watched, and deliver the hand-off tick as normal. The sim never knows.
        const done = fastForward({
            tick: (step) => {
                snapshotPrev();
                update(step);
            },
            drain,
            deliver: deliverToShell
        });
        if (done) {
            stepper.reset(); // no catch-up burst, no interpolation smear across the cut
            snapshotPrev();
        }
        alpha = 1;
    } else if (game.state !== 'paused' && !modal) {
        stepper.frame(raw / 1000, (step) => {
            snapshotPrev();
            update(step);
        });
        alpha = stepper.alpha;
        audio.updateWorld(); // engine, tires, sirens and radio follow the world
    } else stepper.reset();
    audio.duck(modal && game.state !== 'paused'); // engines/radio/sirens drop under the briefing, voices stay crisp
    drainToShell(); // sim events -> audio / HUD (also while paused, so menu-triggered events still flush)
    if (game.state === 'title') {
        // Attract mode: the camera drifts over Neon Bay behind the box window
        const t = timestamp * 0.001;
        const wr = boxWindow.getBoundingClientRect();
        game.attractWindow = { x: wr.left + wr.width / 2, y: wr.top + wr.height / 2 };
        camera.zoom = (view.w < 600 ? 0.36 : 0.46) * Math.max(view.fit, 0.85);
        // Figure-eight that starts over Central Park, then sweeps the grid and the coast
        camera.x =
            LANDMARKS.parkCenter.x + Math.sin(t * 0.05) * 1900 - (game.attractWindow.x - view.w / 2) / camera.zoom;
        camera.y = LANDMARKS.parkCenter.y + Math.sin(t * 0.1) * 700 - (game.attractWindow.y - view.h / 2) / camera.zoom;
    }
    syncCutsceneView(timestamp);
    if (!skip.running) {
        // (a fast-forward hides the world behind the black card, so the frame is not worth drawing)
        applyInterp(alpha, game.state !== 'title');
        try {
            pixi.renderPixi();
        } finally {
            restoreInterp();
        }
    }
    tickTelemetry(raw); // F3 overlay: no-op (one boolean test) while hidden
    requestAnimationFrame(gameLoop);
}

// --- BOOTSTRAP (module scripts run after the document is parsed) ---
let pixi = null; // the Pixi renderer (its own chunk, loaded at boot)
async function init() {
    watchTier();
    const tod = parseFloat(new URLSearchParams(location.search).get('tod'));
    const rain = parseFloat(new URLSearchParams(location.search).get('rain'));
    if (Number.isFinite(rain)) weather.override = rain; // ?rain=1 pins the rain strength
    if (Number.isFinite(tod)) worldClock.override = tod; // ?tod=22 pins the hour (screenshots, art checks)
    pad.relative = readSteerPreference();
    seedRandom();
    life.enabled = true; // the living city: ambient pedestrians come from the citizen table
    handleResize();
    try {
        pixi = await import('./render/pixi.js');
        await pixi.initPixi(document.getElementById('canvas-wrapper'), canvas);
    } catch (err) {
        console.error('Renderer failed to start', err);
        document.body.insertAdjacentHTML(
            'beforeend',
            '<p role="alert" style="position:fixed;inset:auto 0 0 0;padding:12px;background:#d23a2a;color:#fff;font:700 16px sans-serif;z-index:99">This game needs WebGL. Enable hardware acceleration or try another browser.</p>'
        );
        return;
    }
    await Promise.all([bakeFoliage(), bakeVehicles()]);
    buildCity();
    populateWorld();
    plantFoliage();
    setupEvents();
    let storage = null;
    try {
        storage = localStorage;
    } catch {
        // storage blocked: Cast mode then only lasts the session
    }
    const mode = parseMode({ search: location.search, hash: location.hash, ua: navigator.userAgent, storage });
    game.tv = mode.tv;
    setCastMode(mode.cast); // after setupEvents: it owns the DPR cap
    handleResize();
    initCutsceneView();
    updateHUD();
    document.getElementById('btn-start-game').focus({ preventScroll: true });
    game.lastFrameTime = performance.now();
    requestAnimationFrame(gameLoop);
}

init();

// Dev-only console hook for poking at the world (stripped from production builds)
if (import.meta.env.DEV) {
    window.__gl = {
        getMapView,
        city,
        river,
        stunts,
        state,
        LANDMARKS,
        audio,
        heat,
        lawforce,
        emergency,
        missions,
        hud: { showPager, showRadio, onDistrict, showBigBanner }, // layout e2e drives the real transient HUD states
        // Scripted poking for playtests
        setWanted(n) {
            state.player.wanted = n;
            state.player.unseenTimer = 0;
            updateHUD();
        },
        popTires: (n = 2) => state.player.inCar && lawforce.popTires(state.player.inCar, n),
        roadblock: () => lawforce.spawnRoadblock(true),
        // Registers a fixture mission file (raw JSON, e.g. a cutscene under test) so `__gl.missions.startMission(id)` can run it
        async registerMission(file) {
            const [{ buildCampaign }, registry, npcs, flags, factions] = await Promise.all([
                import('./sim/missions/load.js'),
                import('./sim/missions/registry.js'),
                import('./data/npcs.json'),
                import('./data/flags.json'),
                import('./data/factions.json')
            ]);
            const c = buildCampaign({
                npcs: npcs.default,
                flags: flags.default,
                factions: factions.default,
                missions: { [file.id]: file }
            });
            for (const m of c.missions) {
                const i = registry.MISSIONS.findIndex((x) => x.id === m.id);
                if (i >= 0) registry.MISSIONS.splice(i, 1);
                registry.MISSIONS.push(m);
                registry.MISSION_BY_ID.set(m.id, m);
            }
            for (const d of c.dialogues) {
                registry.DIALOGUES.push(d);
                registry.DIALOGUE_BY_ID.set(d.id, d);
            }
            return c.missions.map((m) => m.id);
        },
        wreckNear() {
            const { cars, player } = state;
            const c = cars
                .filter((o) => o.hp > 0 && o !== player.inCar && o.typeKey !== 'tank')
                .sort(
                    (a, b) => Math.hypot(a.x - player.x, a.y - player.y) - Math.hypot(b.x - player.x, b.y - player.y)
                )[0];
            if (c) combat.destroyCar(c, false);
            return c?.typeKey;
        },
        killPeds(n = 2) {
            const { peds, player } = state;
            peds.filter((p) => p.role === 'civilian' && p.hp > 0)
                .sort((a, b) => Math.hypot(a.x - player.x, a.y - player.y) - Math.hypot(b.x - player.x, b.y - player.y))
                .slice(0, n)
                .forEach((p) => combat.damagePed(p, 999, false));
        }
    };
}
