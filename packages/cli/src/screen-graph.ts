// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import { type CommandRuntime, type VenkatApi } from "./api.js";

const invalidGraph = "QA.army returned an invalid screen graph";
const invalidScreen = "QA.army returned an invalid screen";
const idempotencyPattern = /^[A-Za-z0-9._:-]{1,128}$/;
const depthRange = { min: 0, max: 4, fallback: 2 };
const budgetRange = { min: 1, max: 12, fallback: 8 };
const platforms = ["web", "ios", "android", "desktop", "mac"] as const;
const actions = ["click", "type", "navigate"] as const;

export interface ScreenGraphIo {
  readonly out: (value: string) => void;
  readonly error: (value: string) => void;
}

interface ScreenRef {
  readonly id: string;
  readonly route: string;
  readonly title: string;
  readonly url: string;
  readonly platform: string;
  readonly elementCount: number;
  readonly raw: Record<string, unknown>;
}

interface EdgeRef {
  readonly id: string;
  readonly from: string;
  readonly to: string;
  readonly action: (typeof actions)[number];
  readonly selector: string | null;
  readonly semanticTarget: string | null;
}

interface JourneyRef {
  readonly id: string;
  readonly name: string;
  readonly edgeIds: readonly string[];
  readonly toScreenId: string;
}

interface ParsedGraph {
  readonly raw: Record<string, unknown>;
  readonly id: string;
  readonly status: "RUNNING" | "COMPLETED" | "FAILED";
  readonly startUrl: string;
  readonly runId: string;
  readonly error: string | null;
  readonly screens: readonly ScreenRef[];
  readonly edges: readonly EdgeRef[];
  readonly journeys: readonly JourneyRef[];
}

interface JourneyStepView {
  readonly edge_id: string;
  readonly from: string | null;
  readonly to: string | null;
  readonly action: (typeof actions)[number] | null;
  readonly selector: string | null;
  readonly semantic_target: string | null;
  readonly missing: boolean;
}

interface JourneyView {
  readonly id: string;
  readonly name: string;
  readonly edge_ids: readonly string[];
  readonly to_screen_id: string;
  readonly path_ok: boolean;
  readonly steps: readonly JourneyStepView[];
}

export async function runScreenGraphCommand(
  args: readonly string[],
  api: VenkatApi,
  io: ScreenGraphIo,
  runtime: CommandRuntime,
  json: boolean,
): Promise<number> {
  const action = args[0];
  if (action !== "crawl" && action !== "get" && action !== "journeys") {
    throw new Error(`Unknown command: screen-graph ${action ?? ""}`.trim());
  }
  const parsed = splitArgs(args.slice(1));
  if (action === "crawl") return crawl(parsed, api, io, runtime, json);
  if (action === "get") return get(parsed, api, io, json);
  return journeys(parsed, api, io, json);
}

async function crawl(
  parsed: ParsedArgs,
  api: VenkatApi,
  io: ScreenGraphIo,
  runtime: CommandRuntime,
  json: boolean,
): Promise<number> {
  onlyFlags(parsed.flags, ["--project", "--depth", "--budget", "--request-key", "--timeout", "--interval"]);
  const url = onePositional(parsed.positionals, "URL");
  const projectId = requireId(required(parsed.flags, "--project"), "prj", "--project");
  const depth = boundedInteger(parsed.flags.get("--depth"), depthRange, "--depth");
  const budget = boundedInteger(parsed.flags.get("--budget"), budgetRange, "--budget");
  const key = idempotencyKey(parsed.flags.get("--request-key"));
  assertWaitOptions(parsed);
  const payload = await api.operation("/v1/screen-graphs", "POST", {
    app_id: projectId,
    start_url: httpsUrl(url),
    platform: "web",
    max_depth: depth,
    page_budget: budget,
  }, undefined, key);
  let { graph, duplicate } = parseEnvelope(payload);
  if (parsed.wait && graph.status === "RUNNING") {
    graph = await waitForTerminal(api, graph.id, runtime, duration(parsed.flags, "--timeout", 15 * 60_000, 1_000, 60 * 60_000), duration(parsed.flags, "--interval", 1_000, 100, 30_000));
  }
  return emitGraph(io, json, graph, { duplicate, idempotencyKey: key });
}

