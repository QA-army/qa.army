// Names for the generated contract types. Regenerate tester-army-v1.d.ts with `pnpm --filter @qa-army-platform/contracts spec:types`.
import type { components, paths } from './tester-army-v1.d.ts';

type Schemas = components['schemas'];

export type ErrorResponse = Schemas['ErrorResponse'];
export type ProjectDetail = Schemas['ProjectDetail'];
export type TestSettings = Schemas['TestSettings'];
export type TestStep = Schemas['TestStep'];
export type TestDefinition = Schemas['TestDefinition'];
export type TestDetail = Schemas['TestDetail'];
export type RunResponse = Schemas['RunResponse'];
export type TestOutput = Schemas['TestOutput'];
export type StepResult = Schemas['StepResult'];

type JsonBody<T> = T extends { content: { 'application/json': infer B } } ? B : never;

export type MeResponse = JsonBody<paths['/v1/me']['get']['responses'][200]>;
export type CreateProjectRequest = JsonBody<paths['/v1/projects']['post']['requestBody']>;
export type ProjectListResponse = JsonBody<paths['/v1/projects']['get']['responses'][200]>;
export type CreateTestRequest = JsonBody<paths['/v1/tests']['post']['requestBody']>;
export type UpdateTestRequest = JsonBody<paths['/v1/tests/{testId}']['patch']['requestBody']>;
export type TestListResponse = JsonBody<paths['/v1/tests']['get']['responses'][200]>;
export type TriggerRunRequest = NonNullable<JsonBody<NonNullable<paths['/v1/tests/{testId}/runs']['post']['requestBody']>>>;
export type TriggerRunResponse = JsonBody<paths['/v1/tests/{testId}/runs']['post']['responses'][202]>;
export type RunListResponse = Schemas['RunListResponse'];
export type DiscoveryRunRequest = Schemas['DiscoveryRunRequest'];
export type DiscoveryRunResponse = Schemas['DiscoveryRunResponse'];

// ---- Our extensions ----

export type ScreenMove = 'act' | 'relaunch' | 'swipe' | 'login' | 'assert';
/** What grouped a screen's captures, strongest first: app element ids, control labels, layout shape, or a swipe that matched nothing. */
export type ScreenBasis = 'testids' | 'labels' | 'shape' | 'continuity';

/** screens.json: every screen read a run's generic test took, parsed and scrubbed (runs/e2e/screen-tree.ts). */
export interface ScreensFile {
  version: 1;
  source: 'uiautomator2';
  captures: Array<{
    index: number; position: number; shot: string; planStep: number; move: ScreenMove; title: string; setup: boolean;
    capturedAt: string; readMs: number; truncated?: boolean;
    missing?: 'timeout' | 'slow-stop' | 'budget' | 'failed' | 'too-big' | 'not-text' | 'unreadable';
    /** Document order: [depth, class, id, name, text, [x, y, w, h] | null, flags "csepxkdf", package where it differs from the parent's, else '']; null when missing. */
    nodes: Array<[number, string, string, string, string, [number, number, number, number] | null, string, string]> | null;
  }>;
}

/** Why a capture has no tree: its read's error, or what the worker found when it kept the read. */
export type ScreenMissing = NonNullable<ScreensFile['captures'][number]['missing']>;

/** One screen a run visited: the captures grouped as one, with the cross-run key the app map matches on. */
export interface ScreengraphScreen {
  /** 's1'… in first-visit order (run-local). */
  id: string;
  /** 'k1-<16 hex>' (ids, labels) or 'k1w-<16 hex>' (shape): the cross-run key the app map matches on, from the basis, core, nav and pkgs. */
  key: string;
  /** The basis the key was made on (never continuity): what the app map compares the anchors as. */
  keyBasis: Exclude<ScreenBasis, 'continuity'>;
  anchors: string[]; nav: string[]; pkgs: string[]; basis: ScreenBasis;
  name: string; nameFrom: 'known' | 'step';
  example: { shot: string; position: number };
  visits: Array<{ index: number; position: number; planStep: number; title: string; shot: string; state: string }>;
  stays: number; setupOnly: boolean;
  landmarks: { entry: boolean; terminal: boolean };
}

/** One action that took the phone from one screen to another, with every time the run took it. */
export interface ScreengraphMove {
  /** `${from}->${to}|${move}|${label}`: per action; grouped by (from, to) only on display. */
  key: string;
  from: string; to: string; move: ScreenMove; label: string; firstVisit: boolean;
  taken: Array<{ index: number; position: number; planStep: number; shot: string; untracked: number; window: { fromMs: number | null; toMs: number | null } }>;
}

/** screengraph.json: one run's screens and the moves between them, built once after the run (runs/screengraph.ts). */
export interface Screengraph {
  version: 1;
  runId: string; projectId: string | null; testId: string | null;
  identity: { algorithm: 'qa-army-tree'; version: 1; names: 1 };
  scope: { platform: 'android' | 'web' | 'ios' | 'desktop'; app: string | null; appVersion: string | null; build: string | null; device: string | null; os: string | null };
  coverage: {
    captures: number; tracked: number;
    missing: Array<{ position: number; planStep: number; title: string; why: ScreenMissing }>;
    stopped: { position: number; planStep: number; reason: 'slow-stop' | 'timeout' | 'budget'; ms: number | null } | null;
  };
  screens: ScreengraphScreen[];
  moves: ScreengraphMove[];
  start: { to: string; positions: number[]; planSteps: number[]; label: string } | null;
  end: { from: string; failed: boolean; position: number | null; title: string | null; shot: string | null } | null;
  /** steps.json and screens.json with the sha256 each had: the graph can be rebuilt and compared. */
  inputs: Array<{ name: string; sha256: string }>;
  builtAt: string;
}

/**
 * The Maestro flow a test runs, kept in TestSettings.maestro. The spec's TestSettings allows
 * extra keys, so this round-trips through the contract; the real tester.army ignores it. Only
 * MaestroEngine reads it, and it does the real validation.
 */
/**
 * A test's settings.e2e: an e2e test as QA.army-Soldier writes it, <journey>.e2e.ts with a
 * <journey>.contract.json beside it (its Kape set, criteria and negatives). Only the shape is
 * checked when it's read; the e2e engine checks the values.
 */
export interface E2eBinding {
  /** The test file, relative to e2e/mobile, e.g. tests/nightly/login.e2e.ts. */
  test: string;
  /** The Kape set for the mock lane. Unset: the contract's "set". */
  kapeSet?: string;
}

/**
 * What one Verify (assert) step is judged from, beyond its screenshot. `position` is the step's 1-based
 * place among the test's steps as stored. A Verify judges from the screenshot alone unless `dom` is true,
 * which lets it read the element tree too. `explore` scrolls to find what the claim is about, then
 * judges the screen it ends on: for content below the fold. `logs` asks for a device-log check of the
 * step after the run. Stored on the test as settings.verify.
 */
export interface VerifyEvidence {
  position: number;
  dom?: boolean;
  explore?: boolean;
  logs?: { match: string; expect: 'present' | 'absent' };
}

/**
 * The phones a run may ask for, by name: never a device farm's own capabilities. `pixel-8` (a
 * standard phone, 412 dp wide) is the default; `galaxy-a11` is a small phone (360 dp wide), for a
 * ticket about small screens; `galaxy-tab-s8` is an 11-inch tablet. The device farm adapter maps each
 * to its own device (backend/src/devices/browserstack/farm.ts BROWSERSTACK_DEVICES).
 */
export const DEVICE_PROFILES = ['pixel-8', 'galaxy-a11', 'galaxy-tab-s8'] as const;
export type DeviceProfile = (typeof DEVICE_PROFILES)[number];
/** The phone a run gets when it names none: the one every run had before runs could choose. */
export const DEFAULT_DEVICE_PROFILE: DeviceProfile = 'pixel-8';

/**
 * The real-phone farms a run may ask for, by name. `browserstack` is the default, and every run had it
 * before runs could choose; `aws-device-farm` is AWS Device Farm's public real devices (no TEST network:
 * private devices in our VPC come later), for `cli` runs only. A farm's own device names never leave its adapter: the run asks for a profile (DEVICE_PROFILES).
 */
export const DEVICE_FARMS = ['browserstack', 'aws-device-farm'] as const;
export type DeviceFarmName = (typeof DEVICE_FARMS)[number];
/** The farm a run gets when it names none. */
export const DEFAULT_DEVICE_FARM: DeviceFarmName = 'browserstack';

/**
 * POST /v1/x/boards/{board}/runs: one plain-language test for a board's project, as QA.army-Soldier's tool,
 * soldier-lane, qaarmy create-and-run or a developer's remote agent sends it. `ticket` is the Jira key it
 * tests. `tunnel` is the BrowserStack Local tunnel its phone goes through, `qa-army-platform-<name>` (the
 * developer's own, which qaarmy sends); the run keeps it as `input.tunnel`. For QA.army-Soldier's sources the API
 * ignores it and uses its own. With source `agent` it is required: the tunnel of the developer who built
 * the agent, which the agent is told and sends with every run. `agent` is the remote agent's name,
 * `^[a-z][a-z0-9-]{2,30}$`: required with source `agent` and refused with any other. The test keeps it
 * as `settings.agent`, and an agent has at most one run queued or running (409 `agent_busy`).
 * `device` is the phone the run asks for, from any source (DEVICE_PROFILES; absent: the default); the
 * run keeps it as `input.deviceProfile`, and `input.device` says the phone the session actually ran on.
 * `farm` is the device farm the run asks for, DEVICE_FARMS (absent: BrowserStack); the run keeps it as
 * `input.farm`. `aws-device-farm` is for source `cli` only, and its phone reaches no TEST login, so its run
 * has no setup and a test with a login step is refused. `strictReplay`, from any source, runs e2e with
 * `--strict-cache`: a recording that no longer replays ends the run `REPLAY_STALE` (no verdict, not
 * retried) instead of handing the step to the model, and the run never writes the cache. The run keeps
 * it as `input.strictReplay` when true; anything but true or false is a 400.
 */
