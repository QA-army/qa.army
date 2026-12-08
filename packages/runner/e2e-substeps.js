// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
// Verbatim projection of e2e StepRecord events into private-research StepSubstep rows.

export const SUBSTEP_TAG = Object.freeze({
  model: "model",
  engine: "action",
  observation: "screen",
  poll: "poll",
  policy: "policy",
  schema: "reply",
  navigation: "app",
  "tool-proposal": "tool",
  other: "e2e",
  cache: "replay",
  report: "report",
  check: "check",
  logs: "log",
  attempt: "attempt",
});

const MAX_REPORTED_TURNS = 12;
const MAX_EVENTS_PER_STEP = 1000;
const REPLAYED = "Replayed from an earlier run's recording: no model call.";
const CHECKS = {
  "agent.waitFor": "Checked the screen",
  "agent.assert": "Checked the screen",
  "agent.extract": "Read the screen",
};
const CACHE_REASON_WORDS = {
  retry: "a retry never replays",
  "no-entry": "nothing recorded for this step yet",
  "invalid-entry": "the entry could not be read",
  truncated: "the recording is incomplete",
  "wrong-context": "the recording started on another screen",
  gap: "the recording reached an action it cannot replay",
  "target-not-found": "a recorded target is not on the screen",
  "target-ambiguous": "a recorded target matches several nodes",
  "viewport-changed": "the viewport changed size",
  "action-failed": "a recorded action failed",
  "action-uncertain": "a recorded action may or may not have landed",
  "end-mismatch": "the recorded end state did not show",
};
const TOOL_WORDS = { observe: "Looked at the screen again", screenshot: "Took a fresh screenshot" };
const READ_WORDS = { relocate: "Read the screen again to find the target", page: "Read the screen again while scrolling to the text" };
const WITHHELD_WORDS = {
  MASKING_UNPROVEN: "Screenshot withheld: e2e couldn't prove every secure field was masked",
  UNSUPPORTED_CAPABILITY: "No screenshot to send",
  PIXEL_TAINTED: "Screenshot withheld after a secret was typed",
};
const CUT_SHORT =
  "At least one screen read in this step was cut short: the list of elements was too long to send whole, or the phone listed only part of the screen. The agent (or the judge) didn't see the elements past the cut.";

const TYPES = [
  ["CLICK", /^(tap|tapAt|tap_at|doubleTap|double_tap|longPress|long_press|secondaryTap|right_click|check|uncheck|select|selectOption|hover|hoverAt|click)$/],
  ["TYPE", /^(type|typeText|type_secret|typeSecret|fill|keyboard|press|pressKey|dismiss_keyboard|dismissKeyboard|setInputFiles)$/],
  ["SCROLL", /^(scroll|scroll_to|scrollUntil|swipe|scrollIntoView|drag|dragTo|dragAt)$/],
  ["NAVIGATE", /^(navigate|back|open|session\.open|goto)$/],
  ["CAPTURE_SCREENSHOT", /^screenshot$/],
];

const typeOf = (name) => TYPES.find(([, pattern]) => pattern.test(name))?.[0] ?? "WAIT";
const msOf = (time) => {
  const ms = Date.parse(time);
  return Number.isNaN(ms) ? null : ms;
};
const eventStatus = (status) => (status === "failed" ? "FAILED" : status === "cancelled" ? "SKIPPED" : "PASSED");
const stepStatus = (step) => (step.status === "passed" ? "PASSED" : step.status === "cancelled" ? "SKIPPED" : "FAILED");
const wordsIn = (table, name) => (name !== undefined && Object.hasOwn(table, name) ? table[name] : undefined);
const capitalized = (text) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
const counted = (count, thing) => `${count} ${thing}${count === 1 ? "" : "s"}`;
const size = (bytes) => `${(bytes / 1024).toFixed(1)} KB`;

const toolOf = (call) => call.slice(0, call.includes("(") ? call.indexOf("(") : undefined).trim();
const concludedAs = (call) => /"status"\s*:\s*"(\w+)"/.exec(call)?.[1] ?? "done";
const RESULT_LINE = /^\[(?:loop|[a-z_]+)\]/;

function wordsOf(turn) {
  const lines = turn.outcome.split("\n");
  const first = lines.findIndex((line) => line.startsWith("assistant: "));
  if (first < 0) return undefined;
  const rest = lines.slice(first + 1);
  const end = rest.findIndex((line) => RESULT_LINE.test(line));
  const text = [lines[first].slice("assistant: ".length), ...(end < 0 ? rest : rest.slice(0, end))].join("\n").trim();
  return text === "" ? undefined : text;
}

