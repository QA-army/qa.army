// SPDX-License-Identifier: MIT
// E2E journey for checks about where a link goes. The real E2eStepRunner opens a small site on loopback in real
// Chromium and judges each check through the real e2e runner. By default the judge is a stand-in for the
// Anthropic API on loopback that knows only what it is sent: it answers from the page's links in the request, and
// "inconclusive" when they are missing, as a model did when it was shown the screenshot alone.
//
//   QA_ARMY_LINK_JUDGE=live  use the configured model instead (lib/agent.ts), to check that a real one decides
//   QA_ARMY_E2E_ARTIFACT_DIR (optional, for receipt.json)
import { createServer } from "node:http";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { LocalChromiumSessionManager } from "./src/devices/local-chromium/session-manager.ts";
import { E2eStepRunner } from "./src/runs/e2e/step-runner.ts";
import { MemoryEvidenceStore } from "./src/runs/evidence.ts";

const live = process.env.QA_ARMY_LINK_JUDGE === "live";
const here = dirname(fileURLToPath(import.meta.url));
const workDir = await mkdtemp(join(tmpdir(), "qa-link-targets-"));
const failures = [];
const receipt = [];
const check = (ok, what) => { console.log(`${ok ? "ok  " : "FAIL"} ${what}`); if (!ok) failures.push(what); };
const listen = (server) => new Promise((done) => server.listen(0, "127.0.0.1", () => done(`http://127.0.0.1:${server.address().port}`)));

