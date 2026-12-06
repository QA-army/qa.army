#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
//
// Compose healthcheck for the worker container. Healthy only when:
//   1. Temporal reports a recent workflow poller AND a recent activity poller from each of
//      this container's QA_ARMY_PARALLEL_RUNS worker processes (identity "<pid>@<hostname>")
//      on the configured task queue, and
//   2. every QA_ARMY_LOOPBACK_FORWARDS listener accepts on 127.0.0.1, and each port in
//      QA_ARMY_WORKER_READY_RELAYS (default 8081, the bundled sample app) relays an HTTP
//      response end to end.
// `docker compose up --wait` therefore returns only after a Run can be executed.

import { connect } from "node:net";
import { hostname } from "node:os";
import { Connection } from "@temporalio/client";
import { parallelRuns } from "./parallel.js";

const address = process.env.TEMPORAL_ADDRESS ?? "temporal:7233";
const namespace = process.env.TEMPORAL_NAMESPACE ?? "default";
const taskQueue = process.env.TEMPORAL_TASK_QUEUE ?? "qa-army-runs";
const freshMs = 30_000;
const host = hostname();
const suffix = "@" + host;

function fail(reason) {
  console.error("worker not ready: " + reason);
  process.exit(1);
}

async function pollers(connection, queue, taskQueueType) {
  const response = await connection.workflowService.describeTaskQueue({
    namespace, taskQueue: { name: queue }, taskQueueType,
  });
  return (response.pollers ?? []).filter(p =>
    typeof p.identity === "string" && p.identity.endsWith(suffix) && recent(p.lastAccessTime));
}

function recent(time) {
  const age = Date.now() - (Number(time?.seconds ?? 0) * 1000 + Math.floor((time?.nanos ?? 0) / 1e6));
  return age >= 0 && age < freshMs;
}

async function workerHeartbeats(connection) {
  const reports = [];
  let nextPageToken;
  do {
    let page;
    try {
      page = await connection.workflowService.listWorkers({
        namespace, query: `HostName = '${host.replaceAll("'", "''")}'`, pageSize: 100, nextPageToken,
      });
    } catch (error) {
      if (error.code === 12) return []; // gRPC UNIMPLEMENTED on older self-hosted Temporal servers.
      throw error;
    }
    for (const { workerHeartbeat } of page.workersInfo ?? []) {
      if (workerHeartbeat?.hostInfo?.hostName === host &&
          workerHeartbeat.workerIdentity === `${workerHeartbeat.hostInfo.processId}@${host}`) {
        reports.push(workerHeartbeat);
      }
    }
    nextPageToken = page.nextPageToken;
  } while (nextPageToken?.length);
  return reports;
}

function tcp(port, probe) {
  return new Promise((resolve, reject) => {
    const socket = connect({ host: "127.0.0.1", port });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error("timeout on 127.0.0.1:" + port)); }, 2000);
    socket.once("error", error => { clearTimeout(timer); reject(error); });
    socket.once("connect", () => {
      if (!probe) { clearTimeout(timer); socket.end(); resolve(); return; }
      socket.write("HEAD / HTTP/1.1\r\nHost: 127.0.0.1:" + port + "\r\nConnection: close\r\n\r\n");
      socket.once("data", chunk => {
        clearTimeout(timer); socket.destroy();
        if (/^HTTP\/1\.[01] \d{3}/.test(chunk.toString("latin1"))) resolve();
        else reject(new Error("no HTTP response through 127.0.0.1:" + port));
      });
      socket.once("end", () => { clearTimeout(timer); reject(new Error("relay closed 127.0.0.1:" + port)); });
    });
  });
}

const forwards = (process.env.QA_ARMY_LOOPBACK_FORWARDS ?? "").split(",").map(s => s.trim()).filter(Boolean)
  .map(entry => Number(/^(\d{1,5})=/.exec(entry)?.[1]));
const relays = new Set((process.env.QA_ARMY_WORKER_READY_RELAYS ?? "8081").split(",").map(s => Number(s.trim())).filter(Boolean));

let connection;
try {
  connection = await Connection.connect({ address, connectTimeout: 2000 });
  // TaskQueueType 1 = workflow, 2 = activity.
  const processes = parallelRuns();
  const distinct = list => new Set(list.map(p => p.identity)).size;
  const queues = taskQueue === "qa-army-runs" ? [taskQueue, "tq-e2e-web", "tq-midscene-web"] : [taskQueue];
  const reports = await workerHeartbeats(connection);
  for (const queue of queues) {
    const observed = reports.filter(worker => worker.taskQueue === queue);
    if (observed.length) {
      const ready = new Set(observed.filter(worker => worker.status === 1 && recent(worker.heartbeatTime) &&
        worker.workflowPollerInfo?.currentPollers > 0 && worker.activityPollerInfo?.currentPollers > 0)
        .map(worker => worker.workerIdentity));
      if (ready.size < processes) fail(`${ready.size} of ${processes} workers polling workflows and activities on ${queue}`);
      continue;
    }
    // Before the first heartbeat, or on older servers, require fresh observed polls.
    const workflow = distinct(await pollers(connection, queue, 1)), activity = distinct(await pollers(connection, queue, 2));
    if (workflow < processes) fail(`${workflow} of ${processes} workflow pollers from this container on ` + queue);
    if (activity < processes) fail(`${activity} of ${processes} activity pollers from this container on ` + queue);
  }
  for (const port of forwards) await tcp(port, relays.has(port));
} catch (error) {
  fail(error?.message ?? String(error));
} finally {
  await connection?.close().catch(() => {});
}
