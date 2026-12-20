import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// playwright.studio.config.js points the Studio at a throwaway copy of tests/fixtures/campaign
const DATA = process.env.STUDIO_DATA_DIR;
const MISSION = `${DATA}/missions/act1.pinkslip.json`;
const FILES = ['missions/act1.pinkslip.json', 'world.json', 'favors.json', 'npcs.json'].map((f) => `${DATA}/${f}`);
let originals;

// The save tests really write the data dir; whatever happens, every file goes back byte for byte.
const restore = () => FILES.forEach((f, i) => writeFileSync(f, originals[i]));
test.beforeAll(() => {
    originals = FILES.map((f) => readFileSync(f));
});
test.afterEach(restore); // every test starts from the shipped files
test.afterAll(restore);

async function openPinkslip(page) {
    await page.goto('/');
    const node = page.locator('.react-flow__node[data-id="act1.pinkslip"]');
    await expect(node).toBeVisible();
    await node.dblclick();
    await expect(page.locator('.react-flow__node[data-id="steal"]')).toBeVisible();
}

test('shows the campaign graph, then a mission step DAG with a fixed ENTRY node', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    for (const id of ['act1.pinkslip', 'act1.hookline', 'act1.skyrun']) {
        await expect(page.locator(`.react-flow__node[data-id="${id}"]`)).toBeVisible();
    }
    await expect(page.locator('.react-flow__edge')).toHaveCount(3); // pinkslip->hookline (requires + auto-chain), hookline->skyrun
    await openPinkslip(page);
    await expect(page.locator('.react-flow__node[data-id="__entry"]')).toContainText('ENTRY');
    await expect(page.locator('.react-flow__node[data-id="deliver"]')).toContainText('deliver_vehicle');
    await expect(page.getByTestId('error-count')).toHaveText('0');
    expect(errors).toEqual([]);
});

test('edits a step objective, saves it to disk, and missions:graph:check still passes', async ({ page }) => {
    await openPinkslip(page);
    await page.locator('.react-flow__node[data-id="steal"]').click();
    const objective = page.getByLabel('objective').first();
    await objective.fill('STEAL THE PINK HELLCRAB (E2E EDIT)');
    await expect(page.getByTestId('save')).toBeEnabled();
    await page.getByTestId('save').click();
    await expect(page.getByTestId('message')).toContainText('Saved 1 file');

    const onDisk = JSON.parse(readFileSync(MISSION, 'utf8'));
    expect(onDisk.steps.nodes.steal.objective).toBe('STEAL THE PINK HELLCRAB (E2E EDIT)');
    const out = execFileSync('node', ['scripts/missions-graph.mjs', '--check'], {
        cwd: ROOT,
        encoding: 'utf8',
        env: { ...process.env, STUDIO_DATA_DIR: DATA, STUDIO_DOCS_FILE: process.env.STUDIO_DOCS_FILE }
    });
    expect(out).toContain('storyline: ok');
});

test('a Phase 4 archetype no longer blocks going live', async ({ page }) => {
    await openPinkslip(page);
    await page.locator('.react-flow__node[data-id="deliver"]').click();
    await page.locator('.inspector').getByLabel('type').first().selectOption('escort');
    // escort is implemented: whatever else it reports, it is never "unimplemented"
    await expect(page.locator('.problems')).not.toContainText('unimplemented-step');
    // the live/draft toggle offers live and lists no blockers
    await page.locator('.react-flow__pane').click({ position: { x: 5, y: 300 } });
    await page.locator('.seg button', { hasText: 'draft' }).click();
    await expect(page.locator('.seg button', { hasText: 'live' })).toBeEnabled();
    await expect(page.locator('.blockers')).toHaveCount(0);
    await page.locator('.seg button', { hasText: 'live' }).click();
    await expect(page.locator('.seg button.on', { hasText: 'live' })).toBeVisible();
});

test('registry tabs: flags can be registered, NPCs and factions are inspectable', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'Flags' }).click();
    await expect(page.getByText('faction.volta')).toBeVisible();
    await page.getByLabel('new flag key').fill('e2e.scratch');
    await page.getByRole('button', { name: '+ add flag' }).click();
    await expect(page.getByText('e2e.scratch')).toBeVisible();
    await page.getByRole('button', { name: 'NPCs' }).click();
    await expect(page.getByRole('heading', { name: 'mama-volta' })).toBeVisible();
    await page.getByRole('button', { name: 'Factions' }).click();
    await expect(page.locator('tbody tr', { hasText: 'dentist' }).locator('input').first()).toHaveValue('THE DENTIST');
    // nothing was saved: the registry on disk is untouched
    expect(readFileSync(`${DATA}/flags.json`, 'utf8')).not.toContain('e2e.scratch');
});

