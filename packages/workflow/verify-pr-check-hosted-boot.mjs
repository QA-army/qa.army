// SPDX-License-Identifier: MIT
// E2E journey for the hosted PR check worker (HOSTED=1): it boots with every port injected from a
// ports module (fixtures/hosted/stub-ports.mjs here; the release owner's adapters in production), uses
// no local default, and serves prCheckWorkflow through the injected ports. No model and no browser:
// the stub admission refuses every Test (WALLET_EXHAUSTED), so no Run executes.
//
// Passes only when:
//   - HOSTED=1 without a ports module, without TEMPORAL_NAMESPACE, or with one port left out, stops at start
//   - the hosted worker reports every port injected and creates no local store or evidence directory
//   - a check resolves, admits and publishes through the injected ports (each call recorded by the
//     worker process, with its platform and arch), and the refused Test is ERROR with the port's code
//   - an over-cap check is refused up front and published through the injected port
//
//   TEMPORAL_ADDRESS, TEMPORAL_NAMESPACE   the Temporal service the worker and this journey use
//   QA_ARMY_E2E_ARTIFACT_DIR               where the receipt is written (default: a temp dir)
//   QA_ARMY_EXTERNAL_WORKER=1              the hosted worker runs elsewhere (e.g. a linux/arm64 container)
//                                          with QA_ARMY_STUB_PORTS_LOG pointing at QA_ARMY_STUB_PORTS_LOG here
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { Connection, WorkflowClient } from "@temporalio/client";

const here = dirname(fileURLToPath(import.meta.url));
const address = process.env.TEMPORAL_ADDRESS;
const namespace = process.env.TEMPORAL_NAMESPACE ?? "default";
if (!address) throw new Error("Set TEMPORAL_ADDRESS to a Temporal service for this journey");
const external = process.env.QA_ARMY_EXTERNAL_WORKER === "1";
const out = process.env.QA_ARMY_E2E_ARTIFACT_DIR ?? (await mkdtemp(join(tmpdir(), "qa-pr-check-hosted-")));
const state = process.env.QA_ARMY_STUB_STATE ?? (await mkdtemp(join(tmpdir(), "qa-pr-check-hosted-state-")));
await mkdir(out, { recursive: true });
const failures = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const portsLog = process.env.QA_ARMY_STUB_PORTS_LOG ?? join(state, "ports.jsonl");
const cwd = await mkdtemp(join(tmpdir(), "qa-pr-check-hosted-cwd-"));
const hostedEnv = (extra) => ({
  ...process.env, HOSTED: "1", TEMPORAL_ADDRESS: address, TEMPORAL_NAMESPACE: namespace,
  QA_ARMY_PORTS_MODULE: join(here, "fixtures/hosted/stub-ports.mjs"), QA_ARMY_STUB_PORTS_LOG: portsLog,
  QA_ARMY_STUB_STORE_DB: join(state, "store.db"), QA_ARMY_STUB_EVIDENCE_DIR: join(state, "evidence"), QA_ARMY_WORK_DIR: join(state, "work"),
  ...extra,
});
const run = (env, untilMs) => new Promise((done) => {
  const child = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], { cwd, env, stdio: ["ignore", "pipe", "pipe"] });
  let text = "";
  child.stdout.on("data", (d) => { text += d; });
  child.stderr.on("data", (d) => { text += d; });
  const timer = untilMs ? setTimeout(() => done({ child, code: null, text }), untilMs) : null;
  child.on("exit", (code) => { if (timer) clearTimeout(timer); done({ child, code, text }); });
});

const receipt = { mode: external ? "external worker" : "spawned worker", negatives: {} };
let worker = null;
const log = [];
if (!external) {
  for (const [name, env, expect] of [
    ["no ports module", hostedEnv({ QA_ARMY_PORTS_MODULE: "" }), /HOSTED=1: set QA_ARMY_PORTS_MODULE/],
    ["no namespace", hostedEnv({ TEMPORAL_NAMESPACE: "" }), /HOSTED=1: set TEMPORAL_NAMESPACE/],
    ["publishPrCheck left out", hostedEnv({ QA_ARMY_STUB_OMIT: "publishPrCheck" }), /missing port\(s\) publishPrCheck/],
    ["users left out", hostedEnv({ QA_ARMY_STUB_OMIT: "users" }), /missing port\(s\) users/],
  ]) {
    const r = await run(env, 30_000);
    const line = r.text.split("\n").find((l) => expect.test(l)) ?? r.text.slice(-300);
    receipt.negatives[name] = { exit: r.code, line: line.trim().slice(0, 240) };
    check(r.code !== 0 && r.code !== null && expect.test(r.text), `hosted worker refuses to start: ${name} (exit ${r.code}: ${line.trim().slice(0, 160)})`);
  }
  worker = spawn(process.execPath, [join(here, "src/pr-check-worker.ts")], { cwd, env: hostedEnv({}), stdio: ["ignore", "pipe", "pipe"] });
  worker.stdout.on("data", (d) => log.push(String(d)));
  worker.stderr.on("data", (d) => log.push(String(d)));
  for (let i = 0; i < 120 && !log.join("").includes("qa-army pr-check worker (hosted)"); i++) await new Promise((r) => setTimeout(r, 500));
  const describe = log.join("").split("\n").find((l) => l.startsWith("qa-army pr-check worker (hosted)")) ?? "";
  receipt.describe = describe;
  check(/store injected, evidence injected, admitPrCheckRun injected, resolvePrTarget injected, publishPrCheck injected, users none/.test(describe), `hosted worker boots with every port injected: ${describe.slice(describe.indexOf("ports:"))}`);
  check(!existsSync(join(cwd, ".qaarmy")), "no local default: the hosted worker created no .qaarmy store or evidence in its working directory");
}

