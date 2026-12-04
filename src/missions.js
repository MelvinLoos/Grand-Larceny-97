import { audio } from './sim/audio.js';
import { LANDMARKS } from './city.js';
import { PHONE_RING_PERIOD, PHONE_RING_ON, WIDX, addAmmo } from './config.js';
import { pedLook } from './palette.js';
import { addCar, createCar } from './entities.js';
import { addCrime, clearHeat } from './heat.js';
import { addScore, showBigBanner, showPager, spawnFloatingText, updateHUD } from './feedback.js';
import { cars, mission, payphones, peds, player } from './state.js';
import { freeCar } from './ecs/cars.js';
import { newPed } from './ecs/peds.js';

// A retried mission must never leave its old vehicle behind: it would stack on the new one at the same spot
function clearMissionCars() {
    for (let i = cars.length - 1; i >= 0; i--) {
        if (cars[i].missionCar && cars[i] !== player.inCar) freeCar(cars.splice(i, 1)[0]);
    }
}

// --- PAYPHONE MISSIONS ---
export function startPayphoneMission(phone) {
    audio.hushPhones();
    audio.cash();
    const mIdx = mission.completedCount % 3;
    mission.active = true;
    mission.alerted = false;
    clearMissionCars();

    if (mIdx === 0) {
        // Mission 1: Hot Car Delivery (parked in a Midtown gang courtyard)
        mission.type = 'steal_deliver';
        mission.kind = 'goto';
        mission.stage = 1;
        const hotCar = createCar('hellcrab', LANDMARKS.missions.hotCar.x, LANDMARKS.missions.hotCar.y, 0, 'parked');
        hotCar.color = '#e2559b'; // Neon Pink Boss GTS
        hotCar.missionCar = true;
        addCar(hotCar);
        mission.targetEntity = hotCar;
        mission.targetX = hotCar.x;
        mission.targetY = hotCar.y;
        mission.title = 'STEAL THE PINK HELLCRAB GTS IN MIDTOWN!';
        showBigBanner('NEW JOB: STEAL THE PINK HELLCRAB', 'FOLLOW THE GOLD ARROW TO MIDTOWN', '#ffd400', 'job');
        showPager('MAMA VOLTA: STEAL THE PINK HELLCRAB GTS IN MIDTOWN & BRING IT TO THE HARBOR YARD!');
    } else if (mIdx === 1) {
        // Mission 2: Take Out Rival Syndicate Boss + Guards (on the Financial Plaza)
        mission.type = 'assassinate';
        mission.kind = 'kill';
        mission.stage = 1;
        const bx = LANDMARKS.missions.boss.x;
        const by = LANDMARKS.missions.boss.y;
        const boss = newPed({
            x: bx,
            y: by,
            angle: 0,
            speed: 70,
            color: '#b8322a',
            role: 'boss',
            ...pedLook('boss'),
            hp: 130,
            panicTimer: 0,
            shootTimer: 0.4
        });
        peds.push(boss);
        // Two bodyguards
        for (let g = -1; g <= 1; g += 2) {
            peds.push(
                newPed({
                    x: bx + g * 35,
                    y: by + 25,
                    angle: 0,
                    speed: 85,
                    color: '#7f1d1d',
                    role: 'guard',
                    ...pedLook('guard'),
                    hp: 65,
                    panicTimer: 0,
                    shootTimer: 0.5
                })
            );
        }
        mission.targetEntity = boss;
        mission.targetX = bx;
        mission.targetY = by;
        mission.title = 'ELIMINATE THE RIVAL CAPO IN DOWNTOWN FINANCIAL!';
        showBigBanner(
            'NEW JOB: TAKE OUT THE RIVAL CAPO',
            'FOLLOW THE RED ARROW TO THE FINANCIAL PLAZA',
            '#d23a2a',
            'job'
        );
        showPager('THE DENTIST: THE RIVAL CAPO IS ON THE FINANCIAL PLAZA. TIME FOR AN EXTRACTION.');
    } else {
        // Mission 3: Armored Van Destruction (cruising cleanly in eastbound lane)
        mission.type = 'destroy_car';
        mission.kind = 'kill';
        mission.stage = 1;
        // the armored_van archetype carries its own hull, armor and cash-bag burst (spec.cashBags)
        const armored = createCar(
            'armored_van',
            LANDMARKS.missions.vanSpawn.x,
            LANDMARKS.missions.vanSpawn.y,
            0,
            'traffic'
        );
        armored.missionCar = true;
        addCar(armored);
        mission.targetEntity = armored;
        mission.targetX = armored.x;
        mission.targetY = armored.y;
        mission.title = 'BLOW UP THE GOLD ARMORED VAN!';
        player.ammo[WIDX.rocket] = addAmmo(player, WIDX.rocket, 5); // Bonus rockets!
        showBigBanner('NEW JOB: BLOW UP THE ARMORED VAN', 'FOLLOW THE RED ARROW — +5 ROCKETS', '#d23a2a', 'job');
        showPager('COUSIN RICKY: BLOW UP THE GOLD ARMORED VAN! (+5 ROCKETS)');
    }
    updateHUD();
}

