// Substeps: what happened inside one of e2e's steps, for the run page's transcript. Each event e2e
// recorded in the step is one row, by its startedAt, events that start in the same millisecond in
// the report's order. None is dropped or merged: every screen read, model call, action, poll round,
// policy decision, rejected reply and navigation is a row, with what e2e recorded on it (its code, a
// model call's tokens and reasoning, a policy's decision). A few rows are ours: what the report left
// out, and how the step used e2e's recording of an earlier run.
//
// The agent's own words (its turns) go on a model call only when they line up: the highest turn
// index is the number of model calls that completed, turn i going to the i-th. Otherwise no call
// gets words, and one row says so. A replayed action is told by time: in a step e2e replayed or
// handed to the agent, every engine event before the first model call is the recording's.
// cache.replayedActions never picks them: it counts recorded actions, not events (a recorded scroll
// ×2 replays as two), and a replayed action that failed is an event too.
//
// The run page puts a row at start + duration, so a row's durationMs is 0 and what it took is its
// tookMs. A model event spans its whole turn, the actions it asked for included, so a model row's
// tookMs is its reply: up to the first other event that starts inside it.
//
// A check (agent.waitFor, agent.assert, agent.extract) gets a row per event too: its reads, policies,
// rounds, model calls and rejected replies. Then comes its one verdict, last: an assertion with what
// had to hold and the agent's account of what it saw. The verdict keeps the step's start and
// duration, so the page puts it at the step's end. It is the step's one assertion: steps.ts
// stepTypeOf reads the step's type from it, and device-logs.ts endsStep where a Verify's rows end.
import type { SubstepTag } from '@qa-army-platform/contracts';
import type { ActivityType, StepActivity, StepStatus } from '../steps.ts';
import type { ReportEvent, ReportStep, ReportStepScreen, ReportTurn } from './report.ts';

export const SUBSTEP_TAG: Readonly<Record<string, SubstepTag>> = {
  model: 'model',
  engine: 'action',
  observation: 'screen',
  poll: 'poll',
  policy: 'policy',
  schema: 'reply',
  navigation: 'app',
  'tool-proposal': 'tool',
  other: 'e2e',
  cache: 'replay',
  report: 'report',
  check: 'check',
  logs: 'log',
  attempt: 'attempt',
};

/** e2e's report keeps a step's last 12 turns: the earlier decisions keep their actions, not their words. */
export const MAX_REPORTED_TURNS = 12;
/** e2e records a step's first 1,000 events and drops the rest. */
const MAX_EVENTS_PER_STEP = 1_000;
const REPLAYED = "Replayed from an earlier run's recording: no model call.";
const CHECKS: Readonly<Record<string, string>> = { 'agent.waitFor': 'Checked the screen', 'agent.assert': 'Checked the screen', 'agent.extract': 'Read the screen' };
/** Why e2e didn't replay a step's recording, or stopped one and handed the step to the agent (its cache.reason), in e2e's own words (the same reasons in 0.23.0 and 0.24.0). */
const CACHE_REASON_WORDS: Readonly<Record<string, string>> = {
  retry: 'a retry never replays',
  'no-entry': 'nothing recorded for this step yet',
  'invalid-entry': 'the entry could not be read',
  truncated: 'the recording is incomplete',
  'wrong-context': 'the recording started on another screen',
  gap: 'the recording reached an action it cannot replay',
  'target-not-found': 'a recorded target is not on the screen',
  'target-ambiguous': 'a recorded target matches several nodes',
  'viewport-changed': 'the viewport changed size',
  'action-failed': 'a recorded action failed',
  'action-uncertain': 'a recorded action may or may not have landed',
  'end-mismatch': 'the recorded end state did not show',
};
const TOOL_WORDS: Readonly<Record<string, string>> = { observe: 'Looked at the screen again', screenshot: 'Took a fresh screenshot' };
/** The screen reads e2e names: again to find an action's target, or while scrolling to a text. */
const READ_WORDS: Readonly<Record<string, string>> = { relocate: 'Read the screen again to find the target', page: 'Read the screen again while scrolling to the text' };
/** Why e2e kept a screenshot from the model (a denied vision.pixels), by its code. */
const WITHHELD_WORDS: Readonly<Record<string, string>> = {
  MASKING_UNPROVEN: "Screenshot withheld: e2e couldn't prove every secure field was masked",
  UNSUPPORTED_CAPABILITY: 'No screenshot to send',
  PIXEL_TAINTED: 'Screenshot withheld after a secret was typed',
};
const CUT_SHORT =
  "At least one screen read in this step was cut short: the list of elements was too long to send whole, or the phone listed only part of the screen. The agent (or the judge) didn't see the elements past the cut.";

