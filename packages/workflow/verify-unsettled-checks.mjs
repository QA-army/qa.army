// SPDX-License-Identifier: MIT
// E2E journey for checks the judge could not pass from the one screen it was shown. The real E2eStepRunner opens a
// small site on loopback in real Chromium and judges each check through the real e2e runner. By default the judge is
// a stand-in for the Anthropic API on loopback that knows only what it is sent: it settles a claim from the addresses
// and positions of the screens in the request, and can't settle what no screen covers.
//
//   QA_ARMY_UNSETTLED_JUDGE=live  use the configured models instead (lib/agent.ts), which read the screens themselves
//   QA_ARMY_E2E_ARTIFACT_DIR (optional, for receipt.json)
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalChromiumSessionManager } from "./src/devices/local-chromium/session-manager.ts";
import { E2eStepRunner } from "./src/runs/e2e/step-runner.ts";
import { MemoryEvidenceStore } from "./src/runs/evidence.ts";

const live = process.env.QA_ARMY_UNSETTLED_JUDGE === "live";
const here = dirname(fileURLToPath(import.meta.url));
const workDir = await mkdtemp(join(tmpdir(), "qa-unsettled-"));
const failures = [];
const receipt = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${server.address().port}`)));

const TOKEN = "private-to-this-visitor";
const PASSWORD = "shown-in-the-clear-1";
const text = (title, body) => `<h1>${title}</h1><p>${body}</p>`;
const PAGES = {
  "/privacy": text("Privacy policy", "We keep your email address for as long as you have an account, and never sell it.") + `<script>history.replaceState(null, "", "/privacy?session=${TOKEN}")</script>`,
  "/terms": text("Terms of service", "You may use this service as long as you follow these terms."),
  "/long": `${text("Delivery", "How we deliver your order.")}<div style="height:2600px"></div><h2>Refunds</h2><p>Refunds arrive within 14 days.</p>`,
  "/cart": text("Your cart", "2 candles, $20 each.<br><b>Total: $45</b>"),
  "/account": `${text("Your account", "Signed in.")}<label>Password <input type="text" value="${PASSWORD}"></label>`,
  "/error": text("500 Internal Server Error", "Something went wrong on our side."),
};
const site = createServer((req, res) => {
  const path = new URL(req.url, "http://site").pathname;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><title>Candle shop</title><body style="font:20px sans-serif">${PAGES[path] ?? text("Candle shop", "Welcome.")}`);
});

const CHECKS = {
  pages: "The Privacy policy page and the Terms of service page each load with their own heading and readable text.",
  brokenPages: "The Privacy policy page, the page at /error and the Terms of service page each load with their own heading and no error message.",
  below: "The page says that refunds arrive within 14 days.",
  wrong: "The cart total for 2 candles at $20 each is $40.",
  unseen: "The confirmation email for the order arrives with the right total.",
  record: "Record what the cart page shows.",
  unproven: "The cart lists a gift note.",
  loading: "The Privacy policy page shows its table of contents.",
  outage: "The cart page has a checkout button.",
  secret: "The account page shows the date the account was made.",
};

// What the stand-in answers: `first` from the last screen alone, `second` from the numbered screens of the second look.
const at = (screens, path, when) => screens.filter((s) => s.path === path && (!when || s.when === when)).map((s) => s.n);
const loaded = (screens, path) => ({ claim: `${path} loads`, reason: `${path} shows its heading.`, screens: at(screens, path), verdict: at(screens, path).length ? "holds" : "unknown" });
const one = (verdict, screens, reason) => [{ claim: "the check", reason, screens, verdict }];
const ANSWERS = {
  pages: { first: "inconclusive", second: (s) => [loaded(s, "/privacy"), loaded(s, "/terms")] },
  brokenPages: { first: "inconclusive", second: (s) => [loaded(s, "/privacy"), { claim: "/error loads", reason: "It shows a 500 error.", screens: at(s, "/error"), verdict: "fails" }, loaded(s, "/terms")] },
  below: { first: "fails", second: (s) => one("holds", s.filter((x) => x.scrolled === 100).map((x) => x.n), "The Refunds section says 14 days.") },
  wrong: { first: "fails", second: (s) => one("fails", at(s, "/cart", "now"), "The cart shows a total of $45, not $40.") },
  unseen: { first: "fails", second: () => one("unknown", [], "No screen shows an inbox.") },
  record: { first: "inconclusive", second: (s) => one("no_expectation", at(s, "/cart"), "Two candles and a total.") },
  unproven: { first: "inconclusive", second: () => one("fails", [], "There is probably no gift note.") },
  loading: { first: "inconclusive", second: (s) => one("missing", at(s, "/privacy", "earlier"), "The page has no table of contents.") },
  outage: { first: "inconclusive", second: () => null },
  secret: { first: "inconclusive", second: (s) => one("holds", [s.length], "Shown.") },
};

