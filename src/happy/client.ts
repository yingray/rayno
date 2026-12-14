import { io, type Socket } from 'socket.io-client';
import type {
  Attachment,
  DemoAdapter,
  Machine,
  MessageSettings,
  NewSessionDraft,
  RecapMode,
  Session,
  UsageReading,
  ContextUsage,
} from '../data/types';
import { CLIENT_ID, type Credentials } from './auth';
import { base64, HappyCrypto, unbase64 } from './crypto';
import {
  agentFlavor,
  agentName,
  normalizeMachine,
  normalizeSession,
  record,
  visibleMessages,
  contextUsage,
  planUsage,
  isRig,
  isSessionArchived,
  messageMeta,
  recapSectionOf,
  sessionRecapSection,
  currentModel,
  currentPermission,
  normalizeMessage,
  pendingPermissions,
  allowsSessionScope,
  isExitPlanTool,
  markSubagents,
  restoreBoundsRange,
  restoreSubagentMarks,
  saveSubagentMarks,
  trustedSubagentMarks,
  WORKTREE_MARKER,
  deliveryMeta,
  messageReceipt,
  sendsMessageReceipts,
  terminalControls,
  controlHandoff,
} from './normalize';
import type { BoundsRange, History, Json, MachineRecord, MessageRecord, SessionRecord, SubagentMarks } from './normalize';
import { MACHINE_HEALTH_SCRIPT, parseMachineHealth } from './machineHealth';
import { buildManualUsageCommand, parseManualUsage } from './manualUsage';
import { compareSessionActivity } from '../data/sessionList';
import { modelOptions, effortOptions, canSelectModel, defaultEffort, isConcreteModel } from './modelOptions';
import { permissionOptions, canSelectPermission, resolveNewSessionPermission, newSessionCatalog } from './permissionOptions';
import { latestAgentMode, latestSentModes, modeBeforePlan, rankSessionModes, resolveModelChoice, sessionModels, type SessionModes, type SentModes } from './modelPreferences';
import { canSearchFiles, parseRipgrepFiles, type FileItem } from './suggestions';
import { attentionMessage, receiveAttention, restoreClassifiedAttention, mergeAttention, userTurn, type SessionAttention } from './sessionAttention';
import { OfflineCache, type CachedHistory, type CachedWorkspace } from './offlineCache';
import { shallowEqual } from '../data/subscriptions';
import { reuseEqual } from '../data/reuseEqual';
import { countRequest, markRecovery, timeStage, timeStageAsync } from './perf';
import { mapLimit } from '../data/mapLimit';
import { SIDE_CHAT_AGENT_LIMIT } from '../data/sideChats';
import type { GoalAction } from './agentGoal';
import { MAX_ATTACHMENT_BYTES, imageMime, inlineImage, safeBlobType, transferUrl, validateAttachments } from './attachments';
import { localImageKey, localImagePath, MAX_LOCAL_IMAGE_BYTES, savedLocalImage } from './localImages';
import type { ScatterChart } from './visualizations';
import { resumeUnavailable } from './resume';
import { RECAP_REQUEST } from './systemPrompt';
import { parseUsageReport, usageQuery, type UsagePeriod } from './usageReport';
import { withRequestHistory } from './toolHistory';
import type { Message, Todo } from '../data/types';
import { latestTodos, sameTodos } from '../data/todos';

const emptyJson: Json = Object.freeze({});
const boundCount = (marks?: SubagentMarks) => [...marks?.values() || []].reduce((total, entry) => total + entry.bounds.size, 0);
// Happy CLI handlers for these methods return void, so a successful reply is an empty plaintext.
// Happy Web reads every session reply this way (sessionEncryption.ts decryptRaw), so an agent may return void to 'communication'.
const voidRpcMethods = new Set(['abort', 'switch', 'permission', 'communication']);
// An incremental session read starts this far before the newest server update
// that the client has seen, so a late commit with an older timestamp is not lost.
const SESSION_CHANGE_OVERLAP = 30000;
// A session that the server deletes while this client does not listen stays in the list until a complete list read.
// That read runs in the background at most this long after the last one, so a missed delete shows for at most this long.
const FULL_READ_INTERVAL = 10 * 60 * 1000;
// Each abort names its cause. Without a reason, Chromium reports "signal is aborted without reason".
// The order of updates matters only inside one session, and inside the computer list.
function updateQueue(body: Json) {
  if (['update-machine', 'new-machine', 'delete-machine'].includes(body.t)) return 'machines';
  const id = body.t === 'new-message' || body.t === 'delete-session' ? body.sid : body.id;
  return typeof id === 'string' ? 'session:' + id : 'other';
}
const REQUEST_TIMEOUT = 'timeout';
// A file transfer gets 45 seconds, plus 1 second for each 64 KiB. A 10 MB file then has time at about 512 kbit/s.
const transferDeadline = (bytes: number) => 45_000 + Math.ceil(bytes / 65_536) * 1000;
const REQUEST_CLOSED = 'closed';
const REQUEST_STALE = 'stale';
// A read that the client cancels after the app resumes. A newer read replaces it, so it is not a sync failure.
export class StaleRequestError extends Error {
  constructor() { super('Rayno restarted this read after the app resumed.'); }
}
const abortError = (signal: AbortSignal, timeout: string) =>
  signal.reason === REQUEST_STALE ? new StaleRequestError()
    : new Error(signal.reason === REQUEST_TIMEOUT ? timeout : 'The connection closed before Happy answered.');
// The browser can freeze a background PWA and its network requests. After the app is hidden this long,
// a resume cancels the open reads and opens a new realtime connection, because the old ones may not answer.
const STALE_AFTER = 30000;
// On a resume, the client sends a `ping` and waits this long for the answer. A socket that the system closed during
// a freeze gives no close event, and the server heartbeat finds it only after 60 seconds.
const PROBE_TIMEOUT = 3000;
// After a long stay the data on screen is old, so a slow answer starts a new connection as fast as no answer.
const STALE_PROBE_TIMEOUT = 1500;
// The first reconnect attempt starts after this delay. Each later attempt doubles it, to RECONNECT_DELAY_MAX.
const RECONNECT_DELAY = 250;
const RECONNECT_DELAY_MAX = 5000;
// A connection attempt that does not open in this time ends, and the next attempt starts.
const CONNECT_TIMEOUT = 10000;
// A failed background read tries again with backoff, like the Happy Web sync (utils/time.ts backoff).
const SYNC_RETRY_MIN = 1000;
const SYNC_RETRY_MAX = 30000;
// When a workspace is on screen, the warning appears only after this many background reads fail in a row.
const SYNC_WARNING_FAILURES = 3;
// Session updates come in bursts while an agent works. One attention scan per session in this window reads the whole burst.
const ATTENTION_SCAN_INTERVAL = 5000;
// Background attention scans that run at the same time, for the list read and the rows on screen together.
const ATTENTION_SCANS = 4;
// A failed scan of a session on screen or open tries again this many times. Then the next list read or open scans it.
const SCAN_RETRIES = 5;
// After a list read, a session gets an attention scan only when it is active, open, on screen, or changed in this window.
// An older session has no new messages, so its scan waits until its row shows.
const RECENT_ATTENTION = 7 * 24 * 60 * 60 * 1000;
// The first page of a scan without a known boundary. Most sessions end their last turn in it, and a scan reads more
// pages only when it does not find the last user turn.
const FIRST_SCAN_ROWS = 20;
// Images that the client reads or uploads at the same time (PERFORMANCE-PLAN.md 6.5). Uppy uses 5 or 6.
const ATTACHMENT_CONCURRENCY = 4;
// A hidden tab still updates its title count, but it scans less often. Pushes for done, permission, and question scan at once.
const HIDDEN_ATTENTION_SCAN_INTERVAL = 30000;
// Happy Web sync/persistence.ts keeps the last local send time of each session for older CLIs.
const readSentTimes = (value: string | null) => {
  try {
    return new Map(Object.entries(record(JSON.parse(value || '{}')))
      .filter((entry): entry is [string, number] => Number.isFinite(entry[1])));
  } catch { return new Map<string, number>(); }
};

