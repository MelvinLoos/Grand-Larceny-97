import { WEAPONS, WIDX, addAmmo, isLaw } from './config.js';
import { hasLineOfSight, isOnScreen, walkBlockedAt } from './city.js';
import { fireWeapon, playerIsDown, toggleEnterExitVehicle } from './combat.js';
import { freePed, newPed } from './ecs/peds.js';
import { addCrime } from './heat.js';
import { serviceState, shopSvc } from './sim/consequences/world.js';
import { addScore, showBigBanner, spawnFloatingText, updateHUD } from './feedback.js';
import {
    INTERIORS,
    LANDMARK_INTERIORS,
    entryWaypoint,
    interiorEntryWaypoint,
    markShopDirty,
    shopAt,
    shopBell,
    shopCenter,
    shopToWorld,
    openVaultData,
    burstAtmData,
    nearestInteriorPortal
} from './interiors.js';
import { safehouseContextAction, safehousePrompt, updateSafehouses } from './safehouse-update.js';
import { missionPrompt, storyContextAction } from './sim/missions/index.js';
import { audio } from './sim/audio.js';
import { OP, emit } from './sim/events.js';
import { simClock } from './sim/clock.js';
import { worldClock } from './sim/worldclock.js';
import { game, cars, cutscene, emergency, peds, player } from './state.js';
import { sweepCashInRect, sweepTransientDrops } from './loot.js';
import { createCar, addCar } from './entities.js';
import { freeCar } from './ecs/cars.js';
import { getState as simRandState, setState as setSimRandState } from './sim/rng.js';
import { clearDecalsInRect } from './world/decals.js';

const HYDRATE_D = 1350;
const DEHYDRATE_D = 1650;
const OUTWARD = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1]
];
const DOOR_ANGLE = (shop) => Math.atan2(OUTWARD[shop.face][1], OUTWARD[shop.face][0]); // face the doorway / customers
let promptCache = '';

const inRect = (x, y, r) => x >= r.x0 && x <= r.x1 && y >= r.y0 && y <= r.y1;
const staffAlive = (shop) => shop.roster.reduce((n, s) => n + (s.alive ? 1 : 0), 0);
const dayIndex = () => Math.floor(simClock.now / worldClock.daySec + worldClock.offsetHours / 24);

// --- INTERACTIVE ZONES + CONTEXT ACTION ---
export function activeZone(x, y) {
    let best = null;
    let bestD = Infinity;
    for (const shop of INTERIORS) {
        if (shop.state === 'robbed') continue;
        for (const z of shop.zones) {
            const d = Math.hypot(z.x - x, z.y - y);
            if (d <= z.r && d < bestD) {
                bestD = d;
                best = { shop, zone: z };
            }
        }
    }
    // PR 19 set-pieces (mall kiosk / ATM / snack, bank vault).
    for (const i of LANDMARK_INTERIORS) {
        for (const z of i.zones) {
            const d = Math.hypot(z.x - x, z.y - y);
            if (d <= z.r && d < bestD) {
                bestD = d;
                best = { shop: i, zone: z };
            }
        }
    }
    return best;
}

export function promptText(shop, zone, touch = game.touchMode) {
    const key = touch ? '[TAP]' : '[F]';
    if (zone.kind === 'kiosk_rob') {
        const k = zone.kiosk;
        const cd = shop.kioskCd?.[k.index] || 0;
        if (k.taken || simClock.now < cd) return '';
        return player.weaponIdx <= 0 ? 'EQUIP WEAPON TO ROB' : `${key} ROB ${k.id === 'atm' ? 'KIOSK' : k.label}`;
    }
    if (zone.kind === 'atm') return shop.atmBroken || simClock.now < (shop.kioskCd?.[2] || 0) ? '' : `${key} SMASH ATM`;
    if (zone.kind === 'snack')
        return player.hp >= player.maxHp ? 'HP FULL' : `${key} ${touch ? 'SNACK' : 'BUY SNACK'} $25`;
    if (zone.kind === 'vault') {
        if (shop.vaultState === 'drilling') return 'CRACKING VAULT...';
        if (shop.vaultState === 'open') return shop.looted ? '' : 'GRAB THE CASH';
        if (simClock.now < shop.lockdownUntil) return 'VAULT LOCKED DOWN';
        return `${key} CRACK VAULT`;
    }
    if (zone.kind === 'buy') {
        if (zone.key === 'vest' && player.armor >= 100) return 'KEVLAR VEST — ARMOR FULL';
        const w = zone.slot >= 0 ? WEAPONS[zone.slot] : null;
        if (w && player.ammo[zone.slot] >= w.maxAmmo) return `${zone.label} — AMMO FULL`;
        const offer = shopOffer(shop, zone);
        if (!offer.inStock) return `${zone.label} — NOT IN STOCK`;
        return `${key} ${zone.label} $${offer.price.toLocaleString('en-US')}`;
    }
    if (shop.kind === 'gun_shop') {
        if (shop.looted) return '';
        if (!shop.hostile || staffAlive(shop) > 0) return `${key} ROB REGISTER`;
        return `${key} LOOT CASE`;
    }
    if (player.weaponIdx <= 0) return 'EQUIP WEAPON TO ROB';
    if (shop.state === 'robbery') return 'STICK UP!';
    return `${key} STICK UP`;
}

