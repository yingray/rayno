import { readFileSync } from 'node:fs';
import { test, expect } from '@playwright/test';
import { FileAttachmentsPage } from './pages/FileAttachmentsPage';

const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

for (const [width, height] of [[320, 640], [360, 740], [390, 844], [430, 932], [390, 360], [844, 390]]) {
  test(`file demo should attach, preview, send, play, and download files at ${width}x${height}`, async ({ page }) => {
    // Arrange
    const demo = new FileAttachmentsPage(page);
    await page.setViewportSize({ width, height });
    await demo.openFileDemo();

    // Act
    const download = await demo.downloadReceived('shipment-report.pdf');
    const audio = await demo.playReceived('voice-note.mp3', 'Audio voice-note.mp3');
    const video = await demo.playReceived('screen-recording.mp4', 'Video screen-recording.mp4');
    await demo.addSamples();
    await demo.previewAudio();
    await demo.sendWithout('rates.xlsx');

    // Assert
    expect(download.suggestedFilename()).toBe('shipment-report.pdf');
    expect(readFileSync(await download.path()).subarray(0, 5).toString()).toBe('%PDF-');
    await expect.poll(() => audio.evaluate((element: HTMLMediaElement) => element.readyState)).toBeGreaterThan(0);
    if (await video.evaluate((element: HTMLVideoElement) => element.canPlayType('video/mp4; codecs="avc1.42E01E"') !== ''))
      await expect.poll(() => video.evaluate((element: HTMLMediaElement) => element.readyState)).toBeGreaterThan(0);
    await expect.poll(() => demo.sentFiles()).toEqual([
      'shipment-report.pdf application/pdf', 'voice-note.mp3 audio/mpeg', 'screen-recording.mp4 video/mp4']);
    await demo.addSamples();
    await demo.expectNoPageOverflow();
  });
}

test('file demo should be listed and keep older saved sessions, drafts, and preferences', async ({ page }) => {
  // Arrange
  const demo = new FileAttachmentsPage(page);
  await page.addInitScript(() => {
    if (!localStorage.getItem('rayno.demo.v1')) localStorage.setItem('rayno.demo.v1', JSON.stringify({
      version: 1, sessions: [{ id: 'existing-demo', title: 'Keep this session', workspace: 'rayno', project: 'Rayno',
        path: '/demo/rayno', branch: 'main', machineId: 'mbp', agent: 'Claude', model: 'claude-opus-5',
        status: 'idle', unread: false, archived: false, createdAt: 1, updatedAt: 1, additions: 0, deletions: 0, messages: [] }],
      preferences: { chatWidth: 'standard' }, drafts: { untouched: 'Keep this draft' },
      newDraft: { prompt: 'Keep this task' }, recentPaths: [],
    }));
  });

  // Act
  await page.goto('/sessions?demo=1');
  await expect(demo.sessionRow('Files, audio and video · Interactive demo')).toBeVisible();
  await demo.openFileDemo();

  // Assert
  await expect(demo.card('rates.xlsx')).toBeVisible();
  const saved = await page.evaluate(() => JSON.parse(localStorage.getItem('rayno.demo.v1')!));
  expect(saved.sessions.find((session: { id: string }) => session.id === 'existing-demo')?.title).toBe('Keep this session');
  expect(saved.drafts.untouched).toBe('Keep this draft');
  expect(saved.newDraft.prompt).toBe('Keep this task');
  expect(saved.preferences.chatWidth).toBe('standard');
});

test('chosen files should reject unsupported types and keep the draft', async ({ page }) => {
  // Arrange
  const demo = new FileAttachmentsPage(page);
  await demo.openFileDemo();
  await demo.message().fill('Keep this draft');

  // Act
  await demo.fileInput().setInputFiles([{ name: 'archive.zip', mimeType: 'application/zip', buffer: Buffer.from('PK') }]);

  // Assert
  await expect(page.getByText('archive.zip is not supported. Attach images, audio, video, PDF, Office, CSV, or text files.', { exact: true })).toBeVisible();
  await expect(demo.message()).toHaveValue('Keep this draft');
  await demo.fileInput().setInputFiles([{ name: 'notes.md', mimeType: '', buffer: Buffer.from('# Notes') }]);
  await expect(demo.remove('notes.md')).toBeVisible();
});

