// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { executeRun, reapAttemptScratch, recoverInterruptedBrowser } from "./index.js";

if (process.argv[2] === "--fixture-child") {
  process.once("message", async input => {
    const result = await executeRun({ ...input, onStep: async ({ step }) => {
      process.send({ observed: step.status });
      await once(process, "message");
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
  let sibling, siblingExit;
  const ref = { runId: input.run.runId, attemptId: input.run.attemptId };
  try {
    const message = once(child, "message", { signal: AbortSignal.timeout(30000) });
    child.send(input);
    assert.equal((await message)[0].observed, "passed");
    assert.equal((await reapAttemptScratch(ref)).status, "active");
    const [owned] = await readdir(root);
    assert.match(owned, /^attempt-[0-9a-f]{64}$/);
    const statePath = join(root, owned, "odr", "state.json");
    const state = JSON.parse(await readFile(statePath));
    const lease = state.reservations[0];
    assert.equal(lease.status, "active");
    assert.equal(lease.locator.run_id, ref.runId);
    assert.equal(lease.locator.attempt_id, ref.attemptId);
    const marker = JSON.parse(await readFile(join(root, owned, "browser-owner.json")));
    assert.equal(marker.reservation, lease.id);
    process.kill(-marker.group, 0);
    assert.equal(await recoverInterruptedBrowser(ref), undefined);
    sibling = fork(new URL(import.meta.url), ["--fixture-child"], { stdio: ["ignore", "ignore", "inherit", "ipc"] });
    siblingExit = once(sibling, "exit");
    const siblingObserved = once(sibling, "message", { signal: AbortSignal.timeout(30000) });
    const siblingRef = { runId: ref.runId, attemptId: ref.attemptId + "-sibling" };
    sibling.send({ ...input, run: { ...input.run, ...siblingRef } });
    assert.equal((await siblingObserved)[0].observed, "passed");
    const sentinel = join(root, "unrelated-fixture.txt");
    await writeFile(sentinel, "preserve");
    await symlink(sentinel, join(root, owned, "outside-link"));
    child.kill("SIGKILL"); // Only this fixture's child, after its real browser assertion.
    await exited;
    // A changed attempt locator cannot be used to close any browser.
    const wrong = structuredClone(state);
    wrong.reservations[0].locator.attempt_id = "another-attempt";
    await writeFile(statePath, JSON.stringify(wrong));
    assert.equal(await recoverInterruptedBrowser(ref), undefined);
    assert.equal((await reapAttemptScratch(ref)).status, "unverified");
    await writeFile(statePath, JSON.stringify(state));
    const recovered = await recoverInterruptedBrowser(ref);
    assert.deepEqual(recovered, { state: "closed", reservation: lease.id, provider: "local-chromium", closure: "verified:driver" });
    assert.deepEqual(await recoverInterruptedBrowser(ref), recovered);
    assert.equal((await reapAttemptScratch(ref)).status, "removed");
    assert.equal((await reapAttemptScratch(ref)).status, "absent");
    assert.equal((await reapAttemptScratch(siblingRef)).status, "active");
    const siblingEnded = once(sibling, "message", { signal: AbortSignal.timeout(30000) });
    sibling.send({ finish: true });
    assert.equal((await siblingEnded)[0].ended, "passed");
    await siblingExit;
    assert.equal((await reapAttemptScratch(siblingRef)).status, "absent");
    assert.equal(await readFile(sentinel, "utf8"), "preserve");
    await symlink(sentinel, join(root, owned));
    assert.equal((await reapAttemptScratch(ref)).status, "unverified");
    assert.equal(await readFile(sentinel, "utf8"), "preserve");
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    if (sibling && sibling.exitCode === null && sibling.signalCode === null) sibling.kill("SIGKILL");
    await siblingExit;
    if (previous === undefined) delete process.env.QA_ARMY_RUNNER_SCRATCH_ROOT;
    else process.env.QA_ARMY_RUNNER_SCRATCH_ROOT = previous;
    await rm(root, { recursive: true, force: true });
  }
}
