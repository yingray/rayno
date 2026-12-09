import type { Attachment, Session } from './types';

export const fileDemoId = 'file-attachments-demo';
// Bundled sample files. They contain only generated test content. `fileDemoSamples.ts` has their URLs.
// This module imports no files, so Playwright tests can import the demo session without a bundler.
export const fileDemoSamples = [
  { ref: 'demo-file-pdf', name: 'shipment-report.pdf', size: 785, type: 'application/pdf' },
  { ref: 'demo-file-xlsx', name: 'rates.xlsx', size: 1691,
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
  { ref: 'demo-file-audio', name: 'voice-note.mp3', size: 8255, type: 'audio/mpeg' },
  { ref: 'demo-file-video', name: 'screen-recording.mp4', size: 31814, type: 'video/mp4' },
] as const;

export function createFileDemo(now = Date.now()): Session {
  const files: Attachment[] = fileDemoSamples.map(({ ref, name, size, type }) => ({ ref, name, size, type }));
  return {
    id: fileDemoId, title: 'Files, audio and video · Interactive demo', workspace: 'rayno', project: 'Rayno',
    path: '/demo/rayno', branch: 'demo/file-attachments', machineId: 'mbp', agent: 'Claude', model: 'claude-opus-5',
    effort: 'high', status: 'idle', unread: false, archived: false, createdAt: now, updatedAt: now, additions: 0, deletions: 0,
    messages: [
      { id: 'file-demo-intro', role: 'assistant', sentAt: now - 2000, content:
        '### Try file attachments\n\nYou can attach images, audio, video, PDF, Word, Excel, PowerPoint, CSV, and text files. Each message takes up to 20 files, and each file must be smaller than 10 MB.\n\n1. Select **Try sample files** above the message field. Four files appear above the text, each with an icon for its type.\n2. Select a file to preview it. Audio and video play in the preview. Remove a file with ×.\n3. Send the files with or without a message. The button adds a new set after each send.\n\nYou can also choose files with **+**, drop them on the message field, or paste a copied file.\n\nThe message below shows files that were already sent. Select **Play** to load audio or video in the chat, or **Download** to save a copy.\n\nIn a live session, Rayno encrypts each file before upload. The Happy CLI gives images to the agent directly. It saves other files on the computer and tells the agent their paths. In this demo, sends and agent replies are simulated, and no file reaches a computer.' },
      { id: 'file-demo-request', role: 'user', sentAt: now - 1000, content: 'Check these files before the review.', attachments: files },
      { id: 'file-demo-reply', role: 'assistant', sentAt: now, content:
        'I opened the four files from the paths that the Happy CLI gave me:\n\n- **shipment-report.pdf**: a one-page report for 2 × 40HC containers.\n- **rates.xlsx**: three lanes. KHH-ORD has the highest rate, USD 3,120.\n- **voice-note.mp3**: a 2-second test tone.\n- **screen-recording.mp4**: a 3-second test pattern.\n\nThis reply is simulated.' },
    ],
  };
}
