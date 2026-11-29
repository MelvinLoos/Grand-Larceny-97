import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';

// PR 17: live station rollout, return-to-base and restock. Every rig a station dispatches is the app's own parked
// object (no conjuring), it drives home when duty ends, and a lost rig refills its bay off screen.
async function setup() {
    const sim = await boot(1997);
    const fleetMod = await import('../src/sim/fleet.js');
    return { sim, fleet: fleetMod.fleet, fleetMod };
}

const near = (c, st) => Math.hypot(c.x - st.homeX, c.y - st.homeY) < 3;

describe('live civic station fleet', () => {
    it('wakes the parked engine, douses the fire, and drives back into its stall', async () => {
        const { sim, fleet } = await setup();
        const st = fleet.find((s) => s.kind === 'firehouse');
        const truck = st.car;
        expect(truck).toBeTruthy();
        expect(truck.typeKey).toBe('firetruck');
        expect(truck.aiMode).toBe('parked');

        const { player, emergency } = sim.state;
        player.x = st.mouthX;
        player.y = st.mouthY;
        const wreck = sim.entities.createCar('bumbler', st.mouthX + 220, st.mouthY, 0, 'parked');
        sim.entities.addCar(wreck);
        wreck.hp = 0;
        wreck.sunk = false;
        wreck.burnT = 40;
        emergency.fireCd = 0;
        emergency.scanT = 0.01;
        sim.tick(4);

        // the ACTUAL parked engine rolled out (same object, no fresh spawn)
        expect(st.car).toBe(truck);
        expect(truck.aiMode).toBe('rescue');
        expect(truck.sirenOn).toBe(true);

        // it reaches the blaze and douses it
        for (let i = 0; i < 60 * 30 && wreck.burnT > 0; i++) sim.tick(1);
        expect(wreck.burnT).toBeLessThanOrEqual(0);
        // the fire is out: clear the now-inert hull so it is not an artificial roadblock for the drive home
        const wi = sim.state.cars.indexOf(wreck);
        if (wi >= 0) sim.state.cars.splice(wi, 1);

        // force the job to end, then watch it drive home and re-park
        if (truck.rescue) truck.rescue.age = 95;
        let parked = false;
        for (let i = 0; i < 60 * 30 && !parked; i++) {
            sim.tick(1);
            if (truck.aiMode === 'parked') parked = true;
        }
        expect(parked).toBe(true);
        expect(near(truck, st)).toBe(true);
        expect(truck.driver).toBe(false);
        expect(st.car).toBe(truck);
    }, 120000);

    it('rolls out the parked ER ambulance and returns it to its bay', async () => {
        const { sim, fleet } = await setup();
        const st = fleet.find((s) => s.kind === 'hospital');
        const amb = st.car;
        expect(amb).toBeTruthy();
        expect(amb.typeKey).toBe('ambulance');

        const { player, emergency } = sim.state;
        player.x = st.mouthX;
        player.y = st.mouthY;
        player.wanted = 0;
        emergency.casualties.push({ x: st.mouthX + 40, y: st.mouthY, age: 0, claimed: false });
        emergency.ambulanceCd = 0;
        emergency.singleCd = 0;
        emergency.scanT = 0.01;
        sim.tick(4);

        expect(st.car).toBe(amb);
        expect(amb.aiMode).toBe('rescue');

        if (amb.rescue) amb.rescue.age = 95;
        let parked = false;
        for (let i = 0; i < 60 * 20 && !parked; i++) {
            sim.tick(1);
            if (amb.aiMode === 'parked') parked = true;
        }
        expect(parked).toBe(true);
        expect(near(amb, st)).toBe(true);
        expect(st.car).toBe(amb);
    }, 120000);

    it('opens the motor-pool gate, rolls out the parked cruiser, and returns it to the stall', async () => {
        const { sim, fleet } = await setup();
        const st = fleet.find((s) => s.kind === 'precinct');
        const cruiser = st.car;
        expect(cruiser).toBeTruthy();
        expect(cruiser.typeKey).toBe('police');

        const { player, cars } = sim.state;
        player.x = st.gateMid.x;
        player.y = st.gateMid.y + 800; // on the avenue outside the yard, far enough not to get arrested
        // make the parked cruiser the only candidate: banish every other cruiser far away
        for (const c of cars) if (c !== cruiser && c.typeKey === 'police') ((c.x += 9000), (c.y += 9000));

        sim.heat.clearHeat();
        sim.heat.addCrime('scripted', { amount: 1 });

        let woken = false;
        let gateOpen = false;
        for (let i = 0; i < 60 * 12 && !(woken && gateOpen); i++) {
            sim.tick(1);
            if (cruiser.aiMode === 'police') woken = true;
            if (st.gates.some((g) => g.open)) gateOpen = true;
        }
        expect(woken).toBe(true);
        expect(st.car).toBe(cruiser);
        expect(cruiser.driver).toBe(true);
        expect(cruiser.crewCount).toBe(2);
        expect(gateOpen).toBe(true); // the arm lifted as the cruiser crossed it

        sim.heat.clearHeat(); // stand down mid-pursuit
        let parked = false;
        for (let i = 0; i < 60 * 40 && !parked; i++) {
            sim.tick(1);
            if (cruiser.aiMode === 'parked') parked = true;
        }
        expect(parked).toBe(true);
        expect(near(cruiser, st)).toBe(true);
        expect(st.gates.every((g) => !g.open)).toBe(true); // gate shut again once docked
        expect(st.car).toBe(cruiser);
    }, 120000);

    it('restocks a stolen/burned rig once it is lost, off screen', async () => {
        const { sim, fleet, fleetMod } = await setup();
        const st = fleet.find((s) => s.kind === 'firehouse');
        const truck = st.car;
        const { player } = sim.state;

        // steal it
        player.x = truck.x;
        player.y = truck.y;
        player.inCar = truck;
        truck.aiMode = 'player';
        truck.driver = true;
        fleetMod.updateFleet(1 / 60);
        expect(st.car).toBe(null);
        expect(st.restockT).toBeGreaterThan(50);

        // abandon it (and the player) far from the bay, then let the refill clock run out
        truck.x = 100;
        truck.y = 100;
        player.x = 100;
        player.y = 100;
        for (let i = 0; i < 70 * 60 && !st.car; i++) fleetMod.updateFleet(1 / 60);

        expect(st.car).toBeTruthy();
        expect(st.car).not.toBe(truck);
        expect(st.car.id).not.toBe(truck.id);
        expect(st.car.typeKey).toBe('firetruck');
        expect(st.car.aiMode).toBe('parked');
        expect(near(st.car, st)).toBe(true);
    }, 60000);
});