/** Engine actions and agent tools by what they do on screen (e2e's action names and tools). */
const TYPES: ReadonlyArray<[ActivityType, RegExp]> = [
  ['CLICK', /^(tap|tapAt|tap_at|doubleTap|double_tap|longPress|long_press|secondaryTap|right_click|check|uncheck|select|selectOption|hover|hoverAt)$/],
  ['TYPE', /^(type|typeText|type_secret|typeSecret|fill|keyboard|press|pressKey|dismiss_keyboard|dismissKeyboard|setInputFiles)$/],
  ['SCROLL', /^(scroll|scroll_to|scrollUntil|swipe|scrollIntoView|drag|dragTo|dragAt)$/],
  ['NAVIGATE', /^(navigate|back|open|session\.open)$/],
  ['CAPTURE_SCREENSHOT', /^screenshot$/],
];
const typeOf = (name: string): ActivityType => TYPES.find(([, pattern]) => pattern.test(name))?.[0] ?? 'WAIT';

const msOf = (time: string): number | null => {
  const ms = Date.parse(time);
  return Number.isNaN(ms) ? null : ms;
};
const eventStatus = (status: string): StepStatus => (status === 'failed' ? 'FAILED' : status === 'cancelled' ? 'SKIPPED' : 'PASSED');
const stepStatus = (step: ReportStep): StepStatus => (step.status === 'passed' ? 'PASSED' : step.status === 'cancelled' ? 'SKIPPED' : 'FAILED');
/** A table's words for a name the report gave; never a name every object has, such as constructor. */
const wordsIn = (table: Readonly<Record<string, string>>, name: string | undefined): string | undefined => (name !== undefined && Object.hasOwn(table, name) ? table[name] : undefined);
const capitalized = (text: string) => `${text.charAt(0).toUpperCase()}${text.slice(1)}`;
/** A count in words: '1 read', '14 reads'. */
/** '1 line', '3 lines': a count and its noun, plural but for 1. */
export const counted = (count: number, thing: string) => `${count} ${thing}${count === 1 ? '' : 's'}`;
const size = (bytes: number) => `${(bytes / 1024).toFixed(1)} KB`;

/** A tool call's name: 'tap_at({"x":1})' is tap_at. */
const toolOf = (call: string): string => call.slice(0, call.includes('(') ? call.indexOf('(') : undefined).trim();
const concludedAs = (call: string): string => /"status"\s*:\s*"(\w+)"/.exec(call)?.[1] ?? 'done';
/** A tool's result, or one of the loop's notes, in a turn's outcome: '[tap] …', '[loop] …'. */
const RESULT_LINE = /^\[(?:loop|[a-z_]+)\]/;

/** The agent's own words in a turn: its 'assistant:' text, up to the first tool result. */
function wordsOf(turn: ReportTurn): string | undefined {
  const lines = turn.outcome.split('\n');
  const first = lines.findIndex((line) => line.startsWith('assistant: '));
  if (first < 0) return undefined;
  const rest = lines.slice(first + 1);
  const end = rest.findIndex((line) => RESULT_LINE.test(line));
  const text = [lines[first]!.slice('assistant: '.length), ...(end < 0 ? rest : rest.slice(0, end))].join('\n').trim();
  return text === '' ? undefined : text;
}

/** What a turn's calls did, in words: each tool once, in the order it was called. */
function toolsOf(turn: ReportTurn): string {
  const told = turn.calls.map((call) => {
    const tool = toolOf(call);
    return tool === 'complete_step' ? `Concluded: ${concludedAs(call)}` : (wordsIn(TOOL_WORDS, tool) ?? `called ${tool}`);
  });
  return [...new Set(told)].join('; ');
}

/** At most `max` characters, on one line. */
const clip = (text: string, max: number): string => {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= max ? flat : `${flat.slice(0, max - 1)}…`;
};

/**
 * A turn's tool calls as data, in call order: each tool's name, its arguments and, when the turn's outcome has a
 * '[tool] …' line for it, what came back. Results pair with calls by tool name, first unused line first.
 */
export function toolCallsOf(turn: ReportTurn): StepActivity['tools'] {
  const results = turn.outcome.split('\n').filter((line) => RESULT_LINE.test(line) && !line.startsWith('[loop]'));
  const used = new Set<number>();
  const calls = turn.calls.slice(0, 8).map((call) => {
    const name = toolOf(call) || 'tool';
    const open = call.indexOf('(');
    const args = open >= 0 ? call.slice(open + 1, call.endsWith(')') ? -1 : undefined).trim() : '';
    const index = results.findIndex((line, i) => !used.has(i) && line.startsWith(`[${name}]`));
    if (index >= 0) used.add(index);
    const result = index >= 0 ? results[index]!.slice(name.length + 2).trim() : '';
    return { name: clip(name, 64), ...(args ? { args: clip(args, 300) } : {}), ...(result ? { result: clip(result, 300) } : {}) };
  });
  return calls.length > 0 ? calls : undefined;
}

/** A model call by its place among the step's model calls, and what its turn did when the turns line up. */
function modelWords(event: ReportEvent, call: number, turn: ReportTurn | undefined): string {
  if (event.status === 'failed') return `Model call ${call} failed`;
  if (event.status === 'cancelled') return `Model call ${call} cancelled`;
  return turn ? `Model call ${call} · ${toolsOf(turn) || 'replied without acting'}` : `Model call ${call}`;
}

