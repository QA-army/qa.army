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

/** A row's facts from its event's safePayload, each read only in the shape the API sends it. */
export function substepFactsOf(payload: Readonly<Record<string, unknown>>): SubstepFacts {
  const { source, tag, code, took_ms: tookMs, tokens, reasoning, decision } = payload;
  return {
    source: isSource(source) ? source : null,
    tag: isTag(tag) ? tag : null,
    code: text(code),
    tookMs: amount(tookMs) ? tookMs : null,
    tokens: tokensOf(tokens),
    cacheReadTokens: null,
    cacheWriteTokens: null,
    screenDiff: null,
    liveActivity: null,
    reasoning: text(reasoning),
    decision: decision === "allowed" || decision === "denied" ? decision : null,
  };
}

/** '1.4 s · 8,757 in / 59 out tokens · MODEL_OUTPUT_INVALID'; a time of 0, as a policy's decision takes, is left out. */
function metaOf({ tookMs, tokens, code }: SubstepFacts): string | null {
  const parts: string[] = [];
  if (tookMs) parts.push(tookMs < 1000 ? `${tookMs} ms` : `${(tookMs / 1000).toFixed(1)} s`);
  if (tokens) parts.push(`${tokens.input.toLocaleString("en-US")} in / ${tokens.output.toLocaleString("en-US")} out tokens`);
  if (code) parts.push(code);
  return parts.length ? parts.join(" · ") : null;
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
