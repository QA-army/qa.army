// A sub-step row's own parts on the run page: its tag, its outcome, its time, tokens and code (a policy's decision in
// its outcome's place), and how many lines a Verify's log check kept, each as the API sends it. The API sends what e2e
// recorded on the row as safePayload keys (source, tag, code, took_ms, tokens, reasoning, decision), and adds source
// 'logs' with log_check, and 'attempt', on the rows it builds; a row kept before e2e's events each had one sends none
// of them, so it shows only its outcome. Pure: backend/test/ui-substep-row.test.ts runs it.
import { isLogCheck, type LogCheck, SUBSTEP_SOURCES, SUBSTEP_TAGS, type SubstepRecord, type SubstepSource, type SubstepTag } from "@qa-army-platform/contracts";
import { plural } from "../../platform/global/model.ts";
import type { RunOutcome } from "./model.ts";

/** What e2e recorded on a row (contracts SubstepRecord), and the source and tag the API sends with it: each null when the row doesn't have it. */
export type SubstepFacts = { readonly [K in Exclude<keyof SubstepRecord, "source">]-?: NonNullable<SubstepRecord[K]> | null } & {
  readonly source: SubstepSource | null;
  readonly tag: SubstepTag | null;
};

export type LiveActivityKind = NonNullable<SubstepRecord["liveActivity"]>;

/** The parts a row shows before and under its label: the outcome is drawn with OutcomeIcon, a decision as its word. */
export interface SubstepRow {
  readonly tag: string | null;
  readonly outcome: RunOutcome | null;
  readonly decision: "allowed" | "denied" | null;
  readonly meta: string | null;
}

const isSource = (value: unknown): value is SubstepSource => SUBSTEP_SOURCES.includes(value as SubstepSource);
const isTag = (value: unknown): value is SubstepTag => SUBSTEP_TAGS.includes(value as SubstepTag);
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
/** A time or a count: a number, never negative. */
const amount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

function tokensOf(value: unknown): SubstepFacts["tokens"] {
  if (typeof value !== "object" || value === null) return null;
  const { input, output } = value as Record<string, unknown>;
  return amount(input) && amount(output) ? { input, output } : null;
}

const isLiveActivity = (value: unknown): value is LiveActivityKind =>
  value === "observe" || value === "model" || value === "action" || value === "replay";

/** A row's facts from its event's safePayload, each read only in the shape the API sends it. */
export function substepFactsOf(payload: Readonly<Record<string, unknown>>): SubstepFacts {
  const {
    source, tag, code, took_ms: tookMs, tokens,
    cache_read_tokens: cacheReadTokens, cache_write_tokens: cacheWriteTokens,
    screen_diff: screenDiff, live_activity: liveActivity,
    reasoning, decision, tools, memory, policy, hitl,
  } = payload;
  return {
    source: isSource(source) ? source : null,
    tag: isTag(tag) ? tag : null,
    code: text(code),
    tookMs: amount(tookMs) ? tookMs : null,
    tokens: tokensOf(tokens),
    cacheReadTokens: amount(cacheReadTokens) ? cacheReadTokens : null,
    cacheWriteTokens: amount(cacheWriteTokens) ? cacheWriteTokens : null,
    screenDiff: text(screenDiff),
    liveActivity: isLiveActivity(liveActivity) ? liveActivity : null,
    reasoning: text(reasoning),
    decision: decision === "allowed" || decision === "denied" ? decision : null,
    tools: toolsOf(tools),
    memory: memoryOf(memory),
    policy: policyOf(policy),
    hitl: hitlOf(hitl),
  };
}

const record = (value: unknown): Record<string, unknown> | null =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;

function toolsOf(value: unknown): SubstepFacts["tools"] {
  if (!Array.isArray(value)) return null;
  const calls = value.flatMap((item) => {
    const call = record(item);
    const name = text(call?.name);
    if (!call || !name) return [];
    const args = text(call.args);
    const result = text(call.result);
    return [{ name, ...(args ? { args } : {}), ...(result ? { result } : {}) }];
  });
  return calls.length ? calls : null;
}

function memoryOf(value: unknown): SubstepFacts["memory"] {
  const memory = record(value);
  if (!memory || (memory.source !== "replay" && memory.source !== "project") || typeof memory.used !== "boolean") return null;
  const query = text(memory.query);
  return { source: memory.source, used: memory.used, ...(query ? { query } : {}), ...(amount(memory.found) ? { found: memory.found } : {}) };
}

function policyOf(value: unknown): SubstepFacts["policy"] {
  const policy = record(value);
  const name = text(policy?.name);
  if (!policy || !name) return null;
  const from = text(policy.from);
  const to = text(policy.to);
  const reason = text(policy.reason);
  return { name, ...(from ? { from } : {}), ...(to ? { to } : {}), ...(reason ? { reason } : {}) };
}

