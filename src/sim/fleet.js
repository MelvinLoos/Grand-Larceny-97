import { MAP_SIZE, TILE } from '../config.js';
import { LANDMARKS, buildFlowField, hasDriveLine, isOnScreen, normalizeAngle } from '../city.js';
import { driveAICarToward, flowTarget } from '../ai.js';
import { allBarriers } from '../world/barriers.js';
import { cars, player } from '../state.js';
import { createStationRig } from '../entities.js';

// --- CIVIC STATION FLEET (PR 17) ---
// The six live civic stations (2 firehouses, 2 hospitals, 2 precincts) share one runtime table. Each slot owns the
// rig parked in its bay and drives the full lifecycle: PARKED_HOME -> DISPATCHED -> RETURNING -> PARKED_HOME, with a
// STOLEN / WRECKED / STRANDED -> RESTOCK branch. Nobody conjures a rig from thin air while its station has one.
//
// Return navigation deliberately never leases a FlowFieldPool slot: every station precomputes its own `homeFlow`
// toward its street mouth once at populate time, so a returning ambulance/fire engine/cruiser can never starve an
// active rescue call of a shared rescue field.
const TYPE_BY_KIND = { firehouse: 'firetruck', hospital: 'ambulance', precinct: 'police' };
const RETURN_SPEED = 260 * 1.05; // a touch brisker than traffic while heading home
const DOCK_SPEED = 110; // the slow pull-out onto the street to line up before backing in
const ALIGN_DIST = 30; // how far out into the mouth's avenue tile the rig pulls so its nose points at the roadway
const REVERSE_SPEED = 95; // px/s backing into the bay (nose stays out: no teleport, no 180° snap)
const TURN_RATE = 3.2; // rad/s the nose eases onto homeAngle while it reverses in
const MOUTH_REACH = 65; // px from the mouth that begins the dock/back-in
const SNAP_REACH = 6; // px from home that settles the rig's last few pixels (it has already eased to a near standstill)
const GATE_REACH = 140; // precinct gate stays open while the cruiser is this close to the gate midpoint
const RESTOCK_DELAY = 60; // seconds after a rig is lost before its bay is refilled
const ABANDON_RADIUS = 65; // a home-slot rig parked further than this from home counts as abandoned

export const fleet = [];

// A station's own road-weighted field toward its mouth, as row views so flowTarget reads it unchanged.
function homeFlowField(x, y) {
    const buf = new Float32Array(MAP_SIZE * MAP_SIZE).fill(9999);
    const rows = Array.from({ length: MAP_SIZE }, (_, ty) => buf.subarray(ty * MAP_SIZE, (ty + 1) * MAP_SIZE));
    buildFlowField(rows, x, y);
    return rows;
}

// The precinct's two linked gate-arm halves live inside its own 3x3 block.
function gateHandlesFor(entry) {
    const x0 = entry.tx * TILE;
    const y0 = entry.ty * TILE;
    const x1 = x0 + 3 * TILE;
    const y1 = y0 + 3 * TILE;
    return allBarriers.filter((b) => b.kind === 'gate' && b.x0 >= x0 && b.x1 <= x1 && b.y0 >= y0 && b.y1 <= y1);
}

function makeSlot(entry, kind) {
    return {
        id: entry.id,
        kind,
        name: entry.name,
        homeX: entry.parking.x,
        homeY: entry.parking.y,
        homeAngle: kind === 'hospital' ? 0 : Math.PI * 0.5, // ambulance faces east; cruiser & engine face south
        mouthX: entry.mouth.x,
        mouthY: entry.mouth.y,
        gateMid: kind === 'precinct' ? { x: entry.tx * TILE + 2 * TILE, y: entry.ty * TILE + 3 * TILE - 3 } : null,
        gates: kind === 'precinct' ? gateHandlesFor(entry) : [],
        car: null,
        restockT: 0,
        homeFlow: homeFlowField(entry.mouth.x, entry.mouth.y)
    };
}