test('map picker: Pick on map rewrites a step location; the scrubber and portraits render', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openPinkslip(page);
    await page.locator('.react-flow__node[data-id="deliver"]').click();
    await page.getByTestId('pick-on-map').first().click();
    const map = page.getByTestId('map-canvas');
    await expect(map).toBeVisible({ timeout: 30_000 });
    // the baked city is not blank
    const painted = await map.evaluate((c) => {
        const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
        let n = 0;
        for (let i = 0; i < d.length; i += 4 * 97) if (d[i + 3] && (d[i] || d[i + 1] || d[i + 2])) n++;
        return n;
    });
    expect(painted).toBeGreaterThan(100);
    // Alt+click = raw tile (no landmark snap)
    const box = await map.boundingBox();
    await page.keyboard.down('Alt');
    await page.mouse.click(box.x + box.width * 0.25, box.y + box.height * 0.25);
    await page.keyboard.up('Alt');
    await expect(page.getByTestId('save')).toContainText('(1)');
    await expect(page.locator('.loc select').first()).toHaveValue('tile');
    // undo restores the original reference
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.getByTestId('save')).not.toContainText('(');
    // scrubber
    await page.getByTestId('scrubber').locator('input[type=checkbox]').check();
    await page.getByTestId('scrubber').locator('input[type=range]').fill('22');
    await expect(page.getByTestId('scrubber')).toContainText('22:00');
    // the map is a centred panel over the canvas: close it to reach the graph again
    await page.getByTestId('map-panel').getByRole('button', { name: '✕' }).click();
    // dialogue nodes carry a portrait canvas
    await page.getByRole('button', { name: 'Dialogues' }).click();
    await expect(page.locator('.react-flow__node .portrait').first()).toBeVisible();
    expect(errors).toEqual([]);
});

test('a validator issue turns the exact inspector field red', async ({ page }) => {
    await openPinkslip(page);
    await page.locator('.react-flow__node[data-id="deliver"]').click();
    await page.locator('.loc select').nth(1).selectOption('');
    await expect(page.locator('.field.has-err').first()).toContainText('at');
    await page.getByRole('button', { name: 'Undo' }).click();
    await expect(page.locator('.field.has-err')).toHaveCount(0);
});

// ---- live co-editing: another process (an MCP agent, an editor) writes a file while the Studio is open ----------------
const externalWrite = (from, to) => writeFileSync(MISSION, readFileSync(MISSION, 'utf8').replace(from, to));
const OBJ = 'STEAL THE PINK HELLCRAB GTS IN MIDTOWN!';

test('an external write to a clean file shows up live, without a reload and without a notice', async ({ page }) => {
    await openPinkslip(page);
    await page.evaluate(() => (window.__noReload = true));
    await expect(page.locator('.react-flow__node[data-id="steal"]')).toContainText(OBJ);
    externalWrite(OBJ, 'AGENT WAS HERE');
    await expect(page.locator('.react-flow__node[data-id="steal"]')).toContainText('AGENT WAS HERE');
    await expect(page.getByTestId('external-change')).toHaveCount(0);
    await expect(page.getByTestId('save')).not.toContainText('('); // clean: nothing to save
    expect(await page.evaluate(() => window.__noReload)).toBe(true); // the page was never reloaded
});

test('an external write over unsaved edits raises a notice, keeps the edit, and Load theirs takes the disk copy', async ({
    page
}) => {
    await openPinkslip(page);
    await page.locator('.react-flow__node[data-id="steal"]').click();
    await page.getByLabel('objective').first().fill('MY UNSAVED EDIT');
    await expect(page.getByTestId('save')).toContainText('(1)');
    externalWrite(OBJ, 'AGENT WAS HERE');
    await expect(page.getByTestId('external-change')).toContainText('act1.pinkslip');
    await expect(page.locator('.react-flow__node[data-id="steal"]')).toContainText('MY UNSAVED EDIT');
    await page.getByRole('button', { name: 'Load theirs' }).click();
    await expect(page.getByTestId('external-change')).toHaveCount(0);
    await expect(page.locator('.react-flow__node[data-id="steal"]')).toContainText('AGENT WAS HERE');
    await expect(page.getByTestId('save')).not.toContainText('(');
});

