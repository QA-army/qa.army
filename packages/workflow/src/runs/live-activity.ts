import { createHash } from 'node:crypto';
import type { EvidenceStore, LiveActivityRecord } from './evidence.ts';

/** The newest records a viewer gets while the Run is going. The complete logs are stored when it ends. */
const MAX_CONSOLE = 200;
const MAX_NETWORK = 400;
const MAX_BYTES = 384 * 1024;
const REFUSED_RETRY_MS = 5_000;
const MIN_FAILURES = 3;

export interface LiveActivityLines {
  readonly console: readonly string[];
  readonly network: readonly string[];
}

/** Adds a record and drops the oldest over the limit, so a long Run keeps its latest activity. */
export function pushNewest<T>(records: T[], record: T, limit: number): void {
  records.push(record);
  if (records.length > limit) records.shift();
}

/** The newest records that fit in the byte budget, oldest first. */
function tail(lines: readonly string[], limit: number, budget: number): string[] {
  const kept: string[] = [];
  let bytes = 0;
  for (let i = lines.length - 1; i >= 0 && kept.length < limit; i -= 1) {
    bytes += Buffer.byteLength(lines[i]!) + 1;
    if (bytes > budget) break;
    kept.push(lines[i]!);
  }
  return kept.reverse();
}

/**
 * Publishes the newest console and network records of a running browser about once a second, so a viewer can follow
 * them. `read` must return records that are already redacted. Best-effort: it never breaks a Run, and logs one line
 * with LIVE_ACTIVITY_FAILED when most writes failed.
 */
export function startLiveActivityPublisher(options: {
  readonly read: () => LiveActivityLines | null | Promise<LiveActivityLines | null>;
  readonly evidence: EvidenceStore;
  readonly teamId: string;
  readonly runId: string;
  readonly pollMs?: number;
  readonly log?: (line: string) => void;
}): { stop(): Promise<void> } {
  const { read, evidence, teamId, runId, pollMs = 1_000, log = console.warn } = options;
  if (!evidence.putLiveActivity) return { stop: async () => {} };
  let stopped = false;
  let revision = 0;
  let lastDigest = '';
  let retryAtMs = 0;
  let published = 0;
  let failed = 0;
  let lastError = '';
  let inFlight: Promise<void> | null = null;

  const publish = async () => {
    try {
      const lines = await read();
      if (!lines || stopped) return;
      const consoleTail = tail(lines.console, MAX_CONSOLE, MAX_BYTES / 2);
      const networkTail = tail(lines.network, MAX_NETWORK, MAX_BYTES / 2);
      if (consoleTail.length + networkTail.length === 0) return;
      const digest = createHash('sha256').update(JSON.stringify([consoleTail, networkTail])).digest('hex');
      if (digest === lastDigest) return;
      // Clock based, so a browser restarted inside the Run still counts up for the viewer.
      const next = Math.max(Date.now(), revision + 1);
      const stored = await evidence.putLiveActivity!(teamId, runId, {
        revision: next,
        console: consoleTail.map((line) => JSON.parse(line) as LiveActivityRecord),
        network: networkTail.map((line) => JSON.parse(line) as LiveActivityRecord),
      });
      if (!stored) {
        // The Run has not started, has ended, or may not be watched.
        retryAtMs = Date.now() + REFUSED_RETRY_MS;
        return;
      }
      revision = next;
      lastDigest = digest;
      published += 1;
    } catch (error) {
      failed += 1;
      // The name only: a storage error's message can carry a bucket or key.
      lastError = error instanceof Error ? error.name : 'unknown';
    }
  };

  const timer = setInterval(() => {
    if (stopped || inFlight || Date.now() < retryAtMs) return;
    inFlight = publish().finally(() => {
      inFlight = null;
    });
  }, pollMs);
  timer.unref?.();

  return {
    async stop() {
      if (stopped) return;
      stopped = true;
      clearInterval(timer);
      if (inFlight) await Promise.race([inFlight, new Promise((resolve) => setTimeout(resolve, 2_000))]);
      if (failed >= MIN_FAILURES && failed > published) {
        log(`qa-army worker: run ${runId} live activity LIVE_ACTIVITY_FAILED: published=${published} failed=${failed} last_error=${lastError}`);
      }
    },
  };
}
