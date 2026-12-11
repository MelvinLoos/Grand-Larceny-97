import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { vi } from 'vitest';

// --- THE FROZEN PLACEHOLDER CAMPAIGN ---
// tests/fixtures/campaign/ is a byte-for-byte copy of the original demo campaign (act1.pinkslip / hookline / skyrun, mama-volta,
// cousin-ricky, the-dentist, faction.volta / faction.dentist and their demo world rules + favors). The engine tests that were
// written against it keep exercising it here, so replacing src/data with the real story can never weaken them.

export const FIXTURE_DIR = fileURLToPath(new URL('../fixtures/campaign/', import.meta.url));

export const readFixture = (/** @type {string} */ rel) => JSON.parse(readFileSync(join(FIXTURE_DIR, rel), 'utf8'));

/** @returns {Record<string, any>} mission id -> raw mission file */
export function fixtureMissions() {
    const dir = join(FIXTURE_DIR, 'missions');
    const out = /** @type {Record<string, any>} */ ({});
    for (const f of readdirSync(dir)
        .filter((n) => n.endsWith('.json'))
        .sort()) {
        const m = JSON.parse(readFileSync(join(dir, f), 'utf8'));
        out[m.id] = m;
    }
    return out;
}

/** The raw files exactly as buildCampaign / validateCampaign take them (fresh copies each call: tests mutate them). */
export function fixtureRaw() {
    return {
        npcs: readFixture('npcs.json'),
        flags: readFixture('flags.json'),
        factions: readFixture('factions.json'),
        missions: fixtureMissions(),
        world: readFixture('world.json'),
        favors: readFixture('favors.json')
    };
}

/**
 * Makes everything the game imports from src/data (the CONTACTS / registry campaign and the shipped world rules) resolve to the
 * fixture. Call it at the top level of a test file, BEFORE the first boot(): vi.doMock is not hoisted, and the registrations
 * survive the vi.resetModules() that boot() performs, so every fresh module graph sees the fixture.
 */
export function mockFixtureCampaign() {
    vi.doMock('../../src/sim/missions/campaign.js', async () => {
        const { buildCampaign } = await import('../../src/sim/missions/load.js');
        const { npcs, flags, factions, missions } = fixtureRaw();
        return { CAMPAIGN: buildCampaign({ npcs, flags, factions, missions }) };
    });
    vi.doMock('../../src/data/world.json', () => ({ default: readFixture('world.json') }));
    vi.doMock('../../src/data/favors.json', () => ({ default: readFixture('favors.json') }));
}
