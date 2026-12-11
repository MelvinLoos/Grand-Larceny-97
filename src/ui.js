import { audio } from './audio.js';
import { triggerContextAction } from './interiors-update.js';
import { CIVIL_STATIONS, FOOT_RUN_ZOOM, MIN_SPAN_FOOT_RUN, WEAPONS, WIDX } from './config.js';
import { populateWorld } from './entities.js';
import { hideRadio, showBigBanner, showPager, showRadio, updateClock, updateHUD } from './hud.js';
import { spawnFloatingText } from './feedback.js';
import { HAZARD } from './palette.js';
import { canvas } from './canvas.js';
import { simClock } from './sim/clock.js';
import { game, keys, mouse, pad, player, view, camera, cutscene } from './state.js';
import { cutsceneKey, skip } from './cutscene-skip.js';
import { dialogueKey, initDialogue, isDialogueOpen } from './dialogue/index.js';
import { clearStory, loadStory } from './dialogue/persist.js';
import {
    closeCityMap,
    mapKeyDown,
    mapKeyUp,
    openCityMap,
    resizeCityMap,
    setupCityMap,
    stepCityMapZoom
} from './minimap.js';
import { toggleTelemetry } from './telemetry.js';
import { footZoomTarget } from './camera-zoom.js';
import { beginRun, loadRecords, persist, refreshSurfaces } from './records.js';
import { clearStick, setupTouch, syncTouchMode } from './touch.js';
import { setupCastPad, setGhostOpacity } from './cast/pedals.js';
import {
    applyDisplayMode,
    castSteerTau,
    pauseCastSession,
    resolveDpr,
    setCast,
    startCastSession
} from './platform/display.js';
import { getGhost, nextGhost, setGhost } from './platform/settings.js';
import { applyTier } from './platform/tier.js';
import { setSteerRelative, setSteerSmoothing } from './input/sources.js';
import { closeTvMenu, isTvMenuOpen, setupPairingUI } from './net/pairing-ui.js';
import { installRemoteKeys } from './input/remote-keys.js';
import { installSpatialNav } from './input/spatial-nav.js';

const manualEl = document.getElementById('manual');
const MANUAL_TABS = {
    game: { tab: 'tab-game', pane: 'pane-game' },
    guide: { tab: 'tab-guide', pane: 'pane-guide' }
};

// GAME is the default tab every time the menu opens: stats + actions need zero scrolling on any viewport.
function setManualTab(name) {
    const on = MANUAL_TABS[name] ? name : 'game';
    for (const [key, ids] of Object.entries(MANUAL_TABS)) {
        const tab = document.getElementById(ids.tab);
        const pane = document.getElementById(ids.pane);
        const active = key === on;
        if (tab) {
            tab.classList.toggle('is-on', active);
            tab.setAttribute('aria-selected', String(active));
            tab.tabIndex = active ? 0 : -1;
        }
        if (pane) pane.hidden = !active;
    }
}

// --- RESIZING & EVENT BINDINGS ---
export function handleResize() {
    const wrapper = document.getElementById('canvas-wrapper');
    view.w = wrapper.clientWidth;
    view.h = wrapper.clientHeight;
    view.dpr = resolveDpr(window.devicePixelRatio, game, view.w, view.h);
    // Phones see a wider slice of the street
    view.fit = Math.min(1, Math.max(0.7, Math.min(view.w, view.h) / 720));
    // Camera scale: phones see at least MIN_SPAN_FOOT_RUN world px along the short axis while running (drives leadK and
    // the drive branch), while the idle/run/indoor targets themselves live in camera-zoom.js.
    view.short = Math.min(view.w, view.h);
    view.scale = Math.min(1, view.short / (MIN_SPAN_FOOT_RUN * FOOT_RUN_ZOOM));
    // Cast: the phone screen is already close to the player's eyes, so scale the HUD with the frame, not a fixed TV factor
    if (game.cast) document.body.style.setProperty('--hud-k', Math.min(1.35, Math.max(1, view.h / 360)).toFixed(2));
    else document.body.style.removeProperty('--hud-k');
    applyTier();
    measureHud();
    if (game.mapOpen) resizeCityMap(); // keep the fullscreen map's camera clamped to the new viewport
}

