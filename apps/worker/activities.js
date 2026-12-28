// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { mkdir, readdir, rm, stat, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { resolveLocalCredentials } from "./test-account-secret.js";
import { Context } from "@temporalio/activity";
import { executeRun, getAdapter, reapAttemptScratch, recoverInterruptedBrowser, sweepAttemptOdr } from "@qa-army/runner";
import { recordOutcome, persistStep, finalizeAttempt, startAttempt } from "./state.js";

function supports(engine) {
  if (engine.name !== "temporal" || engine.version !== "1.24.0") return false;
  let registered;
  try { registered = getAdapter(engine.adapter.name, engine.adapter.target); } catch { return false; }
  return registered.version === engine.adapter.version &&
    engine.adapter.capabilities.every((cap) => registered.capabilities.includes(cap));
}

// A database retry repeats only a fenced, idempotent write. It never
// repeats a browser action. A rejected observation is handled separately.
async function writeWithRetry(write) {
  const transient = new Set(["40001", "40P01", "55P03", "53300", "57P01", "57P02", "57P03", "ECONNRESET", "ECONNREFUSED", "ETIMEDOUT", "EPIPE"]);
  for (let attempt = 1; ; attempt++) {
    try { return await write(); }
    catch (error) {
      if (attempt === 3 || (!transient.has(error?.code) && !String(error?.code).startsWith("08"))) throw error;
      await delay(250 * attempt);
    }
  }
}

async function defaultSweepOrphanedSessions(scratchRoot) {
  const root = scratchRoot || process.env.QA_ARMY_RUNNER_SCRATCH_ROOT || join(tmpdir(), "qa-army-runner-" + (process.getuid?.() ?? "local"));
  let entries;
  try {
    entries = await readdir(root, { withFileTypes: true });
  } catch (error) {
    if (error?.code === "ENOENT") return { swept: 0, unverified: 0 };
    throw error;
  }
  let swept = 0;
  let unverified = 0;
  for (const entry of entries) {
    if (!entry.isDirectory() || (!entry.name.startsWith("attempt-") && !entry.name.startsWith("retiring-"))) continue;
    const attemptDir = join(root, entry.name);
    const odrStat = await stat(join(attemptDir, "odr")).catch(() => null);
    if (!odrStat?.isDirectory()) continue;
    const results = await sweepAttemptOdr(attemptDir).catch(() => null);
    if (!Array.isArray(results)) {
      unverified += 1;
      continue;
    }
    for (const item of results) {
      if (item?.action === "closed") swept += 1;
      else if (item?.action === "closure_unverified") unverified += 1;
    }
  }
  return { swept, unverified };
}

// Well inside the 20 second heartbeat timeout that workflows.js sets.
const SLOT_HEARTBEAT_MS = 5000;

export function makeActivities(store, { runner = executeRun, localModel, sweepSessions, scratchRoot, stateDir = process.env.QA_ARMY_MACOS_STATE_DIR } = {}) {
  let busy = Promise.resolve();
  const serialize = (fn) => {
    const next = busy.then(fn, fn);
    busy = next.catch(() => {});
    return next;
  };
  // One process polls several task queues but executes one attempt at a time.
  // An attempt waiting for its turn is alive, so it keeps heartbeating. One
  // cancelled before its turn leaves at once and never claims the Run.
  async function inSlot(fn) {
    const context = Context.current();
    const signal = context.cancellationSignal;
    let started = false;
    let leave;
    const cancelled = new Promise((_, reject) => {
      leave = () => { if (!started) reject(new Error("Cancelled before execution.")); };
    });
    const timer = setInterval(() => context.heartbeat(), SLOT_HEARTBEAT_MS);
    timer.unref();
    signal.addEventListener("abort", leave, { once: true });
    try {
      if (signal.aborted) leave();
      await Promise.race([cancelled, serialize(() => {
        if (signal.aborted) return;
        started = true;
        clearInterval(timer);
        return fn();
      })]);
    } finally {
      clearInterval(timer);
      signal.removeEventListener("abort", leave);
    }
  }
  // The outcome is already durable. Publish the verdict now instead of behind
  // every queued attempt. The workflow still schedules finalizeAttempt, which
  // is idempotent and completes the Run if this write fails.
  async function publishOutcome(ref) {
    try { await finalizeAttempt(store, ref); }
    catch { console.error("QA.army could not publish a Run outcome immediately. The finalizeAttempt activity will publish it."); }
  }
  async function execute(ref) {
    const context = Context.current();
    context.heartbeat();
    const activeRunFile = stateDir ? join(stateDir, "active-runs", `${ref.runId}.json`) : null;
    if (activeRunFile) {
      await mkdir(join(stateDir, "active-runs"), { recursive: true });
      await writeFile(activeRunFile, JSON.stringify({ runId: ref.runId, attemptId: ref.attemptId, startedAt: new Date().toISOString() }), "utf8");
    }
    try {
      const input = await startAttempt(store, ref);
      if (!input) return;
      if (!supports(input.run.admission.engine)) {
        await recordOutcome(store, ref, input.test, { state: "error", steps: [], evidence: [], cleanupState: "complete" });
        await publishOutcome(ref);
        return;
      }

      const controller = new AbortController();
      const signal = AbortSignal.any([controller.signal, context.cancellationSignal]);
      let poll;
      let controlUnavailable = false;
      async function heartbeat() {
        try {
          context.heartbeat();
          const { rows } = await store.query(
            "SELECT cancel_requested,snapshot->>'state' AS state FROM qa_runs WHERE run_id=$1 AND attempt_id=$2",
            [ref.runId, ref.attemptId]);
          if (rows[0]?.state !== "running" || rows[0]?.cancel_requested) controller.abort();
        } catch {
          controlUnavailable = true;
          controller.abort();
        }
      }
      const timer = setInterval(() => {
        if (!poll) poll = heartbeat().finally(() => { poll = undefined; });
      }, 1500);
      try {
        await heartbeat();
        const result = await runner({
          ...input, signal, localModel,
          resolveCredentials: input.testAccount && (() => resolveLocalCredentials(store, input.testAccount)),
          onStep: (observation) => writeWithRetry(() => persistStep(store, ref, input.test, observation)),
        });
        if (controlUnavailable || (signal.aborted && !controller.signal.aborted)) {
          // A worker shutdown/control outage cannot be a user-requested cancellation.
          await writeWithRetry(() => recordOutcome(store, ref, input.test, { ...result, state: "error" }));
        } else {
          await writeWithRetry(() => recordOutcome(store, ref, input.test, result));
        }
        await publishOutcome(ref);
      } finally {
        clearInterval(timer);
        await poll;
      }
    } finally {
      if (activeRunFile) {
        await rm(activeRunFile, { force: true }).catch(() => {});
      }
    }
  }
  return {
    async executeAttempt(ref) {
      try { await inSlot(() => execute(ref)); }
      catch { throw new Error("Attempt execution was interrupted."); }
    },
    async finalizeAttempt(ref) {
      try {
        const recovered = await recoverInterruptedBrowser(ref);
        const cleanupUnconfirmed = await finalizeAttempt(store, ref, recovered);
        if (cleanupUnconfirmed) await reapAttemptScratch(ref);
      } catch { throw new Error("Attempt finalization could not be recorded."); }
    },
    async sweepOrphanedSessions() {
      return await (sweepSessions ? sweepSessions() : defaultSweepOrphanedSessions(scratchRoot));
    },
  };
}