export function updateMission(dt) {
    // Ringing payphone check when not in a mission
    if (!mission.active) {
        for (const ph of payphones) {
            ph.ringPhase += dt;
            const dist = Math.hypot(player.x - ph.x, player.y - ph.y);
            // soft double-ring every PHONE_RING_PERIOD; distance gain + panning come from the audio manager
            const ringing = ph.ringPhase % PHONE_RING_PERIOD < PHONE_RING_ON;
            if (ringing && !ph.wasRinging) audio.phoneRing(ph.x, ph.y);
            ph.wasRinging = ringing;
            if (!player.inCar && dist < 44 && player.deadTimer <= 0) {
                startPayphoneMission(ph);
                break;
            }
        }
        return;
    }

    // Active Mission Logic
    if (mission.type === 'steal_deliver') {
        const car = mission.targetEntity;
        if (!car || car.hp <= 0) {
            mission.active = false;
            showBigBanner('MISSION FAILED!', 'THE TARGET VEHICLE WAS DESTROYED', '#d23a2a');
            updateHUD();
            return;
        }
        if (mission.stage === 1) {
            mission.targetX = car.x;
            mission.targetY = car.y;
            if (player.inCar === car) {
                mission.stage = 2;
                mission.targetX = LANDMARKS.missions.drop.x;
                mission.targetY = LANDMARKS.missions.drop.y;
                mission.title = 'DELIVER CAR TO THE HARBOR YARD DROP-OFF!';
                showBigBanner('DELIVER IT', 'FOLLOW THE GOLD ARROW TO THE HARBOR YARD', '#ffd400', 'job');
                // Intro pacing: one star on the first run, a little more once you know the ropes
                addCrime('scripted', {
                    amount: mission.completedCount === 0 ? 1 : 1.5 + Math.min(1, mission.completedCount * 0.15)
                });
                showPager(
                    "CAR ALARM! NBPD IS SENDING A CRUISER - LOSE 'EM IN THE ALLEYS & DELIVER TO THE HARBOR YARD!"
                );
                updateHUD();
            }
        } else if (mission.stage === 2) {
            if (player.inCar === car && Math.hypot(car.x - mission.targetX, car.y - mission.targetY) < 95) {
                completeMission(10000);
            }
        }
    } else if (mission.type === 'assassinate') {
        const boss = mission.targetEntity;
        if (!boss || boss.hp <= 0) {
            completeMission(15000);
        } else {
            mission.targetX = boss.x;
            mission.targetY = boss.y;
        }
    } else if (mission.type === 'destroy_car') {
        const van = mission.targetEntity;
        if (!van || van.hp <= 0) {
            completeMission(20000);
        } else {
            if (!mission.alerted && van.hp < van.maxHp) {
                // Armored guards radio it in: scripted heat that pushes later runs into roadblock territory
                mission.alerted = true;
                addCrime('scripted', { amount: mission.completedCount >= 3 ? 3 : 2.5 });
                showPager('THE VAN CALLED IT IN! COPS ARE INBOUND - KEEP HITTING IT!');
            }
            mission.targetX = van.x;
            mission.targetY = van.y;
        }
    }
}

export function completeMission(reward) {
    mission.active = false;
    mission.alerted = false;
    mission.completedCount++;
    clearHeat();
    spawnFloatingText('HEAT CLEARED!', player.x, player.y - 56, '#7fb2f0', 1.3);
    player.multiplier = Math.min(9, player.multiplier + 1);
    addScore(reward, player.x, player.y - 30, 'MISSION');
    player.cash += reward; // flat payphone payout ($), NOT multiplied by the mayhem combo
    spawnFloatingText(`+$${reward.toLocaleString('en-US')}`, player.x, player.y - 52, '#ffd400', 1.2);
    audio.cash();
    showBigBanner(
        'MISSION COMPLETE!',
        `HEAT CLEARED! +$${reward.toLocaleString('en-US')} CASH • +${Math.round(reward * player.multiplier).toLocaleString('en-US')} PTS`,
        '#ffd400'
    );
    showPager('NICE WORK KID! ANSWER ANOTHER PAYPHONE FOR MORE WORK!');
    updateHUD();
}
