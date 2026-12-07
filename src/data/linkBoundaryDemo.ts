import type { Session } from './types';

export const linkBoundaryDemoId = 'link-boundary-demo';
export const linkBoundaryDemoUrl = 'https://example.com/compare';

export function createLinkBoundaryDemo(now = Date.now()): Session {
  return {
    id: linkBoundaryDemoId, title: 'Links before full-width punctuation · Interactive demo', workspace: 'Examples', project: 'Rayno',
    path: '/demo/link-boundary', branch: 'demo/link-boundary', machineId: 'mbp', agent: 'Claude', model: 'claude-opus-5', effort: 'high',
    status: 'idle', unread: false, archived: false, createdAt: now, updatedAt: now, additions: 0, deletions: 0,
    messages: [{ id: 'link-boundary-sample', role: 'assistant', sentAt: now, content:
      `### Links before full-width punctuation\n\nA bare URL ends before full-width punctuation. Select each link below. Each one opens only its URL in a new tab, and the sentence after it stays plain text.\n\n- 比較頁做好了：${linkBoundaryDemoUrl}。頁面會並排播放 6 支影片。\n- 兩個連結：${linkBoundaryDemoUrl}?clip=1、${linkBoundaryDemoUrl}?clip=2，各自獨立。\n- 括號裡的連結（${linkBoundaryDemoUrl}）也一樣。\n- A path keeps its CJK letters: https://example.com/wiki/台灣。\n\nYou can select the links again at any time. The reply is sample data; no Happy account or live agent is required.` }],
  };
}
