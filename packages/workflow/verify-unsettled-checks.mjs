// SPDX-License-Identifier: MIT
// E2E journey for checks the judge could not pass from the one screen it was shown. The real E2eStepRunner opens a
// small site on loopback in real Chromium and judges each check through the real e2e runner. By default the judge is
// a stand-in for the Anthropic API on loopback that knows only what it is sent: it settles a claim from the addresses
// and positions of the screens in the request, and can't settle what no screen covers.
//
//   QA_ARMY_UNSETTLED_JUDGE=live  use the configured models instead (lib/agent.ts), which read the screens themselves
//   QA_ARMY_E2E_ARTIFACT_DIR (optional, for receipt.json)
import { execFile, spawn } from "node:child_process";
import { createServer } from "node:http";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalChromiumSessionManager } from "./src/devices/local-chromium/session-manager.ts";
import { setActiveWebSurface } from "./e2e/web/lib/live-frame-capture.ts";
import { pickScreens, ScreenTrail } from "./e2e/web/lib/second-look.ts";
import { foldSettleRetries, plainLanguageRows, withSettledChecks } from "./src/runs/e2e/device-engine.ts";
import { keepE2eEvidence } from "./src/runs/e2e/evidence.ts";
import { readJudgedFrames, readSettledChecks, withJudgedFrames } from "./src/runs/e2e/judged.ts";
import { classify, parseReport } from "./src/runs/e2e/report.ts";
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
  "/reveal": `${text("Your password", "")}<secret-box></secret-box><script>document.querySelector("secret-box").attachShadow({ mode: "open" }).textContent = "${PASSWORD}";</script>`,
  "/spinner": text("Loading…", "&#9696;"),
  // Two dead buttons: one only lights up under the pointer, on the other nothing changes at all.
  "/step1": text("Step 1 of 2", "Choose your candles.") + `<button id="next">Next</button>`,
  "/plan1": text("Plan 1 of 2", "Choose your plan.") + `<div id="next" role="button">Next</div>`,
  // Nothing is behind this form: its button only loads the page again.
  "/form1": text("Address", "Step 1 of 2") + `<form><button id="next">Next</button></form>`,
  // The button works, but the press lands beside it, on the box around it.
  "/plan2": text("Plan 1 of 2", "Choose your plan.") + `<div id="box" style="padding:80px 400px 80px 20px;background:#eee"><button onclick="document.querySelector('h1').textContent = 'Plan 2 of 2'">Next</button></div>`,
  "/late": `${text("Report", "One moment.")}<p id="late"></p><script>setTimeout(async () => { await fetch("/shown?late"); late.textContent = "Your report is ready."; }, 16000)</script>`,
  // Three long pages. Two show their message for 4.5 s only, 3 s and 4 s after the look at them has begun, and their
  // text is taken to have what the check asks for, so they are looked at early. The third does not have it yet, tells
  // when it is scrolled, and is slow to draw, so that a part of the wait can end while a picture is taken.
  "/toast": `${text("Order", "Saving…")}<p id="toast"></p><div style="height:2600px"></div><script>fetch("/when?look-toast").then(() => setTimeout(async () => { await fetch("/shown?toast"); toast.textContent = "Order saved."; setTimeout(async () => { await fetch("/gone?toast"); toast.textContent = ""; }, 4500); }, 3000))</script>`,
  "/later": `${text("Order", "Saving…")}<p id="later"></p><div style="height:2600px"></div><script>fetch("/when?look-later").then(() => setTimeout(async () => { await fetch("/shown?later"); later.textContent = "Order saved."; setTimeout(async () => { await fetch("/gone?later"); later.textContent = ""; }, 4500); }, 4000))</script>`,
  // It breaks while the look at it is being judged.
  "/stale": `${text("Plans", "Pick one.")}<div style="height:2600px"></div><h2>Refunds</h2><p>Within 14 days.</p><script>addEventListener("scroll", () => setTimeout(() => { document.body.innerHTML = "<h1>Something went wrong</h1><div style='height:2600px'></div>"; }, 6000), { once: true })</script>`,
  // Its top turns into an error while the look at it is being judged. What the check asks for stays further down.
  "/partial": `<div id="partial">${text("Order", "One moment.")}</div><div style="height:1000px"></div><h2>Order saved.</h2><div style="height:1500px"></div><script>addEventListener("scroll", () => fetch(scrollY > 40 ? "/shown?partial" : "/gone?partial")); fetch("/when?look-partial").then(() => setTimeout(() => { partial.innerHTML = "<h1>Payment failed</h1><p>Your order was not placed.</p>"; }, 3000))</script>`,
  // Its message comes and goes while the page's text is being read.
  "/quick": `${text("Basket", "Adding…")}<p id="quick"></p><div style="height:2600px"></div><script>fetch("/when?text-quick").then(async () => { await fetch("/shown?quick"); quick.textContent = "Added to your basket."; setTimeout(async () => { await fetch("/gone?quick"); quick.textContent = ""; }, 3500); })</script>`,
  // Its message comes while the page is scrolled for the look, and is gone 2 s after the page is back.
  "/during": `${text("Basket", "Adding…")}<p id="during" style="position:fixed;top:300px"></p><div style="height:2600px"></div><script>let on = 0; addEventListener("scroll", async () => { if (!on && scrollY > 40) { on = 1; during.textContent = "Added to your basket."; await fetch("/shown?during"); } else if (on === 1 && scrollY === 0) { on = 2; setTimeout(async () => { during.textContent = ""; await fetch("/gone?during"); }, 2000); } })</script>`,
  // Next leads on to a second page with a Next of its own.
  "/next1": text("Size", "Step 1 of 3") + `<button onclick="location.href='/next2'">Next</button>`,
  "/next2": text("Color", "Step 2 of 3") + `<button onclick="location.href='/next3'">Next</button>`,
  // Its message is gone sooner than two judgments take.
  "/short": `${text("Basket", "Adding…")}<p id="short"></p><div style="height:2600px"></div><script>setTimeout(async () => { await fetch("/shown?short"); short.textContent = "Added to your basket."; setTimeout(async () => { await fetch("/gone?short"); short.textContent = ""; }, 3500); }, 12000)</script>`,
  // Its prices are just below the screen, and tell when they are scrolled into view.
  "/near": `${text("Plans", "Pick one.")}<div style="height:1000px"></div><h2>Prices</h2><p>$39 a month.</p><div style="height:900px"></div><script>addEventListener("scroll", () => fetch(scrollY > 40 ? "/shown?near" : "/gone?near"))</script>`,
  "/heavy": `${text("Invoice", "Preparing…")}<p id="heavy"></p>${Array.from({ length: 40 }, (_, k) => `<div style="position:absolute;left:${k * 9}px;top:${200 + k * 4}px;width:900px;height:700px;filter:blur(40px) saturate(2);mix-blend-mode:multiply;background:conic-gradient(red,blue,lime,red)"></div>`).join("")}<div style="height:2600px"></div><script>addEventListener("scroll", () => fetch("/moved?scroll")); fetch("/when?text-heavy").then(() => setTimeout(async () => { await fetch("/shown?heavy"); heavy.textContent = "Your invoice is ready."; }, 15000))</script>`,
  "/error": text("500 Internal Server Error", "Something went wrong on our side."),
};
// Every page has a color of its own, so that a picture can be matched with the address it was sent with.
const COLORS = { "/": "#ffffff", "/privacy": "#ff0000", "/terms": "#00ff00", "/long": "#0000ff", "/cart": "#ffff00", "/account": "#ff00ff", "/error": "#00ffff", "/reveal": "#800000", "/tour": "#008000", "/slow": "#000080", "/spinner": "#808000", "/off": "#808080", "/on": "#ff8000", "/step1": "#0080ff", "/plan1": "#80ff00", "/late": "#8000ff", "/plan2": "#ff80c0", "/toast": "#c0ff80", "/heavy": "#80c0ff", "/form1": "#c080ff", "/short": "#c0c0c0", "/near": "#404040", "/quick": "#c04000", "/later": "#40c0c0", "/partial": "#c00040", "/during": "#4000c0", "/stale": "#00c040", "/next1": "#0040c0", "/next2": "#40c000" };
let notifications = false;
const moments = {};
const moment = (name) => (moments[name] ??= Promise.withResolvers());
const when = (name) => moment(name).promise;
const site = createServer((req, res) => {
  const path = new URL(req.url, "http://site").pathname;
  const page = (color, body) => `<!doctype html><title>Candle shop</title><body style="font:20px sans-serif;background:${COLORS[color] ?? "#ffffff"}">${body}`;
  // The setting that does not survive a reload: the bug that a check on it has to find.
  if (path === "/turn-on" || path === "/reload") {
    notifications = path === "/turn-on";
    return void res.writeHead(302, { location: "/settings" }).end();
  }
  if (path === "/settings") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(page(notifications ? "/on" : "/off", text("Settings", `Notifications: ${notifications ? "on" : "off"}`)));
  // Answered when the judge is asked that, however slow the machine is.
  if (path === "/when") return void when(req.url.split("?")[1]).then(() => res.writeHead(204).end());
  if (["/shown", "/gone", "/moved"].includes(path)) {
    const what = req.url.split("?")[1];
    if (path === "/gone") onPage.delete(what);
    else onPage.add(what);
    return void res.writeHead(204).end();
  }
  // Opens the next page by itself. That page has an address at once and something to show only later.
  if (path === "/tour") return void res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page(path, `${text("Tour", "One moment.")}<script>setTimeout(() => { location.href = "/slow"; }, 900);</script>`));
  if (path === "/slow") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).write("<!doctype html><title>Slow</title>");
    return void setTimeout(() => res.end(page(path, text("Slow", "Here at last."))), 900);
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(page(path, PAGES[path] ?? text("Candle shop", "Welcome.")));
});