// F / E / Enter (ui.js) and #touch-car (touch.js) route through here: interact indoors, else enter/exit a car.
export function triggerContextAction() {
    if (cutscene.lock) return;
    if (storyContextAction()) return; // a contact mission at the safehouse door wins over the house menu
    if (safehouseContextAction()) return; // PR 23: buy / rest / stash / swap / retrieve
    if (player.inCar || player.deadTimer > 0) return toggleEnterExitVehicle();
    const z = activeZone(player.x, player.y);
    if (z) return interact(z.shop, z.zone);
    return toggleEnterExitVehicle();
}

function interact(shop, zone) {
    if (zone.kind === 'kiosk_rob') return robKiosk(shop, zone.kiosk);
    if (zone.kind === 'atm') return smashAtm(shop);
    if (zone.kind === 'snack') return buySnack(shop);
    if (zone.kind === 'vault') return crackVault(shop);
    if (zone.kind === 'buy') return buy(shop, zone);
    if (shop.kind === 'gun_shop') return gunRegister(shop);
    // stick-up
    if (shop.state !== 'open') return;
    if (player.weaponIdx <= 0) {
        showBigBanner('EQUIP WEAPON TO ROB', shop.name, '#d23a2a');
        audio.buzzer(shop.rect.x0, shop.rect.y0);
        return;
    }
    startStickup(shop);
}

// What a rack costs and whether it is stocked: the flat SHOP_ITEMS price unless a world.json serviceRule says otherwise
// (supply-chain ripples: a gang war doubles the price of rockets, a seized warehouse empties the shelf).
function shopOffer(shop, zone) {
    const st = shop.kind === 'gun_shop' ? serviceState(shopSvc(shop)) : null;
    if (!st) return { price: zone.price, inStock: true };
    return { price: Math.round(zone.price * st.priceMul), inStock: !st.lockedItems.includes(zone.key) };
}

function buy(shop, zone) {
    const cx = zone.x;
    const cy = zone.y;
    const offer = shopOffer(shop, zone);
    if (!offer.inStock) {
        showBigBanner('NOT IN STOCK', zone.label, '#d23a2a');
        audio.buzzer(cx, cy);
        return;
    }
    if (zone.key === 'vest' && player.armor >= 100) {
        showBigBanner('ARMOR FULL', shop.name, '#8fa3b8');
        audio.buzzer(cx, cy);
        return;
    }
    if (zone.slot >= 0 && player.ammo[zone.slot] >= WEAPONS[zone.slot].maxAmmo) {
        // Never waste the player's cash: the pad simply says the pouch is full.
        showBigBanner('AMMO FULL', zone.label, '#8fa3b8');
        audio.buzzer(cx, cy);
        return;
    }
    if (player.cash < offer.price) {
        showBigBanner('NEED MORE CASH', `${zone.label} — $${offer.price.toLocaleString('en-US')}`, '#d23a2a');
        audio.buzzer(cx, cy);
        return;
    }
    player.cash -= offer.price;
    if (zone.slot >= 0) {
        addAmmo(player, zone.slot, zone.grant);
        if (player.weaponIdx === WIDX.fist) player.weaponIdx = zone.slot;
    } else if (zone.key === 'vest') player.armor = 100;
    else if (zone.key === 'bail') player.jailCards = Math.min(3, player.jailCards + 1);
    shopBell(cx, cy);
    spawnFloatingText(`-$${offer.price.toLocaleString('en-US')}`, cx, cy - 24, '#ffd400');
    showBigBanner('PURCHASED', zone.label, '#ffd400');
    updateHUD();
}

function gunRegister(shop) {
    if (!shop.hostile) {
        triggerShoplarm(shop, 2);
        return;
    }
    if (staffAlive(shop) > 0) {
        showBigBanner('TAKE OUT THE STAFF FIRST', shop.name, '#d23a2a');
        return;
    }
    if (shop.looted) return;
    shop.looted = true;
    shop.needsShut = true;
    player.cash += shop.take;
    addScore(shop.take); // larceny also advances the arcade high score
    addAmmo(player, WIDX.uzi, 120);
    shopBell(shop.rect.x0, shop.rect.y0);
    spawnFloatingText(`+$${shop.take.toLocaleString('en-US')}`, shop.rect.x0, shop.rect.y0, '#ffd400');
    showBigBanner('CASE LOOTED', `+$${shop.take.toLocaleString('en-US')} + UZI AMMO`, '#ffd400');
    updateHUD();
}

