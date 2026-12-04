// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { bundleWorkflowCode } from "@temporalio/worker";
import {
  ADAPTER_TASK_QUEUES,
  DEVICE_QUEUE,
  ODR_SWEEP_SCHEDULE_ID,
  ODR_SWEEP_WORKFLOW_TYPE,
  OdrSessionSweepWorkflow,
  RUNS_QUEUE,
  createActivities,
  odrSessionSweepWorkflow,
  testRunWorkflow,
} from "./dist/index.js";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);

test("@qa-army/workflow exports ODR sweep constants and workflows", () => {
  assert.equal(ODR_SWEEP_WORKFLOW_TYPE, "odrSessionSweepWorkflow");
  assert.equal(ODR_SWEEP_SCHEDULE_ID, "odr-session-sweep");
  assert.equal(RUNS_QUEUE, "qaarmy-runs");
  assert.equal(DEVICE_QUEUE, "qaarmy-device");
  assert.equal(ADAPTER_TASK_QUEUES.e2e.web, "tq-e2e-web");
  assert.equal(ADAPTER_TASK_QUEUES.e2e.mobile, "tq-e2e-mobile");
  assert.equal(ADAPTER_TASK_QUEUES.midscene.web, "tq-midscene-web");
  assert.equal(typeof testRunWorkflow, "function");
  assert.equal(typeof OdrSessionSweepWorkflow, "function");
  assert.equal(odrSessionSweepWorkflow, OdrSessionSweepWorkflow);
});

test("createActivities exposes sweepOrphanedSessions with safe default and delegation", async () => {
  const defaultActivities = createActivities({ store: {}, engines: {} });
  assert.equal(typeof defaultActivities.sweepOrphanedSessions, "function");
  assert.deepEqual(await defaultActivities.sweepOrphanedSessions(), { swept: 0, unverified: 0 });

  let calls = 0;
  const customActivities = createActivities({
    store: {},
    engines: {},
    sweepOrphanedSessions: async () => {
      calls += 1;
      return { swept: 3, unverified: 1 };
    },
  });
  assert.deepEqual(await customActivities.sweepOrphanedSessions(), { swept: 3, unverified: 1 });
  assert.equal(calls, 1);
});

test("bundleWorkflowCode bundles testRunWorkflow and OdrSessionSweepWorkflow with a single @temporalio/workflow copy", async () => {
  const workflowsPath = join(here, "dist/temporal/workflows.js");
  const workflowPkgPath = require.resolve("@temporalio/workflow");
  const bundle = await bundleWorkflowCode({
    workflowsPath,
    webpackConfigHook: (config) => {
      config.resolve = {
        ...(config.resolve ?? {}),
        alias: {
          ...(config.resolve?.alias ?? {}),
          "@temporalio/workflow$": workflowPkgPath,
        },
      };
      return config;
    },
  });
  for (const symbol of ["testRunWorkflow", "OdrSessionSweepWorkflow", "odrSessionSweepWorkflow", "sweepOrphanedSessions"]) {
    assert.ok(bundle.code.includes(symbol), `Expected bundled workflows to include ${symbol}`);
  }
  const nestedCopies = [];
  for (const scope of [join(here, "node_modules"), join(here, "../../apps/worker/node_modules")]) {
    const entries = await readdir(scope).catch(() => []);
    if (entries.includes("@temporalio")) nestedCopies.push(scope);
  }
  assert.deepEqual(nestedCopies, [], "Expected a single hoisted @temporalio/workflow copy");
});

test("packages/workflow source contains zero Cloud QA.army origin calls", async () => {
  const srcRoot = join(here, "src");
  const walk = async (dir) => {
    const out = [];
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name);
      if (entry.isDirectory()) out.push(...(await walk(full)));
      else if (/\.(ts|js|mjs)$/.test(entry.name)) out.push(full);
    }
    return out;
  };
  for (const file of await walk(srcRoot)) {
    const body = await readFile(file, "utf8");
    assert.ok(!/https?:\/\/(app|api)\.qa\.army/i.test(body), `Unexpected Cloud URL in ${file}`);
  }
});
