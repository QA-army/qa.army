// SPDX-License-Identifier: MIT
// E2E journey for what a hosted Run's browser may connect to. The real worker, workflow, e2e runner and Chromium run
// Tests against a small site on 127.0.0.1, which these workers are told is public. A second server on ::1 stands in
// for the private network behind a hosted worker: nothing may ever reach it. The judge is a stand-in for the
// Anthropic API on loopback that reads the page's own state, so no model is called.
//
//   TEMPORAL_ADDRESS (required), QA_ARMY_E2E_ARTIFACT_DIR (optional, for receipt.json)
import { createServer } from "node:http";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { acquireBrowser } from "@qa-army/runner/local-chromium";
import { startEgressGuard } from "@qa-army/runner/egress-guard";
import { Connection, WorkflowClient } from "@temporalio/client";
import { isPublicAddress, RunAddressGuards } from "./src/devices/local-chromium/run-address-guard.ts";
import { createPrCheckWorker } from "./src/pr-check-worker-factory.ts";
import { MemoryEvidenceStore } from "./src/runs/evidence.ts";
import { MidsceneDeviceEngine } from "./src/runs/midscene/engine.ts";
import { SqliteStore } from "./src/store/sqlite.ts";
import { RUNS_QUEUE, WORKFLOW_TYPE } from "./src/temporal/shared.ts";

const address = process.env.TEMPORAL_ADDRESS;
if (!address) throw new Error("Set TEMPORAL_ADDRESS to a Temporal service for this journey");
const state = await realpath(await mkdtemp(join(tmpdir(), "qa-address-guard-")));
const failures = [];
const receipt = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const listen = (server, host) => new Promise((done, fail) => { server.once("error", fail); server.listen(0, host, () => done(server.address().port)); });
const BYPASS = "a".repeat(32);

// The private network: every connection counts, whatever it asks for.
let reached = 0;
const internal = createServer((_req, res) => res.writeHead(200, { "access-control-allow-origin": "*", "content-type": "text/html" }).end("<h1>Internal</h1>"));
internal.on("connection", () => { reached += 1; });
const inside = `[::1]:${await listen(internal, "::1")}`;

const seen = { bypass: false, uploaded: 0 };
const cart = (total, extra = "") => `<!doctype html><title>Cart</title><h1>Cart</h1><p id="total">Total ${total}</p>${extra}`;
const pages = {
  "/cart": () => cart("$42.00", `<script>fetch("/upload", { method: "POST", body: new Uint8Array(3000000) })</script>`),
  // The clock keeps the recordings of a failure and its rerun apart.
  "/broken": () => cart("$0.00", `<p id="clock"></p><script>setInterval(() => { clock.textContent = Date.now() }, 50)</script>`),
  // A frame, an image, a script, a request and a WebSocket, none of which the check needs.
  "/parts": () => cart("$42.00", `<iframe src="http://${inside}/frame"></iframe><img src="http://${inside}/pixel"><script src="http://${inside}/tag.js"></script>
    <script>fetch("http://${inside}/data").catch(() => {}); new WebSocket("ws://${inside}/live")</script>`),
  "/needs": () => cart("$0.00", `<script>fetch("http://${inside}/total").then(() => { total.textContent = "Total $42.00" })</script>`),
};
const site = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://site");
  if (req.headers["x-vercel-protection-bypass"] === BYPASS) seen.bypass = true;
  if (pathname === "/upload") {
    for await (const chunk of req) seen.uploaded += chunk.length;
    return res.end("ok");
  }
  if (pathname === "/moved") return res.writeHead(302, { location: `http://${inside}/latest/meta-data/` }).end();
  if (!pages[pathname]) return res.writeHead(404).end();
  res.writeHead(200, { "content-type": "text/html" }).end(pages[pathname]());
});
const sitePort = await listen(site, "127.0.0.1");
const origin = `http://127.0.0.1:${sitePort}`;