function startStickup(shop) {
    shop.state = 'robbery';
    shop.robT = 0;
    shop.dropAt = 0;
    shop.bundles.length = 0;
    shop.needsShut = true;
    shop.clerkArmed = false;
    shop.feisty = !shop.jeweler && HASH01(shop.index * 2654435761 + dayIndex() * 40503) < 0.2;
    showBigBanner('STICK UP!', shop.name, '#ffd400');
    audio.chime();
    updateHUD();
}

const HASH01 = (n) => {
    n = n >>> 0 || 1;
    n ^= n >>> 16;
    n = Math.imul(n, 0x7feb352d);
    n ^= n >>> 15;
    n = Math.imul(n, 0x846ca68b);
    n ^= n >>> 16;
    return (n >>> 0) / 4294967296;
};

// Trip the BF.HAS_ALARM: red strobe + burglar bell + wanted stars, and the shop goes hostile.
function triggerShoplarm(shop, amount) {
    if (shop.alarmT > 0) return;
    shop.alarmT = 3.2;
    shop.hostile = true;
    shop.needsShut = true;
    const cx = (shop.rect.x0 + shop.rect.x1) / 2;
    const cy = shop.rect.y1;
    addCrime(shop.jeweler ? 'heist' : 'robbery', { x: cx, y: cy, amount });
    audio.alarmBell(cx, cy);
}

function dropBundle(shop, pct) {
    const idx = shop.bundles.length;
    const a = shop.counter.a0 + 24 + idx * 28;
    const p = shopToWorld(shop, a, shop.counter.d0 - 14);
    shop.bundles.push({ x: p.x, y: p.y, amount: Math.max(25, Math.round(shop.take * pct)), taken: false });
}

function collectBundles(shop) {
    for (const b of shop.bundles) {
        if (b.taken) continue;
        if (Math.hypot(player.x - b.x, player.y - b.y) >= 28) continue;
        b.taken = true;
        player.cash += b.amount;
        addScore(b.amount);
        spawnFloatingText(`+$${b.amount.toLocaleString('en-US')}`, b.x, b.y, '#ffd400');
        audio.cash();
        updateHUD();
    }
}

function finalizeShut(shop) {
    shop.state = 'robbed';
    shop.hostile = false;
    shop.needsShut = false;
    if (!shop.robUntil) shop.robUntil = simClock.now + worldClock.daySec;
    dehydrateShop(shop); // nobody may be left sealed inside a closing shutter
    markShopDirty(shop);
}

function reopenShop(shop) {
    shop.state = 'open';
    shop.hostile = false;
    shop.looted = false;
    shop.robT = 0;
    shop.dropAt = 0;
    shop.bundles.length = 0;
    shop.robUntil = 0;
    shop.alarmT = 0;
    shop.needsShut = false;
    shop.clerkArmed = false;
    for (const g of shop.glass) g.broken = false;
    // Yesterday's crime scene goes with the shutter: scrub every decal (blood, corpses, scorch) inside the footprint and
    // drop any leftover casualty so medics are never dispatched to a fresh, spotless shop.
    clearDecalsInRect(shop.rect.x0, shop.rect.y0, shop.rect.x1, shop.rect.y1);
    sweepCashInRect(shop.rect); // and any dropped cash wads from the old robbery
    sweepTransientDrops(); // enemy guns dropped during the robbery go with the crime scene
    for (let i = emergency.casualties.length - 1; i >= 0; i--) {
        const q = emergency.casualties[i];
        if (q.x >= shop.rect.x0 && q.x <= shop.rect.x1 && q.y >= shop.rect.y0 && q.y <= shop.rect.y1)
            emergency.casualties.splice(i, 1);
    }
    for (const slot of shop.roster) {
        slot.alive = true;
        slot.hp = slot.maxHp;
        slot.entity = null;
    }
    markShopDirty(shop);
}

// --- ROSTER BUBBLE (hydrate near, dehydrate far, zero simRand draws) ---
function hydrate(shop) {
    for (const slot of shop.roster) {
        if (!slot.alive || slot.entity) continue;
        const p = newPed({
            x: slot.x,
            y: slot.y,
            angle: DOOR_ANGLE(shop),
            speed: 0,
            color: slot.color,
            role: slot.job === 'guard' ? 'guard' : 'civilian',
            hair: slot.hair,
            skin: slot.skin,
            hp: slot.hp,
            panicTimer: 0,
            shootTimer: 0.6,
            store: shop,
            job: slot.job,
            weapon: slot.weapon // 'shotgun' for the designated shop / bank guard
        });
        peds.push(p);
        slot.entity = p;
    }
}

