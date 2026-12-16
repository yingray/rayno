import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PropsWithChildren } from 'react';
import { createInitialState, machines, usageReadings } from './fixtures';
import { restoreState, STORAGE_KEY, validateDraft } from './reducer';
import type { DemoAdapter, DemoState, NewSessionDraft, Attachment } from './types';
import { modelChoiceKey } from '../happy/modelPreferences';
import { serverOrigin } from '../happy/credentials';
import { formatRecoveryKey } from '../happy/crypto';
import { StoreProvider } from './store';
import { useUIState } from './useUIState';
import { questionDemoId, createQuestionDemo } from './questionDemo';
import { imageDemoId, createImageDemo } from './imageDemo';
import { invocationDemoId, createInvocationDemo } from './invocationDemo';
import { replyOptionsDemoId, createReplyOptionsDemo, replyOptionsDemoChoices } from './replyOptionsDemo';
import { toolTimelineDemoId, createToolTimelineDemo } from './toolTimelineDemo';
import { gitDiffDemoId, createGitDiffDemo } from './gitDiffDemo';
import { createComposerDemo } from './composerDemo';
import { createFileDemo, fileDemoId } from './fileDemo';
import { createSessionIdsDemo } from './sessionIdsDemo';
import { createPinSessionsDemo } from './pinSessionsDemo';
import { createSettleSessionsDemo } from './settleSessionsDemo';
import { createLoadingSessionsDemo } from './loadingSessionsDemo';
import { createWorkspaceLayoutDemo } from './workspaceLayoutDemo';
import { createMarkdownAppearanceDemo, markdownAppearanceDemoId } from './markdownAppearanceDemo';
import { createLinkBoundaryDemo, linkBoundaryDemoId } from './linkBoundaryDemo';
import { createReplyNavigatorDemo, replyNavigatorDemoId } from './replyNavigatorDemo';
import { createWorkspaceLoadingDemo, workspaceLoadingDemoId } from './workspaceLoadingDemo';
import { createChatScrollDemo, chatScrollDemoId } from './chatScrollDemo';
import { createModelSelectionDemo, modelSelectionDemoId } from './modelSelectionDemo';
import { createAntigravityDemo, antigravityDemoId, buildAntigravityTurnSteps } from './antigravityDemo';
import { createVisualizationDemo, visualizationDemoId } from './visualizationDemo';
import { createCopyRequestDemo, copyRequestDemoId } from './copyRequestDemo';
import { createSyncStatusDemo, initialSyncDemo, syncDemoStep, syncStatusDemoId, syncStatusDemoUpdate, type SyncDemoStep } from './syncStatusDemo';
import type { SyncInput } from './syncStatus';

const delay = (ms: number) => new Promise<void>((resolve) => window.setTimeout(resolve, ms));
// The simulated recap answer comes before a normal reply, so the chat can show the waiting state.
const RECAP_REPLY_DELAY = 1500;
const recapTimer = (id: string) => `recap:${id}`;
// A sample sign-in for Settings > Account. It is not a real account.
const DEMO_SERVER = 'https://your-mac.your-tailnet.ts.net:3007';
const DEMO_RECOVERY_KEY = formatRecoveryKey(Uint8Array.from({ length: 32 }, (_, index) => index));

