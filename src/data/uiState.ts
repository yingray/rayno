import { reconcileDraftOptions, toggleDraftOption, type DraftOption } from './draftOptions';
import { demoReducer } from './reducer';
import type { Action, DemoState } from './types';
import type { TranscriptMemory } from './transcript';
import { createSessionGitStore } from './sessionGit';

function subscribeToSession(subscribers: Map<string, Set<() => void>>, id: string, listener: () => void) {
  let session = subscribers.get(id);
  if (!session) subscribers.set(id, session = new Set());
  session.add(listener);
  return () => {
    session.delete(listener);
    if (!session.size) subscribers.delete(id);
  };
}

// Draft notifications stay local to one session. The full workspace must not
// receive an external-store notification for each character in the composer.
export function createUIState(initial: DemoState) {
  // This map belongs to the account provider. No transcript content enters a module-global cache.
  const optionDrafts = new Map<string, { spans: readonly DraftOption[]; keys: ReadonlySet<string> }>();
  const emptyOptions: readonly DraftOption[] = [];
  const emptyOptionKeys: ReadonlySet<string> = new Set();
  const transcripts = new Map<string, TranscriptMemory>();
  const git = createSessionGitStore();
  let state = initial;
  let snapshot = initial;
  const listeners = new Set<() => void>();
  const changes = new Set<() => void>();
  const drafts = new Map<string, Set<() => void>>();
  const optionSelections = new Map<string, Set<() => void>>();
  const newSessionPrompts = new Set<() => void>();

  function updateDraftOptions(id: string, spans: readonly DraftOption[], changed: string[]) {
    const previous = optionDrafts.get(id);
    if (!spans.length) {
      if (optionDrafts.delete(id)) changed.push(id);
      return;
    }
    if (spans === previous?.spans) return;
    // Editing text before an intact choice can move its span without changing any button.
    if (previous?.keys.size === spans.length && spans.every(span => previous.keys.has(span.key))) {
      optionDrafts.set(id, { spans, keys: previous.keys });
      return;
    }
    optionDrafts.set(id, { spans, keys: new Set(spans.map(span => span.key)) });
    changed.push(id);
  }

  return {
    transcripts,
    git,
    getState: () => state,
    getSnapshot: () => snapshot,
    getDraftOptions: (id: string) => optionDrafts.get(id)?.spans ?? emptyOptions,
    getDraftOptionKeys: (id: string) => optionDrafts.get(id)?.keys ?? emptyOptionKeys,
    getDraft: (id: string) => state.drafts[id] || '',
    getNewSessionPrompt: () => state.newDraft.prompt,
    subscribeNewSessionPrompt(listener: () => void) {
      newSessionPrompts.add(listener);
      return () => { newSessionPrompts.delete(listener); };
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    subscribeChanges(listener: () => void) {
      changes.add(listener);
      return () => { changes.delete(listener); };
    },
    subscribeDraft: (id: string, listener: () => void) => subscribeToSession(drafts, id, listener),
    subscribeDraftOptions: (id: string, listener: () => void) => subscribeToSession(optionSelections, id, listener),
    dispatch(action: Action) {
      const changedOptions: string[] = [];
      let toggled: readonly DraftOption[] | undefined;
      if (action.type === 'draftOption') {
        const spans = optionDrafts.get(action.id)?.spans ?? emptyOptions;
        const result = toggleDraftOption(state.drafts[action.id] || '', spans, action.key, action.messageId, action.text);
        toggled = result.options;
        action = { type: 'draft', id: action.id, value: result.value };
      }
      const previous = state;
      const next = demoReducer(state, action);
      if (action.type === 'reset') {
        changedOptions.push(...optionDrafts.keys());
        optionDrafts.clear();
        git.clear();
      } else if (action.type === 'delete') {
        transcripts.delete(action.id);
        updateDraftOptions(action.id, emptyOptions, changedOptions);
        git.clear(action.id);
      } else if (action.type === 'draft' && toggled) {
        updateDraftOptions(action.id, toggled, changedOptions);
      } else if (next.drafts !== previous.drafts) {
        const ids = action.type === 'draft' ? [action.id] : optionDrafts.keys();
        for (const id of ids) {
          const options = optionDrafts.get(id);
          if (!options) continue;
          const value = next.drafts[id] || '', old = previous.drafts[id] || '';
          if (value !== old) updateDraftOptions(id, reconcileDraftOptions(old, value, options.spans), changedOptions);
        }
      }
      state = next;
      const promptOnly = action.type === 'newDraft' && Object.keys(action.value).length === 1 && 'prompt' in action.value;
      if (next !== previous && action.type !== 'draft' && !promptOnly) {
        snapshot = next;
        listeners.forEach((listener) => listener());
      }
      if (next.newDraft.prompt !== previous.newDraft.prompt)
        newSessionPrompts.forEach((listener) => listener());
      if (next.drafts !== previous.drafts) {
        const ids = action.type === 'draft' ? [action.id] : drafts.keys();
        for (const id of ids) if ((previous.drafts[id] || '') !== (next.drafts[id] || ''))
          drafts.get(id)?.forEach((listener) => listener());
      }
      for (const id of changedOptions) optionSelections.get(id)?.forEach((listener) => listener());
      if (next !== previous) changes.forEach((listener) => listener());
    },
  };
}
export type UIState = ReturnType<typeof createUIState>;