// Two links with the same words. The header's carries a token, which must never reach the model.
const TOKEN = "private-to-this-visitor";
const site = createServer((req, res) => {
  const to = req.url === "/broken" ? "sales@example.test" : "hello@example.test";
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" }).end(`<!doctype html><title>Agents</title>
    <header><a href="/contact?session=${TOKEN}">Talk to us</a> <a href="/pricing?plan=pro&session=${TOKEN}">Pricing</a></header>
    <main><section><h2>Scope your private agent</h2><p>Tell us what you need.</p>
    <a href="mailto:${to}?subject=Private%20agent%20inquiry">Talk to us</a></section></main>`);
});

const requests = [];
const judge = createServer(async (req, res) => {
  let raw = "";
  for await (const chunk of req) raw += chunk;
  const body = JSON.parse(raw);
  const text = body.messages.flatMap((m) => (typeof m.content === "string" ? [m.content] : m.content.filter((c) => c.type === "text").map((c) => c.text))).join("\n");
  requests.push(text);
  const params = /^Parameters: (.*)$/m.exec(text);
  const links = params ? JSON.parse(params[1]).linksOnPage?.links : undefined;
  let verdict = "inconclusive";
  let explanation = "The link target cannot be read from the screenshot";
  if (text.includes("heading is visible")) [verdict, explanation] = ["holds", "The heading is visible"];
  else if (links) {
    const pricing = text.includes("Pricing link");
    const link = links.find((l) => (pricing ? l.text === "Pricing" : l.text === "Talk to us" && l.section === "Scope your private agent"));
    const right = pricing ? link?.goesTo.includes("/pricing?plan=pro") : link?.goesTo === "mailto:hello@example.test?subject=Private agent inquiry";
    [verdict, explanation] = [right ? "holds" : "fails", `The link goes to ${link?.goesTo}`];
  }
  const answer = { protocolVersion: "agent-judgment-2", explanation, verdict };
  const tool = body.tools?.[0]?.name;
  const content = tool ? [{ type: "tool_use", id: "toolu_1", name: tool, input: answer }] : [{ type: "text", text: JSON.stringify(answer) }];
  res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify({
    id: "msg_1", type: "message", role: "assistant", model: body.model, content, stop_reason: tool ? "tool_use" : "end_turn", stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 },
  }));
});

const origin = await listen(site);
const judgeOrigin = await listen(judge);
const evidence = new MemoryEvidenceStore();
const manager = new LocalChromiumSessionManager({ workDir, evidence, workerId: "link-targets" });
const runner = new E2eStepRunner({
  e2eRoot: here, projectDir: join(here, "e2e", "web"), workDir, endpointResolver: manager, getLivePage: (id) => manager.getLivePage(id), evidence,
  persistentServer: true, stepTimeoutMs: 90_000,
  env: { QAARMY_SETTLE_MS: live ? "15000" : "3000", ...(live ? {} : { QAARMY_AGENT_PROVIDER: "anthropic", ANTHROPIC_API_KEY: "loopback", ANTHROPIC_BASE_URL: `${judgeOrigin}/v1` }) },
});

const EMAIL = "Check the link target of the 'Talk to us' button in the 'Scope your private agent' section without clicking it: it is an email link (mailto) to hello@example.test with the subject 'Private agent inquiry'.";
const PRICING = "The Pricing link points to /pricing with plan=pro";
const HEADING = "The 'Scope your private agent' heading is visible";

async function runChecks(path, titles) {
  const job = { runId: `run-links-${path}`, teamId: "wsp-links", testId: `tst-links-${path}`, platform: "web", targetUrl: `${origin}/${path}`, steps: titles.map((title) => ({ type: "assert", title })) };
  const session = await manager.openSession({ job, lane: "real", attemptId: "a1" });
  const results = [];
  try {
    for (const [i, step] of job.steps.entries()) {
      const { status, failureCode = null, reason = null, activities = [] } = await runner.runStep({ session, job, stepOrdinal: i + 1, stepId: `step-${i + 1}`, step, attempt: 1, runner: "e2e", userRef: null });
      results.push({ page: path, check: step.title, status, failureCode, reason, judgedFrom: activities.find((a) => a.judgedFrom)?.judgedFrom ?? null });
    }
  } finally {
    await runner.closeSession(session.sessionId).catch(() => {});
    await manager.finalizeSession(session).catch(() => {});
  }
  receipt.push(...results);
  return results;
}

try {
  const [[email, pricing, heading], [wrong]] = await Promise.all([runChecks("right", [EMAIL, PRICING, HEADING]), runChecks("broken", [EMAIL])]);
  check(email.status === "PASSED", `the email link's address and subject are right: PASSED (got ${email.status}: ${email.reason ?? ""})`);
  check(pricing.status === "PASSED", `the query the check names is right: PASSED (got ${pricing.status}: ${pricing.reason ?? ""})`);
  check(wrong.status === "FAILED" && wrong.failureCode === "ASSERTION_FAILED" && /sales@example\.test/.test(wrong.reason), `the email link goes to another address: FAILED, naming it (got ${wrong.status}: ${wrong.reason ?? ""})`);
  check(heading.status === "PASSED", `an ordinary check still passes (got ${heading.status})`);
  check(email.judgedFrom?.dom === true && heading.judgedFrom?.dom === false, "the record says the link check read the page, and the ordinary one only the screenshot");
  if (!live) {
    check(requests.length > 0 && !requests.some((r) => r.includes(TOKEN)), "no link's token reached the model");
    check(!requests.some((r) => r.includes("heading is visible") && r.includes("linksOnPage")), "an ordinary check is sent no links");
  }
} finally {
  await runner.closeAll().catch(() => {});
  site.close();
  judge.close();
  if (process.env.QA_ARMY_E2E_ARTIFACT_DIR) {
    await mkdir(process.env.QA_ARMY_E2E_ARTIFACT_DIR, { recursive: true });
    await writeFile(join(process.env.QA_ARMY_E2E_ARTIFACT_DIR, "receipt.json"), JSON.stringify({ journey: "link-target-checks", judge: live ? "live" : "stand-in", failures, checks: receipt }, null, 2));
  }
  await rm(workDir, { recursive: true, force: true });
}
console.log(failures.length ? `FAILED: ${failures.length} check(s)` : "PASSED: link target checks");
process.exit(failures.length ? 1 : 0);
