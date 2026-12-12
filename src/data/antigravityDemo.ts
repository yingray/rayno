import type { Session } from './types';

export const antigravityDemoId = 'antigravity-demo';
export const demoAgyConversationId = '00000000-0000-4000-8000-0000000000a9';

export function createAntigravityDemo(now = Date.now()): Session {
  return {
    id: antigravityDemoId,
    agentSessionId: demoAgyConversationId,
    title: 'Antigravity · Interactive demo',
    workspace: 'rayno',
    project: 'Rayno',
    path: '/demo/workspace',
    branch: 'demo/antigravity',
    machineId: 'mbp',
    agent: 'Antigravity',
    model: 'gemini-4-neon',
    effort: 'high',
    status: 'idle',
    unread: false,
    archived: false,
    createdAt: now,
    updatedAt: now,
    additions: 0,
    deletions: 0,
    messages: [
      {
        id: `${antigravityDemoId}-intro`,
        role: 'assistant',
        sentAt: now,
        thinking: 'Checking Antigravity ACP capabilities: models, thought_level, mode, image blocks, session/resume, and session/fork are ready.',
        toolCalls: [
          {
            id: `${antigravityDemoId}-tc-1`,
            name: 'agy acp initialize',
            tool: 'acp_initialize',
            input: { protocolVersion: 1, capabilities: ['loadSession', 'resume', 'fork', 'image'] },
            result: { server: 'Antigravity ACP Server', models: 8, modes: 4 },
            ended: true,
          },
        ],
        content:
          '### Try Antigravity (`agy`)\n\n'
          + 'Open **Model and effort** beside the message field to switch between **Gemini 4 Neon** (`Low`–`xHigh`), **Gemini 4 Carbon**, **Gemini 4 Hydrogen**, or **Orchestrator (Neon)** (no effort). Open **Permission mode** to try **Auto**, **Edits**, **Plan**, **Yolo**, or **Default**.\n\n'
          + 'Send any message to test simulated replies, or open [New session](/new?demo=1) to pick **Antigravity** alongside **Claude** and **Codex**. Open [Session info](/session/antigravity-demo/info?demo=1) to copy the **Antigravity conversation ID**, and check **Agent usage** or [Monitor](/monitor?demo=1) to view both **Gemini Models** and **Claude and GPT models** quota groups.\n\n'
          + 'Replies and quota readings in this demo are simulated in your browser; no Happy account or live `agy` CLI is required.',
      },
    ],
  };
}