export interface BoardRunRequest {
  app: 'arcade-android-test' | 'storefront-android-test';
  test: { title: string; steps: Array<{ type: 'act' | 'assert'; title: string }>; verify?: VerifyEvidence[] };
  source: 'soldier' | 'soldier-lane' | 'cli' | 'agent';
  agent?: string;
  ticket?: string;
  tunnel?: string;
  device?: DeviceProfile;
  farm?: DeviceFarmName;
  strictReplay?: boolean;
}

/** 202: the run is queued. `reused`: an identical stored test was run, rather than a new one made. */
export interface BoardRunResponse {
  runId: string;
  testId: string;
  projectId: string;
  reused: boolean;
}

/** 422: the test breaks a draft rule, so nothing was made or run. Each problem names the step and the kind of data, never its text. */
export interface DraftRefusedResponse {
  error: 'draft_refused';
  problems: string[];
}

/** Why e2e kept a check's screenshot from the judge (its step's visionDegraded). */
export type VisionDegradation = 'PIXEL_TAINTED' | 'MASKING_UNPROVEN' | 'UNSUPPORTED_CAPABILITY';

/** What a check (agent.assert, waitFor, extract) read the device's logs for: the lines it counted, and whether that held. */
export interface LogCheck {
  match: string;
  expect: 'present' | 'absent';
  /** Lines whose time fell in the window, matching or not: a check is kept only when it read some. */
  inWindow: number;
  found: number;
  held: boolean;
  /** The step's window, ISO, as the lines were counted in it. */
  window: { from: string; to: string };
  lines: string[];
}

/**
 * Where a substep row came from, as steps.json keeps it: one of e2e's event kinds, or a row of ours (a
 * note on the report, the step's recording, a check's verdict).
 */
export type StoredSubstepSource = 'model' | 'engine' | 'observation' | 'poll' | 'policy' | 'schema' | 'navigation' | 'tool-proposal' | 'other' | 'cache' | 'report' | 'check';

/** A row's source on the run page: a stored one, or one of the two rows the API builds when the page is read (a Verify's log check, another attempt). */
export type SubstepSource = StoredSubstepSource | 'logs' | 'attempt';
export const SUBSTEP_SOURCES: readonly SubstepSource[] = ['model', 'engine', 'observation', 'poll', 'policy', 'schema', 'navigation', 'tool-proposal', 'other', 'cache', 'report', 'check', 'logs', 'attempt'];

/**
 * A row's tag on the run page, in a developer's words, which the API sends with each row's source
 * (backend/src/views/run-page.ts): an engine event is an action e2e ran, a schema event a reply it
 * refused, the cache its recording of the step.
 */
export type SubstepTag = 'model' | 'action' | 'screen' | 'poll' | 'policy' | 'reply' | 'app' | 'tool' | 'e2e' | 'replay' | 'report' | 'check' | 'log' | 'attempt';
export const SUBSTEP_TAGS: readonly SubstepTag[] = ['model', 'action', 'screen', 'poll', 'policy', 'reply', 'app', 'tool', 'e2e', 'replay', 'report', 'check', 'log', 'attempt'];

/**
 * What e2e recorded on a substep beside its words, each only when the row has it: steps.json keeps
 * them on each activity, and the run page's events carry them as safePayload keys (source, code,
 * took_ms, tokens, reasoning, decision). A row kept before e2e's events each had one has none.
 */
export interface SubstepRecord {
  source?: StoredSubstepSource;
  /** e2e's code for it, e.g. LOCATOR_NOT_FOUND or MASKING_UNPROVEN. */
  code?: string;
  /** How long it took, in milliseconds. A model call's is its reply. */
  tookMs?: number;
  /** A model call's tokens, in and out. */
  tokens?: { input: number; output: number };
  /** Prompt-cache read tokens reported for this model call. */
  cacheReadTokens?: number;
  /** Prompt-cache write tokens reported for this model call. */
  cacheWriteTokens?: number;
  /** Redacted summary of how the screen changed after this step. */
  screenDiff?: string;
  /** Live in-flight phase streamed from e2e StepProgress before the step settles. */
  liveActivity?: 'observe' | 'model' | 'action' | 'replay';
  /** A model call's thinking, as e2e recorded it, scrubbed before it is kept. */
  reasoning?: string;
  /** A policy's decision. */
  decision?: 'allowed' | 'denied';
  /** A model call's tool calls, in the order it made them: each tool's name, its arguments and what came back, scrubbed and cut short. */
  tools?: SubstepToolCall[];
  /** A lookup in what QA.army remembers: a recording of an earlier run of this step, or the Project's memory. */
  memory?: SubstepMemory;
  /** A switch the run made on its own: from replaying a recording to the agent, or a policy that changed what the model may see. */
  policy?: SubstepPolicy;
  /** A step that waits on a person, by its capability id in docs/capabilities.md (platform), with what was asked and what came of it. */
  hitl?: SubstepHitl;
}

export interface SubstepToolCall {
  name: string;
  /** The call's arguments as e2e reported them, scrubbed, at most 300 characters. */
  args?: string;
  /** What came back, scrubbed, at most 300 characters. */
  result?: string;
}

export interface SubstepMemory {
  source: 'replay' | 'project';
  /** What was looked up, in words. */
  query?: string;
  /** How many entries were found (recorded actions for a replay). */
  found?: number;
  /** Whether the run used what it found. */
  used: boolean;
}

export interface SubstepPolicy {
  name: string;
  from?: string;
  to?: string;
  reason?: string;
}

export type SubstepHitlOutcome = 'waiting' | 'answered' | 'skipped' | 'timed_out';

export interface SubstepHitl {
  /** A capability id from the catalog, such as hitl.otp.provide. */
  capabilityId: string;
  ask: string;
  options?: string[];
  outcome: SubstepHitlOutcome;
  waitedMs?: number;
}

/** A LogCheck in exactly its shape: how the API reads log-checks.json and the run page reads a row's log_check. */
export function isLogCheck(value: unknown): value is LogCheck {
  const check = value as Partial<LogCheck> | null;
  return (
    typeof check === 'object' &&
    check !== null &&
    typeof check.match === 'string' &&
    (check.expect === 'present' || check.expect === 'absent') &&
    Number.isSafeInteger(check.inWindow) &&
    Number.isSafeInteger(check.found) &&
    typeof check.held === 'boolean' &&
    typeof check.window?.from === 'string' &&
    typeof check.window?.to === 'string' &&
    Array.isArray(check.lines) &&
    check.lines.every((line) => typeof line === 'string')
  );
}

/**
 * What a check judged from: the screenshot (false when e2e withheld it, then `degraded` says why), the
 * element tree (false when the check saw the screenshot alone), and the device's logs when it read them.
 */
export interface JudgedFrom {
  screenshot: boolean;
  dom: boolean;
  degraded: VisionDegradation | null;
  logs: LogCheck | null;
}

/**
 * QA.army-Soldier's ticket queues: verify, a Ready for Testing ticket; reproduce, an open Bug; regress, a Story
 * that reached Done lately, re-checked on today's TEST build.
 */
export type TicketQaQueue = 'verify' | 'reproduce' | 'regress';
/** A QA record's verdict, as QA.army-Soldier's qa_record_result works it out from the API's runs. */
export type TicketQaVerdict = 'PASS' | 'FAILED' | 'BLOCKED' | 'SKIPPED';
/** Where an acceptance criterion came from, and what the runs showed about it. */
export type TicketQaAcSource = 'ticket' | 'epic' | 'feature' | 'soldier';
export type TicketQaAcResult = 'met' | 'not-met' | 'not-reached' | 'not-tested';

/** A Jira issue a ticket's criteria were written from: its epic or its feature. */
export interface TicketQaContext {
  key: string;
  summary: string;
}

export interface TicketQaCriterion {
  /** e.g. "AC1", unique in the record. */
  id: string;
  text: string;
  source: TicketQaAcSource;
  result: TicketQaAcResult;
  /** The runs that checked it. */
  runIds: string[];
  /** The Jira issue its text came from (the ticket's, its epic's or its feature's); with `quote`, left out for a `soldier` criterion. */
  sourceKey?: string;
  /** The words of that issue the criterion is written from, 1 to 300 characters. */
  quote?: string;
  /**
   * The Verify step that decided it: a run of the record's runIds and the step's 1-based position in the
   * test as written (the run page's, and `settings.verify`'s). When present, the API derives `result`
   * from that run's stored step and refuses a record that says otherwise (422 criterion_disagrees).
   */
  decidedBy?: TicketQaDecidedBy;
}

/** The Verify step a criterion was decided by. */
export interface TicketQaDecidedBy {
  runId: string;
  step: number;
}

/** A Jira issue's text a record's criteria were read from, and its sha256 when QA.army-Soldier read it. */
export interface TicketQaSource {
  level: 'ticket' | 'epic' | 'feature';
  key: string;
  sha256: string;
}

