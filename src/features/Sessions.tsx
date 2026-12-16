import { useText } from "../i18n";
import { memo, useCallback, useDeferredValue, useEffect, useId, useMemo, useLayoutEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import {
  Avatar,
  Button,
  Empty,
  Icon,
  Mark,
  RelativeTime,
  Segment,
  Spinner,
} from '../components/ui';
import { useDemo } from '../data/store';
import { shallowEqual } from '../data/subscriptions';
import { titleOf } from '../data/reducer';
import { isSessionFaded, isSessionLoading, listedSessions, partitionLoadingSessions, sessionActivityAt, sessionGroups, sessionListOrder } from '../data/sessionList';
import type { Session, SessionListMode } from '../data/types';
import styles from './sessions.module.css';
import { SessionListSkeleton } from '../components/WorkspaceSkeleton';
import { SessionUsage } from './SessionUsage';
import { SyncStatus } from '../components/SyncStatus';
import { WorkspaceTag } from '../components/WorkspaceTag';
import { ChatSessionMenu } from './ChatSessionMenu';
import { useWorktreeCleanup } from './SessionPrompts';
import { publishListedOrder, shortcutPrefix, useShortcutHints } from './sessionShortcuts';
import { archiveAction } from '../data/sideChats';
import { needsSessionResume } from '../happy/resume';
import { messageError } from '../happy/errors';

// 'hidden' when the session menu has no archive action for this row.
type Settle = 'ready' | 'disabled' | 'hidden';

const SessionRow = memo(function SessionRow({ session, selected, pinned, showWorkspace, menuOpen, shortcut, settle, onSelect, onAction, onSettle }: {
  session: Session; selected: boolean; pinned: boolean; showWorkspace: boolean; menuOpen: boolean; shortcut?: number; settle: Settle;
  onSelect: (id: string) => void; onAction: (session: Session, anchor: HTMLElement, expanded?: boolean) => void;
  onSettle: (session: Session) => void;
}) {
  const t = useText();
  const longPress = useRef<number | undefined>(undefined);
  const didLongPress = useRef(false);
  const actionWasOpen = useRef(false);
  useEffect(() => () => clearTimeout(longPress.current), []);
  return (
    <div className={styles.rowWrap} key={session.id} data-session-id={session.id}>
      <button
        type="button"
        className={`${styles.row} ${!showWorkspace ? styles.projectRow : ''} ${selected ? styles.selected : ''} ${isSessionFaded(session) ? styles.faded : ''}`}
        aria-current={selected ? "page" : undefined}
        onContextMenu={(event) => {
          event.preventDefault();
          onAction(session, event.currentTarget);
        }}
        onPointerDown={(event) => {
          if (event.pointerType === 'touch') {
            didLongPress.current = false;
            const anchor = event.currentTarget;
            longPress.current = window.setTimeout(() => {
              didLongPress.current = true;
              onAction(session, anchor);
            }, 550);
          }
        }}
        onPointerUp={() => clearTimeout(longPress.current)}
        onPointerCancel={() => clearTimeout(longPress.current)}
        onPointerMove={() => clearTimeout(longPress.current)}
        onClick={() => {
          if (didLongPress.current) {
            didLongPress.current = false;
            return;
          }
          onSelect(session.id);
        }}
      >
        <Avatar sessionId={session.id} agent={session.agent} />
        {shortcut && <kbd className={styles.shortcut} data-testid="session-shortcut">{shortcutPrefix}{shortcut}</kbd>}
        <span className={styles.rowBody}>
          {showWorkspace ? <>
            <span className={styles.rowHeading}>
              <WorkspaceTag name={session.workspace} />
              <RelativeTime time={sessionActivityAt(session)} />
            </span>
            <span className={styles.summary}>{titleOf(session)}</span>
          </> : <span className={`${styles.rowHeading} ${styles.projectHeading}`}>
            <span className={styles.summary}>{titleOf(session)}</span>
            <RelativeTime time={sessionActivityAt(session)} />
          </span>}
        </span>
        <span className={styles.indicator}>
          {pinned && <span className={styles.pin} role="img" aria-label={t("Pinned")} title={t("Pinned")}><Icon name="pin" size={13} /></span>}
          {isSessionLoading(session) && (
            <Spinner />
          )}
          {(session.needsReply ?? session.status === 'blocked') && (
            <span
              className={styles.dot}
              style={{ background: 'var(--orange)' }}
              role="img"
              aria-label={t("Needs input")}
              title={t("Needs your reply")}
            />
          )}
          {session.unread && (
            <span className={styles.dot} style={{ background: 'var(--accent-soft)' }}
              role="img" aria-label={t("Unread")} title={t("Unread messages")} />
          )}
        </span>
      </button>
      {settle !== 'hidden' && <button
        type="button"
        className={styles.settle}
        aria-label={t('Settle {title}', { title: titleOf(session) })}
        title={t('Settle: archive this session')}
        disabled={settle === 'disabled'}
        onClick={() => onSettle(session)}
      >
        <Icon name="checkmark" size={15} />
      </button>}
      <button
        className={styles.more}
        aria-label={`Actions for ${titleOf(session)}`}
        aria-haspopup="menu" aria-expanded={menuOpen}
        onPointerDown={() => { actionWasOpen.current = menuOpen; }}
        onClick={(event) => onAction(session, event.currentTarget, event.detail === 0 ? !menuOpen : !actionWasOpen.current)}
      >
        <Icon name="ellipsisHorizontal" size={15} />
      </button>
    </div>
  );
}, (previous, next) => {
  const { messages: _previousMessages, ...previousSummary } = previous.session;
  const { messages: _nextMessages, ...nextSummary } = next.session;
  return previous.menuOpen === next.menuOpen && previous.shortcut === next.shortcut && previous.selected === next.selected && previous.pinned === next.pinned && previous.showWorkspace === next.showWorkspace && previous.onSelect === next.onSelect
    && previous.onAction === next.onAction && previous.settle === next.settle && previous.onSettle === next.onSettle && shallowEqual(previousSummary, nextSummary);
});

export const SessionList = memo(function SessionList({ onSelect, onNew, searchRequested, onSearchHandled, syncActions = true }: {
  onSelect?: () => void; onNew?: () => void; searchRequested?: boolean; onSearchHandled?: () => void;
  // False when a conversation on screen owns the workspace failure and its Retry button.
  syncActions?: boolean;
}) {
  const t = useText();
  const { allSessions, loading, offline, mode, archived, pinned, dispatch, replayWorkspaceLoading, adapter, notify, workspaceMode, connection } = useDemo((store) => ({
    pinned: store.state.preferences.pinnedSessions,
    allSessions: store.state.sessions, loading: store.workspaceLoading || store.snapshot?.loading, replayWorkspaceLoading: store.replayWorkspaceLoading, offline: store.snapshot?.offline,
    mode: store.state.preferences.sessionListMode || 'flat', archived: store.state.preferences.sessionListArchived ?? false, dispatch: store.dispatch,
    adapter: store.adapter, notify: store.notify, workspaceMode: store.mode, connection: store.snapshot?.connection,
  }));
  const navigate = useNavigate();
  const location = useLocation();
  const [query, setQuery] = useState('');
  const setMode = useCallback((sessionListMode: SessionListMode) => {
    dispatch({ type: 'preferences', value: { sessionListMode } });
  }, [dispatch]);
  const [searchOpen, setSearchOpen] = useState(false);
  const [loadingExpanded, setLoadingExpanded] = useState(true);
  const loadingPanelId = useId();
  const list = useRef<HTMLElement>(null);
  const surface = useRef<HTMLDivElement>(null);
  const rows = useRef<HTMLDivElement>(null);
  const live = useDemo((store) => store.live);
  const rowObserver = useRef<{ observer: IntersectionObserver; rows: Set<Element>; visible: Map<Element, string>;
    report: () => void } | null>(null);
  const searchButton = useRef<HTMLButtonElement>(null);
  const restoreSearchFocus = useRef(false);
  const [actionSession, setActionSession] = useState<{ session: Session; anchor: HTMLElement; key: number; open: boolean } | null>(null);
  const search = useRef<HTMLInputElement>(null);
  useEffect(() => {
    if (!searchRequested) return;
    setSearchOpen(true);
    search.current?.focus();
    onSearchHandled?.();
  }, [searchRequested, onSearchHandled]);
  useLayoutEffect(() => {
    if (searchOpen) search.current?.focus();
    else if (restoreSearchFocus.current) {
      searchButton.current?.focus({ preventScroll: true });
      restoreSearchFocus.current = false;
    }
  }, [searchOpen]);
  function closeSearch() {
    restoreSearchFocus.current = true;
    setQuery('');
    setSearchOpen(false);
  }
  useEffect(() => {
    if (!searchOpen) return;
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || !list.current?.contains(event.target as Node)) return;
      event.preventDefault();
      event.stopPropagation();
      closeSearch();
    };
    // Handle search before a containing drawer handles Escape at the document.
    window.addEventListener('keydown', escape, true);
    return () => window.removeEventListener('keydown', escape, true);
  }, [searchOpen]);
  const deferredQuery = useDeferredValue(query);
  const sessions = useMemo(() => listedSessions(allSessions, archived, deferredQuery, pinned), [allSessions, archived, deferredQuery, pinned]);
  const { main: mainSessions, loading: loadingSessions } = useMemo(() => partitionLoadingSessions(sessions), [sessions]);
  const groups = useMemo(() => sessionGroups(mainSessions, mode), [mode, mainSessions]);
  // The shortcut numbers follow the rows as they show now, group by group, then any expanded loading rows.
  const shortcutIds = useMemo(
    () => [...sessionListOrder(mainSessions, groups), ...(loadingExpanded ? loadingSessions : [])].slice(0, 9).map(session => session.id),
    [groups, loadingExpanded, loadingSessions, mainSessions],
  );
  useEffect(() => publishListedOrder(shortcutIds), [shortcutIds]);
  // The live client scans an older session for unread replies only when its row shows. Report the rows on screen.
  useEffect(() => {
    if (!live || typeof IntersectionObserver === 'undefined') return;
    const visible = new Map<Element, string>();
    let reported = new Set<string>();
    const report = () => {
      // A new list can show a session in a new row before the old row reports that it left.
      const shown = new Set(visible.values());
      for (const id of reported) if (!shown.has(id)) live.setSessionShown(id, false);
      for (const id of shown) if (!reported.has(id)) live.setSessionShown(id, true);
      reported = shown;
    };
    // The viewport root applies the clip of the list box too. A list box root can count the rows below the screen.
    const observer = new IntersectionObserver((entries) => {
      for (const entry of entries) {
        const id = (entry.target as HTMLElement).dataset.sessionId;
        if (entry.isIntersecting && id && entry.target.isConnected) visible.set(entry.target, id);
        else visible.delete(entry.target);
      }
      report();
    });
    rowObserver.current = { observer, rows: new Set(), visible, report };
    return () => {
      observer.disconnect();
      rowObserver.current = null;
      reported.forEach((id) => live.setSessionShown(id, false));
    };
  }, [live]);
  useEffect(() => {
    const current = rowObserver.current;
    if (!current) return;
    // Release the rows that left the list, so the observer does not keep them.
    let left = false;
    for (const row of current.rows) {
      if (row.isConnected) continue;
      current.observer.unobserve(row);
      current.rows.delete(row);
      left = current.visible.delete(row) || left;
    }
    if (left) current.report();
    surface.current?.querySelectorAll('[data-session-id]').forEach((row) => {
      if (current.rows.has(row)) return;
      current.rows.add(row);
      current.observer.observe(row);
    });
  }, [live, groups, sessions, loadingExpanded]);
  const shortcutHints = useShortcutHints();
  const actionKey = useRef(0);
  const openActions = useCallback((session: Session, anchor: HTMLElement, expanded = true) => {
    // Safari does not focus tapped buttons, so keep focus on the trigger when it closes.
    anchor.focus({ preventScroll: true });
    const key = ++actionKey.current;
    setActionSession(current => current?.anchor === anchor && current.session.id === session.id
      ? { ...current, open: expanded }
      : { session, anchor, key, open: expanded });
  }, []);
  const selectSession = useCallback((id: string) => {
    navigate(`/session/${id}`);
    onSelect?.();
  }, [navigate, onSelect]);
  // Settle archives a row in one step, like the Archive session item of the row menu.
  const cleanup = useWorktreeCleanup();
  const disconnected = workspaceMode === 'live' && (connection !== 'connected' || !!offline);
  const [settling, setSettling] = useState<ReadonlySet<string>>(() => new Set());
  const [settleError, setSettleError] = useState('');
  const settlingIds = useRef(new Set<string>());
  const settleQueue = useRef<Promise<void>>(Promise.resolve());
  const pathname = useRef(location.pathname);
  useLayoutEffect(() => { pathname.current = location.pathname; }, [location.pathname]);
  const settleSession = useCallback((session: Session) => {
    if (settlingIds.current.has(session.id)) return;
    settlingIds.current.add(session.id);
    setSettling(new Set(settlingIds.current));
    setSettleError('');
    // Settle one row at a time. The worktree prompt holds one request, so a second check waits for the first answer.
    settleQueue.current = settleQueue.current.then(async () => {
      try {
        if (!await cleanup.guard(session.id, () => adapter.archiveSession(session.id))) return;
        notify('Session archived');
        if (pathname.current.split('/')[2] === session.id) navigate('/sessions');
      } catch (error) {
        setSettleError(messageError(error));
      } finally {
        settlingIds.current.delete(session.id);
        setSettling(new Set(settlingIds.current));
      }
    });
  }, [adapter, cleanup.guard, navigate, notify]);
  const settleState = (session: Session): Settle =>
    archiveAction(session, workspaceMode === 'live' && needsSessionResume(session)) !== 'Archive session' ? 'hidden'
      : disconnected || settling.has(session.id) ? 'disabled' : 'ready';
  return (
    <section className={styles.list} aria-label={t("Session list")} ref={list}>
      <div className={styles.surface} ref={surface}>
      <header className={styles.header}>
        <div className={styles.heading}>
          {searchOpen ? <div className={styles.search} data-focus-frame role="search" aria-label={t('Search sessions')}>
            <Icon name="searchOutline" size={17} />
            <input ref={search} aria-label={t('Search sessions')} placeholder={t('Search sessions')}
              value={query} onChange={event => setQuery(event.target.value)}
              onKeyDown={event => {
                if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur(); }
              }} />
            <Button icon="close" variant="ghost" aria-label={t('Close session search')} onClick={closeSearch} />
          </div> : <>
            <span className={styles.mobileLogo}><Mark size={36} /></span>
            <h1>{archived ? t('Archived') : t('Sessions')}</h1>
            <button ref={searchButton} className={styles.searchButton} type="button"
              aria-label={t('Search sessions')} onClick={() => setSearchOpen(true)}><Icon name="searchOutline" size={19} /></button>
          </>}
          <Button variant="ghost" icon="archiveOutline" aria-label={t('Archived sessions')}
            title={archived ? t('Show active sessions') : t('Show archived sessions')}
            aria-pressed={archived} className={styles.archiveToggle}
            onClick={() => dispatch({ type: 'preferences', value: { sessionListArchived: !archived } })} />
          <Button
            className={styles.newDesktop}
            variant="accent"
            icon="createOutline"
            aria-label={t("New session")}
            title={t("New session")}
            onClick={() => {
              navigate('/new');
              onNew?.();
            }}
          />
        </div>
        <div className={styles.filters}>
          <Segment label={t('Session list mode')} value={mode} onChange={setMode}
            options={[
              { value: 'flat', label: <span className={styles.filterLabel}><Icon name="listOutline" size={15} />{t('Flat')}</span> },
              { value: 'projects', label: <span className={styles.filterLabel}><Icon name="folderOutline" size={15} />{t('Projects')}</span> },
            ]} />

        </div>
        <SyncStatus className={styles.syncStatus} actions={syncActions} label={t("Session list availability")} />
      </header>
      {replayWorkspaceLoading && <div className={styles.loadingDemo}>
        <span>{t('Simulated workspace loading')}</span>
        <Button onClick={replayWorkspaceLoading} disabled={loading}>{t('Replay loading')}</Button>
      </div>}
      {settleError && <div className={styles.settleError} role="alert">
        <span>{settleError}</span>
        <Button icon="close" variant="ghost" aria-label={t('Dismiss archive error')} onClick={() => setSettleError('')} />
      </div>}
      <div className={`${styles.rows} ${!mainSessions.length && loadingSessions.length ? styles.rowsEmpty : ''}`} ref={rows} aria-busy={!!loading && !allSessions.length}>
        {loading && !allSessions.length ? <SessionListSkeleton /> : !sessions.length ? (
          <Empty
            title={
              offline && !allSessions.length
                ? t("No saved sessions")
                : loading
                ? t("Read your sessions…")
                : query
                  ? t("No matching sessions")
                  : archived
                    ? t("Nothing archived yet")
                    : t("A fresh start")
            }
          >
            {offline && !allSessions.length
              ? t("Connect once to save your session list on this device.")
              : query
              ? t("Try another workspace or session name.")
              : t("Start a session to give your next idea a place.")}
          </Empty>
        ) : (
          groups.map((group) => (
            <div key={group}>
              {group && (
                <h2 className={styles.groupLabel} title={group}>
                  <WorkspaceTag name={group} />
                  <span className={styles.groupCount}>{mainSessions.filter((session) => session.project === group).length}</span>
                </h2>
              )}
              {mainSessions
                .filter((session) => !group || session.project === group)
                .map((session) => {
                  const selected = location.pathname.includes(`/session/${session.id}`);
                  const shortcut = shortcutHints ? shortcutIds.indexOf(session.id) + 1 || undefined : undefined;
                  return (
                    <SessionRow key={session.id} session={session} selected={selected} pinned={pinned.includes(session.id)} showWorkspace={mode === 'flat' || !group}
                      menuOpen={actionSession?.session.id === session.id && actionSession.open} shortcut={shortcut}
                      settle={settleState(session)} onSelect={selectSession} onAction={openActions} onSettle={settleSession} />
                  );
                })}
            </div>
          ))
        )}
      </div>
      {loadingSessions.length > 0 && !(loading && !allSessions.length) && (
        <section
          className={styles.loadingBlock}
          data-collapsed={loadingExpanded ? undefined : 'true'}
          aria-label={t('Loading sessions')}
        >
          <button
            type="button"
            className={styles.loadingToggle}
            aria-expanded={loadingExpanded}
            aria-controls={loadingPanelId}
            onClick={() => setLoadingExpanded((open) => !open)}
          >
            <Spinner />
            <span className={styles.loadingTitle}>{t('Loading sessions')}</span>
            <span className={styles.loadingCount}>{loadingSessions.length}</span>
            <Icon name={loadingExpanded ? 'chevronDown' : 'chevronUp'} size={14} />
          </button>
          {loadingExpanded && (
            <div id={loadingPanelId} className={styles.loadingRows}>
              {loadingSessions.map((session) => {
                const selected = location.pathname.includes(`/session/${session.id}`);
                const shortcut = shortcutHints ? shortcutIds.indexOf(session.id) + 1 || undefined : undefined;
                return (
                  <SessionRow
                    key={session.id}
                    session={session}
                    selected={selected}
                    pinned={pinned.includes(session.id)}
                    showWorkspace
                    menuOpen={actionSession?.session.id === session.id && actionSession.open}
                    shortcut={shortcut}
                    settle={settleState(session)}
                    onSelect={selectSession}
                    onAction={openActions}
                    onSettle={settleSession}
                  />
                );
              })}
            </div>
          )}
        </section>
      )}
      </div>
      <SessionUsage />
      <Button
        className={styles.fab}
        variant="accent"
        icon="createOutline"
        aria-label={t("New session")}
        title={t("New session")}
        onClick={() => {
          navigate('/new');
          onNew?.();
        }}
      />
      {cleanup.dialog}
      {actionSession && (
        <ChatSessionMenu key={actionSession.key} session={actionSession.session} anchor={actionSession.anchor}
          settings={{ model: actionSession.session.model, effort: actionSession.session.effort }}
          expanded={actionSession.open} onExpandedChange={open => setActionSession(current =>
            current?.key === actionSession.key ? { ...current, open } : current)} />
      )}
    </section>
  );
});
