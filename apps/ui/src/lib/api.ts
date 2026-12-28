// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

// Typed same-origin client for the local QA.army /v1 API.
// Types come from the versioned contract; nothing here is validated against a schema
// at runtime, so every screen still checks the fields it relies on.

import type { components, paths } from "@qa-army/contracts";

export type Schemas = components["schemas"];
export type Workspace = Schemas["Workspace"];
export type WorkspaceView = Schemas["WorkspaceView"];
export type Project = Schemas["Project"];
export type TestAccount = Schemas["TestAccount"];
export type TestAccountInput = Schemas["TestAccountInput"];
export type TestGroup = Schemas["TestGroup"];
export type TestVersion = Schemas["TestVersion"];
export type TestVersionSummary = Schemas["TestVersionSummary"];
export type WorkspaceMemoryContext = Schemas["WorkspaceMemoryContext"];
export type Memory = Schemas["Memory"];
export type Run = Schemas["Run"];
export type RunSummary = Schemas["RunSummary"];
export type Admission = Schemas["Admission"];
export type Candidate = Schemas["Candidate"];
export type RunEvent = Schemas["RunEvent"];
export type Receipt = Schemas["Receipt"];
export type Evidence = Schemas["Evidence"];
export type Step = Schemas["Step"];
export type Access = Schemas["Access"];
export type RunLocation = Schemas["RunLocation"];
export type Problem = Schemas["Problem"];

type Ok<P extends keyof paths, M extends "get" | "post"> =
  paths[P][M] extends { responses: infer R }
    ? R extends { 200: { content: { "application/json": infer B } } } ? B
      : R extends { 202: { content: { "application/json": infer B } } } ? B
      : never
    : never;

/** Why a request did not produce data. A failure is never rendered as an empty result. */
export type FailureKind = "denied" | "missing" | "unavailable" | "invalid" | "conflict";

export class ApiError extends Error {
  readonly kind: FailureKind;
  readonly status: number | null;
  readonly code: string | null;
  constructor(kind: FailureKind, status: number | null, code: string | null, message: string) {
    super(message);
    this.kind = kind;
    this.status = status;
    this.code = code;
  }
}

function kindFor(status: number): FailureKind {
  if (status === 401 || status === 403) return "denied";
  if (status === 404) return "missing";
  if (status === 409) return "conflict";
  if (status >= 400 && status < 500) return "invalid";
  return "unavailable";
}

function isProblem(value: unknown): value is Problem {
  return typeof value === "object" && value !== null
    && typeof (value as Problem).code === "string" && typeof (value as Problem).message === "string";
}

const seg = encodeURIComponent;

export interface RunListOptions {
  idempotencyKey?: string;
  testId?: string;
  limit?: number;
  offset?: number;
  before?: string;
  latestPerTest?: boolean;
}

function runQuery(options?: RunListOptions) {
  if (!options) return "";
  const params = new URLSearchParams();
  if (options.idempotencyKey) params.set("idempotencyKey", options.idempotencyKey);
  if (options.testId) params.set("testId", options.testId);
  if (options.limit !== undefined) params.set("limit", String(options.limit));
  if (options.offset !== undefined) params.set("offset", String(options.offset));
  if (options.before) params.set("before", options.before);
  if (options.latestPerTest !== undefined) params.set("latestPerTest", options.latestPerTest ? "true" : "false");
  const qs = params.toString();
  return qs ? `?${qs}` : "";
}

