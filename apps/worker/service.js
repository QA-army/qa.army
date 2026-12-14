// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { Client, Connection, WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import { bundleWorkflowCode, NativeConnection, Worker } from "@temporalio/worker";
import { getAdapterTaskQueue } from "@qa-army/runner";
import { ADAPTER_TASK_QUEUES, DEVICE_QUEUE, MACOS_DESKTOP_QUEUE, RUNS_QUEUE, taskQueueForAdapter } from "@qa-army/workflow";
import { makeActivities } from "./activities.js";

const require = createRequire(import.meta.url);

export { ADAPTER_TASK_QUEUES, DEVICE_QUEUE, RUNS_QUEUE, getAdapterTaskQueue, taskQueueForAdapter };

/**
 * Builds Temporal client/worker connection options for local plaintext or Temporal Cloud TLS + API key.
 * Enables `tls: true` (plus `apiKey` when non-empty) when `TEMPORAL_TLS === "true"`, `TEMPORAL_API_KEY`
 * is set, or `address` targets `*.tmprl.cloud:7233`.
 */
export function buildTemporalConnectOptions({
  address = process.env.TEMPORAL_ADDRESS ?? "temporal:7233",
  tls = process.env.TEMPORAL_TLS,
  apiKey = process.env.TEMPORAL_API_KEY,
} = {}) {
  const trimmedAddress = typeof address === "string" ? address.trim() : "";
  if (!trimmedAddress) throw new Error("TEMPORAL_ADDRESS is required.");
  const trimmedApiKey = typeof apiKey === "string" ? apiKey.trim() : "";
  const useTls = tls === true || tls === "true" || trimmedApiKey.length > 0 || trimmedAddress.endsWith(".tmprl.cloud:7233");
  const connectOpts = { address: trimmedAddress };
  if (useTls) {
    connectOpts.tls = true;
    if (trimmedApiKey.length > 0) connectOpts.apiKey = trimmedApiKey;
  }
  return connectOpts;
}

/**
 * Expands primary worker task queues (`qa-army-runs` or `qa-army-soldier`) into the canonical set
 * of workflow/activity queues sharing one workflow bundle.
 */
export function expandWorkerQueues(taskQueue) {
  if (taskQueue === "qa-army-runs" || taskQueue === "qa-army-soldier") {
    return [
      ...new Set([
        taskQueue,
        RUNS_QUEUE,
        DEVICE_QUEUE,
        ADAPTER_TASK_QUEUES.e2e.web,
        ADAPTER_TASK_QUEUES.e2e.mobile,
        ADAPTER_TASK_QUEUES.midscene.web,
      ]),
    ];
  }
  if (taskQueue === "qa-army-macos") {
    return [
      ...new Set([
        taskQueue,
        MACOS_DESKTOP_QUEUE,
        ADAPTER_TASK_QUEUES.e2e.desktop,
        ADAPTER_TASK_QUEUES.midscene.desktop,
        ADAPTER_TASK_QUEUES.hermes.desktop,
        ADAPTER_TASK_QUEUES.hermes.macos,
      ]),
    ];
  }
  return [taskQueue];
}

// The SQL outbox commits with admission. A crash between Temporal's start and
// SQL acknowledgement redelivers the same ID, including after workflow closure.
export async function dispatchPending(store, client, taskQueue) {
  const { rows } = await store.query(
    "SELECT d.run_id,r.attempt_id,r.snapshot->'admission'->'engine'->'adapter'->>'name' AS adapter_name," +
    "r.snapshot->'admission'->'engine'->'adapter'->>'target' AS adapter_target " +
    "FROM qa_dispatch d JOIN qa_runs r ON r.run_id=d.run_id " +
    "WHERE d.dispatched=false ORDER BY d.run_id LIMIT 16");
  const expandRouting = taskQueue === "qa-army-runs" || taskQueue === "qa-army-soldier";
  for (const row of rows) {
    const ref = { runId: row.run_id, attemptId: row.attempt_id };
    const targetQueue = expandRouting && row.adapter_name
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

export function isDrainRequested(stateDir = process.env.QA_ARMY_MACOS_STATE_DIR) {
  if (!stateDir) return false;
  return existsSync(join(stateDir, "drain.requested"));
}

export async function runWorker({
  store,
  address = process.env.TEMPORAL_ADDRESS ?? "temporal:7233",
  namespace = process.env.TEMPORAL_NAMESPACE ?? "default",
  taskQueue = process.env.TEMPORAL_TASK_QUEUE ?? "qa-army-runs",
  tls = process.env.TEMPORAL_TLS,
  apiKey = process.env.TEMPORAL_API_KEY,
  signal,
  runner,
  localModel,
  dispatchInterval = 500,
  stateDir = process.env.QA_ARMY_MACOS_STATE_DIR,
  shutdownGraceTime = process.env.QA_ARMY_SHUTDOWN_GRACE_TIME ?? "300 seconds",
}) {
  const connectOpts = buildTemporalConnectOptions({ address, tls, apiKey });
  const native = await NativeConnection.connect(connectOpts);
  let connection;
  try {
    connection = await Connection.connect(connectOpts);
    const client = new Client({ connection, namespace });
    const workflowsPath = fileURLToPath(new URL("./workflows.js", import.meta.url));
    const activities = makeActivities(store, { runner, localModel, stateDir });
    const queues = expandWorkerQueues(taskQueue);
    const workflowBundle = queues.length > 1
      ? await bundleWorkflowCode({
          workflowsPath,
          webpackConfigHook: (config) => {
            config.resolve = {
              ...(config.resolve ?? {}),
              alias: {
                ...(config.resolve?.alias ?? {}),
                "@temporalio/workflow$": require.resolve("@temporalio/workflow"),
              },
            };
            return config;
          },
        })
      : undefined;
    const workers = await Promise.all(queues.map((queue) => Worker.create({
      connection: native, namespace, taskQueue: queue,
      ...(workflowBundle ? { workflowBundle } : { workflowsPath }),
      activities,
      maxConcurrentActivityTaskExecutions: 1,
      shutdownGraceTime,
    })));
    const stop = new AbortController();
    const shutdown = () => {
      for (const worker of workers) {
        if (worker.getState() === "RUNNING") worker.shutdown();
      }
    };
    const work = Promise.all(workers.map((worker) => worker.run()));
    signal?.addEventListener("abort", shutdown, { once: true });
    if (signal?.aborted || isDrainRequested(stateDir)) shutdown();
    const dispatch = (async () => {
      while (!stop.signal.aborted && !signal?.aborted) {
        if (isDrainRequested(stateDir)) {
          shutdown();
          break;
        }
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
