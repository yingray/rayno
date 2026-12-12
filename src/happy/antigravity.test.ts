import { describe, it, expect } from 'vitest';
import { agentFlavor, agentName, normalizeSession } from './normalize';
import { defaultEffort, effortOptions, modelOptions } from './modelOptions';
import { permissionLabel, permissionOptions, resolveNewSessionPermission } from './permissionOptions';
import { parseManualUsage } from './manualUsage';
import { resumeUnavailable } from './resume';
import { buildHandoffDraft, handoffTranscriptPath } from './handoff';
import { visibleGoal } from './agentGoal';
import { defaultNewDraft } from '../data/defaults';

describe('Antigravity integration in Rayno', () => {
  it('maps agy flavor and Antigravity agent bidirectionally', () => {
    expect(agentName('agy')).toBe('Antigravity');
    expect(agentName('antigravity')).toBe('Antigravity');
    expect(agentFlavor('Antigravity')).toBe('agy');

    const session = normalizeSession({
      wire: { id: 's-agy', active: true, createdAt: 1000, updatedAt: 2000 },
      key: null,
      metadata: {
        flavor: 'agy',
        path: '/repo/rayno',
        machineId: 'm1',
        agyConversationId: 'conv-123',
        currentModelCode: 'gemini-4-neon',
        currentThoughtLevelCode: 'high',
      },
      agentState: {},
    }, []);
    expect(session.agent).toBe('Antigravity');
    expect(session.agentSessionId).toBe('conv-123');
    expect(session.model).toBe('gemini-4-neon');
    expect(session.effort).toBe('high');
  });

  it('provides concrete fallback models and efforts for agy, preferring published catalogs', () => {
    const fallback = modelOptions({ flavor: 'agy' });
    expect(fallback.map((m) => m.value)).toContain('gemini-4-neon');
    expect(fallback.map((m) => m.value)).toContain('gemini-pro-orchestrator-neon');
    expect(effortOptions({ flavor: 'agy' }, 'gemini-4-neon')).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(defaultEffort({ flavor: 'agy' }, 'gemini-4-neon')).toBe('high');
    expect(effortOptions({ flavor: 'agy' }, 'gemini-pro-orchestrator-neon')).toEqual([]);

    const published = modelOptions({
      flavor: 'agy',
      models: [{ code: 'gemini-4-neon', value: 'Gemini 4 Neon' }],
    });
    expect(published).toEqual([{ value: 'gemini-4-neon', label: 'Gemini 4 Neon', provider: undefined, thinkingLevels: undefined, defaultThinkingLevel: undefined }]);

    // Live thoughtLevels from ACP take precedence for the active model, while other models keep their own table.
    const liveMeta = {
      flavor: 'agy',
      currentModelCode: 'gemini-4-carbon',
      thoughtLevels: [{ code: 'low' }, { code: 'medium' }, { code: 'high' }, { code: 'xhigh' }],
    };
    expect(effortOptions(liveMeta, 'gemini-4-carbon')).toEqual(['low', 'medium', 'high', 'xhigh']);
    expect(effortOptions(liveMeta, 'gemini-pro-orchestrator-neon')).toEqual([]);
  });

  it('provides Antigravity permission modes and defaults to Yolo', () => {
    const meta = { flavor: 'agy' };
    const options = permissionOptions(meta);
    expect(options.map((o) => o.value)).toEqual(['auto', 'accept-edits', 'plan', 'bypassPermissions', 'default']);
    expect(permissionLabel(meta, 'accept-edits')).toBe('Edits');
    expect(resolveNewSessionPermission(meta, [])).toBe('bypassPermissions');
  });

  it('parses both Gemini Models and Claude and GPT models groups from agy usage --json', () => {
    const stdout = JSON.stringify({
      capturedAt: 1797000000000,
      agy: {
        ok: true,
        data: {
          command: {
            name: 'usage',
            data: {
              groups: [
                {
                  name: 'Gemini Models',
                  buckets: [
                    { id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.82, reset_time: '2026-12-19T06:39:05Z' },
                    { id: 'gemini-5h', window: '5h', remaining_fraction: 0.88, reset_time: '2026-12-12T11:39:05Z' },
                  ],
                },
                {
                  name: 'Claude and GPT models',
                  buckets: [
                    { id: '3p-weekly', window: 'weekly', remaining_fraction: 0.96 },
                    { id: '3p-5h', window: '5h', remaining_fraction: 1 },
                  ],
                },
              ],
            },
          },
        },
      },
    });
    const parsed = parseManualUsage(stdout);
    expect(parsed.errors).toEqual([]);
    expect(parsed.usages).toHaveLength(2);
    expect(parsed.usages[0]).toMatchObject({
      agent: 'agy',
      group: 'Gemini Models',
      windows: [
        expect.objectContaining({ id: 'seven_day', utilization: 18 }),
        expect.objectContaining({ id: 'five_hour', utilization: 12 }),
      ],
    });
    expect(parsed.usages[1]).toMatchObject({
      agent: 'agy',
      group: 'Claude and GPT models',
      windows: [
        expect.objectContaining({ id: 'seven_day', utilization: 4 }),
        expect.objectContaining({ id: 'five_hour', utilization: 0 }),
      ],
    });
  });

  it('supports resume and handoff for Antigravity sessions', () => {
    expect(resumeUnavailable(
      { flavor: 'agy', machineId: 'm1', agyConversationId: 'conv-123' },
      { resumeSupport: { rpcAvailable: true } },
      true,
    )).toBe('');

    const handoff = buildHandoffDraft({
      sessionId: 's-agy',
      title: 'Agy task',
      flavor: 'agy',
      machineId: 'm1',
      path: '/repo/rayno',
      agyConversationId: 'conv-123',
    }, defaultNewDraft);
    expect(handoff?.agent).toBe('Claude');
    expect(handoff?.handoff?.prompt).toContain('Antigravity');
    expect(handoff?.handoff?.prompt).toContain('~/.gemini/antigravity-cli/brain/conv-123/.system_generated/logs/transcript.jsonl');
    expect(handoffTranscriptPath({ sessionId: 's-agy', agyConversationId: 'conv-123' }))
      .toBe('~/.gemini/antigravity-cli/brain/conv-123/.system_generated/logs/transcript.jsonl');

    expect(visibleGoal(
      { agentGoalStatus: { status: 'active', source: 'agy', sourceSessionId: 'conv-123', text: 'Ship ACP fixes', capabilities: { clear: true } } },
      { flavor: 'agy', agyConversationId: 'conv-123' },
      true,
    )).toMatchObject({ source: 'agy', text: 'Ship ACP fixes', actions: ['clear'] });
  });
});