const run = (file, args, input) => new Promise((done, fail) => {
  const child = execFile(file, args, { encoding: "buffer", maxBuffer: 32 * 1024 * 1024 }, (error, stdout) => (error ? fail(error) : done(stdout)));
  child.stdin.end(input);
});
/** The page a picture shows, by the color of its bottom right corner. */
async function pictured(image) {
  const rgb = await run("ffmpeg", ["-v", "error", "-i", "-", "-vf", "crop=8:8:iw-40:ih-40,scale=1:1", "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "rgb24", "-"], image);
  const far = (hex) => [1, 3, 5].reduce((sum, at, i) => sum + Math.abs(parseInt(hex.slice(at, at + 2), 16) - rgb[i]), 0);
  return Object.keys(COLORS).reduce((best, path) => (far(COLORS[path]) < far(COLORS[best]) ? path : best));
}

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
  revealed: "The cart lists what was there before the password was shown.",
  reverted: "Notifications stay on after the settings page is loaded again.",
  spinner: "The page lists the orders of this account.",
  dead: "Pressing Next moves on from the first step.",
  still: "Pressing Next moves on from the first plan.",
  missed: "Pressing Next leads to the second step.",
  beside: "Pressing Next leads to the second plan.",
  form: "Pressing Next leads to the second step of the address.",
  stale: "The page gives the time for refunds, which is 14 days.",
  during: "The page tells that the basket has been filled.",
  partial: "The page says that the order was saved, and shows no error.",
  quick: "The basket confirms that the candle is in it.",
  short: "The page says that the candle was added to the basket.",
  near: "The prices are in view without scrolling.",
  toast: "The page says that the order was saved.",
  later: "The page tells that the order has now been saved.",
  heavy: "The page says that the invoice is ready.",
  belowSoon: "The delivery page also says that refunds arrive within 14 days.",
  late: "The page says that the report is ready.",
};

// What the stand-in answers: `first` from the last screen alone, `second` from the numbered screens of the second look.
const at = (screens, path, when) => screens.filter((s) => s.path === path && (!when || s.when === when)).map((s) => s.n);
const loaded = (screens, path) => ({ claim: `${path} loads`, reason: `${path} shows its heading.`, screens: at(screens, path), verdict: at(screens, path).length ? "holds" : "unknown" });
const one = (verdict, screens, reason) => [{ claim: "the check", reason, screens, verdict }];
const deadButton = (screens) => {
  const after = screens.findIndex((x) => /after the run did "Press Next"; during it the page got (?:[^.]*, )?a click on "Next"(?! \()/.test(x.where));
  const compared = after > 0 || (after === 0 && /, and unchanged after/.test(screens[after].where));
  // Blames the site either way, as a real model does at times: without the click that must not count.
  return one("fails", screens.filter((x) => x.when === "now").map((x) => x.n), "Next was pressed and nothing changed.").map((c) => ({ ...c, clicked: compared ? "yes" : "no" }));
};
/** The stand-in has no eyes: the page tells what it shows. */
const onPage = new Set();
const seesIt = (what) => ({ first: () => (onPage.has(what) ? "holds" : "fails"), second: (s) => one("missing", at(s, `/${what}`, "now"), "The page does not say so.") });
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
  revealed: { first: "inconclusive", second: () => one("unknown", [], "Some screens are not shown.") },
  reverted: { first: "inconclusive", second: (s) => one("fails", at(s, "/settings").slice(-1), "They are off again.") },
  spinner: { first: "fails", second: (s) => one("missing", at(s, "/spinner", "now"), "The page still shows only a loading sign.") },
  // Only a press that reached the button, with the screen from before it to compare, says that the button is dead.
  dead: { first: "inconclusive", second: deadButton },
  still: { first: "inconclusive", second: deadButton },
  missed: { first: "inconclusive", second: deadButton },
  beside: { first: "inconclusive", second: deadButton },
  form: { first: "inconclusive", second: deadButton },
  late: seesIt("late"),
  stale: { first: "fails", second: (s) => (s.every((x) => x.when === "now") && (passed.stale = true) ? one("holds", s.filter((x) => x.scrolled === 100).map((x) => x.n), "The Refunds section says 14 days.") : one("missing", at(s, "/stale", "now"), "It shows an error.")) },
  during: seesIt("during"),
  partial: { ...seesIt("partial"), second: (s) => (s.every((x) => x.when === "now") && (passed.partial = true) ? one("holds", s.slice(0, 1).map((x) => x.n), "It says so.") : one("fails", at(s, "/partial", "now").slice(0, 1), "It says that the payment failed.")) },
  quick: seesIt("quick"),
  short: seesIt("short"),
  near: { ...seesIt("near"), second: (s) => one("fails", at(s, "/near", "now").slice(0, 1), "The first screen does not show them.") },
  toast: seesIt("toast"),
  later: seesIt("later"),
  heavy: seesIt("heavy"),
  belowSoon: { first: "fails", second: (s) => one("holds", s.filter((x) => x.scrolled === 100).map((x) => x.n), "The Refunds section says 14 days.") },
};

const looks = {};
/** The checks that an early look passed. */
const passed = {};
const asked = {};
const judge = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const said = body.messages.flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.filter((c) => c.type === "text").map((c) => c.text))).join("\n");
  const key = Object.keys(CHECKS).find((k) => said.includes(CHECKS[k]));
  const screens = [...said.matchAll(/^Screen (\d+), (now|earlier): (.*) Address: (\S+)/gm)].map(([, n, when, where, address]) => ({
    n: Number(n), when, where, path: address === "not" ? null : new URL(address).pathname, scrolled: Number(/(\d+)% of the way down/.exec(where)?.[1] ?? 0),
  }));
  let answer = { protocolVersion: "agent-judgment-2", explanation: "It is not visible on this screen.", verdict: (typeof ANSWERS[key]?.first === "function" ? ANSWERS[key].first() : ANSWERS[key]?.first) ?? "holds" };
  if (said.includes("<page-text>")) {
    asked[key] = (asked[key] ?? 0) + 1;
    moment(`text-${key}`).resolve();
    answer = { onPage: !["heavy", "short"].includes(key) };
  }
  if (screens.length > 0) moment(`look-${key}`).resolve();
  // As slow as the real models are, where the wait has to go on meanwhile.
  if (["toast", "later", "short", "quick", "stale", "partial"].includes(key)) await new Promise((done) => setTimeout(done, screens.length > 0 ? 8_000 : ["toast", "later"].includes(key) && !said.includes("<page-text>") ? 5_000 : 2_500));
  if (screens.length > 0) {
    const images = body.messages.flatMap((m) => m.content).filter((c) => c.type === "image").map((c) => Buffer.from(c.source.data, "base64"));
    looks[key] = { said, screens, images };
    const claims = ANSWERS[key].second(screens);
    if (!claims) return void res.writeHead(400, { "content-type": "application/json" }).end(JSON.stringify({ type: "error", error: { type: "invalid_request_error", message: "Not today" } }));
    answer = { claims: claims.map((c) => ({ clicked: "about_no_click", ...c })) };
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
const runnerWith = (settleMs) => new E2eStepRunner({
  e2eRoot: here, projectDir: join(here, "e2e", "web"), workDir, endpointResolver: manager, getLivePage: (id) => manager.getLivePage(id), evidence,
  user: async () => ({ email: "tester@example.test", password: PASSWORD }),
  persistentServer: true, stepTimeoutMs: 90_000,
  env: { ...(settleMs ? { QAARMY_SETTLE_MS: settleMs } : {}), ...(live ? {} : { QAARMY_AGENT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "loopback", ANTHROPIC_BASE_URL: `${judgeOrigin}/v1` }) },
});
const runner = runnerWith(live ? "15000" : "1500");
/** Waits for a check as long as a customer's Run does. */
const patient = runnerWith(null);

/** Opens each path in turn, then runs the check; the last step's summary. */
async function runCheck(name, paths, runner_ = runner) {
  const steps = [...paths.map((path) => (typeof path === "string" ? { type: "act", title: `Open ${path}` } : { type: "act", ...path })), { type: "assert", title: CHECKS[name] }];
  const job = { runId: `run-${name}`, teamId: "wsp-unsettled", testId: `tst-${name}`, platform: "web", targetUrl: `${origin}/`, steps };
  const session = await manager.openSession({ job, lane: "real", attemptId: "a1" });
  try {
    let summary;
    for (const [i, step] of steps.entries()) {
      summary = await runner_.runStep({ session, job, stepOrdinal: i + 1, stepId: `step-${i + 1}`, step, attempt: 1, runner: "e2e", userRef: ["secret", "revealed"].includes(name) ? "tester" : null });
      if (summary.status !== "PASSED" && step.type === "act") throw new Error(`${step.title}: ${summary.reason}`);
    }
    const scrollY = await manager.getLivePage(session.sessionId)?.evaluate(() => window.scrollY);
    const { status, failureCode = null, reason = null, screenshotKey = null, durationMs, activities = [] } = summary;
    const result = { check: CHECKS[name], status, failureCode, reason, screenshotKey, durationMs, scrollY, assertions: activities.filter((a) => a.kind === "assertion").map((a) => a.status) };
    receipt.push(result);
    return result;
  } finally {
    await runner_.closeSession(session.sessionId).catch(() => {});
    await manager.finalizeSession(session).catch(() => {});
  }
}

/** A page that stops answering while an action runs on it: how long the trail holds up the step, in ms. */
async function trailOfFrozenPage() {
  const job = { runId: "run-frozen", teamId: "wsp-unsettled", testId: "tst-frozen", platform: "web", targetUrl: `${origin}/`, steps: [] };
  const session = await manager.openSession({ job, lane: "real", attemptId: "a1" });
  const page = manager.getLivePage(session.sessionId);
  const timed = async (work) => {
    const from = Date.now();
    await Promise.race([work, new Promise((done) => setTimeout(done, 40_000))]);
    return Date.now() - from;
  };
  try {
    setActiveWebSurface(() => ({ page: () => page, context: () => page.context() }));
    const trail = new ScreenTrail();
    await page.goto(`${origin}/cart`);
    await trail.start("Press Pay");
    await page.evaluate(() => void setTimeout(() => { for (const until = Date.now() + 45_000; Date.now() < until; ); }, 0));
    await new Promise((done) => setTimeout(done, 500));
    return { stop: await timed(trail.stop()), start: await timed(trail.start("Press Pay again")) };
  } finally {
    setActiveWebSurface(undefined);
    await Promise.race([manager.finalizeSession(session).catch(() => {}), new Promise((done) => setTimeout(done, 5_000))]);
  }
}

/** What is said of one action that presses Next on two pages, the second time beside the button. */
async function trailOfTwoPresses() {
  const job = { runId: "run-presses", teamId: "wsp-unsettled", testId: "tst-presses", platform: "web", targetUrl: `${origin}/`, steps: [] };
  const session = await manager.openSession({ job, lane: "real", attemptId: "a1" });
  const page = manager.getLivePage(session.sessionId);
  try {
    setActiveWebSurface(() => ({ page: () => page, context: () => page.context() }));
    const trail = new ScreenTrail();
    await page.goto(`${origin}/next1`);
    await trail.start("Press Next twice");
    await page.getByRole("button").click();
    await page.waitForURL("**/next2");
    await page.getByRole("heading").click();
    await trail.stop();
    return trail.screens.map((s) => s.when).join(" ");
  } finally {
    setActiveWebSurface(undefined);
    await manager.finalizeSession(session).catch(() => {});
  }
}

/** The trail of one action that passes through two pages, the second of which is slow to show anything. */
async function trailOfOneAction() {
  const job = { runId: "run-trail", teamId: "wsp-unsettled", testId: "tst-trail", platform: "web", targetUrl: `${origin}/`, steps: [] };
  const session = await manager.openSession({ job, lane: "real", attemptId: "a1" });
  const page = manager.getLivePage(session.sessionId);
  try {
    setActiveWebSurface(() => ({ page: () => page, context: () => page.context() }));
    const trail = new ScreenTrail();
    await page.goto(`${origin}/privacy`);
    await trail.start("Take the tour");
    await page.goto(`${origin}/tour`);
    await page.getByText("Here at last.").waitFor();
    await page.waitForTimeout(500);
    await trail.stop();
    const seen = await Promise.all(trail.screens.map(async (s) => ({ address: s.url && new URL(s.url).pathname, shows: await pictured(s.jpeg), when: s.when.split(" the run")[0] })));
    console.log(`     ${seen.map((s) => `${s.when} ${s.address}=${s.shows}`).join(", ")}`);
    const known = (path) => seen.some((s) => s.address === path && s.shows === path && s.when === "while");
    return { ok: seen.every((s) => s.address === null || s.address === s.shows) && known("/tour") && seen[0].shows === "/privacy" && seen.at(-1).shows === "/slow" && pickScreens(trail.screens, 9).screens.length >= 3 };
  } finally {
    setActiveWebSurface(undefined);
    await manager.finalizeSession(session).catch(() => {});
  }
}

/** The same journey as one e2e run, as the worker does it when it has no browser of its own free. */
async function wholeJourney(name, paths) {
  const steps = [...paths.map((path) => ({ type: "act", title: `Open ${path}` })), { type: "assert", title: CHECKS[name] }];
  const job = { runId: `whole-${name}`, teamId: "wsp-unsettled", testId: `tst-${name}`, platform: "web", targetUrl: `${origin}/`, steps };
  const session = await manager.openSession({ job, lane: "real", attemptId: "a1" });
  const out = join(here, "e2e", "web", ".e2e", "qaarmy", `${job.runId}-${process.pid}`); // e2e writes only inside its project
  try {
    await mkdir(out, { recursive: true });
    await writeFile(join(out, "plan.json"), JSON.stringify({ key: "t", context: null, steps }));
    const { cdpEndpoint } = await manager.resolveEndpoint(session.endpointRef);
    await new Promise((done) => spawn("npx", ["e2e", "run", "--target", "web-chromium", "--workers", "1", "--retries", "0", "tests/workspace/plain-language.e2e.ts"], {
      cwd: join(here, "e2e", "web"), stdio: "ignore",
      env: { ...process.env, QAARMY_TARGET_URL: `${origin}/`, QAARMY_CDP_ENDPOINT: cdpEndpoint, QAARMY_PLAN_FILE: join(out, "plan.json"), QAARMY_VIEWPORT: "1440x900", QAARMY_VIDEO: "off", QAARMY_LIVE_VIEW: "off", QAARMY_SETTLE_MS: "1500", QAARMY_AGENT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "loopback", ANTHROPIC_BASE_URL: `${judgeOrigin}/v1`, E2E_OUTPUT: out, E2E_TELEMETRY_DISABLED: "1", DO_NOT_TRACK: "1" },
    }).once("exit", done));
    const ended = classify(parseReport(await readFile(join(out, "report.json"), "utf8")));
    const reportDir = join(out, "results");
    const artifact = (file) => relative(reportDir, join(out, file));
    const judged = withJudgedFrames(plainLanguageRows(ended.steps ?? ended.record?.steps ?? [], steps), await readJudgedFrames(out), artifact);
    const rows = withSettledChecks(foldSettleRetries(judged), await readSettledChecks(out), artifact);
    const kept = (await keepE2eEvidence(evidence, job, { reportDir, flow: "plain-language", plan: steps, steps: rows, video: null, videoStartedAt: null, attemptScreenshots: [], attemptLogs: [], reportFile: join(out, "report.json"), secrets: [], noVerdict: ended.kind === "error" })).filter((row) => row.title === CHECKS[name]);
    const picture = kept[0]?.screenshot ? await evidence.get(job.teamId, job.runId, kept[0].screenshot) : null;
    return { verdict: ended.verdict?.toLowerCase() ?? null, rows: kept.map((row) => row.status), png: Buffer.from(picture?.bytes ?? []).subarray(1, 4).toString() === "PNG", shows: picture ? await pictured(Buffer.from(picture.bytes)) : null };
  } finally {
    await rm(out, { recursive: true, force: true });
    await manager.finalizeSession(session).catch(() => {});
  }
}

const got = (r) => `(got ${r.status} ${r.failureCode ?? ""}: ${r.reason ?? ""})`;
const undecided = (r) => r.status === "BLOCKED" && r.failureCode === "ASSERTION_INCONCLUSIVE";
try {
  const plan = {
    pages: ["/privacy", "/terms"], brokenPages: ["/privacy", "/error", "/terms"], below: ["/long"], wrong: ["/cart"], unseen: ["/cart"], record: ["/cart"],
    ...(live ? {} : { unproven: ["/cart"], loading: ["/privacy", "/terms"], outage: ["/cart"], secret: ["/account"], revealed: ["/privacy", "/reveal", "/cart"], reverted: ["/settings", "/turn-on", "/reload", "/cart"] }),
    spinner: ["/spinner"],
    dead: ["/step1", { title: "Press Next", selector: "#next" }],
    still: ["/plan1", { title: "Press Next", selector: "#next" }],
    missed: ["/step1", { title: "Press Next", selector: "h1" }],
    form: ["/form1", { title: "Press Next", selector: "#next" }],
    beside: ["/plan2", { title: "Press Next", selector: "#box" }],
  };
  const freezes = live ? null : trailOfFrozenPage();
  const r = {};
  const whole = live ? {} : Object.fromEntries(["pages", "brokenPages", "unseen"].map((name) => [name, wholeJourney(name, plan[name])]));
  const names = Object.keys(plan);
  await Promise.all(Array.from({ length: 3 }, async () => { for (let name; (name = names.shift()); ) r[name] = await runCheck(name, plan[name]); }));
  const frozen = await freezes;
  await Promise.all(Object.values(whole));
  // These depend on what a page shows when. They run by themselves and four at a time: with a dozen browsers on the four
  // cores of the CI machine, a message is gone before the browser has drawn it.
  const timed = ["stale", "partial", "near", "heavy", "later", "toast", "late", "short", "quick", "during"].filter(() => !live);
  timed.push("belowSoon");
  await Promise.all(Array.from({ length: 4 }, async () => { for (let name; (name = timed.shift()); ) r[name] = await runCheck(name, [name === "belowSoon" ? "/long" : `/${name}`], patient); }));

  check(r.pages.status === "PASSED", `a check about two pages passes on the screens of both ${got(r.pages)}`);
  check(r.brokenPages.status === "FAILED" && r.brokenPages.failureCode === "ASSERTION_FAILED", `an error on the page in between still fails it ${got(r.brokenPages)}`);
  check(r.brokenPages.screenshotKey?.endsWith("-judged.png"), `and the step shows the screen with the error (${r.brokenPages.screenshotKey})`);
  const shown = await evidence.get("wsp-unsettled", "run-brokenPages", r.brokenPages.screenshotKey);
  check(Buffer.from(shown?.bytes ?? []).subarray(1, 4).toString() === "PNG" && shown?.mediaType === "image/png", "and that screen is a PNG, which a verdict's screenshot has to be");
  check(r.below.status === "PASSED", `text below the fold passes ${got(r.below)}`);
  check(r.below.scrollY === 0, `the page is left where it was (scrolled to ${r.below.scrollY})`);
  check(r.wrong.status === "FAILED" && r.wrong.failureCode === "ASSERTION_FAILED" && /45/.test(r.wrong.reason), `a wrong total is still FAILED ${got(r.wrong)}`);
  check(r.spinner.status === "FAILED" && r.spinner.failureCode === "ASSERTION_FAILED", `a page that never stops loading is still FAILED ${got(r.spinner)}`);
  check(undecided(r.unseen), `what no screen can show is not FAILED ${got(r.unseen)}`);
  // The live judge may take the step as done, which is no harm: it must never be the site's failure.
  check(live ? r.record.status !== "FAILED" : undecided(r.record) && /does not say what is right/.test(r.record.reason), `a step that only records is not FAILED ${got(r.record)}`);
  check(r.dead.status === "FAILED" && r.dead.failureCode === "ASSERTION_FAILED", `a button that does nothing when pressed is FAILED ${got(r.dead)}`);
  check(r.still.status === "FAILED" && r.still.failureCode === "ASSERTION_FAILED", `and so is one that does not even light up ${got(r.still)}`);
  check(r.form.status === "FAILED" && r.form.failureCode === "ASSERTION_FAILED", `and so is one that only loads the page again ${got(r.form)}`);
  check(undecided(r.missed), `a press that missed the button is not held against the site ${got(r.missed)}`);
  check(undecided(r.beside), `nor is a press beside it, on the box around it ${got(r.beside)}`);
  const { belowSoon: soon, late, toast, later, heavy, short, quick, during, stale, partial, near } = r;
  check(soon.status === "PASSED" && soon.durationMs < 30_000, `what is further down a page that has loaded is found without the full wait (${Math.round(soon.durationMs / 1_000)} s) ${got(soon)}`);
  check([r.pages, r.below, soon].every((x) => x.assertions.every((s) => s === "PASSED")), "a check that passed leaves no failed row");
  if (!live) {
    check(late.status === "PASSED" && late.durationMs > 10_000, `what shows up late is still waited for (${Math.round(late.durationMs / 1_000)} s) ${got(late)}`);
    check(toast.status === "PASSED", `a message shown for 4.5 s is not missed while the whole page is looked at ${got(toast)}`);
check(looks.toast?.screens.length > 1, "and that look was made");
    check(later.status === "PASSED" && looks.later, `nor is one that comes a little later ${got(later)}`);
    check(short.status === "PASSED" && !looks.short, `nor is a shorter one, on a page that is not looked down ${got(short)}`);
    check(quick.status === "PASSED" && asked.quick === 1, `nor is one that is gone before the page's text has been read ${got(quick)}`);
    check(during.status === "PASSED" && looks.during, `nor is one that is gone soon after the page was scrolled ${got(during)}`);
    check(stale.status === "FAILED" && passed.stale, `a page that broke after it was photographed is not passed on those pictures ${got(stale)}`);
    check(partial.status === "FAILED" && passed.partial, `nor is it judged while it is moved to end the wait ${got(partial)}`);
    check(near.status === "FAILED" && looks.near && near.durationMs > 40_000, `what is only in view while the page is scrolled for the look is not taken for in view, nor failed sooner (${Math.round(near.durationMs / 1_000)} s) ${got(near)}`);
    check(heavy.status === "PASSED", `a page that is slow to draw is waited for as long as before (${Math.round(heavy.durationMs / 1_000)} s) ${got(heavy)}`);
    check(asked.heavy === 1 && !looks.heavy && !onPage.has("scroll"), "and is not scrolled while its text does not have what the check asks for");
    check(frozen.stop < 20_000 && frozen.start < 20_000, `a page that stops answering does not hold up the step (${frozen.stop} ms, ${frozen.start} ms)`);
    check(undecided(r.unproven), `"fails" that names no screen is not FAILED ${got(r.unproven)}`);
    check(undecided(r.loading), `something missing from an earlier screen alone is not FAILED ${got(r.loading)}`);
    check(undecided(r.outage) && r.outage.reason.includes("not visible on this screen"), `with no second look the first answer stands ${got(r.outage)}`);
    check(undecided(r.secret) && !looks.secret, "a page that shows the Test Account's password is not photographed for a second look");
    check(looks.pages.images.length === looks.pages.screens.length && looks.pages.images.length <= 18, `every screen in the text has its picture (${looks.pages?.images.length})`);
    check(!Object.values(looks).some((l) => l.said.includes(TOKEN)), "no token in an address reached the model");
    const shows = {};
    for (const [name, look] of Object.entries(looks)) shows[name] = await Promise.all(look.images.map(pictured));
    const isOf = (path, picture) => path === picture || (path === "/settings" && ["/off", "/on"].includes(picture));
    const wrong = Object.entries(looks).flatMap(([name, look]) => look.screens.flatMap((s, i) => (s.path === null || isOf(s.path, shows[name][i]) ? [] : [`${name}: ${s.path} shows ${shows[name][i]}`])));
    check(wrong.length === 0, `every picture is of the page it was sent as (${wrong.join(", ") || `${Object.values(shows).flat().length} pictures`})`);
    check(!shows.revealed.includes("/reveal") && shows.revealed.includes("/privacy") && shows.revealed.includes("/cart"), `a page with the password is left out when the Run moves on from it, and the others stay (${shows.revealed.join(" ")})`);
    check(/1 more earlier screen is not shown/.test(looks.revealed.said), "and the judge is told that a screen is missing");
    check(shows.reverted.join(" ").replace(/(\S+)( \1)+/g, "$1").endsWith("/off /on /off /cart"), `a page that goes back to how it was is shown again (${shows.reverted.join(" ")})`);
    check(r.reverted.status === "FAILED" && r.reverted.failureCode === "ASSERTION_FAILED", `so a setting that is lost is FAILED ${got(r.reverted)}`);
    const presses = await trailOfTwoPresses();
    check(/a click on "Next", then, on a page that was opened after that, a click on the text "Color"/.test(presses), `a press that misses on the next page is told apart from the one before it (${/during it.*/.exec(presses)?.[0]})`);
    check((await trailOfOneAction()).ok, "within one action, a page still on screen is not given the next page's address");
    for (const [name, verdict, row, shown] of [["pages", "pass", "PASSED", "/terms"], ["brokenPages", "failed", "FAILED", "/error"], ["unseen", null, "ERROR", "/cart"]]) {
      const w = await whole[name];
      check(w.verdict === verdict && w.rows.join() === row && w.png && w.shows === shown, `run in one go, "${name}" leaves one row, ${row}, with a PNG of ${shown} (verdict ${w.verdict}, rows ${w.rows.join(" ")}, PNG ${w.png} of ${w.shows})`);
    }
  }
} finally {
  await Promise.all([runner.closeAll(), patient.closeAll()]).catch(() => {});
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
