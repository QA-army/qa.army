// SPDX-License-Identifier: MIT
// Measures how the reference settled() ends on a claim that never holds (L1 flake study): the broken
// preview's "GitHub is Connected" never becomes true, so e2e's agent.waitFor must reach its deadline.
// Expected: waitFor throws STEP_TIMEOUT, settled() asserts once more and the Step is FAILED. Observed
// once at L0: waitFor threw POLICY_DENIED (pixel evidence unavailable at the deadline) and the Step
// was ERROR. Each Run goes through the same PR check path as verify-pr-check.mjs; the code is unchanged.
//
//   QA_ARMY_SETTLE_TARGET    broken (default) or good: the good preview's claim holds, so a FAILED or ERROR there is a false alarm
//   QA_ARMY_SETTLE_RUNS      how many Runs (default 8), QA_ARMY_SETTLE_PARALLEL how many at once (default 2)
//   QA_ARMY_SETTLE_BUDGET_USD  stop starting Runs once the measured model spend passes this (default 2)
//   TEMPORAL_ADDRESS, QA_ARMY_E2E_ARTIFACT_DIR, QAARMY_AGENT_MODEL, QAARMY_AGENT_REGION, AWS_PROFILE as for verify-pr-check.mjs
// Spend is estimated from the tokens each Run's e2e report records, at Sonnet 4.6 on-demand prices
// (USD 3 per million input tokens, 15 per million output tokens).
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, WorkflowClient } from "@temporalio/client";
import { SqliteStore } from "./src/store/sqlite.ts";
import { LocalEvidenceStore } from "./src/runs/evidence.ts";

const here = dirname(fileURLToPath(import.meta.url));
const address = process.env.TEMPORAL_ADDRESS;
if (!address) throw new Error("Set TEMPORAL_ADDRESS to a Temporal service for this measurement");
const out = process.env.QA_ARMY_E2E_ARTIFACT_DIR ?? (await mkdtemp(join(tmpdir(), "qa-pr-check-settle-")));
const state = await mkdtemp(join(tmpdir(), "qa-pr-check-settle-state-"));
await mkdir(out, { recursive: true });
const RUNS = Number(process.env.QA_ARMY_SETTLE_RUNS ?? 8);
const PARALLEL = Number(process.env.QA_ARMY_SETTLE_PARALLEL ?? 2);
const BUDGET = Number(process.env.QA_ARMY_SETTLE_BUDGET_USD ?? 2);
const PRICE = { input: 3 / 1e6, output: 15 / 1e6 };

const TARGET = process.env.QA_ARMY_SETTLE_TARGET === "good" ? "good" : "broken";
const build = join(here, `fixtures/pr-target/${TARGET}`);
const hash = createHash("sha1");
for (const name of (await readdir(build)).sort()) hash.update(name).update(await readFile(join(build, name)));
const headSha = hash.digest("hex");
const server = createServer(async (req, res) => {
  const file = join(build, new URL(req.url, "http://x").pathname.replace(/\/$/, "/index.html").replace(/^\/+/, ""));
  if (!file.startsWith(build) || req.method !== "GET") { res.writeHead(404).end(); return; }
  try { res.writeHead(200, { "content-type": extname(file) === ".html" ? "text/html; charset=utf-8" : "application/octet-stream" }).end(await readFile(file)); } catch { res.writeHead(404).end(); }
});
await new Promise((done) => server.listen(0, "127.0.0.1", done));
const previewUrl = `http://127.0.0.1:${server.address().port}/`;

const db = join(state, "runs.db");
const evidenceDir = join(state, "evidence");
const store = new SqliteStore(db);
const evidence = new LocalEvidenceStore(evidenceDir);
const teamId = "team-pr-check-settle";
const at = new Date().toISOString();
const project = {
  teamId, id: crypto.randomUUID(), shortId: "prcst", name: "PR Check Settle Project", url: previewUrl, projectType: "web", description: null,
  browserRegion: null, prTestingEnabled: true, prTestingInstructions: null, agentInstructions: null, prTestingDebounceMinutes: 3,
  prTestingBlockMerge: false, includeExampleMobileApp: false, autoDeleteOldestMobileApp: true, accessibilityAuditEnabled: false,
  environments: [
    { id: crypto.randomUUID(), name: "Production", slug: "__production", kind: "production", url: previewUrl },
    { id: crypto.randomUUID(), name: "PR Preview", slug: "__pr_preview", kind: "pr_preview", url: null },
  ],
  createdAt: at, updatedAt: at,
};
const ASSERTION = "The GitHub integration is shown as Connected";
const test = {
  teamId, id: crypto.randomUUID(), title: "Open Project Integrations", enabled: true, platform: "web", settings: {},
  steps: [{ type: "act", title: "Open the Integrations page from the navigation bar" }, { type: "assert", title: ASSERTION }],
  projectId: project.id, projectUrl: project.url, projectName: project.name, createdAt: at, updatedAt: at,
};
await store.createProject(project);
await store.createTest(test);

const logs = [];
const worker = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], {
  env: { ...process.env, TEMPORAL_ADDRESS: address, QA_ARMY_DB: db, QA_ARMY_EVIDENCE_DIR: evidenceDir, QA_ARMY_WORK_DIR: join(state, "work"), QA_ARMY_DEVICE_SLOTS: String(PARALLEL) },
  stdio: ["ignore", "pipe", "pipe"],
});
worker.stdout.on("data", (d) => logs.push(String(d)));
worker.stderr.on("data", (d) => logs.push(String(d)));
const connection = await Connection.connect({ address });
const client = new WorkflowClient({ connection });
const stamp = Date.now().toString(36);