function toolsOf(turn) {
  const told = turn.calls.map((call) => {
    const tool = toolOf(call);
    return tool === "complete_step" ? `Concluded: ${concludedAs(call)}` : (wordsIn(TOOL_WORDS, tool) ?? `called ${tool}`);
  });
  return [...new Set(told)].join("; ");
}

function modelWords(event, call, turn) {
  if (event.status === "failed") return `Model call ${call} failed`;
  if (event.status === "cancelled") return `Model call ${call} cancelled`;
  return turn ? `Model call ${call} · ${toolsOf(turn) || "replied without acting"}` : `Model call ${call}`;
}

function engineWords({ kind, name, detail }) {
  if (detail !== undefined) return detail;
  if (name?.startsWith("tool:")) return `Ran ${name.slice("tool:".length)}`;
  return name ?? kind;
}

function readWords({ name, status, code, count, bytes }) {
  if (status !== "passed") return code ? `Could not read the screen (${code})` : "Could not read the screen";
  const lead = name === undefined ? "Read the screen" : (wordsIn(READ_WORDS, name) ?? `Read the screen (${name})`);
  if (typeof count !== "number") return `${lead}: no element tree, the screenshot stands in`;
  return `${lead}: ${counted(count, "element")}${typeof bytes === "number" ? `, ${size(bytes)} listed` : ""}`;
}

function pollWords({ status, count, detail }, api) {
  if (api === "agent.waitFor") return typeof count === "number" ? `Check round ${count}` : "Check round";
  const ended = status === "failed" ? "Gave up" : status === "cancelled" ? "Stopped" : "Passed";
  return `${ended}${typeof count === "number" ? ` after ${counted(count, "read")}` : ""}${detail ? `: ${detail}` : ""}`;
}

function policyWords({ name, decision, code }, check) {
  if (name === "vision.pixels" && decision === "allowed") return check ? "Screenshot allowed for the judge" : "Screenshots allowed for the model";
  if (name === "vision.pixels" && decision === "denied") return wordsIn(WITHHELD_WORDS, code) ?? (code ? `Screenshot withheld (${code})` : "Screenshot withheld");
  if (name === "assert.screenshot" && decision === "denied") return code ? `Evidence screenshot not taken (${code})` : "Evidence screenshot not taken";
  return `Policy${name ? ` ${name}` : ""}${decision ? `: ${decision}` : ""}${code ? ` (${code})` : ""}`;
}

function shownAs(event, place) {
  const { kind, name } = event;
  switch (kind) {
    case "model":
      return { source: "model", type: "WAIT", summary: modelWords(event, place.call, place.turn) };
    case "engine":
      return { source: "engine", type: typeOf((name ?? "").replace(/^tool:/, "")), summary: engineWords(event) };
    case "observation":
      return { source: "observation", type: "WAIT", summary: readWords(event) };
    case "poll":
      return { source: "poll", type: "WAIT", summary: pollWords(event, place.api) };
    case "policy":
      return { source: "policy", type: "WAIT", summary: policyWords(event, Object.hasOwn(CHECKS, place.api)) };
    case "schema":
      return { source: "schema", type: "WAIT", summary: place.askedAgain ? "Reply didn't fit the answer form; asked again" : "Reply didn't fit the answer form" };
    case "navigation":
      return { source: "navigation", type: "NAVIGATE", summary: event.detail ? `The app navigated: ${event.detail}` : "The app navigated" };
    case "tool-proposal":
      return { source: "tool-proposal", type: "WAIT", summary: `Tool proposed: ${name ?? "unnamed"}` };
    default:
      return { source: "other", type: "WAIT", summary: name ? `${kind}: ${name}` : String(kind) };
  }
}

function factsOf({ kind, code, inputTokens, outputTokens, reasoning, decision }) {
  return {
    ...(typeof code === "string" && code !== "" ? { code } : {}),
    ...(typeof inputTokens === "number" && typeof outputTokens === "number" ? { tokens: { input: inputTokens, output: outputTokens } } : {}),
    ...(typeof reasoning === "string" && reasoning !== "" ? { reasoning } : {}),
    ...(kind === "policy" && (decision === "allowed" || decision === "denied") ? { decision } : {}),
  };
}

function laterStarts(events) {
  const later = events.map(() => null);
  for (let i = events.length - 2; i >= 0; i--) {
    const here = events[i].at;
    const next = events[i + 1].at;
    later[i] = next === null ? null : here === null || next > here ? next : later[i + 1];
  }
  return later;
}

