import { audio } from './sim/audio.js';
import { DIR_VECS, isSolidAt, normalizeAngle } from './city.js';
import { TILE } from './config.js';
import { VEHICLE_PALETTE } from './palette.js';
import { addScore, hideRadio, showBigBanner, showPager, spawnFloatingText, updateHUD } from './feedback.js';
import { bays, cars, exportBoard, particles, player, story } from './state.js';
import { baySvc, serviceState } from './sim/consequences/world.js';
import { applyEffects } from './sim/missions/dialogue.js';
import { simRand } from './sim/rng.js';
import { freeCar } from './ecs/cars.js';
import { PF } from './world/pools.js';
import { worldClock } from './sim/worldclock.js';

// --- DRIVE-IN GARAGE BAYS ---
// One prefab (a T_BAY tile recessed into a building, shutter on the open side) serves three shops.
export const BAY_INFO = {
    spray: { label: 'SPRAY', name: 'SPRAY-B-GONE', color: '#22e5ff' },
    bomb: { label: 'BOMB', name: 'FUSE BOX BOMBS', color: '#ff5a2a' },
    export: { label: 'EXPORT', name: 'HARBOR EXPORT', color: '#ffd400' }
};

export const SPRAY_COST = 1000;
export const BOMB_COST = 5000;
export const EXPORT_BONUS = 25000;
const NEAR = 1.8 * TILE; // shutter rolls up when an eligible car gets this close
const SERVICE_TIME = 1.5;
const TRAP_TIME = 4; // a trapped bay keeps the shutter down this long before the ambush
const ROLLOUT_TIME = 1.0;
const SHUTTER_SPEED = 1 / 0.35;
const MIST = ['#22e5ff', '#ff2bd6', '#ffd400', '#a3e635', '#ffffff'];

// { ok } if the car may be served, otherwise { ok: false, msg }
function check(b, car) {
    const spec = car.spec;
    if (b.type === 'spray') {
        if (spec.isEmergency) return { ok: false, msg: 'NO EMERGENCY RIGS!' };
        if (spec.isPolice || spec.isTank) return { ok: false, msg: 'TOO HOT TO TOUCH!' };
        // world.json serviceRules: an extorting bay charges more, a trapped one is an ambush (see springTrap)
        const st = serviceState(baySvc(b));
        const cost = Math.round(SPRAY_COST * (st?.priceMul ?? 1));
        const trap = !!st?.modes.includes('trap');
        if (player.cash >= cost) return { ok: true, cost, trap };
        if (car.hp <= car.maxHp * 0.25) return { ok: true, free: true, cost, trap }; // critical: "on the tab"
        return { ok: false, msg: `NEED $${cost.toLocaleString('en-US')} FOR RESPRAY!` };
    }
    if (b.type === 'bomb') {
        if (car.hasBomb) return { ok: false, msg: 'ALREADY RIGGED!' };
        const cost = Math.round(BOMB_COST * (serviceState(baySvc(b))?.priceMul ?? 1));
        if (player.cash < cost) return { ok: false, msg: `NEED $${cost.toLocaleString('en-US')} FOR A BOMB!` };
        return { ok: true, cost };
    }
    if (towedExportable(car)) return { ok: true }; // a tow truck delivers what it is dragging
    if (spec.isPolice || spec.isTank || spec.isEmergency) return { ok: false, msg: 'NO COPS, TANKS OR RESCUE RIGS!' };
    if (!spec.exportValue || car.hp < car.maxHp * 0.25) return { ok: false, msg: 'TOO WRECKED TO EXPORT!' };
    return { ok: true };
}

// The car a tow truck drags, when it is worth shipping (the truck itself is never consumed in that case)
function towedExportable(car) {
    const t = car.towing;
    if (!t || !t.spec.exportValue || t.hp < t.maxHp * 0.25) return null;
    return t.spec.isPolice || t.spec.isTank || t.spec.isEmergency ? null : t;
}

// Drop the player on foot beside the shed's side door
function ejectBeside(b) {
    const v = DIR_VECS[b.dir];
    for (const side of [1, -1]) {
        const x = b.ex - v.dy * side * TILE * 0.8;
        const y = b.ey + v.dx * side * TILE * 0.8;
        if (!isSolidAt(x, y, 11)) return { x, y };
    }
    return { x: b.ex, y: b.ey };
}

// A compromised Spray-B-Gone: nothing is paid, repaired or cleared; the shutter opens on whoever set it up.
function springTrap(b) {
    const st = serviceState(baySvc(b));
    audio.buzzer(b.x, b.y);
    showBigBanner('AMBUSH!', 'THE BAY WAS A SETUP', '#d23a2a');
    if (st?.bark) {
        if (st.bark.speaker === 'cop') showPager(st.bark.text);
        else applyEffects([{ type: 'bark', ...st.bark }]);
    }
    applyEffects(st?.effects.length ? st.effects : [{ type: 'set_wanted', stars: 2 }]);
}

