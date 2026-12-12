import { useText } from "../i18n";
import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useLocation, useNavigate } from 'react-router-dom';
import { Button, Dialog, Icon } from '../components/ui';
import { useDemo } from '../data/store';
import type { MessageSettings, Session } from '../data/types';
import { titleOf } from '../data/reducer';
import { DirectoryApprovalError, messageError } from '../happy/errors';
import { FolderApprovalDialog, useWorktreeCleanup } from './SessionPrompts';
import styles from './chatSessionMenu.module.css';
import chatStyles from './chat.module.css';
import { needsSessionResume } from '../happy/resume';
import { buildHandoffDraft } from '../happy/handoff';
import { agentFlavor } from '../happy/normalize';
import { draftInWorkspace } from '../data/workspaces';
import { togglePinnedSession } from '../data/sessionList';
import { archiveAction, countOpenSideChats, hasUnreadSideChats, leaveRoute, showSideChatEntry } from '../data/sideChats';

type Point = { id: string; text: string; timestamp: number };

export function ChatSessionMenu({ session, settings, anchor, expanded, onExpandedChange }: {
  session: Session; settings: MessageSettings; anchor?: HTMLElement;
  expanded?: boolean; onExpandedChange?: (expanded: boolean) => void;
}) {
  const t = useText();
  const { live, adapter, mode, dispatch, connection, offline, machine, metadata, newDraft, sideChats, sideUnread, parentKnown, sideEntry, pinnedSessions } = useDemo(store => ({
    pinnedSessions: store.state.preferences.pinnedSessions,
    parentKnown: !!session.parentSessionId && store.state.sessions.some(item => item.id === session.parentSessionId),
    sideChats: session.isSideChat ? 0 : countOpenSideChats(store.state.sessions, session.id),
    sideUnread: !session.isSideChat && hasUnreadSideChats(store.state.sessions, session.id),
    sideEntry: showSideChatEntry(store.state.sessions, session, store.live),
    live: store.live, adapter: store.adapter, mode: store.mode, dispatch: store.dispatch,
    connection: store.snapshot?.connection, offline: store.snapshot?.offline,
    machine: store.machines.find(machine => machine.id === session.machineId),
    metadata: store.snapshot?.sessionData[session.id]?.metadata, newDraft: store.state.newDraft,
  }));
  const navigate = useNavigate();
  const location = useLocation();
  const viewingSession = location.pathname.split('/')[2] === session.id;
  const [localOpen, setLocalOpen] = useState(false);
  const open = expanded ?? localOpen;
  function setOpen(value: boolean) {
    setLocalOpen(value);
    onExpandedChange?.(value);
  }
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [duplicate, setDuplicate] = useState(false);
  const [folder, setFolder] = useState<{ directory: string; kind: 'fork' | 'duplicate'; point?: string } | null>(null);
  const branchRequest = useRef<{ kind: 'fork' | 'duplicate'; point?: string }>(undefined);
  const cleanup = useWorktreeCleanup();
  const [position, setPosition] = useState({ top: 0, right: 12, maxHeight: 320 });
  const trigger = useRef<HTMLButtonElement>(null), panel = useRef<HTMLDivElement>(null);
  const pending = useRef(false);
  const id = useId();
  const disconnected = mode === 'live' && (connection !== 'connected' || !!offline);
  const leave = leaveRoute(session, parentKnown);
  const branchReason = live ? live.branchUnavailable(session.id, 'fork') : '';
  const showDuplicate = session.agent !== 'Antigravity';
  const ended = mode === 'live' && needsSessionResume(session);
  const recoveryReason = ended ? live?.resumeUnavailable(session.id) : '';
  const archiveLabel = archiveAction(session, ended);
  const source = { sessionId: session.id, title: titleOf(session), machineId: session.machineId, path: session.path,
    homeDir: metadata?.homeDir || machine?.homeDir,
    flavor: metadata?.flavor || agentFlavor(session.agent),
    claudeSessionId: metadata?.claudeSessionId, codexThreadId: metadata?.codexThreadId, agyConversationId: metadata?.agyConversationId,
  };
  const handoff = buildHandoffDraft(source, newDraft);
  const workspaceDraft = draftInWorkspace(source, session.agent === 'Happy Agent' ? 'Claude' : session.agent);
  function close(focus = true) {
    setOpen(false);
    if (focus) (anchor ?? trigger.current)?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => {
    if (!open) return;
    const update = () => {
      const button = (anchor ?? trigger.current)?.getBoundingClientRect();
      if (!button) return;
      const viewport = window.visualViewport;
      const bottom = viewport ? viewport.height + viewport.offsetTop : innerHeight;
      const start = viewport?.offsetTop ?? 0;
      const below = bottom - button.bottom - 18;
      const above = button.top - start - 18;
      const flip = below < 176 && above > below;
      const height = Math.max(44, Math.min(360, flip ? above : below));
      setPosition({ top: flip ? Math.max(start + 8, button.top - height - 6) : Math.max(start + 8, button.bottom + 6),
        right: Math.max(8, Math.min(innerWidth - 280, innerWidth - button.right)), maxHeight: height });
    };
    update();
    window.addEventListener('resize', update);
    const scroll = (event: Event) => { if (!(event.target instanceof Node) || !panel.current?.contains(event.target)) update(); };
    window.addEventListener('scroll', scroll, true);
    window.visualViewport?.addEventListener('resize', update);
    window.visualViewport?.addEventListener('scroll', update);
    return () => {
      window.removeEventListener('resize', update);
      window.removeEventListener('scroll', scroll, true);
      window.visualViewport?.removeEventListener('resize', update);
      window.visualViewport?.removeEventListener('scroll', update);
    };
  }, [open, anchor]);
  useEffect(() => {
    if (!open) return;
    panel.current?.querySelector<HTMLButtonElement>('button:not(:disabled)')?.focus({ preventScroll: true });
    const outside = (event: Event) => {
      const target = event.target;
      if (target instanceof Node && !panel.current?.contains(target) && !(anchor ?? trigger.current)?.contains(target)) close(false);
    };
    const keydown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); close(); return; }
      if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return;
      event.preventDefault();
      const items = [...(panel.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])];
      const current = items.indexOf(document.activeElement as HTMLButtonElement);
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items[next]?.focus();
    };
    document.addEventListener('pointerdown', outside);
    document.addEventListener('focusin', outside);
    window.addEventListener('keydown', keydown, true);
    return () => {
      document.removeEventListener('pointerdown', outside);
      document.removeEventListener('focusin', outside);
      window.removeEventListener('keydown', keydown, true);
    };
  }, [open]);
  async function run(action: () => Promise<void> | void) {
    if (pending.current) return;
    pending.current = true; setBusy(true); setError('');
    try { await action(); close(); }
    catch (error) {
      // A missing folder replaces the menu or the duplicate picker with the folder question.
      if (error instanceof DirectoryApprovalError && branchRequest.current) {
        setFolder({ ...branchRequest.current, directory: error.directory }); setDuplicate(false); close(false);
      } else setError(messageError(error));
    }
    finally { pending.current = false; setBusy(false); }
  }
  async function branch(kind: 'fork' | 'duplicate', point?: string, approved = false) {
    let newId: string;
    branchRequest.current = { kind, point };
    if (live) newId = await live.branchSession(session.id, kind, point, settings, approved);
    else {
      newId = crypto.randomUUID();
      const cut = kind === 'duplicate' ? session.messages.findIndex(message => message.id === point) : -1;
      dispatch({ type: 'create', session: { ...session, id: newId, customTitle: `${kind === 'fork' ? 'Fork' : 'Duplicate'} of ${titleOf(session)}`,
        status: 'idle', archived: false, unread: false, needsReply: false, createdAt: Date.now(), updatedAt: Date.now(),
        messages: cut < 0 ? [...session.messages] : session.messages.slice(0, cut + 1),
      } });
    }
    setDuplicate(false); setFolder(null); close(false); navigate(`/session/${newId}`);
  }
  return <>
    {!anchor && <button ref={trigger} type="button" className={`${chatStyles.sessionMenuButton} ${styles.trigger}`}
      aria-label={t("Session actions")} aria-haspopup="menu" aria-expanded={open} aria-controls={open ? id : undefined}
      onClick={() => { setError(''); setOpen(!open); }}>
      <Icon name="menuOutline" />
      {sideUnread && <i className={styles.triggerUnread} role="img" aria-label={t("New reply")} />}
    </button>}
    {open && createPortal(<div ref={panel} id={id} role="menu" aria-label={t("Session actions")} className={styles.menu} style={position}>
      <p className={styles.title}>{titleOf(session)}</p>
      {anchor && <button role="menuitem" onClick={() => { close(false); navigate(`/session/${session.id}/info`); }}>
        <Icon name="informationCircleOutline" />{t("Session info & rename")}</button>}
      {anchor && session.status === 'running' && <button role="menuitem" disabled={busy || disconnected}
        onClick={() => void run(() => adapter.stopSession(session.id))}><Icon name="stopCircleOutline" />{t("Stop response")}</button>}
      {ended && <button role="menuitem" disabled={busy || disconnected || !!recoveryReason}
        onClick={() => void run(() => live!.resumeSession(session.id))}><Icon name="refreshOutline" />{t("Resume session")}</button>}
      {archiveLabel && <button role="menuitem" disabled={busy || disconnected} onClick={() => void run(async () => {
        if (archiveLabel === 'Restore session') await adapter.archiveSession(session.id);
        else if (await cleanup.guard(session.id, () => adapter.archiveSession(session.id)) && (!anchor || viewingSession)) navigate(leave);
      })}><Icon name="archiveOutline" />{archiveLabel}</button>}
      {recoveryReason && <p className={styles.reason}>{recoveryReason}</p>}
      {!session.isSideChat && <button role="menuitem" disabled={busy} onClick={() => {
        dispatch({ type: 'preferences', value: { pinnedSessions: togglePinnedSession(pinnedSessions, session.id) } }); close();
      }}><Icon name="pinOutline" />{pinnedSessions.includes(session.id) ? t("Unpin session") : t("Pin session")}</button>}
      <button role="menuitem" disabled={busy || !workspaceDraft} onClick={() => {
        if (!workspaceDraft) return;
        dispatch({ type: 'newDraft', value: workspaceDraft }); close(false); navigate('/new');
      }}><Icon name="add" />{t("New session in same workspace")}</button>
      {sideEntry && <button role="menuitem" disabled={busy} onClick={() => { close(false); navigate(`/session/${session.id}/side`); }}>
        <Icon name="chatbubblesOutline" />{t("Side chats")}{sideUnread && <i className={styles.sideUnread} role="img" aria-label={t("New reply")} />}{sideChats ? <small className={styles.count}>{sideChats}{' '}{t("open")}</small> : null}</button>}
      <button role="menuitem" disabled={busy || !handoff} onClick={() => {
        if (!handoff) return;
        dispatch({ type: 'newDraft', value: handoff }); close(false); navigate('/new');
      }}><Icon name="swapHorizontalOutline" />{t("Hand Off")}</button>
      {showDuplicate && <button role="menuitem" disabled={busy || disconnected || !!branchReason || !machine?.online}
        onClick={() => { close(); setDuplicate(true); }}><Icon name="copyOutline" />{t("Duplicate")}</button>}
      <button role="menuitem" disabled={busy || disconnected || !!branchReason || !machine?.online}
        onClick={() => void run(() => branch('fork'))}><Icon name="gitBranchOutline" />{busy ? t("Wait…") : t("Fork")}</button>
      {branchReason && <p className={styles.reason}>{branchReason}</p>}
      {!metadata?.bot && <button role="menuitem" className={styles.danger} disabled={busy || disconnected}
        onClick={() => { close(); setConfirmDelete(true); }}><Icon name="trashOutline" />{t("Delete session")}</button>}
      {error && <p role="alert" className={styles.error}>{error}</p>}
    </div>, document.body)}
    {confirmDelete && !cleanup.prompting && <Dialog title={t("Delete this session?")} onClose={() => { if (!busy) setConfirmDelete(false); }}>
      <p>{t("Delete “")}{titleOf(session)}{t("” and its conversation?")}</p>
      {error && <p role="alert">{error}</p>}
      <footer><Button disabled={busy} onClick={() => setConfirmDelete(false)}>{t("Cancel")}</Button>
        <Button variant="danger" disabled={busy} onClick={() => void run(async () => {
          if (!await cleanup.guard(session.id, () => adapter.deleteSession(session.id))) return;
          setConfirmDelete(false); if (!anchor || viewingSession) navigate(leave);
        })}>{t("Delete session")}</Button></footer>
    </Dialog>}
    {cleanup.dialog}
    {folder && <FolderApprovalDialog directory={folder.directory} machineName={machine?.name} busy={busy} error={error}
      onCancel={() => { live?.discardBranch(session.id, folder.kind, folder.point); setFolder(null); setError(''); }} onCreate={() => void run(() => branch(folder.kind, folder.point, true))} />}
    {duplicate && <DuplicateDialog session={session} busy={busy} error={error}
      onClose={() => { if (!busy) setDuplicate(false); }} onDuplicate={point => void run(() => branch('duplicate', point))} />}
  </>;
}

