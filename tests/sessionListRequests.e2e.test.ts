import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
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
// The old sessions whose messages the client read after request number `from`.
const scannedSessions = (server: HappyServer, from = 0) => new Set(server.requests.slice(from)
  .filter((request) => request.method === 'GET' && /^\/v3\/sessions\/old-[^/]+\/messages\?/.test(request.path))
  .map((request) => request.path.split('/')[3]));
// A client before attention classification version 2 saved these states. This client reads each session again.
const useEarlierAttentionStates = (page: Page) => page.evaluate(() => {
  for (const key of Object.keys(localStorage).filter((key) => key.includes('.attention.old-'))) {
    const { classificationVersion: _version, ...state } = JSON.parse(localStorage.getItem(key)!);
    localStorage.setItem(key, JSON.stringify({ ...state, inspectedSeq: 1 }));
  }
});
const showArchive = async (workspace: WorkspacePage, newest: string) => {
  // A phone in landscape shows a navigation heading too, so wait for the list instead of one heading.
  await workspace.route('/sessions');
  await workspace.setListVisibility(true);
  await expect(workspace.sessionList().getByText(`Old session ${newest}`, { exact: true })).toBeVisible();
};

// A large account has hundreds of old sessions. A cold start must not read the messages of each one.
test('a new device should not scan old sessions, and a known device should scan only the rows that show', async ({ page }) => {
  test.setTimeout(90000);
  // Arrange
  const server = new HappyServer();
  await server.install(page);
  await addOldSessions(server, OLD_SESSIONS);
  const workspace = new WorkspacePage(page);
  // Act
  await showArchive(workspace, 'old-499');
  await workspace.sessionList().getByText('Old session old-000', { exact: true }).scrollIntoViewIfNeeded();
  await page.waitForLoadState('networkidle');
  // Assert
  expect(scannedSessions(server).size).toBe(0);
  await expect(workspace.sessionList().getByRole('img', { name: 'Unread', exact: true })).toHaveCount(0);
  // Act
  await useEarlierAttentionStates(page);
  const reload = server.requests.length;
  await page.reload();
  await showArchive(workspace, 'old-499');
  // Assert
  await expect.poll(() => scannedSessions(server, reload).has('old-499')).toBe(true);
  await page.waitForLoadState('networkidle');
  expect(scannedSessions(server, reload).size).toBeLessThan(40);
  expect(scannedSessions(server, reload).has('old-000')).toBe(false);
  // The client knows no boundary for these sessions, so each scan starts with a small page.
  expect(server.requests.slice(reload).filter((request) => /^\/v3\/sessions\/old-[^/]+\/messages\?/.test(request.path))
    .every((request) => request.path.endsWith('&limit=20'))).toBe(true);
  // Act
  await workspace.sessionList().getByText('Old session old-000', { exact: true }).scrollIntoViewIfNeeded();
  // Assert
  await expect.poll(() => scannedSessions(server, reload).has('old-000')).toBe(true);
  expect(scannedSessions(server, reload).size).toBeLessThan(80);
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
    await showArchive(workspace, 'old-059');
    await useEarlierAttentionStates(page);
    const reload = server.requests.length;
    await page.reload();
    await showArchive(workspace, 'old-059');
    // A short viewport can show only part of the first row, so a scan of the newest old session is not certain here.
    await page.waitForLoadState('networkidle');
    expect(scannedSessions(server, reload).has('old-000'), JSON.stringify(viewport)).toBe(false);
    // Act
    await workspace.sessionList().getByText('Old session old-000', { exact: true }).scrollIntoViewIfNeeded();
    // Assert
    await expect.poll(() => scannedSessions(server, reload).has('old-000'), { message: JSON.stringify(viewport) }).toBe(true);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await context.close();
  }
});

