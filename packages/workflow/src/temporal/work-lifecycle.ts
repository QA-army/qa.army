// The beginning and the end of an exploration or a hunt, as the product records them. An exploration asks before it
// starts, saves what it finds as it goes, and always says how it ended: finished, failed or cancelled.
import { ActivityCancellationType, CancellationScope, log, proxyActivities } from '@temporalio/workflow';
import type { ExploreFindingRecord } from './discovery-run.ts';
import { CONTROL_QUEUE } from './shared.ts';

export interface WorkRef {
  readonly purpose: 'EXPLORE' | 'HUNT';
  readonly sourceId: string;
  readonly workspaceId: string;
  readonly projectId: string;
  /** The improvement cycle this work belongs to. A cycle that was stopped, or has used its time, refuses more work. */
  readonly cycleId?: string;
}

export interface WorkAnswer {
  readonly allowed: boolean;
  readonly reason?: 'NOT_FOUND' | 'BUDGET_SPENT' | 'CYCLE_STOPPED';
}

/** Why an exploration could not see the site, for the person who has to do something about it. */
export interface ExploreBlocked {
  readonly reason: 'SIGN_IN_WALL' | 'SITE_BLOCKED' | 'SITE_UNREACHABLE' | 'OUR_FAULT';
  /** One plain sentence. */
  readonly detail: string;
}

export interface WorkEnding {
  readonly status: 'COMPLETED' | 'FAILED' | 'CANCELLED';
  readonly blocked?: ExploreBlocked;
  /** The browser is known to be gone. */
  readonly closed: boolean;
}

export interface WorkLifecycleActivities {
  beginWork(input: WorkRef & { readonly reservedMs: number }): Promise<WorkAnswer>;
  checkWork(input: WorkRef): Promise<WorkAnswer>;
  saveWorkFinding(input: WorkRef & { readonly finding: ExploreFindingRecord }): Promise<void>;
  endWork(input: WorkRef & WorkEnding): Promise<void>;
}

export const noWorkLifecycle: WorkLifecycleActivities = {
  beginWork: async () => ({ allowed: true }),
  checkWork: async () => ({ allowed: true }),
  saveWorkFinding: async () => {},
  endWork: async () => {},
};

const ask = proxyActivities<Pick<WorkLifecycleActivities, 'beginWork' | 'checkWork'>>({
  taskQueue: CONTROL_QUEUE,
  startToCloseTimeout: '20 seconds',
  cancellationType: ActivityCancellationType.TRY_CANCEL,
  retry: { maximumAttempts: 3, initialInterval: '500 milliseconds' },
});

// How work ended and what it found must arrive, even when the service is away for a while.
const tell = proxyActivities<Pick<WorkLifecycleActivities, 'saveWorkFinding' | 'endWork'>>({
  taskQueue: CONTROL_QUEUE,
  startToCloseTimeout: '20 seconds',
  scheduleToCloseTimeout: '10 minutes',
  retry: { initialInterval: '500 milliseconds', maximumInterval: '20 seconds' },
});

export const { beginWork, checkWork } = ask;

/** Survives the cancellation of the work. Never fails it. */
export async function saveWorkFinding(work: WorkRef, finding: ExploreFindingRecord): Promise<void> {
  await CancellationScope.nonCancellable(() => tell.saveWorkFinding({ ...work, finding })).catch((error: unknown) => {
    log.warn('a finding could not be saved', { sourceId: work.sourceId, error: String(error).slice(0, 200) });
  });
}

/** Survives the cancellation of the work. Never fails it. */
export async function endWork(work: WorkRef, ending: WorkEnding): Promise<void> {
  await CancellationScope.nonCancellable(() => tell.endWork({ ...work, ...ending })).catch((error: unknown) => {
    log.warn('the end of the work could not be saved', { sourceId: work.sourceId, status: ending.status, error: String(error).slice(0, 200) });
  });
}
