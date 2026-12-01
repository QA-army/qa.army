// A substep row's own parts on the Run page: its tag, outcome, time, tokens and code (a policy's decision in its
// outcome's place), and how many lines a Verify's log check kept. Each fact is read from safePayload only in the shape
// the producer sends; rows without them show only their outcome.
import type { RunOutcome } from "./model";
import { isLogCheck, plural, SUBSTEP_SOURCES, SUBSTEP_TAGS, type LogCheck, type SubstepSource, type SubstepTag } from "./substep-evidence";

export interface SubstepFacts {
  readonly source: SubstepSource | null;
  readonly tag: SubstepTag | null;
  readonly code: string | null;
  readonly tookMs: number | null;
  readonly tokens: { readonly input: number; readonly output: number } | null;
  readonly reasoning: string | null;
  readonly decision: "allowed" | "denied" | null;
}

export interface SubstepRow {
  readonly tag: string | null;
  readonly outcome: RunOutcome | null;
  readonly decision: "allowed" | "denied" | null;
  readonly meta: string | null;
}

const isSource = (value: unknown): value is SubstepSource => (SUBSTEP_SOURCES as readonly unknown[]).includes(value);
const isTag = (value: unknown): value is SubstepTag => (SUBSTEP_TAGS as readonly unknown[]).includes(value);
const text = (value: unknown): string | null => (typeof value === "string" && value !== "" ? value : null);
const amount = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value) && value >= 0;

function tokensOf(value: unknown): SubstepFacts["tokens"] {
  if (typeof value !== "object" || value === null) return null;
  const { input, output } = value as Record<string, unknown>;
  return amount(input) && amount(output) ? { input, output } : null;
}

export function substepFactsOf(payload: Readonly<Record<string, unknown>>): SubstepFacts {
  const { source, tag, code, took_ms: tookMs, tokens, reasoning, decision } = payload;
  return {
    source: isSource(source) ? source : null,
    tag: isTag(tag) ? tag : null,
    code: text(code),
    tookMs: amount(tookMs) ? tookMs : null,
    tokens: tokensOf(tokens),
    reasoning: text(reasoning),
    decision: decision === "allowed" || decision === "denied" ? decision : null,
  };
}

function metaOf({ tookMs, tokens, code }: SubstepFacts): string | null {
  const parts: string[] = [];
  if (tookMs) parts.push(tookMs < 1000 ? `${tookMs} ms` : `${(tookMs / 1000).toFixed(1)} s`);
  if (tokens) parts.push(`${tokens.input.toLocaleString("en-US")} in / ${tokens.output.toLocaleString("en-US")} out tokens`);
  if (code) parts.push(code);
  return parts.length ? parts.join(" · ") : null;
}

/** A policy that decided shows its decision: a withheld screenshot is a rule, not a failure. */
export function substepRow(facts: SubstepFacts, outcome: RunOutcome | null): SubstepRow {
  const decision = facts.source === "policy" ? facts.decision : null;
  return { tag: facts.tag, outcome: decision ? null : outcome, decision, meta: metaOf(facts) };
}

export function logCheckOf(payload: Readonly<Record<string, unknown>>): LogCheck | null {
  const check = payload.log_check;
  return isLogCheck(check) ? check : null;
}

/** '3 matching lines', '40 matching lines (first 40 of 52)'; null when none were kept. */
export function logLinesText(check: LogCheck): string | null {
  const kept = check.lines.length;
  if (kept === 0) return null;
  const matching = plural(kept, "matching line");
  return check.found > kept ? `${matching} (first ${kept} of ${check.found})` : matching;
}
