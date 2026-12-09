// SPDX-License-Identifier: MIT
// E2E journey for planPrCheck (Hermes L2, first increment): one Hermes Soldier plans one real PR.
// It runs the planning activity on a recorded planning input (the PR's exact diff and the Project's
// authorized saved Tests, read through gh and the qa-army CLI), with the pinned qa-army-test-writing
// skill and a real model call through Hermes. It passes only when Hermes loaded the pinned skill
// byte for byte, the plan validates (scope, revisions, at most 10 items, named prerequisites) and is
// ACCEPTED with nonempty Dynamic coverage for a customer-behavior change, and a second call for the
// same verification attempt returns the stored plan without another model call. It then replays the
// validator on altered copies of the same proposal to show scope, revision, size and empty-Dynamic
// failures are refused.
//
//   PLAN_INPUT        planning input JSON (PlanPrCheckInput)
//   PLAN_OUT          where plan.json, receipt.json, dynamic-test.json and verify.log are written
//   HERMES_ROOT       pinned hermes-agent checkout; HERMES_PYTHON its Python with the bedrock extra
//   SKILLS_REPO       QA-army/skills checkout holding the pinned revision
//   SOURCE_REPO       optional read-only checkout of the PR's repository holding its head (source at head)
//   HERMES_MODEL      default us.anthropic.claude-sonnet-4-6 (Bedrock inference profile, us-west-2)
//   AWS_PROFILE, AWS_REGION, AWS_CONFIG_FILE: the model's credential chain (never read here). Where the
//     profile uses `aws login`, point AWS_CONFIG_FILE at a profile whose credential_process is
//     `aws configure export-credentials --profile <p> --format process`, so boto3 needs no extra package.
import { createHash } from "node:crypto";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createFilePlanStore, createPlanPrCheckActivity, validatePlan } from "./src/temporal/plan-pr-check.ts";

const here = dirname(fileURLToPath(import.meta.url));
const env = process.env;
const input = JSON.parse(await readFile(resolve(env.PLAN_INPUT), "utf8"));
const out = resolve(env.PLAN_OUT);
await mkdir(out, { recursive: true });
const storeDir = join(out, "store");
await rm(storeDir, { recursive: true, force: true });
const soul = await readFile(join(here, "hermes", "SOUL.md"), "utf8");
const region = env.AWS_REGION || "us-west-2";
const hermes = {
  python: env.HERMES_PYTHON, hermesRoot: resolve(env.HERMES_ROOT), harness: join(here, "hermes", "plan-pr-check.py"),
  soulSha256: createHash("sha256").update(soul).digest("hex"),
  model: env.HERMES_MODEL || "us.anthropic.claude-sonnet-4-6", provider: "bedrock",
  baseUrl: `https://bedrock-runtime.${region}.amazonaws.com`, skillsRepo: resolve(env.SKILLS_REPO),
  allowedHostSuffixes: [".amazonaws.com"],
  ...(env.SOURCE_REPO ? { sourceRepos: { [input.repo]: resolve(env.SOURCE_REPO) } } : {}),
  env: { HOME: env.HOME || homedir(), AWS_REGION: region, ...(env.AWS_PROFILE ? { AWS_PROFILE: env.AWS_PROFILE } : {}),
    ...(env.AWS_CONFIG_FILE ? { AWS_CONFIG_FILE: env.AWS_CONFIG_FILE } : {}) },
  pricePerMTok: { input: 3, output: 15, cacheRead: 0.3, cacheWrite: 3.75 }, budgetSeconds: 300,
};

const log = [];
const failures = [];
const check = (ok, msg) => { log.push(`${ok ? "ok  " : "FAIL"} ${msg}`); if (!ok) failures.push(msg); };

let modelCalls = 0;
const activity = createPlanPrCheckActivity({ store: createFilePlanStore(storeDir), hermes });
const started = Date.now();
const plan = await activity.planPrCheck(input);
modelCalls += plan.soldier.usage.api_calls;
const tookMs = Date.now() - started;
await writeFile(join(out, "plan.json"), JSON.stringify(plan, null, 2));

