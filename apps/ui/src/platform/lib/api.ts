// Fetch wrappers for the One API. Relative URLs only: in dev the Vite proxy forwards /v1 to the
// API and adds the key server-side, so this code never sees a credential.
import type { JudgedFrom, LogCheck } from "@qa-army-platform/contracts";
import type { BrowserDebuggerRecord, RunEvent, RunMetric, RunStatus } from "../../run-page/run/model.ts";
import type { GlobalPayload } from "./global-payload.ts";

/** An API answer that wasn't 2xx. `message` is the API's own `message` when it sent one. */
export class ApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  constructor(status: number, message: string, code: string | null = null) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

// --- tester.army v1: GET /v1/runs (contracts/openapi/tester-army-v1.json, RunListResponse) ---

export type RunResponseStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

/** The RunResponse fields this UI reads. Only id, type, status, input and createdAt are required by the spec. */
export interface RunResponse {
  readonly id: string;
  readonly type: "ci" | "test" | "discovery";
  readonly status: RunResponseStatus;
  readonly input: Readonly<Record<string, unknown>>;
  readonly createdAt: string;
  readonly testId?: string | null;
  readonly projectId?: string | null;
  readonly output?: { readonly result?: "PASS" | "FAILED" | "BLOCKED"; readonly kind?: "planner_skipped" } | null;
  readonly error?: { readonly code: string; readonly message: string } | null;
  readonly durationMs?: number | null;
  readonly startedAt?: string | null;
  readonly completedAt?: string | null;
}

export interface RunListResponse {
  readonly runs: readonly RunResponse[];
  readonly nextCursor?: string | null;
}

// --- tester.army v1: GET /v1/projects, GET /v1/tests, POST /v1/tests/{testId}/runs ---

/** The project fields this UI reads. */
export interface ProjectSummary {
  readonly id: string;
  readonly shortId: string;
  readonly name: string;
  readonly projectType: "web" | "mobile";
}

/** One plain-language step: something to do or check, a login or a screenshot. Login and screenshot may go without words. */
export interface NewTestStep {
  readonly type: "act" | "assert" | "login" | "screenshot";
  readonly title?: string;
}

export interface ProjectListResponse {
  readonly projects: readonly ProjectSummary[];
}

/** The TestDefinition fields this UI reads. Only id, title and steps are required by the spec. */
export interface TestSummary {
  readonly id: string;
  readonly title: string;
  readonly enabled?: boolean;
  readonly platform?: "web" | "mobile";
  readonly settings?: Readonly<Record<string, unknown>> | null;
}

export interface TestListResponse {
  readonly projectName: string;
  readonly tests: readonly TestSummary[];
  readonly nextCursor: string | null;
}

/** The 202 answer to POST /v1/tests/{testId}/runs. */
export interface TriggerRunResponse {
  readonly status: "queued";
  readonly runId: string;
  readonly testId: string;
}

// --- Our extension: GET /v1/x/runs/{runId}/page (run-page contract v2) ---

/** Computed by the API's one versioned status table (backend/src/status/, rules "2026-12"). The UI shows it and never computes one. */
export interface RunPageStatus {
  readonly status: RunStatus;
  readonly label: string;
  readonly reason: string;
  readonly statusRules: string;
  readonly facts: {
    readonly verdict: "PASS" | "FAILED" | "BLOCKED" | null;
    readonly mocked: { readonly backend: boolean | null; readonly device: boolean | null; readonly data: boolean | null };
    readonly mockedDetail: readonly string[];
    readonly retries: number | null;
    readonly modelCalls: number | null;
    /** Set when the first execution FAILED: how its one rerun ended. */
    readonly confirmation?: {
      readonly first: "FAILED";
      readonly rerun: "PASS" | "FAILED" | "NO_VERDICT" | "NOT_RUN";
      readonly reason: string;
      readonly detail?: string;
    };
  };
}