// Frames the player in the strip the top HUD leaves clear (touch layouts only) and publishes to CSS the action keys'
// height (--actions-h) and how far down the resting top slots reach (--top-clear, used by the job banner).
export function measureHud() {
    const st = document.querySelector('.st-status');
    const hud = document.getElementById('hud');
    if (!st || !hud) return;
    const top = hud.getBoundingClientRect().top;
    let clear = 0;
    for (const s of hud.querySelectorAll(
        '.hud-slot[data-slot="tl"], .hud-slot[data-slot="tr"], .hud-slot[data-slot="rd"]'
    ))
        clear = Math.max(clear, s.getBoundingClientRect().bottom - top);
    hud.style.setProperty('--top-clear', Math.round(clear) + 'px');
    hud.style.setProperty(
        '--actions-h',
        (document.querySelector('#touch-controls .actions')?.offsetHeight || 0) + 'px'
    );
    if (!document.body.classList.contains('touch-ui')) {
        view.insetTop = view.shiftY = 0;
        return;
    }
    view.insetTop = st.getBoundingClientRect().bottom - top;
    const portrait = view.h > view.w;
    const pad = portrait ? (document.querySelector('#touch-controls .actions')?.offsetHeight || 0) * 0.5 : 0;
    view.shiftY = Math.max(-0.1 * view.h, Math.min(0.1 * view.h, (view.insetTop - pad) / 2));
}

// Cycle the eight-slot bar through weapons you can actually fire (ammo > 0, or fists). In a regular car the bar becomes a
// pistol <-> uzi toggle, which is exactly what a drive-by can use.
export function cycleWeapon(nextIdx = null, dir = 1) {
    if (cutscene.lock) return;
    audio.init();
    const car = player.inCar;
    if (nextIdx !== null) {
        if (nextIdx === WIDX.fist || player.ammo[nextIdx] > 0) player.weaponIdx = nextIdx;
        updateHUD();
        return;
    }
    if (car && !car.spec.isTank && !car.spec.turret) {
        const p = player.ammo[WIDX.pistol] > 0;
        const u = player.ammo[WIDX.uzi] > 0;
        if (p && u) player.weaponIdx = player.weaponIdx === WIDX.uzi ? WIDX.pistol : WIDX.uzi;
        else if (p) player.weaponIdx = WIDX.pistol;
        else if (u) player.weaponIdx = WIDX.uzi;
        updateHUD();
        return;
    }
    const n = WEAPONS.length;
    const step = dir < 0 ? -1 : 1;
    for (let k = 1; k <= n; k++) {
        const cand = (((player.weaponIdx + step * k) % n) + n) % n;
        if (cand === WIDX.fist || player.ammo[cand] > 0) {
            player.weaponIdx = cand;
            break;
        }
    }
    updateHUD();
}

// R: next station in a civilian car; cop cars and the tank only flip their own channel on and off
export function cycleRadio() {
    if (cutscene.lock) return;
    const car = player.inCar;
    if (!car) return;
    const own = car.spec.isTank ? 'army' : 'nbpd';
    const list = car.spec.isPolice || car.spec.isTank ? [own, 'off'] : CIVIL_STATIONS;
    car.radioStation = list[(list.indexOf(car.radioStation) + 1) % list.length];
    audio.tuneTo(car.radioStation);
    showRadio(car.radioStation);
}

// L / hold HORN: kill the headlamps at night. Crisp click + floating text; the light table and heat both read the flag.
export function toggleHeadlights() {
    if (cutscene.lock) return false;
    const car = player.inCar;
    if (!car) return false;
    car.headlightsOff = !car.headlightsOff;
    audio.click();
    spawnFloatingText(
        car.headlightsOff ? 'LIGHTS OFF' : 'LIGHTS ON',
        car.x,
        car.y - 34,
        car.headlightsOff ? '#8fa3b8' : '#ffe9a0'
    );
    updateClock();
    return true;
}

