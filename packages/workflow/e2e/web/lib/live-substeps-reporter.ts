// Live substep reporter for `e2e explore` (and `e2e run`) when QAARMY_LIVE_SUBSTEPS=1.
// Emits compact single-line JSON payloads prefixed with `@@QAARMY_SUBSTEP@@ ` to stderr only,
// leaving stdout untouched for structured reporters (e.g. json). Every emitted payload uses
// QA-army/qa.army#39 substep keys (source, tag, code, took_ms, tokens, cache_read_tokens,
// cache_write_tokens, screen_diff, live_activity, reasoning, decision).
import type { Reporter, RunEvent } from 'e2e';

export const LIVE_SUBSTEP_PREFIX = '@@QAARMY_SUBSTEP@@ ';

const MAX_REASONING_CHARS = 1_500;
const MAX_LABEL_CHARS = 400;

const SUBSTEP_TAG: Readonly<Record<string, string>> = {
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
};

const ACTIVITY_LABELS = {
  observe: 'Reading screen…',
  model: 'Thinking…',
  action: 'Running action…',
  replay: 'Replaying cached step…',
} as const;

export interface LiveSubstepReporterOptions {
  readonly write?: (line: string) => void;
  readonly env?: Readonly<Record<string, string | undefined>>;
}

function clipText(value: string | undefined, max: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length <= max ? trimmed : `${trimmed.slice(0, max - 1)}…`;
}

function secretList(env: Readonly<Record<string, string | undefined>>): string[] {
  return [
    env.QAARMY_USER_PASSWORD,
    env.QAARMY_USER_OTP,
    env.QAARMY_USER_EMAIL,
    env.QAARMY_VERCEL_BYPASS_SECRET,
    env.QAARMY_CDP_ENDPOINT,
    env.ANTHROPIC_API_KEY,
    env.GEMINI_API_KEY,
    env.GOOGLE_API_KEY,
    env.GOOGLE_GENERATIVE_AI_API_KEY,
  ].filter(
    (v): v is string => typeof v === 'string' && v.length >= 4,
  );
}

function scrub(text: string | undefined, secrets: readonly string[]): string | undefined {
  if (text === undefined) return undefined;
  let out = text;
  for (const secret of secrets) {
    out = out.split(secret).join('•••');
  }
  return out;
}

function stepEventSource(kind: string): string {
  if (kind === 'model' || kind === 'engine' || kind === 'observation' || kind === 'poll' || kind === 'policy' || kind === 'schema' || kind === 'navigation') {
    return kind;
  }
  return 'other';
}

function liveActivityForKind(kind: string): 'observe' | 'model' | 'action' | undefined {
  if (kind === 'observation') return 'observe';
  if (kind === 'model') return 'model';
  if (kind === 'engine') return 'action';
  return undefined;
}

function mapStepEvent(event: Extract<RunEvent, { type: 'step' }>, secrets: readonly string[]): Record<string, unknown> | null {
  const { progress } = event;
  const stepId = progress.identity?.stepId;
  const stepIndex = progress.identity?.stepIndex;

  if (progress.phase === 'activity') {
    const liveActivity = progress.activity;
    const source = liveActivity === 'observe' ? 'observation' : liveActivity === 'model' ? 'model' : 'engine';
    return {
      phase: 'activity',
      source,
      tag: SUBSTEP_TAG[source] ?? 'e2e',
      live_activity: liveActivity,
      label: ACTIVITY_LABELS[liveActivity],
      api: progress.api,
      ...(stepId ? { stepId } : {}),
      ...(stepIndex !== undefined ? { stepIndex } : {}),
      at: event.at,
      seq: event.seq,
    };
  }

  if (progress.phase === 'replay') {
    return {
      phase: 'replay',
      source: 'cache',
      tag: 'replay',
      ...(progress.active ? { live_activity: 'replay', label: ACTIVITY_LABELS.replay } : { label: 'Handed off from cached replay' }),
      api: progress.api,
      ...(stepId ? { stepId } : {}),
      ...(stepIndex !== undefined ? { stepIndex } : {}),
      at: event.at,
      seq: event.seq,
    };
  }

  if (progress.phase === 'event') {
    const ev = progress.event;
    const source = stepEventSource(ev.kind);
    const tag = source === 'engine' && ev.name?.startsWith('tool:') ? 'tool' : (SUBSTEP_TAG[source] ?? 'e2e');
    const liveActivity = liveActivityForKind(ev.kind);
    const hasTokens = typeof ev.inputTokens === 'number' && Number.isFinite(ev.inputTokens) && typeof ev.outputTokens === 'number' && Number.isFinite(ev.outputTokens);
    const reasoning = scrub(clipText(ev.reasoning, MAX_REASONING_CHARS), secrets);
    const label = scrub(clipText(ev.detail ?? ev.name ?? ev.kind, MAX_LABEL_CHARS), secrets);
    return {
      phase: 'event',
      source,
      tag,
      ...(ev.code ? { code: ev.code } : {}),
      ...(Number.isFinite(ev.durationMs) && ev.durationMs >= 0 ? { took_ms: Math.round(ev.durationMs) } : {}),
      ...(hasTokens ? { tokens: { input: ev.inputTokens, output: ev.outputTokens } } : {}),
      ...(liveActivity ? { live_activity: liveActivity } : {}),
      ...(reasoning ? { reasoning } : {}),
      ...(ev.kind === 'policy' && (ev.decision === 'allowed' || ev.decision === 'denied') ? { decision: ev.decision } : {}),
      ...(label ? { label } : {}),
      status: ev.status,
      api: progress.api,
      ...(stepId ? { stepId } : {}),
      ...(stepIndex !== undefined ? { stepIndex } : {}),
      at: event.at,
      seq: event.seq,
    };
  }

  if (progress.phase === 'start' || progress.phase === 'end') {
    const label = scrub(clipText(progress.label, MAX_LABEL_CHARS), secrets);
    return {
      phase: `step-${progress.phase}`,
      source: 'report',
      tag: 'report',
      api: progress.api,
      ...(label ? { label } : {}),
      ...(progress.phase === 'end' ? { status: progress.status, took_ms: Math.round(progress.durationMs) } : {}),
      ...(stepId ? { stepId } : {}),
      ...(stepIndex !== undefined ? { stepIndex } : {}),
      at: event.at,
      seq: event.seq,
    };
  }

  return null;
}

