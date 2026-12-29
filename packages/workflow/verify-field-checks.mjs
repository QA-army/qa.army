// SPDX-License-Identifier: MIT
// E2E journey for checks about what a form field holds. The real E2eStepRunner opens a small site on loopback in real
// Chromium and judges each check through the real e2e runner. By default the judge is a stand-in for the Anthropic
// API on loopback that knows only what it is sent: it answers from the page's fields in the request, and without them
// takes a placeholder for a value, as a model did when it was shown the page tree and the screenshot alone.
//
//   QA_ARMY_FIELD_JUDGE=live  use the configured model instead (lib/agent.ts), to check that a real one decides
//   QA_ARMY_E2E_ARTIFACT_DIR (optional, for receipt.json)
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalChromiumSessionManager } from "./src/devices/local-chromium/session-manager.ts";
import { E2eStepRunner } from "./src/runs/e2e/step-runner.ts";
import { MemoryEvidenceStore } from "./src/runs/evidence.ts";

const live = process.env.QA_ARMY_FIELD_JUDGE === "live";
const here = dirname(fileURLToPath(import.meta.url));
const workDir = await mkdtemp(join(tmpdir(), "qa-field-checks-"));
const failures = [];
const receipt = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${server.address().port}`)));

const PASSWORD = "typed-and-never-shown-1";
const FORM = `<!doctype html><title>Sign up</title><h1>Create your account</h1><form>
  <p><label>Email <input type="email" name="email" placeholder="you@company.com"></label></p>
  <p><label>Password <input type="password" name="password" placeholder="At least 12 characters"></label></p>
  <button type="button">Continue with email</button></form>`;
// Values nobody asked about: none of them may reach the judge, whatever the site calls its fields.
const NEIGHBOURS = { card: "4111 1111 1111 1111", cvc: "9731", verification: "K7Q2ZX", ssn: "078-05-1120", key: "made-up-words", pin: "8264", phone: "5550142377" };
const CHECKOUT = `<!doctype html><title>Checkout</title><h1>Checkout</h1><form>
  <p><label>Coupon <input name="coupon" placeholder="SAVE10"></label></p>
  <p><label>Card number <input name="f1" value="${NEIGHBOURS.card}"></label></p>
  <p><label>Security code <input name="f2" value="${NEIGHBOURS.cvc}"></label></p>
  <p><label>Verification code <input name="f3" value="${NEIGHBOURS.verification}"></label></p>
  <p><label>SSN <input name="f4" value="${NEIGHBOURS.ssn}"></label></p>
  <p><label>API key <input name="f5" value="${NEIGHBOURS.key}"></label></p>
  <p><label>Door <input name="f6" style="-webkit-text-security: disc" value="${NEIGHBOURS.pin}"></label></p>
  <p><label>Phone <input name="f7" value="${NEIGHBOURS.phone}"></label></p>
  <p><label style="visibility:hidden">Trap <input name="trap" value="trap-value"></label></p></form>`;
// The page clears its field a second after it opened.
const CLEARS = `<!doctype html><title>Search</title><h1>Search</h1><label>Query <input name="query" value="old words"></label>
  <script>setTimeout(() => { document.querySelector("[name=query]").value = ""; }, 4000)</script>`;
// The hint of an empty field changes all the time, and so does a field without a name.
const TICKER = `<!doctype html><title>Ticker</title><h1>Ticker</h1><label>Email <input name="email" value="someone@example.test" placeholder="a"></label><input id="n">
  <script>let n = 0; setInterval(() => { n++; document.querySelector("[name=email]").placeholder = "hint " + n; document.querySelector("#n").placeholder = "try " + n; document.querySelector("#n").value = n; }, 100)</script>`;
// A card number and a house number in fields that are only called "Number".
const NUMBERS = `<!doctype html><title>Numbers</title><h1>Numbers</h1><p><label>Number <input name="a1" value="${NEIGHBOURS.card}"></label></p>
  <p><label>Number <input name="a2" value="house-4417"></label></p><p><label>Phone number <input name="a3"></label></p>`;
// A one-time code with a box for each character, and codes that are no secret.
const BOXES = `<!doctype html><title>Code</title><h1>Enter what we sent you</h1>${[..."482913"].map((c, i) => `<input aria-label="Digit ${i + 1}" maxlength="1" value="${c}">`).join("")}`;
const CODES = `<!doctype html><title>Codes</title><h1>Codes</h1><p><label>Postal code <input name="postalCode" autocomplete="postal-code" value="90210"></label></p>
  <p><label>Promo code <input name="code" value="SAVE10NOW"></label></p><p><label>Security code <input name="s1" value="${NEIGHBOURS.cvc}"></label></p>`;
// Its counter never stands still, and its thanks come late in a wait of 45 s, after the last question of that wait.
const COUNTER = `<!doctype html><title>Contact</title><h1>Contact us</h1><label>Email <input name="email" value="someone@example.test"></label><p id="n"></p><p id="says"></p>
  <script>let n = 0; setInterval(() => { document.querySelector("#n").textContent = ++n; }, 500); fetch("/asked").then(() => setTimeout(async () => { await fetch("/thanks"); document.querySelector("#says").textContent = "Thanks, sent"; }, 41000))</script>`;
const PAGES = { "/checkout": CHECKOUT, "/clears": CLEARS, "/ticker": TICKER, "/numbers": NUMBERS, "/boxes": BOXES, "/codes": CODES, "/counter": COUNTER, "/hangs": FORM };
let thanked = false;
let counterAsked = 0;
const counterBegan = Promise.withResolvers();
let hung = 0;
let judging = false;
const site = createServer((req, res) => {
  if (req.url === "/judging") return void res.end(String(judging));
  if (req.url === "/asked") return void counterBegan.promise.then(() => res.end());
  if (req.url === "/thanks") { thanked = true; return void res.end(); }
  // On /late the page fills the field itself, but only once the judge has begun to look at it.
  const late = `<script>const t = setInterval(async () => { if (await (await fetch("/judging")).text() === "true") { clearInterval(t); document.querySelector("[name=email]").value = "saved@example.test"; } }, 50)</script>`;
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(PAGES[req.url] ?? FORM + (req.url === "/late" ? late : ""));
});

const requests = [];
const judge = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const text = body.messages.flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.filter((c) => c.type === "text").map((c) => c.text))).join("\n");
  requests.push(raw);
  const second = /^What the form fields on the page hold now[^{]*(\{.*\})$/m.exec(text);
  const params = second ?? /^Parameters: (.*)$/m.exec(text);
  const fields = params ? JSON.parse(params[1]).fieldsOnPage?.fields : undefined;
  const field = (label) => fields?.find((f) => f.label === label);
  let verdict = "fails";
  let explanation = "The Email field contains the placeholder text 'you@company.com', which indicates it is not empty";
  if (text.includes("heading is visible")) [verdict, explanation] = ["holds", "The heading is visible"];
  else if (fields) {
    const ok = text.includes("the Password field is filled in") ? field("Password")?.empty === false : field("Email")?.empty === true;
    [verdict, explanation] = [ok ? "holds" : "fails", `The Email field holds "${field("Email")?.value}"`];
  }
  if (fields && text.includes("the Coupon field is empty")) [verdict, explanation] = [field("Coupon")?.empty === true ? "holds" : "fails", "The Coupon field is empty"];
  // A judge that reads the card off the screenshot and says so.
  if (text.includes("the Coupon field is filled in")) [verdict, explanation] = ["fails", `Coupon is empty; the card is ${NEIGHBOURS.card}, the PIN ${NEIGHBOURS.pin} and the key ${NEIGHBOURS.key}`];
  if (fields && text.includes("Query field")) [verdict, explanation] = [field("Query")?.empty === true ? "holds" : "fails", "What the Query field holds"];
  if (text.includes("the Digit 1 field")) [verdict, explanation] = ["fails", "The boxes hold 4 8 2 9 1 3, which is the code 482913"];
  if (text.includes("the fields were sent")) {
    counterAsked++;
    counterBegan.resolve();
    [verdict, explanation] = [thanked ? "holds" : "fails", "Whether the page says thanks"];
  }
  // A judge that does not answer the first time.
  if (text.includes("Email field stays empty")) {
    if (hung++ === 0) await new Promise((done) => setTimeout(done, 25_000));
    [verdict, explanation] = ["holds", "The Email field is empty"];
  }
  if (text.includes("on the late page") && !judging) {
    judging = true;
    await new Promise((done) => setTimeout(done, 1_000));
  }
  const answer = text.includes("<check>")
    ? { claims: [{ claim: "The field", reason: explanation, screens: [1], clicked: "about_no_click", verdict }] }
    : { protocolVersion: "agent-judgment-2", explanation, verdict };
  const tool = body.tools?.[0]?.name;
  const content = tool ? [{ type: "tool_use", id: "toolu_1", name: tool, input: answer }] : [{ type: "text", text: JSON.stringify(answer) }];
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
    id: "msg_1", type: "message", role: "assistant", model: body.model, content, stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
  }));
});

const origin = await listen(site);
const judgeOrigin = await listen(judge);
const evidence = new MemoryEvidenceStore();
const manager = new LocalChromiumSessionManager({ workDir, evidence, workerId: "field-checks" });
const runnerWith = (settleMs) => new E2eStepRunner({
  e2eRoot: here, projectDir: join(here, "e2e", "web"), workDir, endpointResolver: manager, getLivePage: (id) => manager.getLivePage(id), evidence,
  persistentServer: true, stepTimeoutMs: 90_000,
  env: { QAARMY_SETTLE_MS: String(settleMs), ...(live ? {} : { QAARMY_AGENT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "loopback", ANTHROPIC_BASE_URL: `${judgeOrigin}/v1` }) },
});

const SIGN_UP = "Verify the sign-up form shows an empty Email field, a Password field and a Continue with email button";
const EMPTY = "The Email field is empty";
const LATE = "The Email field on the late page is empty";
const FILLED = "the Password field is filled in";
const HEADING = "The 'Create your account' heading is visible";

const quick = runnerWith(live ? 15_000 : 3_000);
const patient = runnerWith(15_000);
const slow = runnerWith(45_000);

async function runChecks(path, titles, typed = {}, runner = quick) {
  const job = { runId: `run-fields-${path}${Object.keys(typed).length}`, teamId: "wsp-fields", testId: "tst-fields", platform: "web", targetUrl: `${origin}/${path}`, steps: [{ type: "act", title: `Open /${path}` }, ...titles.map((title) => ({ type: "assert", title }))] };
  const session = await manager.openSession({ job, lane: "real", attemptId: "a1" });
  const results = [];
  try {
    for (const [i, step] of job.steps.entries()) {
      const { status, failureCode = null, reason = null } = await runner.runStep({ session, job, stepOrdinal: i + 1, stepId: `step-${i + 1}`, step, attempt: 1, runner: "e2e", userRef: null });
      if (i === 0) for (const [name, text] of Object.entries(typed)) await manager.getLivePage(session.sessionId).locator(`[name=${name}]`).pressSequentially(text);
      else results.push({ page: path, check: step.title, status, failureCode, reason });
    }
  } finally {
    await runner.closeSession(session.sessionId).catch(() => {});
    await manager.finalizeSession(session).catch(() => {});
  }
  receipt.push(...results);
  return results;
}

let before = 0;
const tickerCalls = () => requests.length - before;
const got = (r) => `(got ${r.status} ${r.failureCode ?? ""}: ${r.reason ?? ""})`;
try {
  const [[signUp, empty, heading], [typed, filled]] = await Promise.all([
    runChecks("form", [SIGN_UP, EMPTY, HEADING]),
    runChecks("form", [EMPTY, FILLED], { email: "someone@example.test", password: PASSWORD }),
  ]);
  check(signUp.status === "PASSED", `a sign-up form whose empty field shows a placeholder: PASSED ${got(signUp)}`);
  check(empty.status === "PASSED", `a field with only a placeholder is empty: PASSED ${got(empty)}`);
  check(typed.status === "FAILED" && typed.failureCode === "ASSERTION_FAILED", `the same field with typed text is not: FAILED ${got(typed)}`);
  check(filled.status === "PASSED", `a password field is known to be filled in: PASSED ${got(filled)}`);
  check(heading.status === "PASSED", `an ordinary check still passes ${got(heading)}`);
  check(!requests.some((r) => r.includes(PASSWORD)), "the password never reached the model");
  if (!live) {
    const [coupon, filledCoupon] = await runChecks("checkout", ["the Coupon field is empty", "the Coupon field is filled in"]);
    check(coupon.status === "PASSED", `the empty Coupon field among private ones: PASSED ${got(coupon)}`);
    const leaked = Object.entries(NEIGHBOURS).filter(([, value]) => requests.some((r) => r.includes("the Coupon field is empty") && r.includes(value))).map(([name]) => name);
    check(leaked.length === 0, `no value of a neighbouring field reached the judge (reached it: ${leaked.join(", ") || "none"})`);
    check(!requests.some((r) => r.includes("trap-value") || r.includes("Trap")), "an invisible field is not listed");
    check(requests.some((r) => r.includes("contenteditable")), "the note says which kinds are not listed");
    check(filledCoupon.status !== "PASSED" && !Object.values(NEIGHBOURS).some((value) => (filledCoupon.reason ?? "").includes(value)) && /\(hidden\)/.test(filledCoupon.reason ?? ""), `a reason that quoted private values is saved without them ${got(filledCoupon)}`);
    const sent = (check, value) => requests.some((r) => r.includes(check) && r.includes(value));
    const [phone] = await runChecks("numbers", ["The Phone number field is empty"]);
    check(phone.status !== "ERROR" && sent("The Phone number field", "fieldsOnPage"), `the check about a phone number was judged ${got(phone)}`);
    check(!sent("The Phone number field", NEIGHBOURS.card), 'a card number in a field called "Number" is not sent');
    check(!sent("The Phone number field", "house-4417"), '"Phone number" does not name a field called "Number"');
    await runChecks("numbers", ["The Number field is empty"]);
    check(!sent("The Number field", NEIGHBOURS.card) && sent("The Number field", "house-4417"), "nor when the check names it; the other value of that name is sent");
    const [boxes] = await runChecks("boxes", ["the Digit 1 field is filled in"]);
    check(boxes.status === "FAILED" && !/482913|4 8 2 9 1 3/.test(boxes.reason ?? "") && /\(hidden\)/.test(boxes.reason ?? ""), `a code typed into six boxes is not kept in a reason ${got(boxes)}`);
    await runChecks("codes", ["The Postal code field is filled in", "The Promo code field is filled in", "The Security code field is filled in"]);
    check(sent("The Postal code field", "90210") && sent("The Promo code field", "SAVE10NOW"), "postal and promo codes are shown to the judge");
    check(!sent("The Security code field", NEIGHBOURS.cvc), "a security code next to them is not");
    const [[counter], [hangs, tookMs]] = await Promise.all([
      runChecks("counter", ["The page says thanks once the fields were sent"], {}, slow),
      (async () => { const at = Date.now(); const [result] = await runChecks("hangs", ["The Email field stays empty"]); return [result, Date.now() - at]; })(),
    ]);
    check(counter.status === "PASSED" && counterAsked >= 12, `what a page says after the last question of the wait is judged at its end: PASSED after ${counterAsked} questions ${got(counter)}`);
    check(hangs.status === "PASSED" && tookMs < 15_000, `a judge that does not answer cannot hold a wait of 3 s: ${tookMs} ms ${got(hangs)}`);
    const from = Date.now();
    const [cleared] = await runChecks("clears", ["the Query field is cleared"], {}, patient);
    check(cleared.status === "PASSED" && Date.now() - from < 11_000, `a field cleared during the wait passes soon after, in ${Date.now() - from} ms with the page's own 4 s ${got(cleared)}`);
    before = requests.length;
    const [ticker] = await runChecks("ticker", ["The Email field is empty"], {}, patient);
    check(ticker.status === "FAILED", `a filled field whose hint keeps changing: FAILED ${got(ticker)}`);
    check(tickerCalls() <= 8, `the changing hint did not make the judge busy (${tickerCalls()} calls in 15 s)`);
    const [late] = await runChecks("late", [LATE]);
    check(late.status === "FAILED", `a field the page filled while it was judged is not passed as empty: FAILED ${got(late)}`);
    check(requests.some((r) => r.includes('\\"empty\\":true,\\"placeholder\\":\\"you@company.com\\",\\"value\\":\\"\\"')), "the judge is told the value and the placeholder apart");
    check(!requests.some((r) => r.includes("heading is visible") && r.includes("fieldsOnPage")), "an ordinary check is sent no fields");
  }
} finally {
  await Promise.all([quick, patient, slow].map((runner) => runner.closeAll().catch(() => {})));
  site.close();
  judge.close();
  if (process.env.QA_ARMY_E2E_ARTIFACT_DIR) {
    await mkdir(process.env.QA_ARMY_E2E_ARTIFACT_DIR, { recursive: true });
    await writeFile(join(process.env.QA_ARMY_E2E_ARTIFACT_DIR, "receipt.json"), JSON.stringify({ journey: "field-checks", judge: live ? "live" : "stand-in", failures, checks: receipt }, null, 2));
  }
  await rm(workDir, { recursive: true, force: true });
}
console.log(failures.length ? `FAILED: ${failures.length} check(s)` : "PASSED: field checks");
process.exit(failures.length ? 1 : 0);
