import { createHash } from 'node:crypto';

interface Api { operation(path: string, method?: 'GET' | 'POST', body?: unknown, version?: number, key?: string): Promise<unknown> }
interface Selection { test_id: string; version: number }
export interface GroupRunInput { project_id: string; group_id: string; request_key: string; selection: Selection[]; parallel?: number }
export interface ProjectRunInput { project_id: string; group_ids?: string[]; request_key: string; selection: Selection[]; parallel?: number }

// Bound concurrent Run creation per Workspace so large batches do not saturate
// Workspace-scoped locks or trigger lock timeouts on serialized servers.
const MAX_CREATE_CONCURRENCY = 8;
const MAX_RATE_LIMIT_RETRIES = 3;
const MAX_RETRY_AFTER_MS = 15_000;
const BASE_RATE_LIMIT_BACKOFF_MS = 250;

const object = (value: unknown): Record<string, unknown> => {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid management receipt');
  return value as Record<string, unknown>;
};

interface RateLimitErrorInfo {
  readonly status?: unknown;
  readonly retryAfterMs?: unknown;
  readonly code?: unknown;
}

function rateLimitDelayMs(error: unknown, attempt: number): number | undefined {
  if (!error || typeof error !== 'object') return undefined;
  const info = error as RateLimitErrorInfo;
  if (info.status !== 429) return undefined;
  if (info.code === 'concurrency_limit_exceeded') return undefined;
  if (typeof info.retryAfterMs === 'number' && Number.isFinite(info.retryAfterMs) && info.retryAfterMs >= 0) {
    return info.retryAfterMs <= MAX_RETRY_AFTER_MS ? info.retryAfterMs : undefined;
  }
  const fallback = BASE_RATE_LIMIT_BACKOFF_MS * (2 ** attempt);
  return fallback <= MAX_RETRY_AFTER_MS ? fallback : undefined;
}

type GateResult<T> = { readonly skipped: true } | { readonly skipped: false; readonly value: T };

class ThrottleGate {
  private blockedUntil = 0;
  private inFlight = 0;
  private limit: number;
  private readonly waiters: ((acquired: boolean) => void)[] = [];
  private readonly sleepResolvers = new Set<() => void>();

  constructor(initialLimit: number) {
    this.limit = Math.max(1, initialLimit);
  }

  private releaseSlot() {
    this.inFlight -= 1;
    while (this.inFlight < this.limit && this.waiters.length > 0) {
      this.inFlight += 1;
      this.waiters.shift()!(true);
    }
  }

  private acquireSlot(isStopped: () => boolean): Promise<boolean> {
    if (isStopped()) return Promise.resolve(false);
    if (this.inFlight < this.limit) {
      this.inFlight += 1;
      return Promise.resolve(true);
    }
    return new Promise<boolean>((resolve) => {
      this.waiters.push(resolve);
    });
  }

  private sleepUntil(deadline: number, isStopped: () => boolean): Promise<void> {
    const waitMs = deadline - Date.now();
    if (waitMs <= 0 || isStopped()) return Promise.resolve();
    return new Promise<void>((resolve) => {
      const finish = () => {
        clearTimeout(timer);
        this.sleepResolvers.delete(finish);
        resolve();
      };
      const timer = setTimeout(finish, waitMs);
      this.sleepResolvers.add(finish);
    });
  }

  wakeAll() {
    while (this.waiters.length > 0) {
      this.waiters.shift()!(false);
    }
    for (const finish of [...this.sleepResolvers]) {
      finish();
    }
  }

  async run<T>(isStopped: () => boolean, fn: () => Promise<T>): Promise<GateResult<T>> {
    let attempt = 0;
    while (true) {
      while (!isStopped()) {
        const deadline = this.blockedUntil;
        if (deadline <= Date.now()) break;
        await this.sleepUntil(deadline, isStopped);
      }
      if (isStopped()) return { skipped: true };
      const acquired = await this.acquireSlot(isStopped);
      if (!acquired) return { skipped: true };
      try {
        if (isStopped()) return { skipped: true };
        return { skipped: false, value: await fn() };
      } catch (error) {
        const delayMs = attempt < MAX_RATE_LIMIT_RETRIES ? rateLimitDelayMs(error, attempt) : undefined;
        if (delayMs === undefined) throw error;
        attempt += 1;
        this.limit = Math.max(1, Math.floor(this.limit / 2));
        this.blockedUntil = Math.max(this.blockedUntil, Date.now() + delayMs);
      } finally {
        this.releaseSlot();
      }
    }
  }
}