// Runs once at the end of the service sequence; returns true if the car was consumed
function serve(b, car, chk) {
    if (b.type === 'spray' && chk.trap) {
        springTrap(b);
        return false;
    }
    if (b.type === 'spray') {
        if (!chk.free) {
            player.cash -= chk.cost;
            spawnFloatingText(`-$${chk.cost.toLocaleString('en-US')}`, car.x, car.y - 30, '#ffd400');
        }
        car.hp = car.maxHp;
        const hadFlats = car.poppedTires > 0;
        car.poppedTires = 0; // fresh rubber on all four corners
        let id;
        do id = Math.floor(simRand() * VEHICLE_PALETTE.length);
        while (VEHICLE_PALETTE[id] === car.color);
        car.paletteID = id;
        car.color = VEHICLE_PALETTE[id];
        // Wanted heads go on probation: lie low for 5s or they all come back
        if (player.wanted > 0) {
            player.probationWanted = player.wanted;
            player.probation = 5;
            player.wanted = 0;
        }
        audio.chime();
        worldClock.advanceHours(1); // in the booth for an hour: the paint dries and the sky moves on
        showBigBanner(
            'RESPRAYED!',
            chk.free
                ? 'ON THE TAB — FULL REPAIR, NEW PAINT'
                : hadFlats
                  ? 'NEW TIRES, FRESH PAINT, 5s PROBATION'
                  : 'FRESH PAINT, FULL REPAIR, 5s PROBATION',
            '#7fb2f0'
        );
        updateHUD();
    }
    if (b.type === 'bomb') {
        player.cash -= chk.cost;
        car.hasBomb = true;
        spawnFloatingText(`-$${chk.cost.toLocaleString('en-US')}`, car.x, car.y - 30, '#ffd400');
        audio.cash();
        showBigBanner('BOMB FITTED!', 'PRESS B TO ARM — 5s FUSE. BAIL OUT!', '#ff5a2a');
        updateHUD();
        return false;
    }
    if (b.type === 'export') {
        // A tow truck sells the car on its hook and keeps rolling; anything else sells itself
        const sold = towedExportable(car) || car;
        const st = serviceState(baySvc(b));
        // every Nth delivery to a bay with a stingEveryN rule is an undercover buyer: counted, never rolled
        let sting = false;
        if (st?.stingEveryN) {
            const key = `export:${baySvc(b).id}`;
            story.counters[key] = (story.counters[key] ?? 0) + 1;
            story.dirty = true;
            sting = story.counters[key] % st.stingEveryN === 0;
        }
        const payout = sting
            ? 0
            : Math.round(Math.round(sold.spec.exportValue * (sold.hp / sold.maxHp)) * (st?.payoutMul ?? 1));
        player.cash += payout; // flat spendable cash
        addScore(payout); // AND arcade PTS (scaled by multiplier), no overlapping float
        const spot = ejectBeside(b);
        cars.splice(cars.indexOf(sold), 1);
        freeCar(sold); // keeps its last state, which the banner below still reads (and unhooks a towed car)
        if (sold !== car) car.lightsOnly = false;
        if (sold === car) {
            player.inCar = null;
            player.x = spot.x;
            player.y = spot.y;
            hideRadio();
        }
        audio.cash();
        spawnFloatingText(`EXPORT +$${payout.toLocaleString('en-US')}`, spot.x, spot.y - 24, '#ffd400');
        if (sting) {
            showBigBanner('STING!', 'UNDERCOVER BUYER - NO PAYOUT', '#d23a2a');
            if (st.bark?.speaker === 'cop') showPager(st.bark.text);
            applyEffects(st.effects.length ? st.effects : [{ type: 'set_wanted', stars: 2 }]);
            updateHUD();
            return sold === car;
        }
        if (sold.typeKey in exportBoard) exportBoard[sold.typeKey] = true;
        if (Object.values(exportBoard).every(Boolean)) {
            player.cash += EXPORT_BONUS; // flat spendable cash
            addScore(EXPORT_BONUS); // AND arcade PTS
            for (const k in exportBoard) exportBoard[k] = false;
            showBigBanner(
                'EXPORT BONUS!',
                `ORDER BOARD COMPLETE: +$${EXPORT_BONUS.toLocaleString('en-US')} CASH`,
                '#ffd400'
            );
            audio.cash();
        } else {
            showBigBanner('EXPORTED!', `+$${payout.toLocaleString('en-US')} FOR THE ${sold.spec.name}`, '#ffd400');
        }
        updateHUD();
        return sold === car; // a tow truck is not consumed: it rolls back out with its beacon off
    }
    return false;
}

