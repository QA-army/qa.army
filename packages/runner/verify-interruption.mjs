// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeRun, reapAttemptScratch } from "./index.js";

if (process.argv[2] === "--fixture-child") {
  process.once("message", async input => {
    const result = await executeRun({ ...input, onStep: async ({ step }) => {
      process.send({ observed: step.status });
      await new Promise(() => {});
    } });
    process.send({ ended: result.state });
  });
}

export async function verifyInterruptedScratch(input) {
  const root = await mkdtemp(join(await realpath(tmpdir()), "qa-army-crash-fixture-"));
  const previous = process.env.QA_ARMY_RUNNER_SCRATCH_ROOT;
  process.env.QA_ARMY_RUNNER_SCRATCH_ROOT = root;
  const child = fork(new URL(import.meta.url), ["--fixture-child"], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
  const exited = once(child, "exit");
  const ref = { runId: input.run.runId, attemptId: input.run.attemptId };
  try {
    const message = once(child, "message", { signal: AbortSignal.timeout(30000) });
    child.send(input);
    assert.equal((await message)[0].observed, "passed");
    assert.equal((await reapAttemptScratch(ref)).status, "active");
    const [owned] = await readdir(root);
    assert.match(owned, /^attempt-[0-9a-f]{64}$/);
    const sentinel = join(root, "unrelated-fixture.txt");
    await writeFile(sentinel, "preserve");
    await symlink(sentinel, join(root, owned, "outside-link"));
    child.kill("SIGKILL"); // Only this fixture's child, after its real browser assertion.
    await exited;
    assert.equal((await reapAttemptScratch(ref)).status, "removed");
    assert.equal((await reapAttemptScratch(ref)).status, "absent");
    assert.equal(await readFile(sentinel, "utf8"), "preserve");
    await symlink(sentinel, join(root, owned));
    assert.equal((await reapAttemptScratch(ref)).status, "unverified");
    assert.equal(await readFile(sentinel, "utf8"), "preserve");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    if (previous === undefined) delete process.env.QA_ARMY_RUNNER_SCRATCH_ROOT;
    else process.env.QA_ARMY_RUNNER_SCRATCH_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
}