/** An engine action: e2e's words for it, or a project tool (tool:<name>) by its name. */
function engineWords({ kind, name, detail }: ReportEvent): string {
  if (detail !== undefined) return detail;
  if (name?.startsWith('tool:')) return `Ran ${name.slice('tool:'.length)}`;
  return name ?? kind;
}

/** A screen read: what e2e listed of it, or that it couldn't read it. */
function readWords({ name, status, code, count, bytes }: ReportEvent): string {
  if (status !== 'passed') return code ? `Could not read the screen (${code})` : 'Could not read the screen';
  const lead = name === undefined ? 'Read the screen' : (wordsIn(READ_WORDS, name) ?? `Read the screen (${name})`);
  if (typeof count !== 'number') return `${lead}: no element tree, the screenshot stands in`;
  return `${lead}: ${counted(count, 'element')}${typeof bytes === 'number' ? `, ${size(bytes)} listed` : ''}`;
}

/** A check's round (agent.waitFor), or a whole expect or locator wait, which counts its reads. */
function pollWords({ status, count, detail }: ReportEvent, api: string): string {
  if (api === 'agent.waitFor') return typeof count === 'number' ? `Check round ${count}` : 'Check round';
  const ended = status === 'failed' ? 'Gave up' : status === 'cancelled' ? 'Stopped' : 'Passed';
  return `${ended}${typeof count === 'number' ? ` after ${counted(count, 'read')}` : ''}${detail ? `: ${detail}` : ''}`;
}

/** A policy's decision: a screenshot allowed or withheld, or any other policy by its name. */
function policyWords({ name, decision, code }: ReportEvent, check: boolean): string {
  if (name === 'vision.pixels' && decision === 'allowed') return check ? 'Screenshot allowed for the judge' : 'Screenshots allowed for the model';
  if (name === 'vision.pixels' && decision === 'denied') return wordsIn(WITHHELD_WORDS, code) ?? (code ? `Screenshot withheld (${code})` : 'Screenshot withheld');
  if (name === 'assert.screenshot' && decision === 'denied') return code ? `Evidence screenshot not taken (${code})` : 'Evidence screenshot not taken';
  return `Policy${name ? ` ${name}` : ''}${decision ? `: ${decision}` : ''}${code ? ` (${code})` : ''}`;
}

/** Where an event sits in its step, for its row's words. */
interface Place {
  /** The step's api: a check's screenshot goes to its judge, and an agent.waitFor polls in rounds. */
  api: string;
  /** A model event's place among the step's model events, from 1. */
  call: number;
  /** A completed model call's turn, when the turns line up. */
  turn: ReportTurn | undefined;
  /** A model event comes later in the step: a reply that didn't fit was asked for again. */
  askedAgain: boolean;
}

/** What an event's row shows, by its kind, and its words. */
function shownAs(event: ReportEvent, place: Place): Pick<StepActivity, 'source' | 'type' | 'command' | 'summary'> {
  const { kind, name } = event;
  switch (kind) {
    case 'model':
      return { source: 'model', type: 'WAIT', command: name ?? 'model', summary: modelWords(event, place.call, place.turn) };
    case 'engine':
      return { source: 'engine', type: typeOf((name ?? '').replace(/^tool:/, '')), command: name ?? kind, summary: engineWords(event) };
    case 'observation':
      return { source: 'observation', type: 'WAIT', command: name ?? 'observe', summary: readWords(event) };
    case 'poll':
      return { source: 'poll', type: 'WAIT', command: name ?? 'poll', summary: pollWords(event, place.api) };
    case 'policy':
      return { source: 'policy', type: 'WAIT', command: name ?? 'policy', summary: policyWords(event, Object.hasOwn(CHECKS, place.api)) };
    case 'schema':
      return { source: 'schema', type: 'WAIT', command: name ?? 'schema', summary: place.askedAgain ? "Reply didn't fit the answer form; asked again" : "Reply didn't fit the answer form" };
    case 'navigation':
      return { source: 'navigation', type: 'NAVIGATE', command: 'navigation', summary: event.detail ? `The app navigated: ${event.detail}` : 'The app navigated' };
    case 'tool-proposal':
      return { source: 'tool-proposal', type: 'WAIT', command: name ?? 'tool-proposal', summary: `Tool proposed: ${name ?? 'unnamed'}` };
    default:
      // A kind this reader doesn't know is still a row, never dropped.
      return { source: 'other', type: 'WAIT', command: String(kind), summary: name ? `${kind}: ${name}` : String(kind) };
  }
}

const nonNegInt = (value: unknown): value is number => typeof value === 'number' && Number.isFinite(value) && value >= 0;

