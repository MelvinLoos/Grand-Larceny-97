import { audio } from '../audio.js';
import { hasWebRTC } from '../platform/caps.js';
import { normalizeRoomCode } from '../platform/mode.js';
import { castInstructions, startCastSession } from '../platform/display.js';
import { game } from '../state.js';

// The "TV & Controllers" dialog (#tv-menu): pick TV host / phone controller / Cast, show the pairing QR + room code, and
// surface the auto-fallback to Cast Mode. Everything is a plain focusable button, so the TV remote (arrows + OK + Back)
// drives it through input/spatial-nav.js with no pointer.

const $ = (id) => document.getElementById(id);
const VIEWS = ['menu', 'host', 'pad', 'cast'];
let opener = null;
let hosting = null;

async function qrSvg(text) {
    const { renderSVG } = await import('uqr');
    return renderSVG(text, { ecc: 'M', border: 2, blackColor: '#14130f', whiteColor: '#fbf8ef' });
}

function show(view) {
    for (const v of VIEWS) $(`tv-v-${v}`).hidden = v !== view;
    const first = $(`tv-v-${view}`).querySelector('button, input');
    first?.focus({ preventScroll: true });
}

export const isTvMenuOpen = () => !$('tv-menu').hidden;

export function openTvMenu(from = null) {
    opener = from ?? document.activeElement;
    $('tv-menu').hidden = false;
    $('tv-cast').querySelector('span').textContent = game.cast
        ? 'Cast mode is ON. Select for the mirroring steps or to turn it off.'
        : 'Mirror this phone to a TV. Touch zones fade out.';
    show('menu');
}

export function closeTvMenu() {
    if ($('tv-menu').hidden) return;
    $('tv-menu').hidden = true;
    opener?.focus?.({ preventScroll: true });
}

const STATUS_TEXT = {
    starting: 'Starting…',
    waiting: 'Waiting for your phone…',
    connected: 'Phone connected',
    lost: 'Phone went quiet. Wake it up and it will reconnect on its own.',
    failed: 'Could not reach the signalling relays. Check this device’s internet connection.',
    timeout: 'Still waiting…'
};

async function showHost() {
    audio.init(); // the OK press on the remote doubles as the Web Audio unlock
    show('host');
    const fallback = $('tv-fallback');
    fallback.hidden = true;
    $('tv-start').disabled = true;
    const showCast = async (why) => {
        fallback.hidden = false;
        $('tv-fallback-text').textContent = why;
        $('tv-qr2').innerHTML = await qrSvg(hosting?.castUrl ?? `${location.origin}${location.pathname}?cast=1`);
    };
    if (!hasWebRTC()) {
        $('tv-code').textContent = 'N/A';
        $('tv-qr').innerHTML = '';
        $('tv-status').textContent = 'This TV browser has no WebRTC.';
        await showCast('Scan to play on your phone in Cast Mode instead.');
        return;
    }
    try {
        const { startHosting } = await import('./host.js');
        hosting = await startHosting(({ state, active }) => {
            const live = state === 'connected' ? (active ? ' · input OK' : ' · move the stick to test') : '';
            $('tv-status').textContent = (STATUS_TEXT[state] ?? '') + live;
            $('tv-start').disabled = state !== 'connected';
            if (state === 'connected') $('tv-start').focus({ preventScroll: true });
            if (state === 'timeout' || state === 'failed')
                showCast('Trouble connecting? Scan to play on your phone in Cast Mode instead.');
        });
        $('tv-code').textContent = hosting.code;
        $('tv-qr').innerHTML = await qrSvg(hosting.url);
    } catch {
        $('tv-status').textContent = STATUS_TEXT.failed;
        await showCast('Scan to play on your phone in Cast Mode instead.');
    }
}

// Cast Mode: switch the layout, start fullscreen + landscape + wake lock while the tap is still a user gesture, then say
// what only the OS can do (start the mirroring)
function showCast(setCast, turnOn) {
    if (turnOn) {
        setCast(true);
        startCastSession();
    }
    const { steps } = castInstructions(navigator.userAgent);
    $('tv-cast-steps').textContent = steps;
    $('tv-cast-state').textContent = 'Cast mode is on: 16:9 frame, big HUD, ghost touch zones.';
    show('cast');
}

export function setupPairingUI({ startOrResume, setCast }) {
    $('btn-tv')?.addEventListener('click', (e) => openTvMenu(e.currentTarget));
    $('btn-pair')?.addEventListener('click', (e) => openTvMenu(e.currentTarget));
    $('tv-close').addEventListener('click', closeTvMenu);
    $('tv-host').addEventListener('click', showHost);
    $('tv-cast').addEventListener('click', () => showCast(setCast, !game.cast));
    $('tv-cast-done').addEventListener('click', closeTvMenu);
    $('tv-cast-off').addEventListener('click', () => {
        setCast(false);
        closeTvMenu();
    });
    $('tv-pad').addEventListener('click', () => show('pad'));
    for (const id of ['tv-back-host', 'tv-back-pad', 'tv-back-cast'])
        $(id).addEventListener('click', () => show('menu'));
    $('tv-start').addEventListener('click', () => {
        closeTvMenu();
        startOrResume();
    });
    $('tv-solo').addEventListener('click', () => {
        hosting?.stop();
        hosting = null;
        closeTvMenu();
        startOrResume();
    });
    const input = $('tv-code-input');
    const go = () => {
        const code = normalizeRoomCode(input.value);
        const err = $('tv-pad-err');
        err.hidden = !!code;
        if (!code) {
            err.textContent = 'Codes are 4 characters, letters and digits (no 0, O, 1 or I).';
            return;
        }
        location.href = `${location.pathname}?pad=${code}`;
    };
    $('tv-pad-go').addEventListener('click', go);
    input.addEventListener('keydown', (e) => e.code === 'Enter' && go());
    input.addEventListener('input', () => (input.value = input.value.toUpperCase().replace(/[^A-Z0-9]/g, '')));
}
