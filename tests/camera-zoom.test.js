import { describe, expect, it } from 'vitest';
import { boot } from './harness.js';
import { driveZoomTarget, footZoomTarget, nextZoom } from '../src/camera-zoom.js';

// PR 20B: idle framing is close, and both foot + vehicle zoom open out proportionally to actual speed. These are pure
// target functions; the sim test at the bottom proves the smoothed camera returns home when the player stops walking.
const DESKTOP = 900; // 1440x900 short axis
const PHONE_SHORT = 390; // 390x844 portrait and 844x390 landscape share the short axis
const TEST_SHORT = 600; // the node harness view (state.js defaults)

const ORDER = (idle, walking, slowDrive, topDrive) => {
    expect(idle).toBeGreaterThan(walking);
    expect(walking).toBeGreaterThan(slowDrive);
    expect(slowDrive).toBeGreaterThan(topDrive);
};

describe('speed-driven zoom targets', () => {
    it('desktop: idle > half-pace walk > slow drive > top-speed drive', () => {
        const idle = footZoomTarget(DESKTOP, 0);
        const walking = footZoomTarget(DESKTOP, 82.5); // half walking pace
        const slowDrive = driveZoomTarget(DESKTOP, 0.15 * 540); // 15% throttle
        const topDrive = driveZoomTarget(DESKTOP, 540);
        ORDER(idle, walking, slowDrive, topDrive);
        expect(idle).toBeCloseTo(1.34, 5);
        expect(driveZoomTarget(DESKTOP, 0)).toBeCloseTo(1.14, 5);
        expect(topDrive).toBeCloseTo(0.42, 5);
    });

    it('phone portrait & landscape: same ordering, with short-axis spans', () => {
        for (const short of [PHONE_SHORT]) {
            const idle = footZoomTarget(short, 0);
            const walking = footZoomTarget(short, 82.5);
            const slowDrive = driveZoomTarget(short, 0.15 * 540);
            const topDrive = driveZoomTarget(short, 540);
            ORDER(idle, walking, slowDrive, topDrive);
            expect(idle * 560).toBeCloseTo(short, 5); // idle = short / MIN_SPAN_FOOT_IDLE
            expect(topDrive * 1650).toBeCloseTo(short, 5); // top drive = short / MIN_SPAN_DRIVE_TOP
            expect(topDrive).toBeGreaterThan(0.2); // still above the absolute safety floor
        }
    });

    it('a parked car starts close, and indoors is closer than outside (mall excluded by inShopRectAt)', () => {
        expect(driveZoomTarget(DESKTOP, 0)).toBeLessThan(footZoomTarget(DESKTOP, 0));
        expect(footZoomTarget(DESKTOP, 0, true)).toBeGreaterThan(footZoomTarget(DESKTOP, 0));
        expect(footZoomTarget(DESKTOP, 0, true)).toBeCloseTo(1.38, 5);
        // indoor still opens out when sprinting through a shop
        expect(footZoomTarget(DESKTOP, FOOT_RUN_SPEED, true)).toBeLessThan(footZoomTarget(DESKTOP, 0, true));
    });

    it('is monotonic in speed and finite at every short-axis size', () => {
        for (const short of [320, 390, 600, 900, 1200]) {
            let prev = Infinity;
            for (let v = 0; v <= 600; v += 25) {
                const z = driveZoomTarget(short, v);
                expect(Number.isFinite(z)).toBe(true);
                expect(z).toBeLessThanOrEqual(prev + 1e-9);
                prev = z;
            }
            prev = Infinity;
            for (let v = 0; v <= 200; v += 10) {
                const z = footZoomTarget(short, v);
                expect(Number.isFinite(z)).toBe(true);
                expect(z).toBeLessThanOrEqual(prev + 1e-9);
                prev = z;
            }
        }
    });

    it('asymmetric smoothing: zoom out fast, zoom in after a hold', () => {
        const fast = nextZoom(1.0, 0.42, 1 / 60, 0);
        expect(fast.zoom).toBeLessThan(1.0 - (1.0 - 0.42) * 0.05); // ~7% of the gap in one frame
        expect(fast.hold).toBe(0);

        const held = nextZoom(0.5, 1.34, 1 / 60, 0);
        expect(held.zoom).toBe(0.5); // hold before easing back in
        expect(held.hold).toBeCloseTo(1 / 60, 9);
        const easedIn = nextZoom(0.5, 1.34, 1 / 60, 0.25);
        expect(easedIn.zoom).toBeGreaterThan(0.5);
        expect(easedIn.zoom).toBeLessThan(0.5 + (1.34 - 0.5) * 0.05); // lazy, not a snap
    });
});

describe('camera returns to idle framing after walking', () => {
    it('walk -> stop: footSpeed decays and camera.zoom climbs back to the idle target', async () => {
        const sim = await boot(1997);
        const { camera, keys, player } = sim.state;
        const idle = footZoomTarget(TEST_SHORT, 0, false);
        expect(camera.zoom).toBeCloseTo(idle, 6); // populateWorld starts at the idle framing

        const startY = player.y;
        sim.tick(90, (i) => (keys.KeyW = i < 60)); // walk north for a second, then release
        expect(player.y).toBeLessThan(startY); // actually moved
        expect(camera.zoom).toBeLessThan(idle - 0.02); // opened out with speed
        expect(camera.footSpeed).toBeGreaterThan(1);

        sim.tick(240, () => {}); // stand still for 4 seconds
        expect(camera.footSpeed).toBe(0); // the damper snaps tiny speeds to zero
        expect(camera.zoom).toBeCloseTo(idle, 2); // and the camera comes all the way home
    });

    it('mall concourse is NOT an indoor nook; the bank and shops are', async () => {
        await boot(1997, { populate: false });
        const { inShopRectAt } = await import('../src/interiors.js');
        const { LANDMARK_INTERIORS } = await import('../src/interiors.js');
        const mall = LANDMARK_INTERIORS.find((i) => i.kind === 'mall');
        const bank = LANDMARK_INTERIORS.find((i) => i.kind === 'bank');
        expect(inShopRectAt((mall.rect.x0 + mall.rect.x1) / 2, (mall.rect.y0 + mall.rect.y1) / 2)).toBe(false);
        expect(inShopRectAt((bank.rect.x0 + bank.rect.x1) / 2, (bank.rect.y0 + bank.rect.y1) / 2)).toBe(true);
    });
});

const FOOT_RUN_SPEED = 165;