/** Formats e2e's settled StepScreen into a concise #39 `screen_diff` summary string. */
export function formatScreenDiff(screen: ReportStepScreen | undefined): string | undefined {
  if (!screen || typeof screen !== 'object') return undefined;
  const changes = Array.isArray(screen.changes) ? screen.changes.map((c) => String(c).trim()).filter(Boolean) : [];
  const more = typeof screen.more === 'number' && Number.isFinite(screen.more) && screen.more > 0 ? screen.more : 0;
  const changesText = changes.length > 0 ? `${changes.slice(0, 4).join('; ')}${more > 0 ? ` (+${more} more)` : ''}` : '';
  const location = typeof screen.location === 'string' && screen.location.trim() !== '' ? screen.location.trim() : undefined;
  const nodes = nonNegInt(screen.nodes) ? screen.nodes : undefined;
  const raw = location
    ? changesText
      ? `${location}: ${changesText}`
      : nodes !== undefined
        ? `${location} (${nodes} nodes)`
        : location
    : changesText || (nodes !== undefined ? `${nodes} nodes` : '');
  if (!raw) return undefined;
  return raw.length <= 300 ? raw : `${raw.slice(0, 299)}…`;
}

/** What else e2e recorded on an event, each only when it did. */
function factsOf({ kind, code, inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens, reasoning, decision }: ReportEvent): Pick<StepActivity, 'code' | 'tokens' | 'cacheReadTokens' | 'cacheWriteTokens' | 'reasoning' | 'decision'> {
  return {
    ...(typeof code === 'string' && code !== '' ? { code } : {}),
    ...(nonNegInt(inputTokens) && nonNegInt(outputTokens) ? { tokens: { input: inputTokens, output: outputTokens } } : {}),
    ...(nonNegInt(cacheReadTokens) ? { cacheReadTokens } : {}),
    ...(nonNegInt(cacheWriteTokens) ? { cacheWriteTokens } : {}),
    ...(typeof reasoning === 'string' && reasoning !== '' ? { reasoning } : {}),
    ...(kind === 'policy' && (decision === 'allowed' || decision === 'denied') ? { decision } : {}),
  };
}

/** An event and its start, in epoch milliseconds (null when the report's time can't be read). */
interface Timed {
  event: ReportEvent;
  at: number | null;
}

const endOf = ({ event, at }: Timed): number | null => (at === null ? null : at + event.durationMs);

/**
 * Each event's next later start in the step: the start of the first event after it that starts later
 * than it does, or null. One pass from the end: events are in start order, a time that can't be read first.
 */
function laterStarts(events: readonly Timed[]): Array<number | null> {
  const later: Array<number | null> = events.map(() => null);
  for (let i = events.length - 2; i >= 0; i--) {
    const here = events[i]!.at;
    const next = events[i + 1]!.at;
    later[i] = next === null ? null : here === null || next > here ? next : later[i + 1]!;
  }
  return later;
}

/** A model call's reply: up to the first other event of the step that starts inside its window (`later`, laterStarts), else all of it. */
function replyMs({ event, at }: Timed, later: number | null): number {
  if (at === null) return event.durationMs;
  return later !== null && later < at + event.durationMs ? later - at : event.durationMs;
}

/** One of our rows, shown at one moment: a note on what the report kept (report), or on the step's recording (cache). */
function ours(source: 'report' | 'cache', summary: string, reason: string, startedAtMs: number | null, status: StepStatus = 'PASSED'): StepActivity {
  return { kind: 'action', type: 'WAIT', command: source === 'report' ? 'report' : 'replay', source, summary, reason, status, startedAtMs, durationMs: 0 };
}

/** Why a step's recording stopped or wasn't replayed, in e2e's words, with e2e's own name for it. */
function whyOf(reason: string | undefined): string {
  return reason ? `${wordsIn(CACHE_REASON_WORDS, reason) ?? 'the recording no longer matched'} (${reason})` : 'the recording no longer matched';
}

/** The moment a replay stopped matching the screen: where (cache.detail), why, and what came of it. */
function handoverWords({ reason, detail }: NonNullable<ReportStep['cache']>, agentCalled: boolean): string {
  const where = capitalized((detail ?? '').replace(/[.!?…\s]+$/u, ''));
  const why = where ? `${where}: ${whyOf(reason)}` : capitalized(whyOf(reason));
  return `${why}${agentCalled ? ', so the agent took over.' : "; the step ended before the agent's first model call."}`;
}

/** The end of a replayed step: e2e concluded it from the recording, with the verdict the recording kept. */
function concludedOf(step: ReportStep): StepActivity {
  const verdict = step.explanation?.split('recorded verdict: ')[1] ?? step.explanation;
  const start = msOf(step.startedAt);
  return ours('cache', 'Concluded from the recording', verdict ? `${REPLAYED} Recorded verdict: ${verdict}` : REPLAYED, start === null ? null : start + step.durationMs, stepStatus(step));
}

/**
 * Every row of a step but a check's verdict: the notes on what the report didn't keep, then one row
 * per event in order, with how the step used its recording in its place among them.
 */