test('saving from the Studio does not flash a notice for its own write', async ({ page }) => {
    await openPinkslip(page);
    await page.locator('.react-flow__node[data-id="steal"]').click();
    await page.getByLabel('objective').first().fill('SAVED FROM THE STUDIO');
    await page.getByTestId('save').click();
    await expect(page.getByTestId('message')).toContainText('Saved 1 file');
    await page.waitForTimeout(800); // longer than the watcher's debounce: the echo has arrived by now
    await expect(page.getByTestId('external-change')).toHaveCount(0);
    await expect(page.getByTestId('save')).not.toContainText('(');
});

test('World tab: pick a rect with Shift+drag, see it judged legal, save it, and the favors tab round-trips', async ({
    page
}) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    await page.getByRole('button', { name: 'World', exact: true }).click();
    await expect(page.getByTestId('world-view')).toBeVisible();
    // the shipped scar is a legal rubble alley
    await page.getByRole('button', { name: 'hookline-scar', exact: true }).click();
    await expect(page.getByTestId('verdict')).toContainText('legal');
    // a new patch, its rect picked on the map with Shift+drag over the block-centre row (3..5, 20)
    await page.getByLabel('new patches id').fill('e2e-scar');
    await page.getByRole('button', { name: '+ add' }).first().click();
    await page.getByTestId('pick-rect').click();
    const map = page.getByTestId('map-canvas');
    await expect(map).toBeVisible({ timeout: 30_000 });
    const box = await map.boundingBox();
    const at = (tx, ty) => [box.x + ((tx + 0.5) / 96) * box.width, box.y + ((ty + 0.5) / 96) * box.height];
    const [x0, y0] = at(3, 20);
    const [x1, y1] = at(5, 20);
    await page.keyboard.down('Shift');
    await page.mouse.move(x0, y0);
    await page.mouse.down();
    await page.mouse.move(x1, y1, { steps: 6 });
    await page.mouse.up();
    await page.keyboard.up('Shift');
    await page.getByTestId('map-panel').getByRole('button', { name: '✕' }).click();
    await expect(page.getByLabel(/^x0 \[tile\]/)).toHaveValue('3');
    await expect(page.getByLabel(/^x1 \[tile\]/)).toHaveValue('5');
    await expect(page.getByTestId('verdict')).toContainText('legal');
    // an illegal rect (a road tile) is called out
    await page.getByLabel(/^x0 \[tile\]/).fill('2');
    await expect(page.getByTestId('verdict')).toContainText(/rubble_alley|road/);
    await page.getByLabel(/^x0 \[tile\]/).fill('3');
    await page.getByTestId('save').click();
    await expect(page.getByTestId('message')).toContainText('Saved');
    expect(JSON.parse(readFileSync(FILES[1], 'utf8')).patches['e2e-scar'].rect).toEqual({
        x0: 3,
        y0: 20,
        x1: 5,
        y1: 20
    });
    // favors
    await page.getByRole('button', { name: 'Favors', exact: true }).click();
    await expect(page.getByTestId('favors-view')).toBeVisible();
    await page.getByRole('button', { name: 'volta-clean-car', exact: true }).click();
    await page.getByLabel('cost').first().fill('2500');
    await page.getByTestId('save').click();
    await expect(page.getByTestId('message')).toContainText('Saved');
    expect(JSON.parse(readFileSync(FILES[2], 'utf8')).favors['volta-clean-car'].cost).toBe(2500);
    expect(errors).toEqual([]);
});