async function get(parsed: ParsedArgs, api: VenkatApi, io: ScreenGraphIo, json: boolean): Promise<number> {
  onlyFlags(parsed.flags, ["--screen"]);
  if (parsed.wait) throw new Error("--wait applies to screen-graph crawl");
  const graphId = requireId(onePositional(parsed.positionals, "screen graph id"), "sgr", "screen graph id");
  if (parsed.flags.has("--screen")) {
    const screenId = requireId(required(parsed.flags, "--screen"), "scr", "--screen");
    const payload = await api.operation(`/v1/screen-graphs/${encodeURIComponent(graphId)}/screens/${encodeURIComponent(screenId)}`);
    const screen = parseScreen(record(payload, invalidScreen).screen);
    if (screen.id !== screenId) throw new Error(invalidScreen);
    io.out(json ? JSON.stringify({ screen: screen.raw }, null, 2) : formatScreen(screen));
    return 0;
  }
  const payload = await api.operation(`/v1/screen-graphs/${encodeURIComponent(graphId)}`);
  const { graph } = parseEnvelope(payload);
  if (graph.id !== graphId) throw new Error(invalidGraph);
  return emitGraph(io, json, graph, { duplicate: false });
}

async function journeys(parsed: ParsedArgs, api: VenkatApi, io: ScreenGraphIo, json: boolean): Promise<number> {
  onlyFlags(parsed.flags, []);
  if (parsed.wait) throw new Error("--wait applies to screen-graph crawl");
  const graphId = requireId(onePositional(parsed.positionals, "screen graph id"), "sgr", "screen graph id");
  const payload = await api.operation(`/v1/screen-graphs/${encodeURIComponent(graphId)}`);
  const { graph } = parseEnvelope(payload);
  if (graph.id !== graphId) throw new Error(invalidGraph);
  const views = journeyViews(graph);
  io.out(json
    ? JSON.stringify({ graph_id: graph.id, status: graph.status, journeys: views }, null, 2)
    : formatJourneys(graph, views));
  return graph.status === "FAILED" || views.some((journey) => !journey.path_ok) ? 1 : 0;
}

async function waitForTerminal(
  api: VenkatApi,
  graphId: string,
  runtime: CommandRuntime,
  timeoutMs: number,
  initialIntervalMs: number,
): Promise<ParsedGraph> {
  return api.pollUntil(
    async () => {
      const { graph } = parseEnvelope(await api.operation(`/v1/screen-graphs/${encodeURIComponent(graphId)}`));
      if (graph.id !== graphId) throw new Error(invalidGraph);
      return graph;
    },
    (graph) => graph.status !== "RUNNING",
    timeoutMs,
    initialIntervalMs,
    `Screen graph wait timed out after ${timeoutMs}ms`,
    runtime,
  );
}

function emitGraph(
  io: ScreenGraphIo,
  json: boolean,
  graph: ParsedGraph,
  meta: { readonly duplicate: boolean; readonly idempotencyKey?: string },
): number {
  const views = journeyViews(graph);
  const body = {
    ...(meta.idempotencyKey ? { idempotency_key: meta.idempotencyKey } : {}),
    duplicate: meta.duplicate,
    screen_graph: graph.raw,
    journeys: views,
  };
  io.out(json ? JSON.stringify(body, null, 2) : formatGraph(graph, views, meta));
  return graph.status === "COMPLETED" && views.every((journey) => journey.path_ok) ? 0 : graph.status === "RUNNING" ? 0 : 1;
}

function journeyViews(graph: ParsedGraph): JourneyView[] {
  const edges = new Map(graph.edges.map((edge) => [edge.id, edge]));
  return graph.journeys.map((journey) => {
    const steps: JourneyStepView[] = [];
    let previous: string | null = null;
    let pathOk = journey.edgeIds.length > 0;
    for (const edgeId of journey.edgeIds) {
      const edge = edges.get(edgeId);
      if (!edge) {
        pathOk = false;
        steps.push({ edge_id: edgeId, from: null, to: null, action: null, selector: null, semantic_target: null, missing: true });
        previous = null;
        continue;
      }
      if (previous !== null && edge.from !== previous) pathOk = false;
      steps.push({
        edge_id: edge.id,
        from: edge.from,
        to: edge.to,
        action: edge.action,
        selector: edge.selector,
        semantic_target: edge.semanticTarget,
        missing: false,
      });
      previous = edge.to;
    }
    if (previous !== journey.toScreenId) pathOk = false;
    return { id: journey.id, name: journey.name, edge_ids: journey.edgeIds, to_screen_id: journey.toScreenId, path_ok: pathOk, steps };
  });
}

function formatGraph(
  graph: ParsedGraph,
  views: readonly JourneyView[],
  meta: { readonly duplicate: boolean; readonly idempotencyKey?: string },
): string {
  const lines = [
    `${graph.id} ${graph.status}`,
    `screens: ${graph.screens.length}`,
    `edges: ${graph.edges.length}`,
    `journeys: ${graph.journeys.length}`,
    `start_url: ${graph.startUrl}`,
    `run_id: ${graph.runId}`,
    `duplicate: ${meta.duplicate}`,
  ];
  if (meta.idempotencyKey) lines.push(`idempotency_key: ${meta.idempotencyKey}`);
  if (graph.error) lines.push(`error: ${graph.error}`);
  lines.push(...formatJourneyLines(graph, views));
  return lines.join("\n");
}

