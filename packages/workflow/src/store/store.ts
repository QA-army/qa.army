// Persistence behind one interface. Records are the wire shapes plus the owning team, so every
// read is scoped to a tenant (the `tenant_id` column the Postgres store will add).
import type { AppMap, AppMapChange, BoardEntry, BoardSnapshotResult, JudgmentTask, KnowledgeItem, KnowledgeKind, KnowledgeSync, LifecycleGuard, ProjectDetail, RunResponse, SettingsChange, TaskKind, TeamSettings, TestDefinition, TicketCheckpoint, TicketQaEvent, TicketQaEventState, TicketQaQueue, TicketLifecycleState, TicketQaRecord, TicketQaReview, TicketSnapshotRow, WouldRefuse } from '@qa-army-platform/contracts';
import type { Page, PageRequest } from '../pagination.ts';
import type { EvidenceCheck } from '../runs/manifest.ts';
import type { EvidenceFacts, StatusStamp } from '../status/run-status.ts';

export type ProjectRecord = ProjectDetail & { teamId: string; description: string | null };
export type TestRecord = TestDefinition & { teamId: string; projectId: string; createdAt: string; updatedAt: string };

/**
 * What a run record holds beyond the v1 wire shape. The v1 RunResponse schema allows extra
 * fields, so the contract checks would not catch these leaking: toRunResponse strips them, and
 * only the /v1/x/ routes show them.
 */
export interface RunExtras {
  /** What the engine reported about its evidence (mocks, retries, model calls) while the run was in flight. */
  evidenceFacts?: EvidenceFacts | null;
  /** Written once, when the run ends: its facts, its status and the rules version. Never recomputed. */
  statusStamp?: StatusStamp | null;
  /** The run's evidence against its manifest, checked when its evidence was final (runs/manifest.ts). */
  evidenceCheck?: EvidenceCheck | null;
}

export type RunRecord = RunResponse & { teamId: string } & RunExtras;
/** A shallow patch to a run: wire fields and extras. */
export type RunRecordPatch = Partial<RunResponse> & RunExtras;

export interface PatchRunOptions {
  /** Leave the run alone when its current status is one of these, e.g. a write that must not undo a cancel. */
  unlessStatus?: RunResponse['status'][];
}

/** A run as the relay admits a phone session for it (Store.runAdmission). */
export interface RunAdmission {
  status: string;
  /** input.tunnel: the BrowserStack Local tunnel the run's phone goes through, in the relay's per-run mode. */
  tunnel: string | null;
}

export interface RunFilter {
  status?: RunResponse['status'];
  projectId?: string;
  testId?: string;
}

/** One QA attempt on a Jira ticket (POST /v1/x/tickets/{key}/records), owned by a team. */
export type TicketQaRecordRow = TicketQaRecord & { teamId: string };
/** Where QA.army-Soldier is with a ticket (POST /v1/x/tickets/{key}/events), owned by a team. */
export type TicketQaEventRow = TicketQaEvent & { teamId: string };

/** The outer loop's review of one record (POST /v1/x/tickets/{key}/reviews), owned by a team. */
export type TicketQaReviewRow = TicketQaReview & { teamId: string };

export interface TicketQaReviewFilter {
  ticketKey?: string;
  recordKey?: string;
  /** Reviews whose record counted this run. */
  runId?: string;
  /** Reviews on any of these boards; [] matches none. */
  boards?: readonly string[];
}

/** A session's step on a ticket (POST /v1/x/tickets/{key}/checkpoints), owned by a team. Append-only. */
export type TicketCheckpointRow = TicketCheckpoint & { teamId: string };

/** How many would-refuses a team keeps: the newest; each write drops the oldest beyond this. */
export const WOULD_REFUSE_KEPT = 10_000;

/** What a read of a team's would-refuses narrows to. */
export interface WouldRefuseFilter {
  /** Only those at or after this ISO time. */
  since?: string;
  guard?: LifecycleGuard;
  board?: string;
  limit: number;
}

/** The lifecycle a ticket's latest soldier-findings refresh carried (routes/findings.ts): its state and rules, and when it was written. */
export interface SeenLifecycle {
  state: TicketLifecycleState;
  rules: string;
  at: string;
}

/** What a store takes besides where it keeps things; a test sets a smaller cap than WOULD_REFUSE_KEPT. */
export interface StoreOptions {
  wouldRefuseKept?: number;
}