/**
 * A run QA.army-Soldier replaced with a rewritten test (an assert made before the page loaded, say): it stays in
 * the record's runIds, but the verdict, `reached` and the outcome are the other runs'.
 */
export interface TicketQaSuperseded {
  runId: string;
  /** One line, 1 to 200 characters: why it doesn't count. */
  reason: string;
}

/**
 * POST /v1/x/tickets/{key}/records: one QA attempt on a Jira ticket, as QA.army-Soldier's qa_record_result
 * writes it to soldier-findings. Exactly these fields (commentary may be left out). `reached`: the runs
 * got to the ticket's check (for a bug, the bug's): a FAILED that didn't is "couldn't reach". With no
 * criterion met or not-met nothing was reached: reached true is a 400, and a stored FAILED or PASS like
 * that reads as blocked. With no criterion not-met nothing failed to hold: wording starting "reproduced
 * on TEST" or "regression:" is a 400, and a stored reproduce or regress FAILED like that reads as
 * notReproduced or verified.
 */
export interface TicketQaRecordRequest {
  board: string;
  queue: TicketQaQueue;
  /** Jira's statuscategorychangedate when the record was made; empty when Jira gave none. */
  cycle: string;
  summary: string;
  epic: TicketQaContext | null;
  feature: TicketQaContext | null;
  /** 1 to 20; a skip's are "not-tested". */
  acceptanceCriteria: TicketQaCriterion[];
  verdict: TicketQaVerdict;
  /** The friendly phrase, e.g. "reproduced on TEST" or "regression: … no longer holds on TEST build 10.4.0". */
  wording: string;
  reached: boolean;
  /** Every run of the record, superseded ones included. */
  runIds: string[];
  /** The issues the criteria were read from (at most 3, one per level); left out by an older QA.army-Soldier. */
  sources?: TicketQaSource[];
  /** At most 10, each a run of runIds, and never all of them; left out when none. */
  superseded?: TicketQaSuperseded[];
  /** 12 lower-case hex: the same one again for the ticket is a no-op. */
  recordKey: string;
  findingsUrl: string;
  commentary?: string;
  recordedAt: string;
  source: 'soldier';
  /**
   * Which knowledge QA.army-Soldier read before this judgment (GET /v1/x/knowledge/context): the context's digest and
   * item ids, and when it was read. Left out by a record that read none; the overview says "No knowledge
   * read" for it, and with `settings.knowledge.required` the API refuses the record (422 `knowledge_missing`).
   */
  knowledgeContext?: KnowledgeContextRef;
  /**
   * What the record's outcome is, said outright: the TEST build is behind the ticket, a regress check
   * found a regression, or one that was flaky; `none` for none of them. With a hint the outcome never
   * reads the wording; a record without one keeps the wording rules (backend/src/views/ticket-qa.ts).
   */
  outcomeHint?: OutcomeHint;
}

/** A stored record: the request, its ticket key, and when the API took it. */
export interface TicketQaRecord extends Omit<TicketQaRecordRequest, 'commentary' | 'superseded'> {
  key: string;
  commentary: string;
  /** [] when the record named none. */
  superseded: TicketQaSuperseded[];
  /**
   * The ticket's latest record of the same cycle when this one was written: the records of a cycle form one chain,
   * newest last. Left out on a cycle's first record (and on one written before records were chained).
   */
  previousRecordKey?: string;
  receivedAt: string;
  /** The ticket lifecycle rules the API wrote it under (TICKET_RULES), as a run carries `statusRules`; left out on an older record. */
  ticketRules?: string;
}

/** 201 when the record is new, 200 with the stored one when the ticket already has that recordKey. `lifecycle` is the ticket's after the write. */
export interface TicketQaRecordResponse {
  created: boolean;
  record: TicketQaRecord;
  lifecycle: TicketLifecycle;
}

/**
 * Where QA.army-Soldier is with a ticket right now, for the board's flow. `commented` says no such thing: QA.army-Soldier
 * sends it once the Jira comment for a record is posted (note: the recordKey), and it never changes a
 * ticket's state.
 */
export type TicketQaEventState = 'picked' | 'writing-ac' | 'testing' | 'probing' | 'recorded' | 'unfinished' | 'skipped' | 'commented';

/**
 * POST /v1/x/tickets/{key}/events: append-only, the newest 200 a ticket kept. `queue` and `summary`
 * place a ticket that has no record yet in its own lane, with its name.
 */
export interface TicketQaEventRequest {
  board: string;
  state: TicketQaEventState;
  at: string;
  runId?: string;
  note?: string;
  queue?: TicketQaQueue;
  summary?: string;
  /**
   * A `commented` event only: whether QA.army-Soldier's comment call also moved the Ready for Testing ticket to QA In Progress
   * (`moved`) or Jira refused the move (`refused`, with Jira's HTTP status in `transitionStatus`), so the outer loop can see
   * a refusal and move the ticket itself.
   */
  transition?: TicketQaTransition;
  transitionStatus?: number;
}

/** What became of the move to QA In Progress that rides with the evidence comment. */
export type TicketQaTransition = 'moved' | 'refused';

export interface TicketQaEvent {
  key: string;
  board: string;
  state: TicketQaEventState;
  at: string;
  runId: string | null;
  note: string | null;
  queue: TicketQaQueue | null;
  summary: string | null;
  /** A `commented` event's, when it said; left out otherwise. */
  transition?: TicketQaTransition;
  transitionStatus?: number;
  receivedAt: string;
}

/** 201 when it is new; 200 with the stored one when the ticket already has the very same event. `lifecycle` is the ticket's after the write. */
export interface TicketQaEventResponse {
  created: boolean;
  event: TicketQaEvent;
  lifecycle: TicketLifecycle;
}

/** Which count a record is in. */
export type TicketQaOutcome = 'verified' | 'failedVerify' | 'reproduced' | 'notReproduced' | 'regression' | 'flaky' | 'blocked' | 'waitingForBuild' | 'skipped';

/**
 * A ticket's state on the board: an event newer than its latest record says where QA.army-Soldier is with it
 * (ready, writing-ac, testing, probing, unfinished, skipped); otherwise its latest record's outcome,
 * unless the outer loop corrected that record (its latest review is a `correct`): then `corrected`,
 * counted apart from every outcome (GET /v1/x/global only).
 */
export type TicketQaState = 'ready' | 'writing-ac' | 'testing' | 'probing' | 'recorded' | 'unfinished' | 'corrected' | TicketQaOutcome;
/** The board's lanes: the queue, writes AC, tests, QA Passed, the Fail lane, and waiting on a human or a build. */
export type TicketQaLane = 'queue' | 'ac' | 'tests' | 'passed' | 'fail' | 'waiting';

export interface TicketQaCounts {
  tickets: number;
  /** QA.army-Soldier is on it now: picked, writing AC, testing or probing. */
  open: number;
  verified: number;
  failedVerify: number;
  reproduced: number;
  notReproduced: number;
  /** A Done story whose check no longer holds on TEST: a regress FAILED that reached it. */
  regression: number;
  /** A regress check that failed once and held on its re-run: not a regression. */
  flaky: number;
  blocked: number;
  waitingForBuild: number;
  skipped: number;
  unfinished: number;
  /** The outer loop corrected the ticket's latest record: its outcome is not counted above. */
  corrected: number;
}

/** GET /v1/x/tickets: per ticket, its latest record and latest event; and the per-board counts over them. */
export interface TicketQaListResponse {
  tickets: Array<{
    key: string;
    board: string;
    state: TicketQaState;
    lane: TicketQaLane;
    /** Its latest event's, when that is newer than its latest record and says; else the record's; else null. */
    queue: TicketQaQueue | null;
    summary: string | null;
    /** The newer of its latest record's recordedAt and its latest event's at. */
    updatedAt: string;
    record: (TicketQaRecord & { outcome: TicketQaOutcome }) | null;
    /** The records before `record` in its cycle's chain (0 when it is the cycle's first). */
    earlierRecords: number;
    /** What its latest `commented` event said of the move to QA In Progress; null when none, or it said nothing. */
    transition: TicketQaTransition | null;
    event: TicketQaEvent | null;
    /** The ticket's QA lifecycle under the declared table (TICKET_RULES); `state` and `lane` above are unchanged. */
    lifecycle: TicketLifecycle;
  }>;
  counts: Record<string, TicketQaCounts>;
  /** Beside `counts`, for the same boards: how many tickets are in each lifecycle state and, of those with a record, each outcome. */
  lifecycleCounts: Record<string, TicketLifecycleCounts>;
}

// ---- POST/GET /v1/x/tickets/{key}/reviews, GET /v1/x/reviews?open=: the outer loop's reviews ----

/**
 * What the outer loop decided about one record: approve it (its comment may be posted), hold it (a
 * re-run when it says one), or correct it (its outcome is wrong). A review never changes a run's
 * status or the record's verdict word.
 */
export type ReviewDecision = 'approve' | 'hold' | 'correct';
/** The emoji the Jira comment carries: pass ✅, fail ❌, partial 🌻. */
export type CommentVerdict = 'pass' | 'fail' | 'partial';

/** What the reviewer looked at: a run, one of its steps when it was one, and what about it. */
export interface TicketQaReviewLook {
  runId: string;
  step?: number;
  what: string;
}