// H / controller L3: honk (cop and emergency cars also toggle the siren)
export function hornTap() {
    if (cutscene.lock) return;
    const car = player.inCar;
    if (!car) return;
    if (car.spec.isPolice || car.spec.isEmergency) car.sirenOn = !car.sirenOn;
    car.hornAt = simClock.now; // a horn snaps nearby distracted walkers awake (PR 15)
    audio.horn(car);
}

// TV Cast mode (phone mirrored to a TV). `persist`: the player chose it (the URL / stored value already decided at boot).
export function setCastMode(on, persist = false) {
    applyDisplayMode(game, { cast: on, tv: game.tv });
    applyTier();
    if (persist) setCast(on);
    if (on) {
        setupCastPad();
        setGhostOpacity(getGhost());
    }
    setSteerSmoothing(on ? castSteerTau() : 0);
    if (!on) pauseCastSession();
    handleResize();
    refreshTvButtons();
}

// Labels for the pause-menu TV controls (Cast mode, steering model, ghost UI)
function refreshTvButtons() {
    const set = (id, text, pressed) => {
        const b = document.getElementById(id);
        if (!b) return;
        b.querySelector('span').textContent = text;
        if (pressed !== undefined) b.setAttribute('aria-pressed', String(pressed));
    };
    set('btn-cast', `TV Cast mode: ${game.cast ? 'on' : 'off'}`, game.cast);
    set('btn-steer', `Steering: ${pad.relative ? 'relative' : 'point-to-go'}`);
    const g = getGhost();
    set('btn-ghost', `Ghost UI: ${g === 0 ? 'hidden' : Math.round(g * 100) + '%'}`);
    const ghost = document.getElementById('btn-ghost');
    if (ghost) ghost.hidden = !game.cast;
}

export function clearInputs() {
    for (const k in keys) keys[k] = false;
    mouse.down = false;
    clearStick();
}

export function startGame() {
    if (game.state !== 'title') return;
    audio.init();
    if (
        window.matchMedia('(pointer: coarse)').matches &&
        document.fullscreenEnabled &&
        !document.fullscreenElement &&
        !window.matchMedia('(display-mode: standalone), (display-mode: fullscreen)').matches
    ) {
        // No orientation lock: portrait is fully playable; the one-time rotate chip suggests landscape
        document.documentElement.requestFullscreen({ navigationUI: 'hide' }).catch(() => {});
    }
    if (game.cast) startCastSession(); // fullscreen + landscape + wake lock (best effort)
    game.state = 'play';
    player.currentDistrict = -1;
    game.districtCooldown = 0;
    // The title attract mode drives the camera far out; snap back to the close idle framing for the first step.
    camera.zoom = camera.targetZoom = footZoomTarget(view.short, 0, false);
    camera.zoomHold = 0;
    camera.footSpeed = 0;
    camera.prevInCar = false;
    camera.footX = player.x;
    camera.footY = player.y;
    beginRun(); // measure this run against the stored high score
    const box = document.getElementById('box');
    box.classList.add('opening');
    setTimeout(() => {
        box.hidden = true;
        document.getElementById('hud').classList.add('on');
        updateHUD();
        showPager('PAYPHONES ARE RINGING. FOLLOW THE CYAN ARROW TO A PHONE BOOTH!');
        setTimeout(showRotateHint, 7000);
    }, 720);
}

// Once per device: portrait phones are playable but landscape shows far more street
const ROTATE_HINT_KEY = 'gl97-rotate-hint';
function showRotateHint() {
    const el = document.getElementById('rotate-hint');
    if (game.state !== 'play' || !game.touchMode || window.innerHeight <= window.innerWidth) return;
    try {
        if (localStorage.getItem(ROTATE_HINT_KEY)) return;
        localStorage.setItem(ROTATE_HINT_KEY, '1');
    } catch {
        // storage blocked: still show it this session
    }
    el.hidden = false;
    setTimeout(() => (el.hidden = true), 9000);
}

