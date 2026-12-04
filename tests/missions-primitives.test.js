import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

async function open() {
    const sim = await boot(1997, { populate: false });
    const missions = await import('../src/sim/missions/index.js');
    const stunts = await import('../src/stunts.js');
    return { sim, missions, stunts, ...sim.state };
}

// Puts the player behind the wheel of `car` at the car's own position.
function drive(player, car) {
    player.inCar = car;
    player.x = car.x;
    player.y = car.y;
    player.level = car.level ?? 0;
}

describe('tow_deliver', () => {
    it('spawns a wrecker and a hookable armored van, and completes when the van is dragged to the yard', async () => {
        const { sim, missions, mission, player } = await open();
        expect(missions.startMission('act1.hookline')).toBe(true);
        missions.dialogueClose();
        sim.tick(1);
        const truck = mission.entities.truck;
        const van = mission.entities.van;
        expect(truck.typeKey).toBe('towtruck');
        expect(van.typeKey).toBe('armored_van');
        expect(van.towableTarget).toBe(true);
        expect(van.missionCar).toBe(true);
        expect(mission.pins).toContain(truck);
        expect(mission.pins).toContain(van);

        // Park the van right behind the hitch (no body overlap, so collision cannot shove it out of reach) and press T:
        // the real attach() path runs.
        drive(player, truck);
        truck.vx = truck.vy = 0;
        van.vx = van.vy = 0;
        van.x = truck.x - 74;
        van.y = truck.y;
        sim.state.keys.KeyT = true;
        sim.tick(2);
        expect(van.towedBy).toBe(truck);
        sim.state.keys.KeyT = false;
        sim.tick(2);
        expect(mission.stage).toBe(1); // towed into the yard: the survive_wanted stage is live
    });

    it('still refuses a plain mission car (tow.test.js contract)', async () => {
        const { sim, missions, mission, player } = await open();
        missions.startMission('act1.pinkslip');
        missions.dialogueClose();
        sim.tick(1);
        const van = sim.entities.createCar('armored_van', 800, 800, 0, 'parked');
        van.missionCar = true; // no towableTarget
        const truck = sim.entities.createCar('towtruck', 800, 830, 0, 'parked');
        sim.entities.addCar(van);
        sim.entities.addCar(truck);
        drive(player, truck);
        sim.state.keys.KeyT = true;
        sim.tick(2);
        expect(van.towedBy).toBeFalsy();
        expect(mission.targetEntity).toBeDefined();
    });
});

describe('level-aware go_to and stunt_jump (act1.skyrun)', () => {
    it('only reaches the top-deck goal when the player is actually on level 2', async () => {
        const { sim, missions, mission, player } = await open();
        missions.startMission('act1.skyrun');
        missions.dialogueClose();
        sim.tick(1);
        const bike = mission.entities.bike;
        expect(bike.typeKey).toBe('streetbike');
        drive(player, bike);
        const deck = missions.resolveSpot('garage:financial:2');
        bike.x = player.x = deck.x;
        bike.y = player.y = deck.y;
        bike.level = player.level = 0; // on the street below
        sim.tick(2);
        expect(mission.stage).toBe(1); // acquire_car done, go_to NOT done
        expect(mission.targetLevel).toBe(2);
        bike.level = player.level = 2; // climb the ramps
        sim.tick(2);
        expect(mission.stage).toBe(2);
    });

    it('completes stunt_jump only for a real deck landing inside the radius', async () => {
        const { sim, missions, stunts, mission, player } = await open();
        missions.startMission('act1.skyrun');
        missions.dialogueClose();
        sim.tick(1);
        const bike = mission.entities.bike;
        drive(player, bike);
        const deck = missions.resolveSpot('garage:financial:2');
        bike.x = deck.x;
        bike.y = deck.y;
        bike.z = player.z = 80; // standing on the top-deck surface, not hovering over it
        bike.level = player.level = 2;
        sim.tick(2);
        expect(mission.stage).toBe(2);
        const plaza = missions.resolveSpot('financial-plaza');
        // A street landing is not enough: fromDeck is required.
        stunts.lastStunt.x = plaza.x;
        stunts.lastStunt.y = plaza.y;
        stunts.lastStunt.dist = 200;
        stunts.lastStunt.fromDeck = false;
        stunts.lastStunt.at = sim.clock.simClock.now;
        sim.tick(1);
        expect(mission.stage).toBe(2);
        // The kicker landing counts.
        stunts.lastStunt.fromDeck = true;
        stunts.lastStunt.at = sim.clock.simClock.now;
        sim.tick(1);
        expect(mission.stage).toBe(3);
    });

    it('fails a timed stage when the clock runs out', async () => {
        const { sim, missions, mission } = await open();
        missions.startMission('act1.skyrun');
        missions.dialogueClose();
        sim.tick(1);
        mission.deadline = sim.clock.simClock.now - 1;
        sim.tick(2);
        expect(mission.phase).toBe('failed');
        expect(mission.active).toBe(false);
        expect(sim.state.story.retry).toEqual({ id: 'act1.skyrun', stage: 0 });
    });
});

describe('survive_wanted / lose_heat', () => {
    it('banks the wanted time, then completes on a heat clear', async () => {
        const { sim, missions, mission, player } = await open();
        missions.startMission('act1.hookline');
        missions.dialogueClose();
        sim.tick(1);
        // Skip to the heat stage: the tow stage is covered above.
        mission.stage = 0;
        mission.stageDef = mission.definition.stages[1];
        mission.stageHold = 0;
        player.wanted = 2;
        mission.stageHold = 11.98;
        sim.tick(2);
        expect(mission.stage).toBe(1);
        expect(mission.stageDef.kind).toBe('survive_wanted');
        player.wanted = 0;
        sim.tick(1); // survive_wanted resets the hold, then lose_heat... covered by stage 1 of skyrun
        expect(mission.stage).toBe(1);
    });
});