// Rebuilt from the finished city; called once per populateWorld() before the parked lot cars are linked.
export function buildFleet() {
    fleet.length = 0;
    for (const h of LANDMARKS.hospitals) fleet.push(makeSlot(h, 'hospital'));
    for (const p of LANDMARKS.precincts) fleet.push(makeSlot(p, 'precinct'));
    for (const f of LANDMARKS.firehouses) fleet.push(makeSlot(f, 'firehouse'));
}

// Attach each freshly spawned lot car to its station (matched by type + exact parking spot). Called after the
// lotCars loop in populateWorld, so a restart always re-links and clears any stale restock timer.
export function linkStationCars() {
    for (const slot of fleet) {
        slot.car = null;
        slot.restockT = 0;
        const type = TYPE_BY_KIND[slot.kind];
        let best = null;
        let bestD = 40;
        for (const c of cars) {
            if (c.typeKey !== type || c.aiMode !== 'parked' || c.station) continue;
            const d = Math.hypot(c.x - slot.homeX, c.y - slot.homeY);
            if (d < bestD) {
                bestD = d;
                best = c;
            }
        }
        if (best) {
            best.station = slot;
            slot.car = best;
        }
    }
}

// Nearest station of `kind` within `maxDist` whose rig is parked, healthy, home and not the player's.
export function nearestStation(kind, x, y, maxDist) {
    let best = null;
    let bestD = maxDist;
    for (const s of fleet) {
        if (s.kind !== kind || !s.car) continue;
        const c = s.car;
        if (c.aiMode !== 'parked' || c.hp <= 0 || c.stranded || c === player.inCar) continue;
        const d = Math.hypot(c.x - x, c.y - y);
        if (d < bestD) {
            bestD = d;
            best = s;
        }
    }
    return best;
}

// Hand a parked rig over to a job: the driver is aboard and the station stays its owner until it is lost or stolen.
export function wakeRig(station) {
    const c = station.car;
    c.driver = true;
    c.station = station;
    return c;
}

function setGates(station, open) {
    for (const g of station.gates) if (!g.broken) g.open = open;
}

// Duty is over: drive the station-owned rig home instead of dumping it into eternal traffic.
export function beginReturnHome(c) {
    const station = c.station;
    if (!station) return false;
    c.aiMode = 'return_home';
    c.sirenOn = false;
    c.lightsOnly = false;
    c.driver = true;
    c.returnHome = { station, stage: 'mouth', t: 0 };
    return true;
}

