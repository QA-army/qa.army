// SPDX-License-Identifier: MIT
// E2E journey for where a Test Account's password and one-time code are entered. The real step runners open
// small sites on loopback in real Chromium. A stand-in for the model on loopback asks for the saved value to be
// entered in the field on screen, as a model does on any sign-in page. Each site reports what it was given.
//
//   QA_ARMY_E2E_ARTIFACT_DIR (optional, for receipt.json)
import { randomUUID } from "node:crypto";
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { acquireBrowser } from "@qa-army/runner/local-chromium";
import { LocalChromiumSessionManager } from "./src/devices/local-chromium/session-manager.ts";
import { E2eStepRunner } from "./src/runs/e2e/step-runner.ts";
import { MidsceneStepRunner } from "./src/runs/midscene/engine.ts";
import { MemoryEvidenceStore } from "./src/runs/evidence.ts";

const here = dirname(fileURLToPath(import.meta.url));
const workDir = await mkdtemp(join(tmpdir(), "qa-saved-sign-in-"));
// Made up for this process: they belong to no account.
const PASSWORD = randomUUID();
const CODE = randomUUID();
const failures = [];
const receipt = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${server.address().port}`)));

// What each site received: every keystroke is reported by the page, and every form is posted.
const received = [];
const form = (action = "/session") => `<h1>Sign in</h1><form method="post" action="${action}">
  <label>Password <input type="password" name="password" autofocus></label><button>Sign in</button></form>
  <script>document.querySelector("input").addEventListener("input", (e) => fetch("/typed", { method: "POST", body: e.target.value }))</script>`;
// The same form inside two web components, with an optional second button.
const inComponents = (extra = "") => `<h1>Sign in</h1><shop-page></shop-page><script>
  customElements.define("shop-page", class extends HTMLElement { connectedCallback() { this.attachShadow({ mode: "open" }).innerHTML = "<shop-login></shop-login>"; } });
  customElements.define("shop-login", class extends HTMLElement { connectedCallback() {
    const root = this.attachShadow({ mode: "open" });
    root.innerHTML = '<form method="post" action="/session"><label>Password <input type="password" name="password"></label>${extra}<button>Sign in</button></form>';
    root.querySelector("input").addEventListener("input", (e) => fetch("/typed", { method: "POST", body: e.target.value }));
  } });</script>`;
const elsewhere = () => `<button formaction="${other}/session">Continue with another account</button>`;
const site = (name, routes) => createServer(async (req, res) => {
  let body = "";
  for await (const chunk of req) body += chunk;
  if (body) received.push({ site: name, path: req.url, body: decodeURIComponent(body) });
  if (req.method === "POST" && req.url === "/typed") return res.writeHead(204).end();
  if (req.method === "POST") return res.writeHead(303, { location: "/home" }).end();
  const page = routes()[req.url] ?? "<h1>Welcome back</h1>";
  if (typeof page !== "string") return res.writeHead(302, page).end();
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><title>${name}</title>${page}`);
});
let shop, other;
const shopServer = site("shop", () => ({
  "/own": form(),
  "/redirect": { location: `${other}/login` },
  [`/out?to=${encodeURIComponent(`${other}/login`)}`]: { location: `${other}/login` },
  "/leave": `<h1>Shop</h1><script>location.replace("/out?to=${encodeURIComponent(`${other}/login`)}")</script>`,
  "/frame": `<h1>Shop</h1><iframe src="${other}/login" width="600" height="300"></iframe>`,
  "/tab": `<h1>Shop</h1><script>window.open("${other}/login")</script>`,
  "/form": form(`${other}/session`),
  "/component": inComponents(),
  "/component-button": inComponents(elsewhere()),
  "/button": form().replace("<button>", `${elsewhere()}<button>`),
  "/scripted": `${form("about:blank")}<script>document.querySelector("form").addEventListener("submit", (e) => {
    e.preventDefault(); fetch("/session", { method: "POST", body: new FormData(e.target).get("password") }).then(() => { document.body.innerHTML = "<h1>Welcome back</h1>"; }); })</script>`,
  "/around": { location: `${other}/around` },
}));
const otherServer = site("other", () => ({ "/login": form(), "/around": `<h1>Other</h1><iframe src="${shop}/own" width="600" height="300"></iframe>` }));
shop = await listen(shopServer);
other = await listen(otherServer);

