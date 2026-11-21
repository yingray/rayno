import { expect, test } from '@playwright/test';
import { HappyServer } from './fixtures/HappyServer';
import { WorkspacePage } from './pages/WorkspacePage';

const OLD_SESSIONS = 500;
const addOldSessions = async (server: HappyServer, count: number) => {
  for (let index = 0; index < count; index++) {
    const id = `old-${String(index).padStart(3, '0')}`;
    await server.addSession(id, { summary: { text: `Old session ${id}` } },
      { active: false, createdAt: 1600000000000 + index * 1000 });
    server.sessions.at(-1)!.seq = 2;
  }
};
const scannedSessions = (server: HappyServer) => new Set(server.requests
  .filter((request) => request.method === 'GET' && /^\/v3\/sessions\/[^/]+\/messages\?/.test(request.path))
  .map((request) => request.path.split('/')[3]));

// A large account has hundreds of old sessions. A cold start must not read the messages of each one.
test('a cold start should scan old sessions for replies only when their rows show', async ({ page }) => {
  test.setTimeout(90000);
  // Arrange
  const server = new HappyServer();
  await server.install(page);
  await addOldSessions(server, OLD_SESSIONS);
  const workspace = new WorkspacePage(page);
  // Act
  await workspace.open();
  await expect(workspace.sessionList().getByText('Connected workspace', { exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  // Assert
  expect([...scannedSessions(server)].filter((id) => id.startsWith('old-'))).toEqual([]);
  // Act
  await workspace.setListVisibility(true);
  const newest = workspace.sessionList().getByText('Old session old-499', { exact: true });
  await expect(newest).toBeVisible();
  // Assert
  await expect.poll(() => scannedSessions(server).has('old-499')).toBe(true);
  await page.waitForLoadState('networkidle');
  const shown = [...scannedSessions(server)].filter((id) => id.startsWith('old-'));
  expect(shown.length).toBeGreaterThan(0);
  expect(shown.length).toBeLessThan(40);
  expect(scannedSessions(server).has('old-000')).toBe(false);
  // Act
  await workspace.sessionList().getByText('Old session old-000', { exact: true }).scrollIntoViewIfNeeded();
  // Assert
  await expect.poll(() => scannedSessions(server).has('old-000')).toBe(true);
  expect([...scannedSessions(server)].filter((id) => id.startsWith('old-')).length).toBeLessThan(80);
});

test('phone widths and landscape should scan the old sessions whose rows show after a scroll', async ({ browser, browserName }) => {
  test.setTimeout(120000);
  for (const viewport of [{ width: 320, height: 568 }, { width: 360, height: 740 }, { width: 430, height: 932 },
    { width: 390, height: 300 }, { width: 844, height: 390 }]) {
    // Arrange
    const context = await browser.newContext({ viewport, hasTouch: true, isMobile: browserName !== 'firefox' });
    const page = await context.newPage();
    const server = new HappyServer();
    await server.install(page);
    await addOldSessions(server, 60);
    const workspace = new WorkspacePage(page);
    // A phone in landscape shows a navigation heading too, so wait for the list instead of one heading.
    await workspace.route('/sessions');
    await workspace.setListVisibility(true);
    await expect(workspace.sessionList().getByText('Old session old-059', { exact: true })).toBeVisible();
    await expect.poll(() => scannedSessions(server).has('old-059')).toBe(true);
    expect(scannedSessions(server).has('old-000')).toBe(false);
    // Act
    await workspace.sessionList().getByText('Old session old-000', { exact: true }).scrollIntoViewIfNeeded();
    // Assert
    await expect.poll(() => scannedSessions(server).has('old-000'), { message: JSON.stringify(viewport) }).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await context.close();
  }
});
