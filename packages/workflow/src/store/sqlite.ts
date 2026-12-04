// A Store on Node's built-in SQLite, for when the API and the Temporal worker are separate
// processes that must see the same runs. Each record is one JSON document plus the columns its
// reads filter on. WAL mode lets the API read while the worker writes; a busy timeout covers the
// short write locks. The same shape maps onto Postgres later (a tenant column, JSONB data).
import type { AppMap, AppMapChange, BoardEntry, BoardSnapshotResult, JudgmentTask, KnowledgeItem, KnowledgeKind, KnowledgeSync, SettingsChange, TeamSettings, TicketCheckpoint, TicketQaReview, TicketSnapshotRow, WouldRefuse } from '@qa-army-platform/contracts';
import { DatabaseSync } from 'node:sqlite';
import { paginate, type Page, type PageRequest } from '../pagination.ts';
import { type CheckpointFilter, type JudgmentTaskRow, type KnowledgeFilter, type KnowledgeRow, KnowledgeVersionTaken, type PatchRunOptions, type ProjectRecord, type RunAdmission, type RunFilter, type RunRecord, type RunRecordPatch, type SeenLifecycle, type SnapshotFilter, type Store, type StoreOptions, type TaskFilter, type TestRecord, type TicketCheckpointRow, type TicketQaEventFilter, type TicketQaEventRow, type TicketQaFilter, type TicketQaRecordRow, type TicketQaReviewFilter, type TicketQaReviewRow, WOULD_REFUSE_KEPT, type WouldRefuseFilter } from './store.ts';
import { planSnapshot } from './snapshot-plan.ts';

const SCHEMA = `
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  short_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS tests (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  project_id TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tests_by_project ON tests (team_id, project_id);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY,
  team_id TEXT NOT NULL,
  status TEXT NOT NULL,
  project_id TEXT,
  test_id TEXT,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_by_team ON runs (team_id, status);
CREATE TABLE IF NOT EXISTS ticket_qa_records (
  team_id TEXT NOT NULL,
  ticket_key TEXT NOT NULL,
  record_key TEXT NOT NULL,
  board TEXT NOT NULL,
  queue TEXT NOT NULL,
  recorded_at TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (team_id, ticket_key, record_key)
);
CREATE INDEX IF NOT EXISTS ticket_qa_by_team ON ticket_qa_records (team_id, recorded_at);
CREATE TABLE IF NOT EXISTS ticket_qa_events (
  team_id TEXT NOT NULL,
  ticket_key TEXT NOT NULL,
  board TEXT NOT NULL,
  state TEXT NOT NULL,
  at TEXT NOT NULL,
  run_id TEXT NOT NULL,
  note TEXT NOT NULL,
  data TEXT NOT NULL,
  UNIQUE (team_id, ticket_key, state, at, run_id, note)
);
CREATE INDEX IF NOT EXISTS ticket_events_by_ticket ON ticket_qa_events (team_id, ticket_key, at);
CREATE TABLE IF NOT EXISTS ticket_qa_reviews (
  team_id TEXT NOT NULL,
  ticket_key TEXT NOT NULL,
  record_key TEXT NOT NULL,
  review_id TEXT NOT NULL,
  board TEXT NOT NULL,
  decision TEXT NOT NULL,
  at TEXT NOT NULL,
  run_ids TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (team_id, review_id)
);
CREATE INDEX IF NOT EXISTS ticket_reviews_by_ticket ON ticket_qa_reviews (team_id, ticket_key, at);
CREATE TABLE IF NOT EXISTS ticket_checkpoints (
  team_id TEXT NOT NULL,
  checkpoint_id TEXT NOT NULL,
  key TEXT NOT NULL,
  cycle TEXT NOT NULL,
  at TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (team_id, checkpoint_id)
);
CREATE INDEX IF NOT EXISTS ticket_checkpoints_by_ticket ON ticket_checkpoints (team_id, key, at);
CREATE TABLE IF NOT EXISTS boards (
  team_id TEXT NOT NULL,
  key TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (team_id, key)
);
CREATE TABLE IF NOT EXISTS team_settings (
  team_id TEXT PRIMARY KEY,
  data TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS settings_changes (
  team_id TEXT NOT NULL,
  change_id TEXT NOT NULL,
  at TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS settings_changes_by_team ON settings_changes (team_id);
CREATE TABLE IF NOT EXISTS lifecycle_would_refuse (
  team_id TEXT NOT NULL,
  at TEXT NOT NULL,
  guard TEXT NOT NULL,
  board TEXT NOT NULL,
  data TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS lifecycle_would_refuse_by_team ON lifecycle_would_refuse (team_id, at);
CREATE TABLE IF NOT EXISTS ticket_lifecycle_seen (
  team_id TEXT NOT NULL,
  key TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (team_id, key)
);
CREATE TABLE IF NOT EXISTS knowledge_items (
  team_id TEXT NOT NULL,
  id TEXT NOT NULL,
  kind TEXT NOT NULL,
  key TEXT NOT NULL,
  version INTEGER NOT NULL,
  content_sha TEXT NOT NULL,
  at TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (team_id, id),
  UNIQUE (team_id, kind, key, version)
);
CREATE INDEX IF NOT EXISTS knowledge_by_key ON knowledge_items (team_id, kind, key, version DESC);
CREATE TABLE IF NOT EXISTS knowledge_sync (
  team_id TEXT NOT NULL,
  source TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (team_id, source)
);
CREATE TABLE IF NOT EXISTS judgment_tasks (
  team_id TEXT NOT NULL,
  task_id TEXT NOT NULL,
  workflow_id TEXT NOT NULL,
  kind TEXT NOT NULL,
  board TEXT,
  status TEXT NOT NULL,
  created_at TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (team_id, task_id)
);
CREATE INDEX IF NOT EXISTS judgment_tasks_by_status ON judgment_tasks (team_id, status, kind, created_at);
CREATE TABLE IF NOT EXISTS app_maps (
  team_id TEXT NOT NULL,
  app TEXT NOT NULL,
  version INTEGER NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (team_id, app)
);
CREATE TABLE IF NOT EXISTS app_map_changes (
  team_id TEXT NOT NULL,
  app TEXT NOT NULL,
  change_id TEXT NOT NULL,
  at TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (team_id, app, change_id)
);
CREATE TABLE IF NOT EXISTS ticket_snapshots (
  team_id TEXT NOT NULL,
  key TEXT NOT NULL,
  board TEXT NOT NULL,
  at TEXT NOT NULL,
  data TEXT NOT NULL,
  PRIMARY KEY (team_id, key)
);
CREATE INDEX IF NOT EXISTS ticket_snapshots_by_board ON ticket_snapshots (team_id, board);
`;