// The judge holds the check when the page of the Run in progress shows the right total.
let total = "$42.00";
const judge = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const holds = total === "$42.00";
  const answer = { protocolVersion: "agent-judgment-2", explanation: `The total is ${total}`, verdict: holds ? "holds" : "fails" };
  const tool = body.tools?.[0]?.name;
  const content = tool ? [{ type: "tool_use", id: "toolu_1", name: tool, input: answer }] : [{ type: "text", text: JSON.stringify(answer) }];
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
    id: "msg_1", type: "message", role: "assistant", model: body.model, content, stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
  }));
});
const judgeOrigin = `http://127.0.0.1:${await listen(judge, "127.0.0.1")}`;

const teamId = "team-address-guard";
const connection = await Connection.connect({ address });
const client = new WorkflowClient({ connection });

/** One worker at a time, as its queues are the product's own. */
async function withWorker(name, { hosted, ports = {}, env = {} }, use) {
  const store = new SqliteStore(join(state, `${name}.db`));
  const evidence = new MemoryEvidenceStore();
  const worker = await createPrCheckWorker({
    hosted,
    ports: {
      store, evidence, users: null,
      admitPrCheckRun: async () => { throw new Error("not used"); },
      resolvePrTarget: async () => { throw new Error("not used"); },
      publishPrCheck: async () => ({ published: true, checkRunId: "1", detail: "ok" }),
      resolvePreviewHeaders: async ({ targetUrl }) => ({ targetOrigin: new URL(targetUrl).origin, vercelBypassSecret: BYPASS }),
      ...ports,
    },
    temporal: { address, namespace: "default" },
    workDir: join(state, name),
    deviceSlots: 1,
    localSlots: 1,
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, QA_ARMY_WORKER_ID: `guard-${name}`, QA_ARMY_DB: join(state, `${name}-local.db`), QA_ARMY_EVIDENCE_DIR: join(state, `${name}-evidence`),
      QAARMY_SETTLE_MS: "3000", QAARMY_AGENT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "loopback", ANTHROPIC_BASE_URL: `${judgeOrigin}/v1`, ...env,
    },
    log: () => {},
  });
  const running = worker.run();
  const run = async (path, { base = origin, shows = "$42.00" } = {}) => {
    total = shows;
    const before = reached;
    const runId = crypto.randomUUID();
    const testId = crypto.randomUUID();
    const url = `${base}${path}`;
    const steps = [{ type: "act", title: `Open ${url}` }, { type: "assert", title: "The cart total is $42.00" }];
    await store.createRun({
      teamId, id: runId, type: "test", status: "queued", source: "github_app", platform: "web", deviceModel: null, projectId: "project-guard", testId,
      userName: null, executionMode: "fast", autoRetryCount: null, input: { steps, testId, platform: "web", testTitle: path }, output: null, testPlan: null,
      error: null, stepResults: null, durationMs: null, webhookUrl: null, webhookStatus: null, externalRef: null, createdAt: new Date().toISOString(), startedAt: null, completedAt: null,
    });
    const job = { runId, teamId, projectId: "project-guard", testId, testTitle: path, steps, platform: "web", deviceModel: null, executionMode: "fast", targetUrl: url };
    const handle = await client.start(WORKFLOW_TYPE, { taskQueue: RUNS_QUEUE, workflowId: `guard-${runId}`, args: [{ teamId, runId, job }] });
    await handle.result();
    const record = await store.getRun(teamId, runId);
    const result = {
      worker: name, path: url.replace(String(sitePort), "PORT"), status: record.statusStamp.status, connections: reached - before,
      issues: record.output?.issues?.length ?? 0, why: record.output?.description ?? record.error?.message ?? "",
      files: (await evidence.list(teamId, runId)).map((file) => file.name),
    };
    receipt.push(result);
    return result;
  };
  try {
    await use(run);
  } finally {
    worker.shutdown();
    await running.catch(() => {});
  }
}