const looks = {};
const judge = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const said = body.messages.flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.filter((c) => c.type === "text").map((c) => c.text))).join("\n");
  const key = Object.keys(CHECKS).find((k) => said.includes(CHECKS[k]));
  const screens = [...said.matchAll(/^Screen (\d+), (now|earlier): (.*) Address: (\S+)$/gm)].map(([, n, when, where, address]) => ({
    n: Number(n), when, path: new URL(address).pathname, scrolled: Number(/(\d+)% of the way down/.exec(where)?.[1] ?? 0),
  }));
  let answer = { protocolVersion: "agent-judgment-2", explanation: "It is not visible on this screen.", verdict: ANSWERS[key]?.first ?? "holds" };
  if (screens.length > 0) {
    const images = body.messages.flatMap((m) => m.content).filter((c) => c.type === "image").length;
    looks[key] = { said, screens, images };
    const claims = ANSWERS[key].second(screens);
    if (!claims) return void res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Not today" } }));
    answer = { claims };
  }
  const tool = body.tools?.[0]?.name;
  const content = tool ? [{ type: "tool_use", id: "toolu_1", name: tool, input: answer }] : [{ type: "text", text: JSON.stringify(answer) }];
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
    id: "msg_1", type: "message", role: "assistant", model: body.model, content, stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
  }));
});

const origin = await listen(site);
const judgeOrigin = await listen(judge);
const evidence = new MemoryEvidenceStore();
const manager = new LocalChromiumSessionManager({ workDir, evidence, workerId: "unsettled" });
const runner = new E2eStepRunner({
  e2eRoot: here, projectDir: join(here, "e2e", "web"), workDir, endpointResolver: manager, getLivePage: (id) => manager.getLivePage(id), evidence,
  user: async () => ({ email: "tester@example.test", password: PASSWORD }),
  persistentServer: true, stepTimeoutMs: 90_000,
  env: { QAARMY_SETTLE_MS: live ? "15000" : "1500", ...(live ? {} : { QAARMY_AGENT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "loopback", ANTHROPIC_BASE_URL: `${judgeOrigin}/v1` }) },
});

/** Opens each path in turn, then runs the check; the last step's summary. */
async function run(name, paths) {
  const steps = [...paths.map((path) => ({ type: "act", title: `Open ${path}` })), { type: "assert", title: CHECKS[name] }];
  const job = { runId: `run-${name}`, teamId: "wsp-unsettled", testId: `tst-${name}`, platform: "web", targetUrl: `${origin}/`, steps };
  const session = await manager.openSession({ job, lane: "real", attemptId: "a1" });
  try {
    let summary;
    for (const [i, step] of steps.entries()) {
      summary = await runner.runStep({ session, job, stepOrdinal: i + 1, stepId: `step-${i + 1}`, step, attempt: 1, runner: "e2e", userRef: name === "secret" ? "tester" : null });
      if (summary.status !== "PASSED" && step.type === "act") throw new Error(`${step.title}: ${summary.reason}`);
    }
    const scrollY = await manager.getLivePage(session.sessionId)?.evaluate(() => window.scrollY);
    const { status, failureCode = null, reason = null, screenshotKey = null, durationMs, activities = [] } = summary;
    const result = { check: CHECKS[name], status, failureCode, reason, screenshotKey, durationMs, scrollY, assertions: activities.filter((a) => a.kind === "assertion").map((a) => a.status) };
    receipt.push(result);
    return result;
  } finally {
    await runner.closeSession(session.sessionId).catch(() => {});
    await manager.finalizeSession(session).catch(() => {});
  }
}

