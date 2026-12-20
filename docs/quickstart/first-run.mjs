#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
//
// Quickstart: save a grounded Test against the bundled sample app and run it with the
// deterministic e2e Web adapter. Uses only the public QA.army HTTP API. No model key.
//
//   node docs/quickstart/first-run.mjs
//
// Environment (all optional):
//   QA_ARMY_API            API base URL as seen from this machine   (default http://127.0.0.1:$QA_ARMY_API_PORT, port 4400)
//   QA_ARMY_UI             UI base URL as seen from this machine    (default http://127.0.0.1:$QA_ARMY_UI_PORT, port 4300)
//   QA_ARMY_SAMPLE_URL     Sample app URL as seen from this machine (default http://127.0.0.1:$QA_ARMY_SAMPLE_PORT/, port 4301)
//   QA_ARMY_TARGET_URL     Sample app URL as seen from the worker   (default http://127.0.0.1:8081/)
//   CANDIDATE_SHA          Candidate revision  (default: git rev-parse HEAD)
//   CANDIDATE_DIGEST       Candidate artifact SHA-256 (default: SHA-256 of docs/quickstart/sample-app/index.html)
//   QA_ARMY_BREAK          Set to 1 (or pass --break) to run against ?break=1 and verify a failed receipt
//   QA_ARMY_OUT            Output directory    (default ./qa-army-runs/<runId>)

