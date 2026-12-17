// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { CancellationScope, proxyActivities } from "@temporalio/workflow";

// Workflow history carries only the opaque Run and attempt IDs. A timed-out
// browser activity may already have affected the target. Never re-execute it.
const execution = proxyActivities({
  startToCloseTimeout: "30 minutes",
  heartbeatTimeout: "20 seconds",
  retry: { maximumAttempts: 1 },
});
const recovery = proxyActivities({
  startToCloseTimeout: "20 seconds",
  retry: { initialInterval: "1 second", maximumInterval: "30 seconds" },
});

export async function qaRun(ref) {
  try {
    await execution.executeAttempt(ref);
  } catch {
    // The database can contain a committed outcome even when Temporal has no
    // acknowledgement from the activity worker.
  }
  await CancellationScope.nonCancellable(() => recovery.finalizeAttempt(ref));
}

// Keep the original export so an upgraded worker can replay a qaRun history.
export { qaRun as testRunWorkflow };
export {
  OdrSessionSweepWorkflow,
  odrSessionSweepWorkflow,
  PrCheckSelectionWorkflow,
  StepCombinationWorkflow,
  IntentScreengraphSynthesisWorkflow,
} from "@qa-army/workflow/workflows";
