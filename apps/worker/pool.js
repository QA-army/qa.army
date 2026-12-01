// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
//
// Runs QA_ARMY_PARALLEL_RUNS worker processes (1-5, default 2) in one container.
// The e2e runner host allows one active browser session per process, so each Run
// that executes at the same time needs its own process. Every process polls the
// same Temporal task queue and runs one Run at a time. If any process exits, the
// others are stopped and the container exits, so Compose restarts the whole set
// and interrupted attempts are recovered by the normal path.

import { fork } from "node:child_process";
import { fileURLToPath } from "node:url";
import { parallelRuns } from "./parallel.js";

const count = parallelRuns();
const main = fileURLToPath(new URL("./main.js", import.meta.url));
const children = new Set();
let stopping = false;
let exitCode = 0;

function stopAll(signal) {
  stopping = true;
  for (const child of children) child.kill(signal);
}

for (let i = 0; i < count; i++) {
  const child = fork(main, [], { stdio: "inherit" });
  children.add(child);
  child.once("exit", (code, signal) => {
    children.delete(child);
    if (!stopping) {
      console.error(`QA.army worker process ${i + 1} of ${count} exited (${signal ?? code}). Stopping the others.`);
      exitCode = 1;
      stopAll("SIGTERM");
    }
    if (!children.size) process.exit(exitCode);
  });
}
console.log(`QA.army worker: ${count} process(es), up to ${count} Run(s) at once.`);
for (const signal of ["SIGTERM", "SIGINT"]) process.on(signal, () => stopAll(signal));