/** POST /v1/x/tickets/{key}/reviews: exactly these fields. The API has one key, so the reviewer is named here. */
export interface TicketQaReviewRequest {
  /** The ticket's record reviewed. */
  recordKey: string;
  decision: ReviewDecision;
  /** Required for approve and correct. */
  verdict?: CommentVerdict;
  /**
   * An approve's soldier-findings issue (`https://github.com/QA-army/soldier-findings/issues/<n>`). A ticket's first
   * record is written before its issue exists, so it stores a label search that QA.army-Soldier refuses as evidence; the approve,
   * which comes after the issue is published, carries the link the comment then uses. Only an approve may carry one.
   */
  evidenceUrl?: string;
  reason: string;
  /** A hold's re-run: with one, the hold is a re-run request QA.army-Soldier lists (GET /v1/x/reviews?open=rerun). */
  rerunInstruction?: string;
  looked: TicketQaReviewLook[];
  reviewer: string;
}

/** A stored review (201 from POST /v1/x/tickets/{key}/reviews). */
export interface TicketQaReview extends TicketQaReviewRequest {
  reviewId: string;
  ticketKey: string;
  /** The record's board. */
  board: string;
  /** The record's counted runs (its runIds less those it superseded), when the review was made. */
  runIds: string[];
  /** When the API stored it. */
  at: string;
}

/** The body of POST /v1/x/tickets/{key}/reviews: the stored review and the ticket's lifecycle after it. */
export type TicketQaReviewResponse = TicketQaReview & { lifecycle: TicketLifecycle };

/** GET /v1/x/tickets/{key}/reviews and GET /v1/x/reviews?open=: newest first. */
export interface TicketQaReviewListResponse {
  reviews: TicketQaReview[];
}

// ---- GET /v1/x/tickets/{key}/records/{recordKey}/comment: the one Jira comment, drafted ----

/**
 * The Jira comment for a record: exactly the APP-5252 table (Platform, Build, Evidence, Notes, Verdict),
 * as Atlassian Document Format. QA.army-Soldier posts `adf` unchanged and nothing else.
 */
export interface CommentDraft {
  platform: 'Android';
  /** The version only, e.g. 10.4.5, of the runs that decided the ticket's criteria (each version once: '10.4.5, 10.5.0'); 'Not recorded' when none recorded its build. */
  build: string;
  /** The soldier-findings issue URL plus `#record-<recordKey>` (one issue per ticket, so the fragment tells records apart): the record's findingsUrl when that is an issue, else the ticket's issue as a review's evidenceUrl, another record's findingsUrl or the publisher's findings-index.json names it; otherwise the label search as findingsUrl, until the issue is published. */
  evidenceUrl: string;
  /** Criteria read from the ticket's own words, in id order, at most three. */
  notes: string[];
  /** The record's latest `correct` review's verdict when one corrected it, else the one its criteria derive. */
  verdict: CommentVerdict;
  adf: object;
}

/** The draft, and whether it may be posted: the record's latest review is an approve, and whether it already was. */
export interface TicketQaCommentResponse {
  draft: CommentDraft;
  approved: boolean;
  /** The latest review's id, whatever its decision; null when the record has none. */
  reviewId: string | null;
  /** A `commented` event names the record. */
  posted: boolean;
}

// ---- GET /v1/x/global: the Global Workspace page's one payload ----

/** A run as the page shows it: the API's stamped status (or where it is now), in the run page's words. */
export interface GlobalRun {
  id: string;
  /** The run-status table's status, e.g. "PASSED". */
  status: string;
  label: string;
  reason: string;
  /** The run page's colour for an ended run; null while it runs. */
  colour: 'Green' | 'Amber' | 'Red' | 'Grey' | null;
  statusRules: string;
  /** The run's platform, e.g. "android". */
  platform: string | null;
  /** When it ended, else started, else was queued. */
  at: string;
}

/**
 * What a test group is for (docs/superpowers/specs/2026-11-06-soldier-feature-packs-design.md F1): a Jira Feature, an
 * Epic, a board project's No Feature in Jira group, or a group people made (`team`).
 */
export type GroupKind = 'feature' | 'epic' | 'no-feature' | 'team';

export interface GlobalTest {
  id: string;
  title: string;
  enabled: boolean;
  platform: 'web' | 'mobile';
  /** The FAD app it runs: its settings.app, else its project's. */
  app: string | null;
  lane: 'real' | 'mock';
  kapeSet: string | null;
  /**
   * Its group's name, worked out when it's read (backend/src/groups/derive.ts): a person's settings.group (other than
   * "Ungrouped" or "No Feature in Jira"; one that starts with a Feature's or Epic's key, "FEAT-7067 · …" or the key
   * alone, is that group under its newest name), else its ticket's Feature group ("FEAT-7067 · <summary>", from the
   * ticket's latest record, or the Feature its Epic has on another ticket's record), else its Epic's, else No Feature
   * in Jira. Null for a probe, unless a person typed its group.
   */
  group: string | null;
  /** Its group's kind: `feature`, `epic` or `no-feature` by the rule, `team` for any other name a person typed; null with no group. */
  groupKind: GroupKind | null;
  /** The Feature's or Epic's Jira key; null for a team or No Feature in Jira group, and with no group. */
  groupKey: string | null;
  /** Who made it (settings.source: soldier, soldier-lane, cli, agent) and the ticket it tests (settings.ticket), when they say. */
  source: string | null;
  ticket: string | null;
  latestRun: GlobalRun | null;
}

export interface GlobalProject {
  id: string;
  shortId: string | null;
  /** The API's name, and its name on the board (without "<KEY> "). */
  name: string;
  nameOnBoard: string;
  projectType: 'web' | 'mobile';
  /** The app its enabled setup test pins (settings.app), or null. */
  app: string | null;
  platforms: Array<'android' | 'ios' | 'web'>;
  /**
   * Suite tests only (no setup or "Debug:" tests), by group, since the page lists groups in the order it first sees them:
   * Feature groups, then Epic groups, each by key in numeric order, then team groups by name ignoring case, then No
   * Feature in Jira, then the tests with no group. Oldest first within a group.
   */
  tests: GlobalTest[];
}

export interface GlobalWorkspace {
  key: string;
  slug: string;
  name: string;
  domain: string;
  projects: GlobalProject[];
}

export interface GlobalTicketRun {
  id: string;
  /** null when the run isn't in this workspace (any more). */
  status: string | null;
  label: string;
  colour: GlobalRun['colour'];
}

export interface GlobalTicket {
  key: string;
  state: TicketQaState;
  lane: TicketQaLane;
  updatedAt: string;
  /** Whether the ticket's latest record says which knowledge QA.army-Soldier read (`record.knowledgeContext`); false with no record. */
  knowledgeRead: boolean;
  /** The records before the latest in its cycle's chain (0 when it is the cycle's first). */
  earlierRecords: number;
  /** What its latest `commented` event said of the move to QA In Progress; null when none, or it said nothing. */
  transition: TicketQaTransition | null;
  /** Its latest event's when that is newer than its latest record and says, else the record's; null when neither says. */
  queue: TicketQaQueue | null;
  summary: string | null;
  /** The ticket's QA lifecycle under the declared table (TICKET_RULES); `state` and `lane` above are unchanged. */
  lifecycle: TicketLifecycle;
  event: { state: TicketQaEventState; at: string; note: string | null; runId: string | null } | null;
  /** The runs of what QA.army-Soldier is doing now: those its events named since its latest record. */
  activeRuns: Array<GlobalTicketRun & { probe: boolean }>;
  /** The latest review of the ticket's latest record; null when it has none (or no record). */
  review: {
    decision: ReviewDecision;
    verdict?: CommentVerdict;
    reviewer: string;
    at: string;
    reason: string;
    rerunInstruction?: string;
  } | null;
  /** The Jira comment the latest record would carry (GET .../comment's draft, less the ADF), and whether it is posted; null for a skipped record or no record. */
  comment: (Pick<CommentDraft, 'verdict' | 'build' | 'evidenceUrl' | 'notes'> & { posted: boolean }) | null;
  record: {
    recordKey: string;
    verdict: TicketQaVerdict;
    outcome: TicketQaOutcome;
    wording: string;
    /** QA.army-Soldier's reached, and false when no criterion was met or not-met. */
    reached: boolean;
    cycle: string;
    recordedAt: string;
    findingsUrl: string;
    commentary: string;
    epic: TicketQaContext | null;
    feature: TicketQaContext | null;
    acceptanceCriteria: Array<Omit<TicketQaCriterion, 'runIds'> & { runs: GlobalTicketRun[] }>;
    /** The runs that count, superseded ones left out. */
    runs: GlobalTicketRun[];
    /** The runs QA.army-Soldier replaced with a rewritten test, each with why. */
    superseded: Array<GlobalTicketRun & { reason: string }>;
  } | null;
}

export interface GlobalTicketBoard {
  board: string;
  counts: TicketQaCounts;
  /** Beside `counts`, over the same tickets: how many are in each lifecycle state and, of those with a record, each outcome. */
  lifecycleCounts: TicketLifecycleCounts;
  /** Newest change first. */
  tickets: GlobalTicket[];
}

export interface GlobalPayload {
  statusRules: string;
  generatedAt: string;
  apps: Array<{ id: string; name: string; targets: Array<'android' | 'ios' | 'web'> }>;
  /** The four GOALS.md focus areas. Generated tests aren't in the API yet, so every one is empty. */
  global: { projects: Array<{ focus: string; goal: string; name: string; tests: GlobalTest[] }> };
  workspaces: GlobalWorkspace[];
  ticketQa: { boards: GlobalTicketBoard[] };
}