const parse = <T>(row: { data?: unknown } | undefined): T | undefined => (row ? (JSON.parse(String(row.data)) as T) : undefined);

/** A knowledge item read back: its document and the hash kept beside it. */
const knowledgeOf = (row: { data?: unknown; content_sha?: unknown }): KnowledgeItem & { contentSha: string } => ({ ...parse<KnowledgeItem>(row)!, contentSha: String(row.content_sha) });

/** SQLITE_CONSTRAINT_UNIQUE (2067) or SQLITE_CONSTRAINT_PRIMARYKEY (1555): a row that is already there. */
const isTaken = (error: unknown): boolean => (error as { code?: unknown } | null)?.code === 'ERR_SQLITE_ERROR' && [2067, 1555].includes((error as { errcode?: number }).errcode ?? 0);

export class SqliteStore implements Store {
  readonly #db: DatabaseSync;
  readonly #wouldRefuseKept: number;

  /** `path` is a file, or ':memory:' for tests. */
  constructor(path: string, options: StoreOptions = {}) {
    this.#wouldRefuseKept = options.wouldRefuseKept ?? WOULD_REFUSE_KEPT;
    this.#db = new DatabaseSync(path);
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON;');
    this.#db.exec(SCHEMA);
  }

  close(): void {
    this.#db.close();
  }

  async createProject(project: ProjectRecord): Promise<void> {
    this.#db
      .prepare('INSERT INTO projects (id, team_id, short_id, data) VALUES (?, ?, ?, ?)')
      .run(project.id, project.teamId, project.shortId, JSON.stringify(project));
  }

  async listProjects(teamId: string): Promise<ProjectRecord[]> {
    return this.#db
      .prepare('SELECT data FROM projects WHERE team_id = ? ORDER BY rowid')
      .all(teamId)
      .map((row) => parse<ProjectRecord>(row)!);
  }

  async getProject(teamId: string, idOrShortId: string): Promise<ProjectRecord | undefined> {
    const row = this.#db
      .prepare('SELECT data FROM projects WHERE team_id = ? AND (id = ? OR short_id = ?) ORDER BY rowid LIMIT 1')
      .get(teamId, idOrShortId, idOrShortId);
    return parse<ProjectRecord>(row);
  }

