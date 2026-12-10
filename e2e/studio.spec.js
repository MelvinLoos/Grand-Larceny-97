import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { expect, test } from '@playwright/test';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
const MISSION = fileURLToPath(new URL('../src/data/missions/act1.pinkslip.json', import.meta.url));
let original;

// The save test really writes src/data; whatever happens, the file goes back byte for byte.
test.beforeAll(() => {
    original = readFileSync(MISSION);
});
test.afterEach(() => {
    writeFileSync(MISSION, original); // every test starts from the shipped file
});
test.afterAll(() => {
    writeFileSync(MISSION, original);
});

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
    const out = execFileSync('node', ['scripts/missions-graph.mjs', '--check'], { cwd: ROOT, encoding: 'utf8' });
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
    expect(readFileSync(new URL('../src/data/flags.json', import.meta.url), 'utf8')).not.toContain('e2e.scratch');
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
