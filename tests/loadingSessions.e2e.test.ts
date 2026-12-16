import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { WorkspacePage } from './pages/WorkspacePage';

async function openSessionList(page: Page, workspace: WorkspacePage) {
  if (await workspace.sessionList().isVisible()) return;
  const openList = page.getByRole('button', { name: 'Open session list', exact: true });
  if (await openList.isVisible()) {
    await openList.click();
    await expect(workspace.sessionList()).toBeVisible();
    return;
  }
  const sessionsButton = page.getByRole('button', { name: 'Sessions', exact: true });
  if (await sessionsButton.isVisible()) {
    await sessionsButton.click();
    await expect(workspace.sessionList()).toBeVisible();
    return;
  }
  await page.goto('/sessions?demo=1');
  await expect(workspace.sessionList()).toBeVisible();
}

for (const [width, height] of [[320, 640], [360, 740], [390, 844], [430, 932], [390, 360], [844, 390], [1440, 900]]) {
  test(`loading sessions block - ${width}x${height} - should split running sessions to bottom expandable block`, async ({ page }) => {
    await page.setViewportSize({ width, height });
    const workspace = new WorkspacePage(page);
    await page.goto('/sessions?demo=1');
    await openSessionList(page, workspace);

    const list = workspace.sessionList();
    const block = list.getByRole('region', { name: 'Loading sessions', exact: true });
    const toggle = block.getByRole('button', { name: /Loading sessions/ });

    // Expanded by default, running session moved into bottom block without duplicating in main list.
    await expect(block).toBeVisible();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(block.locator('[data-session-id="api-contract"]')).toHaveCount(1);
    await expect(list.locator('[data-session-id="api-contract"]')).toHaveCount(1);

    // Check touch target height >= 44px and no horizontal page overflow.
    const box = await toggle.boundingBox();
    expect(box).not.toBeNull();
    expect(box!.height).toBeGreaterThanOrEqual(44);
    await workspace.expectNoPageOverflow();

    // Collapse and verify rows hide and toggle remains clickable (clear of mobile FAB).
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'false');
    await expect(block.locator('[data-session-id="api-contract"]')).toHaveCount(0);
    await expect(list.locator('[data-session-id="api-contract"]')).toHaveCount(0);
    await workspace.expectNoPageOverflow();

    // Expand again and switch to Projects mode; still no duplicates.
    await toggle.click();
    await expect(toggle).toHaveAttribute('aria-expanded', 'true');
    await expect(block.locator('[data-session-id="api-contract"]')).toHaveCount(1);

    await list.getByRole('button', { name: 'Projects', exact: true }).click();
    await expect(block.locator('[data-session-id="api-contract"]')).toHaveCount(1);
    await expect(list.locator('[data-session-id="api-contract"]')).toHaveCount(1);

    // Click the loading session row to open it.
    await block.locator('[data-session-id="api-contract"] button').first().click();
    await expect(page).toHaveURL(/\/session\/api-contract/);
    await workspace.expectNoPageOverflow();
  });
}

test('loading sessions demo - older demo data - should inject demo, toggle loading examples, and hide block when empty', async ({ page }) => {
  await page.setViewportSize({ width: 1440, height: 900 });
  const workspace = new WorkspacePage(page);
  await page.goto('/sessions?demo=1');
  await expect.poll(() => page.evaluate(() => localStorage.getItem('rayno.demo.v1'))).toBeTruthy();

  // Simulate older saved demo data without the new loading-sessions demo.
  const priorCount = await page.evaluate(() => {
    const key = 'rayno.demo.v1';
    const saved = JSON.parse(localStorage.getItem(key)!);
    saved.sessions = saved.sessions.filter(
      (session: { id: string }) => !['loading-sessions-demo', 'loading-example-api', 'loading-example-checks'].includes(session.id),
    );
    saved.preferences.sessionListMode = 'projects';
    saved.drafts.untouched = 'Preserve my draft';
    localStorage.setItem(key, JSON.stringify(saved));
    return saved.sessions.length;
  });

  // Direct ?demo=1 URL works with older saved data and preserves drafts/preferences.
  await page.goto('/session/loading-sessions-demo?demo=1');
  await expect(page.getByRole('heading', { name: 'Loading sessions', exact: true })).toBeVisible();

  await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('rayno.demo.v1')!).sessions.length)).toBe(priorCount + 3);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('rayno.demo.v1')!));
  expect(saved.drafts.untouched).toBe('Preserve my draft');
  expect(saved.preferences.sessionListMode).toBe('projects');

  const list = workspace.sessionList();
  const block = list.getByRole('region', { name: 'Loading sessions', exact: true });
  const controls = page.getByRole('region', { name: 'Loading sessions demo controls', exact: true });

  // Start loading examples moves the two sample rows into the bottom block.
  await controls.getByRole('button', { name: 'Start loading examples', exact: true }).click();
  await expect(block).toBeVisible();
  await expect(block.locator('[data-session-id="loading-example-api"]')).toHaveCount(1);
  await expect(block.locator('[data-session-id="loading-example-checks"]')).toHaveCount(1);
  await expect(list.locator('[data-session-id="loading-example-api"]')).toHaveCount(1);
  await expect(list.locator('[data-session-id="loading-example-checks"]')).toHaveCount(1);

  // Finish all loading returns sessions to the main list and hides the bottom block.
  await controls.getByRole('button', { name: 'Finish all loading', exact: true }).click();
  await expect(block).toHaveCount(0);
  await expect(list.locator('[data-session-id="loading-example-api"]')).toHaveCount(1);
  await expect(list.locator('[data-session-id="loading-example-checks"]')).toHaveCount(1);

  // Repeat: start loading examples again and confirm block returns expanded.
  await controls.getByRole('button', { name: 'Start loading examples', exact: true }).click();
  await expect(block).toBeVisible();
  await expect(block.locator('[data-session-id="loading-example-api"]')).toHaveCount(1);
});