function replyMs({ event, at }, later) {
  if (at === null) return event.durationMs;
  return later !== null && later < at + event.durationMs ? later - at : event.durationMs;
}

function ours(source, summary, reason, startedAtMs, status = "PASSED") {
  return { kind: "action", type: "WAIT", source, summary, reason, status, startedAtMs };
}

function whyOf(reason) {
  return reason ? `${wordsIn(CACHE_REASON_WORDS, reason) ?? "the recording no longer matched"} (${reason})` : "the recording no longer matched";
}

function handoverWords({ reason, detail }, agentCalled) {
  const where = capitalized((detail ?? "").replace(/[.!?…\s]+$/u, ""));
  const why = where ? `${where}: ${whyOf(reason)}` : capitalized(whyOf(reason));
  return `${why}${agentCalled ? ", so the agent took over." : "; the step ended before the agent's first model call."}`;
}

function concludedOf(step) {
  const verdict = step.explanation?.split("recorded verdict: ")[1] ?? step.explanation;
  const start = msOf(step.startedAt);
  return ours("cache", "Concluded from the recording", verdict ? `${REPLAYED} Recorded verdict: ${verdict}` : REPLAYED, start === null ? null : start + step.durationMs, stepStatus(step));
}

function judgedFromOf(step) {
  const { visionInput, visionDegraded, visionOnly } = step;
  if (visionInput === undefined && visionDegraded === undefined && visionOnly === undefined) return {};
  return { judgedFrom: { screenshot: visionInput === true && !visionDegraded, dom: visionOnly !== true, degraded: visionDegraded ?? null, logs: null } };
}

/**
 * Projects e2e StepRecord[] into StepSubstep[] using verbatim private-research rules and tags.
 */