function formatJourneys(graph: ParsedGraph, views: readonly JourneyView[]): string {
  return [`${graph.id} ${graph.status}`, `journeys: ${views.length}`, ...formatJourneyLines(graph, views)].join("\n");
}

function formatJourneyLines(graph: ParsedGraph, views: readonly JourneyView[]): string[] {
  const screens = new Map(graph.screens.map((screen) => [screen.id, screen]));
  const lines: string[] = [];
  for (const journey of views) {
    const destination = screens.get(journey.to_screen_id)?.route ?? journey.to_screen_id;
    lines.push("", `${journey.id} ${journey.name} -> ${destination}${journey.path_ok ? "" : " (path broken)"}`);
    journey.steps.forEach((step, index) => {
      if (step.missing || !step.from || !step.to || !step.action) {
        lines.push(`  ${index + 1}. missing edge ${step.edge_id}`);
        return;
      }
      const from = screens.get(step.from)?.route ?? step.from;
      const to = screens.get(step.to)?.route ?? step.to;
      const target = step.semantic_target ?? step.selector;
      lines.push(`  ${index + 1}. ${step.action} ${from} -> ${to}${target ? ` "${target}"` : ""} (${step.edge_id})`);
    });
  }
  return lines;
}

function formatScreen(screen: ScreenRef): string {
  return [
    screen.id,
    `title: ${screen.title}`,
    `route: ${screen.route}`,
    `url: ${screen.url}`,
    `platform: ${screen.platform}`,
    `interactive_elements: ${screen.elementCount}`,
  ].join("\n");
}

function parseEnvelope(value: unknown): { readonly graph: ParsedGraph; readonly duplicate: boolean } {
  const body = record(value, invalidGraph);
  if (body.duplicate !== undefined && typeof body.duplicate !== "boolean") throw new Error(invalidGraph);
  return { graph: parseGraph(body.screen_graph), duplicate: body.duplicate === true };
}

function parseGraph(value: unknown): ParsedGraph {
  const raw = record(value, invalidGraph);
  if (raw.schema_version !== "screen-graph.v0") throw new Error(invalidGraph);
  const status = raw.status;
  if (status !== "RUNNING" && status !== "COMPLETED" && status !== "FAILED") throw new Error(invalidGraph);
  const screens = arrayOf(raw.screens, 64, invalidGraph).map((item) => parseScreen(item));
  const edges = arrayOf(raw.edges, 128, invalidGraph).map((item) => parseEdge(item));
  const journeys = arrayOf(raw.journeys, 25, invalidGraph).map((item) => parseJourney(item));
  const error = raw.error === null || raw.error === undefined ? null : typeof raw.error === "string" && raw.error.length > 0 && raw.error.length <= 300 ? raw.error : invalid(invalidGraph);
  return {
    raw,
    id: requireId(stringField(raw.id, invalidGraph), "sgr", "screen graph id"),
    status,
    startUrl: httpsUrl(stringField(raw.start_url, invalidGraph)),
    runId: requireId(stringField(raw.run_id, invalidGraph), "run", "run id"),
    error,
    screens,
    edges,
    journeys,
  };
}

function parseScreen(value: unknown): ScreenRef {
  const raw = record(value, invalidScreen);
  const elements = raw.interactive_elements;
  if (!Array.isArray(elements) || elements.length > 40) throw new Error(invalidScreen);
  const platform = stringField(raw.platform, invalidScreen);
  if (!(platforms as readonly string[]).includes(platform)) throw new Error(invalidScreen);
  return {
    id: requireId(stringField(raw.id, invalidScreen), "scr", "screen id"),
    route: stringField(raw.route, invalidScreen),
    title: stringField(raw.title, invalidScreen),
    url: httpsUrl(stringField(raw.url, invalidScreen)),
    platform,
    elementCount: elements.length,
    raw,
  };
}

function parseEdge(value: unknown): EdgeRef {
  const raw = record(value, invalidGraph);
  const action = stringField(raw.action, invalidGraph);
  if (!(actions as readonly string[]).includes(action)) throw new Error(invalidGraph);
  const target = record(raw.target, invalidGraph);
  return {
    id: requireId(stringField(raw.id, invalidGraph), "edg", "edge id"),
    from: requireId(stringField(raw.from, invalidGraph), "scr", "screen id"),
    to: requireId(stringField(raw.to, invalidGraph), "scr", "screen id"),
    action: action as EdgeRef["action"],
    selector: nullableText(target.selector, 300),
    semanticTarget: nullableText(target.semantic_target, 160),
  };
}