async function runPreflightConcurrently<T>(
  items: readonly T[],
  concurrency: number,
  work: (item: T, index: number, gate: ThrottleGate, isStopped: () => boolean) => Promise<void>,
): Promise<{ readonly index: number; readonly error: unknown } | undefined> {
  if (items.length === 0) return undefined;
  const workerCount = Math.min(concurrency, items.length);
  const gate = new ThrottleGate(workerCount);
  let cursor = 0;
  let stopped = false;
  let earliestFailure: { readonly index: number; readonly error: unknown } | undefined;
  const workers = Array.from({ length: workerCount }, async () => {
    while (!stopped) {
      const index = cursor++;
      if (index >= items.length) return;
      try {
        await work(items[index]!, index, gate, () => stopped);
      } catch (error) {
        stopped = true;
        gate.wakeAll();
        if (!earliestFailure || index < earliestFailure.index) {
          earliestFailure = { index, error };
        }
        return;
      }
    }
  });
  await Promise.all(workers);
  return earliestFailure;
}

interface PreparationFailure {
  readonly index: number;
  readonly stage: 'CREATE' | 'BINDING';
  readonly testId: string;
  readonly error: unknown;
}

async function createChildrenConcurrently(
  api: Api,
  selected: readonly Selection[],
  primaryGroups: ReadonlyMap<string, unknown>,
  projectId: string,
  parallel: number,
  keyFor: (test: Selection, operation: string) => string,
  children: Record<string, unknown>[],
  onFailure: (stage: 'CREATE' | 'BINDING', testId: string) => void,
) {
  const workerCount = Math.min(parallel, MAX_CREATE_CONCURRENCY, selected.length);
  const gate = new ThrottleGate(workerCount);
  const createdByIndex: (Record<string, unknown> | undefined)[] = new Array(selected.length);
  const failures: PreparationFailure[] = [];
  let cursor = 0;
  let stopped = false;
  const workers = Array.from({ length: workerCount }, async () => {
    while (!stopped) {
      const index = cursor++;
      if (index >= selected.length) return;
      const selectedTest = selected[index]!;
      let run: Record<string, unknown>;
      try {
        const result = await gate.run(() => stopped, () =>
          api.operation('/v1/runs', 'POST', { test_id: selectedTest.test_id }, undefined, keyFor(selectedTest, 'create')),
        );
        if (result.skipped) return;
        run = object(result.value);
      } catch (error) {
        stopped = true;
        gate.wakeAll();
        failures.push({ index, stage: 'CREATE', testId: selectedTest.test_id, error });
        return;
      }
      const child: Record<string, unknown> = {
        test_id: selectedTest.test_id,
        test_version: selectedTest.version,
        run_id: run.id,
        status: run.status,
        started: false,
      };
      createdByIndex[index] = child;
      const expectedRunGroup = primaryGroups.get(selectedTest.test_id);
      if (
        !/^run_[a-f0-9]{32}$/.test(String(run.id))
        || run.project_id !== projectId
        || run.test_group_id !== expectedRunGroup
        || run.test_id !== selectedTest.test_id
        || ![2, 3, 4, 5].includes(Number(run.context_schema_version))
        || !Number.isSafeInteger(run.test_version)
        || run.test_version !== selectedTest.version
        || !/^sha256:[a-f0-9]{64}$/.test(String(run.context_hash))
      ) {
        stopped = true;
        gate.wakeAll();
        failures.push({
          index,
          stage: 'BINDING',
          testId: selectedTest.test_id,
          error: new Error('Immutable Test version or scope is unavailable or changed'),
        });
        return;
      }
      child.context_hash = run.context_hash;
      child.evidence_path = `/v1/runs/${run.id}/evidence`;
    }
  });
  await Promise.all(workers);
  for (let index = 0; index < selected.length; index++) {
    const child = createdByIndex[index];
    if (child) children.push(child);
  }
  if (failures.length > 0) {
    // Never mask an unknown CREATE mutation behind a concurrent BINDING error;
    // pick the lowest selection index for deterministic reporting.
    const createFailures = failures.filter((f) => f.stage === 'CREATE');
    const pool = createFailures.length > 0 ? createFailures : failures;
    pool.sort((a, b) => a.index - b.index);
    const chosen = pool[0]!;
    onFailure(chosen.stage, chosen.testId);
    throw chosen.error;
  }
}

