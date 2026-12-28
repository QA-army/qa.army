// SPDX-License-Identifier: MIT
import { PRODUCTION_AGENT_ENDPOINTS } from "./agent-endpoints.js";
import { evidenceMetadata } from "./evidence-metadata.js";
import { type ExecutionPlatform } from "./platforms.js";
export interface RunCharge {
  readonly state: "RESERVED" | "CONSUMED" | "RELEASED";
  readonly units: number;
}

export interface RunReceipt {
  readonly id: string;
  readonly status: RunStatus;
  readonly workspace_id: string;
  readonly project_id: string;
  readonly test_group_id: string | null;
  readonly test_id: string;
  readonly run_url: string;
  readonly context_schema_version: 1 | 2 | 3 | 4 | 5;
  readonly test_version?: number | null;
  readonly journey?: Readonly<Record<string, unknown>>;
  readonly handoff?: Readonly<Record<string, unknown>>;
  readonly charge?: RunCharge | null;
  readonly context_hash: string;
  readonly resolved_at: string;
  readonly cancellation_requested_at: string | null;
  readonly completed_at: string | null;
  readonly outcome_summary: string | null;
}

export type RunStatus = "READY" | "QUEUED" | "PROVISIONING" | "RUNNING" | "PASSED" | "FAILED" | "ERROR" | "CANCELLED";
export interface RunWatchBatch {
  readonly run: RunReceipt;
  readonly events: readonly { readonly sequence: number; readonly state: string; readonly occurred_at: string }[];
  readonly next_after: number;
  readonly terminal: boolean;
}

export interface RunListReceipt {
  readonly runs: readonly RunReceipt[];
  readonly next_before: string | null;
}

export interface CommandRuntime {
  readonly now: () => number;
  readonly sleep: (milliseconds: number) => Promise<void>;
}

export interface ApiAccessTokenProvider {
  accessToken(): Promise<string>;
  reexchangeAfterUnauthorized(rejectedToken?: string): Promise<string>;
}

const defaultCommandRuntime: CommandRuntime = {
  now: () => performance.now(),
  sleep: (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
};

const BASE_POLL_CAP_MS = 3_000;
const MAX_POLL_CAP_MS = 30_000;
const POLL_STEP_PER_WAIT_MS = 1_000;

export function pollCapMs(activeWaits: number, initialIntervalMs: number): number {
  const concurrencyCap = Math.min(
    MAX_POLL_CAP_MS,
    Math.max(BASE_POLL_CAP_MS, Math.max(1, activeWaits) * POLL_STEP_PER_WAIT_MS),
  );
  return Math.max(initialIntervalMs, concurrencyCap);
}

export class ApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
    readonly retryAfterMs: number | undefined = undefined,
    readonly code?: string,
  ) {
    super(message);
    this.name = "ApiError";
  }
}

export const ApiHttpError = ApiError;
export type ApiHttpError = ApiError;

export class VenkatApi {
  private activeWaits = 0;
  private rateLimitUntil = 0;

  constructor(
    private readonly baseUrl: string,
    private readonly credential: string | ApiAccessTokenProvider,
    private readonly request: typeof fetch = fetch,
    private readonly commandRuntime: CommandRuntime = defaultCommandRuntime,
    /** The only app origin accepted in returned run/dashboard links (test env or production). */
    readonly appOrigin: string = PRODUCTION_AGENT_ENDPOINTS.appOrigin,
  ) {}

  async create(testId: string, platform?: ExecutionPlatform): Promise<RunReceipt> {
    const body = platform ? { test_id: testId, platform } : { test_id: testId };
    return this.call("/v1/runs", "POST", body, randomUUID()) as Promise<RunReceipt>;
  }

  async list(testId: string, before?: string, limit = 20, trigger?: "manual" | "deploy"): Promise<RunListReceipt> {
    const search = new URLSearchParams({ test_id: testId, limit: String(limit) });
    if (before) search.set("before", before);
    if (trigger !== undefined) search.set("trigger", trigger);
    return this.call(`/v1/runs?${search.toString()}`, "GET") as Promise<RunListReceipt>;
  }

  async get(runId: string): Promise<RunReceipt> {
    return this.call(`/v1/runs/${encodeURIComponent(runId)}`, "GET") as Promise<RunReceipt>;
  }

  async start(runId: string): Promise<RunReceipt> {
    return this.call(`/v1/runs/${encodeURIComponent(runId)}/start`, "POST", undefined, randomUUID()) as Promise<RunReceipt>;
  }