// ---- The board registry: boards are data in the API (GET/PUT /v1/x/boards) ----

/** How far a loop runs: `off` does nothing, `shadow` records what it would do and acts on nothing, `on` acts. */
export type LoopFlag = 'off' | 'shadow' | 'on';

/** One client team's Jira board, as the API keeps it; the seed is the nine boards (backend/src/boards/registry.ts). */
export interface BoardEntry {
  /** The Jira project key: 2 to 10 capital letters or digits, starting with a letter. */
  key: string;
  team: string;
  domain: string;
  /** The apps its tickets are tested on, e.g. `arcade-android`. */
  apps: string[];
  regions: string[];
  /** What every criterion carries unless its ticket says otherwise, e.g. `logged-in`, `region:MI`, `tier:C4`. */
  conditions: string[];
  /** The pool of TEST users its runs draw on; null for the shared user. */
  testUserPool: string | null;
  /** Whether QA.army-Soldier's QA loop works this board's tickets. */
  qa: LoopFlag;
  /** Whether QA.army-Soldier posts the Jira comment for this board. */
  comments: 'off' | 'on';
  updatedBy: string;
  updatedAt: string;
}

/** One audited change to a team's settings or board registry: what it was, what it is, who and why. */
export interface SettingsChange {
  changeId: string;
  /** What changed, e.g. `boards.APP`. */
  path: string;
  from: unknown;
  to: unknown;
  by: string;
  reason: string;
  at: string;
}

// ---- Team settings: the loop flags every Temporal loop reads (GET/PUT /v1/x/settings) ----

/** The workflows a loop flag governs, in the order GET /v1/x/settings lists them. */
export const WORKFLOW_NAMES = ['ticketQa', 'jiraWatch', 'buildIntake', 'regressSweep', 'knowledgeIngest', 'memorySync', 'capacity', 'dailyCensus', 'hotfixQa'] as const;

export type WorkflowName = (typeof WORKFLOW_NAMES)[number];

/** The lifecycle guards, G1 to G6: each checks one kind of ticket write, in shadow (records a would-refuse) or on (refuses), per board. */
export const LIFECYCLE_GUARDS = ['G1', 'G2', 'G3', 'G4', 'G5', 'G6'] as const;

export type LifecycleGuard = (typeof LIFECYCLE_GUARDS)[number];

/** A guard for a board: `shadow` records the write it would refuse, `on` refuses it. A guard with no flag for a board is `shadow`. */
export type GuardFlag = 'shadow' | 'on';

/** A write a guard would have refused, kept while the guard ran in shadow (GET /v1/x/lifecycle/would-refuse). */
export interface WouldRefuse {
  id: string;
  guard: LifecycleGuard;
  /** The refusal's code, as the guard would have answered it (record_superseded, partial_not_postable, ...). */
  code: string;
  key: string;
  board: string;
  recordKey?: string;
  /** Who wrote it; null when the request named no one. */
  who: string | null;
  at: string;
}

/** The body of GET /v1/x/lifecycle/would-refuse: the newest rows (at most `limit`), and how many rows matched per guard and board before the limit. */
export interface WouldRefuseResponse {
  rows: WouldRefuse[];
  counts: Record<LifecycleGuard, Record<string, number>>;
}

/** A team's settings. A team that has stored none reads as every workflow `off`, nothing required and every lifecycle guard in shadow (backend/src/loops/flags.ts). */
export interface TeamSettings {
  /** How far each workflow runs for the team; changed only by PUT /v1/x/settings/workflows/{name}. */
  workflows: Record<WorkflowName, LoopFlag>;
  knowledge: {
    /** Whether a ticket's QA record must say which knowledge QA.army-Soldier read before it. */
    required: boolean;
  };
  notifications: {
    /** Where the notification outbox is posted; null means notify writes nothing. */
    slackChannel: string | null;
  };
  lifecycle: {
    /** The one switch: false forces every guard to shadow, and keeps the board flags below as they were. Changed by PUT /v1/x/settings/lifecycle/enforce. */
    enforce: boolean;
    /** Each guard's flag per board (a Jira project key); a board with no entry is `shadow`. Changed by PUT /v1/x/settings/lifecycle/{guard}/{board}. */
    guards: Record<LifecycleGuard, Record<string, GuardFlag>>;
  };
}

// ---- The knowledge store: QA.army-Soldier's knowledge, behind the API (GET/POST /v1/x/knowledge) ----

/** What an item can be. A closed list: adding a kind is a code change, and kinds are only ever added (ADR-010 §3). */
export const KNOWLEDGE_KINDS = [
  'screen',
  'component',
  'flow',
  'route',
  'game',
  'provider',
  'jurisdiction',
  'ownership',
  'change',
  'build',
  'finding',
  'failure-signature',
  'expectation',
  'open-question',
  'lesson',
  'strategy',
  'concept',
  'census',
  'action',
  'entity',
] as const;

export type KnowledgeKind = (typeof KNOWLEDGE_KINDS)[number];

/** How items link to each other: the atlas edge names, plus OWNS, CHANGES and SHIPPED_IN. Closed, like the kinds. */
export const KNOWLEDGE_RELS = ['NAVIGATES_TO', 'CONTAINS', 'TRIGGERS', 'PART_OF', 'AVAILABLE_IN', 'UNAVAILABLE_IN', 'ANSWERS', 'EXPECTS', 'FOUND_ON', 'PROVIDED_BY', 'OWNS', 'CHANGES', 'SHIPPED_IN'] as const;

export type KnowledgeRel = (typeof KNOWLEDGE_RELS)[number];

/** Where an item came from: its provenance's `source`. */
/** `loop` is a platform Temporal loop: what a loop in `shadow` would have done (hotfixQa's thread replies, for one). */
export const KNOWLEDGE_SOURCES = ['atlas', 'soldier', 'jira', 'github', 'run', 'review', 'census', 'import', 'loop'] as const;

export type KnowledgeSource = (typeof KNOWLEDGE_SOURCES)[number];

/**
 * One version of one fact. An item is never edited: a change is a new version of its `(kind, key)` with
 * `supersedes` pointing at the one before, and a removal is a version with `invalidAt` set (a tombstone).
 */
export interface KnowledgeItem {
  id: string;
  kind: KnowledgeKind;
  /** Names the thing within its kind, e.g. `lobby`, `MIKE-413`. 1 to 200 characters of letters, digits and `: . _ / # -`. */
  key: string;
  /** 1 for the first version of a `(kind, key)`, then 2, 3, … */
  version: number;
  title: string;
  body: string;
  attrs: Record<string, string | number | boolean | null>;
  links: { rel: KnowledgeRel; kind: KnowledgeKind; key: string }[];
  evidence: { runId: string; evidenceId?: string }[];
  /** Where the item came from, always: its source, a reference (an id or URL) and, where there is one, the words it rests on. */
  provenance: { source: KnowledgeSource; ref: string; quote?: string; runId?: string; sha256?: string };
  /** `semi` is for what came from semi-trusted graph content (atlas, graphiti entities). */
  trust: 'platform' | 'semi';
  /** When the fact became true (ISO-8601). */
  validAt: string;
  /** When it stopped being true; a version with this in the past is a tombstone. */
  invalidAt?: string;
  recordedBy: string;
  recordedAt: string;
  /** The `id` of the version this one replaces. */
  supersedes?: string;
}

/** What a client sends: everything but what the API makes (`id`, `version`, `recordedAt`, `supersedes`). `trust` defaults to `platform`. */
export type KnowledgeItemInput = Omit<KnowledgeItem, 'id' | 'version' | 'recordedAt' | 'supersedes' | 'trust'> & { trust?: 'platform' | 'semi' };

/** POST /v1/x/knowledge/import's answer: what became of each item, and which were refused and why (the error code). */
export interface KnowledgeImportResult {
  created: number;
  versioned: number;
  skipped: number;
  refused: { key: string; reason: string }[];
}

/** How far an importer has got with one source (GET/POST /v1/x/knowledge/sync), so a script keeps no state of its own. */
export interface KnowledgeSync {
  source: string;
  watermark: string;
  counts: Record<string, number>;
  at: string;
}

/** What a record says it read: the digest of the context it got, the ids of the items in it (at most 60), and when. */
export interface KnowledgeContextRef {
  /** sha256, in hex, of the context's sorted `${id}@${version}` lines. */
  digest: string;
  itemIds: string[];
  /** ISO-8601, as the API stamped the context. */
  at: string;
}

/**
 * GET /v1/x/knowledge/context?ticket=KEY&text=: what QA.army-Soldier reads about a ticket before he judges it. At most 60
 * current items, in this order: the ticket's `change` and `expectation` items; its board's `ownership`; the
 * `screen`, `component` and `game` items its text names; the `failure-signature`s found on those screens; the
 * `ticket-qa` lessons that apply to its board. `holds` are the reviews that asked for a second look and are still open.
 */
export interface KnowledgeContext {
  ticket: string;
  /** The ticket key's prefix. */
  board: string;
  /** Of `items`, in any order: see `contextDigest` (backend/src/knowledge/context.ts). */
  digest: string;
  at: string;
  items: KnowledgeItem[];
  holds: { recordKey: string; reason: string; rerunInstruction?: string }[];
}

// ---- Judgment tasks: what a workflow needs QA.army-Soldier to decide (GET/POST /v1/x/tasks) ----