import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// Follow the same port overrides as compose.yaml and .env.
const port = (name, fallback) => /^\d{1,5}$/.test(process.env[name] ?? "") ? process.env[name] : fallback;
const api = (process.env.QA_ARMY_API ?? `http://127.0.0.1:${port("QA_ARMY_API_PORT", "4400")}`).replace(/\/$/, "");
const ui = (process.env.QA_ARMY_UI ?? `http://127.0.0.1:${port("QA_ARMY_UI_PORT", "4300")}`).replace(/\/$/, "");
const sampleUrl = process.env.QA_ARMY_SAMPLE_URL ?? `http://127.0.0.1:${port("QA_ARMY_SAMPLE_PORT", "4301")}/`;
const targetUrl = process.env.QA_ARMY_TARGET_URL ?? "http://127.0.0.1:8081/";
const breakMode = process.env.QA_ARMY_BREAK === "1" || process.argv.includes("--break");
const runUrl = new URL(targetUrl);
if (breakMode) runUrl.searchParams.set("break", "1");
const stepUrl = runUrl.href;
const origin = new URL(targetUrl).origin;
const expectedText = "All checks passed";
const ids = {
  workspaceId: "local",
  projectId: "sample-app",
  testId: breakMode ? "release-checklist-break" : "release-checklist",
  memoryId: "release-vocabulary",
};
const testName = breakMode ? "Release checklist catches ?break=1" : "Release checklist is green";
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function call(method, path, body) {
  const res = await fetch(api + path, {
    method,
    headers: body ? { "content-type": "application/json" } : {},
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${await res.text()}`);
  return res;
}
const json = async (method, path, body) => (await call(method, path, body)).json();

// 1. Identify the candidate from an independent build record: the source revision and the
//    digest of the exact artifact the sample app serves.
const revision = process.env.CANDIDATE_SHA ??
  execFileSync("git", ["rev-parse", "HEAD"], { cwd: here, encoding: "utf8" }).trim();
const artifact = await readFile(join(here, "sample-app", "index.html"));
const artifactDigest = sha256(artifact);
if (process.env.CANDIDATE_DIGEST !== undefined && process.env.CANDIDATE_DIGEST !== artifactDigest) {
  throw new Error("CANDIDATE_DIGEST differs from the bundled sample artifact at this revision.");
}
console.log(`Candidate revision ${revision}`);
console.log(`Candidate artifact sha256 ${artifactDigest}`);

// 2. Observe the project: read the live page and ground the Test in what it actually shows.
const response = await fetch(sampleUrl, { cache: "no-store", redirect: "error" });
if (!response.ok) throw new Error(`Sample app at ${sampleUrl} returned HTTP ${response.status}.`);
const page = Buffer.from(await response.arrayBuffer());
if (sha256(page) !== artifactDigest) {
  throw new Error("The served sample differs from the candidate artifact. Rebuild the sample before saving a Test.");
}
if (!page.includes(expectedText)) throw new Error(`Sample app at ${sampleUrl} does not show "${expectedText}".`);
const source = { url: targetUrl, excerpt: expectedText, digest: sha256(page), observedAt: new Date().toISOString() };
const contextDigest = sha256(JSON.stringify(source));
console.log(`Observed "${expectedText}" at ${sampleUrl} (worker address ${targetUrl})`);

// 3. Save Workspace, Project, an approved Memory revision and a saved Test revision.
const ws = `/v1/workspaces/${ids.workspaceId}`;
const proj = `${ws}/projects/${ids.projectId}`;
await json("PUT", ws, { id: ids.workspaceId, name: "Local workspace" });
await json("PUT", proj, { id: ids.projectId, workspaceId: ids.workspaceId, name: "Sample app", origin });
const memories = await json("GET", `${proj}/memory`);
const memoryRevision = 1 + Math.max(0, ...memories.filter((m) => m.id === ids.memoryId).map((m) => m.revision));
await json("PUT", `${proj}/memory/${ids.memoryId}/versions/${memoryRevision}`, {
  id: ids.memoryId, workspaceId: ids.workspaceId, projectId: ids.projectId, revision: memoryRevision,
  state: "approved", text: `The release checklist reports "${expectedText}" when every check is green.`, sources: [source],
});
const memoryRevisions = [{ id: ids.memoryId, revision: memoryRevision }];
const tests = await json("GET", `${proj}/tests`);
const testRevision = 1 + Math.max(0, ...tests.filter((t) => t.id === ids.testId).map((t) => t.revision));
await json("PUT", `${proj}/tests/${ids.testId}/versions/${testRevision}`, {
  id: ids.testId, workspaceId: ids.workspaceId, projectId: ids.projectId, revision: testRevision,
  name: testName, contextDigest, memoryRevisions,
  steps: [{ id: "checklist-status", label: "Read the checklist status", url: stepUrl, expectedText, source }],
});
console.log(`Saved Test ${ids.testId} revision ${testRevision} with Memory ${ids.memoryId} revision ${memoryRevision}`);

// 4. Discover the configured deterministic adapter and admit the Run against the known candidate.
const engine = (await json("GET", "/v1/engines")).find((e) => e.adapter.name === "e2e" && e.adapter.target === "web");
if (!engine) throw new Error("The e2e Web adapter is not configured.");
const admitted = await json("POST", `${proj}/runs`, {
  workspaceId: ids.workspaceId, projectId: ids.projectId, testId: ids.testId, testRevision, contextDigest, memoryRevisions,
  candidate: { revision, artifactDigest, previewUrl: targetUrl },
  engine, spend: { unit: "run", units: 0, reservationId: "local" },
  idempotencyKey: `${ids.testId}-${testRevision}-${artifactDigest.slice(0, 16)}${breakMode ? "-break" : ""}`,
});
const runPath = `${proj}/runs/${admitted.runId}`;
console.log(`Admitted Run ${admitted.runId}\nOpen ${ui}/run/${admitted.runId}`);

// 5. Wait for the verdict and the published receipt.
const started = Date.now();
let run = admitted;
while (!(["passed", "failed", "error", "cancelled", "unknown"].includes(run.state) && run.receiptState !== "pending")) {
  if (Date.now() - started > 180_000) throw new Error(`Run ${run.runId} still ${run.state} after 180s.`);
  await new Promise((r) => setTimeout(r, 1000));
  run = await json("GET", runPath);
}
for (const step of run.steps) console.log(`Step ${step.sequence} ${step.status}: expected "${step.expected}" observed "${step.observed ?? ""}"`);
console.log(`Run ${run.state} in ${((Date.now() - started) / 1000).toFixed(1)}s · evidence ${run.evidenceState} · replay ${run.replayState} · receipt ${run.receiptState}`);

// 6. Download the receipt and every evidence file it lists.
const out = resolve(process.env.QA_ARMY_OUT ?? join("qa-army-runs", run.runId));
await mkdir(join(out, "evidence"), { recursive: true });
if (run.receiptState === "available") {
  const receiptBytes = Buffer.from(await (await call("GET", `${runPath}/receipt`)).arrayBuffer());
  await writeFile(join(out, "receipt.json"), receiptBytes);
  for (const item of JSON.parse(receiptBytes).evidence) {
    const bytes = Buffer.from(await (await call("GET", `${runPath}/evidence/${item.id}`)).arrayBuffer());
    await writeFile(join(out, "evidence", item.file), bytes);
  }
}
await writeFile(join(out, "candidate.json"), JSON.stringify({ revision, artifactDigest }, null, 2) + "\n");
console.log(`Saved ${out}/receipt.json, ${out}/evidence/ and ${out}/candidate.json`);
if (breakMode) {
  console.log("Break mode (?break=1): a failed verdict is expected and its receipt still verifies offline.");
}
console.log("\nVerify offline:");
console.log(`./node_modules/.bin/qa-army-verify-receipt --receipt ${out}/receipt.json --evidence ${out}/evidence --revision ${revision} --artifact-digest ${artifactDigest}`);
process.exitCode = run.state === "passed" ? 0 : 1;
