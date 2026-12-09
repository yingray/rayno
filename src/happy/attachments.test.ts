import { describe, expect, it } from 'vitest';
import sodium from 'libsodium-wrappers';
import { deriveKey, HappyCrypto } from './crypto';
import { attachmentKind, attachmentType, imageMime, inlineImage, MAX_ATTACHMENT_BYTES, pastedFiles, safeBlobType, transferUrl, validateAttachments } from './attachments';
import { resumeUnavailable } from './resume';

describe('file attachments', () => {
  it('should use the upstream secretbox format and isolate session keys when encrypting images', async () => {
    // Arrange
    const secret = new Uint8Array(32).fill(1), key = new Uint8Array(32).fill(2);
    const encryption = await HappyCrypto.create(secret), bytes = new Uint8Array([137, 80, 78, 71, 1, 2]);
    // Act
    const bundle = await encryption.encryptBlob(bytes, key);
    // Assert
    const upstreamKey = await deriveKey(key, 'Happy Blobs', ['session']);
    expect(sodium.crypto_secretbox_open_easy(bundle.slice(24), bundle.slice(0, 24), upstreamKey)).toEqual(bytes);
    await expect(encryption.decryptBlob(bundle, null)).rejects.toThrow('decrypt');
    bundle[40] ^= 1;
    await expect(encryption.decryptBlob(bundle, key)).rejects.toThrow('decrypt');
  });
  it('should use the master blob subkey for legacy sessions without exposing the account key', async () => {
    // Arrange
    const secret = new Uint8Array(32).fill(3), bytes = new Uint8Array([1, 2, 3]);
    const encryption = await HappyCrypto.create(secret);
    // Act
    const bundle = await encryption.encryptBlob(bytes, null);
    // Assert
    expect(sodium.crypto_secretbox_open_easy(bundle.slice(24), bundle.slice(0, 24), await deriveKey(secret, 'Happy Blobs', ['master']))).toEqual(bytes);
  });
  it('should reject oversized and unsupported files before any transfer', () => {
    // Arrange
    const file = new File(['abc'], 'image.png', { type: 'image/png' });
    const image = { name: file.name, type: file.type, size: file.size, file };
    // Act / Assert
    expect(() => validateAttachments([image])).not.toThrow();
    expect(() => validateAttachments([{ ...image, name: 'tool.exe', type: 'application/x-msdownload' }])).toThrow('tool.exe is not supported');
    expect(() => validateAttachments([{ ...image, file: { size: MAX_ATTACHMENT_BYTES + 1 } as File }])).toThrow('10 MB');
    expect(() => validateAttachments(Array(21).fill(image))).toThrow('20 files');
    expect(() => imageMime(new TextEncoder().encode('<svg>'))).toThrow('supported image');
    expect(() => transferUrl('http://storage.example.com/blob', 'https://happy.example.com')).toThrow('unsafe');
    expect(transferUrl('/blob', 'https://happy.example.com').origin).toBe('https://happy.example.com');
  });
  it('should accept media and common documents and use the extension when the browser gives no type', () => {
    // Arrange
    const xlsx = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
    // Act / Assert
    expect(attachmentType({ name: 'clip.mov', type: 'video/quicktime' })).toBe('video/quicktime');
    expect(attachmentType({ name: 'memo.m4a', type: 'audio/x-m4a' })).toBe('audio/x-m4a');
    expect(attachmentType({ name: 'photo.HEIC', type: '' })).toBe('image/heic');
    expect(attachmentType({ name: 'rates.xlsx', type: '' })).toBe(xlsx);
    expect(attachmentType({ name: 'rates.csv', type: 'application/vnd.ms-excel' })).toBe('application/vnd.ms-excel');
    expect(attachmentType({ name: 'report.pdf', type: 'application/x-unknown' })).toBe('application/pdf');
    expect(attachmentType({ name: 'notes.txt', type: 'text/plain; charset=utf-8' })).toBe('text/plain');
    expect(attachmentType({ name: 'page.html', type: 'text/html' })).toBe('');
    expect(attachmentType({ name: 'archive.zip', type: 'application/zip' })).toBe('');
    expect(attachmentKind({ name: 'rates.xlsx', type: xlsx })).toBe('spreadsheet');
    expect(attachmentKind({ name: 'deck.pptx', type: '' })).toBe('presentation');
    expect(attachmentKind({ name: 'voice.mp3', type: 'audio/mpeg' })).toBe('audio');
  });
  it('should show only raster images inline and keep old untyped file events as images', () => {
    // Arrange / Act / Assert
    expect(inlineImage({ name: 'screen.png', type: 'image/png' })).toBe(true);
    expect(inlineImage({ name: 'claude-image-1', type: '' })).toBe(true);
    expect(inlineImage({ name: 'photo.heic', type: 'image/heic' })).toBe(false);
    expect(inlineImage({ name: 'icon.svg', type: '' })).toBe(false);
    expect(inlineImage({ name: 'report.pdf', type: '' })).toBe(false);
    expect(attachmentKind({ name: 'pasted', type: '' })).toBe('image');
  });
  it('should not take inherited object keys as file types', () => {
    // Arrange
    const file = { name: 'notes.constructor', type: '' };
    // Act
    const type = attachmentType(file);
    // Assert
    expect(type).toBe('');
    expect(inlineImage(file)).toBe(true);
    expect(attachmentKind({ name: 'notes.bin', type: 'constructor' })).toBeNull();
    expect(safeBlobType('constructor')).toBe('application/octet-stream');
  });
  it('should never give markup types to a loaded file', () => {
    // Arrange / Act / Assert
    expect(safeBlobType('application/pdf')).toBe('application/pdf');
    expect(safeBlobType('video/mp4')).toBe('video/mp4');
    expect(safeBlobType('image/svg+xml')).toBe('application/octet-stream');
    expect(safeBlobType('text/html')).toBe('application/octet-stream');
  });
  it('should take supported files from a paste and leave other clipboard items', () => {
    // Arrange
    const pdf = new File(['%PDF'], 'report.pdf', { type: 'application/pdf' });
    const zip = new File(['PK'], 'archive.zip', { type: 'application/zip' });
    const data = { files: [pdf, zip], items: [] } as unknown as DataTransfer;
    const itemsOnly = { files: [], items: [
      { kind: 'string', type: 'text/plain', getAsFile: () => null },
      { kind: 'file', type: 'application/pdf', getAsFile: () => pdf },
    ] } as unknown as DataTransfer;
    // Act / Assert
    expect(pastedFiles(data)).toEqual([pdf]);
    expect(pastedFiles(itemsOnly)).toEqual([pdf]);
  });
});

describe('session recovery', () => {
  const session = { machineId: 'computer', flavor: 'codex', codexThreadId: 'thread' };
  it('should require the original online computer and an advertised resume capability', () => {
    // Arrange
    const machine = { resumeSupport: { rpcAvailable: true } };
    // Act / Assert
    expect(resumeUnavailable(session, machine, true)).toBe('');
    expect(resumeUnavailable(session, machine, false)).toContain('online');
    expect(resumeUnavailable(session, {}, true)).toContain('Update Happy CLI');
    expect(resumeUnavailable({ machineId: 'computer' }, machine, true)).toContain('recovery ID');
    expect(resumeUnavailable({ ...session, capabilities: { resume: false } }, machine, true)).toContain('does not support');
  });
});