/** The judgments a workflow can ask of QA.army-Soldier. A closed list: adding a kind is a code change (ADR-010). */
export const TASK_KINDS = ['build-ac', 'record-result', 'fetch-ticket', 'export-memory', 'count-done'] as const;

export type TaskKind = (typeof TASK_KINDS)[number];

/**
 * One judgment a workflow is waiting on. Only a workflow opens one (its `openTask` activity); QA.army-Soldier claims it with a
 * 30-minute lease, does the judgment and completes it over the API, which signals the workflow `taskDone`.
 * `claimed` with a `leaseUntil` that has passed reads as `open` (backend/src/loops/tasks.ts `statusAt`); `expired` is
 * set when the workflow ends with the task unfinished.
 */
export interface JudgmentTask {
  /** `<workflowId>/<kind>/<seq>`: the workflow's own, so opening it twice is one task. */
  taskId: string;
  workflowId: string;
  kind: TaskKind;
  ticketKey: string | null;
  board: string | null;
  /** What QA.army-Soldier needs to do it: IDs and references, never evidence bytes. */
  input: Record<string, unknown>;
  status: 'open' | 'claimed' | 'done' | 'expired';
  claimedBy: string | null;
  /** ISO-8601; when the claim lapses. Null unless the task is claimed. */
  leaseUntil: string | null;
  /** What QA.army-Soldier completed it with: a JSON object of at most 65,536 bytes serialized. Null until done. */
  result: Record<string, unknown> | null;
  createdAt: string;
  updatedAt: string;
}

// ---- Board snapshots: what the API remembers of Jira (GET/POST /v1/x/boards/{board}/snapshot) ----

/** Who read Jira for a snapshot: QA.army-Soldier's tool, or a watcher that is not QA.army-Soldier. */
export const SNAPSHOT_SOURCES = ['soldier', 'jira-watch'] as const;

export type SnapshotSource = (typeof SNAPSHOT_SOURCES)[number];

/** The sprint a ticket is in, as Jira says it: `state` is Jira's (`active`, `future`, `closed`), kept as sent. */
export interface TicketSnapshotSprint {
  id: number | string;
  name: string;
  state: string;
}

/**
 * One ticket as a snapshot of its board last saw it. The API keeps one row per ticket (the newest `at` wins), and a ticket
 * a newer snapshot of the board lacks is the same row with `gone` true and that snapshot's `at`: never deleted.
 */
export interface TicketSnapshotRow {
  key: string;
  /** The ticket key's prefix: the board whose snapshot carried it. */
  board: string;
  status: string;
  statusCategory: string;
  issueType: string;
  summary: string;
  /** Jira's `updated`, as Jira writes it (e.g. 2026-10-24T13:22:01.123-0400). */
  updated: string;
  sprint: TicketSnapshotSprint | null;
  /** Jira's statuscategorychangedate, as a QA record's `cycle` is; '' when Jira gave none. */
  cycle: string;
  queue: TicketQaQueue | null;
  epic?: TicketQaContext;
  feature?: TicketQaContext;
  fixVersions?: string[];
  /** Set by the API, never sent: a newer snapshot of the board did not have this ticket. */
  gone?: boolean;
  /** ISO-8601 (UTC): the time of the snapshot this row is from. */
  at: string;
}

/**
 * A ticket as a snapshot's body carries it: the row without what the path, the snapshot and the API say. `epic`, `feature`
 * and `fixVersions` may be left out or null when there is none; the API keeps a row with no such key.
 */
export type TicketSnapshotInput = Omit<TicketSnapshotRow, 'board' | 'gone' | 'at' | 'epic' | 'feature' | 'fixVersions'> & {
  epic?: TicketQaContext | null;
  feature?: TicketQaContext | null;
  fixVersions?: string[] | null;
};

/** POST /v1/x/boards/{board}/snapshot's body: the whole board as read at `at`, at most 1,000 tickets. */
export interface BoardSnapshotRequest {
  at: string;
  source: SnapshotSource;
  tickets: TicketSnapshotInput[];
}

/** A snapshot as the API checked it: its board (the path's), its time, who read Jira, and its rows. */
export interface BoardSnapshot {
  board: string;
  at: string;
  source: SnapshotSource;
  tickets: TicketSnapshotRow[];
}

/** POST /v1/x/boards/{board}/snapshot's answer: rows written, rows that were not newer than the stored one, and rows marked gone. */
export interface BoardSnapshotResult {
  written: number;
  ignoredOlder: number;
  markedGone: number;
}

/** GET /v1/x/boards/{board}/snapshot: the newest `at` of any row of the board (null when it has none), and its rows. */
export interface BoardSnapshotView {
  at: string | null;
  tickets: TicketSnapshotRow[];
}

// ---- GET /v1/x/worklist: QA.army-Soldier's ordered work list, the same for every session ----

/**
 * Why a ticket is on the work list, in the order the list takes them: an approved record whose Jira comment is not posted,
 * a re-run the outer loop asked for, a ticket a session left half done (or whose run is still queued or running), Ready for
 * Testing, reproduce and regress, and the rest (a ticket in no queue).
 */
export const WORKLIST_GROUPS = ['postApproved', 'rerunRequested', 'inFlight', 'readyForTesting', 'reproduceRegress', 'rest'] as const;

export type WorklistGroup = (typeof WORKLIST_GROUPS)[number];

export interface WorklistRow {
  key: string;
  board: string;
  /** The ticket's queue; null for a ticket in none, or one the API knows only from a record or a checkpoint. */
  queue: TicketQaQueue | null;
  /** Jira's statuscategorychangedate as the snapshot has it (else the record's or checkpoint's); '' when none. */
  cycle: string;
  group: WorklistGroup;
  /** The ticket is in an active sprint (`sprint.state` is `active`). */
  inSprint: boolean;
  summary: string;
  /** One line: why the ticket is in its group. */
  reason: string;
  state: {
    /** The record the row is about: the approved or held one, or the ticket's latest. */
    recordKey?: string;
    /** The step of the ticket's latest checkpoint for this cycle. */
    checkpointStep?: string;
    /** The ids of this ticket's runs that are queued or running now. */
    runsInFlight: string[];
  };
  /** postApproved and rerunRequested: the review that put the row there. */
  reviewId?: string;
  /** rerunRequested: what the outer loop asked QA.army-Soldier to change in the re-run. */
  instruction?: string;
  /** The live lease the caller itself holds on the ticket (its `by`); tickets another session holds are left out. */
  claim?: { by: string; until: string };
  /** The ticket's QA lifecycle under the declared table (TICKET_RULES); `group`, `reason` and the order are unchanged. */
  lifecycle: TicketLifecycle;
}

/** A checkpoint as the work list reads it: a step QA.army-Soldier wrote for a ticket's cycle (TicketCheckpoint has these fields and more). */
export interface WorklistCheckpoint {
  key: string;
  board: string;
  cycle: string;
  step: string;
  /** ISO-8601 (UTC): when the API stored it. */
  at: string;
  runIds?: readonly string[];
}

/** GET /v1/x/worklist: one page of the list, the offset of the next page (null on the last), and the newest `at` of the boards' snapshot (null when they have none). */
export interface WorklistResponse {
  rows: WorklistRow[];
  nextOffset: number | null;
  snapshotAt: string | null;
}

// ---- GET /v1/x/tickets/{key}/state, POST /v1/x/tickets/{key}/checkpoints: where a ticket is, so a session resumes ----

/**
 * The steps a session writes as it works a ticket: it `claimed` it (a 30-minute lease), read the `criteria`, `runs-submitted`,
 * `recorded` the verdict, `posted` the Jira comment, `skipped` it, or `released` it unfinished (its `next` says where to pick up).
 * `recorded`, `posted`, `skipped` and `released` end the lease.
 */
export const CHECKPOINT_STEPS = ['claimed', 'criteria', 'runs-submitted', 'recorded', 'posted', 'skipped', 'released'] as const;

export type CheckpointStep = (typeof CHECKPOINT_STEPS)[number];

/** POST /v1/x/tickets/{key}/checkpoints: exactly these fields. */
export interface TicketCheckpointRequest {
  /** The ticket's Jira cycle (statuscategorychangedate), as the record's; '' when Jira gave none. */
  cycle: string;
  step: CheckpointStep;
  /** Who is working the ticket (1 to 100 characters, one line): 'soldier'. */
  by: string;
  /** Which session of `by` (1 to 100 characters, one line): two sessions of the same `by` never hold one ticket. */
  session?: string;
  /** What the session means to do, at most 2,000 characters. */
  plan?: string;
  /** Where the next session picks up, at most 500 characters. */
  next?: string;
  /** At most 10 runs of this workspace. */
  runIds?: string[];
  /** 12 lower-case hex: the record the step wrote. */
  recordKey?: string;
}

/** A stored checkpoint, 201's body. Append-only. */
export interface TicketCheckpoint {
  checkpointId: string;
  key: string;
  board: string;
  cycle: string;
  step: CheckpointStep;
  by: string;
  session?: string;
  plan?: string;
  next?: string;
  runIds?: string[];
  recordKey?: string;
  /** ISO-8601 (UTC): when the API stored it (its own clock, never the client's). */
  at: string;
  /** A `claimed` checkpoint's lease end (`at` plus 30 minutes), and that of a later step of the holder's that renewed it. */
  leaseUntil?: string;
  /**
   * The session of the lease this step renewed, when the step itself sent none (a step of the holder's keyed on its `by`
   * alone): so the holder keeps its session. Never shown to a client.
   */
  leaseSession?: string;
}