function dehydrateSlot(slot) {
    const p = slot.entity;
    if (!p) return;
    slot.hp = Math.max(0, p.hp);
    slot.alive = p.hp > 0;
    const k = peds.indexOf(p);
    if (k >= 0) peds.splice(k, 1);
    freePed(p);
    slot.entity = null;
}

function dehydrateShop(shop) {
    for (const slot of shop.roster) dehydrateSlot(slot);
}

function syncCrew(shop, dt) {
    for (const slot of shop.roster) {
        const p = slot.entity;
        if (!p) continue;
        if (p.eid === 0) {
            if (p.hp <= 0) {
                slot.alive = false;
                slot.hp = 0;
            }
            slot.entity = null;
            continue;
        }
        if (p.hp <= 0) {
            slot.alive = false;
            slot.hp = 0;
            const k = peds.indexOf(p);
            if (k >= 0) peds.splice(k, 1);
            freePed(p);
            slot.entity = null;
            continue;
        }
        slot.hp = p.hp;
        slot.alive = true;
        crewAI(shop, slot, p, dt);
    }
}

function crewAI(shop, slot, p, dt) {
    p.hurtCd = Math.max(0, (p.hurtCd || 0) - dt);
    p.knockdownT = Math.max(0, (p.knockdownT || 0) - dt);
    if (p.knockdownT > 0) return;
    p.shootTimer = (p.shootTimer || 0) - dt;
    const distP = Math.hypot(player.x - p.x, player.y - p.y);
    const canSee = distP < 430 && hasLineOfSight(p.x, p.y, player.x, player.y);
    const canShoot = !playerIsDown();
    const hostile = shop.hostile || shop.state === 'robbery';
    if (!hostile) {
        p.angle = distP < 110 ? Math.atan2(player.y - p.y, player.x - p.x) : DOOR_ANGLE(shop);
        const dx = slot.post.x - p.x;
        const dy = slot.post.y - p.y;
        const d = Math.hypot(dx, dy);
        if (d > 6) {
            const nx = p.x + (dx / d) * 40 * dt;
            const ny = p.y + (dy / d) * 40 * dt;
            if (!walkBlockedAt(nx, ny, 8)) {
                p.x = nx;
                p.y = ny;
            }
        }
        return;
    }
    if (slot.job === 'clerk') {
        p.angle = Math.atan2(player.y - p.y, player.x - p.x);
        if (shop.feisty && shop.clerkArmed && canSee && canShoot && p.shootTimer <= 0) {
            p.shootTimer = 0.9;
            fireWeapon(p.x, p.y, p.angle, 1, false);
        }
        return;
    }
    const aim = Math.atan2(player.y - p.y, player.x - p.x);
    p.angle = aim;
    // Portal routing when the guard and the player are on opposite sides of an entrance (either direction).
    const hereShop = shopAt(p.x, p.y);
    const targetShop = shopAt(player.x, player.y);
    let goAng = aim;
    if (hereShop !== targetShop) {
        const wp = entryWaypoint(hereShop || targetShop, !hereShop, p.x, p.y);
        goAng = Math.atan2(wp.y - p.y, wp.x - p.x);
    }
    if (!canSee || distP > 150 || hereShop !== targetShop) {
        const nx = p.x + Math.cos(goAng) * 110 * dt;
        const ny = p.y + Math.sin(goAng) * 110 * dt;
        if (!walkBlockedAt(nx, ny, 8)) {
            p.x = nx;
            p.y = ny;
        }
    }
    if (canSee && canShoot && distP < 380 && p.shootTimer <= 0) {
        // A shotgun guard closes the distance: a pump blast at close range, uzi beyond it.
        const wslot = p.weapon === 'shotgun' && distP < 220 ? WIDX.shotgun : WIDX.uzi;
        p.shootTimer = wslot === WIDX.shotgun ? 1.2 : 0.6;
        fireWeapon(p.x, p.y, aim, wslot, false);
    }
}

function updateCutaway(shop, dt) {
    const r = shop.rect;
    const th = 14;
    const near =
        !player.inCar &&
        player.x >= r.x0 - th &&
        player.x <= r.x1 + th &&
        player.y >= r.y0 - th &&
        player.y <= r.y1 + th;
    const target = near ? 0.06 : 1;
    shop.cutA += (target - shop.cutA) * Math.min(1, dt / 0.18);
}

