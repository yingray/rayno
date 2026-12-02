import type { Session } from './types';

export const settleSessionsDemoId = 'settle-sessions-demo';

const guide = [
  '### Settle sessions',
  '',
  'When a task is done, settle its session. Settle archives the session in one step.',
  '',
  '1. On a computer, move the pointer over a row in the session list. A ✓ button shows next to the row actions.',
  '2. Select ✓ (**Settle**). The session moves to **Archived** at once. No menu or confirmation opens.',
  '3. To repeat, select **Archived sessions** at the top of the list. Open the actions of a settled row, and select **Restore session**.',
  '',
  'Try it with the two **Settle example** rows next to this session. You can also settle this session.',
  '',
  'Touch screens have no hover. On a phone or tablet, press and hold a row, or open the row actions, and select **Archive session**.',
].join('\n');

function example(id: string, title: string, age: number, now: number): Session {
  return {
    id, title, workspace: 'Examples', project: 'Rayno', path: '/demo/settle-sessions', branch: 'demo/settle-sessions',
    machineId: 'mbp', agent: 'Claude', model: 'claude-opus-5', effort: 'high',
    status: 'idle', unread: false, archived: false, createdAt: now - age, updatedAt: now - age,
    additions: 0, deletions: 0,
    messages: [{ id: `${id}-done`, role: 'assistant', sentAt: now - age, content:
      'This sample task is done. Move the pointer over this row in the session list, and select ✓ to settle it.' }],
  };
}

// The guide and two finished sample tasks. Restore a settled row from Archived to try it again.
export function createSettleSessionsDemo(now = Date.now()): Session[] {
  const hour = 3600000;
  return [
    { ...example(settleSessionsDemoId, 'Settle sessions · Interactive demo', 6 * hour, now),
      messages: [{ id: 'settle-sessions-intro', role: 'assistant', sentAt: now - 6 * hour, content: guide }] },
    example('settle-example-login', 'Settle example · Fix the login copy', 6 * hour + 60000, now),
    example('settle-example-docs', 'Settle example · Update the setup guide', 6 * hour + 120000, now),
  ];
}