export function openManual() {
    if (game.state === 'paused') return;
    game.manualFrom = game.state;
    if (game.state === 'play') game.state = 'paused';
    if (game.cast) pauseCastSession();
    clearInputs();
    document.getElementById('resume-lbl').textContent =
        game.manualFrom === 'title' ? 'Back to the box' : 'Back to the streets';
    document.getElementById('btn-restart').hidden = game.manualFrom === 'title';
    const pair = document.getElementById('btn-pair');
    if (pair) pair.hidden = game.manualFrom === 'title'; // the title has its own TV & Controllers button
    const openMap = document.getElementById('btn-open-map');
    if (openMap) openMap.hidden = game.manualFrom === 'title'; // the map needs a live run
    document.getElementById('manual-card')?.classList.remove('show-keys');
    setManualTab('game'); // always land on the zero-scroll GAME tab
    manualEl.hidden = false;
    refreshSurfaces(); // current SCORE / CASH + persisted records in the pause menu
    document.getElementById('btn-resume').focus();
}

export function closeManual() {
    manualEl.hidden = true;
    if (game.cast && game.manualFrom === 'play') startCastSession();
    if (game.manualFrom === 'play') {
        game.state = 'play';
        game.lastFrameTime = performance.now();
    } else {
        document.getElementById('btn-start-game').focus();
    }
}

export function toggleSound() {
    const on = audio.toggle();
    // the standalone HUD sound button is gone (N still mutes; the manual's button remains)
    const hudBtn = document.getElementById('btn-sound');
    if (hudBtn) {
        hudBtn.setAttribute('aria-pressed', on);
        hudBtn.querySelector('use').setAttribute('href', on ? '#i-sound' : '#i-mute');
    }
    const mBtn = document.getElementById('btn-sound-manual');
    mBtn.setAttribute('aria-pressed', on);
    mBtn.querySelector('use').setAttribute('href', on ? '#i-sound' : '#i-mute');
    mBtn.querySelector('span').textContent = on ? 'Sound: on' : 'Sound: off';
}