export function DemoProvider({
  children,
  switchMode,
}: PropsWithChildren<{ switchMode: () => void }>) {
  const [toast, setToast] = useState('');
  const [loadingDemo] = useState(() => new URLSearchParams(window.location.search).get('workspaceLoading') === '1');
  const [workspaceLoading, setWorkspaceLoading] = useState(loadingDemo);
  const loadingTimer = useRef<number | undefined>(undefined);
  const replayWorkspaceLoading = useCallback(() => {
    clearTimeout(loadingTimer.current);
    setWorkspaceLoading(true);
    loadingTimer.current = window.setTimeout(() => setWorkspaceLoading(false), 2400);
  }, []);
  useEffect(() => {
    if (loadingDemo) replayWorkspaceLoading();
    return () => clearTimeout(loadingTimer.current);
  }, [loadingDemo, replayWorkspaceLoading]);
  // The sync status demo. Each step can schedule the states that follow it.
  const [syncInput, setSyncInputState] = useState<SyncInput>(() => initialSyncDemo());
  const syncCurrent = useRef(syncInput);
  const setSyncInput = useCallback((state: SyncInput) => { syncCurrent.current = state; setSyncInputState(state); }, []);
  const syncTimers = useRef<number[]>([]);
  const stepSync = useCallback((step: SyncDemoStep) => {
    syncTimers.current.forEach(clearTimeout);
    const next = syncDemoStep(syncCurrent.current, step);
    setSyncInput(next.state);
    syncTimers.current = next.then.map(([wait, state]) => window.setTimeout(() => setSyncInput(state), wait));
  }, [setSyncInput]);
  useEffect(() => () => syncTimers.current.forEach(clearTimeout), []);
  const syncDemo = useMemo(() => ({ input: syncInput, sessionId: syncStatusDemoId, step: stepSync,
    retry: () => stepSync('retry'), retryMessages: () => stepSync('retryMessages') }), [syncInput, stepSync]);
  const [updateShown, setUpdateShown] = useState(false);
  const updateDemo = useMemo(() => updateShown ? { commit: syncStatusDemoUpdate, install: async () => {
    await delay(900);
    setUpdateShown(false);
    setToast('Simulated: Rayno reloads with the new version. Your drafts stay on this device.');
  } } : undefined, [updateShown]);
  const showUpdateDemo = useCallback(() => {
    try { sessionStorage.removeItem('rayno.dismissedUpdate'); } catch { /* The notice opens for this visit. */ }
    setUpdateShown(false);
    window.setTimeout(() => setUpdateShown(true), 0);
  }, []);
  const [server, setServer] = useState(DEMO_SERVER);
  const changeServer = useCallback(async (value: string) => {
    const next = serverOrigin(value);
    await delay(600);
    setServer(next);
    setToast('Simulated: Rayno now uses this server');
  }, []);
  const timers = useRef(new Map<string, number>());
  const replyPrompts = useRef(new Map<string, string[]>());
  const saveFailed = useRef(false);
  const save = useCallback((state: DemoState) => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(state));
    } catch {
      if (!saveFailed.current) {
        setToast('Browser storage is unavailable. Changes last for this visit.');
        saveFailed.current = true;
      }
    }
  }, []);
  const [state, dispatch, ui] = useUIState(() => {
    const fallback = createInitialState();
    try {
      const restored = restoreState(localStorage.getItem(STORAGE_KEY), fallback);
      const copyRequestDemo = createCopyRequestDemo();
      const replyOptionsDemo = createReplyOptionsDemo();
      const fileDemo = createFileDemo();
      // Update only the built-in instructions. Keep saved messages and account choices.
      const monitorDemo = fallback.sessions.find(session => session.id === 'machine-health')!;
      for (const example of [...createComposerDemo(), copyRequestDemo, replyOptionsDemo, fileDemo, monitorDemo]) {
        const saved = restored.sessions.find(session => session.id === example.id);
        if (!saved) continue;
        if (example === monitorDemo && saved.title === 'Investigate intermittent machine health readings')
          saved.title = example.title;
        saved.messages = saved.messages.map(message => {
          const intro = example.messages.find(item => item.id === message.id);
          return intro && message.role === 'assistant' ? { ...message, content: intro.content } : message;
        });
      }
      if (!restored.sessions.some(session => session.id === workspaceLoadingDemoId))
        restored.sessions = [...restored.sessions, createWorkspaceLoadingDemo()];
      const examples = [...createWorkspaceLayoutDemo(), ...createComposerDemo(), ...createSessionIdsDemo(), createPinSessionsDemo(), ...createSettleSessionsDemo(), ...createLoadingSessionsDemo()].filter(example => !restored.sessions.some(session => session.id === example.id));
      if (examples.length) restored.sessions = [...restored.sessions, ...examples];
      if (!restored.sessions.some(session => session.id === markdownAppearanceDemoId))
        restored.sessions = [...restored.sessions, createMarkdownAppearanceDemo()];
      if (!restored.sessions.some(session => session.id === linkBoundaryDemoId))
        restored.sessions = [...restored.sessions, createLinkBoundaryDemo()];
      if (!restored.sessions.some(session => session.id === gitDiffDemoId))
        restored.sessions = [...restored.sessions, createGitDiffDemo()];
      // Make the new example discoverable on older saved demo accounts, too.
      if (!restored.sessions.some(session => session.id === toolTimelineDemoId))
        restored.sessions = [...restored.sessions, createToolTimelineDemo()];
      if (!restored.sessions.some(session => session.id === replyNavigatorDemoId))
        restored.sessions = [...restored.sessions, createReplyNavigatorDemo()];
      const scrollDemo = createChatScrollDemo();
      const savedScrollDemo = restored.sessions.find(session => session.id === chatScrollDemoId);
      if (!savedScrollDemo) restored.sessions = [...restored.sessions, scrollDemo];
      // A saved copy can still name the removed reading preference. Replace only that instruction text.
      else savedScrollDemo.messages = savedScrollDemo.messages.map(message =>
        message.id === scrollDemo.messages.at(-1)!.id && message.role === 'assistant'
          ? { ...message, content: scrollDemo.messages.at(-1)!.content } : message);
      const modelDemo = createModelSelectionDemo();
      const savedModelDemo = restored.sessions.find(session => session.id === modelSelectionDemoId);
      if (!savedModelDemo) restored.sessions = [...restored.sessions, modelDemo];
      else savedModelDemo.messages = savedModelDemo.messages.map(message =>
        message.id === modelDemo.messages[0].id && message.role === 'assistant'
          ? { ...message, content: modelDemo.messages[0].content } : message);
      if (!restored.sessions.some(session => session.id === syncStatusDemoId))
        restored.sessions = [...restored.sessions, createSyncStatusDemo()];
      if (!restored.sessions.some(session => session.id === visualizationDemoId))
        restored.sessions = [...restored.sessions, createVisualizationDemo()];
      if (!restored.sessions.some(session => session.id === copyRequestDemoId))
        restored.sessions = [...restored.sessions, copyRequestDemo];
      if (!restored.sessions.some(session => session.id === replyOptionsDemoId))
        restored.sessions = [...restored.sessions, replyOptionsDemo];
      // Older saved demo data gets the file attachment example, too.
      if (!restored.sessions.some(session => session.id === fileDemoId))
        restored.sessions = [...restored.sessions, fileDemo];
      const agyDemo = createAntigravityDemo();
      const savedAgyDemo = restored.sessions.find(session => session.id === antigravityDemoId);
      if (!savedAgyDemo) restored.sessions = [...restored.sessions, agyDemo];
      else {
        const introIndex = savedAgyDemo.messages.findIndex(message => message.id === `${antigravityDemoId}-intro`);
        const hasLeadingThink = savedAgyDemo.messages.some(message => message.id === `${antigravityDemoId}-think`);
        if (introIndex >= 0 && !hasLeadingThink) {
          savedAgyDemo.messages = [
            ...savedAgyDemo.messages.slice(0, introIndex),
            ...agyDemo.messages,
            ...savedAgyDemo.messages.slice(introIndex + 1),
          ];
        } else {
          savedAgyDemo.messages = savedAgyDemo.messages.map(message =>
            message.id === `${antigravityDemoId}-intro` && message.role === 'assistant'
              ? { ...message, content: agyDemo.messages[agyDemo.messages.length - 1].content } : message);
        }
      }
      if (window.location.pathname === `/session/${invocationDemoId}`
        && !restored.sessions.some(session => session.id === invocationDemoId)) {
        return { ...restored, sessions: [...restored.sessions, createInvocationDemo()] };
      }
      if (window.location.pathname === `/session/${imageDemoId}`
        && !restored.sessions.some(session => session.id === imageDemoId)) {
        return { ...restored, sessions: [...restored.sessions, createImageDemo()] };
      }
      // An explicit demo link also works with data from an older visit.
      if (window.location.pathname === `/session/${questionDemoId}`
        && !restored.sessions.some(session => session.id === questionDemoId)) {
        return { ...restored, sessions: [...restored.sessions, createQuestionDemo()] };
      }
      return restored;
    } catch {
      return fallback;
    }
  }, save);
  useEffect(() => {
    if (!toast) return;
    const timer = window.setTimeout(() => setToast(''), 3500);
    return () => clearTimeout(timer);
  }, [toast]);
  useEffect(
    () => () => {
      timers.current.forEach(clearTimeout);
      timers.current.clear();
      replyPrompts.current.clear();
    },
    [],
  );

  const adapter = useMemo<DemoAdapter>(() => {
    function cancel(id: string) {
      for (const key of [id, recapTimer(id), ...[...timers.current.keys()].filter((item) => item.startsWith(`${id}:step:`))]) {
        clearTimeout(timers.current.get(key));
        timers.current.delete(key);
      }
      replyPrompts.current.delete(id);
    }
    function reply(id: string, prompt: string) {
      replyPrompts.current.set(id, [...(replyPrompts.current.get(id) || []), prompt]);
      if (timers.current.has(id)) return;
      if (id === antigravityDemoId) {
        const prompts = (replyPrompts.current.get(id) || []).join('\n\n');
        replyPrompts.current.delete(id);
        const turnId = crypto.randomUUID();
        const start = Date.now();
        const baseMessages = ui.getState().sessions.find((item) => item.id === id)?.messages || [];
        const steps = buildAntigravityTurnSteps(prompts, turnId, start);
        steps.forEach((step, index) => {
          const key = index === steps.length - 1 ? id : `${id}:step:${index}`;
          const timer = window.setTimeout(() => {
            timers.current.delete(key);
            const current = ui.getState().sessions.find((item) => item.id === id);
            if (!current) return;
            const prefix = current.messages.filter((m) => !m.id.startsWith(`${turnId}-`));
            const nextStatus = step.status === 'idle' && timers.current.has(recapTimer(id)) ? 'running' : step.status;
            dispatch({
              type: 'demoActivity',
              id,
              now: Date.now(),
              status: nextStatus,
              messages: [...(prefix.length >= baseMessages.length ? prefix : baseMessages), ...step.messages],
            });
          }, step.delayMs);
          timers.current.set(key, timer);
        });
        return;
      }
      const timer = window.setTimeout(() => {
        timers.current.delete(id);
        const prompts = (replyPrompts.current.get(id) || []).join('\n\n');
        replyPrompts.current.delete(id);
        dispatch({
          type: 'reply',
          id,
          now: Date.now(),
          keepRunning: timers.current.has(recapTimer(id)),
          message: {
            id: crypto.randomUUID(),
            role: 'assistant',
            sentAt: Date.now(),
            duration: '3s',
            tools: ['Read the current workspace context', 'Prepare a local demonstration response'],
            content: `I’ve received your request:\n\n> ${prompts.replace(/\n/g, '\n> ')}\n\nThis is a **simulated response** in the Rayno demo. Your message and this conversation stay in this browser.\n\nYou can explore the **Changes** and **Files** tabs, open session details, or start another session.${id === replyOptionsDemoId ? '\n\n' + replyOptionsDemoChoices : ''}`,
          },
        });
      }, 3000);
      timers.current.set(id, timer);
    }
    // Answer a manual recap request like an agent: a reply with only a recap block for the previous reply.
    function replyRecap(id: string) {
      if (timers.current.has(recapTimer(id))) return;
      const timer = window.setTimeout(() => {
        // Load the Markdown parser only for this simulated answer.
        void import('./recapDemo').then(({ demoRecapReply }) => {
          if (timers.current.get(recapTimer(id)) !== timer) return;
          timers.current.delete(recapTimer(id));
          dispatch({
            type: 'reply',
            id,
            now: Date.now(),
            keepRunning: timers.current.has(id),
            message: { id: crypto.randomUUID(), role: 'assistant',
              content: demoRecapReply(ui.getState().sessions.find((item) => item.id === id)?.messages || []) },
          });
        });
      }, RECAP_REPLY_DELAY);
      timers.current.set(recapTimer(id), timer);
    }
    return {
      async createSession(draft: NewSessionDraft, attachments: Attachment[] = []) {
        const error = validateDraft(
          draft,
          !!machines.find((machine) => machine.id === draft.machineId)?.online,
        );
        if (error && !(attachments.length && error === 'Describe what the agent should do.')) throw new Error(error);
        dispatch({ type: 'rememberModel', key: modelChoiceKey(draft.agent, draft.machineId),
          value: { model: draft.model, effort: draft.effort || null } });
        dispatch({ type: 'rememberPermission', key: modelChoiceKey(draft.agent, draft.machineId), value: draft.permissionMode });
        await delay(650);
        const id = crypto.randomUUID();
        try {
          localStorage.setItem(`rayno.demo.composerModes.${id}`, JSON.stringify({
            model: draft.model, effort: draft.effort || null, permission: draft.permissionMode, at: Date.now(),
          }));
        } catch { /* Keep the session usable when browser storage is unavailable. */ }
        const now = Date.now();
        const path = draft.path.trim();
        dispatch({
          type: 'create',
          session: {
            id,
            title: draft.prompt.trim().slice(0, 110) || 'Review the attached images',
            workspace: path.split('/').filter(Boolean).pop() || 'workspace',
            project: 'Your sessions',
            path,
            machineId: draft.machineId,
            agent: draft.agent,
            model: draft.model,
            effort: draft.effort,
            branch: draft.type === 'Worktree' ? draft.worktree : 'main',
            additions: 0,
            deletions: 0,
            status: 'running',
            unread: false,
            archived: false,
            createdAt: now,
            updatedAt: now,
            messages: [
              { id: crypto.randomUUID(), role: 'user', content: draft.prompt.trim(), attachments },
            ],
          },
        });
        reply(id, draft.prompt.trim());
        return id;
      },
      renameSession(id, name) {
        dispatch({ type: 'rename', id, name });
        setToast(name.trim() ? 'Session renamed' : 'Agent title restored');
      },
      archiveSession(id) {
        cancel(id);
        dispatch({ type: 'archive', id });
        setToast('Session archive updated');
      },
      deleteSession(id) {
        cancel(id);
        dispatch({ type: 'delete', id });
        setToast('Session deleted');
      },
      sendMessage(id, content, attachments = [], options = {}) {
        const session = ui.getState().sessions.find((item) => item.id === id);
        if (
          !session ||
          session.status === 'offline' ||
          session.archived ||
          (!content.trim() && !attachments.length)
        )
          return;
        dispatch({
          type: 'send',
          id,
          now: Date.now(),
          message: { id: crypto.randomUUID(), role: 'user', content: content.trim(), attachments },
          preserveDraft: options.preserveDraft,
        });
        reply(id, content.trim() || 'Review the attached files.');
      },
      sendRecapRequest(id) {
        const session = ui.getState().sessions.find((item) => item.id === id);
        if (!session || session.status === 'offline' || session.archived) return;
        dispatch({
          type: 'send',
          id,
          now: Date.now(),
          message: { id: crypto.randomUUID(), role: 'user', content: 'Recap', recapRequest: true },
          preserveDraft: true,
        });
        replyRecap(id);
      },
      stopSession(id) {
        cancel(id);
        dispatch({ type: 'stop', id });
        setToast('Simulated response stopped');
      },
      async refreshMonitor() {
        await delay(750);
      },
    };
  }, [ui]);
  const reset = useCallback(() => {
    timers.current.forEach(clearTimeout);
    timers.current.clear();
    replyPrompts.current.clear();
    dispatch({ type: 'reset', state: createInitialState() });
    stepSync('reset');
    setUpdateShown(false);
    setToast('Demo data reset');
  }, [stepSync]);
  return (
    <StoreProvider
      value={{
        mode: 'demo',
        workspaceLoading,
        replayWorkspaceLoading: loadingDemo ? replayWorkspaceLoading : undefined,
        machines,
        usage: usageReadings,
        switchMode,
        state: workspaceLoading ? { ...state, sessions: [] } : state,
        ui,
        dispatch,
        adapter,
        toast,
        notify: setToast,
        reset,
        server,
        recoveryKey: DEMO_RECOVERY_KEY,
        changeServer,
        syncDemo,
        updateDemo,
        showUpdateDemo,
      }}
    >
      {children}
    </StoreProvider>
  );
}