  async watch(runId: string, after = 0): Promise<RunWatchBatch> {
    return this.call(`/v1/runs/${encodeURIComponent(runId)}/events?after=${after}`, "GET") as Promise<RunWatchBatch>;
  }

  async cancel(runId: string): Promise<RunReceipt> {
    return this.call(`/v1/runs/${encodeURIComponent(runId)}/cancel`, "POST", undefined, randomUUID()) as Promise<RunReceipt>;
  }

  async wait(runId: string, timeoutMs = 15 * 60_000, initialIntervalMs = 1_000): Promise<RunReceipt> {
    return this.pollUntil(
      () => this.get(runId),
      (run) => terminalRun(run.status),
      timeoutMs,
      initialIntervalMs,
      `QA.army Run wait timed out after ${timeoutMs}ms`,
    );
  }

  async pollUntil<T>(
    poll: () => Promise<T>,
    isTerminal: (value: T) => boolean,
    timeoutMs: number,
    initialIntervalMs: number,
    timeoutMessage: string,
    runtime: CommandRuntime = this.commandRuntime,
  ): Promise<T> {
    const startedAt = runtime.now();
    let intervalMs = initialIntervalMs;
    let rateLimitBackoffMs = 0;
    const shareRateLimit = runtime === this.commandRuntime;
    this.activeWaits += 1;
    try {
      while (true) {
        while (shareRateLimit && this.rateLimitUntil > 0) {
          const now = runtime.now();
          const cooldownMs = this.rateLimitUntil - now;
          if (cooldownMs <= 0) break;
          const remaining = timeoutMs - (now - startedAt);
          if (remaining <= 0 || cooldownMs > remaining) {
            throw new Error(timeoutMessage);
          }
          await runtime.sleep(cooldownMs);
          if (runtime.now() <= now) break;
        }
        let value: T;
        try {
          value = await poll();
        } catch (error) {
          if (!(error instanceof ApiHttpError) || error.status !== 429) throw error;
          const now = runtime.now();
          const remaining = timeoutMs - (now - startedAt);
          if (remaining <= 0) throw new Error(timeoutMessage);
          const capMs = pollCapMs(this.activeWaits, initialIntervalMs);
          let delayMs: number;
          if (error.retryAfterMs !== undefined) {
            if (error.retryAfterMs > remaining) throw error;
            delayMs = error.retryAfterMs > 0 ? error.retryAfterMs : Math.min(initialIntervalMs, remaining);
          } else {
            delayMs = rateLimitBackoffMs > 0 ? rateLimitBackoffMs : Math.max(intervalMs, capMs);
            rateLimitBackoffMs = Math.min(delayMs * 2, MAX_POLL_CAP_MS);
            delayMs = Math.min(delayMs, remaining);
          }
          if (shareRateLimit) {
            this.rateLimitUntil = Math.max(this.rateLimitUntil, now + delayMs);
          }
          await runtime.sleep(delayMs);
          continue;
        }
        rateLimitBackoffMs = 0;
        if (isTerminal(value)) return value;
        const elapsed = runtime.now() - startedAt;
        if (elapsed >= timeoutMs) throw new Error(timeoutMessage);
        const capMs = pollCapMs(this.activeWaits, initialIntervalMs);
        const sleepMs = Math.min(intervalMs, capMs, timeoutMs - elapsed);
        await runtime.sleep(sleepMs);
        intervalMs = Math.min(intervalMs * 2, capMs);
      }
    } finally {
      this.activeWaits -= 1;
    }
  }

  async operation(
    path: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE" = "GET",
    body?: unknown,
    version?: number,
    idempotencyKey?: string,
  ): Promise<unknown> {
    return this.call(path, method, body, idempotencyKey ?? (method === "POST" ? randomUUID() : undefined), version);
  }

  async fetchSigned(url: URL, signal?: AbortSignal): Promise<Response> {
    return this.request(url, { redirect: "error", ...(signal ? { signal } : {}) });
  }

