import { expect, test } from '@playwright/test';

const PHONE_VIEWPORTS: [number, number][] = [
  [320, 568],
  [360, 640],
  [390, 844],
  [430, 932],
  [390, 360], // short keyboard viewport
  [844, 390], // landscape
];

for (const [width, height] of PHONE_VIEWPORTS) {
  test(`antigravity demo should work and stay usable at ${width}x${height}`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    await page.goto('/session/antigravity-demo?demo=1');
    await expect(page.getByRole('heading', { name: 'Try Antigravity (agy)' })).toBeVisible();

    // Verify no horizontal overflow on chat view
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

    // Switch model & effort in Antigravity chat
    await page.getByRole('button', { name: /Model and effort/i }).click();
    await page.getByRole('radio', { name: /Gemini 4 Neon/i }).click();
    await page.getByRole('radio', { name: 'xHigh', exact: true }).click();
    await expect(page.getByRole('radio', { name: 'xHigh', exact: true })).toHaveAttribute('aria-checked', 'true');

    // Orchestrator has no effort levels
    await page.getByRole('radio', { name: /Orchestrator \(Neon\)/i }).click();
    await expect(page.getByRole('radio', { name: 'xHigh', exact: true })).toHaveCount(0);

    // Switch back to Gemini 4 Neon + High and close
    await page.getByRole('radio', { name: /Gemini 4 Neon/i }).click();
    await page.getByRole('radio', { name: 'High', exact: true }).click();
    await page.getByRole('button', { name: 'Done', exact: true }).click();

    // Send a message and verify persistence after reload
    const composer = page.getByRole('textbox', { name: /Message/i }).first();
    await composer.fill('Check Antigravity ACP integration');
    await page.getByRole('button', { name: /Send/i }).click();
    await expect(page.getByText('Check Antigravity ACP integration')).toBeVisible();
    await page.reload();
    await expect(page.getByText('Check Antigravity ACP integration')).toBeVisible();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
  });
}

test('antigravity new session, touch targets, both quota groups, and old saved state migration', async ({ page }) => {
  // 1. Seed older saved demo state without antigravity-demo
  await page.goto('/session/antigravity-demo?demo=1');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('rayno.demo.v1'))).toBeTruthy();
  await page.evaluate(() => {
    const key = 'rayno.demo.v1';
    const saved = JSON.parse(localStorage.getItem(key)!);
    saved.sessions = saved.sessions.filter((s: { id: string }) => s.id !== 'antigravity-demo');
    saved.drafts.preserved = 'Keep my draft';
    localStorage.setItem(key, JSON.stringify(saved));
  });

  // 2. Direct link restores antigravity-demo while preserving drafts
  await page.goto('/session/antigravity-demo?demo=1');
  await expect(page.getByRole('heading', { name: 'Try Antigravity (agy)' })).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const saved = JSON.parse(localStorage.getItem('rayno.demo.v1') || '{}');
    return saved.drafts?.preserved === 'Keep my draft' &&
      Array.isArray(saved.sessions) && saved.sessions.some((s: { id: string }) => s.id === 'antigravity-demo');
  })).toBe(true);

  // 3. Session info shows Antigravity conversation ID
  await page.goto('/session/antigravity-demo/info?demo=1');
  const copyAgyId = page.getByRole('button', { name: 'Copy agent session ID' });
  await expect(copyAgyId).toBeVisible();
  await expect(copyAgyId).toContainText('Antigravity conversation ID');
  await expect(copyAgyId).toContainText('00000000-0000-4000-8000-0000000000a9');

  // 4. Usage capsule & Monitor show BOTH Antigravity quota groups
  await page.setViewportSize({ width: 320, height: 568 });
  await page.goto('/sessions?demo=1');
  const capsule = page.getByRole('button', { name: 'Agent usage summary' });
  await expect(capsule).toBeVisible();
  const capsuleBox = await capsule.boundingBox();
  expect(capsuleBox!.height).toBeGreaterThanOrEqual(44);
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);

  await capsule.click();
  await expect(page.getByText('Antigravity · Gemini Models')).toBeVisible();
  await expect(page.getByText('Antigravity · Claude and GPT models')).toBeVisible();

  await page.goto('/monitor?demo=1');
  await expect(page.getByRole('heading', { name: 'Antigravity · Gemini Models' })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Antigravity · Claude and GPT models' })).toBeVisible();

  // 5. New session lets user pick Antigravity with >= 44px touch target at 320px
  await page.goto('/new?demo=1');
  const agyButton = page.getByRole('button', { name: 'Antigravity', exact: true });
  await expect(agyButton).toBeVisible();
  const agyBox = await agyButton.boundingBox();
  expect(agyBox!.height).toBeGreaterThanOrEqual(44);
  expect(agyBox!.width).toBeGreaterThanOrEqual(44);
  await agyButton.click();
  await expect(agyButton).toHaveAttribute('aria-pressed', 'true');
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth + 1)).toBe(true);
});
