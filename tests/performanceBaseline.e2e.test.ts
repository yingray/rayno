import { expect, test } from '@playwright/test';
import { HappyServer } from './fixtures/HappyServer';
import { deniedRequests, toolHeavyHistory } from './fixtures/toolHeavyHistory';
import { PerformancePage } from './pages/PerformancePage';

// The phase 0 baseline in PERFORMANCE-PLAN.md. The assertions check that the measurement works.
// The timings go to the `perf-baseline` attachment and to one `PERF_BASELINE` log line for the results log.
test('a tool-heavy chat should report stage timings for load, reconnect, and live replies', async ({ page }, testInfo) => {
  test.setTimeout(240000);
  // Arrange
  const server = new HappyServer();
  await server.install(page);
  await server.setMessages(toolHeavyHistory());
  server.sessions[0].agentState = await server.encryption.encrypt({ completedRequests: deniedRequests() }, server.dataKey);
  const workspace = new PerformancePage(page);
  await workspace.enableStageTiming();
  await workspace.openSession();
  // Act
  await workspace.loadAllHistory();
  const load = await workspace.sample();
  await expect(page.getByText('Task 1: check the build', { exact: true })).toBeVisible();
  await workspace.resetSample();
  await server.socket!.close();
  await workspace.waitForRecovery();
  const recovery = { timeline: await workspace.recoveryTimeline(), ...await workspace.sample() };
  await workspace.resetSample();
  const pushed = Date.now();
  for (let index = 0; index < 20; index++) {
    server.setSessionActive('real-session', true);
    await server.pushReply(`Live reply ${index}`);
  }
  // The reader is at the first task, so the long list mounts the new replies only after a return to the latest reply.
  // On a busy host the replies can take more than 5 s.
  await workspace.returnToLatest();
  await expect(page.getByText('Live reply 19', { exact: true })).toBeAttached({ timeout: 30000 });
  const live = { shownAfter: Date.now() - pushed, ...await workspace.sample() };
  // Assert
  expect(load.stages['group-chat-activity']?.count).toBeGreaterThan(0);
  expect(load.stages['visible-messages']?.count).toBeGreaterThan(0);
  expect(recovery.timeline['transport-connected']).not.toBeNull();
  expect(recovery.timeline['list-refreshed']).not.toBeNull();
  expect(live.stages.publish?.count).toBeGreaterThanOrEqual(20);
  const result = { project: testInfo.project.name, load, recovery, live };
  await testInfo.attach('perf-baseline', { body: JSON.stringify(result, null, 2), contentType: 'application/json' });
  console.log('PERF_BASELINE ' + JSON.stringify(result));
});

test('a long chat should follow tall replies and preserve a manual history position', async ({ page }) => {
  // Arrange
  const server = new HappyServer();
  await server.install(page); await server.setWorking(false); await server.setMessages(toolHeavyHistory(120));
  await page.route('https://api.cluster-fluster.com/v3/sessions/real-session/messages?**', route => route.fulfill({
    contentType: 'application/json', headers: { 'Access-Control-Allow-Origin': '*' },
    body: JSON.stringify({ messages: server.messages, hasMore: false }),
  }));
  const workspace = new PerformancePage(page);
  await workspace.openSession();
  // Act / Assert
  for (let index = 0; index < 4; index++) {
    await server.pushReply(`### Tall reply ${index}\n\n${'A line of context.\n\n'.repeat(8)}`);
    await expect(page.getByRole('heading', { name: `Tall reply ${index}`, exact: true })).toBeAttached();
    await expect.poll(async () => (await workspace.conversationPosition()).remaining).toBeLessThan(2);
  }
  await workspace.readHistory();
  const position = await workspace.conversationPosition();
  await server.pushReply('### Another tall reply\n\n' + 'A line of context.\n\n'.repeat(8));
  // The long list does not mount a reply far below the reader, so the added height shows that the reply arrived.
  await expect.poll(async () => (await workspace.conversationPosition()).remaining).toBeGreaterThan(position.remaining);
  expect((await workspace.conversationPosition()).top).toBe(position.top);
  await workspace.returnToLatest();
  await expect(page.getByRole('heading', { name: 'Another tall reply', exact: true })).toBeVisible();
});