async function cancelReadyChildrenBeforeStart(
  api: Api,
  children: readonly Record<string, unknown>[],
  selected: readonly Selection[],
  parallel: number,
  keyFor: (test: Selection, operation: string) => string,
) {
  const selectionByTestId = new Map(selected.map((s) => [s.test_id, s]));
  const ready = children.filter(
    (child) => child.status === 'READY' && /^run_[a-f0-9]{32}$/.test(String(child.run_id)),
  );
  if (ready.length === 0) return;
  const workerCount = Math.min(parallel, MAX_CREATE_CONCURRENCY, ready.length);
  const gate = new ThrottleGate(workerCount);
  let cursor = 0;
  const workers = Array.from({ length: workerCount }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= ready.length) return;
      const child = ready[index]!;
      const selectedTest = selectionByTestId.get(String(child.test_id));
      if (!selectedTest) continue;
      try {
        const result = await gate.run(() => false, () =>
          api.operation(`/v1/runs/${child.run_id}/cancel`, 'POST', {}, undefined, keyFor(selectedTest, 'cancel')),
        );
        if (result.skipped) continue;
        const cancelled = object(result.value);
        child.status = cancelled.status;
        child.cleanup = cancelled.status === 'CANCELLED' ? 'CANCELLED_BEFORE_START' : 'REQUIRES_RECONCILIATION';
      } catch {
        child.cleanup = 'CANCELLATION_OUTCOME_UNKNOWN';
      }
    }
  });
  await Promise.all(workers);
}

async function startChildrenConcurrently(
  api: Api,
  children: Record<string, unknown>[],
  selected: Selection[],
  parallel: number,
  keyFor: (test: Selection, operation: string) => string,
  onStartAttempt: (testId: string) => void,
) {
  let cursor = 0;
  let stopped = false;
  let earliestError: { readonly index: number; readonly error: unknown; readonly testId: string } | undefined;
  const workerCount = Math.min(parallel, children.length);
  const gate = new ThrottleGate(workerCount);
  const workers = Array.from({ length: workerCount }, async () => {
    while (!stopped) {
      const index = cursor++;
      if (index >= children.length) return;
      const child = children[index]!;
      const selectedTest = selected[index]!;
      if (child.status !== 'READY') {
        child.reused = true;
        continue;
      }
      onStartAttempt(selectedTest.test_id);
      try {
        const result = await gate.run(() => stopped, () =>
          api.operation(`/v1/runs/${child.run_id}/start`, 'POST', {}, undefined, keyFor(selectedTest, 'start')),
        );
        if (result.skipped) return;
        const started = object(result.value);
        child.status = started.status;
        child.started = true;
      } catch (error) {
        stopped = true;
        gate.wakeAll();
        if (!earliestError || index < earliestError.index) {
          earliestError = { index, error, testId: selectedTest.test_id };
        }
        return;
      }
    }
  });
  await Promise.all(workers);
  if (earliestError) {
    onStartAttempt(earliestError.testId);
    throw earliestError.error;
  }
}