test('Simulate Flags: the cut-through appears on the map for the story state, and turning it off restores the clean map', async ({
    page
}) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/');
    // the shipped alley is at (71..73, 52); sample its middle tile (PX = 20) with the map open
    const map = page.getByTestId('map-canvas');
    const pixel = async () => {
        await page.getByTestId('map-toggle').click();
        await expect(map).toBeVisible({ timeout: 30_000 });
        const px = await map.evaluate((c) =>
            Array.from(c.getContext('2d').getImageData(72 * 20 + 10, 52 * 20 + 10, 1, 1).data)
        );
        await page.getByTestId('map-panel').getByRole('button', { name: '✕' }).click();
        return px;
    };
    const clean = await pixel();
    // the simulation is switched in the header, the map (a centred panel) only shows it
    await page.getByTestId('sim-picker').getByRole('button', { name: 'pick' }).click();
    await page.getByTestId('sim-pop').getByLabel('act1.hookline').check();
    await page.getByTestId('sim-picker').getByRole('button', { name: 'hide' }).click();
    await page.getByTestId('sim-on').check();
    await expect.poll(pixel).not.toEqual(clean); // rubble now
    // the legality verdict still describes the city, not the simulated grid
    await page.getByRole('button', { name: 'World', exact: true }).click();
    await page.getByRole('button', { name: 'hookline-scar', exact: true }).click();
    await expect(page.getByTestId('verdict')).toContainText('legal');
    await page.getByTestId('sim-on').uncheck();
    await expect.poll(pixel).toEqual(clean); // back to the baseline, byte for byte
    expect(errors).toEqual([]);
});

test('an NPC schedule entry can carry a story condition', async ({ page }) => {
    await page.goto('/');
    await page.getByRole('button', { name: 'NPCs', exact: true }).click();
    // the shipped Dentist already has a story branch (after the Volta win he hides at the Harbor bunkhouse)
    await page.getByRole('button', { name: 'the-dentist' }).click();
    await expect(page.getByText('story branch').first()).toBeVisible();
    // and any other NPC can get one
    await page.getByRole('button', { name: 'cousin-ricky' }).click();
    await page.getByRole('button', { name: '+ schedule entry' }).click();
    await page.getByTestId('add-when').first().click();
    await expect(page.getByLabel('when')).toBeVisible();
    await expect(page.getByTestId('save')).toContainText('(1)');
});

test('cutscene authoring: a cutscene node, camera keyframe and waypoint path picked on the map', async ({ page }) => {
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await openPinkslip(page);
    await page.getByLabel('new step type').selectOption('cutscene');
    await page.getByRole('button', { name: '+ step' }).click();
    const node = page.locator('.react-flow__node.selected, .react-flow__node .node.kind-cutscene').first();
    await expect(node).toBeVisible();
    await expect(page.locator('.node.kind-cutscene')).toContainText('cutscene');
    await expect(page.getByTestId('cutscene-editor')).toBeVisible();

    // a camera keyframe aimed at a location picked on the map
    await page.getByRole('button', { name: '+ keyframe' }).click();
    const key = page.getByTestId('cam-key').first();
    await key.locator('.loc').first().locator('select').first().selectOption('loc');
    await key.getByTestId('pick-on-map').click();
    const map = page.getByTestId('map-canvas');
    await expect(map).toBeVisible({ timeout: 30_000 });
    let box = await map.boundingBox();
    await page.keyboard.down('Alt');
    await page.mouse.click(box.x + box.width * 0.3, box.y + box.height * 0.3);
    await page.keyboard.up('Alt');
    await expect(map).toHaveAttribute('data-camera', '1');
    await page.getByTestId('map-panel').getByRole('button', { name: '✕' }).click(); // the map is a panel over the inspector

    // a drive beat with a three-point path: the map stays armed until Done
    await page.getByTestId('add-beat').click();
    await page.getByTestId('cut-beat').first().locator('select').first().selectOption('drive');
    await page.getByTestId('pick-path').click();
    await expect(map).toBeVisible();
    box = await map.boundingBox();
    for (const [x, y] of [
        [0.3, 0.5],
        [0.4, 0.5],
        [0.5, 0.5]
    ]) {
        await page.keyboard.down('Alt');
        await page.mouse.click(box.x + box.width * x, box.y + box.height * y);
        await page.keyboard.up('Alt');
    }
    await page.getByTestId('pick-done').click();
    await expect(map).toHaveAttribute('data-paths', '1');
    await page.getByTestId('map-panel').getByRole('button', { name: '✕' }).click();
    await expect(page.getByTestId('path-editor').locator('.effect')).toHaveCount(3);

    // scrubbing the timeline previews on the map without errors
    await page.getByTestId('cut-scrub').fill('3');
    expect(errors).toEqual([]);
});