function eventRows(step: ReportStep): StepActivity[] {
  const api = step.api ?? '';
  const start = msOf(step.startedAt);
  // Array sort is stable: events that start in the same millisecond keep the report's order.
  const events: Timed[] = (step.events ?? []).map((event) => ({ event, at: msOf(event.startedAt) })).sort((a, b) => (a.at ?? 0) - (b.at ?? 0));
  const models = events.flatMap(({ event }, i) => (event.kind === 'model' ? [i] : []));
  /** Each model call's number in the step, from 1, by its row. */
  const callOf = new Map(models.map((i, k) => [i, k + 1]));
  const later = laterStarts(events);
  const completed = models.filter((i) => events[i]!.event.status === 'passed');
  const first = models[0];
  const firstAt = first === undefined ? start : events[first]!.at;

  // Turn k goes to the k-th completed model call, and only when the highest index is how many completed.
  const turns = step.turns ?? [];
  const byIndex = new Map(turns.map((turn) => [turn.index, turn]));
  const highest = turns.length === 0 ? 0 : Math.max(...byIndex.keys());
  const linedUp = turns.length > 0 && highest === completed.length;
  const turnAt = new Map<number, ReportTurn>();
  if (linedUp) {
    completed.forEach((i, k) => {
      const turn = byIndex.get(k + 1);
      if (turn) turnAt.set(i, turn);
    });
  }

  const cap = MAX_EVENTS_PER_STEP.toLocaleString('en-US');
  const notes: StepActivity[] = [
    ...(linedUp && byIndex.size < highest
      ? [ours('report', `Reasons kept for the last ${byIndex.size} of ${completed.length} decisions`, `e2e's report keeps a step's last ${MAX_REPORTED_TURNS} decisions in full; the earlier ones show only what they did.`, firstAt)]
      : []),
    ...(turns.length > 0 && !linedUp
      ? [ours('report', "The agent's words could not be matched to its model calls", `e2e's report has ${counted(highest, 'turn')} for ${counted(completed.length, 'completed model call')}, so none are shown rather than risk showing them on the wrong call.`, firstAt)]
      : []),
    ...(step.observationTruncated === true ? [ours('report', "Part of the screen wasn't read", CUT_SHORT, start)] : []),
    ...(events.length >= MAX_EVENTS_PER_STEP ? [ours('report', `e2e kept the first ${cap} events of this step`, `e2e records at most ${cap} events per step and drops the rest.`, start)] : []),
  ];

  const cache = step.cache ?? {};
  const replaying = cache.mode === 'self-finalized' || cache.mode === 'agent-concluded';
  const lastModel = models.at(-1) ?? -1;
  const rows = events.map((timed, i): StepActivity => {
    const { event, at } = timed;
    const turn = turnAt.get(i);
    const conclusion = turn?.calls.find((call) => toolOf(call) === 'complete_step');
    // The recording's: an engine event before the first model call (in row order, so a tie in one millisecond goes by the report's order).
    const replayed = replaying && event.kind === 'engine' && (first === undefined || i < first);
    const failed = (event.kind === 'model' && (event.status === 'failed' || event.status === 'cancelled')) || (event.kind === 'observation' && event.status === 'failed');
    const reason = turn ? (conclusion ? (step.explanation ?? wordsOf(turn)) : wordsOf(turn)) : failed ? event.detail : replayed ? REPLAYED : undefined;
    const took = event.kind === 'model' ? replyMs(timed, later[i]!) : event.durationMs;
    return {
      kind: 'action',
      ...shownAs(event, { api, call: callOf.get(i) ?? 0, turn, askedAgain: i < lastModel }),
      ...(reason ? { reason } : {}),
      status: conclusion !== undefined && concludedAs(conclusion) !== 'passed' ? 'FAILED' : eventStatus(event.status),
      startedAtMs: at,
      durationMs: 0,
      ...(Number.isFinite(took) ? { tookMs: took } : {}),
      ...factsOf(event),
      ...(event.kind === 'model' && turn ? { tools: toolCallsOf(turn) } : {}),
      ...(event.kind === 'policy' && event.name ? { policy: { name: event.name, ...(event.decision ? { to: event.decision } : {}), ...(event.code ? { reason: event.code } : {}) } } : {}),
    };
  });

  // Attach step-level prompt-cache totals (from `step.model`) to the final completed model row when events lacked per-call cache telemetry.
  const stepCacheRead = nonNegInt(step.model?.cacheReadTokens) ? step.model!.cacheReadTokens : undefined;
  const stepCacheWrite = nonNegInt(step.model?.cacheWriteTokens) ? step.model!.cacheWriteTokens : undefined;
  if ((stepCacheRead !== undefined || stepCacheWrite !== undefined) && models.length > 0) {
    const hasEventCache = rows.some((row) => row.source === 'model' && (row.cacheReadTokens !== undefined || row.cacheWriteTokens !== undefined));
    if (!hasEventCache) {
      const targetIdx = completed.at(-1) ?? models.at(-1)!;
      const targetRow = rows[targetIdx];
      if (targetRow) {
        rows[targetIdx] = {
          ...targetRow,
          ...(stepCacheRead !== undefined ? { cacheReadTokens: stepCacheRead } : {}),
          ...(stepCacheWrite !== undefined ? { cacheWriteTokens: stepCacheWrite } : {}),
        };
      }
    }
  }

  // A recording handed to the agent, or not replayed, sits right before the agent's first model call.
  // With none, a handover follows the replay's last action, at its end; otherwise it comes first, at the step's start.
  const handedOver = cache.mode === 'agent-concluded';
  if (handedOver || (cache.mode === 'missed' && cache.reason !== 'no-entry' && (cache.totalActions ?? 0) > 0)) {
    const replay = handedOver && first === undefined ? events.findLastIndex(({ event }) => event.kind === 'engine') : -1;
    const index = first ?? (replay >= 0 ? replay + 1 : 0);
    const at = first !== undefined ? firstAt : replay >= 0 ? endOf(events[replay]!) : start;
    rows.splice(
      index,
      0,
      handedOver
        ? {
            ...ours('cache', 'The recording stopped matching the screen', handoverWords(cache, first !== undefined), at),
            memory: { source: 'replay' as const, query: 'a recording of this step from an earlier run', ...(nonNegInt(cache.totalActions) ? { found: cache.totalActions } : {}), used: true },
            policy: { name: 'replay', from: 'recording', to: first !== undefined ? 'agent' : 'stopped', reason: whyOf(cache.reason) },
          }
        : {
            ...ours('cache', 'A recording of this step was not replayed', `${capitalized(whyOf(cache.reason))}, so the agent ran the step live.`, at),
            memory: { source: 'replay' as const, query: 'a recording of this step from an earlier run', ...(nonNegInt(cache.totalActions) ? { found: cache.totalActions } : {}), used: false },
          },
    );
  }
  const extra: StepActivity[] = [];
  if (cache.mode === 'self-finalized' && first === undefined) {
    extra.push({ ...concludedOf(step), memory: { source: 'replay', query: 'a recording of this step from an earlier run', ...(nonNegInt(cache.totalActions) ? { found: cache.totalActions } : {}), used: true } });
  }
  const screenDiff = !Object.hasOwn(CHECKS, api) ? formatScreenDiff(step.screen) : undefined;
  const combined = [...notes, ...rows, ...extra];
  if (screenDiff) {
    if (combined.length > 0) {
      const last = combined.length - 1;
      combined[last] = { ...combined[last]!, screenDiff };
    } else {
      combined.push({
        kind: 'action',
        type: 'WAIT',
        command: 'screen',
        source: 'observation',
        summary: 'Screen settled',
        screenDiff,
        status: stepStatus(step),
        startedAtMs: start,
        durationMs: 0,
      });
    }
  }
  return combined;
}

