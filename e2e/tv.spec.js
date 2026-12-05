import { expect, test } from '@playwright/test';

// The relays are public internet services, so these specs cover everything up to (not including) a live peer connection:
// routing, the controller boot path, the pairing dialog driven purely by TV-remote keys, and the no-WebRTC fallback.
// The packet / link / reconnect logic is covered by tests/net-*.test.js over a loopback transport.

test('?pad=CODE boots the controller without loading the game', async ({ page }) => {
    const requests = [];
    const errors = [];
    page.on('request', (r) => requests.push(r.url()));
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto('/?pad=K7M2');

    await expect(page.locator('body')).toHaveClass(/pad-client/);
    await expect(page.locator('#pad-root')).toBeVisible();
    for (const sel of [
        '.pz-gas',
        '.pz-brake',
        '.pz-hb',
        '.pz-enter',
        '.pz-fire',
        '.pz-weapon',
        '.pz-map',
        '.pz-pause',
        '#pad-stick-zone'
    ])
        await expect(page.locator(sel)).toBeVisible();
    await expect(page.locator('#box')).toBeHidden(); // no title screen
    await expect(page.locator('#canvas-wrapper')).toBeHidden();

    // the game's entry module, Pixi and the city generator were never requested
    expect(requests.filter((u) => /\/src\/main\.js|pixi|\/src\/city\.js|minimap/.test(u))).toEqual([]);
    expect(await page.evaluate(() => typeof window.__gl)).toBe('undefined');
    expect(errors).toEqual([]);
});

test('#pad= in the hash works too, and a bad code boots the game instead', async ({ page }) => {
    await page.goto('/#pad=k7m2');
    await expect(page.locator('body')).toHaveClass(/pad-client/);
    await page.goto('/?pad=NOPE0');
    await expect(page.locator('#btn-start-game')).toBeFocused({ timeout: 60_000 });
    await expect(page.locator('body')).not.toHaveClass(/pad-client/);
});

test('the pairing dialog is fully operable with arrow keys, Enter and Back', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#btn-start-game')).toBeFocused({ timeout: 60_000 });

    await page.locator('#btn-tv').focus();
    await page.keyboard.press('Enter'); // OK on the remote
    await expect(page.locator('#tv-menu')).toBeVisible();
    await expect(page.locator('#tv-host')).toBeFocused();
    await expect(page.locator('#box')).toBeVisible(); // Enter on the button must not start the game underneath

    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#tv-pad')).toBeFocused();
    await page.keyboard.press('ArrowDown');
    await expect(page.locator('#tv-cast')).toBeFocused();
    await page.keyboard.press('ArrowUp');
    await expect(page.locator('#tv-pad')).toBeFocused();

    await page.keyboard.press('Escape'); // Back
    await expect(page.locator('#tv-menu')).toBeHidden();
    await expect(page.locator('#btn-tv')).toBeFocused(); // focus returns to where it came from
    await expect(page.locator('#box')).toBeVisible();
    await expect(page.locator('#hud')).not.toHaveClass(/(^|\s)on(\s|$)/);
});

test('Host on this TV shows a room code and a QR; Back returns to the menu', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#btn-start-game')).toBeFocused({ timeout: 60_000 });
    await page.locator('#btn-tv').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter'); // Host on this TV
    await expect(page.locator('#tv-code')).toHaveText(/^[A-HJ-NP-Z2-9]{4}$/);
    await expect(page.locator('#tv-qr svg')).toBeVisible();
    await expect(page.locator('#tv-start')).toBeDisabled(); // nothing paired yet
    await page.locator('#tv-back-host').click();
    await expect(page.locator('#tv-v-menu')).toBeVisible();
});

test('a TV browser without WebRTC is sent to Cast Mode by QR', async ({ page }) => {
    await page.addInitScript(() => {
        delete window.RTCPeerConnection;
    });
    await page.goto('/');
    await expect(page.locator('#btn-start-game')).toBeFocused({ timeout: 60_000 });
    await page.locator('#btn-tv').focus();
    await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
    await expect(page.locator('#tv-fallback')).toBeVisible();
    await expect(page.locator('#tv-qr2 svg')).toBeVisible();
    await expect(page.locator('#tv-fallback-text')).toContainText('Cast Mode');
    await expect(page.locator('#tv-code')).toHaveText('N/A');
});

test('the pairing dialog opens on top of the pause menu', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#btn-start-game')).toBeFocused({ timeout: 60_000 });
    await page.locator('#btn-start-game').click();
    await expect(page.locator('#hud')).toHaveClass(/(^|\s)on(\s|$)/);
    await page.keyboard.press('Escape'); // pause menu
    await expect(page.locator('#manual')).toBeVisible();
    await page.locator('#btn-pair').click();
    await expect(page.locator('#tv-menu')).toBeVisible();
    // the point under the dialog's centre belongs to the dialog, not the pause menu
    const onTop = await page.evaluate(() => {
        const r = document.querySelector('.tv-card').getBoundingClientRect();
        return !!document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)?.closest('#tv-menu');
    });
    expect(onTop).toBe(true);
    await page.keyboard.press('Escape'); // Back closes only the dialog
    await expect(page.locator('#tv-menu')).toBeHidden();
    await expect(page.locator('#manual')).toBeVisible();
});