function DuplicateDialog({ session, busy, error, onClose, onDuplicate }: {
  session: Session; busy: boolean; error: string; onClose: () => void; onDuplicate: (point: string) => void;
}) {
  const t = useText();
  const live = useDemo(store => store.live);
  const [points, setPoints] = useState<Point[]>([]), [selected, setSelected] = useState('');
  const [loading, setLoading] = useState(true), [readError, setReadError] = useState('');
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    setLoading(true); setReadError('');
    const load = live ? live.rewindPoints(session.id) : Promise.resolve(session.messages.filter(message => message.role === 'user')
      .map(message => ({ id: message.id, text: message.content || 'Image attachment', timestamp: message.sentAt || session.createdAt })).reverse());
    load.then(points => { if (active) setPoints(points); }).catch(error => { if (active) setReadError(messageError(error)); })
      .finally(() => { if (active) setLoading(false); });
    return () => { active = false; };
  }, [live, session.id, attempt]);
  return <Dialog title={t("Duplicate session")} onClose={onClose} className={styles.duplicate}>
    <p>{t("Choose a message. The new session keeps the conversation through that message.")}</p>
    {loading ? <p role="status">{t("Read conversation history…")}</p> : readError ? <><p role="alert">{readError}</p>
      <Button onClick={() => setAttempt(value => value + 1)}>{t("Retry history")}</Button></> : points.length ?
      <div role="radiogroup" aria-label={t("Duplicate through message")} className={styles.points}>
        {points.map(point => <button key={point.id} role="radio" aria-checked={point.id === selected} disabled={busy}
          onClick={() => setSelected(point.id)}><span>{point.text}</span><small>{new Date(point.timestamp).toLocaleString()}</small></button>)}
      </div> : <p>{t("No messages are available to duplicate.")}</p>}
    {error && <p role="alert">{error}</p>}
    <footer><Button disabled={busy} onClick={onClose}>{t("Cancel")}</Button>
      <Button variant="accent" disabled={busy || loading || !selected} onClick={() => onDuplicate(selected)}>
        {busy ? t("Starting…") : t("Duplicate session")}
      </Button></footer>
  </Dialog>;
}