function mapExploreEvent(event: Extract<RunEvent, { type: 'explore' }>, secrets: readonly string[]): Record<string, unknown> | null {
  const { progress } = event;
  switch (progress.phase) {
    case 'started':
      return {
        phase: 'explore-started',
        source: 'report',
        tag: 'report',
        label: scrub(clipText(progress.goal, MAX_LABEL_CHARS), secrets) ?? 'Explore started',
        at: event.at,
        seq: event.seq,
      };
    case 'planning':
      return {
        phase: 'explore-planning',
        source: 'model',
        tag: 'model',
        live_activity: 'model',
        label: progress.closing ? 'Thinking…' : ACTIVITY_LABELS.model,
        closing: progress.closing,
        at: event.at,
        seq: event.seq,
      };
    case 'step-started':
      return {
        phase: 'explore-step-started',
        source: 'observation',
        tag: 'screen',
        live_activity: 'observe',
        stepIndex: progress.step.index,
        label: scrub(clipText(progress.step.title, MAX_LABEL_CHARS), secrets) ?? `Step ${progress.step.index}`,
        at: event.at,
        seq: event.seq,
      };
    case 'step-finished': {
      const summary = scrub(clipText(progress.step.summary, MAX_REASONING_CHARS), secrets);
      return {
        phase: 'explore-step-finished',
        source: 'report',
        tag: 'report',
        stepIndex: progress.step.index,
        label: scrub(clipText(progress.step.title, MAX_LABEL_CHARS), secrets) ?? `Step ${progress.step.index}`,
        status: progress.step.status,
        took_ms: Math.round(progress.step.durationMs),
        ...(progress.step.errorCode ? { code: progress.step.errorCode } : {}),
        ...(summary ? { reasoning: summary } : {}),
        at: event.at,
        seq: event.seq,
      };
    }
    case 'finding':
      return {
        phase: 'explore-finding',
        source: 'engine',
        tag: 'tool',
        ...(progress.finding.step !== undefined ? { stepIndex: progress.finding.step } : {}),
        label: scrub(clipText(progress.finding.title, MAX_LABEL_CHARS), secrets) ?? 'Finding recorded',
        finding: {
          id: progress.finding.id,
          kind: progress.finding.kind,
          severity: progress.finding.severity,
          title: scrub(clipText(progress.finding.title, MAX_LABEL_CHARS), secrets),
          ...(progress.finding.path ? { path: progress.finding.path } : {}),
          ...(progress.finding.artifactId ? { artifactId: progress.finding.artifactId } : {}),
        },
        at: event.at,
        seq: event.seq,
      };
    case 'finished': {
      const summary = scrub(clipText(progress.summary, MAX_REASONING_CHARS), secrets);
      return {
        phase: 'explore-finished',
        source: 'report',
        tag: 'report',
        ended: progress.ended,
        ...(summary ? { label: summary } : {}),
        at: event.at,
        seq: event.seq,
      };
    }
    default:
      return null;
  }
}

/** Formats a RunEvent into a single-line JSON string with `@@QAARMY_SUBSTEP@@ ` prefix, or null if skipped. */
export function formatLiveSubstepLine(event: RunEvent, env: Readonly<Record<string, string | undefined>> = process.env): string | null {
  const secrets = secretList(env);
  let payload: Record<string, unknown> | null = null;
  if (event.type === 'step') {
    payload = mapStepEvent(event, secrets);
  } else if (event.type === 'explore') {
    payload = mapExploreEvent(event, secrets);
  }
  if (!payload) return null;
  return `${LIVE_SUBSTEP_PREFIX}${JSON.stringify(payload)}`;
}

/** Custom e2e Reporter emitting live `#39`-compatible substep payloads onto stderr. */
export function qaArmyLiveSubstepReporter(options: LiveSubstepReporterOptions = {}): Reporter {
  const write = options.write ?? ((line: string) => void process.stderr.write(`${line}\n`));
  const env = options.env ?? process.env;
  return {
    name: 'qa-army-live-substeps',
    interactive: false,
    onEvent(event: RunEvent): void {
      try {
        const line = formatLiveSubstepLine(event, env);
        if (line) write(line);
      } catch {
        // Reporters must never throw or disrupt the run.
      }
    },
  };
}
