import { expect, test } from '@playwright/test';

test.use({ viewport: { width: 390, height: 844 } });

test('built ?pad=CODE loads the controller CSS, not the game shell', async ({ page }) => {
    await page.goto('/?pad=K7M2');
    await expect(page.locator('body')).toHaveClass(/pad-client/);
    await expect(page.locator('#box')).toBeHidden();
    await expect(page.locator('#pad-root')).toHaveCSS('position', 'fixed');
    await expect(page.locator('.pz-enter')).toBeVisible();
    const sheets = await page.$$eval('link[rel=stylesheet]', (l) => l.map((e) => e.href));
    expect(sheets.filter((h) => /\/main-[^/]*\.css$/.test(h))).toEqual([]);
});

test('built normal boot still loads the game shell', async ({ page }) => {
    await page.goto('/');
    await expect(page.locator('#box')).toBeVisible();
    await expect(page.locator('html')).toHaveAttribute('data-tier', 'phone-p');
});
