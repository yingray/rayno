import { currentModel, isRig, record, type Json } from './normalize';

export type ModelOption = {
  value: string;
  label: string;
  provider?: string;
  thinkingLevels?: string[];
  defaultThinkingLevel?: string;
  disabled?: boolean;
};

// Claude Code's model configuration as of 2026-12-12. Daemon catalogs take precedence.
const CLAUDE_MODELS = [
  ['claude-fable-5-2', 'Fable 5.2'], ['claude-opus-5-5', 'Opus 5.5'],
  ['claude-sonnet-5-5', 'Sonnet 5.5'], ['claude-haiku-5-5', 'Haiku 5.5'],
];
// Earlier models. A session that already uses one keeps it. New sessions do not offer them.
const RETIRED_CLAUDE_MODELS = [
  ['claude-fable-5-1', 'Fable 5.1'], ['claude-fable-5', 'Fable 5'], ['claude-opus-5', 'Opus 5'],
];
const CODEX_MODELS = [
  ['gpt-6.2-sol', 'GPT-6.2 Sol'], ['gpt-6.3-astra', 'GPT-6.3 Astra'],
  ['gpt-6.1-terra', 'GPT-6.1 Terra'], ['gpt-6-luna', 'GPT-6 Luna'],
];
const RETIRED_CODEX_MODELS = [
  ['gpt-6.2-astra', 'GPT-6.2 Astra'], ['gpt-6.1-sol', 'GPT-6.1 Sol'], ['gpt-6-sol', 'GPT-6 Sol'], ['gpt-6-astra', 'GPT-6 Astra'],
  ['gpt-5.6-sol', 'GPT-5.6 Sol'], ['gpt-5.6-terra', 'GPT-5.6 Terra'], ['gpt-5.6-luna', 'GPT-5.6 Luna'],
];
// Current models checked against Codex 0.177.3 model/list on 2026-12-12.
// Happy CLI 1.2.6 handles up to ultra and ignores persistent in remote messages.
const CODEX_EFFORTS_BY_MODEL: Record<string, readonly string[]> = {
  'gpt-6.2-sol': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6.3-astra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6.2-astra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6-astra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6.1-sol': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6.1-terra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6-sol': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-6-luna': ['low', 'medium', 'high', 'xhigh', 'max'],
  'gpt-5.6-sol': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-5.6-terra': ['low', 'medium', 'high', 'xhigh', 'max', 'ultra'],
  'gpt-5.6-luna': ['low', 'medium', 'high', 'xhigh', 'max'],
};
const CODEX_EFFORTS_FALLBACK = ['low', 'medium', 'high', 'xhigh'] as const;
// Antigravity (`agy acp`) configOptions checked on 2026-12-12. Daemon/ACP catalogs take precedence.
const AGY_MODELS = [
  ['gemini-4-neon', 'Gemini 4 Neon'],
  ['gemini-4-carbon', 'Gemini 4 Carbon'],
  ['gemini-4-hydrogen', 'Gemini 4 Hydrogen'],
  ['gemini-pro-orchestrator-neon', 'Orchestrator (Neon)'],
  ['gemini-pro-orchestrator', 'Orchestrator (Carbon)'],
  ['gemini-pro-orchestrator-argon', 'Orchestrator (Argon)'],
  ['claude-opus-5-5', 'Claude Opus 5.5'],
  ['claude-sonnet-5-5', 'Claude Sonnet 5.5'],
];
const RETIRED_AGY_MODELS = [
  ['Gemini 4 Neon', 'Gemini 4 Neon'],
  ['Gemini 4 Carbon', 'Gemini 4 Carbon'],
  ['Gemini 4 Hydrogen', 'Gemini 4 Hydrogen'],
  ['Gemini 4 Argon', 'Gemini 4 Argon'],
  ['Gemini 3.8 Flash', 'Gemini 3.8 Flash'],
];
const AGY_EFFORTS_BY_MODEL: Record<string, readonly string[]> = {
  'gemini-4-neon': ['low', 'medium', 'high', 'xhigh'],
  'gemini-4-carbon': ['low', 'medium', 'high'],
  'gemini-4-hydrogen': ['low', 'medium', 'high', 'xhigh'],
  'gemini-pro-orchestrator-neon': [],
  'gemini-pro-orchestrator': [],
  'gemini-pro-orchestrator-argon': [],
  'claude-opus-5-5': ['low', 'medium', 'high'],
  'claude-sonnet-5-5': ['low', 'medium', 'high'],
  'Gemini 4 Neon': ['low', 'medium', 'high', 'xhigh'],
  'Gemini 4 Carbon': ['low', 'medium', 'high'],
  'Gemini 4 Hydrogen': ['low', 'medium', 'high', 'xhigh'],
  'Gemini 4 Argon': ['low', 'medium', 'high'],
  'Gemini 3.8 Flash': ['low', 'medium', 'high'],
};
const strings = (value: unknown): string[] => Array.isArray(value)
  ? [...new Set(value.filter((item): item is string => typeof item === 'string' && !!item))]
  : [];
