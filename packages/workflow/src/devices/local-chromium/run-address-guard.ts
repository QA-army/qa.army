// SPDX-License-Identifier: MIT
// What a hosted Run's local browser may connect to: addresses on the public internet, and nothing else. A hosted
// worker sits inside a private network that a Test must never look into. A self-hosted worker has no guard, so its
// Tests keep reaching localhost and the network they run on.
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { startEgressGuard } from '@qa-army/runner/egress-guard';
import type { BrowserContext } from '@qa-army/runner/midscene';
import { EngineError, type Engine, type EngineContext, type EngineResult, type RunJob } from '../../runs/engine.ts';
import type { StepAttemptInput, StepAttemptSummary, StepRunEventV2, StepRunnerContext, StepRunnerPort } from '../../runs/session-handle.ts';
import { type PageRequests, type UnreachedHost, watchPageRequests } from './page-requests.ts';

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

const loopback = new BlockList();
loopback.addSubnet('127.0.0.0', 8, 'ipv4');
loopback.addAddress('::1', 'ipv6');
loopback.addSubnet('::ffff:127.0.0.0', 104, 'ipv6');
// The unspecified address: a connection to it reaches the same machine.
loopback.addAddress('0.0.0.0', 'ipv4');
loopback.addAddress('::', 'ipv6');
loopback.addAddress('::ffff:0.0.0.0', 'ipv6');
const isLoopback = (address: string) => loopback.check(address, isIP(address) === 6 ? 'ipv6' : 'ipv4');

/** Why a step was stopped: its page itself was sent to these refused hosts. */
class PageRefused extends Error {
  readonly hosts: string[];
  constructor(hosts: string[]) {
    super('The page is not on the public internet');
    this.hosts = hosts;
  }
}

/** The guard of one Run's browser. */
export interface RunAddressGuard {
  /** The proxy the browser must be launched with. */
  readonly proxyServer: string;
  /** Refused hosts that can explain why the page does not work, out of those it could not reach. All of them when that is not known. */
  explains(unreached?: readonly UnreachedHost[]): string[];
  /** The same for the page that a watched browser shows now. */
  refusedNow(): string[];
  watch(context: BrowserContext): void;
  /** Starts a step. The signal aborts with `PageRefused` when a page itself, and not something on it, is sent to a refused host. */
  nextStep(): AbortSignal;
  close(): Promise<void>;
}

export type AllowAddress = (address: string) => boolean;

// Not guarded: requests that Playwright's own request API makes. They leave from this process and not from the browser,
// also when Playwright is connected over CDP, so they never pass this proxy.
export async function startRunAddressGuard(runId: string, allowAddress: AllowAddress): Promise<RunAddressGuard> {
  /** Refused hosts, and whether they are the visitor's own machine. */
  const refused = new Map<string, { loopback: boolean }>();
  let requests: PageRequests | undefined;
  let step = new AbortController();
  const proxy = await startEgressGuard({
    allowAddress,
    onRefused: (host, addresses) => {
      if (!refused.has(host)) console.log(JSON.stringify({ event: 'run_address_refused', runId, host }));
      refused.set(host, { loopback: addresses.every(isLoopback) });
    },
  });
  // Something on a page that calls the visitor's own machine fails for every visitor, so it excuses nothing.
  const counts = ({ host, page }: UnreachedHost) => refused.has(host) && (page || !refused.get(host)!.loopback);
  const explains = (unreached?: readonly UnreachedHost[]) => (unreached ? [...new Set(unreached.filter(counts).map(({ host }) => host))] : [...refused.keys()]);
  return {
    proxyServer: proxy.url,
    explains,
    refusedNow: () => explains(requests?.current() ?? []),
    watch(context) {
      const watched = watchPageRequests(context, () => {
        const hosts = explains(watched.current().filter((one) => one.page));
        if (hosts.length > 0) step.abort(new PageRefused(hosts));
      });
      requests = watched;
    },
    nextStep() {
      requests?.nextStep();
      step = new AbortController();
      return step.signal;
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
  const pageRefused = guard.nextStep();
  let hosts: string[] = [];
  /** Decided once, when the step ends, before anything else can move its page. */
  const stopped = (status: string | null) => {
    if (hosts.length > 0) return true;
    if (pageRefused.aborted) hosts = (pageRefused.reason as PageRefused).hosts;
    else if (status !== 'PASSED' && status !== 'SKIPPED') hosts = guard.refusedNow();
    return hosts.length > 0;
  };
  const facts = () => ({ status: 'BLOCKED' as const, failureCode: 'POLICY_DENIED' as const, reason: refusedReason(hosts) });
  let completed = false;
  const onEvent = async (event: StepRunEventV2) => {
    if (event.kind !== 'step.state' || event.phase !== 'COMPLETED') return context.onEvent?.(event);
    completed = true;
    if (!stopped(event.outcome)) return context.onEvent?.(event);
    const { status, failureCode, reason } = facts();
    return context.onEvent?.({ ...event, outcome: status, safePayload: { ...event.safePayload, failure_code: failureCode, reason } });
  };
  const signal = context.signal ? AbortSignal.any([context.signal, pageRefused]) : pageRefused;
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

interface OpenRun {
  readonly guard: RunAddressGuard;
  readonly dir: string;
  readonly env: Readonly<Record<string, string>>;
}

/** The guards of Runs whose engine starts its own browser, by Run. */
export class RunAddressGuards {
  readonly #allowAddress: AllowAddress;
  readonly #open = new Map<string, Promise<OpenRun>>();

  constructor(allowAddress: AllowAddress) {
    this.#allowAddress = allowAddress;
  }

  async #start(runId: string): Promise<OpenRun> {
    const dir = await mkdtemp(join(tmpdir(), 'qa-guard-'));
    const guard = await startRunAddressGuard(runId, this.#allowAddress);
    return { guard, dir, env: { QAARMY_PROXY_SERVER: guard.proxyServer, QAARMY_UNREACHED_FILE: join(dir, 'unreached.json') } };
  }

  /** What this Run's browser needs: its proxy, and the file where it notes what its page could not reach. */
  async env(runId: string): Promise<Readonly<Record<string, string>>> {
    let run = this.#open.get(runId);
    if (!run) this.#open.set(runId, (run = this.#start(runId)));
    return (await run).env;
  }

  /** Closes the Run's guard and returns the refused hosts that its last page needed. */
  async close(runId: string): Promise<string[]> {
    const run = await this.#open.get(runId);
    this.#open.delete(runId);
    if (!run) return [];
    const unreached = await readFile(run.env.QAARMY_UNREACHED_FILE!, 'utf8').then((note) => JSON.parse(note) as UnreachedHost[]).catch(() => undefined);
    await run.guard.close();
    await rm(run.dir, { recursive: true, force: true });
    return run.guard.explains(unreached);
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
        if (context.signal.aborted || refused.length === 0) throw error;
        throw new EngineError('ADDRESS_NOT_PUBLIC', refusedReason(refused), { stage: 'execute' });
      }
      const refused = await this.close(job.runId);
      if (refused.length === 0 || result.output.result === 'PASS') {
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