const HITL_OUTCOMES = ["waiting", "answered", "skipped", "timed_out"] as const;

function hitlOf(value: unknown): SubstepFacts["hitl"] {
  const hitl = record(value);
  const capabilityId = text(hitl?.capability_id);
  const ask = text(hitl?.ask);
  if (!hitl || !capabilityId || !ask || !HITL_OUTCOMES.includes(hitl.outcome as (typeof HITL_OUTCOMES)[number])) return null;
  const options = Array.isArray(hitl.options) ? hitl.options.filter((option): option is string => typeof option === "string" && option !== "") : [];
  return {
    capabilityId, ask, outcome: hitl.outcome as (typeof HITL_OUTCOMES)[number],
    ...(options.length ? { options } : {}),
    ...(amount(hitl.waited_ms) ? { waitedMs: hitl.waited_ms } : {}),
  };
}

/** A memory lookup in words: 'Recording of an earlier run · 6 recorded actions · replayed'. */
export function memoryText(memory: NonNullable<SubstepFacts["memory"]>): string {
  if (memory.source === "replay") {
    const found = memory.found !== undefined ? ` · ${plural(memory.found, "recorded action")}` : "";
    return `Recording of an earlier run${found} · ${memory.used ? "replayed" : "not replayed"}`;
  }
  const found = memory.found !== undefined ? ` · ${plural(memory.found, "note")}` : "";
  return `Project memory${found} · ${memory.used ? "used" : "not used"}`;
}

/** A policy switch in words: 'replay: recording → agent'. */
export function policyText(policy: NonNullable<SubstepFacts["policy"]>): string {
  const change = policy.from && policy.to ? `${policy.from} → ${policy.to}` : policy.to ?? policy.from ?? "";
  return change ? `${policy.name}: ${change}` : policy.name;
}

/** A human step's state in words: 'Waiting on you · 0:18', 'Answered after 42 s'. */
export function hitlText(hitl: NonNullable<SubstepFacts["hitl"]>, runEnded = false): string {
  if (hitl.outcome === "waiting" && runEnded) return "Not answered before the Run ended";
  const waited = hitl.waitedMs !== undefined ? (hitl.waitedMs < 60_000 ? `${Math.round(hitl.waitedMs / 1000)} s` : `${Math.floor(hitl.waitedMs / 60_000)} min`) : null;
  if (hitl.outcome === "waiting") return waited ? `Waiting on a person · ${waited}` : "Waiting on a person";
  if (hitl.outcome === "answered") return waited ? `Answered after ${waited}` : "Answered";
  if (hitl.outcome === "skipped") return "Skipped by a person";
  return waited ? `No answer after ${waited}` : "No answer in time";
}

/** '1.4 s · 8,757 in (6,120 cached) / 59 out tokens · MODEL_OUTPUT_INVALID'; a time of 0 is left out. */
function metaOf({ tookMs, tokens, cacheReadTokens, code }: SubstepFacts): string | null {
  const parts: string[] = [];
  if (tookMs) parts.push(tookMs < 1000 ? `${tookMs} ms` : `${(tookMs / 1000).toFixed(1)} s`);
  if (tokens) {
    const cached = cacheReadTokens && cacheReadTokens > 0 ? ` (${cacheReadTokens.toLocaleString("en-US")} cached)` : "";
    parts.push(`${tokens.input.toLocaleString("en-US")} in${cached} / ${tokens.output.toLocaleString("en-US")} out tokens`);
  }
  if (code) parts.push(code);
  return parts.length ? parts.join(" · ") : null;
}

export function liveActivityLabel(phase: LiveActivityKind | null | undefined): string | null {
  if (phase === "observe") return "Reading screen…";
  if (phase === "model") return "Thinking…";
  if (phase === "action") return "Running action…";
  if (phase === "replay") return "Replaying cached step…";
  return null;
}

/** A row's tag, outcome and facts line: the outcome the API sent. A policy that decided shows its decision: a withheld screenshot is e2e's rule, not a failure. */
export function substepRow(facts: SubstepFacts, outcome: RunOutcome | null): SubstepRow {
  const decision = facts.source === "policy" ? facts.decision : null;
  return { tag: facts.tag, outcome: decision ? null : outcome, decision, meta: metaOf(facts) };
}

/** safePayload.log_check, read by the same isLogCheck the API reads log-checks.json with; null for anything else. */
export function logCheckOf(payload: Readonly<Record<string, unknown>>): LogCheck | null {
  const check = payload.log_check;
  return isLogCheck(check) ? check : null;
}

/** The <details> summary: '3 matching lines', '40 matching lines (first 40 of 52)'; null when there are none. */
export function logLinesText(check: LogCheck): string | null {
  const kept = check.lines.length;
  if (kept === 0) return null;
  const matching = plural(kept, "matching line");
  return check.found > kept ? `${matching} (first ${kept} of ${check.found})` : matching;
}
