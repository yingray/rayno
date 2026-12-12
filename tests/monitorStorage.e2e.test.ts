import { test, expect } from '@playwright/test';
import { machines } from '../src/data/fixtures';

const primaryName = machines[0].name;

test.beforeEach(async ({ page }) => {
  await page.addInitScript(() => localStorage.setItem('rayno.mode', 'demo'));
});

const primaryCard = (page: import('@playwright/test').Page) =>
  page.locator('article').filter({ has: page.getByRole('heading', { name: primaryName, exact: true }) });

test('the Monitor storage tile should show free space and repeat the low disk preview', async ({ page }) => {
  // Arrange
  await page.goto('/monitor');
  const storage = primaryCard(page).getByRole('meter', { name: 'Storage' });
  // Act
  await expect(storage).toContainText('412 GB');
  await expect(storage).toContainText('Free of 994 GB');
  await page.getByLabel('Monitor preview state').selectOption('lowdisk');
  // Assert
  await expect(storage).toContainText('38.0 GB');
  await expect(storage).toContainText('Low space · 3% free of 994 GB');
  await expect(storage.locator('strong')).toHaveCSS('color', 'rgb(251, 146, 60)');
  await page.getByLabel('Monitor preview state').selectOption('normal');
  await expect(storage).toContainText('Free of 994 GB');
  await page.getByLabel('Monitor preview state').selectOption('lowdisk');
  await expect(storage).toContainText('Low space');
});

test('the Monitor storage tile should fit phones, a short keyboard viewport, and landscape', async ({ page }, testInfo) => {
  // Arrange
  await page.goto('/monitor?demo=1');
  const preview = page.getByLabel('Monitor preview state');
  const refresh = page.getByRole('button', { name: 'Refresh', exact: true });
  const storage = primaryCard(page).getByRole('meter', { name: 'Storage' });
  for (const [width, height] of [[320, 568], [360, 640], [390, 844], [430, 932], [390, 420], [844, 390], [1024, 768], [1440, 900]]) {
    // Act
    await page.setViewportSize({ width, height });
    await preview.selectOption('normal');
    if (testInfo.project.use.hasTouch) await refresh.tap();
    else await refresh.click();
    await expect(refresh).toBeEnabled();
    await expect(storage).toContainText('412 GB');
    await preview.selectOption('offline');
    await expect(refresh).toBeDisabled();
    await expect(storage).toContainText('412 GB');
    await preview.selectOption('normal');
    await expect(refresh).toBeEnabled();
    await expect(storage).toContainText('412 GB');
    for (const control of [refresh, preview]) {
      const box = (await control.boundingBox())!;
      expect(Math.min(box.height, box.width)).toBeGreaterThanOrEqual(44);
    }
    await preview.selectOption('lowdisk');
    for (const tile of await page.getByRole('meter', { name: 'Storage' }).all()) {
      await tile.scrollIntoViewIfNeeded();
      // Assert
      const box = (await tile.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      const value = tile.locator('strong');
      expect(await value.evaluate((node) => node.scrollWidth <= node.clientWidth + 1)).toBe(true);
    }
    const latency = primaryCard(page).getByRole('button', { name: `Refresh latency for ${primaryName}` });
    await latency.scrollIntoViewIfNeeded();
    const latencyBox = (await latency.boundingBox())!;
    expect(latencyBox.height).toBeGreaterThanOrEqual(44);
    expect(latencyBox.width).toBeGreaterThanOrEqual(44);
    expect(await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth)).toBe(false);
    await page.screenshot({ path: `test-results/screenshots/monitor-storage-${testInfo.project.name}-${width}x${height}.png`, fullPage: true });
  }
});
