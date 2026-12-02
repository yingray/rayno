import { expect, test } from '@playwright/test';
import { HappyServer } from './fixtures/HappyServer';
import { SessionSettlePage, settleExamples, settleGuide } from './pages/SessionSettlePage';

const touchSizes = [[320, 568], [360, 640], [390, 844], [430, 932], [390, 430], [844, 390]] as const;
const pointerSizes = [[1440, 900], [1024, 768], [430, 932], [390, 844], [360, 640], [320, 568], [844, 390]] as const;

test('settle - demo - should archive a hovered row in one click and repeat after a restore', async ({ page }, testInfo) => {
  test.skip(!!testInfo.project.use.hasTouch, 'Touch screens have no hover.');
  // Arrange
  const list = new SessionSettlePage(page, 'demo');
  await page.goto('/session/settle-sessions-demo?demo=1');
  await expect(page.getByRole('heading', { name: 'Settle sessions', exact: true })).toBeVisible();

  // Act / Assert
  await list.settleWithPointer(settleExamples[0], 20);
  await expect.poll(() => list.savedArchive('settle-example-login')).toBe(true);
  await expect(page).toHaveURL(/\/session\/settle-sessions-demo\?demo=1$/);
  await list.restoreRow(settleExamples[0]);
  await list.settleWithPointer(settleExamples[0], 20);
  await list.settleWithKeyboard(settleExamples[1]);
  await list.capture(`${testInfo.project.name}-settle-after`);

  // Settling the session on screen leaves it, like Archive session in the menu.
  await list.settleWithPointer(settleGuide, 20);
  await expect(page).toHaveURL(/\/sessions(\?demo=1)?$/);
  await list.listView(true);
  for (const title of [settleGuide, ...settleExamples]) await expect(list.sessionRow(title)).toBeVisible();
});

for (const [width, height] of pointerSizes) {
  test(`settle - pointer ${width}x${height} - should fit the row and archive the hovered row`, async ({ page }, testInfo) => {
    test.skip(!!testInfo.project.use.hasTouch, 'Touch screens have no hover.');
    // Arrange
    await page.setViewportSize({ width, height });
    const list = new SessionSettlePage(page, 'demo');
    await list.openList();

    // Act / Assert
    await list.settleWithPointer(settleExamples[1], width < 768 ? 44 : 20);
    if (width === 390 || width === 1440) await list.capture(`${testInfo.project.name}-settle-${width}`);
    await list.restoreRow(settleExamples[1]);
    await list.expectNoPageOverflow();
  });
}

for (const [width, height] of touchSizes) {
  test(`settle - touch ${width}x${height} - should hide Settle and keep Archive session in the row menu`, async ({ page }, testInfo) => {
    test.skip(!testInfo.project.use.hasTouch, 'Only touch screens hide Settle.');
    // Arrange
    await page.setViewportSize({ width, height });
    const list = new SessionSettlePage(page, 'demo');
    await list.openList();
    await list.revealRow(settleExamples[0]);

    // Act / Assert
    await expect(list.settleButton(settleExamples[0])).toBeHidden();
    await list.expectTouchTarget(list.rowActions(settleExamples[0]));
    await list.activate(list.rowActions(settleExamples[0]));
    const archive = list.menu().getByRole('menuitem', { name: 'Archive session', exact: true });
    await archive.scrollIntoViewIfNeeded();
    await list.expectTouchTarget(archive);
    await list.expectInViewport(archive);
    await list.activate(archive);
    await expect(list.sessionRow(settleExamples[0])).toHaveCount(0);
    await list.restoreRow(settleExamples[0]);
    await list.expectNoPageOverflow();
  });
}