const blocked = (run, host, what) =>
  check(run.status === "ERROR" && run.connections === 0 && run.issues === 0 && run.why.includes(host), `${what}: ERROR naming ${host}, no bug, never connected (got ${run.status}, ${run.connections} connection(s), ${run.issues} bug(s): ${run.why})`);
const sitePublic = { allowRunAddress: (ip) => ip === "127.0.0.1" };

try {
  await withWorker("hosted", { hosted: true, ports: sitePublic }, async (run) => {
    blocked(await run("/moved"), "::1", "a redirect to a private address");
    const parts = await run("/parts");
    check(parts.status === "PASSED" && parts.connections === 0, `a frame, image, script, request and WebSocket to a private address never connect, and a check that needs none of them passes (got ${parts.status}, ${parts.connections}: ${parts.why})`);
    blocked(await run("/needs", { shows: "$0.00" }), "::1", "a check that fails because the page's data is on a private address");
    const broken = await run("/broken", { shows: "$0.00" });
    check(broken.status === "FAILED", `a bug of the site is still a bug (got ${broken.status}: ${broken.why})`);
    const cartRun = await run("/cart");
    check(cartRun.status === "PASSED", `an ordinary Run passes (got ${cartRun.status}: ${cartRun.why})`);
    for (const file of ["video.mp4", "console.ndjson", "network.ndjson"]) check(cartRun.files.includes(file), `its evidence has ${file}`);
    check(cartRun.files.some((file) => file.endsWith(".png")), "its evidence has a screenshot");
    check(seen.uploaded >= 3_000_000, `a 3 MB upload from the page arrives whole (${seen.uploaded} bytes)`);
    check(seen.bypass, "a protected preview still gets its bypass header");
  });

  // The older path, where e2e starts the browser itself.
  await withWorker("hosted-whole-run", { hosted: true, ports: sitePublic, env: { QA_ARMY_STEP_LEVEL_EXECUTION: "off" } }, async (run) => {
    blocked(await run("/moved", { shows: "$0.00" }), "::1", "whole-Run path: a redirect to a private address");
    const parts = await run("/parts");
    check(parts.status === "PASSED" && parts.connections === 0, `whole-Run path: parts of a page on a private address never connect (got ${parts.status}, ${parts.connections}: ${parts.why})`);
    const cartRun = await run("/cart");
    check(cartRun.status === "PASSED" && cartRun.files.includes("video.mp4"), `whole-Run path: an ordinary Run passes with its video (got ${cartRun.status}: ${cartRun.why})`);
  });

  // With no rule of its own a hosted worker allows the public internet only, so this site is out of reach by address and by name.
  await withWorker("hosted-default", { hosted: true }, async (run) => {
    blocked(await run("/cart"), "127.0.0.1", "loopback by address");
    blocked(await run("/cart", { base: `http://shop.localhost:${sitePort}` }), "shop.localhost", "a name that resolves to loopback");
  });

  await withWorker("self-hosted", { hosted: false }, async (run) => {
    const local = await run("/cart", { base: `http://localhost:${sitePort}` });
    check(local.status === "PASSED", `a self-hosted worker still tests localhost (got ${local.status}: ${local.why})`);
    const parts = await run("/parts");
    check(parts.status === "PASSED" && parts.connections > 0, `and still reaches its own network (${parts.connections} connection(s))`);
  });

  // The Midscene runner, which starts its own Chromium. Its agent is a stand-in that only opens the page.
  for (const [path, passes] of [["/cart", true], ["/moved", false]]) {
    const guards = new RunAddressGuards(sitePublic.allowRunAddress);
    const evidence = new MemoryEvidenceStore();
    const runId = `midscene-${path.slice(1)}`;
    const engine = guards.wrap(new MidsceneDeviceEngine({
      farm: {
        name: "local", async preflight() {}, async collect() {}, async sweep() {}, scrubEnv: (env) => env,
        prepare: async () => ({ target: "web", env: { QAARMY_PROXY_SERVER: await guards.proxyServer(runId) }, device: { provider: "local", name: "Chromium", os: "any", kind: "simulator" }, appRef: origin }),
      },
      evidence, workDir: join(state, runId), env: { ANTHROPIC_API_KEY: "loopback", GEMINI_API_KEY: "loopback" },
      createAgent: (page) => ({
        aiAct: async () => { const response = await page.goto(`${origin}${path}`); if (!response.ok()) throw new Error("The cart did not open"); },
        aiAssert: async () => {}, aiBoolean: async () => true, destroy: async () => {},
      }),
    }));
    const before = reached;
    const steps = [{ type: "act", title: "Open the cart" }, { type: "assert", title: "The cart is open" }];
    const { output } = await engine.execute(
      { runId, teamId, projectId: "project-guard", testId: "t", testTitle: path, steps, platform: "web", deviceModel: null, executionMode: "fast", targetUrl: origin },
      { signal: new AbortController().signal, attempt: 1, onProgress() {}, heartbeat() {}, async onStepResult() {}, async record() {} },
    );
    check(passes ? output.result === "PASS" : output.result === "BLOCKED" && output.issues.length === 0 && output.description.includes("::1") && reached === before,
      `Midscene runner: ${passes ? "an ordinary page passes" : "a redirect to a private address is blocked by name and never connects"} (got ${output.result}, ${reached - before} connection(s): ${output.description})`);
  }

  // A name that is public when first asked and private from then on.
  let lookups = 0;
  const guard = await startEgressGuard({ allowAddress: sitePublic.allowRunAddress, resolve: async () => [(lookups += 1) === 1 ? "127.0.0.1" : "::1"] });
  let context;
  const browser = await acquireBrowser(join(state, "rebind"), { runId: "r", attemptId: "a", workspaceId: "w", projectId: "p" }, { proxyServer: guard.url, onContext: (c) => { context = c; } });
  try {
    const before = reached;
    const page = await context.newPage();
    const first = await page.goto(`http://shop.example:${sitePort}/cart`);
    const second = await page.goto(`http://shop.example:${inside.split(":").at(-1)}/`);
    check(first.status() === 200 && second.status() === 403 && lookups >= 2 && reached === before, `a name that turns private after its first lookup is refused on the next connection (${first.status()}, ${second.status()}, ${reached - before} connection(s))`);
  } finally {
    await browser.release("ok");
    await guard.close();
  }

  const refusedAddresses = ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.169.254", "172.31.0.1", "192.168.1.1", "198.18.0.1", "224.0.0.1", "255.255.255.255",
    "::", "::1", "::ffff:10.0.0.1", "::ffff:a9fe:a9fe", "64:ff9b::a00:1", "fc00::1", "fd00:ec2::254", "fe80::1", "fe80::1%en0", "ff02::1", "2001:db8::1", "2002:a00:1::", "not-an-address"];
  const wrong = [...refusedAddresses.filter(isPublicAddress), ...["1.1.1.1", "8.8.8.8", "172.32.0.1", "2606:4700:4700::1111", "2a00:1450::1"].filter((ip) => !isPublicAddress(ip))];
  check(wrong.length === 0, `the rule tells public from private addresses (wrong: ${wrong.join(", ") || "none"})`);
} finally {
  await connection.close();
  for (const server of [site, internal, judge]) { server.closeAllConnections(); server.close(); }
  if (process.env.QA_ARMY_E2E_ARTIFACT_DIR) {
    await mkdir(process.env.QA_ARMY_E2E_ARTIFACT_DIR, { recursive: true });
    await writeFile(join(process.env.QA_ARMY_E2E_ARTIFACT_DIR, "receipt.json"), JSON.stringify({ journey: "run-address-guard", failures, runs: receipt }, null, 2));
  }
  await rm(state, { recursive: true, force: true });
}
console.log(failures.length ? `FAILED: ${failures.length} check(s)` : "PASSED: run address guard");
process.exit(failures.length ? 1 : 0);