function parseJourney(value: unknown): JourneyRef {
  const raw = record(value, invalidGraph);
  const edgeIds = arrayOf(raw.edge_ids, 8, invalidGraph).map((item) => requireId(stringField(item, invalidGraph), "edg", "edge id"));
  if (edgeIds.length < 1) throw new Error(invalidGraph);
  const name = stringField(raw.name, invalidGraph);
  if (name.length < 1 || name.length > 160) throw new Error(invalidGraph);
  return {
    id: requireId(stringField(raw.id, invalidGraph), "jny", "journey id"),
    name,
    edgeIds,
    toScreenId: requireId(stringField(raw.to_screen_id, invalidGraph), "scr", "screen id"),
  };
}

interface ParsedArgs {
  readonly positionals: readonly string[];
  readonly flags: ReadonlyMap<string, string>;
  readonly wait: boolean;
}

function splitArgs(args: readonly string[]): ParsedArgs {
  const wait = args.includes("--wait");
  const positionals: string[] = [];
  const flags = new Map<string, string>();
  const rest = args.filter((value) => value !== "--wait");
  for (let index = 0; index < rest.length; index += 1) {
    const token = rest[index]!;
    if (!token.startsWith("--")) {
      positionals.push(token);
      continue;
    }
    const value = rest[index + 1];
    if (!value || value.startsWith("--") || flags.has(token)) throw new Error("Invalid option");
    flags.set(token, value);
    index += 1;
  }
  return { positionals, flags, wait };
}

function onlyFlags(flags: ReadonlyMap<string, string>, allowed: readonly string[]) {
  for (const name of flags.keys()) if (!allowed.includes(name)) throw new Error(`Unknown option: ${name}`);
}

function required(flags: ReadonlyMap<string, string>, name: string): string {
  const value = flags.get(name);
  if (!value) throw new Error(`${name} is required`);
  return value;
}

function onePositional(positionals: readonly string[], label: string): string {
  if (positionals.length !== 1 || !positionals[0]) throw new Error(`${label} is required`);
  return positionals[0];
}

function assertWaitOptions(parsed: ParsedArgs) {
  if (!parsed.wait && (parsed.flags.has("--timeout") || parsed.flags.has("--interval"))) {
    throw new Error("--timeout and --interval require --wait");
  }
}

function idempotencyKey(value: string | undefined): string {
  const key = value ?? randomUUID();
  if (!idempotencyPattern.test(key)) throw new Error("--request-key must be 1-128 characters from A-Z, a-z, 0-9, ., _, :, and -");
  return key;
}

function httpsUrl(value: string): string {
  let parsed: URL;
  try { parsed = new URL(value); } catch { throw new Error("URL must be https without credentials"); }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || value.length > 2048) {
    throw new Error("URL must be https without credentials");
  }
  return value;
}

function boundedInteger(
  raw: string | undefined,
  range: { readonly min: number; readonly max: number; readonly fallback: number },
  label: string,
): number {
  if (raw === undefined) return range.fallback;
  if (!/^-?\d+$/.test(raw)) throw new Error(`${label} must be an integer from ${range.min} to ${range.max}`);
  const parsed = Number(raw);
  if (parsed < range.min || parsed > range.max) throw new Error(`${label} must be an integer from ${range.min} to ${range.max}`);
  return parsed;
}

function duration(flags: ReadonlyMap<string, string>, name: string, fallback: number, minimum: number, maximum: number): number {
  const raw = flags.get(name);
  if (raw === undefined) return fallback;
  if (!/^\d+$/.test(raw)) throw new Error(`${name} is invalid`);
  const parsed = Number(raw);
  if (parsed < minimum || parsed > maximum) throw new Error(`${name} is invalid`);
  return parsed;
}

function requireId(value: string, prefix: string, label: string): string {
  if (!new RegExp(`^${prefix}_[a-f0-9]{32}$`).test(value)) throw new Error(`${label} is invalid`);
  return value;
}

function stringField(value: unknown, message: string): string {
  if (typeof value !== "string") throw new Error(message);
  return value;
}

function nullableText(value: unknown, max: number): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length < 1 || value.length > max) throw new Error(invalidGraph);
  return value;
}

function arrayOf(value: unknown, max: number, message: string): unknown[] {
  if (!Array.isArray(value) || value.length > max) throw new Error(message);
  return value;
}

function record(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

function invalid(message: string): never {
  throw new Error(message);
}
