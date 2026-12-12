import type { Session } from './types';

export const modelSelectionDemoId = 'model-selection-demo';

export function createModelSelectionDemo(now = Date.now()): Session {
  return {
    id: modelSelectionDemoId, title: 'Model & effort · Interactive demo', workspace: 'rayno', project: 'Rayno',
    path: '/demo/workspace', branch: 'demo/model-selection', machineId: 'mbp', agent: 'Codex',
    model: 'gpt-6.2-sol', effort: 'high', status: 'idle', unread: false, archived: false,
    createdAt: now, updatedAt: now, additions: 0, deletions: 0,
    messages: [{
      id: `${modelSelectionDemoId}-intro`, role: 'assistant', sentAt: now,
      content: '### Try model and effort selection\n\nOpen **Model and effort** beside the message field. Try **GPT-6.3 Astra → Ultra**, **GPT-6.2 Sol → Max**, or **GPT-6 Luna → Max**. A session that already uses an earlier model keeps it.\n\nChoose **Done**, send a message, then reopen the picker or reload to check your selection. Choose another model and effort to repeat. To try Claude, open [New session](/new?demo=1), select **Claude**, then choose **Fable 5.2**, **Opus 5.5**, **Sonnet 5.5**, or **Haiku 5.5**.\n\nThe browser simulates replies at every effort level.',
    }],
  };
}