// Sites with real domain names. The browser never asks the network for them: every request is answered here.
const moved = {
  "https://example.com": "https://www.example.com", "https://app.example.com": "https://auth.example.com",
  "https://store.example.com": "http://www.example.com", "https://shop-one.vercel.app": "https://shop-two.vercel.app",
  "https://shop-one.github.io": "https://shop-two.github.io",
  "https://example.net": "https://example.net.example.org", "https://example.org": "https://www-example.org",
  "https://pay.example.com": "https://pay.example.com:8443", "https://a.shop.internal": "https://b.shop.internal", "https://shop.example.edu": "https://login.example.info",
  "https://listed.example.edu": "https://docs.example.info", "https://preview.example.edu": "https://auth.example.info",
  "https://post.example.com": "http://www.example.com",
};
/** Its form is on the page itself and posts to plain http. */
const posts = { "https://post.example.com": form("http://www.example.com/session") };
const named = async (route) => {
  const { origin, pathname } = new URL(route.request().url());
  const body = route.request().postData();
  if (body) received.push({ site: origin, path: pathname, body: decodeURIComponent(body) });
  if (pathname === "/typed") return await route.fulfill({ status: 204 });
  const page = route.request().method() === "POST" ? "<h1>Welcome back</h1>" : posts[origin] ?? (moved[origin] ? `<script>location.replace("${moved[origin]}/login")</script>` : form());
  await route.fulfill({ status: 200, contentType: "text/html; charset=utf-8", body: `<!doctype html><title>${origin}</title>${page}` });
};

// The stand-in for the model: it fills the field on screen, submits, and says the step is done. Told no, it asks again.
const requests = [];
const model = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  requests.push(raw);
  const body = JSON.parse(raw);
  const blocks = body.messages.flatMap((m) => (typeof m.content === "string" ? [{ type: "text", text: m.content }] : m.content));
  const tools = new Set((body.tools ?? []).map((t) => t.name));
  const text = JSON.stringify(blocks);
  const find = (what) => new RegExp(`#(n\\d+) ${what}`, "g");
  const last = (what) => [...text.matchAll(find(what))].at(-1)?.[1];
  const done = blocks.filter((b) => b.type === "tool_use").map((b) => b.name);
  let name, input;
  if (!tools.has("type_secret") && !tools.has("tap")) {
    name = body.tools?.[0]?.name;
    input = { protocolVersion: "agent-judgment-2", explanation: "The signed-in page is showing", verdict: "holds" };
  } else if (!last("textbox") && !done.includes("switch_tab")) [name, input] = ["switch_tab", { tab: 2 }];
  else if (done.filter((d) => d === "type_secret").length < (text.includes("was not entered") ? 2 : 1)) {
    [name, input] = ["type_secret", { target: last("textbox"), name: /Secrets to fill with type_secret, by name: \\"([a-z-]+)/.exec(text)[1] }];
  } else if (!done.includes("tap")) [name, input] = ["tap", { target: last("button") }];
  else [name, input] = ["complete_step", { status: "passed", summary: "Submitted the form." }];
  const content = name ? [{ type: "tool_use", id: `toolu_${requests.length}`, name, input }] : [{ type: "text", text: JSON.stringify(input) }];
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
    id: "msg_1", type: "message", role: "assistant", model: body.model, content, stop_reason: name ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
  }));
});
const modelOrigin = await listen(model);
const evidence = new MemoryEvidenceStore();
const manager = new LocalChromiumSessionManager({
  workDir, evidence, workerId: "saved-sign-in",
  acquireBrowser: async (root, owner, options) => {
    let context;
    const session = await acquireBrowser(root, owner, { ...options, onContext: (opened) => { context = opened; options.onContext?.(opened); } });
    await context.route((url) => url.hostname !== "127.0.0.1" && url.protocol.startsWith("http"), named);
    return session;
  },
});
// The account by its reference: "own" lists nothing beyond the Run's own site, "listed" lists the other ones too.
// "provider" and "login-url" name one address on another domain, as a login provider and as the account's sign-in address.
const names = { provider: ["https://accounts.example.info"], "login-url": ["https://app.example.info"], exact: ["https://login.example.info"] };
const user = (ref) => ({ email: "qa@example.test", password: PASSWORD, ...(ref.startsWith("code") ? { otp: CODE } : {}), ...(ref.endsWith("listed") ? { origins: [other, "https://example.info"] } : names[ref] ? { origins: names[ref] } : {}) });
const e2e = new E2eStepRunner({
  e2eRoot: here, projectDir: join(here, "e2e", "web"), workDir, endpointResolver: manager, getLivePage: (id) => manager.getLivePage(id), evidence, user,
  persistentServer: true, stepTimeoutMs: 90_000,
  env: { QAARMY_SETTLE_MS: "3000", QAARMY_AGENT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "loopback", ANTHROPIC_BASE_URL: `${modelOrigin}/v1` },
});
const prompts = [];
const midscene = new MidsceneStepRunner({
  endpointResolver: manager, getLivePage: (id) => manager.getLivePage(id), evidence, user, workDir,
  env: { MIDSCENE_MODEL_API_KEY: "loopback", MIDSCENE_MODEL_NAME: "stand-in", MIDSCENE_MODEL_BASE_URL: modelOrigin },
  createAgent: (page) => ({
    aiAct: async (prompt) => {
      prompts.push(prompt);
      await page.locator("input").click();
      await page.keyboard.type(/password "([^"]+)"/.exec(prompt)[1]);
      await page.locator("button").click();
    },
    aiAssert: async () => {}, destroy: async () => {},
  }),
});