const got = (r) => `(got ${r.status} ${r.failureCode ?? ""}: ${r.reason ?? ""})`;
const undecided = (r) => r.status === "BLOCKED" && r.failureCode === "ASSERTION_INCONCLUSIVE";
try {
  const plan = {
    pages: ["/privacy", "/terms"], brokenPages: ["/privacy", "/error", "/terms"], below: ["/long"], wrong: ["/cart"], unseen: ["/cart"], record: ["/cart"],
    ...(live ? {} : { unproven: ["/cart"], loading: ["/privacy", "/terms"], outage: ["/cart"], secret: ["/account"] }),
  };
  const r = {};
  const names = Object.keys(plan);
  await Promise.all(Array.from({ length: 3 }, async () => { for (let name; (name = names.shift()); ) r[name] = await run(name, plan[name]); }));

  check(r.pages.status === "PASSED", `a check about two pages passes on the screens of both ${got(r.pages)}`);
  check(r.brokenPages.status === "FAILED" && r.brokenPages.failureCode === "ASSERTION_FAILED", `an error on the page in between still fails it ${got(r.brokenPages)}`);
  check(r.brokenPages.screenshotKey?.endsWith("-judged.png"), `and the step shows the screen with the error (${r.brokenPages.screenshotKey})`);
  const shown = await evidence.get("wsp-unsettled", "run-brokenPages", r.brokenPages.screenshotKey);
  check(Buffer.from(shown?.bytes ?? []).subarray(1, 4).toString() === "PNG" && shown?.mediaType === "image/png", "and that screen is a PNG, which a verdict's screenshot has to be");
  check(r.below.status === "PASSED", `text below the fold passes ${got(r.below)}`);
  check(r.below.scrollY === 0, `the page is left where it was (scrolled to ${r.below.scrollY})`);
  check(r.wrong.status === "FAILED" && r.wrong.failureCode === "ASSERTION_FAILED" && /45/.test(r.wrong.reason), `a wrong total is still FAILED ${got(r.wrong)}`);
  check(undecided(r.unseen), `what no screen can show is not FAILED ${got(r.unseen)}`);
  // The live judge may take the step as done, which is no harm: it must never be the site's failure.
  check(live ? r.record.status !== "FAILED" : undecided(r.record) && /does not say what is right/.test(r.record.reason), `a step that only records is not FAILED ${got(r.record)}`);
  check([r.pages, r.below].every((x) => x.assertions.every((s) => s === "PASSED")), "a check that passed leaves no failed row");
  if (!live) {
    check(undecided(r.unproven), `"fails" that names no screen is not FAILED ${got(r.unproven)}`);
    check(undecided(r.loading), `something missing from an earlier screen alone is not FAILED ${got(r.loading)}`);
    check(undecided(r.outage) && r.outage.reason.includes("not visible on this screen"), `with no second look the first answer stands ${got(r.outage)}`);
    check(undecided(r.secret) && !looks.secret, "a page that shows the Test Account's password is not photographed for a second look");
    check(looks.pages.images === looks.pages.screens.length && looks.pages.images <= 18, `every screen in the text has its picture (${looks.pages?.images})`);
    check(!Object.values(looks).some((l) => l.said.includes(TOKEN)), "no token in an address reached the model");
  }
} finally {
  await runner.closeAll().catch(() => {});
  site.close();
  judge.close();
  if (process.env.QA_ARMY_E2E_ARTIFACT_DIR) {
    await mkdir(process.env.QA_ARMY_E2E_ARTIFACT_DIR, { recursive: true });
    await writeFile(join(process.env.QA_ARMY_E2E_ARTIFACT_DIR, "receipt.json"), JSON.stringify({ journey: "unsettled-checks", judge: live ? "live" : "stand-in", failures, checks: receipt }, null, 2));
  }
  await rm(workDir, { recursive: true, force: true });
}
console.log(failures.length ? `FAILED: ${failures.length} check(s)` : "PASSED: unsettled checks");
process.exit(failures.length ? 1 : 0);