export interface RunProvenance {
  readonly engine: string | null;
  readonly flow: string | null;
  readonly kapeSet: string | null;
  readonly device?: string | null;
  readonly build?: string | null;
  readonly backend?: string | null;
  readonly deviceSessionUrl?: string | null;
  /** The TEST account the run logged in as: 'TEST account #2'. Never its email. */
  readonly account?: string | null;
}

/** An assertion's safePayload.judged_from, in contracts' shapes. */
export type { JudgedFrom, LogCheck };

/**
 * The outer-loop review of a record that counts the run (the latest one), shown beside the status
 * chip and never as part of it. Absent from an API from before reviews.
 */
export interface RunReview {
  readonly decision: "approve" | "hold" | "correct";
  readonly verdict?: "pass" | "fail" | "partial";
  readonly reviewer: string;
  readonly at: string;
  readonly reason: string;
  readonly rerunInstruction?: string;
  readonly looked: readonly { readonly runId: string; readonly step?: number; readonly what: string }[];
  /** The stored rows (transcript step numbers) of the Verify steps looked at in this run; absent from an API from before this field. */
  readonly reviewedRows?: readonly number[];
}

export interface RunPagePayload {
  readonly run: {
    readonly id: string;
    /** The same value as status.status: one status everywhere on the page. */
    readonly status: RunStatus;
    readonly testId: string;
    readonly resolvedAt: string;
    readonly cancellationRequestedAt: string | null;
    readonly outcomeSummary: string | null;
  };
  readonly test: {
    readonly name: string;
    readonly enabled: true;
    readonly steps: readonly {
      readonly id: string;
      readonly position: number;
      readonly type: "ACT" | "ASSERT" | "SCREENSHOT";
      readonly instruction: string;
      readonly enabled: true;
      readonly note: string | null;
    }[];
  };
  readonly events: readonly RunEvent[];
  readonly status: RunPageStatus;
  readonly hasRecording: boolean;
  readonly metrics: readonly RunMetric[];
  readonly review?: RunReview | null;
  readonly provenance: RunProvenance;
}

export interface EvidenceFile {
  readonly bytes: Uint8Array<ArrayBuffer>;
  readonly mediaType: string;
  readonly sha256: string | null;
  readonly capturedAt: string | null;
}

// --- Requests ---

const runPath = (runId: string) => `/v1/x/runs/${encodeURIComponent(runId)}`;
// The most pages of tests one list follows, so a cursor that never ends can't loop forever.
const MAX_TEST_PAGES = 20;

/** A request with a JSON body. Without one, a request is a GET. */
interface Send {
  readonly method: "POST";
  readonly json: unknown;
}

async function request(path: string, accept: string, send?: Send): Promise<Response> {
  const init: RequestInit = send
    ? { method: send.method, headers: { accept, "content-type": "application/json" }, body: JSON.stringify(send.json), credentials: "same-origin" }
    : { headers: { accept }, credentials: "same-origin" };
  let response: Response;
  try {
    response = await fetch(path, init);
  } catch {
    throw new ApiError(0, "The API could not be reached.", "network_error");
  }
  if (!response.ok) throw await toError(response);
  return response;
}

async function toError(response: Response): Promise<ApiError> {
  let message = `The API answered ${response.status}.`;
  let code: string | null = null;
  try {
    const body: unknown = await response.json();
    if (body && typeof body === "object") {
      const { message: said, error } = body as Record<string, unknown>;
      if (typeof said === "string" && said.trim()) message = said;
      if (typeof error === "string") code = error;
    }
  } catch {
    // Not JSON: keep the status line.
  }
  return new ApiError(response.status, message, code);
}

async function json<T>(path: string, send?: Send): Promise<T> {
  const response = await request(path, "application/json", send);
  try {
    return (await response.json()) as T;
  } catch {
    throw new ApiError(response.status, "The API answered with something that isn't JSON.", "bad_response");
  }
}

/** GET /v1/projects: every project in the team, in one list. */
export async function listProjects(): Promise<ProjectListResponse> {
  const body = await json<ProjectListResponse>("/v1/projects");
  if (!body || !Array.isArray(body.projects)) throw new ApiError(200, "The project list came back without projects.", "bad_response");
  return body;
}

