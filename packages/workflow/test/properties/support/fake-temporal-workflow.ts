// Stands in for @temporalio/workflow (temporal.ts puts it there), so workflow code runs without a server.
export * from '@temporalio/workflow';

export interface FakeRuntime {
  activity(name: string, args: unknown[], options: Record<string, unknown>): Promise<unknown>;
  child(type: string, options: { workflowId: string; args: unknown[] }): Promise<unknown>;
  sleep(ms: number): Promise<void>;
}

const runtime = () => (globalThis as { fakeTemporal?: FakeRuntime }).fakeTemporal!;

export const proxyActivities = (options: Record<string, unknown>) =>
  new Proxy({}, { get: (_, name) => (...args: unknown[]) => runtime().activity(String(name), args, options) });
export const sleep = (ms: number) => runtime().sleep(ms);
export const startChild = async (type: string, options: { workflowId: string; args: unknown[] }) => {
  const result = runtime().child(type, options);
  result.catch(() => {});
  return { workflowId: options.workflowId, result: () => result };
};
export const patched = () => true;
export const setHandler = () => {};
export const workflowInfo = () => ({ workflowId: 'wf', runId: 'run' });
export const getExternalWorkflowHandle = () => ({ signal: async () => {} });
export const log = { info() {}, warn() {}, error() {}, debug() {} };
export class CancellationScope {
  consideredCancelled = false;
  static current() { return new CancellationScope(); }
  static nonCancellable<T>(fn: () => Promise<T>) { return fn(); }
  run<T>(fn: () => Promise<T>) { return fn(); }
  cancel() { this.consideredCancelled = true; }
}
