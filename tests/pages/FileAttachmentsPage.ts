import { expect, type Locator } from '@playwright/test';
import { ComposerPastePage } from './ComposerPastePage';

export const sampleNames = ['shipment-report.pdf', 'rates.xlsx', 'voice-note.mp3', 'screen-recording.mp4'];

export class FileAttachmentsPage extends ComposerPastePage {
  remove(name: string) { return this.mainChat().getByRole('button', { name: `Remove ${name}`, exact: true }); }
  sampleButton() { return this.mainChat().getByRole('button', { name: 'Try sample files', exact: true }); }
  sendButton() { return this.mainChat().getByRole('button', { name: 'Send message', exact: true }); }
  fileInput() { return this.mainChat().getByLabel('Choose chat files', { exact: true }); }
  async openFileDemo() {
    await this.page.goto('/session/file-attachments-demo?demo=1');
    await expect(this.message()).toBeVisible();
  }
  async expectReachable(control: Locator) {
    // The transcript pins itself to the bottom while the page settles. Scroll again until the control stays visible.
    await expect.poll(async () => {
      await control.scrollIntoViewIfNeeded();
      const box = (await control.boundingBox())!, viewport = this.page.viewportSize()!;
      return box.y >= 0 && box.y + box.height <= viewport.height + 0.5;
    }).toBe(true);
    await this.expectInViewport(control);
    await this.expectTouchTarget(control);
  }
  async addSamples() {
    await this.expectReachable(this.sampleButton());
    await this.activate(this.sampleButton());
    for (const name of sampleNames) await expect(this.remove(name)).toBeVisible();
    await this.expectReachable(this.remove(sampleNames[0]));
  }
  async previewAudio() {
    await this.activate(this.mainChat().getByRole('button', { name: 'voice-note.mp3', exact: true }));
    const dialog = this.page.getByRole('dialog', { name: 'voice-note.mp3', exact: true });
    await expect(dialog.getByText('audio/mpeg · 8.1 KB', { exact: true })).toBeVisible();
    await expect.poll(() => dialog.getByLabel('Audio voice-note.mp3', { exact: true })
      .evaluate((element: HTMLAudioElement) => element.readyState)).toBeGreaterThan(0);
    const close = dialog.getByRole('button', { name: 'Close voice-note.mp3', exact: true });
    const player = dialog.getByLabel('Audio voice-note.mp3', { exact: true });
    // The focus trap of the dialog keeps the player in the keyboard order.
    await close.focus();
    await this.page.keyboard.press('Shift+Tab');
    await expect(player).toBeFocused();
    // Tab moves through the native controls of the player, and then back to Close.
    await close.focus();
    expect(await this.tabStops(player, close)).toBeGreaterThan(1);
    await this.expectReachable(close);
    await this.activate(close);
    await expect(dialog).toHaveCount(0);
  }
  /** The Tab presses that stop on `target` before focus comes back to `end`. */
  async tabStops(target: Locator, end: Locator) {
    // Safari moves to buttons and media controls with Option+Tab only.
    const key = this.page.context().browser()?.browserType().name() === 'webkit' ? 'Alt+Tab' : 'Tab';
    let stops = 0;
    for (let press = 0; press < 12; press++) {
      await this.page.keyboard.press(key);
      if (await end.evaluate(element => element === document.activeElement)) return stops;
      if (await target.evaluate(element => element === document.activeElement)) stops++;
    }
    throw new Error('Tab did not come back to the first control of the dialog.');
  }
  async sendWithout(name: string) {
    await this.activate(this.remove(name));
    await expect(this.remove(name)).toHaveCount(0);
    await this.expectInViewport(this.sendButton());
    await this.activate(this.sendButton());
    await expect(this.remove(sampleNames[0])).toHaveCount(0);
  }
  async sentFiles() {
    return this.page.evaluate(() => {
      const saved = JSON.parse(localStorage.getItem('rayno.demo.v1')!);
      const session = saved.sessions.find((s: { id: string }) => s.id === 'file-attachments-demo');
      return session.messages.filter((m: { id: string; role: string }) => m.role === 'user' && m.id !== 'file-demo-request')
        .flatMap((m: { attachments: { name: string; type: string }[] }) => m.attachments.map(a => `${a.name} ${a.type}`));
    });
  }
  /** Choose a file that has no browser type, as some systems give. `setInputFiles` would take a type from the name. */
  async chooseUntyped(name: string, bytes: Buffer) {
    await this.fileInput().evaluate((input: HTMLInputElement, { name, data }) => {
      const files = new DataTransfer();
      files.items.add(new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], name, { type: '' }));
      input.files = files.files;
      input.dispatchEvent(new Event('change', { bubbles: true }));
    }, { name, data: bytes.toString('base64') });
  }
  async previewPlayer(name: string, label: string) {
    await this.activate(this.mainChat().getByRole('button', { name, exact: true }));
    return this.page.getByRole('dialog', { name, exact: true }).getByLabel(label, { exact: true });
  }
  blobType(player: Locator) {
    return player.evaluate(async (element: HTMLMediaElement) => (await (await fetch(element.src)).blob()).type);
  }
  card(name: string) { return this.mainChat().getByRole('button', { name: `Download ${name}`, exact: true }); }
  async downloadReceived(name: string) {
    const control = this.card(name);
    await this.expectReachable(control);
    const download = this.page.waitForEvent('download');
    await this.activate(control);
    return download;
  }
  async playReceived(name: string, label: string) {
    const play = this.mainChat().getByRole('button', { name: `Play ${name}`, exact: true });
    await this.expectReachable(play);
    await this.activate(play);
    const player = this.mainChat().getByLabel(label, { exact: true });
    await expect(player).toBeVisible();
    await expect(player).toHaveAttribute('src', /^blob:/);
    await expect(play).toHaveCount(0);
    return player;
  }
}