export async function runGroup(api: Api, input: GroupRunInput) {
  const parallel = input.parallel ?? 1;
  if (!/^prj_[a-f0-9]{32}$/.test(input.project_id) || !/^tgr_[a-f0-9]{32}$/.test(input.group_id)
    || !/^[A-Za-z0-9_.:-]{8,128}$/.test(input.request_key) || !Array.isArray(input.selection)
    || input.selection.length < 1 || input.selection.length > 20 || input.selection.some(s => !s || !/^tst_[a-f0-9]{32}$/.test(s.test_id) || !Number.isSafeInteger(s.version) || s.version < 1)
    || new Set(input.selection.map(s => s.test_id)).size !== input.selection.length
    || !Number.isSafeInteger(parallel) || parallel < 1 || parallel > 20) throw new Error('Group Run requires Project, Group, a stable request key and 1–20 unique Test IDs with versions');
  const selected = [...input.selection].sort((a,b) => a.test_id.localeCompare(b.test_id));
  const children: Record<string, unknown>[] = [];
  const key = (test: Selection, operation: string) => `group-${createHash('sha256').update(JSON.stringify([input.project_id,input.group_id,input.request_key,test.test_id,operation])).digest('hex')}`;
  let stage = 'PREFLIGHT';
  let activeTest: string | null = null;
  try {
    const groupGate = new ThrottleGate(1);
    const groupRes = await groupGate.run(() => false, () => api.operation(`/v1/test-groups/${input.group_id}`));
    const group = object(object(groupRes.skipped ? undefined : groupRes.value).test_group);
    if (group.id !== input.group_id || group.project_id !== input.project_id) throw new Error('Group scope changed');
    const primaryGroups = new Map<string, unknown>();
    const preflightFailure = await runPreflightConcurrently(selected, parallel, async (selectedTest, _index, gate, isStopped) => {
      const result = await gate.run(isStopped, () => api.operation(`/v1/tests/${selectedTest.test_id}`));
      if (result.skipped) return;
      const test = object(object(result.value).test);
      const inGroup = test.group_id === input.group_id
        || (Array.isArray(test.group_ids) && test.group_ids.includes(input.group_id));
      if (test.id !== selectedTest.test_id || test.project_id !== input.project_id || !inGroup || test.enabled !== true || test.version !== selectedTest.version) {
        throw new Error('Selected Test changed or is disabled');
      }
      primaryGroups.set(selectedTest.test_id, test.group_id ?? null);
    });
    if (preflightFailure) {
      activeTest = selected[preflightFailure.index]!.test_id;
      throw preflightFailure.error;
    }
    await createChildrenConcurrently(api, selected, primaryGroups, input.project_id, parallel, key, children, (failedStage, testId) => {
      stage = failedStage;
      activeTest = testId;
    });
    await startChildrenConcurrently(api, children, selected, parallel, key, (testId) => {
      stage = 'START';
      activeTest = testId;
    });
    return {status:'DISPATCHED',project_id:input.project_id,group_id:input.group_id,request_key:input.request_key,selection:selected,children,atomic:false,...(input.parallel!==undefined?{parallel}:{})};
  } catch {
    // Before any start, release only known READY children from this request.
    // Never cancel a child after a possibly successful start or an unknown create.
    if (stage === 'CREATE' || stage === 'BINDING') {
      await cancelReadyChildrenBeforeStart(api, children, selected, parallel, key);
    }
    // An uncertain mutation is never retried. Keep all known IDs so the caller can reconcile.
    return {status:'INCOMPLETE',project_id:input.project_id,group_id:input.group_id,request_key:input.request_key,selection:selected,children,atomic:false,
      stopped_at:{stage,test_id:activeTest},code:stage==='PREFLIGHT'?'SELECTION_NOT_VERIFIED':stage==='BINDING'?'IMMUTABLE_SELECTION_NOT_VERIFIED':'MUTATION_OUTCOME_REQUIRES_RECONCILIATION',
      remediation:'Inspect known Run IDs and resolve the stopped operation before retrying with the same selection and request key. Known READY children are cancelled before dispatch on preparation failure. Inspect cleanup outcomes and explicitly cancel any remaining unused READY Runs.'};
  }
}