/** GET /v1/tests?projectId=: all of one project's tests, oldest first, following every page. */
export async function listTests(projectId: string): Promise<readonly TestSummary[]> {
  const tests: TestSummary[] = [];
  let cursor: string | null = null;
  for (let page = 0; page < MAX_TEST_PAGES; page += 1) {
    const query = new URLSearchParams({ projectId, limit: "100" });
    if (cursor) query.set("cursor", cursor);
    const body: TestListResponse = await json<TestListResponse>(`/v1/tests?${query}`);
    if (!body || !Array.isArray(body.tests)) throw new ApiError(200, "The test list came back without tests.", "bad_response");
    tests.push(...body.tests);
    cursor = body.nextCursor ?? null;
    if (!cursor) return tests;
  }
  throw new ApiError(200, `The test list ran past ${MAX_TEST_PAGES} pages.`, "bad_response");
}

/** GET /v1/runs: newest first, one page, optionally one project's and one test's (the two filters combine). */
export async function listRuns(limit = 20, projectId?: string, options: { readonly testId?: string | null } = {}): Promise<RunListResponse> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (projectId) query.set("projectId", projectId);
  if (options.testId) query.set("testId", options.testId);
  const body = await json<RunListResponse>(`/v1/runs?${query}`);
  if (!body || !Array.isArray(body.runs)) throw new ApiError(200, "The run list came back without runs.", "bad_response");
  return body;
}

/** POST /v1/tests/{testId}/runs: queues one real run of the test. A mobile test must name its platform. */
export async function startRun(testId: string, platform: "android"): Promise<TriggerRunResponse> {
  const body = await json<TriggerRunResponse>(`/v1/tests/${encodeURIComponent(testId)}/runs`, { method: "POST", json: { platform } });
  if (!body || typeof body.runId !== "string" || !body.runId) throw new ApiError(202, "The API answered without a run id.", "bad_response");
  return body;
}

/** POST /v1/projects: a new mobile project. Its name starts with the board's key ("APP Payments"), which puts it on that board. */
export async function createProject(name: string): Promise<ProjectSummary> {
  const body = await json<{ project?: ProjectSummary }>("/v1/projects", { method: "POST", json: { name, projectType: "mobile" } });
  if (!body?.project || typeof body.project.id !== "string") throw new ApiError(201, "The API answered without the new project.", "bad_response");
  return body.project;
}

/**
 * POST /v1/tests: a new plain-language mobile test, on. settings.group is its test group (the API has
 * no groups yet) and settings.app the app it runs against, as a FAD app key.
 */
export async function createTest(test: { readonly projectId: string; readonly title: string; readonly steps: readonly NewTestStep[]; readonly group: string; readonly app: string | null }): Promise<TestSummary> {
  const settings = { group: test.group, ...(test.app ? { app: test.app } : {}) };
  const body = await json<{ test?: TestSummary }>("/v1/tests", { method: "POST", json: { projectId: test.projectId, title: test.title, platform: "mobile", enabled: true, steps: test.steps, settings } });
  if (!body?.test || typeof body.test.id !== "string") throw new ApiError(201, "The API answered without the new test.", "bad_response");
  return body.test;
}

/** GET /v1/x/runs/{runId}/page */
export async function getRunPage(runId: string): Promise<RunPagePayload> {
  const body = await json<RunPagePayload>(`${runPath(runId)}/page`);
  if (!body || typeof body !== "object" || !body.run || !Array.isArray(body.events)) {
    throw new ApiError(200, "The run page came back incomplete.", "bad_response");
  }
  return body;
}

/**
 * GET /v1/x/runs/{runId}/status: a run's status block alone, read from the run record (the run
 * list's chip). An API from before the route answers 404 for it: then the whole page's.
 */
