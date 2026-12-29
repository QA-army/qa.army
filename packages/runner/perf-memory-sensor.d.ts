// SPDX-License-Identifier: MIT
export const MAX_BUGS_PER_RUN: number;
export const DEFAULT_PERF_MEMORY_THRESHOLDS: Readonly<Record<string, number>>;

export function normalizeRoutePath(rawUrl: string): string;
export function computeBugFingerprint(input: {
  projectId?: string;
  kind: string;
  observedUrlPath: string;
  signature: string;
}): string;
export function normalizeStepSignatureLabel(label: string): string;
export function computeLatencyBugFingerprint(input: {
  projectId?: string;
  observedUrlPath: string;
  stepId?: string;
  stepLabel: string;
  loafCulpritScript?: string;
}): string;
export function isSelfInflictedNotFoundNavigation(input: {
  stepLabel: string;
  observed?: string;
  networkLines?: readonly string[];
  observedUrlPath?: string;
}): boolean;
export function filterBrowserPerfToActiveWindow(
  browserPerf: {
    events?: ReadonlyArray<Record<string, unknown>>;
    longTasks?: ReadonlyArray<Record<string, unknown>>;
    loafs?: ReadonlyArray<Record<string, unknown>>;
    shifts?: ReadonlyArray<Record<string, unknown>>;
    navEnd?: number;
  },
  options?: { beginPerfNow?: number; isLlmOrchestrated?: boolean },
): {
  events: ReadonlyArray<Record<string, unknown>>;
  longTasks: ReadonlyArray<Record<string, unknown>>;
  loafs: ReadonlyArray<Record<string, unknown>>;
  shifts: ReadonlyArray<Record<string, unknown>>;
  navEnd: number;
};
export function evaluateStepBugCandidates(input: Record<string, unknown>): Record<string, unknown>[];

export function attachPerfMemorySensor(input: {
  context?: unknown;
  getPage?: () => unknown;
  redactText: (text: string) => string;
  safePathUrl: (raw: string) => string;
  startedAtMs: number;
  projectId?: string;
  thresholds?: Readonly<Record<string, number>>;
}): Promise<{
  beginStep(meta?: { consoleCount?: number; networkCount?: number; consoleSeq?: number; networkSeq?: number }): Promise<unknown>;
  endActionWindow(): Promise<{ endedAt: number; endMetrics: unknown; browserPerf: unknown }>;
  endStep(
    beginState: unknown,
    stepInfo: {
      stepId?: string;
      stepSequence: number;
      stepLabel: string;
      status: 'passed' | 'failed' | 'error';
      observed: string;
      observedUrl?: string;
      replayOffsetMs?: number;
      screenshotEvidenceId?: string;
      consoleLogs?: ReadonlyArray<{ sequence?: number; monotonicMs: number; payload: Record<string, unknown> }>;
      networkLogs?: ReadonlyArray<{ sequence?: number; requestId: string; monotonicMs: number; kind: string; payload: Record<string, unknown> }>;
      isProtectedAccount?: boolean;
      baselineMedianInpMs?: number;
      actionWindow?: { endedAt: number; endMetrics: unknown; browserPerf: unknown };
      isLlmOrchestrated?: boolean;
    },
  ): Promise<{ snapshot: Record<string, unknown>; bugs: Record<string, unknown>[] }>;
  summary(): {
    stepTelemetry: Record<string, unknown>[];
    bugCandidates: Record<string, unknown>[];
  };
}>;