/** What a check judged from, as its step reports it. A report that says nothing claims nothing. */
function judgedFromOf(step: ReportStep): Pick<StepActivity, 'judgedFrom'> {
  const { visionInput, visionDegraded, visionOnly } = step;
  if (visionInput === undefined && visionDegraded === undefined && visionOnly === undefined) return {};
  return { judgedFrom: { screenshot: visionInput === true && !visionDegraded, dom: visionOnly !== true, degraded: visionDegraded ?? null, logs: null } };
}

/** A check's one verdict, over the whole step: what had to hold, the agent's account of what it saw, and what it judged from. */
function checkOf(step: ReportStep, api: string): StepActivity {
  const screenDiff = formatScreenDiff(step.screen);
  return {
    kind: 'assertion',
    type: 'ASSERT',
    command: api,
    source: 'check',
    summary: CHECKS[api]!,
    expectation: step.label,
    ...(step.explanation ? { reason: step.explanation } : {}),
    ...(screenDiff ? { screenDiff } : {}),
    ...judgedFromOf(step),
    status: stepStatus(step),
    startedAtMs: msOf(step.startedAt),
    durationMs: step.durationMs,
  };
}

/** Serializes a StepActivity into the `#39` substep payload shape (`substep-row.ts`). */
export function toSubstepPayload(activity: StepActivity): Record<string, unknown> {
  const tag = activity.source ? (SUBSTEP_TAG[activity.source] ?? 'e2e') : undefined;
  return {
    ...(activity.source ? { source: activity.source } : {}),
    ...(tag ? { tag } : {}),
    ...(activity.code ? { code: activity.code } : {}),
    ...(activity.tookMs !== undefined ? { took_ms: activity.tookMs } : {}),
    ...(activity.tokens ? { tokens: activity.tokens } : {}),
    ...(activity.cacheReadTokens !== undefined ? { cache_read_tokens: activity.cacheReadTokens } : {}),
    ...(activity.cacheWriteTokens !== undefined ? { cache_write_tokens: activity.cacheWriteTokens } : {}),
    ...(activity.screenDiff ? { screen_diff: activity.screenDiff } : {}),
    ...(activity.liveActivity ? { live_activity: activity.liveActivity } : {}),
    ...(activity.reasoning ? { reasoning: activity.reasoning } : {}),
    ...(activity.decision ? { decision: activity.decision } : {}),
    ...(activity.tools?.length ? { tools: activity.tools } : {}),
    ...(activity.memory ? { memory: activity.memory } : {}),
    ...(activity.policy ? { policy: activity.policy } : {}),
    ...(activity.hitl ? { hitl: { capability_id: activity.hitl.capabilityId, ask: activity.hitl.ask, ...(activity.hitl.options ? { options: activity.hitl.options } : {}), outcome: activity.hitl.outcome, ...(activity.hitl.waitedMs !== undefined ? { waited_ms: activity.hitl.waitedMs } : {}) } } : {}),
    label: activity.summary,
    status: activity.status,
    ...(activity.reason ? { reason: activity.reason } : {}),
  };
}

