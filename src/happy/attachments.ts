import type { Attachment } from '../data/types';

// The Happy server accepts encrypted blobs up to 10 MB. Encryption adds 40 bytes.
export const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024 - 40;
export const MAX_ATTACHMENTS = 20;
export type AttachmentKind = 'image' | 'audio' | 'video' | 'document' | 'spreadsheet' | 'presentation';
// Only these image types show inline. The browser and the agents decode them everywhere.
const rasterTypes = new Set(['image/png', 'image/jpeg', 'image/gif', 'image/webp']);
// Common document types. Images, audio, and video use their own MIME families.
// Maps, not plain objects: a name such as `file.constructor` must not find an inherited key.
const documentTypes = new Map<string, Exclude<AttachmentKind, 'image' | 'audio' | 'video'>>(Object.entries({
  'application/pdf': 'document',
  'application/msword': 'document',
  'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'document',
  'application/vnd.oasis.opendocument.text': 'document',
  'application/rtf': 'document',
  'text/rtf': 'document',
  'text/plain': 'document',
  'text/markdown': 'document',
  'application/json': 'document',
  'application/vnd.ms-excel': 'spreadsheet',
  'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet': 'spreadsheet',
  'application/vnd.oasis.opendocument.spreadsheet': 'spreadsheet',
  'text/csv': 'spreadsheet',
  'text/tab-separated-values': 'spreadsheet',
  'application/vnd.ms-powerpoint': 'presentation',
  'application/vnd.openxmlformats-officedocument.presentationml.presentation': 'presentation',
  'application/vnd.oasis.opendocument.presentation': 'presentation',
} as const));
// Some systems give no type, or a vendor type, for these files. The extension then decides.
const extensionTypes = new Map<string, string>(Object.entries({
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp',
  heic: 'image/heic', heif: 'image/heif', avif: 'image/avif', bmp: 'image/bmp', tif: 'image/tiff', tiff: 'image/tiff',
  svg: 'image/svg+xml',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', aac: 'audio/aac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg',
  opus: 'audio/opus', flac: 'audio/flac', aif: 'audio/aiff', aiff: 'audio/aiff', amr: 'audio/amr', weba: 'audio/webm',
  mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', webm: 'video/webm', mkv: 'video/x-matroska',
  avi: 'video/x-msvideo', '3gp': 'video/3gpp', mpeg: 'video/mpeg', mpg: 'video/mpeg',
  pdf: 'application/pdf', doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  odt: 'application/vnd.oasis.opendocument.text', rtf: 'application/rtf', txt: 'text/plain', md: 'text/markdown',
  json: 'application/json', xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ods: 'application/vnd.oasis.opendocument.spreadsheet', csv: 'text/csv', tsv: 'text/tab-separated-values',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odp: 'application/vnd.oasis.opendocument.presentation',
}));
/** The file picker filter: every type that `attachmentType` accepts. */
export const ATTACHMENT_ACCEPT = 'image/*,audio/*,video/*,.pdf,.doc,.docx,.odt,.rtf,.txt,.md,.json,.xls,.xlsx,.ods,.csv,.tsv,.ppt,.pptx,.odp';
const extension = (name: string) => /\.([a-z0-9]+)$/i.exec(name)?.[1].toLowerCase() || '';
const mediaFamily = (type: string) => /^(image|audio|video)\/[a-z0-9.+-]+$/.test(type);

/** The MIME type to send for a file, or '' when Rayno does not accept the file. */
export function attachmentType(file: { name: string; type: string }) {
  const type = file.type.split(';')[0].trim().toLowerCase();
  if (mediaFamily(type) || documentTypes.get(type)) return type;
  return extensionTypes.get(extension(file.name)) || '';
}
/** The kind of a sent or received file. Old file events have no type: they are images. */
export function attachmentKind(file: { name: string; type: string }): AttachmentKind | null {
  if (!file.type) return extension(file.name) && extensionTypes.get(extension(file.name))
    ? attachmentKind({ name: file.name, type: attachmentType(file) }) : 'image';
  const type = attachmentType(file);
  if (!type) return null;
  const family = type.split('/')[0];
  if (family === 'image' || family === 'audio' || family === 'video') return family;
  return documentTypes.get(type) || null;
}
/** True for the image types that show inline as a picture. */
export function inlineImage(file: { name: string; type: string }) {
  const known = extensionTypes.get(extension(file.name));
  if (!file.type && !known) return true;
  return rasterTypes.has(attachmentType(file.type ? file : { ...file, type: known || '' }));
}
// Use the stated type only for a safe preview: never markup that runs in the app origin.
export function safeBlobType(type: string) {
  const value = type.split(';')[0].trim().toLowerCase();
  if (value === 'image/svg+xml' || !(mediaFamily(value) || documentTypes.get(value))) return 'application/octet-stream';
  return value;
}
export function formatBytes(size: number) {
  if (size < 1024) return `${size} B`;
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`;
  return `${(size / 1024 / 1024).toFixed(1)} MB`;
}
// Some browsers expose pasted screenshots through items without a files entry.
export function pastedFiles(data: DataTransfer): File[] {
  const files = Array.from(data.files).filter(file => attachmentType(file));
  if (files.length) return files;
  return Array.from(data.items)
    .filter(item => item.kind === 'file')
    .map(item => item.getAsFile()).filter((file): file is File => file !== null && !!attachmentType(file));
}
export function validateAttachments(files: readonly Attachment[]) {
  if (files.length > MAX_ATTACHMENTS) throw new Error('Attach up to 20 files per message.');
  for (const file of files) {
    if (!attachmentType(file))
      throw new Error(`${file.name || 'This file'} is not supported. Attach images, audio, video, PDF, Office, CSV, or text files.`);
    if (!file.file || file.size <= 0 || file.file.size > MAX_ATTACHMENT_BYTES)
      throw new Error('Each file must be smaller than 10 MB.');
  }
}
export function selectedFiles(files: File[], current: File[]) {
  const next = [...current, ...files];
  validateAttachments(next.map(file => toAttachment(file, true)));
  return next;
}
/** The attachment for a chosen file. The demo keeps only the name, size, and type. */
export function toAttachment(file: File, withFile: boolean): Attachment {
  return { name: file.name, size: file.size, type: attachmentType(file) || file.type, ...(withFile ? { file } : {}) };
}
export function imageMime(bytes: Uint8Array): string {
  if (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47) return 'image/png';
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'image/jpeg';
  if (bytes[0] === 0x47 && bytes[1] === 0x49 && bytes[2] === 0x46 && bytes[3] === 0x38) return 'image/gif';
  if (new TextDecoder().decode(bytes.slice(0, 4)) === 'RIFF' && new TextDecoder().decode(bytes.slice(8, 12)) === 'WEBP') return 'image/webp';
  throw new Error('This attachment is not a supported image.');
}
// Send account credentials only to the configured API origin, never to object storage.
export function transferUrl(value: string, server: string) {
  const url = new URL(value, server);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)))
    throw new Error('The file server returned an unsafe transfer address.');
  if (url.username || url.password) throw new Error('The file transfer address is invalid.');
  return url;
}
