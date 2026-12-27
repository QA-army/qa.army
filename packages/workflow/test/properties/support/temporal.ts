// Runs the real workflow functions in this process on a clock of their own. Import it before any workflow module.
import { registerHooks } from 'node:module';
import type { FakeRuntime } from './fake-temporal-workflow.ts';

const fake = new URL('./fake-temporal-workflow.ts', import.meta.url).href;
registerHooks({
  resolve: (specifier, context, next) =>
    specifier === '@temporalio/workflow' && context.parentURL !== fake ? { url: fake, shortCircuit: true } : next(specifier, context),
});

export type Activities = Record<string, (...args: never[]) => unknown>;

/** `after` puts something off until the workflow's clock has moved on by that much. */
export interface World {
  activities: Activities;
  child?: (type: string, options: { workflowId: string; args: unknown[] }) => unknown;
}

export class Clock {
  now = 1_000_000;
  #timers: { at: number; fire: () => void }[] = [];
  after = (ms: number): Promise<void> => new Promise((fire) => this.#timers.push({ at: this.now + ms, fire }));

  /** Runs `work` to its end. The clock moves only when nothing else is left to do. */
  async run<T>(work: () => Promise<T>, world: World): Promise<T> {
    const realNow = Date.now;
    const g = globalThis as { fakeTemporal?: FakeRuntime };
    g.fakeTemporal = {
      activity: async (name, args) => {
        const activity = world.activities[name];
        if (!activity) throw new Error(`No activity ${name} in this test`);
        return activity(...(args as never[]));
      },
      child: async (type, options) => world.child?.(type, options),
      sleep: this.after,
    };
    Date.now = () => this.now;
    try {
      let over = false;
      const result = work().finally(() => (over = true));
      result.catch(() => {});
      for (;;) {
        await new Promise((resolve) => setImmediate(resolve));
        if (over) return await result;
        this.#timers.sort((a, b) => a.at - b.at);
        const next = this.#timers.shift();
        if (!next) throw new Error('The workflow waits for something that never comes');
        this.now = Math.max(this.now, next.at);
        next.fire();
      }
    } finally {
      Date.now = realNow;
      delete g.fakeTemporal;
    }
  }
}
