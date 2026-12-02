// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Client, Connection, WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import { bundleWorkflowCode, NativeConnection, Worker } from "@temporalio/worker";
import { getAdapterTaskQueue } from "@qa-army/runner";
import { ADAPTER_TASK_QUEUES, taskQueueForAdapter } from "@qa-army/workflow";
import { makeActivities } from "./activities.js";

export { ADAPTER_TASK_QUEUES, getAdapterTaskQueue, taskQueueForAdapter };

// The SQL outbox commits with admission. A crash between Temporal's start and
// SQL acknowledgement redelivers the same ID, including after workflow closure.
export async function dispatchPending(store, client, taskQueue) {
  const { rows } = await store.query(
    "SELECT d.run_id,r.attempt_id,r.snapshot->'admission'->'engine'->'adapter'->>'name' AS adapter_name," +
    "r.snapshot->'admission'->'engine'->'adapter'->>'target' AS adapter_target " +
    "FROM qa_dispatch d JOIN qa_runs r ON r.run_id=d.run_id " +
    "WHERE d.dispatched=false ORDER BY d.run_id LIMIT 16");
  for (const row of rows) {
    const ref = { runId: row.run_id, attemptId: row.attempt_id };
    const targetQueue = taskQueue === "qa-army-runs" && row.adapter_name
      ? taskQueueForAdapter(row.adapter_name, row.adapter_target ?? "web")
      : taskQueue;
    try {
      await client.workflow.start("testRunWorkflow", {
        taskQueue: targetQueue, workflowId: "qa-army/" + ref.runId + "/" + ref.attemptId,
        workflowIdReusePolicy: "REJECT_DUPLICATE", args: [ref],
      });
    } catch (error) {
      if (!(error instanceof WorkflowExecutionAlreadyStartedError)) throw error;
    }
    await store.query("UPDATE qa_dispatch SET dispatched=true WHERE run_id=$1", [ref.runId]);
  }
  return rows.length;
}

export async function runWorker({ store, address, namespace = "default", taskQueue = "qa-army-runs",
  signal, runner, localModel, dispatchInterval = 500 }) {
  const native = await NativeConnection.connect({ address });
  let connection;
  try {
    connection = await Connection.connect({ address });
    const client = new Client({ connection, namespace });
    const workflowsPath = fileURLToPath(new URL("./workflows.js", import.meta.url));
    const activities = makeActivities(store, { runner, localModel });
    const queues = taskQueue === "qa-army-runs"
      ? [...new Set([taskQueue, ADAPTER_TASK_QUEUES.e2e.web, ADAPTER_TASK_QUEUES.midscene.web])]
      : [taskQueue];
    const workflowBundle = queues.length > 1 ? await bundleWorkflowCode({ workflowsPath }) : undefined;
    const workers = await Promise.all(queues.map((queue) => Worker.create({
      connection: native, namespace, taskQueue: queue,
      ...(workflowBundle ? { workflowBundle } : { workflowsPath }),
      activities,
      maxConcurrentActivityTaskExecutions: 1,
      shutdownGraceTime: "10 seconds",
    })));
    const stop = new AbortController();
    const shutdown = () => {
      for (const worker of workers) {
        if (worker.getState() === "RUNNING") worker.shutdown();
      }
    };
    const work = Promise.all(workers.map((worker) => worker.run()));
    signal?.addEventListener("abort", shutdown, { once: true });
    if (signal?.aborted) shutdown();
    const dispatch = (async () => {
      while (!stop.signal.aborted && !signal?.aborted) {
        try {
          await dispatchPending(store, client, taskQueue);
        } catch {
          console.error("QA.army dispatch temporarily unavailable. Pending admissions will be retried.");
        }
        try { await delay(dispatchInterval, undefined, { signal: stop.signal }); }
        catch (error) { if (!stop.signal.aborted) throw error; }
      }
    })();
    try { await work; }
    finally {
      stop.abort();
      signal?.removeEventListener("abort", shutdown);
      await dispatch;
    }
  } finally {
    await connection?.close();
    await native.close();
  }
}