async function request<T>(path: string, init: RequestInit = {}, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(path, {
      ...init,
      signal,
      credentials: "same-origin",
      headers: { accept: "application/json", ...(init.body ? { "content-type": "application/json" } : {}), ...init.headers },
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError("unavailable", null, null, "The QA.army API could not be reached.");
  }
  const text = await response.text();
  let body: unknown = undefined;
  if (text) {
    try { body = JSON.parse(text); } catch { body = undefined; }
  }
  if (!response.ok) {
    const problem = isProblem(body) ? body : null;
    throw new ApiError(kindFor(response.status), response.status, problem?.code ?? null,
      problem?.message ?? `The API answered HTTP ${response.status}.`);
  }
  if (body === undefined) throw new ApiError("invalid", response.status, null, "The API returned a response this page cannot read.");
  return body as T;
}

export function runPath(workspaceId: string, projectId: string, runId: string) {
  return `/v1/workspaces/${seg(workspaceId)}/projects/${seg(projectId)}/runs/${seg(runId)}`;
}

export function evidencePath(run: Pick<Run, "workspaceId" | "projectId" | "runId">, evidenceId: string) {
  return `${runPath(run.workspaceId, run.projectId, run.runId)}/evidence/${seg(evidenceId)}`;
}

export const api = {
  listWorkspaces: (signal?: AbortSignal) =>
    request<Ok<"/v1/workspaces", "get">>("/v1/workspaces", {}, signal),
  getWorkspace: (workspaceId: string, signal?: AbortSignal) =>
    request<Ok<"/v1/workspaces/{workspaceId}", "get">>(`/v1/workspaces/${seg(workspaceId)}`, {}, signal),
  listTestAccounts: (workspaceId: string, projectId: string) =>
    request<TestAccount[]>(`/v1/workspaces/${seg(workspaceId)}/projects/${seg(projectId)}/test-accounts`),
  listWorkspaceTestAccounts: (workspaceId: string) =>
    request<TestAccount[]>(`/v1/workspaces/${seg(workspaceId)}/test-accounts`),
  saveTestAccount: (account: TestAccountInput) =>
    request<TestAccount>(
      account.projectId
        ? `/v1/workspaces/${seg(account.workspaceId)}/projects/${seg(account.projectId)}/test-accounts/${seg(account.id)}`
        : `/v1/workspaces/${seg(account.workspaceId)}/test-accounts/${seg(account.id)}`,
      { method: "PUT", body: JSON.stringify(account) }),
  revokeTestAccount: (account: TestAccount) =>
    request<TestAccount>(
      account.projectId
        ? `/v1/workspaces/${seg(account.workspaceId)}/projects/${seg(account.projectId)}/test-accounts/${seg(account.id)}`
        : `/v1/workspaces/${seg(account.workspaceId)}/test-accounts/${seg(account.id)}`,
      { method: "DELETE" }),
  listTestGroups: (workspaceId: string, projectId: string, signal?: AbortSignal) => request<TestGroup[]>(
    `/v1/workspaces/${seg(workspaceId)}/projects/${seg(projectId)}/test-groups`, {}, signal),
  saveTestGroup: (project: Project, id: string, body: Schemas["TestGroupInput"]) => request<TestGroup>(
    `/v1/workspaces/${seg(project.workspaceId)}/projects/${seg(project.id)}/test-groups/${seg(id)}`, { method: "PUT", body: JSON.stringify(body) }),
  assignTestGroup: (project: Project, testId: string, groupId: string, previousGroupId: string, previousRevision: number) => request<Schemas["TestGroupAssignment"]>(
    `/v1/workspaces/${seg(project.workspaceId)}/projects/${seg(project.id)}/tests/${seg(testId)}/group`,
    { method: "PUT", body: JSON.stringify({ groupId, previousGroupId, previousRevision }) }),
  listTests: (workspaceId: string, projectId: string, signal?: AbortSignal) =>
    request<Ok<"/v1/workspaces/{workspaceId}/projects/{projectId}/tests", "get">>(
      `/v1/workspaces/${seg(workspaceId)}/projects/${seg(projectId)}/tests`, {}, signal),
  getTestVersion: (workspaceId: string, projectId: string, testId: string, revision: number, signal?: AbortSignal) =>
    request<Ok<"/v1/workspaces/{workspaceId}/projects/{projectId}/tests/{testId}/versions/{revision}", "get">>(
      `/v1/workspaces/${seg(workspaceId)}/projects/${seg(projectId)}/tests/${seg(testId)}/versions/${revision}`, {}, signal),
  saveMemory: (memory: Memory) => request<Memory>(
    memory.projectId
      ? `/v1/workspaces/${seg(memory.workspaceId)}/projects/${seg(memory.projectId)}/memory/${seg(memory.id)}/versions/${memory.revision}`
      : `/v1/workspaces/${seg(memory.workspaceId)}/memory/${seg(memory.id)}/versions/${memory.revision}`,
    { method: "PUT", body: JSON.stringify(memory) }),
  saveTestRevision: (test: TestVersion) => request<TestVersion>(
    `/v1/workspaces/${seg(test.workspaceId)}/projects/${seg(test.projectId)}/tests/${seg(test.id)}/versions/${test.revision}`,
    { method: "PUT", body: JSON.stringify(test) }),
  listMemory: (workspaceId: string, projectId: string, signal?: AbortSignal) =>
    request<Ok<"/v1/workspaces/{workspaceId}/projects/{projectId}/memory", "get">>(
      `/v1/workspaces/${seg(workspaceId)}/projects/${seg(projectId)}/memory`, {}, signal),
  listWorkspaceMemory: (workspaceId: string, signal?: AbortSignal) =>
    request<Ok<"/v1/workspaces/{workspaceId}/memory", "get">>(
      `/v1/workspaces/${seg(workspaceId)}/memory`, {}, signal),
  getWorkspaceMemoryContext: (workspaceId: string, signal?: AbortSignal) =>
    request<Ok<"/v1/workspaces/{workspaceId}/memory/context", "get">>(
      `/v1/workspaces/${seg(workspaceId)}/memory/context`, {}, signal),
  listEngines: () => request<Ok<"/v1/engines", "get">>("/v1/engines"),
  submitRun: (admission: Admission) =>
    request<Ok<"/v1/workspaces/{workspaceId}/projects/{projectId}/runs", "post">>(
      `/v1/workspaces/${seg(admission.workspaceId)}/projects/${seg(admission.projectId)}/runs`,
      { method: "POST", body: JSON.stringify(admission) }),
  listRuns: (workspaceId: string, projectId: string, optionsOrSignal?: RunListOptions | AbortSignal, signal?: AbortSignal) => {
    const opts = optionsOrSignal instanceof AbortSignal ? undefined : optionsOrSignal;
    const sig = optionsOrSignal instanceof AbortSignal ? optionsOrSignal : signal;
    return request<Ok<"/v1/workspaces/{workspaceId}/projects/{projectId}/runs", "get">>(
      `/v1/workspaces/${seg(workspaceId)}/projects/${seg(projectId)}/runs${runQuery(opts)}`, {}, sig);
  },
  listRunSummaries: (workspaceId: string, projectId: string, options?: Omit<RunListOptions, "idempotencyKey">, signal?: AbortSignal) =>
    request<Ok<"/v1/workspaces/{workspaceId}/projects/{projectId}/runs/summaries", "get">>(
      `/v1/workspaces/${seg(workspaceId)}/projects/${seg(projectId)}/runs/summaries${runQuery(options)}`, {}, signal),
  resolveRun: (runId: string, signal?: AbortSignal) =>
    request<Ok<"/v1/runs/{runId}/location", "get">>(`/v1/runs/${seg(runId)}/location`, {}, signal),
  getRun: (location: RunLocation, signal?: AbortSignal) =>
    request<Ok<"/v1/workspaces/{workspaceId}/projects/{projectId}/runs/{runId}", "get">>(
      runPath(location.workspaceId, location.projectId, location.runId), {}, signal),
  getRunEvents: (location: RunLocation, after: number, signal?: AbortSignal) =>
    request<Ok<"/v1/workspaces/{workspaceId}/projects/{projectId}/runs/{runId}/events", "get">>(
      `${runPath(location.workspaceId, location.projectId, location.runId)}/events?after=${after}`, {}, signal),
  getReceipt: (location: RunLocation, signal?: AbortSignal) =>
    request<Ok<"/v1/workspaces/{workspaceId}/projects/{projectId}/runs/{runId}/receipt", "get">>(
      `${runPath(location.workspaceId, location.projectId, location.runId)}/receipt`, {}, signal),
  requestCancellation: (location: RunLocation) =>
    request<Ok<"/v1/workspaces/{workspaceId}/projects/{projectId}/runs/{runId}/cancel", "post">>(
      `${runPath(location.workspaceId, location.projectId, location.runId)}/cancel`, { method: "POST" }),
  listProjectBugs: (projectId: string, filters?: { stateGroup?: Schemas["BugStateGroup"]; category?: Schemas["BugCategory"]; severity?: Schemas["BugSeverity"] }) => {
    const params = new URLSearchParams();
    if (filters?.stateGroup) params.set("stateGroup", filters.stateGroup);
    if (filters?.category) params.set("category", filters.category);
    if (filters?.severity) params.set("severity", filters.severity);
    const qs = params.toString();
    return request<Schemas["ProjectBugList"]>(`/v1/projects/${seg(projectId)}/bugs${qs ? `?${qs}` : ""}`);
  },
  getProjectBug: (projectId: string, bugId: string) =>
    request<Schemas["ProjectBugDetail"]>(`/v1/projects/${seg(projectId)}/bugs/${seg(bugId)}`),
  triageProjectBug: (projectId: string, bugId: string, input: Schemas["ProjectBugTriageInput"]) =>
    request<Schemas["ProjectBug"]>(`/v1/projects/${seg(projectId)}/bugs/${seg(bugId)}`, { method: "PATCH", body: JSON.stringify(input) }),
  dispatchProjectBugFix: (projectId: string, bugId: string, targetMode?: "PR_HEAD" | "DEFAULT_BRANCH") =>
    request<Schemas["ProjectBugFixResponse"]>(`/v1/projects/${seg(projectId)}/bugs/${seg(bugId)}/fix`, {
      method: "POST",
      body: JSON.stringify(targetMode ? { targetMode } : {}),
    }),
  updateProjectBugSettings: (projectId: string, settings: Schemas["ProjectBugSettings"]) =>
    request<Schemas["ProjectBugSettings"]>(`/v1/projects/${seg(projectId)}/settings/bugs`, { method: "PATCH", body: JSON.stringify(settings) }),
  /** Raw evidence bytes. Scope is enforced by the server; the page only reads what it is served. */
  async getEvidenceBytes(run: Pick<Run, "workspaceId" | "projectId" | "runId">, evidenceId: string, signal?: AbortSignal) {
    let response: Response;
    try {
      response = await fetch(evidencePath(run, evidenceId), { signal, credentials: "same-origin" });
    } catch (error) {
      if (signal?.aborted) throw error;
      throw new ApiError("unavailable", null, null, "Evidence could not be reached.");
    }
    if (!response.ok) throw new ApiError(kindFor(response.status), response.status, null, `Evidence answered HTTP ${response.status}.`);
    return new Uint8Array(await response.arrayBuffer());
  },
};

export function describeFailure(error: unknown, subject: string): { kind: FailureKind; title: string; detail: string } {
  if (error instanceof ApiError) {
    const detail = error.message + (error.code ? ` (${error.code})` : "");
    if (error.kind === "denied") return { kind: error.kind, title: `You do not have access to ${subject}.`, detail };
    if (error.kind === "missing") return { kind: error.kind, title: `${capitalize(subject)} was not found in a scope you can read.`, detail };
    if (error.kind === "unavailable") return { kind: error.kind, title: `${capitalize(subject)} is unavailable right now.`, detail };
    if (error.kind === "conflict") return { kind: error.kind, title: `${capitalize(subject)} conflicts with stored data.`, detail };
    return { kind: error.kind, title: `${capitalize(subject)} could not be read.`, detail };
  }
  return { kind: "unavailable", title: `${capitalize(subject)} could not be loaded.`, detail: error instanceof Error ? error.message : "Unknown error." };
}

function capitalize(value: string) { return value.charAt(0).toUpperCase() + value.slice(1); }