check(plan.skill.loadedSha256 === plan.skill.sha256, `Hermes loaded ${plan.skill.name} at ${plan.skill.revision.slice(0, 7)} byte for byte (sha256 ${plan.skill.sha256.slice(0, 16)}…, loader ${plan.skill.loader})`);
check(plan.soldier.usage.api_calls > 0 && plan.soldier.usage.input_tokens > 0, `a real model call: ${plan.soldier.model} via ${plan.soldier.provider}, ${plan.soldier.usage.api_calls} calls, ${plan.soldier.usage.input_tokens} in / ${plan.soldier.usage.output_tokens} out tokens, ~$${plan.soldier.costUsd}`);
check(plan.soldier.toolCalls.some((c) => c.tool === "read_change") && plan.soldier.toolCalls.some((c) => c.tool === "qa_api_call"), `the Soldier read the change and the API projection (${plan.soldier.toolCalls.map((c) => c.tool).join(", ")})`);
if (env.SOURCE_REPO) check(plan.soldier.toolCalls.some((c) => /searchSource|readSourceFile/.test(c.arguments)), "the Soldier read source at the PR head");
check(plan.state === "ACCEPTED", `plan ${plan.state}${plan.issues.length ? ": " + plan.issues.join("; ") : ""}`);
const p = plan.proposal;
check(p?.classification === "customer-behavior", `classification ${p?.classification}`);
check((p?.dynamic ?? []).length > 0, `nonempty Dynamic coverage (${(p?.dynamic ?? []).length} item(s), modes ${(p?.dynamic ?? []).map((d) => d.mode).join(", ")})`);
check(plan.tests.length + plan.toAuthor.length <= 25, `${plan.tests.length} saved + ${plan.toAuthor.length} authored items within the cap of 25`);

const again = await activity.planPrCheck(input);
check(again.planDigest === plan.planDigest && again.soldier.finishedAt === plan.soldier.finishedAt, `a second call for ${input.verificationId}/${input.attempt} returns the stored plan (digest ${plan.planDigest.slice(0, 16)}…), no second model call`);

// The validator on altered copies of the same proposal.
if (p) {
  const clone = () => JSON.parse(JSON.stringify(p));
  const foreign = clone(); foreign.regression = [{ testId: "tst_00000000000000000000000000000000", revision: "x", why: "not this Project's" }];
  check(validatePlan(input, foreign).state === "REJECTED", "a Test outside the Project is refused");
  const stale = clone();
  stale.regression = [{ ...(p.regression[0] ?? { testId: input.tests.find((t) => t.enabled).testId, why: "w" }), revision: "1970-01-01T00:00:00.000Z" }];
  check(validatePlan(input, stale).state === "REJECTED", "a stale Test revision is refused");
  const many = clone(); const enabled = input.tests.filter((t) => t.enabled);
  many.regression = Array.from({ length: 26 }, (_, idx) => ({ testId: (enabled[idx % enabled.length] ?? input.tests[0]).testId, revision: (enabled[idx % enabled.length] ?? input.tests[0]).revision, why: "w" }));
  check(validatePlan(input, many).state === "REJECTED", `${many.regression.length + many.dynamic.length} items over the cap are refused`);
  const empty = clone(); empty.dynamic = [];
  check(validatePlan(input, empty).state === "INCOMPLETE", "a customer-behavior plan with empty Dynamic is INCOMPLETE, never accepted");
  const noOwner = clone(); if (noOwner.dynamic[0]) noOwner.dynamic[0].testData = [{ name: "x", state: "y", setup: { owner: "", how: "" } }];
  check(validatePlan(input, noOwner).state === "REJECTED", "test data without a named setup owner is refused");
  const login = clone(); const authored = login.dynamic.find((d) => d.mode === "author");
  if (authored) { authored.test.steps.unshift({ type: "login", instruction: "Sign in" }); check(validatePlan(input, login).state === "REJECTED", "a login Step on the Web lane is refused"); }
  const acct = clone(); if (acct.dynamic[0]) acct.dynamic[0].startingState += " Signed in as tac_ffffffffffffffffffffffffffffffff.";
  check(validatePlan(input, acct).state === "REJECTED", "a Test Account outside the Project's Tests is refused");
  const abs = clone(); const absAuthored = abs.dynamic.find((d) => d.mode === "author");
  if (absAuthored) { absAuthored.test.steps.unshift({ type: "act", instruction: "Open https://app.qa.army/dashboard" }); check(validatePlan(input, abs).state === "REJECTED", "an absolute URL off the preview origin is refused"); }
  const cond = clone(); const condAuthored = cond.dynamic.find((d) => d.mode === "author");
  if (condAuthored) { condAuthored.test.steps.push({ type: "assert", instruction: "If the banner is visible, verify it is green" }); check(validatePlan(input, cond).state === "REJECTED", "a conditional Step is refused"); }
  const nod = clone(); const nodAuthored = nod.dynamic.find((d) => d.mode === "author");
  if (nodAuthored) { const act = nodAuthored.test.steps.findIndex((st) => st.type !== "assert"); nodAuthored.distinguishingStep = act < 0 ? 99 : act; check(validatePlan(input, nod).state === "REJECTED", "a distinguishingStep that is not an assert Step is refused"); }
}

