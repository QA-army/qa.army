// SPDX-License-Identifier: MIT
// verify-pr-check-admission-wait.mjs: the real prCheckWorkflow with a child that only holds its Run slot
// for a while, so the journey needs no browser and no model.
import { proxyActivities } from '@temporalio/workflow';
import type { TestRunInput } from '../../src/temporal/shared.ts';

export { prCheckWorkflow } from '../../src/temporal/pr-check.ts';

const { holdSlot } = proxyActivities<{ holdSlot(runId: string): Promise<void> }>({ startToCloseTimeout: '2 minutes', heartbeatTimeout: '5 seconds', retry: { maximumAttempts: 1 } });

export async function testRunWorkflow(input: TestRunInput): Promise<void> {
  await holdSlot(input.job.runId);
}