function updateStickup(shop, dt) {
    shop.robT += dt;
    const drops = [
        [1.2, 0.25],
        [2.7, 0.35],
        [4.2, 0.4]
    ];
    while (shop.dropAt < drops.length && shop.robT >= drops[shop.dropAt][0]) {
        dropBundle(shop, drops[shop.dropAt][1]);
        shop.dropAt++;
    }
    if (shop.robT >= 3.0 && !shop.alarmT) triggerShoplarm(shop, undefined);
    if (shop.robT >= 2.0 && shop.feisty) shop.clerkArmed = true;
}

function updateLowReady(now) {
    let lr = false;
    if (!player.inCar && player.deadTimer <= 0) {
        const shop = shopAt(player.x, player.y);
        if (shop && shop.state === 'open' && !shop.hostile && now - (player.lastFireAt ?? -9) > 1.5) {
            let cop = false;
            for (const p of peds) {
                if (p.hp > 0 && isLaw(p) && shopAt(p.x, p.y) === shop) {
                    cop = true;
                    break;
                }
            }
            lr = !cop;
        }
    }
    player.lowReady = lr;
}

function updatePrompt() {
    const z = activeZone(player.x, player.y);
    const text =
        missionPrompt(game.touchMode) || safehousePrompt() || (z ? promptText(z.shop, z.zone, game.touchMode) : '');
    if (text !== promptCache) {
        promptCache = text;
        emit(OP.shopPrompt, text);
    }
}

// --- PR 19: MALL / BANK INTERACTIONS ---
function tripMallAlarm(mall, amount) {
    mall.hostile = true;
    mall.alarmT = 3.2;
    if (amount > 0) {
        audio.alarmBell(mall.rect.x0, mall.rect.y1);
        addCrime('robbery', { amount, x: mall.rect.x0, y: mall.rect.y1 });
    }
    emit(OP.hudDirty);
}

function robKiosk(mall, k) {
    if (k.taken || simClock.now < (mall.kioskCd[k.index] || 0)) return;
    if (player.weaponIdx <= 0) {
        showBigBanner('EQUIP WEAPON TO ROB', mall.name, '#d23a2a');
        audio.buzzer(k.x, k.y);
        return;
    }
    k.taken = true;
    mall.kioskCd[k.index] = simClock.now + worldClock.daySec;
    player.cash += k.take;
    addScore(k.take);
    audio.cash();
    spawnFloatingText(`+$${k.take.toLocaleString('en-US')}`, k.x, k.y - 22, '#ffd400');
    showBigBanner('KIOSK CLEANED OUT', `+$${k.take.toLocaleString('en-US')} — ${k.label}`, '#ffd400');
    tripMallAlarm(mall, mall.hostile ? 0 : 1.0);
    updateHUD();
}

function burstAtm(mall) {
    if (mall.atmBroken) return;
    mall.atmBroken = true;
    const k = mall.kiosks[2];
    burstAtmData(mall, simClock.now);
    mall.kioskCd[2] = simClock.now + worldClock.daySec;
    audio.alarmBell(k.x, k.y);
    audio.cash();
    showBigBanner('ATM SMASHED!', 'GRAB THE CASH AND RUN', '#ffd400');
    tripMallAlarm(mall, mall.hostile ? 0 : 1.0);
    updateHUD();
}

function smashAtm(mall) {
    if (mall.atmBroken || simClock.now < (mall.kioskCd[2] || 0)) return;
    burstAtm(mall);
}

function buySnack(mall) {
    if (player.hp >= player.maxHp) {
        showBigBanner('HP FULL', mall.name, '#8fa3b8');
        return;
    }
    if (player.cash < 25) {
        showBigBanner('NEED MORE CASH', 'SNACK — $25', '#d23a2a');
        audio.buzzer(mall.snackCounter.x0, mall.snackCounter.y0);
        return;
    }
    player.cash -= 25;
    player.hp = Math.min(player.maxHp, player.hp + 25);
    audio.snack(mall.snackCounter.x0, mall.snackCounter.y0);
    spawnFloatingText('+25 HP', mall.snackCounter.x0, mall.snackCounter.y0 - 18, '#3fbf5f');
    showBigBanner('REFRESHED', '+25 HP — $25', '#3fbf5f');
    updateHUD();
}

function crackVault(bank) {
    if (bank.vaultState !== 'locked' || simClock.now < bank.lockdownUntil) return;
    bank.vaultState = 'drilling';
    bank.drillT = 12;
    bank.drillTick = 0;
    bank.hostile = true;
    bank.alarmT = 3.6;
    audio.klaxon(bank.rect.x0, bank.rect.y0);
    audio.weld(bank.vaultDoorRect.x0, bank.vaultDoorRect.y0);
    addCrime('scripted', {
        amount: Math.max(0.8, 2.0 - player.wanted),
        x: bank.vaultDoorRect.x0,
        y: bank.vaultDoorRect.y1
    });
    showBigBanner('CRACKING THE VAULT', 'HOLD THE LINE — 12 SECONDS', '#ffd400');
    updateHUD();
}

