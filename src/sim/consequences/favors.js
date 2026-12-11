import { LANDMARKS } from '../../city.js';
import { TILE } from '../../config.js';
import { addCar, createCar } from '../../entities.js';
import { showBigBanner, showPager, spawnFloatingText, updateHUD } from '../../feedback.js';
import { heat, cars, player, story } from '../../state.js';
import { RIVER } from '../../river.js';
import { setWanted } from '../../heat.js';
import { forceBridge } from '../barge.js';
import { simClock } from '../clock.js';
import { defs } from './data.js';
import { activeApbs, boroughAtPoint, clearApb, currentWorld } from './world.js';

// --- PAYPHONE FAVORS (the Rolodex) ---
// favors.json: tactical favors a contact does over the phone once the story unlocks them. `useFavor` is the only thing that
// spends money, starts a cooldown and acts; it checks everything again, so a stale menu can never cheat. Cooldowns live in
// story.favorCooldowns as simClock stamps (saved as time left, see story.js). Nothing here draws from simRand.

/** @param {string} spotId payphone spot id, e.g. payphone:midtown */
export function favorsAtPhone(spotId) {
    const cur = currentWorld();
    const out = [];
    for (const id of cur.favors.unlocked) {
        const f = defs.favors.favors[id];
        if (f.phones && !f.phones.includes(spotId)) continue;
        out.push({ id, favor: f, ...favorStatus(id, f) });
    }
    return out;
}

export function favorStatus(/** @type {string} */ id, /** @type {any} */ f) {
    const left = (story.favorCooldowns[id] ?? 0) - simClock.now;
    if (left > 0) return { ready: false, reason: `COOLING DOWN ${Math.ceil(left)}s` };
    if (player.cash < f.cost) return { ready: false, reason: `NEED $${f.cost.toLocaleString('en-US')}` };
    return { ready: true, reason: '' };
}

export const bridgeRow = (/** @type {string|undefined} */ id) => {
    if (id && id !== 'nearest') return Number(id.split(':')[1]);
    let best = RIVER.bridges[0];
    for (const r of RIVER.bridges)
        if (Math.abs((r + 0.5) * TILE - player.y) < Math.abs((best + 0.5) * TILE - player.y)) best = r;
    return best;
};

function dropCleanCar(/** @type {any} */ a) {
    const lots = LANDMARKS.parkingLots.filter((l) => !a.lot || a.lot === 'nearest' || `lot:${l.id}` === a.lot);
    lots.sort((p, q) => dist(p) - dist(q));
    for (const lot of lots) {
        for (const s of lot.stalls) {
            if (cars.some((c) => Math.hypot(c.x - s.x, c.y - s.y) < 60)) continue;
            const c = createCar(a.model, s.x, s.y, s.angle, 'parked');
            c.clean = true; // untraceable: APB sightings and checkpoint scans ignore it
            addCar(c);
            return lot.id;
        }
    }
    return null;
}
const dist = (/** @type {any} */ lot) =>
    Math.hypot((lot.world.x0 + lot.world.x1) / 2 - player.x, (lot.world.y0 + lot.world.y1) / 2 - player.y);

/**
 * Use a favor. Returns true when it ran. A refusal explains itself on the pager and costs nothing.
 * @param {string} id
 */
export function useFavor(id) {
    const f = defs.favors.favors[id];
    const cur = currentWorld();
    if (!f || !cur.favors.unlocked.includes(id)) return refuse("THEY WON'T DO THAT FOR YOU NOW.");
    const st = favorStatus(id, f);
    if (!st.ready) return refuse(`${f.title.toUpperCase()}: ${st.reason}`);
    const a = f.action;
    let note;
    switch (a.type) {
        case 'lift_bridge': {
            const row = bridgeRow(a.bridge);
            if (!forceBridge(row, a.durationSec))
                return refuse("THE BRIDGE CREW CAN'T RAISE IT RIGHT NOW. TRY AGAIN IN A MINUTE.");
            note = `BRIDGE AT y=${row} GOING UP FOR ${a.durationSec}s`;
            break;
        }
        case 'drop_clean_car': {
            const lot = dropCleanCar(a);
            if (!lot) return refuse('NO FREE SPACE FOR A CAR. TRY ANOTHER NEIGHBOURHOOD.');
            note = `CLEAN ${a.model.toUpperCase()} WAITING AT ${lot.toUpperCase()}`;
            break;
        }
        case 'clear_apb':
            if (!(a.model ? activeApbs().includes(a.model) : activeApbs().length))
                return refuse('NOTHING TO CLEAR: NO APB IS OUT.');
            clearApb(a.model);
            note = 'APB CLEARED';
            break;
        case 'bribe_dispatch': {
            const borough = a.borough ?? 'all';
            heat.freeze = { until: simClock.now + (a.freezeSec ?? 60), borough };
            if (a.dropStars) setWanted(Math.max(0, Math.floor(player.wanted) - a.dropStars));
            note = `DISPATCH LOOKING THE OTHER WAY${borough === 'all' ? '' : ` IN ${borough.toUpperCase()}`}`;
            break;
        }
        default:
            return false;
    }
    player.cash -= f.cost;
    story.favorCooldowns[id] = simClock.now + f.cooldownSec;
    story.dirty = true;
    if (f.cost) spawnFloatingText(`-$${f.cost.toLocaleString('en-US')}`, player.x, player.y - 40, '#ffd400');
    showBigBanner('FAVOR CALLED IN', note, '#7fb2f0');
    updateHUD();
    return true;
}

function refuse(/** @type {string} */ msg) {
    showPager(msg);
    return false;
}

/**
 * While a favor is revoked (you crossed the contact) its passive retaliation runs: a bridge raised against you.
 * Called every frame; cheap when nothing is revoked.
 */
export function updateFavors() {
    const cur = currentWorld();
    if (!cur.passives.length || player.deadTimer > 0) return;
    for (const p of cur.passives) {
        if (p.type !== 'hostile_bridge_lift' || player.wanted < p.minWanted) continue;
        const key = `passive:${p.favorId}`;
        if (simClock.now < (story.favorCooldowns[key] ?? 0)) continue;
        for (const row of RIVER.bridges) {
            if (boroughAtPoint(50 * TILE, (row + 0.5) * TILE) !== p.borough) continue;
            if (Math.hypot(48.5 * TILE - player.x, (row + 0.5) * TILE - player.y) > p.radiusTiles * TILE) continue;
            if (forceBridge(row, p.durationSec)) {
                story.favorCooldowns[key] = simClock.now + p.cooldownSec;
                showPager('THE HARBOR CREW IS RAISING THE BRIDGE ON YOU. YOU SHOULD HAVE PAID THEM.');
                break;
            }
        }
    }
}