const connection = await Connection.connect({ address });
const client = new WorkflowClient({ connection, namespace });
const stamp = Date.now().toString(36);
const sha = "a".repeat(40);
const base = { actorId: "actor-hosted-boot", deliveryHash: "d".repeat(64), teamId: "team-hosted-boot", projectId: "project-hosted-boot", repo: "QA-army/hosted-boot", prNumber: 1, headSha: sha, previewUrl: "http://127.0.0.1:9/", attempt: 1 };
try {
  const one = { ...base, verificationId: `vrf-hosted-boot-${stamp}`, tests: [{ testId: "test-hosted-1", revision: "r1", coverage: "regression" }] };
  const overCap = { ...base, verificationId: `vrf-hosted-boot-cap-${stamp}`, tests: Array.from({ length: 11 }, (_, i) => ({ testId: `t${i}`, revision: "r1", coverage: "regression" })) };
  const h1 = await client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId: `prcheck/${one.verificationId}/1`, args: [one], workflowExecutionTimeout: "5 minutes" });
  const h2 = await client.start("prCheckWorkflow", { taskQueue: "qaarmy-runs", workflowId: `prcheck/${overCap.verificationId}/1`, args: [overCap], workflowExecutionTimeout: "5 minutes" });
  const s1 = await h1.result();
  const s2 = await h2.result();
  await writeFile(join(out, "parent-history.json"), JSON.stringify(await h1.fetchHistory(), null, 1));
  await writeFile(join(out, "over-cap-parent-history.json"), JSON.stringify(await h2.fetchHistory(), null, 1));
  const calls = (await readFile(portsLog, "utf8").catch(() => "")).split("\n").filter(Boolean).map((l) => JSON.parse(l));
  const mine = calls.filter((c) => c.verificationId === one.verificationId || c.idempotencyKey?.includes(one.verificationId));
  const capCalls = calls.filter((c) => c.verificationId === overCap.verificationId);
  receipt.summary = s1; receipt.overCap = { aggregate: s2.aggregate, conclusion: s2.conclusion, reason: s2.items[0]?.reason }; receipt.portCalls = [...mine, ...capCalls];
  const hostOf = [...new Set(mine.map((c) => `${c.platform}/${c.arch}`))];
  receipt.workerPlatform = hostOf;
  check(mine.some((c) => c.port === "resolvePrTarget"), "resolvePrTarget went through the injected port");
  check(mine.some((c) => c.port === "admitPrCheckRun" && c.idempotencyKey === `pr:${one.verificationId}:test-hosted-1:1` && c.chargeable === true), `admitPrCheckRun went through the injected port with key pr:${one.verificationId}:test-hosted-1:1`);
  check(mine.filter((c) => c.port === "publishPrCheck").map((c) => c.phase).join(",") === "STARTED,TERMINAL", `publishPrCheck went through the injected port: ${mine.filter((c) => c.port === "publishPrCheck").map((c) => c.phase).join(",")}`);
  check(s1.items[0]?.status === "ERROR" && /^WALLET_EXHAUSTED/.test(s1.items[0]?.reason ?? "") && s1.conclusion === "failure", `the injected admission's refusal decides the Test: ${s1.items[0]?.status} ${s1.items[0]?.reason}`);
  check(s2.items.length === 11 && /^TOO_MANY_TESTS/.test(s2.items[0]?.reason ?? "") && capCalls.some((c) => c.port === "publishPrCheck" && c.phase === "TERMINAL"), `over-cap check refused up front and published through the injected port (${s2.conclusion})`);
  check(hostOf.length === 1, `every port call came from one worker process on ${hostOf.join(", ")}`);
} finally {
  if (worker) worker.kill("SIGINT");
  await connection.close();
  await writeFile(join(out, "worker.log"), log.join(""));
}
await writeFile(join(out, "hosted-boot.json"), JSON.stringify({ ...receipt, failures }, null, 2));
console.log(failures.length ? `\n${failures.length} check(s) failed; artifacts in ${out}` : `\nhosted worker boot journey passed (${receipt.workerPlatform?.join(", ")}); artifacts in ${out}`);
process.exit(failures.length ? 1 : 0);