/** The body of POST /v1/x/tickets/{key}/checkpoints: the stored checkpoint and the ticket's lifecycle after it. */
export type TicketCheckpointResponse = TicketCheckpoint & { lifecycle: TicketLifecycle };

/** Who holds a ticket and until when; never the holder's session. */
export interface TicketClaim {
  by: string;
  until: string;
}

/** A run of the ticket and where it is. `status` is null for a run this workspace does not have. */
export interface TicketStateRun {
  id: string;
  status: string | null;
}

/** GET /v1/x/tickets/{key}/state: everything a session needs to resume a ticket, from what the API remembers. */
export interface TicketState {
  key: string;
  board: string;
  /** The snapshot's cycle; else the latest checkpoint's, else the latest record's; '' when none. */
  cycle: string;
  queue: TicketQaQueue | null;
  /** The ticket's snapshot row (gone ones too); null when its board was never snapshotted with it. */
  jira: TicketSnapshotRow | null;
  /** The latest record of `cycle`; null when it has none. */
  record: TicketQaRecord | null;
  recordsThisCycle: number;
  /** The record's acceptanceCriteria; [] with no record. */
  criteria: TicketQaCriterion[];
  /** The outer loop's holds on the ticket's latest record that are still open. */
  openHolds: TicketQaReview[];
  /** The approve of the ticket's latest record whose Jira comment is not posted yet; null when none. */
  approvedPost: TicketQaReview | null;
  runs: {
    /** Runs a checkpoint of this cycle named, or the record counted, that are queued or running now. */
    inFlight: TicketStateRun[];
    /** The runs the record counts (superseded ones left out). */
    counted: TicketStateRun[];
  };
  /** The latest checkpoint of `cycle`, without its session; null when none. */
  checkpoint: Omit<TicketCheckpoint, 'session' | 'leaseSession'> | null;
  /** The live lease; null when none, or it ran out. */
  claim: TicketClaim | null;
  /** What the latest `commented` event said of the move to QA In Progress; null when none, or it said nothing. */
  transition: TicketQaTransition | null;
  transitionStatus: number | null;
  /** The ticket's QA lifecycle under the declared table (TICKET_RULES): its state, attributes and what's next. `ready` for a ticket the API knows nothing of. */
  lifecycle: TicketLifecycle;
}

// ---- The ticket QA lifecycle, rules 2026-11: one declared table (backend/src/lifecycle/ticket-qa.ts) ----

/**
 * Where a ticket's QA is in one unit (ticket × cycle × queue): the only state words used for a ticket.
 * `posted`, `coverage-only` and `skipped` end the unit.
 */
export const TICKET_LIFECYCLE_STATES = ['ready', 'claimed', 'criteria', 'testing', 'recorded', 'not-reached', 'held', 'approved', 'posted', 'waiting-for-build', 'coverage-only', 'skipped', 'unfinished'] as const;
export type TicketLifecycleState = (typeof TICKET_LIFECYCLE_STATES)[number];
/** The board's eight lanes (ui/src/global/global-view.ts FlowLanes), now decided by the API. */
export const FLOW_LANES = ['ready', 'bugs', 'recheck', 'ac', 'tests', 'passed', 'fail', 'waiting'] as const;
export type FlowLane = (typeof FLOW_LANES)[number];
/** A record's `outcomeHint`: build-behind, regression, flaky, or none of them. */
export const OUTCOME_HINTS = ['build-behind', 'regression', 'flaky', 'none'] as const;
export type OutcomeHint = (typeof OUTCOME_HINTS)[number];
/** The moves out of a state. */
export const NEXT_ACTIONS = ['claim', 'write-criteria', 'submit-runs', 'finish-runs', 'record', 'review', 'rerun', 'decide', 'publish-evidence', 'post', 'unblock', 'rerun-on-new-build', 'amend-comment'] as const;
export type NextAction = (typeof NEXT_ACTIONS)[number];
/** Who makes a move: QA.army-Soldier, the outer loop's reviewer, the platform itself, or a person. */
export type NextActor = 'soldier' | 'reviewer' | 'platform' | 'human';

/** One move out of a state: who makes it, why in one sentence for a person, and the API call that makes it, when there is one. */
export interface NextMove {
  action: NextAction;
  actor: NextActor;
  why: string;
  call?: { method: 'GET' | 'POST'; path: string };
  detail?: Record<string, unknown>;
}

/** A declared lifecycle's answer: the rules version, the state, when the fact that decided it happened, its attributes, and what's next (empty only on a terminal state). */
export interface Lifecycle<S extends string, A> {
  rules: string;
  state: S;
  since: string;
  attributes: A;
  next: NextMove[];
}

export interface TicketLifecycleAttributes {
  /** The unit's cycle. */
  cycle: string;
  queue: TicketQaQueue | null;
  lane: FlowLane;
  /** The runs of the unit queued or running now. */
  runsInFlight: string[];
  recordKey?: string;
  /** The effective outcome (a correct's verdict decides it), present whenever the unit has a record. */
  outcome?: TicketQaOutcome;
  /** The corrected verdict when there is one, else the record's own (commentVerdictOf). */
  commentVerdict?: CommentVerdict;
  /** The latest correct's verdict. */
  correctedVerdict?: CommentVerdict;
  /** The latest review of the record, when any. */
  reviewId?: string;
  /** `approved` only: the comment's Evidence resolves to a soldier-findings issue, so it can post now. */
  postable?: boolean;
  /** The live lease. */
  claim?: TicketClaim;
  /** A step or event says a record was written that the API doesn't have yet. */
  recordPending?: true;
}

export type TicketLifecycle = Lifecycle<TicketLifecycleState, TicketLifecycleAttributes>;

/** One board's lifecycle counts: every state and every outcome, zeros included. */
export interface TicketLifecycleCounts {
  states: Record<TicketLifecycleState, number>;
  outcomes: Record<TicketQaOutcome, number>;
}

// ---- Hotfix QA: one Client Hotfix Request thread in Slack as one loop (POST /v1/x/loops/hotfix-qa) ----

/** How the form classifies the change ("How can this change be classified?"), read from its line. */
export const HOTFIX_CLASSES = ['launch-blocker', 'release-blocker', 'regression', 'other'] as const;

export type HotfixClass = (typeof HOTFIX_CLASSES)[number];

/** The environments the form offers, lower-cased. */
export const HOTFIX_ENVIRONMENTS = ['test', 'cert', 'prod'] as const;

export type HotfixEnvironment = (typeof HOTFIX_ENVIRONMENTS)[number];

/** A `Client Hotfix Request` bot message, parsed (backend/src/hotfix/parse.ts). */
export interface HotfixRequest {
  /** Who asked: the Slack user the form names, and the name Slack showed beside the ID (null when it showed none). */
  requester: { slackUserId: string; name: string | null };
  /** The Slack user group the form asks for approval (`<!subteam^S…>`). */
  approvalGroup: string;
  /** "Target app version", as written: `10.4.5`, `10.5`. */
  appVersion: string;
  environment: HotfixEnvironment;
  /** The Jira link's ticket. A form with `Jira: n/a` is refused: the loop needs a ticket. */
  ticket: { key: string; board: string; url: string };
  pr: { owner: string; repo: string; number: number; url: string };
  /** `kind` from the classification line, and the line itself as written. */
  classification: { kind: HotfixClass; text: string };
  /** "Summary of changes", at most 4,000 characters. */
  summary: string;
}

/** One of the approval questions answered Yes or No, with what was written under the answer. */
export interface HotfixYesNo {
  /** null when the answer is neither a Yes nor a No. */
  answer: 'yes' | 'no' | null;
  /** What follows the Yes or No (or the whole answer when there is neither); '' when nothing does. */
  detail: string;
}

/** The bot's follow-up in the thread: "-- Mobile Release Approval Questions --", its five numbered answers. */
export interface HotfixApprovals {
  /** 1. Why can't this ride the regular dev train? */
  whyNotRegularTrain: string;
  /** 2. Are there downstream effects on other components and/or flows? */
  downstreamEffects: HotfixYesNo;
  /** 3. Does this change have feature flag implications? */
  featureFlags: HotfixYesNo;
  /** 4. Does this change require a force upgrade? */
  forceUpgrade: HotfixYesNo;
  /** 5. How will this be tested / verified? */
  howVerified: string;
}

/** Why a message did not parse: the field, and what was wrong with it (never the message's own text). */
export interface HotfixParseIssue {
  field: string;
  problem: string;
}

/** A build named in the thread ("soldier, test it in 311041918"): the Android versionCode, and the version name when it was given. */
export interface HotfixBuildRef {
  versionCode: string;
  versionName: string | null;
}

/** The PR's merge into its release branch: GitHub's word, not a 👍 in the thread (APP-5603 sends it). */
export interface HotfixMerge {
  /** The merge commit, 40 lower-case hex. */
  sha: string;
  /** The branch merged into, e.g. `release/v10.4`. */
  baseRef: string;
  prNumber: number;
  /** The GitHub logins that approved the PR before the merge. */
  approvedBy: string[];
}

/**
 * Where a hotfix loop is. `requested`: the form is parsed and the loop holds the ticket and the PR. `armed`: it also holds
 * the merge commit. `build-present`: a build named in the thread contains that commit, and QA.army-Soldier is testing it. `verdict`:
 * the result is posted and waits on a review. `closed`: it ended (its `outcome` says how).
 */