function completeDrill(bank) {
    if (!openVaultData(bank, false)) return;
    audio.vaultOpen(bank.vaultDoorRect.x0, bank.vaultDoorRect.y0);
    addCrime('scripted', {
        amount: Math.max(1.0, 3.0 - player.wanted),
        x: bank.vaultDoorRect.x0,
        y: bank.vaultDoorRect.y1
    });
    showBigBanner('VAULT OPEN!', '4 GOLD PALLETS — GRAB AND RUN', '#ffd400');
    updateHUD();
}

function collectLandmarkBundles(i) {
    if (!i.bundles) return;
    for (const b of i.bundles) {
        if (b.taken) continue;
        if (Math.hypot(player.x - b.x, player.y - b.y) >= 28) continue;
        b.taken = true;
        player.cash += b.amount;
        addScore(b.amount);
        spawnFloatingText(`+$${b.amount.toLocaleString('en-US')}`, b.x, b.y, '#ffd400');
        audio.cash();
        updateHUD();
    }
    if (i.kind === 'bank' && !i.looted && i.bundles.length && i.bundles.every((b) => b.taken)) {
        i.looted = true;
        i.lockdownUntil = simClock.now + 2 * worldClock.daySec;
        showBigBanner('CLEAN GETAWAY', 'VAULT EMPTIED — LOCKDOWN FOR 2 DAYS', '#ffd400');
    }
}

// --- PR 19: MALL / BANK ROSTER + BEHAVIOUR ---
function hydrateLandmark(i) {
    for (const slot of i.roster) {
        if (!slot.alive || slot.entity) continue;
        const p = newPed({
            x: slot.x,
            y: slot.y,
            angle: 0,
            speed: 0,
            color: slot.color,
            role: slot.job === 'guard' ? 'guard' : 'civilian',
            hair: slot.hair,
            skin: slot.skin,
            hp: slot.hp,
            panicTimer: 0,
            shootTimer: 0.6,
            store: i, // the generic street pass skips them; damagePed never dispatches medics for them
            job: slot.job
        });
        peds.push(p);
        slot.entity = p;
    }
}
function dehydrateLandmark(i) {
    for (const slot of i.roster) dehydrateSlot(slot);
}
function syncLandmark(i, dt) {
    for (const slot of i.roster) {
        const p = slot.entity;
        if (!p) continue;
        if (p.eid === 0) {
            if (p.hp <= 0) {
                slot.alive = false;
                slot.hp = 0;
            }
            slot.entity = null;
            continue;
        }
        if (p.hp <= 0) {
            slot.alive = false;
            slot.hp = 0;
            const k = peds.indexOf(p);
            if (k >= 0) peds.splice(k, 1);
            freePed(p);
            slot.entity = null;
            continue;
        }
        slot.hp = p.hp;
        slot.alive = true;
        landmarkAI(i, slot, p, dt);
    }
}
function landmarkAI(i, slot, p, dt) {
    p.hurtCd = Math.max(0, (p.hurtCd || 0) - dt);
    p.knockdownT = Math.max(0, (p.knockdownT || 0) - dt);
    if (p.knockdownT > 0) return;
    p.shootTimer = (p.shootTimer || 0) - dt;
    const distP = Math.hypot(player.x - p.x, player.y - p.y);
    const canSee = distP < 430 && hasLineOfSight(p.x, p.y, player.x, player.y);
    const canShoot = !playerIsDown();
    if (slot.job === 'guard' && i.hostile) {
        p.angle = Math.atan2(player.y - p.y, player.x - p.x);
        const hereIn = shopAt(p.x, p.y) === i;
        const targetIn = shopAt(player.x, player.y) === i;
        let go = p.angle;
        if (hereIn !== targetIn) {
            const wp = interiorEntryWaypoint(i, p.x, p.y, player.x, player.y);
            if (wp) go = Math.atan2(wp.y - p.y, wp.x - p.x);
        }
        if (!canSee || distP > 150 || hereIn !== targetIn) {
            const nx = p.x + Math.cos(go) * 110 * dt;
            const ny = p.y + Math.sin(go) * 110 * dt;
            if (!walkBlockedAt(nx, ny, 8)) {
                p.x = nx;
                p.y = ny;
            }
        }
        if (canSee && canShoot && distP < 380 && p.shootTimer <= 0) {
            p.shootTimer = 0.6;
            fireWeapon(p.x, p.y, p.angle, 1, false);
        }
        return;
    }
    if (slot.job === 'guard') {
        p.angle = distP < 130 ? Math.atan2(player.y - p.y, player.x - p.x) : p.angle;
        return;
    }
    if (i.hostile) {
        // civilian (shopper / teller): bolt for the nearest doorway
        const wp = nearestInteriorPortal(i, p.x, p.y, p.x, p.y);
        const tx = wp ? wp.outside.x : p.x;
        const ty = wp ? wp.outside.y : p.y;
        const a = Math.atan2(ty - p.y, tx - p.x);
        p.angle = a;
        const nx = p.x + Math.cos(a) * 130 * dt;
        const ny = p.y + Math.sin(a) * 130 * dt;
        if (!walkBlockedAt(nx, ny, 8)) {
            p.x = nx;
            p.y = ny;
        }
        return;
    }
    if (slot.job === 'teller') {
        p.angle = distP < 130 ? Math.atan2(player.y - p.y, player.x - p.x) : p.angle;
        return;
    }
    const wps = slot.waypoints;
    if (wps && wps.length) {
        const tgt = wps[slot.wp % wps.length];
        const dx = tgt.x - p.x;
        const dy = tgt.y - p.y;
        const d = Math.hypot(dx, dy);
        if (d < 14) slot.wp = (slot.wp + 1) % wps.length;
        else {
            const a = Math.atan2(dy, dx);
            p.angle = a;
            const nx = p.x + Math.cos(a) * 34 * dt;
            const ny = p.y + Math.sin(a) * 34 * dt;
            if (!walkBlockedAt(nx, ny, 8)) {
                p.x = nx;
                p.y = ny;
            }
        }
    }
}

