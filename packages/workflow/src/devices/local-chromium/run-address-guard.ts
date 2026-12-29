// SPDX-License-Identifier: MIT
// What a hosted Run's local browser may connect to: addresses on the public internet, and nothing else. A hosted
// worker sits inside a private network that a Test must never look into. A self-hosted worker has no guard, so its
// Tests keep reaching localhost and the network they run on.
import { BlockList, isIP } from 'node:net';
import { startEgressGuard } from '@qa-army/runner/egress-guard';
import type { BrowserContext } from '@qa-army/runner/midscene';
import { EngineError, type Engine, type EngineContext, type EngineResult, type RunJob } from '../../runs/engine.ts';
import type { StepAttemptInput, StepAttemptSummary, StepRunEventV2, StepRunnerContext, StepRunnerPort } from '../../runs/session-handle.ts';

// Two lists: one BlockList matches an IPv4 address against its IPv6 subnets as well.
const notPublicV4 = new BlockList();
const notPublicV6 = new BlockList();
for (const [network, prefix] of [
  ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16], ['172.16.0.0', 12],
  ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.88.99.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4],
] as const) notPublicV4.addSubnet(network, prefix, 'ipv4');
// Public IPv6 is 2000::/3 without its special blocks. The rest holds loopback, link-local, unique local, multicast
// and the forms that wrap an IPv4 address.
for (const [network, prefix] of [
  ['::', 3], ['4000::', 2], ['8000::', 1], ['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20],
] as const) notPublicV6.addSubnet(network, prefix, 'ipv6');

/** Whether an IP address is on the public internet. */
export function isPublicAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 0 || address.includes('%')) return false;
  return family === 4 ? !notPublicV4.check(address, 'ipv4') : !notPublicV6.check(address, 'ipv6');
}

type Request = Parameters<Parameters<BrowserContext['route']>[1]>[1];

/** The guard of one Run's browser. */
export interface RunAddressGuard {
  /** The proxy the browser must be launched with. */
  readonly proxyServer: string;
  /** Hosts the browser was refused, in the order it asked. */
  readonly refused: ReadonlySet<string>;
  /** Aborts when a page itself, and not something on it, was sent to a refused host. */
  readonly pageRefused: AbortSignal;
  watch(context: BrowserContext): void;
  close(): Promise<void>;
}

export type AllowAddress = (address: string) => boolean;

export async function startRunAddressGuard(runId: string, allowAddress: AllowAddress): Promise<RunAddressGuard> {
  const refused = new Set<string>();
  const page = new AbortController();
  const proxy = await startEgressGuard({
    allowAddress,
    onRefused: (host) => {
      if (!refused.has(host)) console.log(JSON.stringify({ event: 'run_address_refused', runId, host }));
      refused.add(host);
    },
  });
  const onRequest = (request: Request) => {
    try {
      if (!request.isNavigationRequest() || request.frame().parentFrame()) return;
      if (refused.has(new URL(request.url()).hostname.replace(/^\[|\]$/g, ''))) page.abort();
    } catch {
      // A page that is already gone has nothing to stop.
    }
  };
  return {
    proxyServer: proxy.url,
    refused,
    pageRefused: page.signal,
    watch(context) {
      // An https page fails to load. An http page gets the proxy's own 403.
      context.on('requestfailed', onRequest);
      context.on('response', (response) => { if (response.status() === 403) onRequest(response.request()); });
    },
    close: () => proxy.close(),
  };
}

function refusedReason(hosts: Iterable<string>): string {
  const names = [...hosts].slice(0, 3).join(', ');
  return `This step needs ${names}, which is not on the public internet. Cloud Runs only open public addresses, so the step stopped here. This is not counted against the site.`;
}