function lockCar(b, car) {
    car.serviceLock = true;
    b.car = car;
}
function unlockCar(b) {
    if (b.car) b.car.serviceLock = false;
    b.car = null;
}

export function updateBays(dt) {
    const car = player.inCar && player.inCar.hp > 0 ? player.inCar : null;
    for (const b of bays) {
        b.cooldown = Math.max(0, b.cooldown - dt);
        const d = car ? Math.hypot(car.x - b.x, car.y - b.y) : Infinity;
        const near = d < NEAR;
        let openTarget = 0;

        // Abort cleanly if the car vanished mid-service (wrecked, etc.)
        if ((b.state === 'service' || b.state === 'rollout') && (!car || car !== b.car)) {
            unlockCar(b);
            b.state = 'idle';
            b.cooldown = 3;
        }

        if (b.state === 'idle') {
            if (near) {
                const chk = check(b, car);
                if (chk.ok) {
                    openTarget = 1;
                    const v = DIR_VECS[b.dir];
                    const inside = d < 52 && b.shutter > 0.9; // captured as soon as it is nosed in
                    // must be nosed in: facing away from the door
                    const facingIn = Math.cos(car.angle) * -v.dx + Math.sin(car.angle) * -v.dy > 0.5;
                    if (inside && facingIn && b.cooldown <= 0) {
                        b.state = 'service';
                        b.timer = chk.trap ? TRAP_TIME : SERVICE_TIME;
                        b.chk = chk;
                        lockCar(b, car);
                        audio.shutter(b.x, b.y);
                        if (b.type === 'spray') {
                            audio.spray(b.x, b.y);
                            audio.ratchet(b.x, b.y);
                        }
                    }
                } else if (b.cooldown <= 0) {
                    b.state = 'reject';
                    b.timer = 2;
                    b.cooldown = 6;
                    showBigBanner(chk.msg, BAY_INFO[b.type].name, '#d23a2a');
                    audio.buzzer(b.x, b.y);
                }
            }
        } else if (b.state === 'reject') {
            openTarget = 1;
            b.timer -= dt;
            if (b.timer <= 0) b.state = 'idle';
        } else if (b.state === 'service') {
            const v = DIR_VECS[b.dir];
            // glide to the bay centre, nose to the back wall; the shutter shuts behind
            const k = Math.min(1, 8 * dt);
            car.x += (b.x - car.x) * k;
            car.y += (b.y - car.y) * k;
            const want = DIR_VECS[(b.dir + 2) % 4].ang;
            car.angle += normalizeAngle(want - car.angle) * k;
            car.vx = car.vy = car.speed = 0;
            b.timer -= dt;
            if (b.type === 'spray' && b.timer < SERVICE_TIME - 0.3) {
                // multicolour paint mist puffs out from under the shutter
                for (let i = 0; i < 3; i++) {
                    const side = (simRand() - 0.5) * TILE * 0.7;
                    const out = 50 + simRand() * 70;
                    particles.spawn(
                        b.x + v.dx * TILE * 0.5 - v.dy * side,
                        b.y + v.dy * TILE * 0.5 + v.dx * side,
                        v.dx * out + (simRand() - 0.5) * 40,
                        v.dy * out + (simRand() - 0.5) * 40,
                        4 + Math.floor(simRand() * 3) * 2,
                        MIST[Math.floor(simRand() * MIST.length)],
                        0.6,
                        0.6,
                        PF.SQUARE
                    );
                }
            }
            if (b.timer <= 0) {
                if (serve(b, car, b.chk)) {
                    unlockCar(b);
                    b.state = 'idle';
                    b.cooldown = 1;
                } else {
                    b.state = 'rollout';
                    b.timer = ROLLOUT_TIME;
                    audio.shutter(b.x, b.y);
                }
            }
        } else if (b.state === 'rollout') {
            openTarget = 1;
            const v = DIR_VECS[b.dir];
            car.angle = DIR_VECS[(b.dir + 2) % 4].ang;
            if (b.shutter > 0.6) {
                car.vx = v.dx * 95; // gently reversed out onto the apron
                car.vy = v.dy * 95;
                b.timer -= dt;
            } else car.vx = car.vy = 0;
            if (b.timer <= 0) {
                unlockCar(b);
                b.state = 'idle';
                b.cooldown = 3;
            }
        }

        // Shutter + roof easing
        const dir = Math.sign(openTarget - b.shutter);
        b.shutter = Math.max(0, Math.min(1, b.shutter + dir * SHUTTER_SPEED * dt));
        if (Math.abs(b.shutter - openTarget) < SHUTTER_SPEED * dt) b.shutter = openTarget;
        const roofTarget = near || b.state === 'service' || b.state === 'rollout' ? 0.22 : 1;
        b.roofAlpha += (roofTarget - b.roofAlpha) * Math.min(1, 6 * dt);
    }
}