function updateLandmarkCutaway(i, dt) {
    const r = i.rect;
    const th = i.cutPad ?? 14;
    let near;
    if (player.inCar) {
        // Driving: only the Galleria's smashable N/S atrium bays unfold the roof (plus the whole concourse once the
        // compact is through the glass), so a pass on the avenue never strips the block bare.
        const inside = player.x >= r.x0 && player.x <= r.x1 && player.y >= r.y0 && player.y <= r.y1;
        near = inside || (i.cutPadCar ? inMallCarLane(i) : false);
    } else near = player.x >= r.x0 - th && player.x <= r.x1 + th && player.y >= r.y0 - th && player.y <= r.y1 + th;
    i.cutA += ((near ? 0.06 : 1) - i.cutA) * Math.min(1, dt / 0.18);
}

// Is the player's car lined up with a smashable grand atrium bay, within a car length of that shell wall?
function inMallCarLane(i) {
    const r = i.rect;
    for (const p of i.portals) {
        if (p.car !== 'compact-smash') continue; // the 34 px flanking foot gates and the E/W doors stay roofed
        const half = (p.open.x1 - p.open.x0) / 2 + 30; // the 136 px portal plus a lane of run-up either side
        if (Math.abs(player.x - (p.open.x0 + p.open.x1) / 2) > half) continue;
        if (p.dir === 3 && player.y <= r.y0 && player.y >= r.y0 - i.cutPadCar) return true;
        if (p.dir === 1 && player.y >= r.y1 && player.y <= r.y1 + i.cutPadCar) return true;
    }
    return false;
}
function updateMall(i) {
    const now = simClock.now;
    for (const k of i.kiosks) if (k.taken && now >= (i.kioskCd[k.index] || 0)) k.taken = false;
    if (i.atmBroken && now >= (i.kioskCd[2] || 0)) {
        i.atmBroken = false;
        i.kiosks[2].hp = 60;
    }
    collectLandmarkBundles(i);
    if (!i.hostile && now - (player.lastFireAt ?? -9) < 0.4 && shopAt(player.x, player.y) === i) tripMallAlarm(i, 1.0);
}
function resetBank(bank) {
    dehydrateLandmark(bank);
    bank.vaultState = 'locked';
    bank.drillT = 0;
    bank.rearBreached = false;
    bank.lockdownUntil = 0;
    bank.looted = false;
    bank.hostile = false;
    bank.alarmT = 0;
    bank.state = 'open'; // un-seal the portals
    bank.bundles = [];
    for (const slot of bank.roster) {
        slot.alive = true;
        slot.hp = slot.maxHp;
        slot.entity = null;
    }
    // Yesterday's crime scene goes with the lockdown: scrub every decal + leftover casualty inside the bank.
    clearDecalsInRect(bank.rect.x0, bank.rect.y0, bank.rect.x1, bank.rect.y1);
    for (let i = emergency.casualties.length - 1; i >= 0; i--) {
        const q = emergency.casualties[i];
        if (q.x >= bank.rect.x0 && q.x <= bank.rect.x1 && q.y >= bank.rect.y0 && q.y <= bank.rect.y1)
            emergency.casualties.splice(i, 1);
    }
    markShopDirty(bank);
}
function updateBank(bank, now, dt) {
    // The armoured van hydrates in the rear alley when the player is near (zero RNG drift: createCar is wrapped in a
    // simRand save/restore, and it is absent during the far-away golden run, so that run's snapshot is untouched).
    const vd = Math.hypot(player.x - bank.vanSpot.x, player.y - bank.vanSpot.y);
    if (!bank.van && vd < 1500) {
        const st = simRandState();
        const c = createCar('armored_van', bank.vanSpot.x, bank.vanSpot.y, bank.vanSpot.angle, 'parked');
        setSimRandState(st);
        // a wreck bursts 3-4 $500 cash bags: spec.cashBags (see combat.destroyCar / loot.js spawnCashBags)
        addCar(c);
        bank.van = c;
    } else if (bank.van && vd > 2200 && !isOnScreen(bank.van.x, bank.van.y, 200)) {
        const k = cars.indexOf(bank.van);
        if (k >= 0) cars.splice(k, 1);
        freeCar(bank.van);
        bank.van = null;
    }
    const br = bank.blockRect;
    const inside = player.x >= br.x0 && player.x <= br.x1 && player.y >= br.y0 && player.y <= br.y1;
    if (
        bank.wasInside &&
        !inside &&
        !bank.lockdownUntil &&
        (bank.hostile || bank.vaultState !== 'locked' || bank.alarmT > 0 || bank.rearBreached)
    ) {
        // Successful heist: the player slipped out — police seal the crime scene for 2 in-game days.
        bank.state = 'robbed';
        bank.hostile = false;
        bank.alarmT = 0;
        bank.lockdownUntil = now + 2 * worldClock.daySec;
        clearDecalsInRect(bank.rect.x0, bank.rect.y0, bank.rect.x1, bank.rect.y1);
        markShopDirty(bank);
    }
    bank.wasInside = inside;
    if (bank.vaultState === 'drilling') {
        bank.drillT -= dt;
        bank.drillTick = (bank.drillTick || 0) + dt;
        if (bank.drillTick >= 1) {
            bank.drillTick -= 1;
            audio.weld(bank.vaultDoorRect.x0, bank.vaultDoorRect.y0);
        }
        if (bank.drillT <= 0) completeDrill(bank);
    }
    collectLandmarkBundles(bank);
    if (bank.lockdownUntil && now >= bank.lockdownUntil && !isOnScreen(bank.rect.x0, bank.rect.y0, 220))
        resetBank(bank);
    else if (!bank.hostile && now - (player.lastFireAt ?? -9) < 0.4 && shopAt(player.x, player.y) === bank) {
        bank.hostile = true;
        bank.alarmT = 3.6;
        audio.klaxon(bank.rect.x0, bank.rect.y0);
        addCrime('scripted', { amount: 1.0, x: bank.rect.x0, y: bank.rect.y0 });
    }
}