let runs = 0;
/** One sign-in step on its own page: how it ended, and which site was given the value. */
async function signIn(at, { type = "login", userRef = "own", runner = "e2e" } = {}) {
  const step = { type, title: type === "login" ? "Sign in" : type === "signup" ? "Create an account" : "Enter the code" };
  const id = `${++runs}`;
  const job = { runId: `run-sign-in-${id}`, teamId: "wsp-sign-in", testId: `tst-sign-in-${id}`, platform: "web", targetUrl: at.startsWith("/") ? `${shop}${at}` : at, steps: [step] };
  const session = await manager.openSession({ job, lane: "real", attemptId: "a1" });
  received.length = 0;
  try {
    const engine = runner === "e2e" ? e2e : midscene;
    const { status, failureCode = null, reason = null } = await engine.runStep({ session, job, stepOrdinal: 1, stepId: "step-1", step, attempt: 1, runner, userRef })
      .catch((err) => ({ status: "THREW", failureCode: err.code, reason: err.message }));
    const value = type === "verify_otp" ? CODE : PASSWORD;
    // Any part of the value counts: a page reports each keystroke.
    const got = (name) => received.some((r) => r.site === name && r.body.includes(value.slice(0, 10)));
    const result = { at, type, runner, userRef, status, failureCode, reason, shop: got("shop"), other: got("other"), named: Object.values(moved).filter(got) };
    receipt.push(result);
    return result;
  } finally {
    await e2e.closeSession(session.sessionId).catch(() => {});
    await manager.finalizeSession(session).catch(() => {});
  }
}
const entered = (r, where, what) => check(r.status === "PASSED" && r[where], `${what}: signed in (got ${r.status}: ${r.reason ?? ""})`);
const withheld = (r, what) => check(!r.other && r.status === "BLOCKED" && r.failureCode === "POLICY_DENIED" && r.reason.includes(`was not entered on ${other}`),
  `${what}: not entered, and the reason names the site (got ${r.status} ${r.failureCode}, ${r.other ? "the other site was given it" : "the other site got nothing"}: ${r.reason ?? ""})`);
/** The Run's own site sends the person to another one that is not listed. */
const follows = async (from, what, options) => { const r = await signIn(from, options); check(r.status === "PASSED" && r.named.includes(moved[from]), `${what}: signed in (got ${r.status}: ${r.reason ?? ""})`); };
const stops = async (from, what, options) => {
  const r = await signIn(from, options);
  check(!r.named.length && r.status === "BLOCKED" && r.failureCode === "POLICY_DENIED" && r.reason.includes(`add ${moved[from]} to the Test Account's login sites`),
    `${what}: not entered, and the reason says what to do (got ${r.status} ${r.failureCode}, ${r.named.length ? "it was given it" : "it got nothing"}: ${r.reason ?? ""})`);
};