/** What a read of a team's checkpoints can narrow to; `keys` of [] matches none. */
export interface CheckpointFilter {
  key?: string;
  keys?: readonly string[];
  /** The checkpoints written for exactly this cycle text. */
  cycle?: string;
  /** Only each ticket's newest of those that match. */
  latestOnly?: boolean;
}

export interface TicketQaFilter {
  board?: string;
  queue?: TicketQaQueue;
  key?: string;
  /** At most this many per ticket, its newest. */
  perTicket?: number;
}

/** What the events read can narrow to; `keys` and `boards` of [] match none. */
export interface TicketQaEventFilter extends Omit<TicketQaFilter, 'queue'> {
  state?: TicketQaEventState;
  /** Every state but this one (`commented` says nothing of where QA.army-Soldier is). */
  exceptState?: TicketQaEventState;
  keys?: readonly string[];
  boards?: readonly string[];
}

/** A knowledge item as the store keeps it: with the team that owns it and the hash of its content (knowledge/pure.ts contentSha). */
export type KnowledgeRow = KnowledgeItem & { teamId: string; contentSha: string };

/** What a read of a team's knowledge items can narrow to; `kinds` of [] matches none. */
export interface KnowledgeFilter {
  kinds?: readonly KnowledgeKind[];
  /** Exactly this key, case-sensitive. */
  key?: string;
  /** Keys that start with this, case-sensitive. */
  keyPrefix?: string;
  /** Items whose title or key contains this, whatever the case. */
  q?: string;
  /**
   * Only the highest version of each `(kind, key)`: the rows the others (`kinds`, `key`, `keyPrefix`, `q`) then
   * narrow, so a `q` that an older version matched and the latest does not finds nothing of that key. Without it, every
   * version is a row and each is matched on its own.
   */
  latestOnly?: boolean;
  /** At most this many rows (versions, or with `latestOnly` keys): the last written first. */
  limit?: number;
}

/** A judgment task as the store keeps it: with the team that owns it. */
export type JudgmentTaskRow = JudgmentTask & { teamId: string };

/** What a read of a team's judgment tasks can narrow to; `statuses` of [] matches none. */
export interface TaskFilter {
  /** The status as stored: a claimed task whose lease has passed is still `claimed` here (loops/tasks.ts statusAt reads it as open). */
  statuses?: readonly JudgmentTask['status'][];
  kind?: TaskKind;
  board?: string;
  workflowId?: string;
  /** At most this many, the oldest. */
  limit?: number;
}

/** What a read of a team's ticket snapshot rows can narrow to; `boards` and `keys` of [] match none. */
export interface SnapshotFilter {
  boards?: readonly string[];
  keys?: readonly string[];
  /** Rows a newer snapshot of their board did not have (`gone`): left out unless this is true. */
  includeGone?: boolean;
}

/** putKnowledgeItem's refusal: another version of the `(kind, key)` has that version number, or another item has that id. A writer reads the latest again and plans again. */
export class KnowledgeVersionTaken extends Error {
  constructor(message = 'That version of the item is already stored') {
    super(message);
    this.name = 'KnowledgeVersionTaken';
  }
}

export interface Store {
  createProject(project: ProjectRecord): Promise<void>;
  listProjects(teamId: string): Promise<ProjectRecord[]>;
  /** Looks a project up by id or short id. */
  getProject(teamId: string, idOrShortId: string): Promise<ProjectRecord | undefined>;

  createTest(test: TestRecord): Promise<void>;
  getTest(teamId: string, id: string): Promise<TestRecord | undefined>;
  /** Oldest first, the order tests were written in. */
  listTests(teamId: string, projectId: string, page: PageRequest): Promise<Page<TestRecord>>;
  updateTest(test: TestRecord): Promise<void>;
  deleteTest(teamId: string, id: string): Promise<boolean>;