export function setupEvents() {
    // 3x phones gain nothing from a 3x canvas of chunky pixels: start at 1.5x (adaptQuality can still step down to 1x)
    if (window.matchMedia('(any-pointer: coarse)').matches) game.dprCap = 1.5;
    window.addEventListener('resize', handleResize);
    // Switching between desktop and phone (devtools device mode, docking a tablet) changes the pointer type, which the DPR
    // cap, touch layout, lightmap and page-cache sizes are all chosen from at load. On the title screen reload once the
    // change settles. Mid-run a reload would throw the run away (an HDMI / Cast attach or a docked tablet can flip the
    // media query), so there the touch overlay and DPR cap are re-evaluated in place.
    let reloadTimer = 0;
    const onPointerMedia = () => {
        clearTimeout(reloadTimer);
        if (game.state !== 'title') {
            if (window.matchMedia('(any-pointer: coarse)').matches) game.dprCap = Math.min(game.dprCap, 1.5);
            syncTouchMode();
            handleResize();
            return;
        }
        reloadTimer = setTimeout(() => location.reload(), 250);
    };
    window.matchMedia('(any-pointer: coarse)').addEventListener('change', onPointerMedia);
    installRemoteKeys(() => game.state);
    installSpatialNav(() => game, isDialogueOpen);
    const ro = new ResizeObserver(measureHud);
    ro.observe(document.querySelector('.st-status'));
    ro.observe(document.querySelector('#touch-controls .actions'));

    window.addEventListener('keydown', (e) => {
        audio.init();
        // F3: dev telemetry overlay. Handled before every early-return below so it works while playing,
        // paused, on the city map and in the title screen alike. preventDefault: Firefox binds F3 to Find.
        if (e.code === 'F3') {
            e.preventDefault();
            if (!e.repeat) toggleTelemetry();
            return;
        }
        if (e.code === 'KeyN') {
            if (!e.repeat) toggleSound();
            return;
        }
        // A modal briefing owns the keyboard: movement, fire, weapon and context keys all belong to it until it ends.
        if (isDialogueOpen()) {
            if (dialogueKey(e) && !isDialogueOpen()) clearInputs();
            return;
        }
        if (isTvMenuOpen()) {
            // The pairing dialog is above the title and the pause menu: Back closes it, everything else is plain focus + OK
            if (e.code === 'Escape') {
                e.preventDefault();
                closeTvMenu();
            }
            return;
        }
        if (!manualEl.hidden) {
            if (e.code === 'Escape' || e.code === 'KeyP') {
                e.preventDefault();
                closeManual();
            }
            return;
        }
        if (game.mapOpen) {
            if (e.code === 'Equal' || e.code === 'NumpadAdd') {
                e.preventDefault();
                stepCityMapZoom(1);
            } else if (e.code === 'Minus' || e.code === 'NumpadSubtract') {
                e.preventDefault();
                stepCityMapZoom(-1);
            } else if (e.code === 'Escape' || e.code === 'KeyM' || e.code === 'KeyP') {
                e.preventDefault();
                closeCityMap();
            } else if (mapKeyDown(e.code)) e.preventDefault();
            return;
        }
        if (game.state === 'title') {
            // Enter / Space on a focused menu button (Read the manual, TV & controllers) is that button's own click
            const onOtherButton = e.target instanceof HTMLElement && e.target.closest('button:not(#btn-start-game)');
            if ((e.code === 'Enter' || e.code === 'Space') && !e.repeat && !onOtherButton) {
                e.preventDefault();
                startGame();
            }
            return;
        }
        if (cutscene.active) {
            // A cutscene owns the keyboard: Space / Esc / Enter skip (press twice), P still pauses, movement keys are remembered
            // (so a key held through the hand-off steers on the very next tick) but every discrete action is refused.
            if (skip.running) return; // a fast-forward is already under way
            if (e.code === 'Space' || e.code === 'Escape' || e.code === 'Enter') {
                e.preventDefault();
                if (!e.repeat) cutsceneKey();
                return;
            }
            if (e.code === 'KeyP') {
                e.preventDefault();
                openManual();
                return;
            }
            if (e.code === 'KeyM') return;
            keys[e.code] = true;
            if (e.code.startsWith('Arrow')) e.preventDefault();
            return;
        }
        if (e.code === 'KeyM') {
            e.preventDefault();
            clearInputs();
            openCityMap();
            return;
        }
        if (e.code === 'Escape' || e.code === 'KeyP') {
            e.preventDefault();
            openManual();
            return;
        }
        keys[e.code] = true;

        if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Space'].includes(e.code)) {
            e.preventDefault();
        }

        if (!e.repeat) {
            if (e.code === 'Enter' || e.code === 'KeyF' || e.code === 'KeyE') {
                triggerContextAction();
            } else if (e.code === 'KeyQ') {
                cycleWeapon();
            } else if (e.code === 'Digit1') cycleWeapon(WIDX.fist);
            else if (e.code === 'Digit2') cycleWeapon(WIDX.pistol);
            else if (e.code === 'Digit3') cycleWeapon(WIDX.shotgun);
            else if (e.code === 'Digit4') cycleWeapon(WIDX.uzi);
            else if (e.code === 'Digit5') cycleWeapon(WIDX.molotov);
            else if (e.code === 'Digit6') cycleWeapon(WIDX.grenade);
            else if (e.code === 'Digit7') cycleWeapon(WIDX.flame);
            else if (e.code === 'Digit8') cycleWeapon(WIDX.rocket);
            else if (e.code === 'KeyR' && player.inCar) cycleRadio();
            else if (e.code === 'KeyH' && player.inCar) hornTap();
            else if (e.code === 'KeyL' && player.inCar) toggleHeadlights();
        }
    });

    window.addEventListener('keyup', (e) => {
        keys[e.code] = false;
        mapKeyUp(e.code);
    });

    canvas.addEventListener('mousemove', (e) => {
        const rect = canvas.getBoundingClientRect();
        mouse.x = e.clientX - rect.left;
        mouse.y = e.clientY - rect.top;
        mouse.movedAt = simClock.now;
    });

    canvas.addEventListener('mousedown', (e) => {
        if (e.button === 0) {
            audio.init();
            const rect = canvas.getBoundingClientRect();
            mouse.x = e.clientX - rect.left;
            mouse.y = e.clientY - rect.top;
            mouse.down = true;
            mouse.movedAt = simClock.now;
        }
    });

    // Desktop mouse wheel cycles the weapon bar (down = next slot), never while the map or the menu is open.
    canvas.addEventListener(
        'wheel',
        (e) => {
            if (game.state !== 'play' || game.mapOpen || !manualEl.hidden) return;
            if (!e.deltaY) return;
            cycleWeapon(null, e.deltaY > 0 ? 1 : -1);
        },
        { passive: true }
    );

    window.addEventListener('mouseup', () => {
        mouse.down = false;
    });

    document.getElementById('radio').addEventListener('click', cycleRadio); // tap the readout on touch
    document.getElementById('btn-weapon').addEventListener('click', () => cycleWeapon());
    document.getElementById('btn-sound-manual').addEventListener('click', toggleSound);
    document.getElementById('btn-cast')?.addEventListener('click', () => {
        const on = !game.cast;
        setCastMode(on, true);
        if (on) startCastSession(); // this tap is the user gesture fullscreen / landscape / wake lock need
    });
    document.getElementById('btn-steer')?.addEventListener('click', () => {
        setSteerRelative(!pad.relative);
        refreshTvButtons();
    });
    document.getElementById('btn-ghost')?.addEventListener('click', () => {
        const v = nextGhost(getGhost());
        setGhost(v);
        setGhostOpacity(v);
        refreshTvButtons();
    });
    document.getElementById('btn-help').addEventListener('click', openManual);
    document.getElementById('radar').addEventListener('click', () => {
        clearInputs();
        openCityMap();
    });
    document.getElementById('btn-map-x').addEventListener('click', closeCityMap);
    setupCityMap(); // fullscreen map: pan / pinch / wheel / floating legend / resize
    document.getElementById('btn-open-map')?.addEventListener('click', () => {
        closeManual(); // resume first, so the map treats this as a play-state pause and closing resumes play
        openCityMap();
    });
    document.getElementById('btn-rotate-x').addEventListener('click', () => {
        document.getElementById('rotate-hint').hidden = true;
    });
    document.getElementById('btn-open-manual').addEventListener('click', openManual);
    document.getElementById('btn-resume').addEventListener('click', closeManual);
    document.getElementById('btn-resume-x')?.addEventListener('click', closeManual);
    document.getElementById('tab-game')?.addEventListener('click', () => setManualTab('game'));
    document.getElementById('tab-guide')?.addEventListener('click', () => setManualTab('guide'));
    // Hybrid touch laptops: the GUIDE tab can still reveal the keyboard table.
    document.getElementById('btn-show-keys')?.addEventListener('click', () => {
        document.getElementById('manual-card')?.classList.toggle('show-keys');
    });
    document.getElementById('btn-start-game').addEventListener('click', startGame);
    setupPairingUI({
        startOrResume: () => (game.state === 'title' ? startGame() : !manualEl.hidden && closeManual()),
        setCast: (on) => setCastMode(on, true)
    });
    document.getElementById('btn-restart').addEventListener('click', () => {
        audio.init();
        clearStory(); // a New Run wipes flags/completed/seen dialogue, and populateWorld resets the runner
        populateWorld(); // resets score, cash, multiplier and comboTimer to a fresh run
        beginRun();
        hideRadio();
        game.lastWantedLevel = -1;
        closeManual();
        updateHUD();
        refreshSurfaces();
        showBigBanner('CITY RESET', 'WELCOME BACK TO 1997!', HAZARD);
    });
    document.addEventListener('visibilitychange', () => {
        if (document.hidden && game.state === 'play') openManual();
    });
    if (window.matchMedia('(pointer: coarse)').matches)
        document.getElementById('start-hint').textContent = 'TAP TO PLAY';

    loadRecords();
    refreshSurfaces();
    loadStory(); // persisted flags / completed missions / seen briefings (shell owns localStorage)
    initDialogue(); // frame pointer handlers (mouse / touch)
    window.addEventListener('pagehide', persist); // last-chance persistence if the tab is closed mid-run
    setupTouch();
    handleResize(); // DPR cap and touch-ui layout are known now
}