test('settle - older demo data - should add the examples and keep saved data', async ({ page }, testInfo) => {
  test.skip(!!testInfo.project.use.hasTouch, 'Touch screens have no hover.');
  // Arrange
  const list = new SessionSettlePage(page, 'demo');
  await list.openList();
  await expect.poll(() => page.evaluate(() => localStorage.getItem('rayno.demo.v1'))).toBeTruthy();
  const sessionCount = await page.evaluate(() => {
    const key = 'rayno.demo.v1';
    const saved = JSON.parse(localStorage.getItem(key)!);
    saved.sessions = saved.sessions.filter((session: { id: string }) => !session.id.startsWith('settle-'));
    saved.preferences.sessionListMode = 'projects';
    saved.drafts.untouched = 'Keep this draft';
    localStorage.setItem(key, JSON.stringify(saved));
    return saved.sessions.length;
  });

  // Act
  await page.goto('/session/settle-sessions-demo?demo=1');
  await expect(page.getByRole('heading', { name: 'Settle sessions', exact: true })).toBeVisible();
  await list.settleWithPointer(settleExamples[0], 20);

  // Assert
  await expect.poll(() => list.savedArchive('settle-example-login')).toBe(true);
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('rayno.demo.v1')!));
  expect(saved.sessions).toHaveLength(sessionCount + 3);
  expect(saved.drafts.untouched).toBe('Keep this draft');
  expect(saved.preferences.sessionListMode).toBe('projects');
});

test('settle - live - should archive through the agent and leave the session on screen', async ({ page }, testInfo) => {
  test.skip(!!testInfo.project.use.hasTouch, 'Touch screens have no hover.');
  // Arrange
  const server = new HappyServer();
  await server.install(page);
  const list = new SessionSettlePage(page, 'live');
  await list.openSession();

  // Act
  await list.settleWithPointer('Connected workspace', 20);

  // Assert
  await expect(page).toHaveURL(/\/sessions$/);
  expect(server.mutations).toEqual(['real-session:killSession']);
  await list.listView(true);
  await expect(list.sessionRow('Connected workspace')).toBeVisible();
  await expect(list.settleButton('Connected workspace')).toHaveCount(0);
});

test('settle - live - should ask about one worktree at a time when two rows settle together', async ({ page }, testInfo) => {
  test.skip(!!testInfo.project.use.hasTouch, 'Touch screens have no hover.');
  // Arrange
  const worktrees = ['/real/project/.dev/worktree/feature-a', '/real/project/.dev/worktree/feature-b'];
  const server = new HappyServer();
  server.gitStatus = '';
  let release = () => {};
  server.gitStatusReady = new Promise<void>(resolve => { release = resolve; });
  await server.install(page);
  await server.updateMetadata({ path: worktrees[0] });
  const real = server.sessions[0];
  const metadata = await server.encryption.decrypt<Record<string, unknown>>(real.metadata, server.dataKey);
  server.sessions.push({ ...real, id: 'second-session', metadata: await server.encryption.encrypt(
    { ...metadata, path: worktrees[1], summary: { text: 'Second worktree' } }, server.dataKey) });
  const list = new SessionSettlePage(page, 'live');
  await list.route('/sessions');
  const checks = () => server.bashCommands.filter(command => command.command === 'git status --porcelain').length;

  // Act
  await list.pressSettle('Connected workspace');
  await list.pressSettle('Second worktree');
  await expect(list.settleButton('Connected workspace')).toBeDisabled();
  await expect(list.settleButton('Second worktree')).toBeDisabled();
  release();

  // Assert
  await expect(list.worktreeDialog()).toContainText(worktrees[0]);
  expect(checks()).toBe(1);
  await list.keepWorktreeFiles(worktrees[0]);
  await list.keepWorktreeFiles(worktrees[1]);
  await expect(list.worktreeDialog()).toHaveCount(0);
  expect(checks()).toBe(2);
  expect(server.mutations.filter(method => method.endsWith(':killSession'))).toEqual(['real-session:killSession', 'second-session:killSession']);
  await expect(list.sessionRow('Connected workspace')).toHaveCount(0);
  await expect(list.sessionRow('Second worktree')).toHaveCount(0);
  await list.listView(true);
  await expect(list.sessionRow('Connected workspace')).toBeVisible();
  await expect(list.sessionRow('Second worktree')).toBeVisible();
});