test('a new session should accept documents and media', async ({ page }) => {
  // Arrange
  const demo = new FileAttachmentsPage(page);
  await page.goto('/new?demo=1');
  await expect(demo.prompt()).toBeVisible();

  // Act
  await page.getByLabel('Choose new session files', { exact: true }).setInputFiles([
    { name: 'brief.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4') },
    { name: 'call.m4a', mimeType: 'audio/x-m4a', buffer: Buffer.from('audio') },
  ]);
  await demo.prompt().fill('Summarize the brief and the call');
  await demo.activate(demo.start());

  // Assert
  await expect(demo.message()).toBeVisible();
  await expect.poll(() => page.evaluate(() => {
    const state = JSON.parse(localStorage.getItem('rayno.demo.v1')!);
    return state.sessions.flatMap((session: { messages: { attachments?: { name: string; type: string }[] }[] }) =>
      session.messages.flatMap(m => m.attachments || [])).filter((a: { name: string }) => ['brief.pdf', 'call.m4a'].includes(a.name))
      .map((a: { name: string; type: string }) => `${a.name} ${a.type}`);
  })).toEqual(['brief.pdf application/pdf', 'call.m4a audio/x-m4a']);
});

test('a live send should upload an encrypted document with its MIME type, and a received file should download', async ({ page }) => {
  // Arrange
  const { HappyServer } = await import('./fixtures/HappyServer');
  const server = new HappyServer();
  await server.install(page);
  const sheet = readFileSync('src/data/demoFiles/rates.xlsx');
  await server.serveBlob('ref-rates', await server.encryption.encryptBlob(new Uint8Array(sheet), server.dataKey));
  await server.setMessages([{ role: 'session', meta: { sentFrom: 'web' }, content: {
    id: 'received-sheet', time: 1700000000000, role: 'user',
    ev: { t: 'file', name: 'rates.xlsx', size: sheet.length, mimeType: xlsx, ref: 'ref-rates' } } }]);
  const demo = new FileAttachmentsPage(page);
  await demo.route('/session/real-session');
  await demo.expectConnected();

  // Act
  const download = await demo.downloadReceived('rates.xlsx');
  await demo.fileInput().setInputFiles([{ name: 'report.pdf', mimeType: 'application/pdf', buffer: Buffer.from('%PDF-1.4 sample') }]);
  await demo.activate(demo.sendButton());

  // Assert
  expect(readFileSync(await download.path())).toEqual(sheet);
  await expect.poll(() => server.uploadRequests.length).toBe(1);
  await expect.poll(() => server.sends.length).toBe(2);
  const file = await server.encryption.decrypt<Record<string, any>>(server.sends[0].content, server.dataKey);
  expect(file.content.data.ev).toMatchObject({ t: 'file', name: 'report.pdf', mimeType: 'application/pdf' });
});

test('media without a usable type should preview and play with the type of its extension', async ({ page }) => {
  // Arrange
  const { HappyServer } = await import('./fixtures/HappyServer');
  const server = new HappyServer();
  await server.install(page);
  const audio = readFileSync('src/data/demoFiles/voice-note.mp3');
  await server.serveBlob('ref-voice', await server.encryption.encryptBlob(new Uint8Array(audio), server.dataKey));
  await server.setMessages([{ role: 'session', meta: { sentFrom: 'web' }, content: {
    id: 'received-voice', time: 1700000000000, role: 'user',
    ev: { t: 'file', name: 'received.mp3', size: audio.length, mimeType: 'application/octet-stream', ref: 'ref-voice' } } }]);
  const demo = new FileAttachmentsPage(page);
  await demo.route('/session/real-session');
  await demo.expectConnected();

  // Act
  const received = await demo.playReceived('received.mp3', 'Audio received.mp3');
  await demo.chooseUntyped('voice.mp3', audio);
  const preview = await demo.previewPlayer('voice.mp3', 'Audio voice.mp3');

  // Assert
  expect(await demo.blobType(received)).toBe('audio/mpeg');
  await expect.poll(() => received.evaluate((element: HTMLMediaElement) => element.readyState)).toBeGreaterThan(0);
  expect(await demo.blobType(preview)).toBe('audio/mpeg');
  await expect.poll(() => preview.evaluate((element: HTMLMediaElement) => element.readyState)).toBeGreaterThan(0);
});
