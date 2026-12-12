import { expect, test } from '@playwright/test';
import { HappyServer } from './fixtures/HappyServer';
import { LiveWorkspacePage } from './pages/LiveWorkspacePage';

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

    // Leading thinking should fold inside the working block rather than render standalone above it
    await expect(page.locator('[data-role="thinking"]')).toHaveCount(0);
    const introWork = page.locator('[data-tool-activity]').first();
    await expect(introWork).toBeVisible();
    await introWork.locator('> button').click();
    await expect(introWork).toContainText('Thinking');
    await expect(introWork).toContainText('agy acp initialize');
    await expect(introWork).toContainText('mcp__happy__change_title');
    await introWork.locator('> button').click();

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

    // Send a message, verify simulated multi-step Antigravity turn completes with folded thinking and repeatable options, and persists after reload
    const composer = page.getByRole('textbox', { name: /Message/i }).first();
    await composer.fill('Check Antigravity ACP integration');
    await page.getByRole('button', { name: /Send/i }).click();
    await expect(page.getByText('Check Antigravity ACP integration', { exact: true })).toBeVisible();
    await expect(page.getByText(/simulated Antigravity turn/i)).toBeVisible({ timeout: 5000 });
    await expect(page.locator('[data-role="thinking"]')).toHaveCount(0);
    await expect(page.locator('[data-tool-activity]')).toHaveCount(2);
    await expect(page.getByRole('button', { name: 'Test thinking in working block' }).last()).toBeVisible();
    await page.reload();
    await expect(page.getByText('Check Antigravity ACP integration', { exact: true })).toBeVisible();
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

test('live Antigravity turn keeps spinner active between tools and folds leading thinking into working block', async ({ page }) => {
  const server = new HappyServer();
  await server.install(page);
  await server.updateAgentState({});
  await server.setWorking(true);
  await server.setMessages([{ role: 'agent', content: { type: 'codex', data: { type: 'message', message: 'From the real protocol' } } }]);
  const workspace = new LiveWorkspacePage(page);
  await workspace.openSession();
  await workspace.expectConnected();

  const start = Date.now() - 10_000;
  const event = (ev: Record<string, unknown>) => ({
    role: 'session',
    content: { id: crypto.randomUUID(), time: Date.now(), role: 'agent', turn: 'agy-turn-1', ev },
  });

  await server.pushEvent({ role: 'user', content: { type: 'text', text: 'Inspect files' } }, 'real-session', true, start);
  await server.pushEvent(event({ t: 'text', text: 'Let me inspect the repository first.', thinking: true }), 'real-session', true, start + 1000);
  await expect(page.getByText('Thinking…', { exact: true })).toBeVisible();

  await server.pushEvent(event({ t: 'tool-call-start', call: 'c1', name: 'read', title: 'Read package.json', description: 'Read package.json', args: { path: 'package.json' } }), 'real-session', true, start + 2000);
  await expect(page.locator('[data-role="thinking"]')).toHaveCount(0);
  const group = page.locator('[data-tool-activity]').last();
  await expect(group).toHaveAttribute('data-active', 'true');
  await expect(group.locator('> button [data-state="running"]')).toHaveCount(1);

  // Tool finishes while the agent is still working in the same turn: header spinner stays running (no flicker to checkmark).
  await server.pushEvent(event({ t: 'tool-call-end', call: 'c1' }), 'real-session', true, start + 4000);
  await expect(group).toHaveAttribute('data-active', 'true');
  await expect(group.locator('> button [data-state="running"]')).toHaveCount(1);

  await server.pushEvent(event({ t: 'text', text: 'Inspection complete.' }), 'real-session', true, start + 6000);
  await server.setWorking(false);
  await expect(page.getByText('Inspection complete.')).toBeVisible();
  await expect(group.locator('> button')).toContainText('1 tool');
  await group.locator('> button').click();
  await expect(group).toContainText('Thinking');
  await expect(group).toContainText('Read package.json');
});