export async function runProject(api: Api, input: ProjectRunInput) {
  const groupIds = input.group_ids ? [...input.group_ids].sort() : [];
  const parallel = input.parallel ?? Math.min(Array.isArray(input.selection) ? Math.max(1, input.selection.length) : 1, 25);
  if (!/^prj_[a-f0-9]{32}$/.test(input.project_id)
    || (input.group_ids !== undefined && (groupIds.length < 1 || groupIds.length > 25 || groupIds.some(g => !/^tgr_[a-f0-9]{32}$/.test(g)) || new Set(groupIds).size !== groupIds.length))
    || !/^[A-Za-z0-9_.:-]{8,128}$/.test(input.request_key)
    || !Array.isArray(input.selection) || input.selection.length < 1 || input.selection.length > 50
    || input.selection.some(s => !s || !/^tst_[a-f0-9]{32}$/.test(s.test_id) || !Number.isSafeInteger(s.version) || s.version < 1)
    || new Set(input.selection.map(s => s.test_id)).size !== input.selection.length
    || !Number.isSafeInteger(parallel) || parallel < 1 || parallel > 50) {
    throw new Error('Project Run requires Project, a stable request key, parallel 1–50 and 1–50 unique Test IDs with versions');
  }
  const selected = [...input.selection].sort((a, b) => a.test_id.localeCompare(b.test_id));
  const children: Record<string, unknown>[] = [];
  const key = (test: Selection, operation: string) => `project-${createHash('sha256').update(JSON.stringify([input.project_id, groupIds, input.request_key, test.test_id, operation])).digest('hex')}`;
  let stage = 'PREFLIGHT';
  let activeTest: string | null = null;
  try {
    const groupPreflightFailure = await runPreflightConcurrently(groupIds, parallel, async (groupId, _index, gate, isStopped) => {
      const result = await gate.run(isStopped, () => api.operation(`/v1/test-groups/${groupId}`));
      if (result.skipped) return;
      const group = object(object(result.value).test_group);
      if (group.id !== groupId || group.project_id !== input.project_id) throw new Error('Group scope changed');
    });
    if (groupPreflightFailure) {
      throw groupPreflightFailure.error;
    }
    const groupSet = groupIds.length > 0 ? new Set(groupIds) : null;
    const primaryGroups = new Map<string, unknown>();
    const preflightFailure = await runPreflightConcurrently(selected, parallel, async (selectedTest, _index, gate, isStopped) => {
      const result = await gate.run(isStopped, () => api.operation(`/v1/tests/${selectedTest.test_id}`));
      if (result.skipped) return;
      const test = object(object(result.value).test);
      const inGroups = !groupSet
        || (typeof test.group_id === 'string' && groupSet.has(test.group_id))
        || (Array.isArray(test.group_ids) && test.group_ids.some((gid) => typeof gid === 'string' && groupSet.has(gid)));
      if (test.id !== selectedTest.test_id || test.project_id !== input.project_id || !inGroups || test.enabled !== true || test.version !== selectedTest.version) {
        throw new Error('Selected Test changed or is disabled');
      }
      primaryGroups.set(selectedTest.test_id, test.group_id ?? null);
    });
    if (preflightFailure) {
      activeTest = selected[preflightFailure.index]!.test_id;
      throw preflightFailure.error;
    }
    await createChildrenConcurrently(api, selected, primaryGroups, input.project_id, parallel, key, children, (failedStage, testId) => {
      stage = failedStage;
      activeTest = testId;
    });
    await startChildrenConcurrently(api, children, selected, parallel, key, (testId) => {
      stage = 'START';
      activeTest = testId;
    });
    return {
      status: 'DISPATCHED',
      project_id: input.project_id,
      ...(groupIds.length > 0 ? { group_ids: groupIds } : {}),
      parallel,
      request_key: input.request_key,
      selection: selected,
      children,
      atomic: false,
    };
  } catch {
    if (stage === 'CREATE' || stage === 'BINDING') {
      await cancelReadyChildrenBeforeStart(api, children, selected, parallel, key);
    }
    return {
      status: 'INCOMPLETE',
      project_id: input.project_id,
      ...(groupIds.length > 0 ? { group_ids: groupIds } : {}),
      parallel,
      request_key: input.request_key,
      selection: selected,
      children,
      atomic: false,
      stopped_at: { stage, test_id: activeTest },
      code: stage === 'PREFLIGHT' ? 'SELECTION_NOT_VERIFIED' : stage === 'BINDING' ? 'IMMUTABLE_SELECTION_NOT_VERIFIED' : 'MUTATION_OUTCOME_REQUIRES_RECONCILIATION',
      remediation: 'Inspect known Run IDs and resolve the stopped operation before retrying with the same selection and request key. Known READY children are cancelled before dispatch on preparation failure. Inspect cleanup outcomes and explicitly cancel any remaining unused READY Runs.',
    };
  }
}
