// Shapes an e2e substep row may carry in a run-event.v2 safePayload. The platform contract does not
// require them: every reader below returns null when a key is absent or malformed, so older Runs render plain rows.

export type VisionDegradation = "PIXEL_TAINTED" | "MASKING_UNPROVEN" | "UNSUPPORTED_CAPABILITY";

export interface LogCheck {
  readonly match: string;
  readonly expect: "present" | "absent";
  readonly inWindow: number;
  readonly found: number;
  readonly held: boolean;
  readonly window: { readonly from: string; readonly to: string };
  readonly lines: readonly string[];
}

export interface JudgedFrom {
  readonly screenshot: boolean;
  readonly dom: boolean;
  readonly degraded: VisionDegradation | null;
  readonly logs: LogCheck | null;
}

export const SUBSTEP_SOURCES = ["model", "engine", "observation", "poll", "policy", "schema", "navigation", "tool-proposal", "other", "cache", "report", "check", "logs", "attempt"] as const;
export type SubstepSource = (typeof SUBSTEP_SOURCES)[number];
export const SUBSTEP_TAGS = ["model", "action", "screen", "poll", "policy", "reply", "app", "tool", "e2e", "replay", "report", "check", "log", "attempt"] as const;
export type SubstepTag = (typeof SUBSTEP_TAGS)[number];

export function plural(count: number, noun: string): string {
  return `${count.toLocaleString("en-US")} ${noun}${count === 1 ? "" : "s"}`;
}

export function isLogCheck(value: unknown): value is LogCheck {
  const check = value as Partial<LogCheck> | null;
  return typeof check === "object" && check !== null && typeof check.match === "string"
    && (check.expect === "present" || check.expect === "absent")
    && Number.isSafeInteger(check.inWindow) && Number.isSafeInteger(check.found) && typeof check.held === "boolean"
    && typeof check.window?.from === "string" && typeof check.window?.to === "string"
    && Array.isArray(check.lines) && check.lines.every(line => typeof line === "string");
}

export function isJudgedFrom(value: unknown): value is JudgedFrom {
  const judged = value as Partial<JudgedFrom> | null;
  return typeof judged === "object" && judged !== null && typeof judged.screenshot === "boolean" && typeof judged.dom === "boolean"
    && (judged.degraded === null || typeof judged.degraded === "string")
    && (judged.logs === null || isLogCheck(judged.logs));
}