/**
 * What happened inside one of e2e's steps, in order, each with its why when the report has it; a check's verdict comes last.
 * A check whose events can't be read keeps its verdict alone: the step's one assertion row is what a Verify is read by.
 */
export function substepsOf(step: ReportStep): StepActivity[] {
  const api = step.api ?? '';
  if (!Object.hasOwn(CHECKS, api)) return eventRows(step);
  const verdict = checkOf(step, api);
  try {
    return [...eventRows(step), verdict];
  } catch {
    return [verdict];
  }
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** What joins the digit groups of one number: a date's dashes or slashes, a time's colons, a fraction's point, an offset's sign, a date-time's T. */
const NUMBER_JOINER = '[-+.,:/T]';
/** A digit, unless it is one of a JSON \uXXXX escape's hex digits (code\u00a0482917): those are not a number next to the passcode. */
const DIGIT = '(?<!\\\\u[0-9a-fA-F]{0,3})\\d';
/**
 * One character of a gap: neither a letter nor a digit, or one JSON escape as text that quotes JSON
 * spells it (\n, \", \u00a0, at any level: \\n, \\\"), or a lone backslash that starts no escape
 * (4\8\2). An escape starts only where no backslash is before it, so a run of backslashes is one
 * escape read one way (\\\\\\\\ is one backslash escaped three levels deep), never units split in
 * dozens of ways for the engine to backtrack through; a lone backslash and an escape never start
 * alike. An escape's letter is not a letter that ends the gap.
 */
const GAP_UNIT = '(?:[^0-9A-Za-z\\\\]|(?<!\\\\)\\\\(?:(?![\\\\nrtbf"/u])|\\\\{0,7}(?:[nrtbf"/\\\\]|u[0-9a-fA-F]{4})))';
/** A gap between the digits within a group is never just a point, a comma or a colon: those join a number (0.0, 0.0; v1.2.3 4.5.6), not boxes. */
const NOT_A_NUMBER_JOIN = '(?![.,:]\\d)';
/** Passcodes up to this long are also matched in groups: 8 digits have 12 groupings, and the count grows as Fibonacci past it. */
const MAX_GROUPED = 8;

/** Every way to cut n digits into groups of 2 or more, as group lengths, the whole run ([n]) included. */
const groupings = (n: number): number[][] => (n < 2 ? [] : [[n], ...Array.from({ length: n - 3 }, (_, i) => i + 2).flatMap((head) => groupings(n - head).map((tail) => [head, ...tail]))]);

/**
 * A passcode as text may show it: its digits as they are (482917); one digit at a time (4 8 2 9 1 7,
 * 4-8-2-9-1-7, [4] [8] [2]...), since a screen may show it one digit per box; in groups of 2 or more
 * (482 917, 48 29 17, 4829-17), as a code is usually printed; or one digit at a time within groups,
 * one gap inside the groups and another between them (4 8 2 - 9 1 7), as boxes in two halves. A gap
 * is 1 to 3 gap units (GAP_UNIT), the same in every place it repeats.
 *
 * Whichever spelling, it is a number of its own: no digit, and no digit behind a joiner (2026-,
 * 10:00:00., +0530, 24T), right before or after it. A spelling with a gap also does not follow a date
 * and a space (2026-11-24 10:00) or come before a space and a time; the plain digits may (code 482917
 * 10:42). That keeps a timestamp, a decimal and a longer number whole, so a passcode such as 000000 or
 * 2026 never cuts into them. A date or time standing alone whose digits are the passcode in groups
 * (10:00:00 for 100000) is matched: that is the passcode shown in groups, as far as text can tell.
 *
 * Each gap is captured once and repeated as a backreference (named, one name per gap: \1 before a
 * digit would read as \10). One digit at a time, with or without groups, is one tree (boxes): its
 * trunk, the first digit, the inner gap and the second digit, is shared, so a start walks the tree once
 * instead of once per cut. With a fixed number of paths and bounded captures, the pattern stays linear
 * in the text's length.
 */
function passcodePattern(passcode: string): RegExp {
  const digits = passcode.split('');
  const last = digits.length - 1;
  const grouped = digits.length <= MAX_GROUPED;
  const capture = (name: string, guard = '') => `${guard}(?<${name}>${GAP_UNIT}{1,3})`;
  /** The digits cut into groups of these lengths, the same gap between every two groups and none inside one. */
  const inGroups = (cut: readonly number[], name: string) => {
    let at = 0;
    return cut.map((length, i) => `${i === 0 ? '' : i === 1 ? capture(name) : `\\k<${name}>`}${digits.slice(at, (at += length)).join('')}`).join('');
  };
  /**
   * What follows digit i, one digit at a time: the inner gap again, or, where the group holding digit
   * i has 2 or more digits and 2 or more are left, the outer gap (captured where it first appears).
   */
  const boxes = (i: number, outer: string | undefined, afterOuter: boolean): string => {
    if (i === last) return '';
    const next = [`\\k<in>${digits[i + 1]}${boxes(i + 1, outer, false)}`];
    if (grouped && !afterOuter && i + 1 < last) next.push(`${outer === undefined ? capture(`out${i}`) : `\\k<${outer}>`}${digits[i + 1]}${boxes(i + 1, outer ?? `out${i}`, true)}`);
    return next.length === 1 ? next[0]! : `(?:${next.join('|')})`;
  };
  const cuts = grouped ? groupings(digits.length).filter((cut) => cut.length > 1) : [];
  const gapped = [
    // One digit at a time, in boxes or in groups of boxes; its inner gap is never just a joiner...
    `${digits[0]}${capture('in', NOT_A_NUMBER_JOIN)}${digits[1]}${boxes(1, undefined, false)}`,
    // ...unless the digits are spread alike all through (4.8.2.9.1.7).
    `${digits[0]}(?<join>[.,:])${digits[1]}${digits.slice(2).map((digit) => `\\k<join>${digit}`).join('')}`,
    ...cuts.map((cut, i) => inGroups(cut, `gap${i}`)),
  ];
  const before = `(?<!${DIGIT}|${DIGIT}${NUMBER_JOINER})`;
  const after = `(?!\\d|${NUMBER_JOINER}\\d)`;
  const notByDateOrTime = (spellings: string) => `(?<!\\d[-/.]\\d\\d )(?:${spellings})(?! \\d\\d:)`;
  return new RegExp(`${before}(?:${passcode}|${notByDateOrTime(gapped.join('|'))})${after}`, 'g');
}

/**
 * What to remove from text that may carry the test user's secrets: each one of 4+ characters. A
 * numeric one (the one-time passcode) is matched as passcodePattern says; any other exactly as given.
 */
export function secretPatterns(secrets: readonly (string | undefined)[]): RegExp[] {
  return secrets
    .filter((secret): secret is string => typeof secret === 'string' && secret.length >= 4)
    .map((secret) => (/^\d+$/.test(secret) ? passcodePattern(secret) : new RegExp(escapeRegExp(secret), 'g')));
}

/**
 * The email as a screen may show it: in any case, by its local part (6+ characters), and by a
 * 10+ character prefix followed by an ellipsis, because a label may show only the start of it.
 * Used on captured screens; secretPatterns keeps matching an email exactly as given.
 */
export function emailPatterns(email: string | undefined): RegExp[] {
  if (typeof email !== 'string' || email.length < 4) return [];
  const patterns = [new RegExp(escapeRegExp(email), 'gi')];
  if (email.length > 10) {
    // The first 10 characters, then each next one optional inside the last: any prefix of 10 or more.
    const rest = email.slice(10).split('').reduceRight((inner, char) => `(?:${escapeRegExp(char)}${inner})?`, '');
    patterns.push(new RegExp(`${escapeRegExp(email.slice(0, 10))}${rest}(?:…|\\.\\.\\.)`, 'gi'));
  }
  const local = email.includes('@') ? email.slice(0, email.indexOf('@')) : '';
  if (local.length >= 6) patterns.push(new RegExp(escapeRegExp(local), 'gi'));
  return patterns;
}

/** The text with every match of the patterns replaced by '•••'. */
export function scrubText(text: string, patterns: readonly RegExp[]): string {
  return patterns.reduce((out, pattern) => out.replace(pattern, '•••'), text);
}

/**
 * Substeps without the test user's password, one-time passcode or email. e2e redacts what it knows,
 * but not a value spread over the screen (a passcode shown one digit per box) that the agent may then
 * describe in its own words or in its thinking: so a passcode is also matched digit by digit, with
 * the same separator between every two (passcodePattern).
 */
export function scrubSecrets(activities: readonly StepActivity[], secrets: readonly (string | undefined)[]): StepActivity[] {
  const patterns = secretPatterns(secrets);
  if (patterns.length === 0) return [...activities];
  const scrub = (text: string) => scrubText(text, patterns);
  return activities.map((activity) => ({
    ...activity,
    summary: scrub(activity.summary),
    ...(activity.reason === undefined ? {} : { reason: scrub(activity.reason) }),
    ...(activity.expectation === undefined ? {} : { expectation: scrub(activity.expectation) }),
    ...(activity.reasoning === undefined ? {} : { reasoning: scrub(activity.reasoning) }),
    ...(activity.screenDiff === undefined ? {} : { screenDiff: scrub(activity.screenDiff) }),
    ...(activity.tools === undefined ? {} : { tools: activity.tools.map((tool) => ({ name: tool.name, ...(tool.args === undefined ? {} : { args: scrub(tool.args) }), ...(tool.result === undefined ? {} : { result: scrub(tool.result) }) })) }),
    ...(activity.hitl === undefined ? {} : { hitl: { ...activity.hitl, ask: scrub(activity.hitl.ask) } }),
  }));
}