  async createTest(test: TestRecord): Promise<void> {
    this.#db
      .prepare('INSERT INTO tests (id, team_id, project_id, data) VALUES (?, ?, ?, ?)')
      .run(test.id, test.teamId, test.projectId, JSON.stringify(test));
  }

  async getTest(teamId: string, id: string): Promise<TestRecord | undefined> {
    return parse<TestRecord>(this.#db.prepare('SELECT data FROM tests WHERE id = ? AND team_id = ?').get(id, teamId));
  }

  async listTests(teamId: string, projectId: string, page: PageRequest): Promise<Page<TestRecord>> {
    const tests = this.#db
      .prepare('SELECT data FROM tests WHERE team_id = ? AND project_id = ?')
      .all(teamId, projectId)
      .map((row) => parse<TestRecord>(row)!);
    return paginate(tests, 'asc', page);
  }

  async updateTest(test: TestRecord): Promise<void> {
    this.#db
      .prepare('UPDATE tests SET project_id = ?, data = ? WHERE id = ? AND team_id = ?')
      .run(test.projectId, JSON.stringify(test), test.id, test.teamId);
  }

  async deleteTest(teamId: string, id: string): Promise<boolean> {
    return Number(this.#db.prepare('DELETE FROM tests WHERE id = ? AND team_id = ?').run(id, teamId).changes) > 0;
  }

  async createRun(run: RunRecord): Promise<void> {
    this.#db
      .prepare('INSERT INTO runs (id, team_id, status, project_id, test_id, data) VALUES (?, ?, ?, ?, ?, ?)')
      .run(run.id, run.teamId, run.status, run.projectId ?? null, run.testId ?? null, JSON.stringify(run));
  }

  async getRun(teamId: string, id: string): Promise<RunRecord | undefined> {
    return parse<RunRecord>(this.#db.prepare('SELECT data FROM runs WHERE id = ? AND team_id = ?').get(id, teamId));
  }

  async activeRuns(): Promise<{ queued: number; running: number }> {
    const rows = this.#db.prepare("SELECT status, COUNT(*) AS n FROM runs WHERE status IN ('queued', 'running') GROUP BY status").all() as Array<{ status: string; n: number }>;
    const n = (status: string) => Number(rows.find((r) => r.status === status)?.n ?? 0);
    return { queued: n('queued'), running: n('running') };
  }

  async runStatus(id: string): Promise<string | undefined> {
    const row = this.#db.prepare('SELECT status FROM runs WHERE id = ?').get(id) as { status?: string } | undefined;
    return row?.status;
  }

  async runAdmission(id: string): Promise<RunAdmission | undefined> {
    const row = this.#db.prepare("SELECT status, json_extract(data, '$.input.tunnel') AS tunnel, json_type(data, '$.input.tunnel') AS kind FROM runs WHERE id = ?").get(id) as
      | { status: string; tunnel: unknown; kind: string | null }
      | undefined;
    if (!row) return undefined;
    return { status: row.status, tunnel: row.kind === 'text' && typeof row.tunnel === 'string' ? row.tunnel : null };
  }

  async listRuns(teamId: string, filter: RunFilter, page: PageRequest): Promise<Page<RunRecord>> {
    const where = ['team_id = ?'];
    const args: string[] = [teamId];
    if (filter.status) (where.push('status = ?'), args.push(filter.status));
    if (filter.projectId) (where.push('project_id = ?'), args.push(filter.projectId));
    if (filter.testId) (where.push('test_id = ?'), args.push(filter.testId));
    const runs = this.#db
      .prepare(`SELECT data FROM runs WHERE ${where.join(' AND ')}`)
      .all(...args)
      .map((row) => parse<RunRecord>(row)!);
    return paginate(runs, 'desc', page);
  }

  async latestRuns(teamId: string, limit: number): Promise<RunRecord[]> {
    // Written order is rowid order: a run is inserted once, and an update keeps its rowid.
    return this.#db
      .prepare('SELECT data FROM runs WHERE team_id = ? ORDER BY rowid DESC LIMIT ?')
      .all(teamId, limit)
      .map((row) => parse<RunRecord>(row)!);
  }

  async updateRun(run: RunRecord): Promise<void> {
    this.#write(run);
  }

  async patchRun(teamId: string, id: string, patch: RunRecordPatch, options: PatchRunOptions = {}): Promise<RunRecord | null> {
    // The status check and the write are one transaction: the API's cancel and the worker's
    // progress can race, and a cancel must stick.
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const run = await this.getRun(teamId, id);
      if (!run || options.unlessStatus?.includes(run.status)) {
        this.#db.exec('COMMIT');
        return null;
      }
      const patched: RunRecord = { ...run, ...structuredClone(patch), id, teamId };
      this.#write(patched);
      this.#db.exec('COMMIT');
      return patched;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  async putTicketQaRecord(record: TicketQaRecordRow): Promise<{ created: boolean; record: TicketQaRecordRow }> {
    // One statement: a resend that races the first write still finds exactly one row.
    const written = this.#db
      .prepare(
        'INSERT INTO ticket_qa_records (team_id, ticket_key, record_key, board, queue, recorded_at, data) VALUES (?, ?, ?, ?, ?, ?, ?) ON CONFLICT (team_id, ticket_key, record_key) DO NOTHING',
      )
      .run(record.teamId, record.key, record.recordKey, record.board, record.queue, record.recordedAt, JSON.stringify(record));
    if (Number(written.changes) > 0) return { created: true, record: structuredClone(record) };
    const row = this.#db
      .prepare('SELECT data FROM ticket_qa_records WHERE team_id = ? AND ticket_key = ? AND record_key = ?')
      .get(record.teamId, record.key, record.recordKey);
    return { created: false, record: parse<TicketQaRecordRow>(row)! };
  }

  async listTicketQaRecords(teamId: string, filter: TicketQaFilter = {}): Promise<TicketQaRecordRow[]> {
    const where = ['team_id = ?'];
    const args: Array<string | number> = [teamId];
    if (filter.board) (where.push('board = ?'), args.push(filter.board));
    if (filter.queue) (where.push('queue = ?'), args.push(filter.queue));
    if (filter.key) (where.push('ticket_key = ?'), args.push(filter.key));
    return this.#newestPerTicket<TicketQaRecordRow>('ticket_qa_records', 'recorded_at', where, args, filter.perTicket);
  }

  async appendTicketQaEvent(event: TicketQaEventRow, keep: number): Promise<{ created: boolean; event: TicketQaEventRow }> {
    const columns = [event.teamId, event.key, event.state, event.at, event.runId ?? '', event.note ?? ''];
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const written = this.#db
        .prepare('INSERT INTO ticket_qa_events (team_id, ticket_key, state, at, run_id, note, board, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT DO NOTHING')
        .run(...columns, event.board, JSON.stringify(event));
      if (Number(written.changes) === 0) {
        const row = this.#db
          .prepare('SELECT data FROM ticket_qa_events WHERE team_id = ? AND ticket_key = ? AND state = ? AND at = ? AND run_id = ? AND note = ?')
          .get(...columns);
        this.#db.exec('COMMIT');
        return { created: false, event: parse<TicketQaEventRow>(row)! };
      }
      this.#db
        .prepare(
          "DELETE FROM ticket_qa_events WHERE team_id = ? AND ticket_key = ? AND state <> 'commented' AND rowid NOT IN (SELECT rowid FROM ticket_qa_events WHERE team_id = ? AND ticket_key = ? AND state <> 'commented' ORDER BY at DESC, rowid DESC LIMIT ?)",
        )
        .run(event.teamId, event.key, event.teamId, event.key, keep);
      this.#db.exec('COMMIT');
      return { created: true, event: structuredClone(event) };
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  async listTicketQaEvents(teamId: string, filter: TicketQaEventFilter = {}): Promise<TicketQaEventRow[]> {
    const where = ['team_id = ?'];
    const args: Array<string | number> = [teamId];
    if (filter.board) (where.push('board = ?'), args.push(filter.board));
    if (filter.key) (where.push('ticket_key = ?'), args.push(filter.key));
    if (filter.state) (where.push('state = ?'), args.push(filter.state));
    if (filter.exceptState) (where.push('state <> ?'), args.push(filter.exceptState));
    if (filter.keys?.length === 0 || filter.boards?.length === 0) return [];
    if (filter.keys) (where.push(`ticket_key IN (${filter.keys.map(() => '?').join(', ')})`), args.push(...filter.keys));
    if (filter.boards) (where.push(`board IN (${filter.boards.map(() => '?').join(', ')})`), args.push(...filter.boards));
    return this.#newestPerTicket<TicketQaEventRow>('ticket_qa_events', 'at', where, args, filter.perTicket);
  }

  async addTicketQaReview(review: TicketQaReviewRow): Promise<void> {
    const { teamId, ...data } = review;
    this.#db
      .prepare('INSERT INTO ticket_qa_reviews (team_id, ticket_key, record_key, review_id, board, decision, at, run_ids, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)')
      .run(teamId, review.ticketKey, review.recordKey, review.reviewId, review.board, review.decision, review.at, JSON.stringify(review.runIds), JSON.stringify(data));
  }

  async listTicketQaReviews(teamId: string, filter: TicketQaReviewFilter = {}): Promise<TicketQaReview[]> {
    if (filter.boards?.length === 0) return [];
    const where = ['team_id = ?'];
    const args: string[] = [teamId];
    if (filter.ticketKey) (where.push('ticket_key = ?'), args.push(filter.ticketKey));
    if (filter.recordKey) (where.push('record_key = ?'), args.push(filter.recordKey));
    if (filter.runId) (where.push('EXISTS (SELECT 1 FROM json_each(run_ids) WHERE value = ?)'), args.push(filter.runId));
    if (filter.boards) (where.push(`board IN (${filter.boards.map(() => '?').join(', ')})`), args.push(...filter.boards));
    return this.#db
      .prepare(`SELECT data FROM ticket_qa_reviews WHERE ${where.join(' AND ')} ORDER BY at DESC, rowid DESC`)
      .all(...args)
      .map((row) => parse<TicketQaReview>(row)!);
  }

  async addCheckpoint(row: TicketCheckpointRow): Promise<void> {
    const { teamId, ...data } = row;
    this.#db
      .prepare('INSERT INTO ticket_checkpoints (team_id, checkpoint_id, key, cycle, at, data) VALUES (?, ?, ?, ?, ?, ?)')
      .run(teamId, row.checkpointId, row.key, row.cycle, row.at, JSON.stringify(data));
  }

  async listCheckpoints(teamId: string, filter: CheckpointFilter): Promise<TicketCheckpoint[]> {
    if (filter.keys?.length === 0) return [];
    const where = ['team_id = ?'];
    const args: string[] = [teamId];
    if (filter.key) (where.push('key = ?'), args.push(filter.key));
    if (filter.keys) (where.push(`key IN (${filter.keys.map(() => '?').join(', ')})`), args.push(...filter.keys));
    if (filter.cycle !== undefined) (where.push('cycle = ?'), args.push(filter.cycle));
    const ranked = `SELECT data, at, rowid AS seq, ROW_NUMBER() OVER (PARTITION BY key ORDER BY at DESC, rowid DESC) AS n FROM ticket_checkpoints WHERE ${where.join(' AND ')}`;
    const sql = filter.latestOnly ? `SELECT data FROM (${ranked}) WHERE n = 1 ORDER BY at DESC, seq DESC` : `SELECT data FROM (${ranked}) ORDER BY at DESC, seq DESC`;
    return this.#db
      .prepare(sql)
      .all(...args)
      .map((row) => parse<TicketCheckpoint>(row)!);
  }

  async listBoards(teamId: string): Promise<BoardEntry[]> {
    return this.#db
      .prepare('SELECT data FROM boards WHERE team_id = ? ORDER BY key')
      .all(teamId)
      .map((row) => parse<BoardEntry>(row)!);
  }

  async putBoard(teamId: string, entry: BoardEntry, change: SettingsChange): Promise<void> {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db
        .prepare('INSERT INTO boards (team_id, key, data) VALUES (?, ?, ?) ON CONFLICT (team_id, key) DO UPDATE SET data = excluded.data')
        .run(teamId, entry.key, JSON.stringify(entry));
      this.#writeSettingsChange(teamId, change);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  async getAppMap(teamId: string, app: string): Promise<AppMap | undefined> {
    return parse<AppMap>(this.#db.prepare('SELECT data FROM app_maps WHERE team_id = ? AND app = ?').get(teamId, app));
  }

  async putAppMap(map: AppMap, expectVersion: number | null): Promise<boolean> {
    // One statement: the version is checked and the map written in the same step, so of two writers from one read only one changes a row.
    const data = JSON.stringify(map);
    const written =
      expectVersion === null
        ? this.#db.prepare('INSERT INTO app_maps (team_id, app, version, data) VALUES (?, ?, ?, ?) ON CONFLICT (team_id, app) DO NOTHING').run(map.teamId, map.app, map.version, data)
        : this.#db.prepare('UPDATE app_maps SET version = ?, data = ? WHERE team_id = ? AND app = ? AND version = ?').run(map.version, data, map.teamId, map.app, expectVersion);
    return Number(written.changes) > 0;
  }

  async addAppMapChange(teamId: string, app: string, change: AppMapChange): Promise<boolean> {
    const written = this.#db
      .prepare('INSERT INTO app_map_changes (team_id, app, change_id, at, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT (team_id, app, change_id) DO NOTHING')
      .run(teamId, app, change.id, change.at, JSON.stringify(change));
    return Number(written.changes) > 0;
  }

  async getAppMapChange(teamId: string, app: string, id: string): Promise<AppMapChange | undefined> {
    return parse<AppMapChange>(this.#db.prepare('SELECT data FROM app_map_changes WHERE team_id = ? AND app = ? AND change_id = ?').get(teamId, app, id));
  }

  async listAppMapChanges(teamId: string, app: string, limit: number): Promise<AppMapChange[]> {
    return this.#db
      .prepare('SELECT data FROM app_map_changes WHERE team_id = ? AND app = ? ORDER BY rowid DESC LIMIT ?')
      .all(teamId, app, Math.max(0, limit))
      .map((row) => parse<AppMapChange>(row)!);
  }

  async getSettings(teamId: string): Promise<TeamSettings | undefined> {
    return parse<TeamSettings>(this.#db.prepare('SELECT data FROM team_settings WHERE team_id = ?').get(teamId));
  }

  async putSettings(teamId: string, settings: TeamSettings, change: SettingsChange): Promise<void> {
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db
        .prepare('INSERT INTO team_settings (team_id, data) VALUES (?, ?) ON CONFLICT (team_id) DO UPDATE SET data = excluded.data')
        .run(teamId, JSON.stringify(settings));
      this.#writeSettingsChange(teamId, change);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  async putSettingsChange(teamId: string, change: SettingsChange): Promise<void> {
    this.#writeSettingsChange(teamId, change);
  }

  async listSettingsChanges(teamId: string, limit: number): Promise<SettingsChange[]> {
    return this.#db
      .prepare('SELECT data FROM settings_changes WHERE team_id = ? ORDER BY rowid DESC LIMIT ?')
      .all(teamId, limit)
      .map((row) => parse<SettingsChange>(row)!);
  }

  async addWouldRefuse(row: WouldRefuse & { teamId: string }): Promise<void> {
    const { teamId, ...refuse } = row;
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      this.#db.prepare('INSERT INTO lifecycle_would_refuse (team_id, at, guard, board, data) VALUES (?, ?, ?, ?, ?)').run(teamId, refuse.at, refuse.guard, refuse.board, JSON.stringify(refuse));
      // Written order is rowid order: drop the team's rows older than its newest `kept`.
      this.#db
        .prepare('DELETE FROM lifecycle_would_refuse WHERE team_id = ? AND rowid <= (SELECT rowid FROM lifecycle_would_refuse WHERE team_id = ? ORDER BY rowid DESC LIMIT 1 OFFSET ?)')
        .run(teamId, teamId, this.#wouldRefuseKept);
      this.#db.exec('COMMIT');
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  async listWouldRefuse(teamId: string, filter: WouldRefuseFilter): Promise<WouldRefuse[]> {
    const where = ['team_id = ?'];
    const params: Array<string | number> = [teamId];
    if (filter.since !== undefined) (where.push('at >= ?'), params.push(filter.since));
    if (filter.guard !== undefined) (where.push('guard = ?'), params.push(filter.guard));
    if (filter.board !== undefined) (where.push('board = ?'), params.push(filter.board));
    return this.#db
      .prepare(`SELECT data FROM lifecycle_would_refuse WHERE ${where.join(' AND ')} ORDER BY at DESC, rowid DESC LIMIT ?`)
      .all(...params, filter.limit)
      .map((row) => parse<WouldRefuse>(row)!);
  }

  async getSeenLifecycle(teamId: string, key: string): Promise<SeenLifecycle | undefined> {
    return parse<SeenLifecycle>(this.#db.prepare('SELECT data FROM ticket_lifecycle_seen WHERE team_id = ? AND key = ?').get(teamId, key));
  }

  async putSeenLifecycle(teamId: string, key: string, seen: SeenLifecycle): Promise<void> {
    this.#db
      .prepare('INSERT INTO ticket_lifecycle_seen (team_id, key, data) VALUES (?, ?, ?) ON CONFLICT (team_id, key) DO UPDATE SET data = excluded.data')
      .run(teamId, key, JSON.stringify(seen));
  }

  async putKnowledgeItem(row: KnowledgeRow): Promise<void> {
    const { teamId, contentSha, ...item } = row;
    try {
      this.#db
        .prepare('INSERT INTO knowledge_items (team_id, id, kind, key, version, content_sha, at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .run(teamId, item.id, item.kind, item.key, item.version, contentSha, item.recordedAt, JSON.stringify(item));
    } catch (error) {
      if (isTaken(error)) throw new KnowledgeVersionTaken();
      throw error;
    }
  }

  async listKnowledgeItems(teamId: string, filter: KnowledgeFilter): Promise<Array<KnowledgeItem & { contentSha: string }>> {
    if (filter.kinds?.length === 0) return [];
    const where = ['team_id = ?'];
    const args: Array<string | number> = [teamId];
    // The row is the highest version of its (kind, key): the filters below narrow those, not every version.
    if (filter.latestOnly) where.push('version = (SELECT MAX(k.version) FROM knowledge_items k WHERE k.team_id = knowledge_items.team_id AND k.kind = knowledge_items.kind AND k.key = knowledge_items.key)');
    if (filter.kinds) (where.push(`kind IN (${filter.kinds.map(() => '?').join(', ')})`), args.push(...filter.kinds));
    if (filter.key !== undefined) (where.push('key = ?'), args.push(filter.key));
    // instr is case-sensitive and has no wildcards: a prefix is exactly the characters given.
    if (filter.keyPrefix) (where.push('instr(key, ?) = 1'), args.push(filter.keyPrefix));
    if (filter.q) (where.push("(instr(lower(json_extract(data, '$.title')), lower(?)) > 0 OR instr(lower(key), lower(?)) > 0)"), args.push(filter.q, filter.q));
    const limit = filter.limit === undefined ? '' : ' LIMIT ?';
    if (filter.limit !== undefined) args.push(Math.max(0, filter.limit));
    return this.#db
      .prepare(`SELECT data, content_sha FROM knowledge_items WHERE ${where.join(' AND ')} ORDER BY rowid DESC${limit}`)
      .all(...args)
      .map(knowledgeOf);
  }

  async latestKnowledgeItem(teamId: string, kind: KnowledgeKind, key: string): Promise<(KnowledgeItem & { contentSha: string }) | undefined> {
    const row = this.#db.prepare('SELECT data, content_sha FROM knowledge_items WHERE team_id = ? AND kind = ? AND key = ? ORDER BY version DESC LIMIT 1').get(teamId, kind, key);
    return row ? knowledgeOf(row) : undefined;
  }

  async getKnowledgeSync(teamId: string, source: string): Promise<KnowledgeSync | undefined> {
    return parse<KnowledgeSync>(this.#db.prepare('SELECT data FROM knowledge_sync WHERE team_id = ? AND source = ?').get(teamId, source));
  }

  async putKnowledgeSync(teamId: string, sync: KnowledgeSync): Promise<void> {
    this.#db
      .prepare('INSERT INTO knowledge_sync (team_id, source, data) VALUES (?, ?, ?) ON CONFLICT (team_id, source) DO UPDATE SET data = excluded.data')
      .run(teamId, sync.source, JSON.stringify(sync));
  }

  async createTask(row: JudgmentTaskRow): Promise<{ created: boolean; task: JudgmentTask }> {
    const { teamId, ...task } = row;
    // One statement: two opens of the same task at once still leave one row, and the loser reads it back.
    const written = this.#db
      .prepare('INSERT INTO judgment_tasks (team_id, task_id, workflow_id, kind, board, status, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT (team_id, task_id) DO NOTHING')
      .run(teamId, task.taskId, task.workflowId, task.kind, task.board, task.status, task.createdAt, JSON.stringify(task));
    if (Number(written.changes) > 0) return { created: true, task: structuredClone(task) };
    return { created: false, task: (await this.getTask(teamId, task.taskId))! };
  }

  async getTask(teamId: string, taskId: string): Promise<JudgmentTask | undefined> {
    return parse<JudgmentTask>(this.#db.prepare('SELECT data FROM judgment_tasks WHERE team_id = ? AND task_id = ?').get(teamId, taskId));
  }

  async listTasks(teamId: string, filter: TaskFilter): Promise<JudgmentTask[]> {
    if (filter.statuses?.length === 0) return [];
    const where = ['team_id = ?'];
    const args: Array<string | number> = [teamId];
    if (filter.statuses) (where.push(`status IN (${filter.statuses.map(() => '?').join(', ')})`), args.push(...filter.statuses));
    if (filter.kind) (where.push('kind = ?'), args.push(filter.kind));
    if (filter.board !== undefined) (where.push('board = ?'), args.push(filter.board));
    if (filter.workflowId !== undefined) (where.push('workflow_id = ?'), args.push(filter.workflowId));
    const limit = filter.limit === undefined ? '' : ' LIMIT ?';
    if (filter.limit !== undefined) args.push(Math.max(0, filter.limit));
    return this.#db
      .prepare(`SELECT data FROM judgment_tasks WHERE ${where.join(' AND ')} ORDER BY created_at, rowid${limit}`)
      .all(...args)
      .map((row) => parse<JudgmentTask>(row)!);
  }

  async updateTask(teamId: string, task: JudgmentTask, expect: { status: JudgmentTask['status']; updatedAt: string }): Promise<boolean> {
    // One statement: the status and updatedAt are checked and the task replaced in the same step, so of two writers from one read only one changes a row.
    const written = this.#db
      .prepare("UPDATE judgment_tasks SET status = ?, data = ? WHERE team_id = ? AND task_id = ? AND status = ? AND json_extract(data, '$.updatedAt') = ?")
      .run(task.status, JSON.stringify(task), teamId, task.taskId, expect.status, expect.updatedAt);
    return Number(written.changes) > 0;
  }

  async putSnapshotRows(teamId: string, board: string, at: string, rows: readonly TicketSnapshotRow[]): Promise<BoardSnapshotResult> {
    // One transaction, taken for writing at once: the board's rows are read and written with no other writer between.
    this.#db.exec('BEGIN IMMEDIATE');
    try {
      const stored = this.#db
        .prepare('SELECT data FROM ticket_snapshots WHERE team_id = ? AND board = ?')
        .all(teamId, board)
        .map((row) => parse<TicketSnapshotRow>(row)!);
      const { writes, ...result } = planSnapshot(board, at, stored, rows);
      const write = this.#db.prepare(
        'INSERT INTO ticket_snapshots (team_id, key, board, at, data) VALUES (?, ?, ?, ?, ?) ON CONFLICT (team_id, key) DO UPDATE SET board = excluded.board, at = excluded.at, data = excluded.data',
      );
      for (const row of writes) write.run(teamId, row.key, row.board, row.at, JSON.stringify(row));
      this.#db.exec('COMMIT');
      return result;
    } catch (error) {
      this.#db.exec('ROLLBACK');
      throw error;
    }
  }

  async listSnapshotRows(teamId: string, filter: SnapshotFilter): Promise<TicketSnapshotRow[]> {
    if (filter.boards?.length === 0 || filter.keys?.length === 0) return [];
    const where = ['team_id = ?'];
    const args: string[] = [teamId];
    if (filter.boards) (where.push(`board IN (${filter.boards.map(() => '?').join(', ')})`), args.push(...filter.boards));
    if (filter.keys) (where.push(`key IN (${filter.keys.map(() => '?').join(', ')})`), args.push(...filter.keys));
    // Gone is in the row's document, not a column: the rows are read and the gone ones left out here, the same in all three stores.
    const rows = this.#db
      .prepare(`SELECT data FROM ticket_snapshots WHERE ${where.join(' AND ')} ORDER BY key`)
      .all(...args)
      .map((row) => parse<TicketSnapshotRow>(row)!);
    return filter.includeGone ? rows : rows.filter((row) => !row.gone);
  }

  /** Newest `time` first, the last written first among equals; at most `limit` a ticket when it is set. */
  #newestPerTicket<T>(table: string, time: string, where: string[], args: Array<string | number>, limit: number | undefined): T[] {
    const ranked = `SELECT data, ${time} AS t, rowid AS seq, ROW_NUMBER() OVER (PARTITION BY ticket_key ORDER BY ${time} DESC, rowid DESC) AS n FROM ${table} WHERE ${where.join(' AND ')}`;
    const sql = limit === undefined ? `SELECT data FROM (${ranked}) ORDER BY t DESC, seq DESC` : `SELECT data FROM (${ranked}) WHERE n <= ? ORDER BY t DESC, seq DESC`;
    return this.#db
      .prepare(sql)
      .all(...(limit === undefined ? args : [...args, limit]))
      .map((row) => parse<T>(row)!);
  }

  #writeSettingsChange(teamId: string, change: SettingsChange): void {
    this.#db.prepare('INSERT INTO settings_changes (team_id, change_id, at, data) VALUES (?, ?, ?, ?)').run(teamId, change.changeId, change.at, JSON.stringify(change));
  }

  #write(run: RunRecord): void {
    this.#db
      .prepare('UPDATE runs SET status = ?, project_id = ?, test_id = ?, data = ? WHERE id = ? AND team_id = ?')
      .run(run.status, run.projectId ?? null, run.testId ?? null, JSON.stringify(run), run.id, run.teamId);
  }
}