/** Runs a step under the guard: one that a refused address stopped is blocked, with the host in its reason, and is never a failure of the site. */
export async function runGuardedStep(
  runner: StepRunnerPort,
  input: StepAttemptInput,
  context: StepRunnerContext,
  guard: RunAddressGuard,
): Promise<StepAttemptSummary> {
  const startedAt = Date.now();
  const stopped = (status: string | null) => guard.pageRefused.aborted || (guard.refused.size > 0 && status !== 'PASSED' && status !== 'SKIPPED');
  const facts = () => ({ status: 'BLOCKED' as const, failureCode: 'POLICY_DENIED' as const, reason: refusedReason(guard.refused) });
  let completed = false;
  const onEvent = async (event: StepRunEventV2) => {
    if (event.kind !== 'step.state' || event.phase !== 'COMPLETED') return context.onEvent?.(event);
    completed = true;
    if (!stopped(event.outcome)) return context.onEvent?.(event);
    const { status, failureCode, reason } = facts();
    return context.onEvent?.({ ...event, outcome: status, safePayload: { ...event.safePayload, failure_code: failureCode, reason } });
  };
  const signal = context.signal ? AbortSignal.any([context.signal, guard.pageRefused]) : guard.pageRefused;
  try {
    const summary = await runner.runStep(input, { ...context, signal, onEvent });
    return stopped(summary.status) ? { ...summary, ...facts() } : summary;
  } catch (error) {
    if (context.signal?.aborted || !stopped(null)) throw error;
    const { stepId, stepOrdinal, attempt, session } = input;
    const endOffset = Math.max(0, Date.now() - session.recordingStartEpochMs);
    const { status, failureCode, reason } = facts();
    if (!completed) {
      await context.onEvent?.({
        schemaVersion: 'run-event.v2', eventId: `${stepId}:a${attempt}:completed`, runId: session.runId, attempt,
        elapsedMs: endOffset, replayOffsetMs: endOffset, kind: 'step.state', type: 'COMPLETED', phase: 'COMPLETED', outcome: status,
        correlation: { stepId, actionId: null, assertionId: null },
        safePayload: {
          step: { position: stepOrdinal, title: input.step.title ?? `Step ${stepOrdinal}`, type: input.step.type.toUpperCase(), enabled: true },
          runner: input.runner, failure_code: failureCode, reason,
        },
      });
    }
    return {
      stepId, stepOrdinal, attempt, runner: input.runner, status, failureCode, reason,
      durationMs: Date.now() - startedAt, modelCalls: 0,
      replayStartOffsetMs: Math.max(0, startedAt - session.recordingStartEpochMs), replayEndOffsetMs: endOffset,
    };
  }
}

/** The guards of Runs whose engine starts its own browser, by Run. */
export class RunAddressGuards {
  readonly #allowAddress: AllowAddress;
  readonly #open = new Map<string, Promise<RunAddressGuard>>();

  constructor(allowAddress: AllowAddress) {
    this.#allowAddress = allowAddress;
  }

  /** The proxy for this Run's browser. */
  async proxyServer(runId: string): Promise<string> {
    let guard = this.#open.get(runId);
    if (!guard) this.#open.set(runId, (guard = startRunAddressGuard(runId, this.#allowAddress)));
    return (await guard).proxyServer;
  }

  async close(runId: string): Promise<ReadonlySet<string>> {
    const guard = await this.#open.get(runId);
    this.#open.delete(runId);
    await guard?.close();
    return guard?.refused ?? new Set();
  }

  /** The engine, with a Run that a refused address kept from passing blocked for that reason. */
  wrap(engine: Engine): Engine {
    const execute = async (job: RunJob, context: EngineContext): Promise<EngineResult> => {
      const heldSteps: Parameters<EngineContext['onStepResult']>[0][] = [];
      let result: EngineResult;
      try {
        result = await engine.execute(job, { ...context, onStepResult: async (step) => { if (step.status === 'failed') heldSteps.push(step); else await context.onStepResult(step); } });
      } catch (error) {
        const refused = await this.close(job.runId);
        if (context.signal.aborted || refused.size === 0) throw error;
        throw new EngineError('ADDRESS_NOT_PUBLIC', refusedReason(refused), { stage: 'execute' });
      }
      const refused = await this.close(job.runId);
      if (refused.size === 0 || result.output.result === 'PASS') {
        for (const step of heldSteps) await context.onStepResult(step);
        return result;
      }
      const reason = refusedReason(refused);
      const blocked = { error: reason, errorCode: 'STEP_NO_CONCLUSION' as const, summary: reason };
      const stepResults = result.stepResults.map((step) => (step.status === 'failed' ? { ...step, ...blocked } : step));
      for (const step of heldSteps) await context.onStepResult({ ...step, ...blocked });
      return {
        stepResults,
        output: {
          ...result.output, result: 'BLOCKED', description: reason, issues: [],
          blockedReason: { category: 'automation', summary: reason, errorCodes: ['STEP_NO_CONCLUSION'] },
          ...(result.output.steps ? { steps: result.output.steps.map((step) => (step.status === 'failed' ? { ...step, ...blocked } : step)) } : {}),
        },
      };
    };
    return { name: engine.name, execute };
  }
}