  private async call(
    path: string,
    method: "GET" | "POST" | "PATCH" | "PUT" | "DELETE",
    body?: unknown,
    key?: string,
    version?: number,
    signal?: AbortSignal,
  ) {
    const url = `${this.baseUrl.replace(/\/$/, "")}${path}`;
    const init = {
      method,
      headers: {
        accept: "application/json",
        ...(body ? { "content-type": "application/json" } : {}),
        ...(key ? { "idempotency-key": key } : {}),
        ...(version ? { "if-match": String(version) } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      ...(signal ? { signal } : {}),
    } satisfies RequestInit;
    const token = await this.accessToken();
    let response = await this.authorizedRequest(url, init, token);
    if (response.status === 401 && typeof this.credential !== "string") {
      await response.body?.cancel().catch(() => undefined);
      response = await this.authorizedRequest(url, init, await this.credential.reexchangeAfterUnauthorized(token));
    }
    if (!response.ok) throw await apiFailure(response);
    if (response.status === 204) return undefined;
    let payload: unknown;
    try { payload = await response.json(); }
    catch { throw new Error("QA.army returned an invalid API response"); }
    return /^\/v1\/runs\/run_[a-f0-9]{32}\/evidence$/.test(path)
      ? evidenceMetadata(payload,path.split("/")[3]!)
      : path.startsWith("/v1/runs?")
      ? parseRunList(payload, new URL(url).searchParams.get("trigger"), this.appOrigin)
      : path.includes("/events?")
      ? parseWatch(payload, this.appOrigin)
      : path.endsWith("/share-links")
      ? payload
      : path === "/v1/runs" || path.startsWith("/v1/runs/")
      ? parseRun(record(payload).run, this.appOrigin)
      : payload;
  }

  private accessToken(): Promise<string> {
    return typeof this.credential === "string"
      ? Promise.resolve(this.credential)
      : this.credential.accessToken();
  }

  private authorizedRequest(url: string, init: RequestInit, accessToken: string): Promise<Response> {
    return this.request(url, {
      ...init,
      redirect: "error",
      headers: { ...init.headers, authorization: `Bearer ${accessToken}` },
    });
  }
}

function parseRetryAfterMs(header: string | null): number | undefined {
  if (!header) return undefined;
  const trimmed = header.trim();
  if (!trimmed) return undefined;
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds)) return Number.MAX_SAFE_INTEGER;
    const ms = Math.max(0, Math.ceil(seconds * 1_000));
    return Number.isSafeInteger(ms) ? ms : Number.MAX_SAFE_INTEGER;
  }
  const parsedDate = Date.parse(trimmed);
  if (!Number.isNaN(parsedDate)) {
    return Math.max(0, parsedDate - Date.now());
  }
  return undefined;
}

async function apiFailure(response: Response): Promise<ApiError> {
  const problem = await readProblem(response);
  const retryAfterMs = parseRetryAfterMs(response.headers.get("retry-after"));
  if (response.status === 403) {
    return new ApiError(
      problem
        ? `QA.army API request forbidden (${problem.code}): ${problem.title}`
        : "QA.army API request failed (403)",
      response.status,
      retryAfterMs,
      problem?.code,
    );
  }
  if (problem) {
    return new ApiError(
      `QA.army API request failed (${response.status} ${problem.code}): ${problem.title}`,
      response.status,
      retryAfterMs,
      problem.code,
    );
  }
  return new ApiError(`QA.army API request failed (${response.status})`, response.status, retryAfterMs);
}

async function readProblem(response: Response): Promise<{ readonly code: string; readonly title: string } | undefined> {
  try {
    const body = record(await response.json());
    const code = string(body.code);
    const title = string(body.title);
    if (!/^[a-z][a-z0-9_]{1,63}$/.test(code) || title.length < 1 || title.length > 500) return undefined;
    return { code, title };
  } catch {
    return undefined;
  }
}