export type Snapshot = {
  sessions: Session[];
  machines: Machine[];
  usage: UsageReading[];
  usageLoading: boolean;
  usageErrors: string[];
  usageReadAt: number;
  connection: 'connecting' | 'connected' | 'disconnected';
  connectionError: string;
  offline: boolean;
  cachedAt: number;
  retrying: boolean;
  // A background sync of the session list and the open chats is in progress.
  syncing: boolean;
  // The time of the last sync that read the list and every open chat.
  syncedAt: number;
  loading: boolean;
  error: string;
  unauthorized: boolean;
  histories: Record<string, History>;
  sessionData: Record<string, { metadata: Json; agentState: Json }>;
  monitorErrors: string[];
};
export const emptySnapshot: Snapshot = {
  sessions: [],
  machines: [],
  usage: [],
  usageLoading: false,
  usageErrors: [],
  usageReadAt: 0,
  connection: 'connecting',
  connectionError: '',
  offline: false,
  cachedAt: 0,
  retrying: false,
  syncing: false,
  syncedAt: 0,
  loading: true,
  error: '',
  unauthorized: false,
  histories: {},
  sessionData: {},
  monitorErrors: [],
};
import { DirectoryApprovalError, messageError } from './errors';
export { messageError } from './errors';
export const shellQuote = (value: string) => "'" + value.replace(/'/g, "'\\''") + "'";
// The recap mode and style change only the instructions. They are not part of a message fingerprint.
export type SendSettings = MessageSettings & { recapMode?: RecapMode; recapStyle?: string; recapChangedAt?: number };
export type BranchKind = 'fork' | 'duplicate' | 'side';
// recap marks a hidden recap request. The user cannot see or retry its draft.
type Outbox = { fingerprint: string; localId: string; content: string; files?: { localId: string; content: string }[]; recap?: true };

export class HappyClient implements DemoAdapter {
  private socket: Socket | null = null;
  private disposed = false;
  // The recap section that `findSentModes` found. It holds text that the user wrote, so it stays in memory.
  private sentRecaps = new Map<string, { recapPrompt: string; sentAt: number }>();
  private listeners = new Set<() => void>();
  // Each open request, and whether it only reads data. A resume cancels only the reads.
  private controllers = new Map<AbortController, boolean>();
  private sessions = new Map<string, SessionRecord>();
  private machines = new Map<string, MachineRecord>();
  private messages = new Map<string, Map<string, MessageRecord>>();
  private visibleHistory = new Map<string, { source: Map<string, MessageRecord> | undefined; size: number; hold: boolean; messages: Message[];
    context?: ContextUsage; marked: string; todos: Todo[];
    // The last `withRequestHistory` result and its inputs. Equal inputs return the same array.
    requests?: { messages: Message[]; state: Json; result: Message[] } }>();
  private historyCursors = new Map<string, number>();
  private deletedSessions = new Set<string>();
  private historyRequests = new Map<string, Promise<void>>();
  private transcriptWrites = new Map<string, Promise<void>>();
  // One follow-up read for each session and direction, shared by the callers that came during a running read.
  // `retry` marks a follow-up read that runs even when the running read fails.
  private queuedHistory = new Map<string, { promise: Promise<void>; quiet: boolean; retry: boolean }>();
  private activeSessions = new Set<string>();
  private sending = new Set<string>();
  private resuming = new Map<string, Promise<void>>();
  private controlRequests = new Map<string, Promise<void>>();
  private controlSent = new Map<string, { version: number; at: number }>();
  private localImageImports = new Map<string, Promise<Attachment>>();
  private uploadedLocalImages = new Map<string, Attachment>();
  private branching = new Map<string, Promise<string>>();
  private acknowledged = new Set<string>();
  private attention = new Map<string, SessionAttention>();
  // Subagent bounds from every row that this client read, so attention can place rows that arrive later.
  private subagentBounds = new Map<string, SubagentMarks>();
  // The newest seq range that attention scans read without a gap. A start below it, without a known stop, does not count.
  private subagentReads = new Map<string, BoundsRange>();
  private attentionRequests = new Map<string, Promise<void>>();
  private attentionTimers = new Map<string, number>();
  private attentionSlots = 0;
  private attentionWaiting: (() => void)[] = [];
  // The background scans that wait for a slot, by session.
  private attentionQueued = new Map<string, Promise<void>>();
  // The retry timers of failed scans for sessions on screen or open, with the failures in a row.
  private scanRetryTimers = new Map<string, number>();
  private scanFailures = new Map<string, number>();
  // The sessions whose rows the session list shows now.
  private shownSessions = new Set<string>();
  private machineRequest: Promise<void> = Promise.resolve();
  private fileIndexes = new Map<string, { at: number; files: Promise<FileItem[]> }>();
  private sentModeRequests = new Map<string, Promise<SentModes | undefined>>();
  private readingSessions = new Set<string>();
  private attentionInitialized = false;
  private refreshRequest: Promise<void> | null = null;
  // The list part of the running refresh, before its attention scans. A forced refresh waits only for this part.
  private listRequest: Promise<void> | null = null;
  private syncTimer: number | undefined;
  private syncFailures = 0;
  private syncsRunning = 0;
  // The time when the page became hidden. Zero while it is visible.
  private hiddenAt = 0;
  private lastSyncError: unknown;
  private sessionsChangedAt = 0;
  private fullRefresh = false;
  // The time of the last complete list read. `reconcileDue` is true while the list can keep a deleted session.
  private fullReadAt = 0;
  private reconcileDue = false;
  private fullReadTimer: number | undefined;
  // The number of socket connects and disconnects. A complete read ends `reconcileDue` only when the connection
  // did not change during the read.
  private connectionChanges = 0;
  // True from a socket disconnect until the next connect. A list read that started before the outage misses its updates.
  private missedUpdates = false;
  // The number of the newest probe. A probe from before a disconnect or a newer probe does not replace the socket.
  private probeId = 0;
  // True after the server answered one probe. A server that does not know `ping` never answers.
  private pingAnswered = false;
  private presenceRevision = 0;
  private sessionPresence = new Map<string, number>();
  private machinePresence = new Map<string, number>();
  private usageRequest: Promise<void> | null = null;
  // One queue for each session, and one for the computers. A slow update of one session does not delay the others.
  private events = new Map<string, Promise<void>>();
  private snapshot: Snapshot = { ...emptySnapshot };
  private storage: Storage;
  private cache: OfflineCache;
  private cacheReady = false;
  private cacheDisabled = false;
  private cacheTimer: number | undefined;
  private cacheWrite = Promise.resolve();
  private cacheDirty = false;
  private dirtyHistories = new Set<string>();
  private restoredHistories = new Set<string>();
  private sentTimes = new Map<string, number>();
  // A cache restore is not a server read. This turns true after the first readable server read;
  // until then the cache keeps its restored copy and saved time.
  private serverRead = false;
  // False until the first RPC succeeds after a socket connect. It sets the `first-rpc-ok` recovery mark.
  private rpcSinceConnect = false;
  readonly storageKey: string;
  private constructor(
    readonly credentials: Credentials,
    readonly encryption: HappyCrypto,
    storageKey: string,
  ) {
    this.storageKey = storageKey;
    this.cache = new OfflineCache(this.storageKey, encryption);
    if (globalThis.navigator?.onLine === false)
      this.snapshot = { ...this.snapshot, offline: true, connection: 'disconnected', loading: false };
    this.storage = localStorage.getItem('rayno.credentials') ? localStorage : sessionStorage;
    this.attentionInitialized = this.readLocal('attentionInitialized') === 'true';
    this.sentTimes = readSentTimes(this.readLocal('lastMessageSentAt'));
  }
  // Each server and account pair keeps its local data under its own key prefix.
  static async storageKeyFor(credentials: Credentials) {
    const bytes = await crypto.subtle.digest(
      'SHA-256',
      new TextEncoder().encode(credentials.server + ':' + credentials.secret),
    );
    return `rayno.account.${base64(new Uint8Array(bytes), true).slice(0, 24)}.`;
  }
  static async create(credentials: Credentials) {
    const client = new HappyClient(
      credentials,
      await HappyCrypto.create(unbase64(credentials.secret)),
      await HappyClient.storageKeyFor(credentials),
    );
    await client.restoreWorkspace();
    client.cacheReady = true;
    return client;
  }
  getSnapshot = () => this.snapshot;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };
  private patch(value: Partial<Snapshot>) {
    if (this.disposed) return;
    if (Object.keys(value).every((key) => Object.is(this.snapshot[key as keyof Snapshot], value[key as keyof Snapshot]))) return;
    this.snapshot = { ...this.snapshot, ...value };
    this.listeners.forEach((listener) => listener());
  }
  // `persist` false is for activity events. They change only presence, and a cache save would write the full workspace.
  private publish(changedSession?: string, changedMachine?: string, persist = true) {
    timeStage('publish', () => this.publishNow(changedSession, changedMachine, persist));
  }
  private publishNow(changedSession: string | undefined, changedMachine: string | undefined, persist: boolean) {
    const previousSessions = new Map(this.snapshot.sessions.map((session) => [session.id, session]));
    const previousMachines = new Map(this.snapshot.machines.map((machine) => [machine.id, machine]));
    const sessions = [...this.sessions.values()]
        .map((source) => {
          const id = source.wire.id;
          const previous = previousSessions.get(id);
          if (previous && (changedSession || changedMachine) && id !== changedSession && source.metadata.machineId !== changedMachine)
            return previous;
          const rows = this.messages.get(id);
          let history = this.visibleHistory.get(id);
          const hold = sendsMessageReceipts(source.metadata);
          const bounds = this.subagentBounds.get(id), read = this.subagentReads.get(id);
          const marked = `${boundCount(bounds)}:${read?.from}:${read?.to}`;
          if (!history || history.source !== rows || history.size !== (rows?.size || 0) || history.hold !== hold || history.marked !== marked) {
            const list = [...(rows?.values() || [])];
            // Each pass builds new message and tool objects. Keep the old objects that did not change, so memo checks hold.
            const messages = timeStage('visible-messages', () =>
              reuseEqual(history?.messages, visibleMessages(list, hold, bounds, this.boundsFrom(id))));
            history = { source: rows, size: rows?.size || 0, hold, messages, context: contextUsage(list, bounds, this.boundsFrom(id)),
              marked, todos: sameTodos(history?.todos, latestTodos(messages, list, bounds, this.boundsFrom(id))) };
            this.visibleHistory.set(id, history);
          }
          const attention = this.sessionAttention(source.wire.id);
          const cached = history.requests;
          const requested = cached && cached.messages === history.messages && cached.state === source.agentState ? cached.result
            : timeStage('request-history', () => withRequestHistory(history!.messages, source.agentState, rows?.values() || []));
          history.requests = { messages: history.messages, state: source.agentState, result: requested };
          const next = normalizeSession(
            source,
            requested,
            attention.assistantSeq > attention.readSeq,
            this.machines.get(source.metadata.machineId),
            attention.optionsSeq > attention.userSeq,
            this.sentTimes.get(id),
          );
          if (history.context) next.context = history.context;
          next.todos = history.todos;
          return previous && shallowEqual(previous, next) ? previous : next;
        })
        .sort(compareSessionActivity);
    const machines = changedSession ? this.snapshot.machines : [...this.machines.values()].map((source) => {
      const previous = previousMachines.get(source.wire.id);
      if (previous && changedMachine && source.wire.id !== changedMachine) return previous;
      const next = normalizeMachine(source, previous);
      return previous && shallowEqual(previous, next) ? previous : next;
    });
    for (const id of this.visibleHistory.keys()) if (!this.sessions.has(id)) this.visibleHistory.delete(id);
    const sessionData = Object.fromEntries([...this.sessions].map(([id, source]) => {
      const previous = this.snapshot.sessionData[id];
      return [id, previous?.metadata === source.metadata && previous.agentState === source.agentState
        ? previous : { metadata: source.metadata, agentState: source.agentState }];
    }));
    this.patch({
      sessions: shallowEqual(sessions, this.snapshot.sessions) ? this.snapshot.sessions : sessions,
      machines: shallowEqual(machines, this.snapshot.machines) ? this.snapshot.machines : machines,
      sessionData: shallowEqual(sessionData, this.snapshot.sessionData) ? this.snapshot.sessionData : sessionData,
    });
    if (persist) this.scheduleCache();
  }
  private async restoreWorkspace() {
    const cached = await this.cache.workspace();
    if (!cached) return;
    // One unreadable record does not discard the other cached records.
    const keyed = async <T extends { wire: Json }>(rows: T[]) => (await Promise.all(rows.map(async (source) => {
      try { return { ...source, key: await this.encryption.unwrapKey(source.wire.dataEncryptionKey) }; } catch { return undefined; }
    }))).filter((source) => source !== undefined);
    try {
      const sessions = await keyed(cached.sessions);
      const machines = await keyed(cached.machines);
      sessions.forEach((source) => this.sessions.set(source.wire.id, source));
      machines.forEach((source) => this.machines.set(source.wire.id, source));
      // With every cached session, the first read asks only for the changes. A complete read follows in the background.
      if (sessions.length === cached.sessions.length && Number.isSafeInteger(cached.changedAt) && cached.changedAt! > 0) {
        this.sessionsChangedAt = cached.changedAt!;
        this.fullReadAt = Number.isSafeInteger(cached.fullAt) ? cached.fullAt! : 0;
        this.reconcileDue = true;
      }
      // Restore the bounds before the first attention scan. A scan of only new rows can then place the rows of a running subagent.
      for (const [id, saved] of Object.entries(cached.subagents && typeof cached.subagents === 'object' ? cached.subagents : {})) {
        if (!this.sessions.has(id) || !saved || typeof saved !== 'object') continue;
        this.subagentBounds.set(id, restoreSubagentMarks(saved.marks));
        const read = restoreBoundsRange(saved.read);
        if (read) this.subagentReads.set(id, read);
      }
      this.patch({ cachedAt: cached.savedAt });
      this.publish();
    } catch { /* An incompatible cache does not block a fresh server read. */ }
  }
  private scheduleCache(id?: string) {
    if (!this.cacheReady || this.cacheDisabled || this.disposed) return;
    this.cacheDirty = true;
    if (id) this.dirtyHistories.add(id);
    // Until a readable server read, a save would only stamp the restored copy with a new time.
    if (this.cacheTimer !== undefined || !this.serverRead) return;
    this.cacheTimer = window.setTimeout(() => { void this.flushCache(); }, 500);
  }
  private flushCache() {
    window.clearTimeout(this.cacheTimer);
    this.cacheTimer = undefined;
    if (!this.cacheDirty || this.cacheDisabled || !this.serverRead) return this.cacheWrite;
    this.cacheDirty = false;
    const { workspace, histories } = timeStage('cache-snapshot', () => this.cacheSnapshot());
    this.cacheWrite = this.cacheWrite.then(async () => {
      if (!this.cacheDisabled && await timeStageAsync('cache-save', () => this.cache.save(workspace, histories)))
        this.patch({ cachedAt: workspace.savedAt });
    }).catch(() => { /* The live state remains usable when storage is unavailable. */ });
    return this.cacheWrite;
  }
  private cacheSnapshot() {
    const workspace: CachedWorkspace = {
      version: 1, savedAt: Date.now(),
      sessions: [...this.sessions.values()].map(({ wire, metadata, agentState }) => ({ wire, metadata, agentState })),
      machines: [...this.machines.values()].map(({ wire, metadata }) => ({ wire, metadata })),
      subagents: Object.fromEntries([...this.subagentBounds].filter(([id, marks]) => this.sessions.has(id) && marks.size)
        .map(([id, marks]) => {
          const read = this.subagentReads.get(id);
          return [id, { marks: saveSubagentMarks(marks), ...(read ? { read: [read.from, read.to] as [number, number] } : {}) }];
        })),
      ...(this.sessionsChangedAt ? { changedAt: this.sessionsChangedAt, fullAt: this.fullReadAt } : {}),
    };
    const histories: CachedHistory[] = [...this.dirtyHistories].flatMap((id) => {
      const history = this.snapshot.histories[id];
      return this.sessions.has(id) && history?.loaded ? [{
        version: 1, id, messages: [...(this.messages.get(id)?.values() || [])],
        cursor: this.historyCursors.get(id) || 0,
        history: { loaded: true, hasMore: history.hasMore },
      }] : [];
    });
    this.dirtyHistories.clear();
    return { workspace, histories };
  }
  private async restoreHistory(id: string) {
    if (this.restoredHistories.has(id)) return;
    this.restoredHistories.add(id);
    const cached = await this.cache.history(id);
    if (!cached || this.disposed || !this.sessions.has(id)) return;
    const messages = this.messages.get(id) || new Map<string, MessageRecord>();
    cached.messages.forEach((row) => { if (!messages.has(row.id)) messages.set(row.id, row); });
    this.messages.set(id, messages);
    this.boundsFor(id, cached.messages);
    this.historyCursors.set(id, Math.max(this.historyCursors.get(id) || 0, cached.cursor));
    this.patch({ histories: { ...this.snapshot.histories, [id]: { ...cached.history, loading: false, error: '' } } });
    this.publish(id);
  }
  private assertAlive() {
    if (this.disposed) throw new Error('This Rayno connection is closed.');
  }
  private getSession(id: string) {
    const session = this.sessions.get(id);
    if (!session) throw new Error('The session is not available. Refresh the session list.');
    return session;
  }
  private boundsFor(id: string, rows: Iterable<MessageRecord> = []) {
    let marks = this.subagentBounds.get(id);
    if (!marks) this.subagentBounds.set(id, marks = markSubagents(new Map(), this.messages.get(id)?.values() || []));
    return markSubagents(marks, rows);
  }
  // The lowest seq from which the client knows every subagent bound up to the top of `range` (by default, the loaded
  // history pages). The loaded pages and the range of the last attention scan extend it when they meet it.
  private boundsFrom(id: string, range?: BoundsRange) {
    let low = Infinity, high = -Infinity;
    for (const row of this.messages.get(id)?.values() || []) { low = Math.min(low, row.seq); high = Math.max(high, row.seq); }
    const pieces = [low <= high ? { from: low, to: high } : undefined, this.subagentReads.get(id)];
    let { from, to } = range ?? pieces[0] ?? pieces[1] ?? { from: Infinity, to: -Infinity };
    for (let pass = 0; pass < 2; pass++)
      for (const piece of pieces)
        if (piece && piece.from <= to + 1 && piece.to + 1 >= from) { from = Math.min(from, piece.from); to = Math.max(to, piece.to); }
    return from;
  }
  private sessionAttention(id: string) {
    let state = this.attention.get(id);
    if (!state) {
      const head = this.sessions.get(id)?.wire.seq;
      state = restoreClassifiedAttention(this.readLocal('attention.' + id),
        !this.attentionInitialized && Number.isSafeInteger(head) && head >= 0 ? head : 0);
      // Builds of 2026-11-21 and 2026-11-22 marked old sessions on a new device as checked without a read, with this
      // marker. Keep the read position and scan the session again. Write the saved state first, because
      // saveAttention keeps the highest saved values.
      const marker = 'attentionBaseline.' + id;
      if (this.readLocal(marker) !== null) {
        state = { ...state, inspectedSeq: -1 };
        try {
          this.writeLocal('attention.' + id, JSON.stringify({ ...state, classificationVersion: 2 }));
          this.storage.removeItem(this.storageKey + marker);
        } catch { /* The next visit tries again. */ }
      }
      this.attention.set(id, state);
      this.saveAttention(id);
    }
    return state;
  }
  private saveAttention(id: string) {
    const state = this.attention.get(id);
    if (!state) return;
    const merged = mergeAttention(state, restoreClassifiedAttention(this.readLocal('attention.' + id), 0));
    this.attention.set(id, merged);
    try { this.writeLocal('attention.' + id, JSON.stringify({...merged,classificationVersion:2})); } catch { /* Keep this visit's state if storage is unavailable. */ }
  }
  private saveSentTime(id: string, time?: number) {
    const times = readSentTimes(this.readLocal('lastMessageSentAt'));
    for (const [key, value] of this.sentTimes) times.set(key, Math.max(value, times.get(key) || 0));
    if (time === undefined) times.delete(id);
    else times.set(id, time);
    this.sentTimes = times;
    try { this.writeLocal('lastMessageSentAt', JSON.stringify(Object.fromEntries(times))); } catch { /* Keep the time for this visit. */ }
  }
  setSessionReading(id: string, reading: boolean) {
    if (this.disposed) return;
    if (reading) this.readingSessions.add(id);
    else this.readingSessions.delete(id);
    if (!reading || document.visibilityState !== 'visible' || !document.hasFocus() || !this.sessions.has(id)) return;
    const state = this.sessionAttention(id);
    if (state.assistantSeq <= state.readSeq) return;
    let readSeq = state.readSeq;
    // The same bounds as the attention scan, so reading the session clears the reply that the scan found.
    const marks = trustedSubagentMarks(this.boundsFor(id), this.boundsFrom(id));
    for (const row of this.messages.get(id)?.values() || [])
      if (attentionMessage(row, marks) === 'assistant') readSeq = Math.max(readSeq, row.seq);
    if (readSeq <= state.readSeq) return;
    this.attention.set(id, { ...state, readSeq });
    this.saveAttention(id);
    this.publish(id);
  }
  readLocal(key: string) {
    try {
      return this.storage.getItem(this.storageKey + key);
    } catch {
      return null;
    }
  }
  writeLocal(key: string, value: string) {
    this.assertAlive();
    this.storage.setItem(this.storageKey + key, value);
  }
  async readTranscriptPosition(id: string): Promise<string | null> {
    const saved = this.readLocal(`transcript.${id}`);
    if (!saved) return null;
    try { return await this.encryption.decrypt<string>(saved, null); } catch { return null; }
  }
  saveTranscriptPosition(id: string, value: string): void {
    if (this.disposed || this.cacheDisabled) return;
    const previous = this.transcriptWrites.get(id) || Promise.resolve();
    const pending = previous.then(async () => {
      const encrypted = await this.encryption.encrypt(value, null);
      if (!this.disposed && !this.cacheDisabled) this.writeLocal(`transcript.${id}`, encrypted);
    }).catch(() => { /* A position write never blocks the conversation. */ }).finally(() => {
      if (this.transcriptWrites.get(id) === pending) this.transcriptWrites.delete(id);
    });
    this.transcriptWrites.set(id, pending);
  }
  async clearLocal() {
    this.cacheDisabled = true;
    window.clearTimeout(this.cacheTimer);
    for (const storage of [sessionStorage, localStorage])
      for (const key of Object.keys(storage))
        if (key.startsWith(this.storageKey)) storage.removeItem(key);
    await this.cacheWrite;
    await this.cache.clear();
  }
  private async request(path: string, init: RequestInit = {}): Promise<Json> {
    this.assertAlive();
    if (this.snapshot.offline) throw new Error('Reconnect to Happy before this request.');
    const controller = new AbortController();
    this.controllers.set(controller, !init.method || init.method === 'GET');
    countRequest(path);
    const timer = window.setTimeout(() => controller.abort(REQUEST_TIMEOUT), 25000);
    try {
      const response = await fetch(this.credentials.server + path, {
        ...init,
        signal: controller.signal,
        headers: {
          Authorization: `Bearer ${this.credentials.token}`,
          'X-Happy-Client': CLIENT_ID,
          ...(init.body ? { 'Content-Type': 'application/json' } : {}),
          ...init.headers,
        },
      });
      this.assertAlive();
      if (response.status === 401 || response.status === 403)
        this.patch({
          unauthorized: true,
          error: 'Happy authorization expired. Sign in to Rayno again.',
        });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(
          typeof body.error === 'string'
            ? body.error
            : `Happy request failed (${response.status}).`,
        );
      }
      // Read the body before the `finally` block. The timeout and the cancel on close must cover the body too.
      const body = response.status === 204 ? {} : await response.json();
      this.assertAlive();
      return body;
    } catch (error) {
      if (controller.signal.aborted) throw abortError(controller.signal, 'Happy did not answer within 25 seconds.');
      throw error;
    } finally {
      clearTimeout(timer);
      this.controllers.delete(controller);
    }
  }
  start() {
    this.assertAlive();
    const activity = () =>
      document.visibilityState === 'visible' && document.hasFocus() ? 'active' : 'background';
    this.socket = io(this.credentials.server, {
      path: '/v1/updates',
      transports: ['websocket'],
      autoConnect: false,
      reconnectionDelay: RECONNECT_DELAY,
      reconnectionDelayMax: RECONNECT_DELAY_MAX,
      timeout: CONNECT_TIMEOUT,
      auth: (callback) =>
        callback({
          token: this.credentials.token,
          clientType: 'user-scoped',
          happyClient: CLIENT_ID,
          appState: activity(),
        }),
    });
    this.socket.on('connect', () => {
      markRecovery('transport-connected');
      this.rpcSinceConnect = false;
      this.patch({ connection: 'connected', connectionError: '' });
      this.socket?.emit('app-state', { state: activity() });
      // After an outage, a running list read cannot have the updates of the outage. Read the list again after it.
      const force = this.fullRefresh || this.missedUpdates;
      // A complete read during the outage does not cover a delete after it. Keep the next complete read due.
      if (this.missedUpdates) this.reconcileDue = true;
      this.connectionChanges++;
      this.missedUpdates = false;
      this.syncInBackground(force);
    });
    this.socket.on('disconnect', () => {
      markRecovery('transport-disconnected');
      this.probeId++;
      // The socket can miss a delete-session update while it is down. The reconnect reads only the changed sessions,
      // and a complete read in the background finds a deleted session.
      this.reconcileDue = true;
      this.missedUpdates = true;
      this.connectionChanges++;
      // The list reads over HTTP can work while the socket stays down. Then the timer does the complete read.
      this.scheduleFullRead();
      this.patch({ connection: 'disconnected' });
    });
    this.socket.on('connect_error', () =>
      this.patch({
        connection: 'disconnected',
        connectionError: 'The realtime connection is unavailable. Try again to reconnect.',
        retrying: false,
      }),
    );
    this.socket.on('update', (event) => {
      const body = record(event.body), key = updateQueue(body);
      const next = (this.events.get(key) || Promise.resolve())
        .then(() => this.update(body))
        .catch((error) => this.patch({ error: messageError(error) }));
      this.events.set(key, next);
      void next.then(() => { if (this.events.get(key) === next) this.events.delete(key); });
    });
    this.socket.on('ephemeral', (event) => this.ephemeral(record(event)));
    const visibility = (event?: Event) => {
      const state = activity();
      if (this.socket?.connected) this.socket.emit('app-state', { state });
      if (state !== 'active') void this.flushCache();
      if (document.visibilityState !== 'visible') {
        this.hiddenAt ||= Date.now();
        return;
      }
      if (state === 'active' && !this.snapshot.offline)
        this.readingSessions.forEach((id) => this.setSessionReading(id, true));
      // A visible page resumes without focus, too. iOS can show a PWA before it gives the page focus.
      if (event?.type !== 'blur') this.resume();
    };
    // A page from the back-forward cache was frozen. Treat it as a long background stay.
    const pageshow = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      this.hiddenAt = Math.min(this.hiddenAt || Date.now(), Date.now() - STALE_AFTER);
      visibility(event);
    };
    const storageChanged = (event: StorageEvent) => {
      if (event.key === this.storageKey + 'lastMessageSentAt') {
        this.sentTimes = readSentTimes(event.newValue);
        this.publish();
        return;
      }
      if (!event.key?.startsWith(this.storageKey + 'attention.')) return;
      const id = event.key.slice((this.storageKey + 'attention.').length);
      if (!this.sessions.has(id) || !event.newValue) return;
      this.attention.set(id, mergeAttention(this.sessionAttention(id), restoreClassifiedAttention(event.newValue, 0)));
      this.publish(id);
    };
    window.addEventListener('focus', visibility);
    window.addEventListener('blur', visibility);
    document.addEventListener('visibilitychange', visibility);
    window.addEventListener('storage', storageChanged);
    window.addEventListener('pageshow', pageshow);
    const offline = () => this.goOffline();
    const online = () => this.goOnline();
    const save = () => { void this.flushCache(); };
    window.addEventListener('offline', offline);
    window.addEventListener('online', online);
    window.addEventListener('pagehide', save);
    this.cleanup = () => {
      window.removeEventListener('focus', visibility);
      window.removeEventListener('blur', visibility);
      document.removeEventListener('visibilitychange', visibility);
      window.removeEventListener('pageshow', pageshow);
      window.removeEventListener('storage', storageChanged);
      window.removeEventListener('offline', offline);
      window.removeEventListener('online', online);
      window.removeEventListener('pagehide', save);
    };
    if (!this.snapshot.offline) {
      this.socket.connect();
      // Each open chat reads its own history when it mounts.
      this.syncInBackground(false, false);
    }
  }
  private cleanup = () => {};
  private goOffline() {
    this.patch({ offline: true, connection: 'disconnected', loading: false, error: '', connectionError: '', retrying: false });
    this.socket?.disconnect();
    window.clearTimeout(this.syncTimer);
    this.syncTimer = undefined;
    this.controllers.forEach((_, controller) => controller.abort(REQUEST_CLOSED));
    void this.flushCache();
  }
  private goOnline() {
    this.patch({ offline: false, connection: 'connecting', error: '', connectionError: '' });
    this.socket?.connect();
    // The socket connect reads the open chats.
    this.syncInBackground(false, false);
  }
  // The page is visible again. The browser can skip the online and offline events while a PWA is frozen,
  // so check the network first. After a long stay in the background, replace the reads and the realtime
  // connection that the freeze can leave open without an answer. Then read the open chats and the list.
  // Focus, visibility, and pageshow can come together. Only the first one after a hide counts as a resume.
  private resume() {
    if (this.disposed) return;
    const away = this.hiddenAt ? Date.now() - this.hiddenAt : 0;
    this.hiddenAt = 0;
    if (globalThis.navigator?.onLine === false) {
      if (!this.snapshot.offline) this.goOffline();
      return;
    }
    if (this.snapshot.offline) return this.goOnline();
    const stale = away >= STALE_AFTER;
    if (stale) {
      markRecovery('resume-stale');
      this.cancelReads();
    }
    if (this.socket?.connected) {
      // Focus without a hide comes on each window switch. It does not check the connection.
      if (away) this.probe(stale);
    } else if (away) this.reopen();
    else this.socket?.connect();
    this.syncInBackground(this.fullRefresh);
  }
  // Close the realtime connection and open a new one. `connect()` alone does nothing while the socket waits for its
  // next reconnect attempt, so this also skips that wait.
  private reopen() {
    this.socket?.disconnect();
    this.socket?.connect();
  }
  // Ask the server for an answer on the open socket. A healthy socket stays, so the app keeps its realtime updates.
  // A socket without an answer is replaced. After a short stay, an older server that never answered a `ping` keeps
  // its socket, because no answer does not show a closed socket there.
  private probe(stale: boolean) {
    const socket = this.socket;
    if (!socket?.connected) return;
    const id = ++this.probeId;
    const current = () => !this.disposed && !this.snapshot.offline && id === this.probeId && socket.connected;
    Promise.resolve()
      .then(() => socket.timeout(stale ? STALE_PROBE_TIMEOUT : PROBE_TIMEOUT).emitWithAck('ping'))
      .then(
        () => { this.pingAnswered = true; },
        () => {
          if (!current() || !(stale || this.pingAnswered)) return;
          markRecovery('probe-failed');
          // The connect handler of the new socket reads the workspace again.
          this.reopen();
        },
      );
  }
  // Cancel the open reads. The shared read promises are cleared, so new reads do not wait for the old ones.
  private cancelReads() {
    let cancelled = false;
    this.controllers.forEach((read, controller) => {
      if (!read) return;
      controller.abort(REQUEST_STALE);
      cancelled = true;
    });
    if (!cancelled) return;
    this.refreshRequest = null;
    this.listRequest = null;
    this.historyRequests.clear();
    this.queuedHistory.clear();
  }
  dispose() {
    void this.flushCache();
    this.disposed = true;
    window.clearTimeout(this.syncTimer);
    window.clearTimeout(this.fullReadTimer);
    this.attentionTimers.forEach((timer) => window.clearTimeout(timer));
    this.attentionTimers.clear();
    this.cleanup();
    this.socket?.removeAllListeners();
    this.socket?.disconnect();
    this.socket = null;
    this.controllers.forEach((_, controller) => controller.abort(REQUEST_CLOSED));
    this.listeners.clear();
    this.sessions.clear();
    this.messages.clear();
    this.subagentBounds.clear();
    this.subagentReads.clear();
    this.visibleHistory.clear();
    this.machines.clear();
    this.sessionPresence.clear();
    this.machinePresence.clear();
    this.attention.clear();
    this.fileIndexes.clear();
    this.readingSessions.clear();
    this.shownSessions.clear();
    this.attentionQueued.clear();
    this.scanRetryTimers.forEach((timer) => window.clearTimeout(timer));
    this.scanRetryTimers.clear();
    this.scanFailures.clear();
  }
  async refresh(force = false): Promise<void> {
    if (this.snapshot.offline) return;
    if (this.refreshRequest) {
      if (!force) return this.refreshRequest;
      // Slow attention scans of the running refresh do not delay this read.
      if (this.listRequest) await this.listRequest;
      // Another forced caller can start the next read first. Share it.
      if (this.listRequest) return this.refreshRequest!;
    }
    // Read every session on the first load, after a disconnect, and on a manual
    // retry. Other refreshes read only the sessions that changed. A complete
    // list is large because each session row carries its encrypted metadata.
    const full = this.fullRefresh || !this.sessionsChangedAt;
    this.fullRefresh = false;
    const list = this.refreshRecords(full)
      .catch((error) => {
        if (full) this.fullRefresh = true;
        throw error;
      });
    const listRequest: Promise<void> = list.then(() => {}).finally(() => {
      if (this.listRequest === listRequest) this.listRequest = null;
    });
    // A forced caller reports the failure. The scans after the list part have their own promise.
    listRequest.catch(() => {});
    const request: Promise<void> = list
      .then((pending) => this.scanPending(pending))
      .finally(() => {
        // A resume can replace a cancelled read before it settles.
        if (this.refreshRequest === request) this.refreshRequest = null;
      });
    this.listRequest = listRequest;
    this.refreshRequest = request;
    return request;
  }
  async retry() {
    if (this.snapshot.offline || this.disposed) return;
    this.fullRefresh = true;
    window.clearTimeout(this.syncTimer);
    this.syncTimer = undefined;
    this.patch({ retrying: true, error: '', connectionError: '' });
    if (!this.socket?.connected) this.socket?.connect();
    try {
      await this.syncWorkspace();
    } catch (error) {
      if (error instanceof StaleRequestError) return;
      // A manual retry shows its failure at once. The background backoff continues after it.
      this.patch({ loading: false, error: messageError(error) });
      this.syncFailed(error);
    } finally {
      this.patch({ retrying: false });
    }
  }
  // Read the session list and the open chats. A chat that cannot update fails the sync, so the backoff reads it again.
  // An open chat that this client already knows reads at the same time as the list. So a slow list read, a cache save,
  // or the attention scans of other sessions do not delay it. An open chat that is not known yet waits for the list.
  private async syncWorkspace(force = false, histories = true) {
    if (!this.syncsRunning++) this.patch({ syncing: true });
    try {
      await this.readWorkspace(force, histories);
      if (histories || !this.activeSessions.size) this.patch({ syncedAt: Date.now() });
    } finally {
      if (!--this.syncsRunning) this.patch({ syncing: false });
    }
  }
  private async readWorkspace(force: boolean, histories: boolean) {
    const list = this.refresh(force);
    if (histories) {
      list.catch(() => { /* The await below reports the failure. */ });
      const known = [...this.activeSessions].filter((id) => this.sessions.has(id));
      const open = await Promise.allSettled(known.map((id) => this.loadHistory(id, 'forward', true)));
      const caughtUp = known.length === this.activeSessions.size && open.every((result) => result.status === 'fulfilled');
      if (caughtUp) markRecovery('active-chat-caught-up');
      await list;
      const later = [...this.activeSessions].filter((id) => !known.includes(id));
      const results = [...open, ...await Promise.allSettled(later.map((id) => this.loadHistory(id, 'forward', true)))];
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
      if (!caughtUp) markRecovery('active-chat-caught-up');
    } else await list;
    this.syncFailures = 0;
  }
  // Happy Web retries its sync without a warning. Rayno also retries, and keeps the workspace on screen while it does.
  private syncInBackground(force = false, histories = true) {
    if (this.snapshot.offline || this.disposed) return;
    window.clearTimeout(this.syncTimer);
    this.syncTimer = undefined;
    void this.syncWorkspace(force, histories).catch((error) => {
      if (!(error instanceof StaleRequestError)) this.syncFailed(error);
    });
  }
  // Before the first readable server read, the warning appears at once. A cached copy does not count as a read.
  // After it, the warning waits for SYNC_WARNING_FAILURES failures in a row.
  private syncFailed(error: unknown) {
    if (this.snapshot.offline || this.disposed) return;
    // Callers that shared one refresh get the same error. It counts once.
    if (error === this.lastSyncError) return;
    this.lastSyncError = error;
    this.syncFailures++;
    if (!this.serverRead || this.syncFailures >= SYNC_WARNING_FAILURES) this.patch({ loading: false, error: messageError(error) });
    if (this.syncTimer !== undefined) return;
    const limit = Math.min(SYNC_RETRY_MAX, SYNC_RETRY_MIN * 2 ** (this.syncFailures - 1));
    this.syncTimer = window.setTimeout(() => {
      this.syncTimer = undefined;
      this.syncInBackground(this.fullRefresh);
    }, limit / 2 + Math.random() * limit / 2);
  }
  private async refreshRecords(full: boolean) {
    const presenceRevision = this.presenceRevision;
    const startedAt = Date.now(), connectionChanges = this.connectionChanges, connected = !!this.socket?.connected;
    const machineRows = this.request('/v1/machines');
    // The first page waits for this read and reports its failure.
    machineRows.catch(() => {});
    const seen = new Set<string>();
    let changedAt = this.sessionsChangedAt;
    // One damaged record must not hide the others. A known copy stays until a readable version arrives.
    const known = this.sessions.size + this.machines.size;
    let readable = 0, readableSessions = 0, sessionRows = 0, failure: unknown;
    let machines: { readable: number; failure: unknown } | undefined;
    // Each page shows when it arrives, so a long list does not wait for its last page.
    // The computers come before the first page shows, because a session row shows its computer.
    await this.fetchSessions(full ? 0 : Math.max(1, this.sessionsChangedAt - SESSION_CHANGE_OVERLAP), async (rows, more) => {
      for (const row of rows) {
        seen.add(row.id);
        sessionRows++;
        if (Number.isSafeInteger(row.updatedAt)) changedAt = Math.max(changedAt, row.updatedAt);
        try {
          await this.upsertSession(row, presenceRevision);
          readable++;
          readableSessions++;
        } catch (error) {
          this.assertAlive();
          failure ??= error;
        }
      }
      machines ??= await this.applyMachines(await machineRows, presenceRevision);
      if (more) this.publish();
    });
    // Only a complete list shows which sessions the server no longer has.
    if (full)
      for (const id of this.sessions.keys())
        if (!seen.has(id)) {
          this.sessions.delete(id);
          this.messages.delete(id);
          this.subagentBounds.delete(id);
          this.subagentReads.delete(id);
          this.forgetScanRetry(id);
        }
    readable += machines!.readable;
    failure ??= machines!.failure;
    // A first read where nothing decrypts, or no session decrypts, keeps the workspace error visible.
    // Records from the offline cache do not count: the stale cache keeps its saved time.
    const firstRead = !known || !this.serverRead;
    if (failure && firstRead && (!readable || (sessionRows && !readableSessions))) throw failure;
    this.serverRead = true;
    this.sessionsChangedAt = changedAt;
    if (full) this.fullReadAt = startedAt;
    // The socket reports deletes only while it is connected. A complete read ends the due read only when the socket
    // stayed connected for the whole read. Otherwise the timer reads the complete list again.
    if (full && connected && this.connectionChanges === connectionChanges) {
      this.reconcileDue = false;
      window.clearTimeout(this.fullReadTimer);
      this.fullReadTimer = undefined;
    } else if (this.reconcileDue) this.scheduleFullRead();
    this.publish();
    this.patch({ loading: false, error: '' });
    markRecovery('list-refreshed');
    await this.flushCache();
    if (!this.attentionInitialized) {
      this.attentionInitialized = true;
      try { this.writeLocal('attentionInitialized', 'true'); } catch { /* Keep the baseline for this visit. */ }
    }
    return [...this.sessions.keys()].filter((id) =>
      (this.recentSession(id) || this.shownSessions.has(id)) && this.attentionPending(id));
  }
  private async scanPending(pending: string[]) {
    await Promise.all(pending.map((id) => this.scanInBackground(id)));
  }
  // Read the complete list in the background, FULL_READ_INTERVAL after the last complete read. Each call sets the timer
  // again, because a complete read moves the deadline, and a device sleep can stop the timer while the clock moves on.
  private scheduleFullRead() {
    if (this.disposed) return;
    window.clearTimeout(this.fullReadTimer);
    const wait = Math.min(FULL_READ_INTERVAL, Math.max(0, this.fullReadAt + FULL_READ_INTERVAL - Date.now()));
    this.fullReadTimer = window.setTimeout(() => {
      this.fullReadTimer = undefined;
      // Offline, the next incremental read after the reconnect schedules this read again.
      if (this.disposed || this.snapshot.offline || !this.reconcileDue) return;
      this.fullRefresh = true;
      this.syncInBackground(true, false);
    }, wait);
  }
  private attentionPending(id: string) {
    const state = this.sessionAttention(id);
    return state.inspectedSeq < 0 || (this.getSession(id).wire.seq || 0) > state.inspectedSeq;
  }
  // A session that can have news for the user: it is active, its chat is open, or it changed in RECENT_ATTENTION.
  private recentSession(id: string) {
    const { wire } = this.getSession(id);
    const changedAt = Math.max(Number(wire.updatedAt) || 0, Number(wire.activeAt) || 0);
    return !!wire.active || this.activeSessions.has(id) || Date.now() - changedAt < RECENT_ATTENTION;
  }
  // At most ATTENTION_SCANS scans run at a time. A scan that ends gives its slot to the next one in the queue.
  // A scan that waits checks the session only when it starts, so a second request for that session joins it.
  private scanInBackground(id: string): Promise<void> {
    const queued = this.attentionQueued.get(id);
    if (queued) return queued;
    if (this.attentionSlots < ATTENTION_SCANS) {
      this.attentionSlots++;
      return this.scanInSlot(id);
    }
    const scan = new Promise<void>((resolve) => this.attentionWaiting.push(resolve)).then(() => {
      if (this.attentionQueued.get(id) === scan) this.attentionQueued.delete(id);
      return this.scanInSlot(id);
    });
    this.attentionQueued.set(id, scan);
    return scan;
  }
  private async scanInSlot(id: string) {
    try {
      // An earlier scan or a socket update can read the session while this one waits.
      if (!this.disposed && this.sessions.has(id) && this.attentionPending(id)) await this.inspectAttention(id);
    } catch {
      // Keep the last attention state; a background scan is not a workspace connection failure.
    } finally {
      const next = this.attentionWaiting.shift();
      if (next) next();
      else this.attentionSlots--;
    }
  }
  /**
   * The session list reports the rows on screen. A row that shows starts the attention scan of an older session,
   * which the list read skips. An activity event can make that session recent after the list read, so a shown row
   * scans any session with new rows. A running scan reads until the head, so the row joins it.
   */
  setSessionShown(id: string, shown: boolean) {
    if (this.disposed) return;
    if (!shown) {
      this.shownSessions.delete(id);
      return;
    }
    if (this.shownSessions.has(id)) return;
    this.shownSessions.add(id);
    if (!this.serverRead || !this.sessions.has(id) || !this.attentionPending(id)) return;
    void this.scanInBackground(id);
  }
  private async applyMachines(machineRows: Json, presenceRevision: number) {
    const machines = Array.isArray(machineRows) ? machineRows : machineRows.machines;
    if (!Array.isArray(machines))
      throw new Error('The Happy server returned an invalid computer list.');
    let readable = 0, failure: unknown;
    const machineIds = new Set<string>();
    for (const wire of machines) {
      machineIds.add(wire.id);
      const previous = this.machines.get(wire.id);
      if (previous && previous.wire.metadataVersion > wire.metadataVersion) {
        readable++;
        continue;
      }
      let key: Uint8Array | null, metadata: Json;
      try {
        key = await this.encryption.unwrapKey(wire.dataEncryptionKey);
        metadata = await this.encryption.decrypt<Json>(wire.metadata, key);
      } catch (error) {
        this.assertAlive();
        failure ??= error;
        continue;
      }
      this.assertAlive();
      readable++;
      const current = this.machines.get(wire.id);
      // A socket update can bring a newer version during the decryption. Then this older list row must not replace it.
      if (current && current.wire.metadataVersion > wire.metadataVersion) continue;
      const preservePresence = current && (this.machinePresence.get(wire.id) || 0) > presenceRevision;
      this.machines.set(wire.id, {
        wire: preservePresence ? { ...wire, active: current.wire.active, activeAt: current.wire.activeAt } : wire,
        key, metadata,
      });
    }
    for (const id of this.machines.keys()) if (!machineIds.has(id)) this.machines.delete(id);
    return { readable, failure };
  }
  // A new or deleted computer changes only the computer list. Read it without the sessions and the attention scans.
  // The reads run one after another, so an older list cannot replace a newer one.
  private refreshMachines(): Promise<void> {
    const read = async () => {
      if (this.snapshot.offline || this.disposed) return;
      const presenceRevision = this.presenceRevision;
      await this.applyMachines(await this.request('/v1/machines'), presenceRevision);
      this.publish();
    };
    const request = this.machineRequest.then(read, read);
    this.machineRequest = request.catch(() => {});
    return request;
  }
  // A scan that is already running can end before the newest rows. The timer then waits for it and schedules again.
  private scheduleAttention(id: string) {
    if (this.attentionTimers.has(id)) return;
    // When the tab shows again, the visibility handler reads the workspace, so a hidden timer does not delay the catch-up.
    const hidden = document.visibilityState === 'hidden';
    this.attentionTimers.set(id, window.setTimeout(() => {
      this.attentionTimers.delete(id);
      if (this.disposed || !this.sessions.has(id)) return;
      if ((this.getSession(id).wire.seq || 0) <= this.sessionAttention(id).inspectedSeq) return;
      const running = this.attentionRequests.get(id);
      if (running) void running.catch(() => {}).then(() => this.scheduleAttention(id));
      else void this.inspectAttention(id).catch(() => { /* Retain the last attention state until the next scan. */ });
    }, hidden ? HIDDEN_ATTENTION_SCAN_INTERVAL : ATTENTION_SCAN_INTERVAL));
  }
  // Every caller that finds a running scan shares it. A list read or a message can raise the seq while the scan runs,
  // so the scan reads again until it reaches the head. A pass reads at least up to the seq at its start, so the scan
  // reads again only when the seq rose during the pass.
  // The scan leaves attentionRequests with no wait after its last check, so a later caller starts a new scan.
  private inspectAttention(id: string): Promise<void> {
    const existing = this.attentionRequests.get(id);
    if (existing) return existing;
    const seq = () => this.sessions.get(id)?.wire.seq || 0;
    const scan = async () => {
      try {
        for (;;) {
          const head = seq();
          await this.fetchAttention(id);
          if (this.disposed || !this.sessions.has(id) || !this.attentionPending(id) || seq() <= head) break;
        }
        this.scanFailures.delete(id);
      } catch (error) {
        this.retryScan(id);
        throw error;
      } finally {
        if (this.attentionRequests.get(id) === request) this.attentionRequests.delete(id);
      }
    };
    const request = scan();
    this.attentionRequests.set(id, request);
    return request;
  }
  // A failed scan of a session on screen or open tries again with backoff, because the user can wait for its marks.
  // Other sessions wait for the next list read. Offline, the list read after the reconnect scans the session.
  private retryScan(id: string) {
    const watched = () => this.shownSessions.has(id) || this.activeSessions.has(id);
    if (this.disposed || this.scanRetryTimers.has(id)) return;
    if (!watched()) {
      this.scanFailures.delete(id);
      return;
    }
    const failures = (this.scanFailures.get(id) || 0) + 1;
    if (failures > SCAN_RETRIES) {
      this.scanFailures.delete(id);
      return;
    }
    this.scanFailures.set(id, failures);
    this.scanRetryTimers.set(id, window.setTimeout(() => {
      this.scanRetryTimers.delete(id);
      if (this.disposed || this.snapshot.offline || !this.sessions.has(id) || !watched() || !this.attentionPending(id)) {
        this.scanFailures.delete(id);
        return;
      }
      void this.scanInBackground(id);
    }, Math.min(SYNC_RETRY_MAX, SYNC_RETRY_MIN * 2 ** (failures - 1))));
  }
  // A removed session keeps no retry state.
  private forgetScanRetry(id: string) {
    window.clearTimeout(this.scanRetryTimers.get(id));
    this.scanRetryTimers.delete(id);
    this.scanFailures.delete(id);
  }
  // The list read skips the scan of an older session. The open of its chat scans the new rows.
  private async scanOnOpen(id: string) {
    // Before the first list read, that read scans the open chat.
    if (this.serverRead && this.sessions.has(id) && this.attentionPending(id)) await this.scanInBackground(id);
  }
  private async fetchAttention(id: string) {
    const source = this.getSession(id);
    const previous = this.sessionAttention(id);
    const boundary = previous.inspectedSeq;
    let head = source.wire.seq || 0;
    const needAssistant = head > previous.readSeq;
    const receipts = sendsMessageReceipts(source.metadata);
    let foundUser = false, foundAssistant = false, checked = '', receiptWait = false;
    let cursor = 2147483647;
    // The first page needs only the new messages and the boundary message.
    let limit = boundary >= 0 ? Math.min(100, Math.max(2, head - boundary + 1)) : FIRST_SCAN_ROWS;
    // A subagent stop can be on an older page than the main rows after it, which the mapper tags with the subagent id.
    // So the scan keeps every page and classifies the rows only with the bounds of all the pages it read.
    // A receipt can come before its message. Look up the ref in every page.
    const rows = new Map<string, MessageRecord>();
    const sent = (ref: string) => rows.get(ref) || this.messages.get(id)?.get(ref);
    let oldest = Infinity, lost = -1, reachedBoundary = false, hasMore = true;
    // The rows that this scan read, with the range of the last scan when the two meet. A row that did not decrypt ends it.
    const read = (): BoundsRange => {
      const last = this.subagentReads.get(id);
      const from = !hasMore ? 0 : !reachedBoundary ? oldest
        : Math.min(oldest, last && last.to >= boundary && last.from <= boundary + 1 ? last.from : boundary + 1);
      return { from: Math.max(from, lost + 1), to: head };
    };
    while (!this.disposed && this.sessions.has(id)) {
      const result = await this.request(`/v3/sessions/${encodeURIComponent(id)}/messages?before_seq=${cursor}&limit=${limit}`);
      limit = 100;
      if (!Array.isArray(result.messages)) throw new Error('Could not read session activity.');
      let next = cursor;
      const page: MessageRecord[] = [];
      for (const wire of result.messages) {
        if (!Number.isSafeInteger(wire.seq) || wire.seq < 0) continue;
        next = Math.min(next, wire.seq);
        head = Math.max(head, wire.seq);
        if (wire.seq <= boundary) reachedBoundary = true;
        oldest = Math.min(oldest, wire.seq);
        const row = await this.decryptMessage(source, wire).catch(() => undefined);
        if (this.disposed || !this.sessions.has(id)) return;
        if (row) { page.push(row); rows.set(row.id, row); } else lost = Math.max(lost, wire.seq);
      }
      hasMore = !!result.hasMore;
      const marks = trustedSubagentMarks(this.boundsFor(id, rows.values()), this.boundsFrom(id, read()));
      // A new bound or a lower read range can move rows between the threads. A receipt without its message counts as
      // a user turn until the page with its message. In both cases, check every row again.
      const key = `${boundCount(marks)}:${marks.size}`, changed = key !== checked || receiptWait;
      if (changed) { foundUser = foundAssistant = false; checked = key; }
      for (const row of changed ? rows.values() : page) {
        foundUser ||= userTurn(row, receipts, sent, marks);
        foundAssistant ||= attentionMessage(row, marks) === 'assistant';
      }
      const unresolved = [...rows.values()].some(row => {
        const raw=record(row.raw), content=record(raw.content), envelope=raw.role==='session'?(content.type==='session'?record(content.data):content):content.type==='session'?record(content.data):{};
        return typeof envelope.subagent==='string' && !marks.has(envelope.subagent);
      });
      // An accepted receipt is a user turn only when its message is one. A hidden recap request is not,
      // so read older pages until the scan has the message of each accepted receipt.
      receiptWait = [...rows.values()].some((row) => {
        const receipt = messageReceipt(row.raw);
        return !!receipt && receipt.reason === undefined && !sent(receipt.ref);
      });
      if (!hasMore || (!unresolved && !receiptWait && (reachedBoundary || (foundUser && (foundAssistant || !needAssistant))))) break;
      if (next >= cursor) throw new Error('The session activity cursor did not advance.');
      cursor = next;
    }
    if (this.disposed || !this.sessions.has(id)) return;
    const range = read();
    this.subagentReads.set(id, range);
    const marks = trustedSubagentMarks(this.boundsFor(id, rows.values()), this.boundsFrom(id, range));
    let state = this.sessionAttention(id);
    for (const row of rows.values()) state = receiveAttention(state, row, marks, receipts, sent);
    this.attention.set(id, { ...state, inspectedSeq: Math.max(state.inspectedSeq, head) });
    this.saveAttention(id);
    this.scheduleCache(id);
    this.publish(id);
  }
  /**
   * The recap section of the last message that the agent got from Rayno, without a network request.
   * It reads the loaded history first, then the result of `findSentModes` in this page.
   */
  private lastSentRecap(id: string): { recapPrompt: string; sentAt: number } | undefined {
    const rejected = new Set<string>();
    for (const row of [...(this.messages.get(id)?.values() || [])].sort((a, b) => b.seq - a.seq)) {
      const receipt = messageReceipt(row.raw);
      if (receipt?.reason !== undefined) rejected.add(receipt.ref);
      const prompt = row.raw.role === 'user' && !rejected.has(row.id) ? record(row.raw.meta).appendSystemPrompt : undefined;
      if (prompt === undefined) continue;
      // Another client's prompt has no Rayno recap section. The session restarts on this send anyway.
      const recapPrompt = recapSectionOf(prompt);
      return recapPrompt ? { recapPrompt, sentAt: row.createdAt } : undefined;
    }
    return this.sentRecaps.get(id);
  }
  /**
   * Find the modes of the last user message that carries them.
   * Long turns push that message out of the first history page, so read older pages
   * until the message or the result that this device saved before.
   */
  findSentModes(id: string): Promise<SentModes | undefined> {
    const existing = this.sentModeRequests.get(id);
    if (existing) return existing;
    const request = this.fetchSentModes(id).finally(() => this.sentModeRequests.delete(id));
    this.sentModeRequests.set(id, request);
    return request;
  }
  private async fetchSentModes(id: string): Promise<SentModes | undefined> {
    const source = this.getSession(id);
    const key = 'sentModes.' + id;
    let saved: (SentModes & { seq: number }) | undefined;
    try {
      const value = JSON.parse(this.readLocal(key) || 'null');
      if (Number.isSafeInteger(value?.seq)) saved = value;
    } catch { /* Read the history again. */ }
    // A rejected receipt has a higher seq than its message, so the newest-first scan sees it first.
    const rejected = new Set<string>();
    const find = (rows: MessageRecord[]) => {
      for (const row of [...rows].sort((a, b) => b.seq - a.seq)) {
        if (saved && row.seq <= saved.seq) return undefined;
        const receipt = messageReceipt(row.raw);
        if (receipt?.reason !== undefined) rejected.add(receipt.ref);
        const message = normalizeMessage(row);
        if (message?.role === 'user' && message.settings && !rejected.has(row.id)) {
          const recapPrompt = recapSectionOf(record(row.raw.meta).appendSystemPrompt);
          return { ...message.settings, sentAt: row.createdAt, seq: row.seq, ...(recapPrompt ? { recapPrompt } : {}) };
        }
      }
      return undefined;
    };
    const stored = [...(this.messages.get(id)?.values() || [])];
    let found = find(stored);
    let cursor = stored.length ? Math.min(...stored.map((row) => row.seq)) : 2147483647;
    // Stop after 1000 messages. The composer then falls back to the reported modes.
    for (let page = 0; !found && page < 10 && !(saved && cursor <= saved.seq + 1); page++) {
      const result = await this.request(`/v3/sessions/${encodeURIComponent(id)}/messages?before_seq=${cursor}&limit=100`);
      if (!Array.isArray(result.messages)) throw new Error('Could not read the message history.');
      const rows: MessageRecord[] = [];
      let next = cursor;
      for (const wire of result.messages) {
        if (!Number.isSafeInteger(wire.seq) || wire.seq < 0 || wire.seq >= cursor) continue;
        next = Math.min(next, wire.seq);
        const row = await this.decryptMessage(source, wire).catch(() => undefined);
        if (this.disposed) return undefined;
        if (row) rows.push(row);
      }
      found = find(rows);
      if (!result.hasMore || next >= cursor) break;
      cursor = next;
    }
    if (!found) return saved;
    const { recapPrompt, ...modes } = found;
    if (recapPrompt) this.sentRecaps.set(id, { recapPrompt, sentAt: found.sentAt });
    // Browser storage is not encrypted. The recap section can hold a voice that the user wrote.
    try { this.writeLocal(key, JSON.stringify(modes)); } catch { /* Read the history again next time. */ }
    return found;
  }
  private async decryptMessage(source: SessionRecord, wire: Json): Promise<MessageRecord> {
    const raw = wire.content?.t === 'encrypted'
      ? await this.encryption.decrypt<Json>(wire.content.c, source.key) : {};
    return { id: wire.id, seq: wire.seq, localId: wire.localId, createdAt: wire.createdAt, raw };
  }
  // `onPage` gets each page in order, with `more` true when a next page follows.
  private async fetchSessions(changedSince: number, onPage: (rows: Json[], more: boolean) => Promise<void>) {
    let cursor = '';
    const seen = new Set<string>();
    while (true) {
      const result = await this.request(
        `/v2/sessions?limit=200${changedSince ? `&changedSince=${changedSince}` : ''}${cursor ? `&cursor=${encodeURIComponent(cursor)}` : ''}`,
      );
      if (!Array.isArray(result.sessions))
        throw new Error('The Happy server returned an invalid session list.');
      const more = !!result.hasNext;
      if (more && (typeof result.nextCursor !== 'string' || seen.has(result.nextCursor)))
        throw new Error('The session cursor did not advance. Refresh to try again.');
      await onPage(result.sessions, more);
      if (!more) return;
      cursor = result.nextCursor;
      seen.add(cursor);
    }
  }
  private async upsertSession(wire: Json, presenceRevision: number) {
    if (this.deletedSessions.has(wire.id)) return;
    const previous = this.sessions.get(wire.id);
    const key = previous?.key ?? (await this.encryption.unwrapKey(wire.dataEncryptionKey));
    const metadata =
      previous && previous.wire.metadataVersion >= wire.metadataVersion
        ? previous.metadata
        : await this.encryption.decrypt<Json>(wire.metadata, key);
    const agentState =
      previous && previous.wire.agentStateVersion >= wire.agentStateVersion
        ? previous.agentState
        : wire.agentState
          ? await this.encryption.decrypt<Json>(wire.agentState, key)
          : {};
    this.assertAlive();
    if (this.deletedSessions.has(wire.id)) return;
    const newer = this.sessions.get(wire.id);
    const preservePresence = newer && (this.sessionPresence.get(wire.id) || 0) > presenceRevision;
    this.sessions.set(wire.id, {
      key,
      wire: {
        ...wire,
        ...(preservePresence ? { active: newer.wire.active, activeAt: newer.wire.activeAt } : {}),
        seq: Math.max(wire.seq || 0, newer?.wire.seq || 0),
        metadataVersion: Math.max(wire.metadataVersion, newer?.wire.metadataVersion ?? 0),
        agentStateVersion: Math.max(wire.agentStateVersion, newer?.wire.agentStateVersion ?? 0),
      },
      metadata:
        newer && newer.wire.metadataVersion > wire.metadataVersion ? newer.metadata : metadata,
      agentState:
        newer && newer.wire.agentStateVersion > wire.agentStateVersion
          ? newer.agentState
          : agentState,
      thinking: newer?.thinking,
    });
    this.sessionAttention(wire.id);
  }
  private async update(body: Json) {
    if (body.t === 'new-message') {
      if (!this.sessions.has(body.sid) && !this.deletedSessions.has(body.sid))
        await this.refresh(true).catch((error) => this.syncFailed(error));
      if (this.sessions.has(body.sid)) {
        await this.mergeMessages(body.sid, [body.message]);
        this.publish(body.sid);
        this.followSeq(body.sid, body.message?.seq);
      }
      return;
    }
    if (body.t === 'update-session' && this.sessions.has(body.id)) {
      const before = this.getSession(body.id);
      const wasControlled = before.agentState.controlledByUser;
      const values: Partial<Record<'metadata' | 'agentState', { version: number; value: Json }>> = {};
      for (const field of ['metadata', 'agentState'] as const)
        if (body[field]?.version > before.wire[`${field}Version`]) {
          // A damaged value keeps the last readable one. The next refresh reads the field again.
          const value = body[field].value
            ? await this.encryption.decrypt<Json>(body[field].value, before.key).catch(() => undefined)
            : {};
          if (value) values[field] = { version: body[field].version, value };
        }
      // A list read can replace the record during the decryption. Apply the newer fields to the record that is there now.
      const latest = this.sessions.get(body.id);
      if (!latest || this.disposed) return;
      const current: SessionRecord = { ...latest, wire: { ...latest.wire } };
      for (const field of ['metadata', 'agentState'] as const) {
        const value = values[field];
        if (value && value.version > current.wire[`${field}Version`]) {
          current[field] = value.value;
          current.wire[`${field}Version`] = value.version;
        }
      }
      if (typeof body.updatedAt === 'number') current.wire.updatedAt = body.updatedAt;
      if (Number.isSafeInteger(body.seq)) current.wire.seq = Math.max(current.wire.seq || 0, body.seq);
      this.sessions.set(body.id, current);
      this.publish(body.id);
      // Like Happy Web sync.ts, a control handoff reads the history again so the open chat has the messages of the other side.
      if (!isRig(current.metadata) && controlHandoff(wasControlled, current.agentState.controlledByUser) && this.activeSessions.has(body.id))
        void this.loadHistory(body.id, 'forward').catch(() => { /* The next reconnect fills the gap. */ });
      if ((current.wire.seq || 0) > this.sessionAttention(body.id).inspectedSeq) this.scheduleAttention(body.id);
      return;
    }
    // Like Happy Web sync.ts, a computer update changes the known record in place. Rayno does not read daemonState.
    if (body.t === 'update-machine' && this.machines.has(body.machineId)) {
      const id = body.machineId;
      // A damaged value keeps the last readable one. The next refresh reads the field again.
      const decrypted = body.metadata?.version > this.machines.get(id)!.wire.metadataVersion
        ? await this.encryption.decrypt<Json>(body.metadata.value, this.machines.get(id)!.key).catch(() => undefined)
        : undefined;
      // Apply only the changed fields to the newest record. A presence event can arrive during the decryption.
      const latest = this.machines.get(id);
      if (!latest || this.disposed) return;
      const patch: Json = {};
      if (decrypted && body.metadata.version > latest.wire.metadataVersion)
        Object.assign(patch, { metadata: body.metadata.value, metadataVersion: body.metadata.version });
      if (body.daemonState?.version > (latest.wire.daemonStateVersion ?? -1))
        Object.assign(patch, { daemonState: body.daemonState.value, daemonStateVersion: body.daemonState.version });
      if (!Object.keys(patch).length) return;
      this.machines.set(id, { ...latest, wire: { ...latest.wire, ...patch }, metadata: patch.metadata ? decrypted! : latest.metadata });
      this.publish(undefined, id);
      return;
    }
    if (['update-machine', 'new-machine', 'delete-machine'].includes(body.t)) {
      // A failed read here is a background failure. The backoff reads the list again.
      await this.refreshMachines().catch((error) => this.syncFailed(error));
      return;
    }
    if (body.t === 'delete-session') {
      this.deletedSessions.add(body.sid);
      this.sessions.delete(body.sid);
      this.messages.delete(body.sid);
      this.subagentBounds.delete(body.sid);
      this.subagentReads.delete(body.sid);
      this.forgetScanRetry(body.sid);
      if (this.sentTimes.has(body.sid)) this.saveSentTime(body.sid);
      this.publish();
      return;
    }
    if (
      ['new-session', 'update-session'].includes(body.t)
    )
      // A failed read here is a background failure. The backoff reads the list again.
      await this.refresh(true).catch((error) => this.syncFailed(error));
  }
  private ephemeral(event: Json) {
    if (this.disposed) return;
    if (event.type === 'activity') {
      const source = this.sessions.get(event.id);
      if (!source) return;
      this.sessionPresence.set(event.id, ++this.presenceRevision);
      source.wire.active = event.active;
      source.wire.activeAt = event.activeAt;
      source.thinking = !!event.thinking;
      this.publish(event.id, undefined, false);
    }
    if (event.type === 'machine-activity') {
      const source = this.machines.get(event.id);
      if (!source) return;
      this.machinePresence.set(event.id, ++this.presenceRevision);
      source.wire.active = event.active;
      this.publish(undefined, event.id, false);
    }
    // The CLI push route sends `done`, `permission`, and `question`. Read the messages so a missed update cannot hide a reply.
    // Agent-state requests still come from update-session: the CLI pushes `permission` before it writes the agent state.
    if (event.type === 'session-event' && typeof event.sessionId === 'string' && this.sessions.has(event.sessionId)
      && ['done', 'permission', 'question'].includes(event.kind))
      void this.inspectAttention(event.sessionId).catch(() => { /* Retain the last attention state until the next scan. */ });
  }
  /**
   * A message that does not decrypt keeps its id and seq with empty content, like Happy Web.
   * A history page throws only when nothing in the session decrypts.
   */
  private async mergeMessages(id: string, rows: Json[], history = false) {
    const session = this.getSession(id);
    let messages = this.messages.get(id);
    if (!messages) {
      messages = new Map();
      this.messages.set(id, messages);
    }
    const decrypted: MessageRecord[] = [];
    let readable = messages.size > 0, failure: unknown;
    for (const wire of rows) {
      if (messages.has(wire.id)) continue;
      let row: MessageRecord;
      try {
        row = await this.decryptMessage(session, wire);
        readable = true;
      } catch (error) {
        failure ??= error;
        row = { id: wire.id, seq: wire.seq, localId: wire.localId, createdAt: wire.createdAt, raw: {} };
      }
      this.assertAlive();
      if (!this.sessions.has(id)) return;
      decrypted.push(row);
    }
    if (history && failure && !readable) throw failure;
    const added = decrypted.filter((row) => !messages.has(row.id) && !!messages.set(row.id, row));
    // Every known bound counts here, so a row can count as subagent work too often, but never as main work too often.
    // The next attention scan (a session update, a `done` event, or a refresh) decides with the read range, and
    // attention keeps the highest seq that any classification found.
    const marks = this.boundsFor(id, added);
    // A list read can replace the record during the decryption. Raise the seq of the record that is there now.
    const latest = this.sessions.get(id);
    if (!latest) return;
    let deferred = false;
    for (const row of added) {
      latest.wire.seq = Math.max(latest.wire.seq || 0, row.seq);
      // An accepted receipt is a user turn only when its message is one, and the counters only go up. Without the
      // message here, leave the receipt to the attention scan, which reads older pages until it finds the message.
      const receipt = messageReceipt(row.raw);
      if (receipt && receipt.reason === undefined && !messages.has(receipt.ref)) {
        deferred = true;
        continue;
      }
      this.attention.set(id, receiveAttention(this.sessionAttention(id), row, marks, sendsMessageReceipts(latest.metadata),
        (ref) => messages.get(ref)));
    }
    this.saveAttention(id);
    this.scheduleCache(id);
    if (deferred && this.attentionPending(id)) this.scheduleAttention(id);
  }
  // The history cursor is the highest seq up to which this client has every message.
  // A realtime message right after it moves it on. A message after a gap reads the gap now for an open chat,
  // so the chat does not wait for a reconnect or a focus change.
  private followSeq(id: string, seq: unknown) {
    const cursor = this.historyCursors.get(id);
    if (cursor === undefined || !Number.isSafeInteger(seq) || !this.snapshot.histories[id]?.loaded) return;
    if (seq === cursor + 1) this.historyCursors.set(id, seq);
    else if ((seq as number) > cursor + 1 && this.activeSessions.has(id))
      void this.loadHistory(id, 'forward', true).catch(() => { /* The background sync reads it again. */ });
  }
  watchSession(id: string) {
    this.activeSessions.add(id);
    void this.loadHistory(id).catch(() => {});
    void this.scanOnOpen(id).catch(() => { /* The next open tries again. */ });
    return () => {
      this.activeSessions.delete(id);
    };
  }
  // A quiet read keeps a loaded chat free of the failure notice. The background sync reports and retries it.
  async loadHistory(
    id: string,
    direction: 'initial' | 'older' | 'forward' = 'initial',
    quiet = false,
  ): Promise<void> {
    const running = this.historyRequests.get(id);
    // A Retry on a visible failure shows its loading state at once, also while a background read runs.
    // Its read runs after the running read, even when that read fails, so the loading state always ends.
    const shown = this.snapshot.histories[id];
    const retry = !!running && !quiet && !!shown?.error;
    if (retry)
      this.patch({ histories: { ...this.snapshot.histories, [id]: { ...shown, loading: true, error: '', direction } } });
    if (running) {
      // Callers that come during a read share one later read. A failure of the running read reaches them, as before.
      const key = `${id}:${direction}`, queued = this.queuedHistory.get(key);
      if (queued && (queued.retry || !retry)) {
        queued.quiet &&= quiet;
        return queued.promise;
      }
      const entry = { quiet, retry, promise: Promise.resolve() };
      entry.promise = (retry ? running.catch(() => { /* The Retry reads again. */ }) : running)
        .finally(() => { if (this.queuedHistory.get(key) === entry) this.queuedHistory.delete(key); })
        .then(() => this.loadHistory(id, direction, entry.quiet));
      this.queuedHistory.set(key, entry);
      return entry.promise;
    }
    if (direction === 'initial' && this.snapshot.histories[id]?.loaded) direction = 'forward';
    const promise: Promise<void> = this.fetchHistory(id, direction, quiet).finally(() => {
      // A resume can replace a cancelled read before it settles.
      if (this.historyRequests.get(id) === promise) this.historyRequests.delete(id);
    });
    this.historyRequests.set(id, promise);
    return promise;
  }
  private async fetchHistory(id: string, direction: 'initial' | 'older' | 'forward', quiet: boolean) {
    await this.restoreHistory(id);
    if (this.snapshot.offline || this.disposed) return;
    if (direction === 'initial' && this.snapshot.histories[id]?.loaded) direction = 'forward';
    const previous = this.snapshot.histories[id] || {
      loading: false,
      error: '',
      hasMore: false,
      loaded: false,
    };
    const history = (value: Partial<History>) =>
      this.patch({
        histories: {
          ...this.snapshot.histories,
          [id]: { ...this.snapshot.histories[id], ...previous, ...value, direction },
        },
      });
    // A quiet read of a loaded chat, or of a chat that shows a failure, does not change its visible state.
    // The workspace sync status shows it, and a failure notice with its Retry button stays on screen.
    // Its success still clears a failed first load or a failed update.
    const silent = quiet && (previous.loaded || !!previous.error);
    const settled = (value: Partial<History>) => {
      if (!silent || (previous.error && previous.direction !== 'older')) history(value);
    };
    if (!silent) history({ loading: true, error: '', direction });
    try {
      const stored = [...(this.messages.get(id)?.values() || [])];
      let cursor =
        direction === 'forward' && stored.length
          ? (this.historyCursors.get(id) ?? 0)
          : direction === 'older' && stored.length
            ? Math.min(...stored.map((row) => row.seq))
            : 2147483647;
      const forward = direction === 'forward' && stored.length > 0;
      while (true) {
        const result = await this.request(
          `/v3/sessions/${encodeURIComponent(id)}/messages?${forward ? 'after_seq' : 'before_seq'}=${cursor}&limit=100`,
        );
        if (!Array.isArray(result.messages)) throw new Error('Could not read the message history.');
        await this.mergeMessages(id, result.messages, true);
        if (direction !== 'older')
          this.historyCursors.set(
            id,
            Math.max(
              cursor === 2147483647 ? 0 : cursor,
              ...result.messages.map((row: Json) => row.seq),
            ),
          );
        this.publish(id);
        if (!forward) {
          settled({ loading: false, loaded: true, hasMore: !!result.hasMore, error: '' });
          break;
        }
        const next = Math.max(cursor, ...result.messages.map((row: Json) => row.seq));
        if (!result.hasMore) {
          settled({ loading: false, loaded: true, error: '' });
          break;
        }
        if (next <= cursor) throw new Error('The message cursor did not advance.');
        cursor = next;
      }
      this.scheduleCache(id);
      await this.flushCache();
    } catch (error) {
      // A resume cancelled this read. A newer read owns the state; without one, only stop the loading state.
      if (error instanceof StaleRequestError) {
        if (!silent && !this.historyRequests.has(id)) history({ loading: false });
        throw error;
      }
      if (!silent) history({ loading: false, error: this.snapshot.offline ? '' : messageError(error) });
      if (this.snapshot.offline) return;
      throw error;
    }
  }
  private async ack(event: string, payload: Json): Promise<Json> {
    this.assertAlive();
    const socket = this.socket;
    if (!socket?.connected)
      throw new Error('The realtime connection is offline. Reconnect before this action.');
    try {
      return await socket.timeout(50000).emitWithAck(event, payload);
    } catch {
      throw new Error(
        'The computer did not confirm this action. Check its status before retrying.',
      );
    }
  }
  async rpc(id: string, method: string, params: unknown, machine = false): Promise<Json> {
    const source = machine ? this.machines.get(id) : this.sessions.get(id);
    if (!source) throw new Error('The computer or session is not available.');
    const encrypted = await this.encryption.encrypt(params, source.key);
    const result = await this.ack('rpc-call', { method: `${id}:${method}`, params: encrypted });
    this.assertAlive();
    if (!result.ok) throw new Error(result.error || 'The agent refused this request.');
    const response = await this.encryption.decrypt<Json | null>(result.result, source.key, {
      allowEmpty: voidRpcMethods.has(method),
    });
    if (typeof response?.error === 'string') throw new Error(response.error);
    if (!this.rpcSinceConnect) {
      this.rpcSinceConnect = true;
      markRecovery('first-rpc-ok');
    }
    return response ?? {};
  }
  async mutateMetadata(id: string, change: (metadata: Json) => Json) {
    const source = this.getSession(id);
    let metadata = source.metadata;
    let version = source.wire.metadataVersion;
    for (let attempt = 0; attempt < 3; attempt++) {
      const next = change({ ...metadata });
      const result = await this.ack('update-metadata', {
        sid: id,
        metadata: await this.encryption.encrypt(next, source.key),
        expectedVersion: version,
      });
      this.assertAlive();
      if (result.result === 'success') {
        const current = this.getSession(id);
        if ((result.version ?? version + 1) >= current.wire.metadataVersion) {
          current.metadata = next;
          current.wire.metadataVersion = result.version ?? version + 1;
        }
        this.publish(id);
        return;
      }
      if (
        result.result !== 'version-mismatch' ||
        typeof result.metadata !== 'string' ||
        typeof result.version !== 'number'
      )
        throw new Error('Happy refused the metadata change.');
      metadata = await this.encryption.decrypt<Json>(result.metadata, source.key);
      version = result.version;
    }
    throw new Error('The session changed at the same time. Try this action again.');
  }
  async queryUsage(period: UsagePeriod, sessionId?: string) {
    if (this.snapshot.offline) throw new Error('Reconnect to read the usage report.');
    const response = await this.request('/v1/usage/query', { method: 'POST', body: JSON.stringify(usageQuery(period, sessionId)) });
    return parseUsageReport(response.usage);
  }
  async renameMachine(id: string, name: string) {
    if (!name.trim()) throw new Error('Enter a computer name.');
    const source = this.machines.get(id);
    if (!source) throw new Error('The computer is not available.');
    let metadata = source.metadata, version = source.wire.metadataVersion;
    for (let attempt = 0; attempt < 3; attempt++) {
      const next = { ...metadata, displayName: name.trim() };
      const result = await this.ack('machine-update-metadata', { machineId: id,
        metadata: await this.encryption.encrypt(next, source.key), expectedVersion: version });
      if (result.result === 'success') {
        const current = this.machines.get(id);
        if (current && (result.version ?? version + 1) >= current.wire.metadataVersion) {
          current.metadata = next; current.wire.metadataVersion = result.version ?? version + 1;
          current.wire.metadata = await this.encryption.encrypt(next, current.key);
        }
        this.publish(undefined, id); return;
      }
      if (result.result !== 'version-mismatch' || typeof result.metadata !== 'string' || typeof result.version !== 'number')
        throw new Error(result.message || 'Happy refused the computer name.');
      metadata = await this.encryption.decrypt<Json>(result.metadata, source.key); version = result.version;
    }
    throw new Error('The computer changed at the same time. Try again.');
  }
  async deleteMachine(id: string) {
    await this.request(`/v1/machines/${encodeURIComponent(id)}`, { method: 'DELETE' });
    this.machines.delete(id); this.patch({ usage: this.snapshot.usage.filter(reading => reading.machineId !== id) });
    this.publish();
  }
  async stopDaemon(id: string) {
    if (!this.machines.get(id)?.wire.active) throw new Error('This computer is offline.');
    const result = await this.rpc(id, 'stop-daemon', {}, true);
    if (result.success === false) throw new Error(result.message || 'The daemon did not stop.');
    const source = this.machines.get(id);
    if (source) { source.wire.active = false; this.publish(undefined, id); }
  }
  async renameSession(id: string, name: string) {
    await this.mutateMetadata(id, (metadata) => {
      if (name.trim()) metadata.name = name.trim();
      else delete metadata.name;
      return metadata;
    });
  }
  async archiveSession(id: string) {
    const source = this.getSession(id);
    // An ended side chat stays open in its parent, so only the lifecycle marker closes it.
    const sideChat = source.metadata.isSideChat === true;
    if (sideChat ? source.metadata.lifecycleState === 'archived' : isSessionArchived(source)) {
      // Happy Web has no bot restore, and the bot's agent owns its metadata.
      if (source.metadata.bot) throw new Error('Use the Happy app to restore this bot.');
      if (!isRig(source.metadata) && !source.wire.active)
        throw new Error('This CLI session has ended. Resume this session before you restore it.');
      await this.mutateMetadata(id, (metadata) => {
        delete metadata.lifecycleState;
        return metadata;
      });
      return;
    }
    if (source.metadata.bot) {
      // Happy Web archives a bot only through its agent. A server archive would end its one conversation.
      const result: Json = await this.rpc(id, 'killSession', {}).catch((error) => ({ success: false, message: messageError(error) }));
      if (result.success !== true)
        throw new Error(typeof result.message === 'string' && result.message ? result.message : 'Connect to the bot’s computer to archive it.');
      const current = this.sessions.get(id);
      if (current) current.wire.active = false;
      this.publish(id);
      return;
    }
    // Happy Web stops the agent first. The CLI kill handler writes the archived lifecycle itself.
    // The server archive is the fallback when the agent does not answer; it only ends the connection.
    const online = source.wire.active || this.machines.get(source.metadata.machineId)?.wire.active;
    const killed = online && await this.rpc(id, 'killSession', {}).then((result) => result.success === true, () => false);
    if (!killed) await this.request(`/v1/sessions/${encodeURIComponent(id)}/archive`, { method: 'POST' });
    const current = this.sessions.get(id);
    if (current) current.wire.active = false;
    this.publish(id);
    // An inactive Rig session stays in the live list without the marker, and an ended side chat stays open.
    // Happy Web hides a closed side chat only in memory (SessionView.tsx closedSideChatIds); the marker also keeps it closed after a reload.
    if (isRig(source.metadata) || sideChat) await this.mutateMetadata(id, (metadata) => ({ ...metadata, lifecycleState: 'archived' }));
  }
  async deleteSession(id: string) {
    const source = this.getSession(id);
    if (source.metadata.bot) throw new Error('Archive the bot instead of deleting its conversation.');
    // Happy Web stops a connected agent before the delete. A failed stop does not block the delete.
    if (source.wire.active) await this.rpc(id, 'killSession', {}).catch(() => undefined);
    await this.request(`/v1/sessions/${encodeURIComponent(id)}`, { method: 'DELETE' });
    this.deletedSessions.add(id);
    this.sessions.delete(id);
    this.messages.delete(id);
    this.subagentBounds.delete(id);
    this.subagentReads.delete(id);
    this.forgetScanRetry(id);
    this.saveSentTime(id);
    this.publish();
  }
  /**
   * Happy Web hooks/useWorktreeCleanup.ts: before an archive or a delete, offer to remove a Happy worktree
   * that has no uncommitted changes and no other connected session. Returns the path to offer, or ''.
   */
  async worktreeCleanup(id: string): Promise<string> {
    const { metadata } = this.getSession(id);
    const path = typeof metadata.path === 'string' ? metadata.path : '', machineId = metadata.machineId;
    // A side chat runs in its parent's folder, so it never offers the parent's worktree (SessionView.tsx closeSideChat).
    if (metadata.bot || metadata.isSideChat === true || !path.includes(WORKTREE_MARKER) || !this.machines.get(machineId)?.wire.active) return '';
    if ([...this.sessions.values()].some((other) => other.wire.id !== id && other.wire.active && other.metadata.path === path)) return '';
    // A failed check (not a repository or an offline computer) and uncommitted changes skip the offer.
    const status = await this.bash(machineId, 'git status --porcelain', path, true).catch(() => undefined);
    return status && typeof status.stdout === 'string' && !status.stdout.trim() ? path : '';
  }
  async removeWorktree(id: string, path: string) {
    const machineId = this.getSession(id).metadata.machineId, index = path.indexOf(WORKTREE_MARKER);
    if (index < 1) throw new Error('This folder is not a Happy worktree.');
    await this.bash(machineId, `git worktree remove ${shellQuote(path)} --force`, path.slice(0, index), true);
  }
  async stopSession(id: string) {
    await this.rpc(
      id,
      'abort',
      isRig(this.getSession(id).metadata)
        ? {}
        : {
            reason:
              'The user asked to stop. Stop the current operation and wait for the next instruction.',
          },
    );
  }
  // Happy Web sync/ops.ts sessionGoalAction. The CLI answers after the agent confirms the change.
  async goalAction(id: string, params: { action: GoalAction; objective?: string }) {
    await this.rpc(id, 'goal-action', params);
  }
  /**
   * Happy Web sync/ops.ts sessionSwitch. The CLI 'switch' handler ignores `to` and toggles the mode, so a
   * second request before the CLI reports remote mode can give control back to the terminal.
   */
  takeControl(id: string): Promise<void> {
    const pending = this.controlRequests.get(id);
    if (pending) return pending;
    const source = this.sessions.get(id);
    if (!source?.wire.active || !terminalControls(source.metadata, source.agentState))
      return Promise.reject(new Error('The terminal does not control this session.'));
    const version = source.wire.agentStateVersion;
    const sent = this.controlSent.get(id);
    if (sent && sent.version === version && Date.now() - sent.at < 15000) return Promise.resolve();
    const request = this.rpc(id, 'switch', { to: 'remote' })
      .then(() => { this.controlSent.set(id, { version, at: Date.now() }); })
      .finally(() => this.controlRequests.delete(id));
    this.controlRequests.set(id, request);
    return request;
  }
  async killSession(id: string) {
    const result = await this.rpc(id, 'killSession', {});
    if (!result.success) throw new Error(result.message || 'The agent did not stop.');
    await this.refresh();
  }
  sendMessage(id: string, content: string, attachments: Attachment[] = [], options: SendSettings = {}) {
    return this.send(id, content, attachments, options);
  }
  /** Ask the agent to recap its previous reply. The chat hides this message. */
  sendRecapRequest(id: string, options: SendSettings = {}) {
    return this.send(id, RECAP_REQUEST, [], options, { raynoRecap: true, displayText: 'Recap' });
  }
  private async send(
    id: string,
    content: string,
    attachments: Attachment[],
    { recapMode, recapStyle, recapChangedAt, ...options }: SendSettings,
    extraMeta: Json = {},
  ) {
    if (this.snapshot.offline) throw new Error('Reconnect before you send this message. Your draft stays on this device.');
    validateAttachments(attachments);
    if (!content.trim() && !attachments.length) return;
    if (this.sending.has(id)) throw new Error('This message is already in progress.');
    const source = this.getSession(id);
    if (!source.wire.active || source.metadata.lifecycleState === 'archived')
      throw new Error('Resume this session before you send a message.');
    this.sending.add(id);
    try {
      const metadata = source.metadata;
      if (options.model !== undefined && !isConcreteModel(options.model))
        throw new Error('Choose a specific model before you send.');
      if (options.permissionMode && options.permissionMode !== currentPermission(metadata)) {
        if (!canSelectPermission(metadata)) throw new Error('This session locks permission mode selection.');
        if (!permissionOptions(metadata).some((choice) => choice.value === options.permissionMode && !choice.disabled))
          throw new Error('This permission mode is no longer available. Choose a current mode before you send.');
      }
      const model = options.model || currentModel(metadata);
      const choices = modelOptions(metadata);
      if (options.model && model !== currentModel(metadata) && !canSelectModel(metadata))
        throw new Error('This session locks model selection.');
      if (isRig(metadata) && options.model && !choices.some((choice) => choice.value === model && !choice.disabled))
        throw new Error('This model is no longer available. Choose a current model before you send.');
      const levels = effortOptions(metadata, model);
      if (options.effort && !levels.includes(options.effort))
        throw new Error('This model does not support the selected effort. Choose another effort before you send.');
      const pendingSend = this.snapshot.sessions.find((session) => session.id === id)?.messages
        .some((message) => message.delivery?.status === 'pending') === true;
      const meta = {
        ...messageMeta(metadata, options, recapMode, recapStyle, sessionRecapSection(this.lastSentRecap(id), recapChangedAt)),
        ...deliveryMeta(metadata, source.agentState, !!(source.thinking ?? source.agentState.thinking), pendingSend),
        ...extraMeta,
      };
      if (options.model && model !== currentModel(metadata) && !levels.length) {
        if (isRig(metadata)) delete meta.effort;
        else meta.effort = null;
      }
      if (isRig(metadata) && options.effort === null) {
        const effort = defaultEffort(metadata, model) || levels[0];
        if (effort) meta.effort = effort;
        else delete meta.effort;
      }
      if (attachments.length && isRig(metadata)) throw new Error('Attachments are available for Claude, Codex, and Antigravity sessions.');
      // An older Happy CLI gives only images to the agent. It drops other files and reports no error.
      if (attachments.some(file => !inlineImage(file)) && metadata.capabilities?.fileAttachments !== true)
        throw new Error('The Happy CLI of this session sends only images to the agent. Remove the other files, or update Happy CLI and start a new session.');
      // Read at most 4 files at the same time: 20 files of 10 MB would otherwise be in memory together.
      const imageHashes = await mapLimit(attachments, ATTACHMENT_CONCURRENCY,
        async file => base64(new Uint8Array(await crypto.subtle.digest('SHA-256', await file.file!.arrayBuffer())), true));
      const raw = { role: 'user', content: { type: 'text', text: content.trim() }, meta };
      const fingerprint = base64(
        new Uint8Array(
          await crypto.subtle.digest(
            'SHA-256',
            new TextEncoder().encode(JSON.stringify({ text: content.trim(), options, ...(attachments.length ? { imageHashes } : {}) })),
          ),
        ),
        true,
      );
      const key = this.storageKey + 'outbox.' + id;
      let packet: Outbox | null = null;
      try {
        packet = JSON.parse(sessionStorage.getItem(key) || 'null');
      } catch {
        /* A damaged packet must not be replayed. */
      }
      // Drop an unconfirmed recap request when a different send comes next. A lost recap is safe to ask again.
      if (packet?.recap && packet.fingerprint !== fingerprint) {
        sessionStorage.removeItem(key);
        packet = null;
      }
      // The server can commit a send whose acknowledgement is lost. Its history then has the local IDs, so the packet is done.
      // A retry of the same draft needs no check: the server keeps one message for each local ID.
      // A failed history check keeps the packet.
      if (packet && packet.fingerprint !== fingerprint && await this.delivered(id, packet).catch(() => false)) {
        sessionStorage.removeItem(key);
        packet = null;
      }
      if (packet && packet.fingerprint !== fingerprint)
        throw new Error(
          'A previous send has no confirmation. Retry the original draft and model/effort/permission choices, or check the message in the Happy app.',
        );
      if (!packet) {
        // Upload at most 4 files at the same time. The files keep the order of the attachments.
        const files = await mapLimit(attachments, ATTACHMENT_CONCURRENCY, async (attachment) => {
          const ref = await this.uploadAttachment(id, attachment);
          const rawFile = { role: 'session', content: { type: 'session', data: {
            id: crypto.randomUUID(), time: Date.now(), role: 'user', ev: {
              t: 'file', ref, name: attachment.name, size: attachment.size, ...(attachment.type ? { mimeType: attachment.type } : {}),
            },
          } } };
          return { localId: crypto.randomUUID(), content: await this.encryption.encrypt(rawFile, source.key) };
        });
        packet = {
          fingerprint,
          localId: crypto.randomUUID(),
          content: await this.encryption.encrypt(raw, source.key), files,
          ...(extraMeta.raynoRecap === true ? { recap: true as const } : {}),
        };
        sessionStorage.setItem(key, JSON.stringify(packet));
      }
      const packets = [...(packet.files || []), { localId: packet.localId, content: packet.content }];
      const result = await this.request(`/v3/sessions/${encodeURIComponent(id)}/messages`, {
        method: 'POST', body: JSON.stringify({ messages: packets }),
      });
      if (
        !Array.isArray(result.messages) ||
        !packets.every(item => result.messages.some((row: Json) => row.localId === item.localId))
      )
        throw new Error('Happy did not confirm the message. Retry this same draft.');
      sessionStorage.removeItem(key);
      this.saveSentTime(id, Date.now());
      const rows = result.messages.map((wire: Json) => ({
        ...wire,
        content: { t: 'encrypted', c: packets.find(item => item.localId === wire.localId)!.content },
      }));
      await this.mergeMessages(id, rows);
      this.publish(id);
    } finally {
      this.sending.delete(id);
    }
  }
  /** True when the server stored every local ID of the packet. Long agent turns can push it out of the loaded pages. */
  private async delivered(id: string, packet: Outbox) {
    const missing = new Set([...(packet.files || []), packet].map(item => item.localId));
    const stored = [...(this.messages.get(id)?.values() || [])];
    for (const row of stored) if (row.localId) missing.delete(row.localId);
    let cursor = stored.length ? Math.min(...stored.map(row => row.seq)) : 2147483647;
    // Stop after 1000 older messages. The send then keeps the packet and asks for the original draft.
    for (let page = 0; missing.size && page < 10; page++) {
      const result = await this.request(`/v3/sessions/${encodeURIComponent(id)}/messages?before_seq=${cursor}&limit=100`);
      if (!Array.isArray(result.messages)) throw new Error('Could not read the message history.');
      let next = cursor;
      for (const wire of result.messages) {
        if (!Number.isSafeInteger(wire.seq) || wire.seq < 0 || wire.seq >= cursor) continue;
        next = Math.min(next, wire.seq);
        if (typeof wire.localId === 'string') missing.delete(wire.localId);
      }
      if (!result.hasMore || next >= cursor) break;
      cursor = next;
    }
    return !missing.size;
  }
  // `read` consumes the body inside the deadline. The default reads nothing.
  // `bytes` is the size of the upload body. A download gets its size from the response headers.
  private async transfer<T = void>(value: string, init: RequestInit, read?: (response: Response) => Promise<T>, bytes = 0): Promise<T> {
    const url = transferUrl(value, this.credentials.server);
    const controller = new AbortController();
    this.controllers.set(controller, false);
    let timer = 0;
    const wait = (size: number) => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => controller.abort(REQUEST_TIMEOUT), transferDeadline(size));
    };
    wait(bytes);
    try {
      const headers = new Headers(init.headers);
      if (url.origin === new URL(this.credentials.server).origin) headers.set('Authorization', `Bearer ${this.credentials.token}`);
      const response = await fetch(url, { ...init, headers, signal: controller.signal, credentials: 'omit', redirect: 'error' });
      this.assertAlive();
      if (!response.ok) throw new Error(`File transfer failed (${response.status}). Retry with your files still attached.`);
      // The body of a download starts a new deadline for its size.
      // A stated size above the file limit does not extend the deadline.
      if (read) wait(Math.min(Number(response.headers.get('Content-Length')) || 0, MAX_ATTACHMENT_BYTES + 40));
      const body = read ? await read(response) : undefined as T;
      this.assertAlive();
      return body;
    } catch (error) {
      if (controller.signal.aborted) throw abortError(controller.signal, 'The file transfer did not finish in time. Check the connection and retry.');
      throw error;
    } finally { window.clearTimeout(timer); this.controllers.delete(controller); }
  }
  private async uploadAttachment(id: string, attachment: Attachment) {
    const encrypted = await this.encryption.encryptBlob(new Uint8Array(await attachment.file!.arrayBuffer()), this.getSession(id).key);
    const upload = await this.request(`/v1/sessions/${encodeURIComponent(id)}/attachments/request-upload`, {
      // The server stores an opaque blob. The real name goes only in the encrypted file event.
      method: 'POST', body: JSON.stringify({ filename: 'attachment', size: encrypted.length }),
    });
    if (typeof upload.ref !== 'string' || typeof upload.uploadUrl !== 'string') throw new Error('The file server returned an invalid upload request.');
    if (upload.method === 'POST') {
      const form = new FormData();
      for (const [name, value] of Object.entries(record(upload.formFields))) {
        if (typeof value !== 'string') throw new Error('The file upload policy is invalid.');
        form.append(name, value);
      }
      form.append('file', new Blob([encrypted as BlobPart], { type: 'application/octet-stream' }), 'blob');
      await this.transfer(upload.uploadUrl, { method: 'POST', body: form }, undefined, encrypted.length);
    } else if (!upload.method || upload.method === 'PUT') {
      await this.transfer(upload.uploadUrl, { method: 'PUT', headers: { 'Content-Type': 'application/octet-stream' }, body: encrypted as BodyInit },
        undefined, encrypted.length);
    } else throw new Error('This file upload method is not supported.');
    return upload.ref as string;
  }
  async loadImage(id: string, ref: string): Promise<Blob> {
    const source = this.getSession(id);
    const cached = await this.cache.image(id, ref);
    this.assertAlive();
    if (cached) {
      try {
        const bytes = await this.encryption.decryptBlob(unbase64(cached), source.key);
        this.assertAlive();
        return new Blob([bytes as BlobPart], { type: imageMime(bytes) });
      } catch { /* A damaged cached image can be fetched again while online. */ }
    }
    if (this.snapshot.offline) throw new Error('This image is not saved on this device. Open it once while online.');
    const encrypted = await this.downloadAttachment(id, ref);
    const bytes = await this.encryption.decryptBlob(encrypted, source.key);
    const type = imageMime(bytes);
    this.assertAlive();
    this.cacheWrite = this.cacheWrite.then(async () => {
      if (!this.disposed && !this.cacheDisabled) await this.cache.saveImage(id, ref, encrypted);
    });
    await this.cacheWrite;
    this.assertAlive();
    return new Blob([bytes as BlobPart], { type });
  }
  /**
   * Load a file that is not an inline image: a document, audio, or video.
   * These files can be 10 MB each, so the offline image cache does not keep them.
   */
  async loadFile(id: string, ref: string, type: string): Promise<Blob> {
    const source = this.getSession(id);
    if (this.snapshot.offline) throw new Error('Connect to open this file. Files other than images are not saved on this device.');
    const bytes = await this.encryption.decryptBlob(await this.downloadAttachment(id, ref), source.key);
    this.assertAlive();
    return new Blob([bytes as BlobPart], { type: safeBlobType(type) });
  }
  private async downloadAttachment(id: string, ref: string) {
    const result = await this.request(`/v1/sessions/${encodeURIComponent(id)}/attachments/request-download`, {
      method: 'POST', body: JSON.stringify({ ref }),
    });
    if (typeof result.downloadUrl !== 'string') throw new Error('The file server returned an invalid download request.');
    return this.transfer(result.downloadUrl, {}, async (response) => new Uint8Array(await response.arrayBuffer()));
  }
  async loadVisualization(id: string, messageId: string, source: string): Promise<ScatterChart[]> {
    const session = this.getSession(id);
    const ref = JSON.stringify(['visualization', messageId, source]);
    const cached = await this.cache.visualization(id, ref);
    this.assertAlive();
    if (cached) return cached;
    if (this.snapshot.offline || this.snapshot.connection !== 'connected')
      throw new Error('Connect to load this visualization from the computer.');
    if (!session.wire.active || isSessionArchived(session))
      throw new Error('Resume this session to load its visualization.');
    const { readWorkspaceVisualization } = await import('./visualizations');
    const charts = await readWorkspaceVisualization(source, session.metadata.path || '', (method, params) => this.rpc(id, method, params));
    this.assertAlive();
    this.cacheWrite = this.cacheWrite.then(async () => {
      if (!this.disposed && !this.cacheDisabled) await this.cache.saveVisualization(id, ref, charts);
    });
    await this.cacheWrite;
    this.assertAlive();
    return charts;
  }

  importLocalImage(id: string, messageId: string, source: string): Promise<Attachment> {
    const key = JSON.stringify([id, messageId, source]);
    const pending = this.localImageImports.get(key);
    if (pending) return pending;
    const request = this.convertLocalImage(id, messageId, source, key)
      .finally(() => this.localImageImports.delete(key));
    this.localImageImports.set(key, request);
    return request;
  }
  private async convertLocalImage(id: string, messageId: string, source: string, key: string): Promise<Attachment> {
    const session = this.getSession(id);
    const saved = savedLocalImage(session.metadata, messageId, source);
    if (saved) return saved;
    if (this.snapshot.offline) throw new Error('Connect to load this image from the computer.');
    if (!session.wire.active || session.metadata.lifecycleState === 'archived')
      throw new Error('Resume this session to load an image from its computer.');
    const workspace = session.metadata.path;
    const path = localImagePath(source, workspace, this.machines.get(session.metadata.machineId)?.metadata.homeDir);
    let attachment = this.uploadedLocalImages.get(key);
    if (!attachment) {
      const slash = path.lastIndexOf('/'), name = path.slice(slash + 1);
      const listing = await this.rpc(id, 'listDirectory', { path: path.slice(0, slash) || '/' });
      const entry = Array.isArray(listing.entries) && listing.entries.find((entry: Json) => entry.name === name);
      if (!listing.success || !entry || entry.type !== 'file') throw new Error('The computer cannot find this image file.');
      if (!Number.isSafeInteger(entry.size) || entry.size <= 0 || entry.size > MAX_LOCAL_IMAGE_BYTES)
        throw new Error('Local image previews support files up to 4 MB.');
      const result = await this.rpc(id, 'readFile', { path });
      if (!result.success || typeof result.content !== 'string') throw new Error('The computer cannot read this image file.');
      if (result.content.length > Math.ceil(MAX_LOCAL_IMAGE_BYTES / 3) * 4)
        throw new Error('Local image previews support files up to 4 MB.');
      const bytes = unbase64(result.content);
      if (!bytes.length || bytes.length > MAX_LOCAL_IMAGE_BYTES) throw new Error('Local image previews support files up to 4 MB.');
      const type = imageMime(bytes);
      try {
        const image = await createImageBitmap(new Blob([bytes as BlobPart], { type }));
        image.close();
      } catch { throw new Error('This file is not a valid PNG, JPEG, GIF, or WebP image.'); }
      this.assertAlive();
      // Keep the original path and filename inside encrypted metadata, not the upload policy.
      const file = new File([bytes as BlobPart], name, { type });
      const ref = await this.uploadAttachment(id, { name: 'image.' + type.split('/')[1], size: bytes.length, type, file });
      attachment = { ref, name, size: bytes.length, type };
      this.uploadedLocalImages.set(key, attachment);
    }
    const imported = attachment;
    await this.mutateMetadata(id, metadata => ({ ...metadata, raynoLocalImages: {
      ...record(metadata.raynoLocalImages), [localImageKey(messageId, source)]: imported,
    } }));
    this.uploadedLocalImages.delete(key);
    return imported;
  }
  branchUnavailable(id: string, kind: BranchKind = 'fork') {
    const metadata = this.getSession(id).metadata;
    if (kind === 'side' && metadata.isSideChat === true) return 'A side chat cannot start another side chat.';
    const flavor = metadata.flavor || 'claude';
    if (flavor === 'agy' && kind === 'duplicate')
      return 'Antigravity supports Fork, not Duplicate at an earlier message.';
    if (isRig(metadata) || metadata.bot || metadata.capabilities?.fork === false || !['claude', 'codex', 'agy'].includes(flavor))
      return kind === 'side' ? SIDE_CHAT_AGENT_LIMIT : 'This agent cannot fork or duplicate conversations.';
    if (!metadata.machineId || !metadata.path) return 'The original computer and workspace are required.';
    const providerId = flavor === 'codex' ? metadata.codexThreadId : flavor === 'agy' ? metadata.agyConversationId : metadata.claudeSessionId;
    if (!providerId)
      return 'The original provider conversation ID is unavailable.';
    if (!this.machines.get(metadata.machineId)?.wire.active) return 'Bring the original computer online first.';
    return '';
  }
  async rewindPoints(id: string): Promise<{ id: string; text: string; timestamp: number }[]> {
    const reason = this.branchUnavailable(id, 'duplicate');
    if (reason) throw new Error(reason);
    const metadata = this.getSession(id).metadata;
    const codex = metadata.flavor === 'codex';
    const result = await this.rpc(metadata.machineId, codex ? 'codex-list-rewind-points' : 'claude-list-rewind-points', {
      directory: metadata.path, [codex ? 'codexThreadId' : 'claudeSessionId']: codex ? metadata.codexThreadId : metadata.claudeSessionId,
    }, true);
    if (result.type !== 'success' || !Array.isArray(result.points)) throw new Error(result.errorMessage || 'This Happy CLI could not read the conversation history.');
    return result.points.flatMap((point: Json) => {
      const key = codex ? point.itemId : point.uuid;
      const text = typeof point.text === 'string' ? point.text : 'Message';
      // Show a hidden recap request with the same label as its chat display text.
      return typeof key === 'string' && key ? [{ id: key, text: text.trim() === RECAP_REQUEST ? 'Recap' : text, timestamp: Number(point.timestamp) || 0 }] : [];
    }).reverse();
  }
  // A side chat is a fork that happy-cli marks with isSideChat (ops.ts spawnSideChat).
  // Rejects with DirectoryApprovalError until the user approves a missing folder. The retry keeps the copied conversation.
  branchSession(id: string, kind: BranchKind, point: string | undefined, options: MessageSettings,
    approvedNewDirectoryCreation = false): Promise<string> {
    const key = JSON.stringify([id, kind, point]);
    const existing = this.branching.get(key);
    if (existing) return existing;
    const pending = this.performBranch(id, kind, point, options, approvedNewDirectoryCreation).finally(() => this.branching.delete(key));
    this.branching.set(key, pending);
    return pending;
  }
  // A cancelled folder question drops the copied conversation, so a later branch makes a new copy.
  discardBranch(id: string, kind: BranchKind, point?: string) {
    const key = JSON.stringify([id, kind, point]), storageKey = this.storageKey + 'branch.' + key;
    let pending: Json = {};
    try { pending = record(JSON.parse(sessionStorage.getItem(storageKey) || '{}')); } catch { /* Remove a damaged marker. */ }
    if (this.branching.has(key) || pending.spawnUnknown || pending.sessionId) return;
    sessionStorage.removeItem(storageKey);
  }
  private async performBranch(id: string, kind: BranchKind, point: string | undefined, options: MessageSettings,
    approvedNewDirectoryCreation: boolean): Promise<string> {
    if (this.snapshot.connection !== 'connected' || this.snapshot.offline) throw new Error('Reconnect before you create a session.');
    const reason = this.branchUnavailable(id, kind);
    if (reason) throw new Error(reason);
    if (kind === 'duplicate' && !point) throw new Error('Choose a message to duplicate from.');
    const metadata = this.getSession(id).metadata;
    const machineId = metadata.machineId, directory = metadata.path;
    const flavor = metadata.flavor === 'codex' ? 'codex' : metadata.flavor === 'agy' ? 'agy' : 'claude';
    const codex = flavor === 'codex', agy = flavor === 'agy';
    const idField = codex ? 'codexThreadId' : agy ? 'agyConversationId' : 'claudeSessionId';
    const newIdField = codex ? 'newCodexThreadId' : agy ? 'newAgyConversationId' : 'newClaudeSessionId';
    const resumeField = codex ? 'resumeCodexThreadId' : agy ? 'resumeAgyConversationId' : 'resumeClaudeSessionId';
    const choice = resolveModelChoice(metadata, [options]);
    if (!choice.model) throw new Error('No model is available for this session.');
    const permissionMode = resolveNewSessionPermission(metadata, [options.permissionMode, currentPermission(metadata)]);
    const storageKey = this.storageKey + 'branch.' + JSON.stringify([id, kind, point]);
    let pending: Json = {};
    try { pending = record(JSON.parse(sessionStorage.getItem(storageKey) || '{}')); } catch { /* Ignore a damaged local marker. */ }
    const save = () => sessionStorage.setItem(storageKey, JSON.stringify(pending));
    if (!pending.providerId) {
      if (pending.copyUnknown) throw new Error('The previous copy has no confirmation. Check your sessions before you retry.');
      pending = { copyUnknown: true, model: choice.model, effort: choice.effort, permissionMode };
      save();
      const params: Json = { directory, [idField]: metadata[idField] };
      if (kind === 'duplicate') params[codex ? 'cutAfterItemId' : 'cutAfterUuid'] = point;
      const copy = kind === 'duplicate' ? 'duplicate' : 'fork';
      const rpcMethod = codex ? `codex-${copy}-thread` : agy ? 'agy-fork-session' : `claude-${copy}-session`;
      const result = await this.rpc(machineId, rpcMethod, params, true);
      if (result.type !== 'success') {
        sessionStorage.removeItem(storageKey);
        throw new Error(result.errorMessage || 'This Happy CLI could not copy the conversation.');
      }
      pending.providerId = result[newIdField];
      if (typeof pending.providerId !== 'string' || !pending.providerId) throw new Error('The agent did not return the copied conversation ID. Check your sessions before you retry.');
      pending.copyUnknown = false; save();
    }
    if (pending.spawnUnknown && !pending.sessionId) {
      await this.refresh();
      const found = [...this.sessions.values()].find(source => source.metadata.parentSessionId === id && source.metadata[idField] === pending.providerId);
      if (!found) throw new Error('The new session has no confirmation. Check the session list before you retry.');
      pending.sessionId = found.wire.id; save();
    }
    if (!pending.sessionId) {
      const levels = effortOptions(metadata, pending.model);
      if (!isConcreteModel(pending.model) || !modelOptions(metadata).some(option => !option.disabled && option.value === pending.model)
        || (levels.length && !levels.includes(pending.effort)) || !permissionOptions(metadata).some(option => !option.disabled && option.value === pending.permissionMode))
        throw new Error('The saved model or permission choice is no longer available. Check the copied conversation before you retry.');
      if (this.branchUnavailable(id, kind) || this.getSession(id).metadata.machineId !== machineId) throw new Error('The original computer is no longer available.');
      pending.spawnUnknown = true; save();
      const result = await this.rpc(machineId, 'spawn-happy-session', {
        type: 'spawn-in-directory', directory, agent: flavor, approvedNewDirectoryCreation,
        [resumeField]: pending.providerId,
        parentSessionId: id, modelMode: pending.model, permissionMode: pending.permissionMode,
        ...(pending.effort ? { effortLevel: pending.effort } : {}), ...(kind === 'side' ? { isSideChat: true } : {}),
      }, true);
      if (result.type !== 'success' || typeof result.sessionId !== 'string') {
        pending.spawnUnknown = false; save();
        if (result.type === 'requestToApproveDirectoryCreation')
          throw new DirectoryApprovalError(typeof result.directory === 'string' && result.directory ? result.directory : directory);
        throw new Error(result.errorMessage || 'The new session did not start. Retry to use the same copied conversation.');
      }
      pending.sessionId = result.sessionId; save();
    }
    await this.refresh();
    if (!this.sessions.has(pending.sessionId)) throw new Error('The new session is not in the list yet. Retry to load the same session.');
    this.writeLocal(`composerModes.${pending.sessionId}`, JSON.stringify({ model: pending.model, effort: pending.effort, permission: pending.permissionMode, at: Date.now() }));
    sessionStorage.removeItem(storageKey);
    return pending.sessionId;
  }
  resumeUnavailable(id: string) {
    const source = this.getSession(id);
    const machine = this.machines.get(source.metadata.machineId);
    return resumeUnavailable(source.metadata, machine?.metadata || {}, !!machine?.wire.active);
  }
  resumeSession(id: string): Promise<void> {
    const existing = this.resuming.get(id);
    if (existing) return existing;
    const pending = this.performResume(id).finally(() => this.resuming.delete(id));
    this.resuming.set(id, pending);
    return pending;
  }
  private async performResume(id: string) {
    if (this.snapshot.offline || this.snapshot.connection !== 'connected') throw new Error('Reconnect before you resume this session.');
    const source = this.getSession(id);
    const machineId = source.metadata.machineId;
    if (source.wire.active && source.metadata.lifecycleState !== 'archived') return;
    const reason = this.resumeUnavailable(id);
    if (reason) throw new Error(reason);
    let saved: SessionModes | null = null;
    try { saved = JSON.parse(this.readLocal(`composerModes.${id}`) || 'null'); } catch { /* Ignore an invalid saved choice. */ }
    const messages = this.snapshot.sessions.find(session => session.id === id)?.messages || [];
    const sent = latestSentModes(messages) || await this.findSentModes(id);
    const ranked = rankSessionModes(saved, sent, currentPermission(source.metadata),
      latestAgentMode(messages, source.agentState, source.metadata));
    const choice = resolveModelChoice(source.metadata, ranked.modelCandidates, sessionModels(saved, sent));
    if (!choice.model) throw new Error('No model is available for this session.');
    const permission = ranked.permission || currentPermission(source.metadata);
    // Recheck ownership and availability after the message lookup.
    if (this.getSession(id).metadata.machineId !== machineId || this.resumeUnavailable(id))
      throw new Error('The original computer is no longer available for recovery.');
    const result = await this.rpc(machineId, 'resume-happy-session', {
      sessionId: id, model: choice.model,
      ...(permission && permissionOptions(source.metadata).some(option => option.value === permission && !option.disabled) ? { permissionMode: permission } : {}),
      fallbackReason: source.key ? 'ok' : 'client-has-no-data-key',
      ...(source.key ? { fallback: {
        metadata: source.metadata, metadataVersion: source.wire.metadataVersion,
        agentStateVersion: source.wire.agentStateVersion, seq: source.wire.seq,
        encryptionKey: base64(source.key), encryptionVariant: 'dataKey',
      } } : {}),
    }, true);
    if (result.type !== 'success' || result.sessionId !== id) throw new Error(result.errorMessage || result.message || 'The agent did not confirm session recovery. Check its status before retrying.');
    if (source.metadata.lifecycleState === 'archived') await this.mutateMetadata(id, metadata => {
      delete metadata.lifecycleState; return metadata;
    });
    await this.refresh();
  }
  async respondPermission(id: string, requestId: string, approved: boolean, sessionScope = false, updatedInput?: Json) {
    const key = id + ':' + requestId;
    if (this.acknowledged.has(key)) throw new Error('This request already has a reply.');
    const sessionSource = this.getSession(id);
    const request = pendingPermissions(sessionSource.agentState).find(request => request.id === requestId);
    if (!request) throw new Error('This request is no longer pending.');
    const codex = sessionSource.metadata.flavor === 'codex';
    const agy = sessionSource.metadata.flavor === 'agy';
    const args = record(request.arguments);
    const tool = request.tool === 'Bash' && typeof args.command === 'string' ? `Bash(${args.command})` : request.tool;
    // A plain plan approval puts Claude in default mode; return to the mode from before plan instead.
    let mode: string | undefined;
    if (approved && !codex && !agy && isExitPlanTool(request.tool)) {
      let saved: SessionModes | null = null;
      try { saved = JSON.parse(this.readLocal(`composerModes.${id}`) || 'null'); } catch { /* Ignore an invalid saved choice. */ }
      const messages = this.snapshot.sessions.find(session => session.id === id)?.messages || [];
      // A long plan turn can push the last sent message out of the loaded pages.
      const older = latestSentModes(messages) ? undefined : await this.findSentModes(id).catch(() => undefined);
      mode = modeBeforePlan(saved, messages, currentPermission(sessionSource.metadata), sessionSource.metadata, older);
    }
    await this.rpc(id, 'permission', {
      id: requestId, approved,
      decision: approved ? sessionScope && (codex || agy) ? 'approved_for_session' : 'approved' : 'denied',
      ...(approved && sessionScope && !codex && !agy && allowsSessionScope(request.tool) ? { allowTools: [tool] } : {}),
      ...(mode ? { mode } : {}),
      ...(updatedInput ? { updatedInput } : {}),
    });
    this.acknowledged.add(key);
    const session = this.getSession(id);
    const requests = { ...session.agentState.requests };
    delete requests[requestId];
    session.agentState = { ...session.agentState, requests };
    this.publish(id);
  }
  async answerQuestions(id: string, requestId: string, answers: Json | null, kind = 'form') {
    const key = id + ':' + requestId;
    if (this.acknowledged.has(key)) throw new Error('This request already has a reply.');
    await this.rpc(id, 'communication', {
      id: requestId,
      kind,
      status: answers ? 'answered' : 'cancelled',
      ...(answers ? { answers } : {}),
    });
    this.acknowledged.add(key);
    const session = this.getSession(id);
    const communications = { ...session.agentState.communications };
    delete communications[requestId];
    session.agentState = { ...session.agentState, communications };
    this.publish(id);
  }
  getAgentState(id: string) {
    return this.sessions.get(id)?.agentState || emptyJson;
  }
  getMetadata(id: string) {
    return this.sessions.get(id)?.metadata || emptyJson;
  }
  getMachineMetadata(id: string) {
    return this.machines.get(id)?.metadata || emptyJson;
  }
  models(id: string) {
    return modelOptions(this.getMetadata(id));
  }
  permissionModes(id: string): string[] {
    return permissionOptions(this.getMetadata(id)).filter((option) => !option.disabled).map((option) => option.value);
  }
  /** The session's file index for `@` suggestions, kept for five minutes as in v1 `sync/suggestionFile.ts`. */
  sessionFiles(id: string): Promise<FileItem[]> {
    const cached = this.fileIndexes.get(id);
    if (cached && Date.now() - cached.at <= 300000) return cached.files;
    if (!canSearchFiles(this.getSession(id).metadata)) return Promise.resolve([]);
    const files = this.rpc(id, 'ripgrep', { args: ['--files', '--follow'] }).then((result) => {
      if (!result.success || typeof result.stdout !== 'string' || !result.stdout) throw new Error(result.error || 'Could not list the session files.');
      return parseRipgrepFiles(result.stdout);
    });
    this.fileIndexes.set(id, { at: Date.now(), files });
    files.catch(() => { if (this.fileIndexes.get(id)?.files === files) this.fileIndexes.delete(id); });
    return files;
  }
  async bash(id: string, command: string, cwd?: string, machine = false): Promise<Json> {
    const result = await this.rpc(id, 'bash', { command, cwd, timeout: 45000 }, machine);
    if (!result.success || (typeof result.exitCode === 'number' && result.exitCode !== 0))
      throw new Error(result.error || result.stderr || 'The command failed on the computer.');
    return result;
  }
  async createSession(draft: NewSessionDraft, attachments: Attachment[] = [], { recapMode, recapStyle, approvedNewDirectoryCreation = false }:
    { recapMode?: RecapMode; recapStyle?: string; approvedNewDirectoryCreation?: boolean } = {}) {
    validateAttachments(attachments);
    if (!this.socket?.connected) throw new Error('Reconnect before you start a session.');
    const machine = this.machines.get(draft.machineId);
    if (!machine?.wire.active) throw new Error('Choose an online computer.');
    const agent = agentFlavor(draft.agent);
    const catalog = agent === 'rig' ? { ...machine.metadata, flavor: 'rig', client: { id: 'rig' } }
      : { ...newSessionCatalog(agent, machine.metadata.happyCliVersion), ...(agent === 'codex' ? { customCodexModel: draft.model } : {}) };
    if (!permissionOptions(catalog).some((option) => option.value === draft.permissionMode && !option.disabled))
      throw new Error('Choose an available permission mode before you start a session.');
    if (!isConcreteModel(draft.model) || !modelOptions(catalog).some((option) => option.value === draft.model && !option.disabled))
      throw new Error('Choose an available model before you start a session.');
    const levels = effortOptions(catalog, draft.model);
    if (levels.length && (!draft.effort || !levels.includes(draft.effort)))
      throw new Error('Choose a supported effort before you start a session.');
    // Check before the spawn: a refused file must not leave a new session without its first message.
    if (agent !== 'rig' && attachments.some(file => !inlineImage(file)) && machine.metadata.capabilities?.fileAttachments !== true)
      throw new Error('The Happy CLI on this computer sends only images to the agent. Remove the other files, or update Happy CLI.');
    let directory = draft.path.trim().replace(/^~(?=\/|$)/, machine.metadata.homeDir || '~');
    if (!directory.startsWith('/'))
      throw new Error('Enter an absolute folder path on this computer.');
    const signature = base64(
      new Uint8Array(
        await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(draft))),
      ),
      true,
    );
    const storageKey = this.storageKey + 'spawn.' + signature;
    let pending: Json = JSON.parse(sessionStorage.getItem(storageKey) || '{}');
    if (!pending.requestId) {
      pending = { requestId: crypto.randomUUID() };
      sessionStorage.setItem(storageKey, JSON.stringify(pending));
    }
    if (draft.type === 'Worktree' && !pending.directory) {
      const branch = draft.worktree.trim();
      const expanded = branch.replace(/^~(?=\/|$)/, machine.metadata.homeDir || '~');
      const reuse = expanded.startsWith('/');
      if (
        !reuse && (!/^[a-zA-Z0-9][a-zA-Z0-9._/-]*$/.test(branch) ||
        branch.includes('..') ||
        branch.endsWith('/') ||
        branch.endsWith('.lock'))
      )
        throw new Error('Use a valid Git branch name for the worktree.');
      const target = reuse ? expanded : directory.replace(/\/$/, '') + '/.dev/worktree/' + branch;
      const listing = await this.bash(
        draft.machineId,
        'git worktree list --porcelain',
        directory,
        true,
      );
      const existing = String(listing.stdout)
        .split('\n\n')
        .find((block) => block.split('\n').includes('worktree ' + target));
      if (reuse && !existing)
        throw new Error('This folder is not a registered worktree of the selected repository. Choose an existing worktree path.');
      if (existing && !reuse && !existing.split('\n').includes('branch refs/heads/' + branch))
        throw new Error('This worktree path belongs to another branch.');
      if (!existing)
        await this.bash(
          draft.machineId,
          `git worktree add -b ${shellQuote(branch)} ${shellQuote(target)}`,
          directory,
          true,
        );
      pending.directory = target;
      sessionStorage.setItem(storageKey, JSON.stringify(pending));
    }
    directory = pending.directory || directory;
    if (!pending.sessionId) {
      if (pending.unknown && agent !== 'rig')
        throw new Error(
          'The previous start has no confirmation. Check the Happy app before you start another session with this draft.',
        );
      pending.unknown = true;
      sessionStorage.setItem(storageKey, JSON.stringify(pending));
      const params: Json = {
        type: 'spawn-in-directory',
        directory,
        agent,
        permissionMode: draft.permissionMode,
        approvedNewDirectoryCreation,
      };
      if (agent === 'rig') params.clientRequestId = pending.requestId;
      if (agent === 'rig') {
        const separator = draft.model.indexOf(':');
        if (separator < 1) throw new Error('Choose a model from this computer’s catalog.');
        params.providerId = draft.model.slice(0, separator);
        params.modelId = draft.model.slice(separator + 1);
      } else params.modelMode = draft.model;
      if (draft.effort) params[agent === 'rig' ? 'effort' : 'effortLevel'] = draft.effort;
      const deadline = Date.now() + 90000;
      while (true) {
        const result = await this.rpc(draft.machineId, 'spawn-happy-session', params, true);
        if (result.type === 'success' && typeof result.sessionId === 'string') {
          pending.sessionId = result.sessionId;
          sessionStorage.setItem(storageKey, JSON.stringify(pending));
          break;
        }
        if (result.type !== 'pending' || agent !== 'rig' || Date.now() >= deadline) {
          if (result.type !== 'pending') {
            pending.unknown = false;
            sessionStorage.setItem(storageKey, JSON.stringify(pending));
          }
          if (result.type === 'requestToApproveDirectoryCreation')
            throw new DirectoryApprovalError(typeof result.directory === 'string' && result.directory ? result.directory : directory);
          throw new Error(
            result.errorMessage ||
              result.message ||
              'The agent did not confirm the session. Retry to check this request.',
          );
        }
        await new Promise((resolve) =>
          window.setTimeout(resolve, Math.max(500, Math.min(result.retryAfterMs || 1500, 3000))),
        );
        this.assertAlive();
      }
    }
    // A refresh that started before the spawn cannot contain the new session.
    if (!this.sessions.has(pending.sessionId)) await this.refresh(true);
    if (!this.sessions.has(pending.sessionId))
      throw new Error(
        'The session started, but it is not in the list yet. Retry to load the same session.',
      );
    if (draft.prompt.trim() || attachments.length) await this.sendMessage(pending.sessionId, draft.prompt, attachments, {
      model: draft.model,
      effort: draft.effort,
      permissionMode: draft.permissionMode,
      recapMode,
      recapStyle,
    });
    this.writeLocal(`composerModes.${pending.sessionId}`, JSON.stringify({
      model: draft.model,
      effort: draft.effort || null,
      permission: draft.permissionMode,
      at: Date.now(),
    }));
    sessionStorage.removeItem(storageKey);
    return pending.sessionId as string;
  }
  async refreshMonitor() {
    const errors: string[] = [];
    const results = await Promise.all(
      this.snapshot.machines
        .filter((machine) => machine.online)
        .map(async (machine) => {
          try {
            const start = performance.now();
            const result = await this.bash(machine.id, MACHINE_HEALTH_SCRIPT, undefined, true);
            const latency = Math.round(performance.now() - start);
            const health = parseMachineHealth(result.stdout);
            return {
              ...machine,
              battery: health.battery?.percent ?? null,
              charging:
                health.onAcPower ??
                (health.battery?.state === 'discharging'
                  ? false
                  : health.battery?.state === 'charging'
                    ? true
                    : null),
              network:
                health.network.kind === 'wifi'
                  ? 'Wi-Fi'
                  : health.network.kind === 'ethernet'
                    ? 'Ethernet'
                    : health.network.kind || 'Unknown',
              ssid: health.network.ssid || '',
              ip: health.network.tailscaleIp || health.network.ip || '',
              disk: health.disk,
              latency,
              capturedAt: Date.now(),
              error: '',
            };
          } catch (error) {
            errors.push(machine.name + ': ' + messageError(error));
            return { ...machine, error: messageError(error) };
          }
        }),
    );
    this.patch({
      machines: this.snapshot.machines.map(
        (machine) => results.find((result) => result.id === machine.id) || machine,
      ),
      monitorErrors: errors,
    });
    await this.refreshUsage();
  }

  refreshUsage(): Promise<void> {
    this.assertAlive();
    if (this.usageRequest) return this.usageRequest;
    this.usageRequest = this.readUsage().finally(() => { this.usageRequest = null; });
    return this.usageRequest;
  }

  private async readUsage() {
    const machines = this.snapshot.machines.filter((machine) => machine.online);
    if (!machines.length) return;
    this.patch({ usageLoading: true, usageErrors: [] });
    const errors: string[] = [];
    // Retain failed/offline readings as stale. Never write usage into v1's shared store.
    const readings = new Map(this.snapshot.usage.map((reading) => [
      `${reading.machineId}:${reading.agent}:${reading.group || ''}`, { ...reading, stale: true },
    ]));
    for (const machine of machines) {
      try {
        const result = await this.bash(machine.id, buildManualUsageCommand(), undefined, true);
        const parsed = parseManualUsage(result.stdout);
        for (const item of parsed.usages) {
          const reading = planUsage(agentName(item.agent), item.windows, item.capturedAt);
          if (reading) readings.set(`${machine.id}:${reading.agent}:${item.group || ''}`, {
            ...reading, ...(item.group ? { group: item.group } : {}), stale: !!reading.stale, machineId: machine.id, machineName: machine.name,
          });
        }
        errors.push(
          ...parsed.errors.map(
            (error) => machine.name + ' · ' + error.agent + ': ' + error.message,
          ),
        );
      } catch (error) {
        errors.push(machine.name + ' usage: ' + messageError(error));
      }
    }
    this.patch({
      usage: [...readings.values()], usageErrors: errors,
      usageReadAt: Date.now(), usageLoading: false,
    });
  }
}
