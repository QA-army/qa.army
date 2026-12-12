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
  beginStep(meta?: { consoleCount?: number; networkCount?: number }): Promise<unknown>;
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
      consoleLogs?: ReadonlyArray<{ monotonicMs: number; payload: Record<string, unknown> }>;
      networkLogs?: ReadonlyArray<{ requestId: string; monotonicMs: number; kind: string; payload: Record<string, unknown> }>;
      isProtectedAccount?: boolean;
      baselineMedianInpMs?: number;
    },
  ): Promise<{ snapshot: Record<string, unknown>; bugs: Record<string, unknown>[] }>;
  summary(): {
    stepTelemetry: Record<string, unknown>[];
    bugCandidates: Record<string, unknown>[];
  };
}>;