/** What the Run's e2e report and steps say about the claim's last moments. */
async function study(runId) {
  const steps = JSON.parse(new TextDecoder().decode((await evidence.get(teamId, runId, "steps.json"))?.bytes ?? new TextEncoder().encode("{}")));
  const report = JSON.parse(new TextDecoder().decode((await evidence.get(teamId, runId, "report.json"))?.bytes ?? new TextEncoder().encode("{}")));
  const row = (steps.steps ?? []).find((s) => s.type === "ASSERT" && s.title === ASSERTION) ?? null;
  const acts = row?.activities ?? [];
  const pixels = acts.filter((a) => a.command === "vision.pixels");
  const waitFor = acts.find((a) => a.kind === "assertion" && a.command === "agent.waitFor") ?? null;
  const asserts = acts.filter((a) => a.kind === "assertion" && a.command === "agent.assert");
  let input = 0, output = 0;
  for (const s of steps.steps ?? []) for (const a of s.activities ?? []) { input += a.tokens?.input ?? 0; output += a.tokens?.output ?? 0; }
  // The Web variant's settledOnWeb says so on the runner's log when it asserted once more after a lost screenshot.
  let recaptured = 0;
  for (const attempt of await readdir(join(state, "work", runId)).catch(() => [])) {
    const log = await readFile(join(state, "work", runId, attempt, "runner.log"), "utf8").catch(() => "");
    recaptured += (log.match(/qaarmy: waitFor lost its screenshot at the deadline/g) ?? []).length;
  }
  return {
    recaptured,
    stepStatus: row?.status ?? null,
    stepDurationMs: row?.durationMs ?? null,
    waitFor: waitFor ? { status: waitFor.status, degraded: waitFor.judgedFrom?.degraded ?? null, durationMs: waitFor.durationMs ?? null } : null,
    finalAssert: asserts.at(-1) ? { status: asserts.at(-1).status } : null,
    pixelsDenied: pixels.filter((a) => a.decision === "denied").map((a) => ({ code: a.code ?? null, msBeforeStepEnd: row ? row.startedAtMs + row.durationMs - a.startedAtMs : null })),
    pixelsAllowed: pixels.filter((a) => a.decision === "allowed").length,
    summary: row?.summary?.slice(0, 240) ?? null,
    tokens: { input, output },
    usd: input * PRICE.input + output * PRICE.output,
    e2e: { runner: report.run?.runner ?? null },
  };
}

const results = [];
let spent = 0;
try {
  for (let i = 0; i < RUNS; i += PARALLEL) {
    if (spent >= BUDGET) { console.log(`---- budget reached: USD ${spent.toFixed(3)} >= ${BUDGET}; stopping`); break; }
    const batch = [];
    for (let k = i; k < Math.min(RUNS, i + PARALLEL); k++) {
      const verificationId = `vrf-l1-settle-${TARGET}-${stamp}-${k + 1}`;
      const input = { actorId: "actor-pr-check-settle", deliveryHash: createHash("sha256").update(verificationId).digest("hex"), teamId, projectId: project.id, repo: "QA-army/pr-check-fixture", prNumber: TARGET === "good" ? 1 : 2, headSha, previewUrl, verificationId, attempt: 1, tests: [{ testId: test.id, revision: test.updatedAt, coverage: "regression" }] };
      const handle = await client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId: `prcheck/${verificationId}/1`, args: [input], workflowExecutionTimeout: "30 minutes" });
      batch.push({ k: k + 1, handle });
    }
    for (const { k, handle } of batch) {
      const summary = await handle.result();
      const item = summary.items[0];
      const facts = await study(item.runId);
      spent += facts.usd;
      const r = { n: k, workflowId: handle.workflowId, runId: item.runId, status: item.status, reason: item.reason?.slice(0, 200) ?? null, ...facts };
      results.push(r);
      console.log(`${String(k).padStart(2)} ${r.status.padEnd(7)} step ${r.stepStatus} waitFor ${r.waitFor?.status}/${r.waitFor?.degraded ?? "-"} denied ${JSON.stringify(r.pixelsDenied)} recaptured ${r.recaptured} USD ${r.usd.toFixed(3)}`);
    }
  }
} finally {
  worker.kill("SIGINT");
  await connection.close();
  server.close();
  await writeFile(join(out, "worker.log"), logs.join(""));
}
const count = (pred) => results.filter(pred).length;
const totals = {
  target: TARGET,
  runs: results.length,
  failed: count((r) => r.status === "FAILED"),
  errorPolicyDenied: count((r) => r.status === "ERROR" && /POLICY_DENIED/.test(r.reason ?? "")),
  errorOther: count((r) => r.status === "ERROR" && !/POLICY_DENIED/.test(r.reason ?? "")),
  passed: count((r) => r.status === "PASSED"),
  anyPixelsDenied: count((r) => r.pixelsDenied.length > 0),
  recaptured: count((r) => r.recaptured > 0),
  usd: Number(spent.toFixed(4)),
};
await writeFile(join(out, "settle-study.json"), JSON.stringify({ totals, results, test: { id: test.id }, state }, null, 2));
console.log(`\n${JSON.stringify(totals)}`);
// On the broken preview nothing may pass; on the good one nothing may fail.
process.exit(TARGET === "broken" ? (totals.passed > 0 ? 1 : 0) : (totals.failed > 0 ? 1 : 0));
