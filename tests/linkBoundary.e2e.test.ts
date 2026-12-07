import { expect, test, type Page } from '@playwright/test';
import { HappyServer } from './fixtures/HappyServer';
import { createInitialState } from '../src/data/fixtures';
import { linkBoundaryDemoId, linkBoundaryDemoUrl } from '../src/data/linkBoundaryDemo';

const demoLinks = [linkBoundaryDemoUrl, `${linkBoundaryDemoUrl}?clip=1`, `${linkBoundaryDemoUrl}?clip=2`, linkBoundaryDemoUrl, 'https://example.com/wiki/台灣'];

function sample(page: Page) {
  return page.locator('[data-markdown-content]').filter({ hasText: '頁面會並排播放' }).first();
}

// Select a link and return the URL that the new tab requests.
async function open(page: Page, index: number, touch: boolean): Promise<string> {
  const link = sample(page).getByRole('link').nth(index);
  await link.scrollIntoViewIfNeeded();
  const [popup] = await Promise.all([page.waitForEvent('popup'), touch ? link.tap() : link.click()]);
  await popup.waitForURL(/example\.com/);
  const url = decodeURI(popup.url());
  await popup.close();
  return url;
}

test.beforeEach(async ({ context }) => {
  await context.route(/^https:\/\/example\.com\//, route => route.fulfill({ contentType: 'text/html', body: '<title>Sample</title>' }));
});

for (const [width, height] of [[320, 640], [360, 740], [390, 844], [430, 932], [390, 360], [844, 390]]) {
  test(`bare URLs should end before full-width punctuation in the demo at ${width}x${height}`, async ({ page }, info) => {
    // Arrange: demo data that a browser saved before this example existed, with a draft.
    const saved = createInitialState();
    saved.sessions = saved.sessions.filter(session => session.id !== linkBoundaryDemoId);
    await page.addInitScript(state => {
      if (!localStorage.getItem('rayno.demo.v1')) localStorage.setItem('rayno.demo.v1', state);
    }, JSON.stringify(saved));
    await page.setViewportSize({ width, height });

    // Act
    await page.goto(`/session/${linkBoundaryDemoId}?demo=1`);

    // Assert: each link holds only its URL, and the sentence stays plain text.
    const links = sample(page).getByRole('link');
    await expect(links).toHaveText(demoLinks);
    expect((await links.evaluateAll(nodes => nodes.map(node => decodeURI((node as HTMLAnchorElement).href))))).toEqual(demoLinks);
    await expect(sample(page)).toContainText(`${linkBoundaryDemoUrl}。頁面會並排播放 6 支影片。`);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    // The interaction repeats: select the first link two times, then the others.
    const touch = !!info.project.use.hasTouch;
    for (const index of [0, 0, 1, 2, 3, 4]) expect(await open(page, index, touch)).toBe(demoLinks[index]);
  });
}

test('a bare URL in a live reply should end before the full-width period', async ({ page }) => {
  // Arrange
  const url = 'https://example.com:8896';
  const server = new HappyServer();
  await server.install(page); await server.setWorking(false); server.sessions[0].agentState = null;
  await server.setMessages([{ role: 'session', content: { role: 'agent', turn: 'link-turn', ev: { t: 'text',
    text: `比較頁做好了：${url}。頁面會並排播放 6 支影片，底部有對照表。` } } }]);

  // Act
  await page.goto('/session/real-session');

  // Assert
  const link = sample(page).getByRole('link');
  await expect(link).toHaveText(url);
  await expect(link).toHaveAttribute('href', url);
  await expect(sample(page)).toContainText(`${url}。頁面會並排播放 6 支影片，底部有對照表。`);
});