  createRun(run: RunRecord): Promise<void>;
  getRun(teamId: string, id: string): Promise<RunRecord | undefined>;
  /**
   * A run's lifecycle status by id alone, for the device relay, which admits sessions only for runs
   * the API started and that are running now. Nothing team-facing may use it: it skips the team.
   */
  runStatus(id: string): Promise<string | undefined>;
  /**
   * What the device relay reads for a new phone session, in one read by id alone (so, like runStatus,
   * nothing team-facing may use it): the run's status, and the tunnel the API kept as input.tunnel
   * (null when the run has none, or anything but a string there, as a run from an API before the field).
   */
  runAdmission(id: string): Promise<RunAdmission | undefined>;
  /**
   * How many runs are queued and running now, every team's (GET /v1/x/capacity): the host's device
   * slots, TEST accounts and BrowserStack sessions are shared by all of them. Counts only, never which
   * runs, so a team learns nothing of another's but that the host is busy.
   */
  activeRuns(): Promise<{ queued: number; running: number }>;
  /** Newest first. */
  listRuns(teamId: string, filter: RunFilter, page: PageRequest): Promise<Page<RunRecord>>;
  /**
   * A team's last `limit` runs written, newest written first, as stored now (an update keeps a run's place): the limit is
   * in the read, so it costs `limit` rows however many runs the team has. lifecycle/facts.ts reads it for the newest builds.
   */
  latestRuns(teamId: string, limit: number): Promise<RunRecord[]>;
  updateRun(run: RunRecord): Promise<void>;
  /**
   * Applies a shallow patch to a run, checking its status in the same step. Returns the patched
   * run, or null when the run is missing or its status is in `unlessStatus`.
   */
  patchRun(teamId: string, id: string, patch: RunRecordPatch, options?: PatchRunOptions): Promise<RunRecord | null>;
  /**
   * Writes a ticket's QA record unless the team already has one for that ticket and recordKey, in one
   * step. Returns the stored record (the earlier one on a resend) and whether this call wrote it.
   */
  putTicketQaRecord(record: TicketQaRecordRow): Promise<{ created: boolean; record: TicketQaRecordRow }>;
  /** A team's ticket QA records, newest recordedAt first, then the last written first. */
  listTicketQaRecords(teamId: string, filter?: TicketQaFilter): Promise<TicketQaRecordRow[]>;
  /**
   * Appends a ticket's event unless the ticket already has the very same one (state, at, runId and
   * note), then drops the ticket's oldest beyond `keep`, never a `commented` one: a posted comment's
   * record must stay posted. Returns the stored event and whether it is new.
   */
  appendTicketQaEvent(event: TicketQaEventRow, keep: number): Promise<{ created: boolean; event: TicketQaEventRow }>;
  /** A team's ticket events, newest `at` first, then the last written first. `queue` doesn't apply. */
  listTicketQaEvents(teamId: string, filter?: TicketQaEventFilter): Promise<TicketQaEventRow[]>;
  /** Adds a review; reviews are never changed or removed. */
  addTicketQaReview(review: TicketQaReviewRow): Promise<void>;
  /** A team's reviews, without the team: newest `at` first, then the last written first. */
  listTicketQaReviews(teamId: string, filter?: TicketQaReviewFilter): Promise<TicketQaReview[]>;

  /** Adds a checkpoint; checkpoints are never changed or removed. */
  addCheckpoint(row: TicketCheckpointRow): Promise<void>;
  /** A team's checkpoints, without the team: newest `at` first, then the last written first. */
  listCheckpoints(teamId: string, filter: CheckpointFilter): Promise<TicketCheckpoint[]>;

  /** A team's stored boards in key order. The seed isn't here: boards/registry.ts boardsOf lays the stored over it. */
  listBoards(teamId: string): Promise<BoardEntry[]>;
  /** Stores a board, replacing the team's entry with its key, and its audit row, in one step: neither is written without the other. */
  putBoard(teamId: string, entry: BoardEntry, change: SettingsChange): Promise<void>;
  /** A team's stored settings; undefined when it has stored none (loops/flags.ts settingsOf reads that as every workflow off). */
  getSettings(teamId: string): Promise<TeamSettings | undefined>;

  /** Adds a would-refuse; a team keeps its newest WOULD_REFUSE_KEPT, and the oldest beyond that are dropped by this write. */
  addWouldRefuse(row: WouldRefuse & { teamId: string }): Promise<void>;
  /** A team's would-refuses, newest `at` first, then the last written first, at most `limit`, narrowed by `since` (at or after, an ISO time), `guard` and `board`. */
  listWouldRefuse(teamId: string, filter: WouldRefuseFilter): Promise<WouldRefuse[]>;
  /** The lifecycle the ticket's latest refresh carried; undefined before its first. */
  getSeenLifecycle(teamId: string, key: string): Promise<SeenLifecycle | undefined>;
  /** Stores the ticket's seen lifecycle, replacing the one before. */
  putSeenLifecycle(teamId: string, key: string, seen: SeenLifecycle): Promise<void>;

