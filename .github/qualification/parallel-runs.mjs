#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
//
// Parallel Runs through the public API: admit N Runs of the quickstart's saved Test at
// once, require every Run to pass with a receipt, and require all N execution windows
// (event "started" to event "terminal") to overlap. Writes <out>/parallel.json and each
// Run's receipt and evidence to <out>/<runId>/ for offline verification.
//
//   node parallel-runs.mjs <count> <out>
// Environment: CANDIDATE_SHA (required), QA_ARMY_API (default http://127.0.0.1:4400).

import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";

const [count, out] = [Number(process.argv[2]), process.argv[3]];
if (!Number.isInteger(count) || count < 2 || count > 5 || !out) throw new Error("usage: parallel-runs.mjs <2-5> <out>");
const revision = process.env.CANDIDATE_SHA;
if (!/^[0-9a-f]{40}$/.test(revision ?? "")) throw new Error("CANDIDATE_SHA is required.");
const api = (process.env.QA_ARMY_API ?? "http://127.0.0.1:4400").replace(/\/$/, "");
const proj = "/v1/workspaces/local/projects/sample-app";
const targetUrl = "http://127.0.0.1:8081/";

async function call(method, path, body) {
  const res = await fetch(api + path, { method, headers: body ? { "content-type": "application/json" } : {}, body: body ? JSON.stringify(body) : undefined });
  if (!res.ok) throw new Error(`${method} ${path} → ${res.status} ${await res.text()}`);
  return res;
}
const json = async (method, path, body) => (await call(method, path, body)).json();

const artifactDigest = createHash("sha256").update(await readFile(join(process.cwd(), "docs/quickstart/sample-app/index.html"))).digest("hex");
const test = (await json("GET", `${proj}/tests`)).filter(t => t.id === "release-checklist").sort((a, b) => b.revision - a.revision)[0];
if (!test) throw new Error("Run the quickstart first: the saved Test is missing.");
const engine = (await json("GET", "/v1/engines")).find(e => e.adapter.name === "e2e" && e.adapter.target === "web");
const batch = Date.now().toString(36);
const admitted = await Promise.all(Array.from({ length: count }, (_, i) => json("POST", `${proj}/runs`, {
  workspaceId: "local", projectId: "sample-app", testId: test.id, testRevision: test.revision,
  contextDigest: test.contextDigest, memoryRevisions: test.memoryRevisions,
  candidate: { revision, artifactDigest, previewUrl: targetUrl },
  engine, spend: { unit: "run", units: 0, reservationId: "local" },
  idempotencyKey: `parallel-${batch}-${i}`,
})));
const ids = [...new Set(admitted.map(r => r.runId))];
if (ids.length !== count) throw new Error(`Expected ${count} distinct Runs, got ${ids.length}.`);
console.log(`Admitted ${count} Runs at once: ${ids.join(" ")}`);

const terminal = run => ["passed", "failed", "error", "cancelled", "unknown"].includes(run.state) && run.receiptState !== "pending";
const started = Date.now();
const runs = new Map();
while (runs.size < count) {
  if (Date.now() - started > 300_000) throw new Error("Parallel Runs did not finish within 300 s.");
  for (const id of ids) {
    if (runs.has(id)) continue;
    const run = await json("GET", `${proj}/runs/${id}`);
    if (terminal(run)) runs.set(id, run);
  }
  await new Promise(r => setTimeout(r, 500));
}

const windows = [];
// Keep every Run's final record and events, so a failed Run explains itself in the evidence.
await mkdir(out, { recursive: true });
for (const id of ids) {
  const events = await json("GET", `${proj}/runs/${id}/events`);
  await writeFile(join(out, `${id}.run.json`), JSON.stringify({ run: runs.get(id), events }, null, 2) + "\n");
}
for (const id of ids) {
  const run = runs.get(id);
  if (run.state !== "passed" || run.receiptState !== "available") throw new Error(`Run ${id} ended ${run.state}, receipt ${run.receiptState}, cleanup ${run.cleanupState}.`);
  const events = await json("GET", `${proj}/runs/${id}/events`);
  const at = type => events.filter(e => e.type === type).map(e => Date.parse(e.at));
  const [start, end] = [Math.min(...at("started")), Math.max(...at("terminal"))];
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) throw new Error(`Run ${id} has no execution window.`);
  windows.push({ runId: id, startedAt: new Date(start).toISOString(), terminalAt: new Date(end).toISOString(), seconds: (end - start) / 1000 });
  const dir = join(out, id);
  await mkdir(join(dir, "evidence"), { recursive: true });
  const receipt = Buffer.from(await (await call("GET", `${proj}/runs/${id}/receipt`)).arrayBuffer());
  await writeFile(join(dir, "receipt.json"), receipt);
  for (const item of JSON.parse(receipt).evidence) {
    await writeFile(join(dir, "evidence", item.file), Buffer.from(await (await call("GET", `${proj}/runs/${id}/evidence/${item.id}`)).arrayBuffer()));
  }
}
// Every window contains the instant the last Run started: all N were executing together.
const lastStart = Math.max(...windows.map(w => Date.parse(w.startedAt)));
const firstEnd = Math.min(...windows.map(w => Date.parse(w.terminalAt)));
const overlapSeconds = (firstEnd - lastStart) / 1000;
const result = { revision, artifactDigest, count, runIds: ids, windows, allOverlapping: overlapSeconds > 0, overlapSeconds,
  wallSeconds: (Date.now() - started) / 1000, serialSeconds: windows.reduce((sum, w) => sum + w.seconds, 0) };
await writeFile(join(out, "parallel.json"), JSON.stringify(result, null, 2) + "\n");
console.log(JSON.stringify(result));
if (!result.allOverlapping) throw new Error(`The ${count} Runs did not all execute at the same time.`);