// The authored Dynamic Test, in the two shapes its runners read.
const byId = new Map(input.tests.map((t) => [t.testId, t]));
const dynamicTests = (p?.dynamic ?? []).map((d, i) => d.mode === "author" ? {
  index: i, mode: "author", behavior: d.behavior, actor: d.actor, startingState: d.startingState, testData: d.testData,
  action: d.action, expectedOutcome: d.expectedOutcome, distinguishingEvidence: d.distinguishingEvidence, changeEvidence: d.changeEvidence,
  // Seat 1's reference store (packages/workflow verify-pr-check.mjs newTest): steps as { type, title }.
  distinguishingStep: d.distinguishingStep, distinguishingAssertion: d.test.steps[d.distinguishingStep]?.instruction,
  referenceTest: { name: d.test.name, description: d.test.description, steps: d.test.steps.map((s) => ({ type: s.type, title: s.instruction })) },
  // Hosted Test API (SaveTestRequest, skill "Save directly through the Test API").
  saveTestRequest: { name: d.test.name, description: d.test.description, group_id: null, enabled: true, allow_web_search: false, deep_thinking: false,
    location_override: null, viewport: { width: 1440, height: 900 }, device_name: null,
    steps: d.test.steps.map((s) => ({ type: s.type, instruction: s.instruction, enabled: true, ...(s.verification ? { verification: s.verification } : {}) })) },
} : { index: i, mode: "cite", cite: d.cite, citedTest: byId.get(d.cite?.testId)?.name, behavior: d.behavior });
await writeFile(join(out, "dynamic-test.json"), JSON.stringify(dynamicTests, null, 2));

const receipt = {
  journey: "verify-plan-pr-check.mjs", passed: failures.length === 0, failures, tookMs,
  pr: { repo: input.repo, number: input.prNumber, base: input.baseSha, head: input.headSha, changedFiles: input.diff.files },
  verification: { id: input.verificationId, attempt: input.attempt }, project: input.projectId,
  authorizedTests: input.tests.length, approvedMemory: input.memory.length,
  skill: plan.skill, soldier: { ...plan.soldier, toolCalls: plan.soldier.toolCalls.length, finalResponse: undefined },
  state: plan.state, issues: plan.issues, planDigest: plan.planDigest, inputDigest: plan.inputDigest,
  regression: (p?.regression ?? []).map((r) => ({ ...r, name: byId.get(r.testId)?.name })),
  dynamic: dynamicTests.map((d) => ({ mode: d.mode, name: d.referenceTest?.name ?? d.citedTest, steps: d.referenceTest?.steps.length })),
  modelCalls,
};
await writeFile(join(out, "receipt.json"), JSON.stringify(receipt, null, 2));
log.push("", failures.length ? `planPrCheck journey FAILED (${failures.length})` : `planPrCheck journey passed; artifacts in ${out}`);
await writeFile(join(out, "verify.log"), log.join("\n") + "\n");
console.log(log.join("\n"));
process.exit(failures.length ? 1 : 0);
