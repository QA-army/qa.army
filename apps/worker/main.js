// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { openStore } from "@qa-army/api/store";
import { readLocalModel } from "@qa-army/runner/registry";
import { runWorker } from "./service.js";

if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL is required.");
const store = await openStore({ connectionString: process.env.DATABASE_URL });
const stop = new AbortController();
const shutdown = () => stop.abort();
process.on("SIGTERM", shutdown);
process.on("SIGINT", shutdown);
try {
  await runWorker({
    store, signal: stop.signal, address: process.env.TEMPORAL_ADDRESS ?? "temporal:7233",
    namespace: process.env.TEMPORAL_NAMESPACE ?? "default",
    taskQueue: process.env.TEMPORAL_TASK_QUEUE ?? "qa-army-runs",
    localModel: readLocalModel(),
  });
} finally {
  process.off("SIGTERM", shutdown);
  process.off("SIGINT", shutdown);
  await store.close();
}