function parseRun(value: unknown, appOrigin: string): RunReceipt {
  const run = record(value);
  if (!isStatus(run.status) || (run.context_schema_version !== 1 && run.context_schema_version !== 2 && run.context_schema_version !== 3 && run.context_schema_version !== 4 && run.context_schema_version !== 5)) throw new Error("QA.army returned an invalid Run receipt");
  const hash = string(run.context_hash);
  if (!/^sha256:[a-f0-9]{64}$/.test(hash)) throw new Error("QA.army returned an invalid Run receipt");
  return {
    id: string(run.id), status: run.status, workspace_id: string(run.workspace_id),
    project_id: string(run.project_id), test_group_id: run.test_group_id === null ? null : string(run.test_group_id),
    test_id: string(run.test_id), run_url: runUrl(run.run_url, run, appOrigin),
    context_schema_version: run.context_schema_version, context_hash: hash,
    ...(run.test_version !== undefined ? {test_version: frozenTestVersion(run.test_version)} : {}),
    ...(run.journey ? {journey:record(run.journey)} : {}),
    ...(run.handoff && typeof run.handoff === "object" && !Array.isArray(run.handoff) ? { handoff: record(run.handoff) } : {}),
    ...(run.charge !== undefined ? { charge: parseRunCharge(run.charge) } : {}),
    resolved_at: string(run.resolved_at),
    cancellation_requested_at: nullableString(run.cancellation_requested_at),
    completed_at: nullableString(run.completed_at), outcome_summary: nullableString(run.outcome_summary),
  };
}
function runUrl(value: unknown, run: Readonly<Record<string, unknown>>, appOrigin: string): string {
  const result = string(value);
  let parsed: URL;
  try { parsed = new URL(result); } catch { return invalid(); }
  const expectedSuffix = `/projects/${string(run.project_id)}/tests/${string(run.test_id)}/runs/${string(run.id)}`;
  if (parsed.origin !== appOrigin || parsed.search || parsed.hash
    || !/^\/dashboard\/[^/]+\/projects\//.test(parsed.pathname) || !parsed.pathname.endsWith(expectedSuffix)) invalid();
  return result;
}
function parseWatch(value: unknown, appOrigin: string): RunWatchBatch {
  const payload = record(value); const events = Array.isArray(payload.events) ? payload.events : invalid();
  if (typeof payload.terminal !== "boolean" || !Number.isInteger(payload.next_after)) invalid();
  return {
    run: parseRun(payload.run, appOrigin),
    events: events.map((value) => { const event = record(value); return {
      sequence: number(event.sequence), state: string(event.state), occurred_at: string(event.occurred_at),
    }; }),
    next_after: number(payload.next_after), terminal: payload.terminal,
  };
}
const VALID_RUN_TRIGGERS = new Set(["manual", "deploy", "schedule"]);

function parseRunList(value: unknown, trigger: string | null, appOrigin: string): RunListReceipt {
  const payload = record(value);
  if (!Array.isArray(payload.runs)) invalid();
  const nextBefore = payload.next_before;
  if (nextBefore !== null && typeof nextBefore !== "string") invalid();
  const runs: RunReceipt[] = [];
  for (const item of payload.runs) {
    const raw = record(item);
    const parsed = parseRun(raw, appOrigin);
    if (trigger !== null) {
      if (typeof raw.trigger !== "string" || !VALID_RUN_TRIGGERS.has(raw.trigger)) {
        throw new Error("QA.army returned Run evidence that does not match the requested trigger");
      }
      if (raw.trigger !== trigger) continue;
    }
    runs.push(parsed);
  }
  return { runs, next_before: nextBefore as string | null };
}
function terminalRun(status: RunStatus) { return ["PASSED", "FAILED", "ERROR", "CANCELLED"].includes(status); }
function isStatus(value: unknown): value is RunStatus { return typeof value === "string" && ["READY", "QUEUED", "PROVISIONING", "RUNNING", "PASSED", "FAILED", "ERROR", "CANCELLED"].includes(value); }
function nullableString(value: unknown): string | null { return value === null || value === undefined ? null : string(value); }
function timestamp(value: unknown): string { const text = string(value); if (Number.isNaN(Date.parse(text))) invalid(); return text; }
function number(value: unknown): number { if (typeof value !== "number" || !Number.isInteger(value)) invalid(); return value; }
function invalid(): never { throw new Error("QA.army returned an invalid Run receipt"); }
function randomUUID() { return globalThis.crypto.randomUUID(); }
function record(value: unknown): Record<string, unknown> { if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("QA.army returned an invalid Run receipt"); return value as Record<string, unknown>; }
function string(value: unknown): string { if (typeof value !== "string") throw new Error("QA.army returned an invalid Run receipt"); return value; }

function frozenTestVersion(value: unknown): number | null {
  if (value === null) return null;
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) throw new Error('QA.army returned an invalid immutable Test version');
  return value;
}

function parseRunCharge(value: unknown): RunCharge | null {
  if (value === null) return null;
  const charge = record(value);
  if (charge.state !== "RESERVED" && charge.state !== "CONSUMED" && charge.state !== "RELEASED") {
    invalid();
  }
  if (typeof charge.units !== "number" || !Number.isInteger(charge.units) || charge.units < 0 || charge.units > 12) {
    invalid();
  }
  return charge as unknown as RunCharge;
}