export const HOTFIX_PHASES = ['requested', 'armed', 'build-present', 'verdict', 'closed'] as const;

export type HotfixPhase = (typeof HOTFIX_PHASES)[number];

/**
 * How a hotfix loop ended. `off`: its flag was off, so it did nothing. `shadow`: it went as far as shadow goes (a build
 * present, recorded, nothing opened). `approved`, `corrected`: the review of its verdict. `unreviewed`: no review came in
 * time. `skipped`: QA.army-Soldier skipped the build-ac task. `cancelled`, `expired`: a cancel, or a wait that ran out.
 */
export type HotfixOutcome = 'off' | 'shadow' | 'approved' | 'corrected' | 'unreviewed' | 'skipped' | 'cancelled' | 'expired';

/** What contains-check a named build got: not yet, the merge is in it, it is not, or the check could not tell. */
export type HotfixBuildCheck = 'pending' | 'contains' | 'missing' | 'unknown';

/** The hotfixQa workflow's `state` query. */
export interface HotfixQaState {
  workflowId: string;
  phase: HotfixPhase;
  flag: LoopFlag;
  outcome: HotfixOutcome | null;
  /** One line on why it is where it is, or how it ended. */
  reason: string;
  ticket: string;
  prUrl: string;
  appVersion: string;
  environment: HotfixEnvironment;
  merge: HotfixMerge | null;
  /** Every build named in the thread, in the order named, with its check. */
  builds: Array<HotfixBuildRef & { messageTs: string; by: string; check: HotfixBuildCheck; detail: string }>;
  /** The build that contains the merge, once one does. */
  build: HotfixBuildRef | null;
  approvals: HotfixApprovals | null;
  tasks: Array<{ taskId: string; kind: TaskKind; status: 'open' | 'done' | 'expired' }>;
  runIds: string[];
  recordKey: string | null;
  verdict: TicketQaVerdict | null;
  /** Re-runs a hold asked for, at most 3. */
  reruns: number;
  /** ISO-8601: when the wait for a merge and a build runs out. */
  deadline: string;
  /** How many thread replies it has made (or, in shadow, recorded). */
  notices: number;
}

/** POST /v1/x/loops/hotfix-qa: one Slack message of a hotfix thread, as the Slack gateway (or anyone) relays it. Exactly these fields. */
export interface HotfixIntakeRequest {
  /** The Slack channel ID, e.g. `C05AZRWV1RU`. */
  channel: string;
  /** The thread's root message ts, e.g. `1793992247.261449`. */
  threadTs: string;
  /** This message's own ts; left out (or equal to `threadTs`) for the root message. */
  ts?: string;
  /** The message text as Slack sends it (mrkdwn), at most 40,000 characters. */
  text: string;
  /** Who relayed it, one line of 1 to 100 characters: `slack-gateway`. */
  by: string;
}

/** What a message in a hotfix thread is: the request form, the approval answers, a build named for QA.army-Soldier, or none of those. */
export type HotfixMessageKind = 'request' | 'approvals' | 'build' | 'other';

/**
 * POST /v1/x/loops/hotfix-qa's answer. For the request: `started` (201) a new loop, `already-running` (the thread has one:
 * nothing new starts), or `not-started` (the flag is off for the board, or no Temporal). For a reply: `signalled` to the
 * thread's loop, `no-loop` (the thread has none running), or `ignored` (it is none of the kinds a loop reads).
 */
export interface HotfixIntakeResult {
  workflowId: string;
  kind: HotfixMessageKind;
  outcome: 'started' | 'already-running' | 'not-started' | 'signalled' | 'no-loop' | 'ignored';
  /** The board's effective hotfixQa flag; null for a reply, which reads none. */
  flag: LoopFlag | null;
  /** One line on the outcome. */
  reason: string;
  request?: HotfixRequest;
  approvals?: HotfixApprovals;
  build?: HotfixBuildRef;
}

export type AppPlacement = 'new' | 'exact' | 'move' | 'anchors' | 'manual';
/** One run-screen key placed on an app screen, and how it got there. A key is on at most one live screen. */
export interface AppScreenKey { key: string; basis: Exclude<ScreenBasis, 'continuity'>; anchors: string[]; how: AppPlacement; score: number | null; runId: string; appVersion: string | null; at: string; by: string | null }
/** One screen of the whole app, made of the run-screen keys placed on it. */
export interface AppScreen {
  id: string;                    // 'a1', 'a2'… in creation order, never reused
  name: string; nameFrom: 'known' | 'step' | 'manual';
  basis: ScreenBasis;            // the strongest basis among its keys
  keys: AppScreenKey[];
  anchors: string[];             // the union of its keys' anchors, sorted, at most 80
  nav: string[]; pkgs: string[];
  example: { runId: string; shot: string; position: number };   // from the latest run placed on it
  firstSeen: { runId: string; at: string }; lastSeen: { runId: string; at: string };
  runs: number;                  // runs that visited it
  starts: number;                // runs whose start landed on it
  mergedInto: string | null;     // a merged screen stays, hidden, so old links resolve
}
/** One action that took the phone from one app screen to another, with how many runs took it. */
export interface AppMove { from: string; to: string; move: ScreenMove; label: string; runs: number; firstRunId: string; firstAt: string; lastRunId: string }
/** A team's map of one app, built by placing every run on it (runs/app-map.ts). */
export interface AppMap {
  teamId: string; app: string;
  version: number;               // compare-and-set counter, +1 on every write
  identity: { algorithm: 'qa-army-tree'; version: 1 };
  screens: AppScreen[]; moves: AppMove[];
  runs: number; updatedAt: string;
}
/** One entry in an app map's change log: a run placed, or a screen merged, split or renamed. */
export interface AppMapChange { id: string; at: string; kind: 'place' | 'merge' | 'split' | 'rename'; by: string; reason: string | null; runId: string | null; detail: Record<string, unknown> }
/** GET /v1/x/runs/{runId}/app-map: the map, and where each of this run's screens sits on it. */
export interface RunAppMap { app: string; map: AppMap; placements: Record<string, { screen: string; how: AppPlacement; score: number | null } | null> }

export type StepHandoffOutputType = 'id' | 'slug' | 'url_path' | 'label';
export type StepHandoffBlockedCode = 'PREREQUISITE_AMBIGUOUS' | 'PREREQUISITE_UNMET' | 'CYCLE_REJECTED' | 'SCOPE_DENIED' | 'INVALID_MAPPING';

export interface StepHandoffOutputSpec {
  name: string;
  type: StepHandoffOutputType;
  redactionClass: 'PUBLIC_IDENTIFIER';
  extractHint: string;
  verifyUrlTemplate?: string;
  pattern?: string;
}

export interface StepHandoffCleanupStrategy {
  kind: 'NONE' | 'API_DELETE' | 'UI_STEPS';
  endpointTemplate?: string;
  reverseOrder: true;
}

export interface StepHandoffProvenance {
  plannedBy: 'hermes' | 'deterministic';
  hermesCalls: 0 | 1;
  invalidatedMappingId?: string;
  invalidationReason?: string;
  plannedAt?: string;
}

export interface ValidatedStepHandoffMapping {
  schemaVersion: 'step-handoff-mapping.v1';
  mappingId: string;
  workspaceId: string;
  projectId: string;
  consumerTestId: string;
  consumerTestVersion: number;
  prerequisiteSummary: string;
  sourceTestId: string;
  sourceTestName: string;
  sourceTestVersion: number;
  includedStepIds: string[];
  includedStepOrdinalEnd: number;
  omittedStepIds: string[];
  terminalAssertStepId: string;
  requiredAccountRole: string | null;
  allowExistingStateReuse: boolean;
  outputs: StepHandoffOutputSpec[];
  cleanupStrategy: StepHandoffCleanupStrategy;
  provenance: StepHandoffProvenance;
}

export interface StepHandoffTelemetry {
  hermesCalls: number;
  e2eCacheHits: number;
  actionModelCalls: number;
  freshAssertionsExecuted: number;
}

export interface RunHandoffReceipt {
  schemaVersion: 'run-handoff-receipt.v1';
  mode: 'NONE' | 'REUSED_EXISTING_STATE' | 'EXECUTED_SOURCE_PREFIX' | 'BLOCKED';
  statusMessage: string;
  blockedCode?: StepHandoffBlockedCode;
  mappingId?: string;
  sourceTestId?: string;
  sourceTestName?: string;
  sourceTestVersion?: number;
  includedStepRange?: { start: number; end: number };
  omittedStepCount: number;
  verifiedOutputs?: Record<string, string>;
  cleanupStatus: 'NOT_NEEDED' | 'CLEANED_UP' | 'CLEANUP_FAILED' | 'PENDING';
  cleanupError?: string;
  telemetry: StepHandoffTelemetry;
}

export interface StepHandoffCandidateSummary {
  sourceTestId: string;
  sourceTestName: string;
  sourceTestVersion: number;
  includedStepOrdinalEnd: number;
  reason: string;
}

export interface StepHandoffPreviewResponse {
  status: 'RESOLVED' | 'PREREQUISITE_AMBIGUOUS' | 'PREREQUISITE_UNMET' | 'NOT_NEEDED';
  summary: string;
  mapping?: ValidatedStepHandoffMapping;
  candidates?: StepHandoffCandidateSummary[];
}

export * from './state-machines.ts';
