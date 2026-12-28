// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { PGlite } from "@electric-sql/pglite";
import { createApiServer } from "../http.mjs";
import { openStore } from "../store.mjs";
import { ingestBugCandidates } from "../bugs.mjs";

const fixture = async (name) => JSON.parse(await readFile(new URL(import.meta.resolve("@qa-army/contracts/examples/" + name + ".json")), "utf8"));

test("Project bugs: Plane intake/state groups, fingerprint dedup, regression reopen, and settings defaults", async (t) => {
  const store = await openStore({ pglite: new PGlite() });
  const workspaceId = "ws-" + randomUUID();
  const server = createApiServer({ store, workspaceId });
  const otherServer = createApiServer({ store, workspaceId: "other-" + randomUUID() });
  server.listen(0, "127.0.0.1");
  otherServer.listen(0, "127.0.0.1");
  await Promise.all([once(server, "listening"), once(otherServer, "listening")]);
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await new Promise((r) => otherServer.close(r));
    await store.close();
  });

  const baseUrl = "http://127.0.0.1:" + server.address().port;
  const otherUrl = "http://127.0.0.1:" + otherServer.address().port;
  const call = async (url, method, path, expected, body) => {
    const res = await fetch(url + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const json = await res.json();
    assert.equal(res.status, expected, JSON.stringify(json));
    return json;
  };

  const project = { ...(await fixture("project")), workspaceId, name: "QA Web" };
  await call(baseUrl, "PUT", `/v1/workspaces/${workspaceId}`, 200, { id: workspaceId, name: "QA Workspace" });
  await call(baseUrl, "PUT", `/v1/workspaces/${workspaceId}/projects/${project.id}`, 200, project);

  // Settings default to false
  const initial = await call(baseUrl, "GET", `/v1/projects/${project.id}/bugs`, 200);
  assert.deepEqual(initial.settings, { continueOnAssertionFailure: false, autoFixP0P1PrRegressions: false });
  assert.equal(initial.items.length, 0);

  const memPacket = {
    schemaVersion: "bug-evidence-packet.v1",
    kind: "MEMORY_REGRESSION",
    category: "MEMORY",
    severity: "P1",
    title: "90 Days filter retains +142 MB JS Heap",
    fingerprint: "a".repeat(64),
    stepId: "step_2",
    stepSequence: 2,
    stepLabel: "Open 90 Days view",
    observedUrlPath: "/analytics",
    replayOffsetMs: 14200,
    replayWindowMs: [12200, 16200],
    performance: { inpMs: 1020, totalBlockingTimeMs: 940, stepSettleMs: 1180, loafCulpritScript: "/assets/Table.js" },
    memory: { jsHeapUsedMb: 190.4, peakHeapMb: 198.2, retainedHeapDeltaMb: 142.4, domNodes: 19420, domNodesDelta: 16200 },
    consoleLines: ["[14.210s] LoAF 940ms script: /assets/Table.js"],
    networkLines: [],
  };
  const assertPacket = {
    schemaVersion: "bug-evidence-packet.v1",
    kind: "ASSERTION_FAILED",
    category: "FUNCTIONAL",
    severity: "P0",
    title: "Step 4 assertion failed: Verify export button",
    fingerprint: "b".repeat(64),
    stepId: "step_4",
    stepSequence: 4,
    stepLabel: "Verify export button",
    observedUrlPath: "/analytics",
    replayOffsetMs: 31800,
    replayWindowMs: [29800, 35800],
    consoleLines: ["[31.912s] Uncaught TypeError: null"],
    networkLines: ["[31.904s] HTTP 500 POST /api/export (2140ms)"],
  };

  // 1 Run emits 2 bugs -> QAW-1 (TRIAGE) and QAW-2 (OPEN)
  const firstIngest = await ingestBugCandidates(store, {
    workspaceId,
    projectId: project.id,
    projectName: project.name,
    runId: "run_one",
    attempt: 1,
    testId: "tst_analytics",
    source: "MAIN_RUN",
    candidates: [memPacket, assertPacket],
  });
  assert.equal(firstIngest.length, 2);
  assert.equal(firstIngest[0].projectKey, "QW-1");
  assert.equal(firstIngest[0].stateGroup, "TRIAGE");
  assert.equal(firstIngest[1].projectKey, "QW-2");
  assert.equal(firstIngest[1].stateGroup, "OPEN");

  // Repeat Run with same fingerprint deduplicates cleanly (occurrencesCount === 2)
  await ingestBugCandidates(store, {
    workspaceId,
    projectId: project.id,
    projectName: project.name,
    runId: "run_two",
    attempt: 1,
    testId: "tst_analytics",
    source: "MAIN_RUN",
    candidates: [memPacket],
  });
  const detail = await call(baseUrl, "GET", `/v1/projects/${project.id}/bugs/QW-1`, 200);
  assert.equal(detail.bug.occurrencesCount, 2);
  assert.equal(detail.occurrences.length, 2);

  // Plane triage: accept -> resolve -> re-run triggers REOPEN
  const accepted = await call(baseUrl, "PATCH", `/v1/projects/${project.id}/bugs/QW-1`, 200, { action: "accept" });
  assert.equal(accepted.stateGroup, "OPEN");
  const resolved = await call(baseUrl, "PATCH", `/v1/projects/${project.id}/bugs/QW-1`, 200, { action: "resolve" });
  assert.equal(resolved.stateGroup, "RESOLVED");

  await ingestBugCandidates(store, {
    workspaceId,
    projectId: project.id,
    projectName: project.name,
    runId: "run_three",
    attempt: 1,
    testId: "tst_analytics",
    source: "MAIN_RUN",
    candidates: [memPacket],
  });
  const reopened = await call(baseUrl, "GET", `/v1/projects/${project.id}/bugs/QW-1`, 200);
  assert.equal(reopened.bug.stateGroup, "OPEN");
  assert.equal(reopened.bug.regressedCount, 1);

  // Fix dispatch endpoint returns 202
  const fixResp = await call(baseUrl, "POST", `/v1/projects/${project.id}/bugs/QW-1/fix`, 202, { targetMode: "DEFAULT_BRANCH" });
  assert.equal(fixResp.status, "LOCAL_HANDOFF_READY");

  // Settings toggle persistence
  const updatedSettings = await call(baseUrl, "PATCH", `/v1/projects/${project.id}/settings/bugs`, 200, {
    continueOnAssertionFailure: true,
    autoFixP0P1PrRegressions: true,
  });
  assert.deepEqual(updatedSettings, { continueOnAssertionFailure: true, autoFixP0P1PrRegressions: true });

  // Cross-workspace negative check
  await call(otherUrl, "GET", `/v1/projects/${project.id}/bugs`, 404);

  // Re-ingesting an IGNORED bug (ignore / snooze / mark_duplicate) suppresses duplicates and keeps it IGNORED
  for (const [idx, action] of ["ignore", "snooze", "mark_duplicate"].entries()) {
    const ignoredPacket = {
      ...assertPacket,
      fingerprint: String(idx + 1).repeat(64),
      title: `Ignored bug (${action})`,
    };
    const [created] = await ingestBugCandidates(store, {
      workspaceId,
      projectId: project.id,
      projectName: project.name,
      runId: `run_ign_1_${action}`,
      attempt: 1,
      testId: "tst_analytics",
      source: "MAIN_RUN",
      candidates: [ignoredPacket],
    });
    const triaged = await call(baseUrl, "PATCH", `/v1/projects/${project.id}/bugs/${created.id}`, 200, { action });
    assert.equal(triaged.stateGroup, "IGNORED");

    const [reingested] = await ingestBugCandidates(store, {
      workspaceId,
      projectId: project.id,
      projectName: project.name,
      runId: `run_ign_2_${action}`,
      attempt: 1,
      testId: "tst_analytics",
      source: "MAIN_RUN",
      candidates: [ignoredPacket],
    });
    assert.equal(reingested.id, created.id);
    assert.equal(reingested.projectKey, created.projectKey);
    assert.equal(reingested.stateGroup, "IGNORED");
    assert.equal(reingested.occurrencesCount, 2);
  }
  const allBugs = await call(baseUrl, "GET", `/v1/projects/${project.id}/bugs`, 200);
  // 2 initial bugs + 3 ignored bugs = 5 total (no duplicates created)
  assert.equal(allBugs.items.length, 5);
  assert.equal(allBugs.counts.ignored, 3);

  // Indexes for occurrence history and resolved/ignored fingerprint lookups are present and preserve DESC ordering & 25-row cap.
  const indexNames = (
    await store.query(
      "SELECT indexname FROM pg_indexes WHERE tablename IN ('qa_project_bugs', 'qa_project_bug_occurrences')",
    )
  ).rows.map((r) => r.indexname);
  assert.ok(indexNames.includes("qa_project_bugs_proj_fp_state_idx"));
  assert.ok(indexNames.includes("qa_project_bug_occurrences_bug_obs_idx"));

  for (let i = 0; i < 25; i++) {
    await store.query(
      `INSERT INTO qa_project_bug_occurrences(id, bug_id, run_id, attempt, observed_at, evidence)
       VALUES ($1, $2, $3, 1, now() + ($4 || ' seconds')::interval, $5)`,
      [`bgo_ord_${String(i).padStart(2, "0")}`, reopened.bug.id, `run_ord_${i}`, String(i + 10), JSON.stringify(memPacket)],
    );
  }
  const orderedDetail = await call(baseUrl, "GET", `/v1/projects/${project.id}/bugs/QW-1`, 200);
  assert.equal(orderedDetail.occurrences.length, 25);
  assert.equal(orderedDetail.occurrences[0].runId, "run_ord_24");
  assert.equal(orderedDetail.occurrences[24].runId, "run_ord_0");
  for (let i = 1; i < orderedDetail.occurrences.length; i++) {
    assert.ok(orderedDetail.occurrences[i - 1].observedAt >= orderedDetail.occurrences[i].observedAt);
  }
});