test('a reload should read only the changed sessions while the last complete read is recent', async ({ page }) => {
  // Arrange
  const server = new HappyServer();
  await server.install(page);
  await addOldSessions(server, 20);
  const workspace = new WorkspacePage(page);
  await workspace.route('/sessions');
  await expect(workspace.sessionList().getByText('Connected workspace', { exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const listReads = (from: number) => server.requests.slice(from).filter((request) => request.path.startsWith('/v2/sessions?'));
  expect(listReads(0)[0].path).not.toContain('changedSince=');
  // Act
  const reload = server.requests.length;
  await page.reload();
  await expect(workspace.sessionList().getByText('Connected workspace', { exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  // Assert
  expect(listReads(reload).length).toBeGreaterThan(0);
  expect(listReads(reload).every((request) => request.path.includes('changedSince='))).toBe(true);
});

test('a realtime reconnect should read only the changed sessions while the last complete read is recent', async ({ page }) => {
  // Arrange
  const server = new HappyServer();
  await server.install(page);
  const workspace = new WorkspacePage(page);
  await workspace.route('/sessions');
  await expect(workspace.sessionList().getByText('Connected workspace', { exact: true })).toBeVisible();
  await page.waitForLoadState('networkidle');
  const listReads = (from: number) => server.requests.slice(from).filter((request) => request.path.startsWith('/v2/sessions?'));
  const before = server.requests.length;
  // Act
  await server.socket!.close();
  // Assert
  await expect.poll(() => listReads(before).length, { timeout: 15000 }).toBeGreaterThan(0);
  await page.waitForLoadState('networkidle');
  expect(listReads(before).every((request) => request.path.includes('changedSince='))).toBe(true);
});

test('a complete list read should show the first page before the next page arrives', async ({ page }) => {
  // Arrange
  const server = new HappyServer();
  await server.install(page);
  await server.addSession('second-page', { summary: { text: 'Second page workspace' } });
  let sendNextPage: () => void = () => {};
  const nextPage = new Promise<void>((resolve) => { sendNextPage = resolve; });
  await page.route('https://api.cluster-fluster.com/v2/sessions?*cursor=*', async (route) => {
    await nextPage;
    await route.fallback();
  });
  const workspace = new WorkspacePage(page);
  // Act
  await workspace.route('/sessions');
  // Assert
  await expect(workspace.sessionList().getByText('Connected workspace', { exact: true })).toBeVisible();
  await expect(workspace.sessionList().getByText('Second page workspace', { exact: true })).toHaveCount(0);
  // Act
  sendNextPage();
  // Assert
  await expect(workspace.sessionList().getByText('Second page workspace', { exact: true })).toBeVisible();
});

test('a search should not leave removed session rows in the row observer', async ({ page }) => {
  // Arrange
  await page.addInitScript(() => {
    // Track the session rows that each observer watches.
    const watched = new Map<IntersectionObserver, Set<Element>>();
    const { observe, unobserve, disconnect } = IntersectionObserver.prototype;
    IntersectionObserver.prototype.observe = function (target) {
      if ((target as HTMLElement).dataset?.sessionId) {
        if (!watched.has(this)) watched.set(this, new Set());
        watched.get(this)!.add(target);
      }
      return observe.call(this, target);
    };
    IntersectionObserver.prototype.unobserve = function (target) {
      watched.get(this)?.delete(target);
      return unobserve.call(this, target);
    };
    IntersectionObserver.prototype.disconnect = function () {
      watched.delete(this);
      return disconnect.call(this);
    };
    Object.assign(window, { detachedSessionRows: () => [...watched.values()]
      .reduce((total, rows) => total + [...rows].filter((row) => !row.isConnected).length, 0) });
  });
  const server = new HappyServer();
  await server.install(page);
  await addOldSessions(server, 60);
  const workspace = new WorkspacePage(page);
  await showArchive(workspace, 'old-059');
  // Act
  await workspace.searchSessions('old-00');
  await expect(workspace.sessionList().getByText('Old session old-059', { exact: true })).toHaveCount(0);
  await workspace.closeSessionSearch();
  await expect(workspace.sessionList().getByText('Old session old-059', { exact: true })).toBeVisible();
  // Assert
  await expect.poll(() => page.evaluate(() => (window as unknown as { detachedSessionRows: () => number }).detachedSessionRows()))
    .toBe(0);
});