// Called from update.js every step, before the pedestrian pass owns the frame.
export function updateInteriors(dt) {
    const now = simClock.now;
    for (const shop of INTERIORS) {
        const c = shopCenter(shop);
        const distP = Math.hypot(player.x - c.x, player.y - c.y);
        const onScreen = isOnScreen(c.x, c.y, 220);
        if (shop.state !== 'robbed' && distP < HYDRATE_D) hydrate(shop);
        else if (distP > DEHYDRATE_D && !onScreen) {
            if (shop.needsShut) finalizeShut(shop);
            dehydrateShop(shop);
        }
        syncCrew(shop, dt);
        if (shop.alarmT > 0) shop.alarmT = Math.max(0, shop.alarmT - dt);
        if (shop.state === 'open' && !shop.hostile && now - (player.lastFireAt ?? -9) < 0.4 && distP < 340)
            triggerShoplarm(shop, shop.kind === 'gun_shop' ? 2 : undefined);
        if (shop.state === 'robbery') updateStickup(shop, dt);
        if (shop.needsShut && !inRect(player.x, player.y, shop.rect)) finalizeShut(shop);
        if (shop.state === 'robbed' && now >= shop.robUntil && !onScreen) reopenShop(shop);
        collectBundles(shop);
        updateCutaway(shop, dt);
    }
    // PR 19 set-pieces: hydrate/dehydrate their rosters, run their AI, tick the vault/ATM/kiosk clocks.
    for (const i of LANDMARK_INTERIORS) {
        const c = shopCenter(i);
        const distP = Math.hypot(player.x - c.x, player.y - c.y);
        const onScreen = isOnScreen(c.x, c.y, 220);
        if (distP < HYDRATE_D) hydrateLandmark(i);
        else if (distP > DEHYDRATE_D && !onScreen) dehydrateLandmark(i);
        syncLandmark(i, dt);
        if (i.kind === 'mall') updateMall(i);
        else updateBank(i, now, dt);
        updateLandmarkCutaway(i, dt);
    }
    updateSafehouses(dt);
    updateLowReady(now);
    updatePrompt();
}