export async function getRunStatus(runId: string): Promise<RunPageStatus> {
  let body: { status?: RunPageStatus } | RunPagePayload;
  try {
    body = await json<{ status?: RunPageStatus }>(`${runPath(runId)}/status`);
  } catch (error) {
    if (!(error instanceof ApiError) || error.status !== 404 || error.code === "not_found") throw error;
    body = await getRunPage(runId);
  }
  if (!body?.status || typeof body.status !== "object" || typeof body.status.status !== "string") {
    throw new ApiError(200, "The run's status came back incomplete.", "bad_response");
  }
  return body.status;
}

/**
 * GET /v1/x/runs/statuses: the status block of each named run, in one call (the run list's chips).
 * A run the API left out (not the team's, or gone) has none. Null from an API without the route: then
 * ask each run's getRunStatus.
 */
export async function getRunStatuses(runIds: readonly string[]): Promise<ReadonlyMap<string, RunPageStatus> | null> {
  let body: { statuses?: readonly { runId?: unknown; status?: RunPageStatus }[] };
  try {
    body = await json(`/v1/x/runs/statuses?ids=${runIds.map(encodeURIComponent).join(",")}`);
  } catch (error) {
    if (error instanceof ApiError && error.status === 404 && error.code !== "not_found") return null;
    throw error;
  }
  if (!body || !Array.isArray(body.statuses)) throw new ApiError(200, "The statuses came back incomplete.", "bad_response");
  const found = new Map<string, RunPageStatus>();
  for (const entry of body.statuses) {
    if (typeof entry?.runId === "string" && entry.status && typeof entry.status.status === "string") found.set(entry.runId, entry.status);
  }
  return found;
}

/** GET /v1/x/global: the Global Workspace's one payload (lib/global-payload.ts). */
export async function getGlobal(): Promise<GlobalPayload> {
  const body = await json<GlobalPayload>("/v1/x/global");
  if (!body || !Array.isArray(body.workspaces) || !body.global || !body.ticketQa || !Array.isArray(body.ticketQa.boards)) {
    throw new ApiError(200, "The workspace came back incomplete.", "bad_response");
  }
  return body;
}

/** GET /v1/x/runs/{runId}/evidence/{evidenceId}: the bytes plus the integrity headers. */
export async function getEvidence(runId: string, evidenceId: string): Promise<EvidenceFile> {
  const response = await request(`${runPath(runId)}/evidence/${encodeURIComponent(evidenceId)}`, "image/png");
  return {
    bytes: new Uint8Array(await response.arrayBuffer()),
    mediaType: response.headers.get("content-type") ?? "image/png",
    sha256: response.headers.get("x-evidence-sha256"),
    capturedAt: response.headers.get("x-evidence-captured-at"),
  };
}

/** GET /v1/x/runs/{runId}/screengraph: the stored screengraph.json bytes plus their recorded SHA-256 (404 no_screengraph without one). */
export async function getScreengraph(runId: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string | null }> {
  const response = await request(`${runPath(runId)}/screengraph`, "application/json");
  return { bytes: new Uint8Array(await response.arrayBuffer()), sha256: response.headers.get("x-evidence-sha256") };
}

/** GET /v1/x/runs/{runId}/app-map: the app map and this run's placements, as sent (404 no_app_map when the run isn't on one). */
export async function getAppMap(runId: string): Promise<unknown> {
  return json<unknown>(`${runPath(runId)}/app-map`);
}

/** GET /v1/x/runs/{runId}/recording: the run's MP4, when its engine kept one (e2e does). */
export async function getRecording(runId: string): Promise<{ bytes: Uint8Array<ArrayBuffer>; sha256: string | null }> {
  const response = await request(`${runPath(runId)}/recording`, "video/mp4");
  return { bytes: new Uint8Array(await response.arrayBuffer()), sha256: response.headers.get("x-evidence-sha256") };
}

/** GET /v1/x/runs/{runId}/console: logcat as run-page console records. */
export async function getConsole(runId: string): Promise<readonly BrowserDebuggerRecord[]> {
  const body = await json<unknown>(`${runPath(runId)}/console`);
  if (!Array.isArray(body)) throw new ApiError(200, "The console log came back in an unexpected shape.", "bad_response");
  return body as BrowserDebuggerRecord[];
}