  /** A team's map of one app, or undefined before its first run is placed. */
  getAppMap(teamId: string, app: string): Promise<AppMap | undefined>;
  /**
   * A compare-and-set on the map's `version`. `map` already carries its new version (the one it was read at, plus one);
   * `expectVersion` is the version it was read at, and the write happens only while the stored map still has it. `null`
   * means create, only when the team has no map of the app. False on a lost race or a missing map; nothing is written then.
   */
  putAppMap(map: AppMap, expectVersion: number | null): Promise<boolean>;
  /** Adds a change to an app map's log. False when the team's log for the app already has a change with that id. */
  addAppMapChange(teamId: string, app: string, change: AppMapChange): Promise<boolean>;
  getAppMapChange(teamId: string, app: string, id: string): Promise<AppMapChange | undefined>;
  /** The newest `limit` changes of an app map's log, newest first. */
  listAppMapChanges(teamId: string, app: string, limit: number): Promise<AppMapChange[]>;
  /** Stores a team's settings, replacing the team's row, and the audit row for the change, in one step: neither is written without the other. */
  putSettings(teamId: string, settings: TeamSettings, change: SettingsChange): Promise<void>;
  /** Adds an audit row for a change to the team's settings or boards; rows are never changed or removed. */
  putSettingsChange(teamId: string, change: SettingsChange): Promise<void>;
  /** A team's audit rows, the last written first, at most `limit`. */
  listSettingsChanges(teamId: string, limit: number): Promise<SettingsChange[]>;

  /**
   * Adds one version of a knowledge item, with its team and content hash. Items are never changed or removed.
   * Throws KnowledgeVersionTaken when the team already has that `(kind, key, version)` or that `id`, and writes nothing.
   */
  putKnowledgeItem(row: KnowledgeRow): Promise<void>;
  /** A team's knowledge items, every version, the last written first (so a key's newest version comes before its older ones), without the team. */
  listKnowledgeItems(teamId: string, filter: KnowledgeFilter): Promise<Array<KnowledgeItem & { contentSha: string }>>;
  /** The highest version of a `(kind, key)`, tombstone or not; undefined when the team has none. */
  latestKnowledgeItem(teamId: string, kind: KnowledgeKind, key: string): Promise<(KnowledgeItem & { contentSha: string }) | undefined>;
  /** How far an importer has got with one source, as it last reported; undefined when it never has. */
  getKnowledgeSync(teamId: string, source: string): Promise<KnowledgeSync | undefined>;
  /** Stores an importer's progress, replacing the team's row for the source. */
  putKnowledgeSync(teamId: string, sync: KnowledgeSync): Promise<void>;

  /**
   * Adds a judgment task unless the team already has one with that `taskId`, in one step: two opens of the same
   * task at once are one task. Returns the stored task (the earlier one when it was there, whatever the new row
   * said) and whether this call wrote it. Only a workflow opens a task, through its `openTask` activity.
   */
  createTask(row: JudgmentTaskRow): Promise<{ created: boolean; task: JudgmentTask }>;
  getTask(teamId: string, taskId: string): Promise<JudgmentTask | undefined>;
  /** A team's tasks, oldest `createdAt` first, then the first written first. */
  listTasks(teamId: string, filter: TaskFilter): Promise<JudgmentTask[]>;
  /**
   * Stores `task` in place of the team's task with its `taskId`, but only when that task still has the status and
   * `updatedAt` the caller read (`expect`): a compare-and-set, so of two claims or completes from the same read one
   * wins. False when it didn't, or there is no such task; nothing is written then. Only what a claim or a complete
   * changes (status, claimedBy, leaseUntil, result, updatedAt) may differ from what is stored.
   */
  updateTask(teamId: string, task: JudgmentTask, expect: { status: JudgmentTask['status']; updatedAt: string }): Promise<boolean>;

  /**
   * Stores one snapshot of a board's tickets (`rows`, all of the board, at most a thousand) and says what became of it, in one step
   * (store/snapshot-plan.ts has the rules): a row is written only when its `at` is newer than the stored row of its key, or when the
   * key has none and no stored row of the board is newer than it (an older snapshot cannot bring back what a newer one lacked); the
   * rows of the board that are not in `rows`, are not gone and are older than `at` are stored again with `gone` true and `at`. Rows
   * are never deleted. Throws, writing nothing, for a row that is not of `board`, a row whose `at` is not `at`, or a key twice.
   */
  putSnapshotRows(teamId: string, board: string, at: string, rows: readonly TicketSnapshotRow[]): Promise<BoardSnapshotResult>;
  /** A team's snapshot rows in byte order of their key. Gone rows only with `includeGone`. */
  listSnapshotRows(teamId: string, filter: SnapshotFilter): Promise<TicketSnapshotRow[]>;

  /** Closes the connection, for a store that holds one. */
  close?(): void | Promise<void>;
}
