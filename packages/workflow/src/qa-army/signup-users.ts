// SPDX-License-Identifier: MIT
// A new user for each Run that signs up: a fresh address and a made-up password, held in this worker's memory. Runs
// without sign-up steps go to the Test Account pool, as before. Workflow history has only the reference.
import { randomBytes } from 'node:crypto';
import type { PrCheckUserPool } from '../pr-check-worker-factory.ts';
import type { RunJob } from '../runs/engine.ts';
import { EngineError } from '../runs/engine.ts';
import type { TestUser } from '../runs/e2e/device-engine.ts';
import { signupInbox, type SignupMailbox } from '../runs/signup-mail.ts';

const REF_PREFIX = 'qaarmy-signup:';
const SIGN_UP_STEPS = new Set(['signup', 'verify_otp', 'verify_link']);

/**
 * True when the Run makes its own account. One that already has an inbox keeps it, and one that signs in first needs
 * the saved Test Account: its code goes to that account's own address, which no mailbox here can read.
 */
export function makesItsOwnUser(job: RunJob): boolean {
  if (job.platform !== 'web' || job.e2e || job.disposableInbox) return false;
  const first = [...(job.setup ?? []), ...(job.steps ?? [])].find((step) => !step.disabled && (step.type === 'login' || SIGN_UP_STEPS.has(step.type)));
  return first !== undefined && first.type !== 'login';
}

/** Long enough, with every kind of character a sign-up form may ask for. */
const newPassword = (): string => `Qa7!${randomBytes(12).toString('base64url')}`;

export function withSignupUsers(pool: PrCheckUserPool | null, mailbox: SignupMailbox): PrCheckUserPool {
  const newUsers = new Map<string, TestUser>();
  const runOf = (ref: string): string | null => (ref.startsWith(REF_PREFIX) ? ref.slice(REF_PREFIX.length) : null);
  const close = async (runId: string): Promise<void> => {
    newUsers.delete(runId);
    await mailbox.close({ runId }).catch(() => {});
  };
  return {
    async lease(runId, job) {
      if (!makesItsOwnUser(job)) return pool ? await pool.lease(runId, job) : null;
      if (job.runner === 'midscene' || job.runner === 'hermes') {
        throw new EngineError('STEP_UNSUPPORTED', 'Sign-up with a test inbox runs on the e2e runner. Choose it for this Test and run it again.', { stage: 'dispatch' });
      }
      // The address is made when an attempt opens its browser, by the worker that runs it.
      return `${REF_PREFIX}${runId}`;
    },
    /** A second attempt never reuses an address: the site may already have an account for it. */
    async startAttempt(ref) {
      const runId = runOf(ref);
      if (!runId) return await pool?.credentials(ref);
      if (newUsers.has(runId)) await close(runId);
      const box = await mailbox.open({ runId }).catch((error: unknown) => {
        if (error instanceof EngineError) throw error;
        throw new EngineError('SIGNUP_INBOX_UNAVAILABLE', 'No test inbox could be opened for this sign-up, so the Run did not start. This says nothing about the site.', { stage: 'setup', retryable: true });
      });
      const user: TestUser = { email: box.address, password: newPassword(), inbox: signupInbox(mailbox, runId, box) };
      newUsers.set(runId, user);
      return user;
    },
    async release(runId) {
      await close(runId);
      await pool?.release(runId);
    },
    renew: (runId, ref) => (ref && runOf(ref) ? true : (pool?.renew?.(runId, ref) ?? true)),
    account: (ref) => (runOf(ref) ? undefined : pool?.account?.(ref)),
    credentials: (ref) => {
      const runId = runOf(ref);
      return runId ? newUsers.get(runId) : pool?.credentials(ref);
    },
    describe: () => `${pool?.describe?.() ?? 'no Test Accounts'}; new users for sign-up`,
  };
}