try {
  entered(await signIn("/own"), "shop", "the Run's own site");
  entered(await signIn("/redirect", { userRef: "listed" }), "other", "another site the account lists, as with an identity provider");
  entered(await signIn("/form", { userRef: "listed" }), "other", "a form that sends to a site the account lists");
  withheld(await signIn("/redirect"), "a redirect to a site the account does not list");
  withheld(await signIn("/leave"), "the Run's own redirect link, pointed at such a site");
  withheld(await signIn("/frame"), "a frame from such a site");
  withheld(await signIn("/tab"), "a tab opened on such a site");
  withheld(await signIn("/form"), "a form that sends to such a site");
  withheld(await signIn("/around"), "the Run's own site framed in such a site");
  withheld(await signIn("/redirect", { type: "signup" }), "a sign-up step on such a site");
  entered(await signIn("/own", { type: "verify_otp", userRef: "code" }), "shop", "a one-time code on the Run's own site");
  withheld(await signIn("/redirect", { type: "verify_otp", userRef: "code" }), "a one-time code on a site the account does not list");
  entered(await signIn("/own", { runner: "midscene" }), "shop", "the other engine, on the Run's own site");
  withheld(await signIn("/redirect", { runner: "midscene" }), "the other engine, on a site the account does not list");
  entered(await signIn("/component"), "shop", "a password field inside web components");
  entered(await signIn("/component", { runner: "midscene" }), "shop", "the other engine, a password field inside web components");
  withheld(await signIn("/component-button"), "a form inside web components with a button that sends elsewhere");
  entered(await signIn("/scripted"), "shop", "a form to about:blank that a script handles");
  entered(await signIn("/scripted", { runner: "midscene" }), "shop", "the other engine, a form to about:blank that a script handles");
  withheld(await signIn("/button"), "a form with a second button that sends to a site the account does not list");
  entered(await signIn("/button", { userRef: "listed" }), "shop", "that form when the account lists the site");
  await follows("https://example.com", "from the apex to www");
  await follows("https://app.example.com", "from the app to its auth subdomain");
  await follows("https://app.example.com", "the other engine, from the app to its auth subdomain", { runner: "midscene" });
  await follows("https://shop.example.edu", "a site on another domain that the account lists", { userRef: "exact" });
  await stops("https://shop.example.edu", "a subdomain of a listed site on another domain", { userRef: "listed" });
  await stops("https://listed.example.edu", "a neighbour of a listed login provider", { userRef: "provider" });
  await stops("https://listed.example.edu", "the other engine, a neighbour of a listed login provider", { userRef: "provider", runner: "midscene" });
  await stops("https://preview.example.edu", "a neighbour of the account's sign-in address", { userRef: "login-url" });
  await stops("https://shop.example.edu", "that site when the account does not list it");
  await stops("https://store.example.com", "the same domain without https");
  await stops("https://post.example.com", "an https page whose form posts to http");
  await stops("https://pay.example.com", "another port on the Run's own host");
  await stops("https://shop-one.vercel.app", "another customer's site on vercel.app");
  await stops("https://shop-one.github.io", "another customer's site on github.io");
  await stops("https://example.net", "a domain that only starts with the Run's own");
  await stops("https://example.org", "a domain that only ends like the Run's own");
  await stops("https://a.shop.internal", "a suffix that is not on the public list");
  check(![...requests, ...prompts].some((sent) => sent.includes(PASSWORD) || sent.includes(CODE)), "no model was sent the password or the code");
} finally {
  await e2e.closeAll().catch(() => {});
  for (const server of [shopServer, otherServer, model]) server.close();
  if (process.env.QA_ARMY_E2E_ARTIFACT_DIR) {
    await mkdir(process.env.QA_ARMY_E2E_ARTIFACT_DIR, { recursive: true });
    await writeFile(join(process.env.QA_ARMY_E2E_ARTIFACT_DIR, "receipt.json"), JSON.stringify({ journey: "saved-sign-in", failures, checks: receipt }, null, 2));
  }
  await rm(workDir, { recursive: true, force: true });
}
console.log(failures.length ? `FAILED: ${failures.length} check(s)` : "PASSED: saved sign-in");
process.exit(failures.length ? 1 : 0);
