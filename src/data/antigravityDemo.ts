import type { Message, Session } from './types';

export const antigravityDemoId = 'antigravity-demo';
export const demoAgyConversationId = '00000000-0000-4000-8000-0000000000a9';

export const antigravityDemoChoices = `<options>
<option>Test thinking in working block</option>
<option>Verify continuous loading between tools</option>
<option>Inspect Antigravity handoff and quota</option>
</options>`;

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
        id: `${antigravityDemoId}-think`,
        role: 'assistant',
        sentAt: now - 4000,
        content: '',
        thinking: 'Checking Antigravity ACP capabilities: models, thought_level, mode, Happy MCP change_title, turn-scoped lifecycle, and session/fork are ready.',
      },
      {
        id: `${antigravityDemoId}-tools`,
        role: 'assistant',
        sentAt: now - 3000,
        content: '',
        tools: ['agy acp initialize', 'mcp__happy__change_title'],
        toolCalls: [
          {
            id: `${antigravityDemoId}-tc-1`,
            name: 'agy acp initialize',
            tool: 'acp_initialize',
            input: { protocolVersion: 1, capabilities: ['loadSession', 'resume', 'fork', 'image', 'mcpHttp'] },
            result: { server: 'Antigravity ACP Server', models: 8, modes: 4 },
            startedAt: now - 3000,
            endedAt: now - 2000,
            ended: true,
          },
          {
            id: `${antigravityDemoId}-tc-2`,
            name: 'mcp__happy__change_title',
            tool: 'change_title',
            input: { title: 'Antigravity · Interactive demo' },
            result: 'Successfully changed chat title to: "Antigravity · Interactive demo"',
            startedAt: now - 2000,
            endedAt: now - 1000,
            ended: true,
          },
        ],
      },
      {
        id: `${antigravityDemoId}-intro`,
        role: 'assistant',
        sentAt: now,
        content:
          '### Try Antigravity (`agy`)\n\n'
          + 'Expand the working block above to verify that **leading Thinking** folds into the same tool group alongside `agy acp initialize` and `mcp__happy__change_title`. Open **Model and effort** beside the message field to switch between **Gemini 4 Neon** (`Low`–`xHigh`), **Gemini 4 Carbon**, **Gemini 4 Hydrogen**, or **Orchestrator (Neon)** (no effort), and open **Permission mode** to try **Auto**, **Edits**, **Plan**, **Yolo**, or **Default**.\n\n'
          + 'Send any message or tap a reply option below to watch a simulated Antigravity turn stay continuously running from thinking through tool completion, or open [New session](/new?demo=1), [Session info](/session/antigravity-demo/info?demo=1), and [Monitor](/monitor?demo=1).\n\n'
          + 'Replies, tool progress, and quota readings in this demo are simulated in your browser; no Happy account or live `agy` CLI is required.\n\n'
          + antigravityDemoChoices,
      },
    ],
  };
}

/** Build a simulated Antigravity turn showing leading thinking -> tool steps -> continuous spinner -> reply + options. */
export function buildAntigravityTurnSteps(prompts: string, turnId: string, start: number): { delayMs: number; status: Session['status']; messages: Message[] }[] {
  const thinkMsg: Message = {
    id: `${turnId}-think`,
    role: 'assistant',
    sentAt: start,
    content: '',
    thinking: `Planning the Antigravity ACP response for: ${prompts.slice(0, 120)}`,
  };
  const toolRunning: Message = {
    id: `${turnId}-tools`,
    role: 'assistant',
    sentAt: start + 250,
    content: '',
    tools: ['Read workspace context'],
    toolCalls: [
      {
        id: `${turnId}-tc-1`,
        name: 'Read workspace context',
        tool: 'read',
        input: { path: 'src/happy/normalize.ts' },
        startedAt: start + 250,
      },
    ],
  };
  const toolBetweenSteps: Message = {
    id: `${turnId}-tools`,
    role: 'assistant',
    sentAt: start + 250,
    content: '',
    tools: ['Read workspace context'],
    toolCalls: [
      {
        id: `${turnId}-tc-1`,
        name: 'Read workspace context',
        tool: 'read',
        input: { path: 'src/happy/normalize.ts' },
        result: { status: 'ok', lines: 120 },
        startedAt: start + 250,
        endedAt: start + 700,
        ended: true,
      },
    ],
  };
  const replyMsg: Message = {
    id: `${turnId}-reply`,
    role: 'assistant',
    sentAt: start + 1150,
    content:
      `I’ve received your request:\n\n> ${prompts.replace(/\n/g, '\n> ')}\n\n`
      + 'This **simulated Antigravity turn** folded its leading **Thinking** into the working block above and kept the active spinner running continuously between tool completion and the final reply.\n\n'
      + antigravityDemoChoices,
  };
  return [
    { delayMs: 250, status: 'running', messages: [thinkMsg] },
    { delayMs: 550, status: 'running', messages: [thinkMsg, toolRunning] },
    { delayMs: 850, status: 'running', messages: [thinkMsg, toolBetweenSteps] },
    { delayMs: 1200, status: 'idle', messages: [thinkMsg, toolBetweenSteps, replyMsg] },
  ];
}
