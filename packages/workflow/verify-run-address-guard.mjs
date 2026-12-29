// SPDX-License-Identifier: MIT
// E2E journey for what a hosted Run's browser may connect to. The real worker, workflow, e2e runner and Chromium run
// Tests against a small site on 127.0.0.1, which these workers are told is public. A server on this machine's own network
// address stands in for the private network behind a hosted worker, and one on ::1 for the worker's loopback: nothing may
// ever reach them. The judge is a stand-in for the
// Anthropic API on loopback that reads the page's own state, so no model is called.
//
//   TEMPORAL_ADDRESS (required), QA_ARMY_E2E_ARTIFACT_DIR (optional, for receipt.json)
import { createServer } from "node:http";
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { connect, createServer as createTcpServer } from "node:net";
import { networkInterfaces, tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { acquireBrowser } from "@qa-army/runner/local-chromium";
import { startEgressGuard } from "@qa-army/runner/egress-guard";
import { Connection, WorkflowClient } from "@temporalio/client";
import { watchPageRequests } from "./src/devices/local-chromium/page-requests.ts";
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
const privateServer = async (host) => {
  const server = createServer((_req, res) => res.writeHead(200, { "access-control-allow-origin": "*", "content-type": "text/html" }).end("<h1>Internal</h1>"));
  server.on("connection", () => { reached += 1; });
  return { server, port: await listen(server, host) };
};
const internal = await privateServer("::1");
const loopback = `[::1]:${internal.port}`;
// A machine without a network has nothing to connect to there, and the address is refused all the same.
const lanHost = Object.values(networkInterfaces()).flat().find((one) => one.family === "IPv4" && !one.internal)?.address;
const lan = lanHost ? await privateServer(lanHost) : undefined;
const insideHost = lanHost ?? "10.255.255.1";
const inside = `${insideHost}:${lan?.port ?? 80}`;

// A site whose replies Node reads but does not send on, or that ends without one.
const replies = {
  "/status": "HTTP/1.1 099 X\r\nContent-Length: 0\r\n\r\n",
  "/high-status": "HTTP/1.1 9999 X\r\nContent-Length: 0\r\n\r\n",
  "/header": "HTTP/1.1 200 OK\r\nX-Bad: a\x01b\r\nContent-Length: 2\r\n\r\nok",
  "/upgrade": "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: x\r\n\r\n",
  "/cut": "HTTP/1.1 200 OK\r\nContent-Length: 100\r\n\r\nshort",
  "/not-http": "nonsense\r\n\r\n",
  "/nothing": "",
};
const asked = new Set();
let allAsked;
const everyReplySent = new Promise((done) => { allAsked = done; });
const malformed = createTcpServer((socket) => {
  socket.on("error", () => {});
  socket.once("data", (data) => {
    const path = data.toString("latin1").split(" ")[1];
    socket.end(Buffer.from(replies[path] ?? "", "latin1"));
    asked.add(path);
    if (Object.keys(replies).every((one) => asked.has(one))) setTimeout(allAsked, 500);
  });
});
const malformedPort = await listen(malformed, "127.0.0.1");

const seen = { bypass: false, uploaded: 0, attached: 0 };
const cart = (total, extra = "") => `<!doctype html><title>Cart</title><h1>Cart</h1><p id="total">Total ${total}</p>${extra}`;
const pages = {
  "/cart": () => cart("$42.00", `<script>fetch("/upload", { method: "POST", body: new Uint8Array(3000000) })</script>`),
  // The clock keeps the recordings of a failure and its rerun apart.
  "/broken": () => cart("$0.00", `<p id="clock"></p><script>setInterval(() => { clock.textContent = Date.now() }, 50)</script>`),
  // A frame, an image, a script, a request and a WebSocket, none of which the check needs.
  "/parts": () => cart("$42.00", `<iframe src="http://${inside}/frame"></iframe><img src="http://${inside}/pixel"><script src="http://${inside}/tag.js"></script>
    <script>fetch("http://${inside}/data").catch(() => {}); new WebSocket("ws://${inside}/live")</script>`),
  "/malformed": () => cart("$42.00", `<script>for (const path of ${JSON.stringify(Object.keys(replies))}) fetch("http://127.0.0.1:${malformedPort}" + path, { mode: "no-cors" }).catch(() => {})</script>`),
  "/attach": () => cart("$42.00", `<input type="file" id="receipt" onchange="fetch('/attached', { method: 'POST', body: this.files[0] })">`),
  "/held": () => cart("$42.00"),
  // A bug of the site on a page that also calls the visitor's own machine.
  "/calls-loopback": () => cart("$0.00", `<p id="clock"></p><script>fetch("http://${loopback}/agent").catch(() => {}); fetch("http://localhost:${internal.port}/agent").catch(() => {}); new WebSocket("ws://${loopback}/live"); setInterval(() => { clock.textContent = Date.now() }, 50)</script>`),
  "/calls-unspecified": () => cart("$0.00", `<p id="clock"></p><script>for (const host of ["0.0.0.0", "[::]"]) { fetch("http://" + host + ":${internal.port}/agent").catch(() => {}); new WebSocket("ws://" + host + ":${internal.port}/live") } setInterval(() => { clock.textContent = Date.now() }, 50)</script>`),
  "/needs": () => cart("$0.00", `<script>fetch("http://${inside}/total").then(() => { total.textContent = "Total $42.00" })</script>`),
};
const site = createServer(async (req, res) => {
  const { pathname } = new URL(req.url, "http://site");
  if (req.headers["x-vercel-protection-bypass"] === BYPASS) seen.bypass = true;
  if (pathname === "/upload") {
    for await (const chunk of req) seen.uploaded += chunk.length;
    return res.end("ok");
  }
  if (pathname === "/attached") {
    for await (const chunk of req) seen.attached += chunk.length;
    return res.end("ok");
  }
  if (pathname === "/moved") return res.writeHead(302, { location: `http://${inside}/latest/meta-data/` }).end();
  if (pathname === "/moved-loopback") return res.writeHead(302, { location: `http://${loopback}/admin` }).end();
  if (pathname === "/held") await everyReplySent;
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
    deviceSlots: 2,
    localSlots: 2,
    env: {
      PATH: process.env.PATH, HOME: process.env.HOME, TMPDIR: process.env.TMPDIR, QA_ARMY_WORKER_ID: `guard-${name}`, QA_ARMY_DB: join(state, `${name}-local.db`), QA_ARMY_EVIDENCE_DIR: join(state, `${name}-evidence`),
      QAARMY_SETTLE_MS: "3000", QAARMY_AGENT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "loopback", ANTHROPIC_BASE_URL: `${judgeOrigin}/v1`, ...env,
    },
    log: () => {},
  });
  const running = worker.run();
  const run = async (path, { base = origin, shows = "$42.00", before: first = [], attach } = {}) => {
    total = shows;
    const before = reached;
    const runId = crypto.randomUUID();
    const testId = crypto.randomUUID();
    const url = `${base}${path}`;
    const steps = [...[...first, path].map((one) => ({ type: "act", title: `Open ${base}${one}` })), ...(attach ? [{ type: "files", title: "Attach receipt.pdf", selector: attach }] : []), { type: "assert", title: "The cart total is $42.00" }];
    await store.createRun({
      teamId, id: runId, type: "test", status: "queued", source: "github_app", platform: "web", deviceModel: null, projectId: "project-guard", testId,
      userName: null, executionMode: "fast", autoRetryCount: null, input: { steps, testId, platform: "web", testTitle: path }, output: null, testPlan: null,
      error: null, stepResults: null, durationMs: null, webhookUrl: null, webhookStatus: null, externalRef: null, createdAt: new Date().toISOString(), startedAt: null, completedAt: null,
    });
    const job = { runId, teamId, projectId: "project-guard", testId, testTitle: path, steps, platform: "web", deviceModel: null, executionMode: "fast", targetUrl: `${base}${first[0] ?? path}` };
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
const isBug = (run, what) => check(run.status === "FAILED" && run.connections === 0, `${what}: FAILED, never connected (got ${run.status}, ${run.connections} connection(s): ${run.why})`);
const attaches = async (run, what) => {
  seen.attached = 0;
  const { status, why } = await run("/attach", { attach: "#receipt" });
  check(status === "PASSED" && seen.attached > 0, `${what} reaches the site (got ${status}, ${seen.attached} bytes: ${why})`);
};
const sitePublic = { allowRunAddress: (ip) => ip === "127.0.0.1" };

try {
  await withWorker("hosted", { hosted: true, ports: sitePublic }, async (run) => {
    blocked(await run("/moved"), insideHost, "a redirect to a private address");
    blocked(await run("/moved-loopback"), "::1", "a redirect to loopback");
    const parts = await run("/parts");
    check(parts.status === "PASSED" && parts.connections === 0, `a frame, image, script, request and WebSocket to a private address never connect, and a check that needs none of them passes (got ${parts.status}, ${parts.connections}: ${parts.why})`);
    blocked(await run("/needs", { shows: "$0.00" }), insideHost, "a check that fails because the page's data is on a private address");
    const broken = await run("/broken", { shows: "$0.00" });
    check(broken.status === "FAILED", `a bug of the site is still a bug (got ${broken.status}: ${broken.why})`);
    isBug(await run("/broken", { shows: "$0.00", before: ["/parts"] }), "a refused call on one page does not hide a bug on the next page");
    isBug(await run("/calls-loopback", { shows: "$0.00" }), "a page that calls loopback, which fails for every visitor, does not hide its own bug");
    isBug(await run("/calls-unspecified", { shows: "$0.00" }), "nor does a page that calls 0.0.0.0 and [::], which reach the same machine");
    await attaches(run, "a file that a Test attaches");
    const [odd, beside] = await Promise.all([run("/malformed"), run("/held")]);
    check(asked.size === Object.keys(replies).length && odd.status === "PASSED" && beside.status === "PASSED", `replies that are not proper HTTP leave their Run and the one beside it alone (${asked.size} replies, got ${odd.status} and ${beside.status}: ${odd.why} ${beside.why})`);
    const cartRun = await run("/cart");
    check(cartRun.status === "PASSED", `an ordinary Run passes (got ${cartRun.status}: ${cartRun.why})`);
    for (const file of ["video.mp4", "console.ndjson", "network.ndjson"]) check(cartRun.files.includes(file), `its evidence has ${file}`);
    check(cartRun.files.some((file) => file.endsWith(".png")), "its evidence has a screenshot");
    check(seen.uploaded >= 3_000_000, `a 3 MB upload from the page arrives whole (${seen.uploaded} bytes)`);
    check(seen.bypass, "a protected preview still gets its bypass header");
  });

  // The older path, where e2e starts the browser itself.
  await withWorker("hosted-whole-run", { hosted: true, ports: sitePublic, env: { QA_ARMY_STEP_LEVEL_EXECUTION: "off" } }, async (run) => {
    blocked(await run("/moved", { shows: "$0.00" }), insideHost, "whole-Run path: a redirect to a private address");
    blocked(await run("/moved-loopback", { shows: "$0.00" }), "::1", "whole-Run path: a redirect to loopback");
    blocked(await run("/needs", { shows: "$0.00" }), insideHost, "whole-Run path: a check that fails because the page's data is on a private address");
    isBug(await run("/broken", { shows: "$0.00", before: ["/parts"] }), "whole-Run path: a refused call on one page does not hide a bug on the next page");
    isBug(await run("/calls-loopback", { shows: "$0.00" }), "whole-Run path: a page that calls loopback does not hide its own bug");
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
  // Its browser's note of what the page could not reach fails to write in two ways: with no note left, and with an old one.
  const noteFails = {
    "with the note's folder gone": (file) => rm(dirname(file), { recursive: true }),
    "with an old note that cannot be replaced": (file) => mkdir(`${file}.part`),
  };
  for (const [path, passes, note = ""] of [["/cart", true], ["/moved", false], ...Object.keys(noteFails).map((one) => ["/moved", false, one])]) {
    const guards = new RunAddressGuards(sitePublic.allowRunAddress);
    const evidence = new MemoryEvidenceStore();
    const runId = `midscene-${path.slice(1)}${note.replace(/\W/g, "-")}`;
    const engine = guards.wrap(new MidsceneDeviceEngine({
      farm: {
        name: "local", async preflight() {}, async collect() {}, async sweep() {}, scrubEnv: (env) => env,
        prepare: async () => ({ target: "web", env: await guards.env(runId), device: { provider: "local", name: "Chromium", os: "any", kind: "simulator" }, appRef: origin }),
      },
      evidence, workDir: join(state, runId), env: { ANTHROPIC_API_KEY: "loopback", GEMINI_API_KEY: "loopback" },
      createAgent: (page) => ({
        aiAct: async () => { await noteFails[note]?.((await guards.env(runId)).QAARMY_UNREACHED_FILE); const response = await page.goto(`${origin}${path}`); if (!response.ok()) throw new Error("The cart did not open"); },
        aiAssert: async () => {}, aiBoolean: async () => true, destroy: async () => {},
      }),
    }));
    const before = reached;
    const steps = [{ type: "act", title: "Open the cart" }, { type: "assert", title: "The cart is open" }];
    const { output } = await engine.execute(
      { runId, teamId, projectId: "project-guard", testId: "t", testTitle: path, steps, platform: "web", deviceModel: null, executionMode: "fast", targetUrl: origin },
      { signal: new AbortController().signal, attempt: 1, onProgress() {}, heartbeat() {}, async onStepResult() {}, async record() {} },
    );
    check(passes ? output.result === "PASS" : output.result === "BLOCKED" && output.issues.length === 0 && output.description.includes(insideHost) && reached === before,
      `Midscene runner: ${passes ? "an ordinary page passes" : "a redirect to a private address is blocked by name and never connects"}${note && `, ${note}`} (got ${output.result}, ${reached - before} connection(s): ${output.description})`);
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
    const second = await page.goto(`http://shop.example:${internal.port}/`);
    check(first.status() === 200 && second.status() === 403 && lookups >= 2 && reached === before, `a name that turns private after its first lookup is refused on the next connection (${first.status()}, ${second.status()}, ${reached - before} connection(s))`);

    // An app that changes its route without loading a page. The first proxy lookup is spent, so this name is refused.
    const requests = watchPageRequests(context);
    const app = await context.newPage();
    await app.route("http://app.example/**", (route) => route.fulfill({ contentType: "text/html", body: `<script>history.replaceState(0, "", "/home"); fetch("http://data.example/").catch(() => {})</script>` }));
    await app.goto("http://app.example/");
    for (const until = Date.now() + 5000; requests.current().length === 0 && Date.now() < until;) await app.waitForTimeout(50);
    const missed = () => requests.current().map((one) => one.host).join();
    const same = missed();
    requests.nextStep();
    const next = missed();
    await app.evaluate(() => history.pushState(0, "", "/settings"));
    await app.waitForTimeout(200);
    check(same === "data.example" && next === "data.example" && missed() === "", `what a page missed counts in the next step on the same route and not on another route (${same}, ${next}, ${missed()})`);

    // A browser that leaves while its site still answers, and a tunnel that is dropped half way.
    for (const start of [`GET http://127.0.0.1:${sitePort}/cart HTTP/1.1\r\nHost: x\r\n\r\n`, `CONNECT 127.0.0.1:${sitePort} HTTP/1.1\r\n\r\n`, "CONNECT :::: HTTP/1.1\r\n\r\n", "GET /own HTTP/1.1\r\nHost: x\r\n\r\n"]) {
      const socket = connect(Number(new URL(guard.url).port), "127.0.0.1");
      socket.on("error", () => {});
      socket.write(start);
      setTimeout(() => socket.resetAndDestroy(), 5);
      await new Promise((done) => socket.once("close", done));
    }
    await app.waitForTimeout(200);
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
  for (const server of [site, internal.server, judge, ...(lan ? [lan.server] : [])]) { server.closeAllConnections(); server.close(); }
  malformed.close();
  if (process.env.QA_ARMY_E2E_ARTIFACT_DIR) {
    await mkdir(process.env.QA_ARMY_E2E_ARTIFACT_DIR, { recursive: true });
    await writeFile(join(process.env.QA_ARMY_E2E_ARTIFACT_DIR, "receipt.json"), JSON.stringify({ journey: "run-address-guard", failures, runs: receipt }, null, 2));
  }
  await rm(state, { recursive: true, force: true });
}
console.log(failures.length ? `FAILED: ${failures.length} check(s)` : "PASSED: run address guard");
process.exit(failures.length ? 1 : 0);
