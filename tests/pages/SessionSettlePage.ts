import { expect, type Locator } from '@playwright/test';
import { SessionPinPage } from './SessionPinPage';

export const settleGuide = 'Settle sessions · Interactive demo';
export const settleExamples = ['Settle example · Fix the login copy', 'Settle example · Update the setup guide'] as const;

export class SessionSettlePage extends SessionPinPage {
  settleButton(title: string) { return this.sessionList().getByRole('button', { name: `Settle ${title}`, exact: true }); }
  archivedToast() { return this.page.getByRole('status').filter({ hasText: 'Session archived' }); }
  opacity(locator: Locator) { return locator.evaluate(element => Number(getComputedStyle(element).opacity)); }
  async moveAway() {
    const heading = (await this.sessionList().getByRole('heading', { level: 1 }).boundingBox())!;
    await this.page.mouse.move(heading.x + 2, heading.y + 2);
  }
  async revealRow(title: string) {
    await this.ensureListOpen();
    const row = this.sessionRow(title);
    await row.evaluate(element => element.scrollIntoView({ block: 'center' }));
    return row;
  }
  // Hover reveals the button. One click archives the row, with no menu or dialog.
  async settleWithPointer(title: string, size: number) {
    const row = await this.revealRow(title), settle = this.settleButton(title);
    await this.moveAway();
    await expect.poll(() => this.opacity(settle)).toBe(0);
    await row.hover();
    await expect.poll(() => this.opacity(settle)).toBe(1);
    const box = (await settle.boundingBox())!;
    expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(size);
    await this.expectNoPageOverflow();
    const dialogs = await this.page.getByRole('dialog').count();
    await settle.click();
    await this.expectSettled(title, dialogs);
  }
  // Hover and select Settle without waiting for the result.
  async pressSettle(title: string) {
    const row = await this.revealRow(title);
    await row.hover();
    await this.settleButton(title).click();
  }
  async keepWorktreeFiles(path: string) {
    await expect(this.worktreeDialog()).toContainText(path);
    await this.worktreeDialog().getByRole('button', { name: 'Keep files', exact: true }).click();
  }
  async settleWithKeyboard(title: string) {
    const row = await this.revealRow(title), settle = this.settleButton(title);
    await this.moveAway();
    await row.focus();
    // Safari moves to buttons with Option+Tab only.
    const webkit = this.page.context().browser()?.browserType().name() === 'webkit';
    await this.page.keyboard.press(webkit ? 'Alt+Tab' : 'Tab');
    await expect(settle).toBeFocused();
    await expect.poll(() => this.opacity(settle)).toBe(1);
    const dialogs = await this.page.getByRole('dialog').count();
    await this.page.keyboard.press('Enter');
    await this.expectSettled(title, dialogs);
  }
  // The list can be a drawer dialog. Settle must not open another dialog or the menu.
  async expectSettled(title: string, dialogs: number) {
    await expect(this.menu()).toHaveCount(0);
    await expect(this.page.getByRole('dialog')).toHaveCount(dialogs);
    await expect(this.sessionRow(title)).toHaveCount(0);
    await expect(this.archivedToast()).toBeVisible();
  }
  async listView(archived: boolean) {
    await this.setListVisibility(archived);
    await expect(this.sessionList().getByRole('heading', { level: 1, name: archived ? 'Archived' : 'Sessions', exact: true })).toBeVisible();
  }
  // Restore from the archive view, so the example can be settled again.
  async restoreRow(title: string) {
    await this.listView(true);
    const row = await this.revealRow(title);
    await expect(row).toBeVisible();
    await expect(this.settleButton(title)).toHaveCount(0);
    await this.activate(this.rowActions(title));
    await this.activate(this.menu().getByRole('menuitem', { name: 'Restore session', exact: true }));
    await expect(this.sessionRow(title)).toHaveCount(0);
    await this.listView(false);
    await expect(this.sessionRow(title)).toBeVisible();
  }
  savedArchive(id: string) {
    return this.page.evaluate(id => JSON.parse(localStorage.getItem('rayno.demo.v1') || '{"sessions":[]}').sessions
      .find((session: { id: string }) => session.id === id)?.archived, id);
  }
}