export function projectE2eSubsteps(stepId, records, fallback) {
  const activities = [];
  for (const step of records) {
    const api = step.api ?? "";
    const start = msOf(step.startedAt);
    const events = (step.events ?? []).map((event) => ({ event, at: msOf(event.startedAt) })).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
    const models = events.flatMap(({ event }, i) => (event.kind === "model" ? [i] : []));
    const callOf = new Map(models.map((i, k) => [i, k + 1]));
    const later = laterStarts(events);
    const completed = models.filter((i) => events[i].event.status === "passed");
    const first = models[0];
    const firstAt = first === undefined ? start : events[first].at;

    const turns = step.turns ?? [];
    const byIndex = new Map(turns.map((turn) => [turn.index, turn]));
    const highest = turns.length === 0 ? 0 : Math.max(...byIndex.keys());
    const linedUp = turns.length > 0 && highest === completed.length;
    const turnAt = new Map();
    if (linedUp) {
      completed.forEach((i, k) => {
        const turn = byIndex.get(k + 1);
        if (turn) turnAt.set(i, turn);
      });
    }

    const cap = MAX_EVENTS_PER_STEP.toLocaleString("en-US");
    const notes = [
      ...(linedUp && byIndex.size < highest
        ? [ours("report", `Reasons kept for the last ${byIndex.size} of ${completed.length} decisions`, `e2e's report keeps a step's last ${MAX_REPORTED_TURNS} decisions in full; the earlier ones show only what they did.`, firstAt)]
        : []),
      ...(turns.length > 0 && !linedUp
        ? [ours("report", "The agent's words could not be matched to its model calls", `e2e's report has ${counted(highest, "turn")} for ${counted(completed.length, "completed model call")}, so none are shown rather than risk showing them on the wrong call.`, firstAt)]
        : []),
      ...(step.observationTruncated === true ? [ours("report", "Part of the screen wasn't read", CUT_SHORT, start)] : []),
      ...(events.length >= MAX_EVENTS_PER_STEP ? [ours("report", `e2e kept the first ${cap} events of this step`, `e2e records at most ${cap} events per step and drops the rest.`, start)] : []),
    ];

    const cache = step.cache ?? {};
    const replaying = cache.mode === "self-finalized" || cache.mode === "agent-concluded";
    const lastModel = models.at(-1) ?? -1;
    const rows = events.map((timed, i) => {
      const { event, at } = timed;
      const turn = turnAt.get(i);
      const conclusion = turn?.calls.find((call) => toolOf(call) === "complete_step");
      const replayed = replaying && event.kind === "engine" && (first === undefined || i < first);
      const failed = (event.kind === "model" && (event.status === "failed" || event.status === "cancelled")) || (event.kind === "observation" && event.status === "failed");
      const reason = turn ? (conclusion ? (step.explanation ?? wordsOf(turn)) : wordsOf(turn)) : failed ? event.detail : replayed ? REPLAYED : undefined;
      const took = event.kind === "model" ? replyMs(timed, later[i]) : event.durationMs;
      return {
        kind: "action",
        ...shownAs(event, { api, call: callOf.get(i) ?? 0, turn, askedAgain: i < lastModel }),
        ...(reason ? { reason } : {}),
        status: conclusion !== undefined && concludedAs(conclusion) !== "passed" ? "FAILED" : eventStatus(event.status),
        startedAtMs: at,
        ...(Number.isFinite(took) && took >= 0 ? { tookMs: Math.round(took) } : {}),
        ...factsOf(event),
      };
    });

    const handedOver = cache.mode === "agent-concluded";
    if (handedOver || (cache.mode === "missed" && cache.reason !== "no-entry" && (cache.totalActions ?? 0) > 0)) {
      const replay = handedOver && first === undefined ? events.findLastIndex(({ event }) => event.kind === "engine") : -1;
      const index = first ?? (replay >= 0 ? replay + 1 : 0);
      const at = first !== undefined ? firstAt : replay >= 0 ? (events[replay].at === null ? null : events[replay].at + events[replay].event.durationMs) : start;
      rows.splice(
        index,
        0,
        handedOver
          ? ours("cache", "The recording stopped matching the screen", handoverWords(cache, first !== undefined), at)
          : ours("cache", "A recording of this step was not replayed", `${capitalized(whyOf(cache.reason))}, so the agent ran the step live.`, at),
      );
    }

    activities.push(...notes, ...rows, ...(cache.mode === "self-finalized" && first === undefined ? [concludedOf(step)] : []));
    if (Object.hasOwn(CHECKS, api)) {
      activities.push({
        kind: "assertion",
        type: "ASSERT",
        source: "check",
        summary: CHECKS[api],
        expectation: step.label,
        ...(step.explanation ? { reason: step.explanation } : {}),
        ...judgedFromOf(step),
        status: stepStatus(step),
        startedAtMs: start,
      });
    }
  }

  if (fallback) {
    if (fallback.navigatedUrl && !activities.some((a) => a.source === "navigation")) {
      activities.unshift({
        kind: "action",
        type: "NAVIGATE",
        source: "navigation",
        summary: `Opened ${fallback.navigatedUrl}`,
        status: "PASSED",
        startedAtMs: fallback.startedAtMs ?? null,
      });
    }
    if (!activities.some((a) => a.kind === "assertion") && fallback.expectation) {
      activities.push({
        kind: "assertion",
        type: "ASSERT",
        source: "check",
        summary: "Checked the screen",
        expectation: fallback.expectation,
        ...(fallback.observed ? { actualSummary: fallback.observed } : {}),
        status: fallback.passed ? "PASSED" : "FAILED",
        startedAtMs: fallback.endedAtMs ?? null,
        ...(fallback.replayOffsetMs !== undefined ? { replayOffsetMs: fallback.replayOffsetMs } : {}),
        ...(fallback.judgedFrom ? { judgedFrom: fallback.judgedFrom } : {}),
      });
    }
  }

  return activities.map((row, index) => ({
    id: `${stepId}-s${index + 1}`,
    kind: row.kind,
    type: row.type,
    summary: row.summary,
    status: row.status,
    ...(row.source ? { source: row.source, tag: SUBSTEP_TAG[row.source] ?? "e2e" } : {}),
    ...(row.decision ? { decision: row.decision } : {}),
    ...(typeof row.tookMs === "number" && row.tookMs >= 0 ? { tookMs: Math.round(row.tookMs) } : {}),
    ...(row.tokens ? { tokens: row.tokens } : {}),
    ...(row.code ? { code: row.code } : {}),
    ...(row.reasoning ? { reasoning: row.reasoning } : {}),
    ...(row.reason ? { reason: row.reason } : {}),
    ...(row.expectation ? { expectation: row.expectation } : {}),
    ...(row.actualSummary ? { actualSummary: row.actualSummary } : {}),
    ...(row.startedAtMs !== undefined ? { startedAtMs: row.startedAtMs } : {}),
    ...(row.replayOffsetMs !== undefined ? { replayOffsetMs: row.replayOffsetMs } : {}),
    ...(row.judgedFrom ? { judgedFrom: row.judgedFrom } : {}),
  }));
}