const name = (value: unknown, fallback: string): string =>
  typeof value === 'string' && value ? value : fallback;
export const effortLabel = (value: string | null) => value === null
  ? 'Not supported'
  : value === 'xhigh' ? 'xHigh' : value.charAt(0).toUpperCase() + value.slice(1);

export const isConcreteModel = (value: unknown): value is string => typeof value === 'string' &&
  !!value.trim() && !['default', 'Agent default'].includes(value) && !value.endsWith(':default');

/** `inUse` names the models that the session itself used. They keep a retired model available. */
export function modelOptions(metadata: Json, configured = currentModel(metadata), inUse: readonly string[] = []): ModelOption[] {
  const rig = isRig(metadata);
  let options: ModelOption[] = (Array.isArray(metadata.models) ? metadata.models : [])
    .flatMap((raw: unknown) => {
      const model = record(raw);
      const id = name(model.id, name(model.code, ''));
      const provider = name(model.provider?.id, name(model.providerId, ''));
      if (!isConcreteModel(id) || (rig && !provider)) return [];
      return [{
        value: rig ? `${provider}:${id}` : id,
        label: name(model.name, name(model.value, id)),
        provider: rig ? name(model.provider?.name, name(model.providerName, provider)) : undefined,
        thinkingLevels: Array.isArray(model.thinkingLevels) ? strings(model.thinkingLevels) : undefined,
        defaultThinkingLevel: name(model.defaultThinkingLevel, '') || undefined,
      }];
    });
  if (!options.length && !rig) {
    const [catalog, retired] = metadata.flavor === 'codex' ? [CODEX_MODELS, RETIRED_CODEX_MODELS]
      : metadata.flavor === 'agy' ? [AGY_MODELS, RETIRED_AGY_MODELS]
      : !metadata.flavor || metadata.flavor === 'claude' ? [CLAUDE_MODELS, RETIRED_CLAUDE_MODELS] : [[], []];
    options = [...catalog, ...retired.filter(([value]) => value === configured || inUse.includes(value))]
      .map(([value, label]) => ({ value, label }));
  }
  const custom = metadata.customCodexModel;
  if (metadata.flavor === 'codex' && isConcreteModel(custom) && !options.some(option => option.value === custom))
    options.push({ value: custom, label: custom });
  if (isConcreteModel(configured) && !options.some((option) => option.value === configured))
    options.push({ value: configured, label: configured, disabled: rig });
  return options.filter((option, index) => options.findIndex((other) => other.value === option.value) === index);
}

export function canSelectModel(metadata: Json): boolean {
  return metadata.session?.modelLocked !== true && metadata.capabilities?.modelSelection !== false;
}

export function effortOptions(metadata: Json, model: string): string[] {
  if (metadata.capabilities?.reasoningSelection === false) return [];
  const selected = modelOptions(metadata, model).find((option) => option.value === model);
  if (selected?.thinkingLevels !== undefined) return selected.thinkingLevels;
  if (isRig(metadata)) {
    const levels = strings(metadata.reasoning?.levels);
    return levels.length ? levels : strings(metadata.thoughtLevels?.map((level: Json) => level.code));
  }
  if (metadata.flavor === 'agy') {
    const published = strings(metadata.thoughtLevels?.map((level: Json) => level.code));
    if (published.length && model === metadata.currentModelCode) return published;
    if (model in AGY_EFFORTS_BY_MODEL) return [...AGY_EFFORTS_BY_MODEL[model]];
    return published.length ? published : ['low', 'medium', 'high'];
  }
  if (!metadata.flavor || metadata.flavor === 'claude') return ['low', 'medium', 'high', 'xhigh', 'max'];
  if (metadata.flavor === 'codex') return [...(CODEX_EFFORTS_BY_MODEL[model] ?? CODEX_EFFORTS_FALLBACK)];
  return [];
}

export function defaultEffort(metadata: Json, model: string): string | null {
  const selected = modelOptions(metadata, model).find((option) => option.value === model);
  const levels = effortOptions(metadata, model);
  return selected?.defaultThinkingLevel && levels.includes(selected.defaultThinkingLevel)
    ? selected.defaultThinkingLevel : levels.includes('high') ? 'high' : levels[0] || null;
}
