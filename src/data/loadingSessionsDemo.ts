import type { Session } from './types';

export const loadingSessionsDemoId = 'loading-sessions-demo';
export const loadingExampleIds = ['loading-example-api', 'loading-example-checks'] as const;

const guide = [
  '### Loading sessions',
  '',
  'Active running sessions move out of the main session list into an expandable **Loading sessions** block at the bottom of the list.',
  '',
  '1. Open the session list and look at the **Loading sessions** block at the bottom. It starts expanded and shows each running session without duplicating it in the main list.',
  '2. Select the **Loading sessions** header to collapse or expand the block.',
  '3. Use **Start loading examples** below to move two sample sessions into the bottom block, or **Finish all loading** to return all running sessions to the main list and hide the block.',
  '',
  'You can also send a message in any demo session to watch it move into **Loading sessions** while the simulated reply runs, then return when finished.',
].join('\n');

function sample(id: string, title: string, workspace: string, age: number, now: number): Session {
  return {
    id,
    title,
    workspace,
    project: 'Rayno',
    path: `/demo/${id}`,
    branch: `demo/${id}`,
    machineId: 'mbp',
    agent: 'Claude',
    model: 'claude-opus-5',
    effort: 'high',
    status: 'idle',
    unread: false,
    archived: false,
    createdAt: now - age,
    updatedAt: now - age,
    additions: 0,
    deletions: 0,
    messages: [
      {
        id: `${id}-intro`,
        role: 'assistant',
        sentAt: now - age,
        content: 'This sample session moves into the bottom **Loading sessions** block while running, and returns to the main list when finished.',
      },
    ],
  };
}

export function createLoadingSessionsDemo(now = Date.now()): Session[] {
  const hour = 3600000;
  return [
    {
      ...sample(loadingSessionsDemoId, 'Loading sessions · Interactive demo', 'Examples', 5 * hour, now),
      messages: [{ id: 'loading-sessions-intro', role: 'assistant', sentAt: now - 5 * hour, content: guide }],
    },
    sample(loadingExampleIds[0], 'Loading example · Index API routes', 'api-gateway', 5 * hour + 60000, now),
    sample(loadingExampleIds[1], 'Loading example · Run mobile checks', 'happy-web', 5 * hour + 120000, now),
  ];
}