// Drive home in reverse into the bay: follow the station's home field to the street mouth, pull out to line the nose
// up pointing at the roadway, then back straight into the stall. The rig finishes nose-out facing the street exactly
// like it was parked at boot — no teleport and no 180° snap.
export function updateReturnHomeAI(c, dt) {
    const rh = c.returnHome;
    const station = rh?.station ?? c.station;
    if (!station) {
        // a rig that lost its station just rejoins traffic
        c.aiMode = 'traffic';
        c.driver = true;
        return;
    }
    const { homeX, homeY, homeAngle, mouthX, mouthY } = station;
    const hvx = Math.cos(homeAngle);
    const hvy = Math.sin(homeAngle); // homeAngle points OUT toward the street (the parked nose heading)
    rh.t = (rh.t || 0) + dt;

    if (rh.stage === 'mouth') {
        const dm = Math.hypot(c.x - mouthX, c.y - mouthY);
        if (dm < MOUTH_REACH) {
            rh.stage = 'align';
            rh.t = 0;
        } else {
            let gx = mouthX;
            let gy = mouthY;
            if (!(dm < 320 && hasDriveLine(c.x, c.y, mouthX, mouthY))) {
                const t = flowTarget(c, station.homeFlow);
                gx = t.x;
                gy = t.y;
            }
            driveAICarToward(c, gx, gy, RETURN_SPEED, dt);
            return;
        }
    }

    if (rh.stage === 'align') {
        // ease out onto the street until the nose points homeAngle (nose-out), then back in
        if (station.gates.length) setGates(station, true);
        driveAICarToward(c, mouthX + hvx * ALIGN_DIST, mouthY + hvy * ALIGN_DIST, DOCK_SPEED, dt);
        const nose = Math.cos(c.angle) * hvx + Math.sin(c.angle) * hvy; // 1 = perfectly nose-out
        if (nose > 0.9 || rh.t > 6) {
            rh.stage = 'reverse';
            rh.t = 0;
        }
        return;
    }

    // stage 'reverse': back straight into the stall, rear toward the building, nose staying out. This keeps the final
    // heading equal to homeAngle, so the parked rig is continuous with how it drove in.
    if (station.gates.length) setGates(station, true);
    const turn = normalizeAngle(homeAngle - c.angle);
    c.angle = normalizeAngle(c.angle + Math.max(-TURN_RATE * dt, Math.min(TURN_RATE * dt, turn)));
    const dx = homeX - c.x;
    const dy = homeY - c.y;
    const distHome = Math.hypot(dx, dy) || 1;
    const ux = dx / distHome;
    const uy = dy / distHome;
    // back toward the stall centre (this corrects any lateral offset), easing off near home but never stalling
    const spd = REVERSE_SPEED * Math.max(0.35, Math.min(1, distHome / 45));
    const k = Math.min(1, 6 * dt);
    c.vx += (ux * spd - c.vx) * k;
    c.vy += (uy * spd - c.vy) * k;
    c.speed = Math.hypot(c.vx, c.vy);
    if (distHome < SNAP_REACH) {
        c.x = homeX;
        c.y = homeY;
        c.angle = homeAngle;
        c.vx = c.vy = c.speed = 0;
        c.aiMode = 'parked';
        c.driver = false;
        c.sirenOn = false;
        c.lightsOnly = false;
        c.hp = c.maxHp;
        c.roadDir = c.nextRoadDir = ((Math.round(homeAngle / (Math.PI / 2)) % 4) + 4) % 4;
        c.intersectKey = -1;
        c.returnHome = null;
        station.car = c; // still owned, now home
        if (station.gates.length) setGates(station, false);
    }
}

// Drop the station's claim on a rig and start the off-screen refill clock.
export function unlinkRig(station, c) {
    if (station.car === c) {
        station.car = null;
        station.restockT = RESTOCK_DELAY;
    }
    if (c) {
        if (c.station === station) c.station = null;
        if (c.returnHome?.station === station) c.returnHome = null;
    }
    if (station.gates.length) setGates(station, false);
}

function stallClear(slot) {
    for (const c of cars) if (Math.hypot(c.x - slot.homeX, c.y - slot.homeY) < 60) return false;
    if (Math.hypot(player.x - slot.homeX, player.y - slot.homeY) < 60) return false;
    return true;
}

function spawnStationRig(slot) {
    const c = createStationRig(TYPE_BY_KIND[slot.kind], slot.homeX, slot.homeY, slot.homeAngle);
    c.station = slot;
    slot.car = c;
    slot.restockT = 0;
}

// Called once per tick. Enforces the immediate-unlink invariants, refills lost bays off screen, and holds a
// precinct gate open exactly while an active/returning cruiser is crossing it.
export function updateFleet(dt) {
    for (const slot of fleet) {
        const c = slot.car;
        if (c) {
            const abandoned = c.aiMode === 'parked' && Math.hypot(c.x - slot.homeX, c.y - slot.homeY) > ABANDON_RADIUS;
            if (c === player.inCar || c.hp <= 0 || c.sunk || c.impounded || !cars.includes(c) || abandoned)
                unlinkRig(slot, c);
        }
        if (!slot.car) {
            if (slot.restockT > 0) slot.restockT = Math.max(0, slot.restockT - dt);
            if (slot.restockT <= 0 && !isOnScreen(slot.homeX, slot.homeY, 180) && stallClear(slot))
                spawnStationRig(slot);
        }
        if (slot.gates.length && slot.car) {
            const cc = slot.car;
            const active = cc.aiMode === 'police' || cc.aiMode === 'return_home';
            const near = Math.hypot(cc.x - slot.gateMid.x, cc.y - slot.gateMid.y) < GATE_REACH;
            setGates(slot, active && near);
        }
    }
}
