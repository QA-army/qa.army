import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { createApiServer } from "../../../apps/api/http.mjs";
import { openStore } from "../../../apps/api/store.mjs";
import {
  REPO_ROOT,
  buildSessionRunContext,
  commitSessionMemoryReceipt,
  loadSkillRegistry,
  readSessionMemoryContext,
  runHermesTurn,
  scrubHermesEnv,
  scrubSecretText,
} from "../index.js";

const sha256 = (text) => createHash("sha256").update(text).digest("hex");

test("scrubHermesEnv strips all device, provider, bypass, API, LLM, AWS, and database secrets", () => {
  const syntheticOpenAi = ["sk", "example", "openai", "secret", "000000"].join("-");
  const syntheticAnthropic = ["sk", "ant", "example", "000000"].join("-");
  const syntheticGh = ["ghp", "exampletokenvalue000000000000"].join("_");
  const syntheticStripe = ["sk", "live", "example000000000000"].join("_");
  const scrubbed = scrubHermesEnv({
    PATH: "/usr/bin:/bin",
    HOME: "/tmp/hermes",
    HYPERBROWSER_API_KEY: "hb_secret_123",
    BROWSERSTACK_ACCESS_KEY: "bs_secret_456",
    APPETIZE_API_TOKEN: "ap_secret_789",
    TEST_ACCOUNT_PASSWORD: "pw_secret",
    VERCEL_AUTOMATION_BYPASS_SECRET: "vc_secret",
    DATABASE_URL: "postgres://user:pass@db/prod",
    PGPASSWORD: "db_secret",
    QA_ARMY_API_KEY: "qa_secret",
    QA_ARMY_ACCESS_TOKEN: "qa_tok",
    OPENAI_API_KEY: syntheticOpenAi,
    ANTHROPIC_API_KEY: syntheticAnthropic,
    AWS_SECRET_ACCESS_KEY: "aws_secret",
    AWS_SESSION_TOKEN: "aws_session",
    GITHUB_TOKEN: syntheticGh,
    TEMPORAL_API_KEY: "tmp_secret",
    NANGO_SECRET_KEY: "nango_secret",
    STRIPE_SECRET_KEY: syntheticStripe,
    QA_ARMY_API_URL: "https://api.qa.army/v1",
  });

  assert.equal(scrubbed.QA_ARMY_API_URL, "https://api.qa.army/v1");
  for (const key of [
    "HYPERBROWSER_API_KEY",
    "BROWSERSTACK_ACCESS_KEY",
    "APPETIZE_API_TOKEN",
    "TEST_ACCOUNT_PASSWORD",
    "VERCEL_AUTOMATION_BYPASS_SECRET",
    "DATABASE_URL",
    "PGPASSWORD",
    "QA_ARMY_API_KEY",
    "QA_ARMY_ACCESS_TOKEN",
    "OPENAI_API_KEY",
    "ANTHROPIC_API_KEY",
    "AWS_SECRET_ACCESS_KEY",
    "AWS_SESSION_TOKEN",
    "GITHUB_TOKEN",
    "TEMPORAL_API_KEY",
    "NANGO_SECRET_KEY",
    "STRIPE_SECRET_KEY",
  ]) {
    assert.equal(key in scrubbed, false, `${key} must be stripped`);
  }

  // Python sandbox must also reject leaked secrets even if invoked directly.
  assert.throws(() => {
    execFileSync(
      "python3",
      [join(REPO_ROOT, "packages/hermes/soldier_brain.py")],
      {
        input: JSON.stringify({ sessionId: "leak_check", repoRoot: REPO_ROOT }),
        env: { PATH: "/usr/bin:/bin", OPENAI_API_KEY: syntheticOpenAi },
        stdio: ["pipe", "pipe", "pipe"],
      },
    );
  });
});

test("runHermesTurn enforces mandatory session-start RunContext, session-end receipt (never silently skipped), and secret scrubbing", async () => {
  const registry = await loadSkillRegistry();
  assert.equal(registry.schema, "qa.skill-registry.v1");
  assert.ok(registry.skills.length >= 5);

  const runContext = buildSessionRunContext({
    workspaceId: "ws_test",
    projectId: "prj_test",
    approvedMemory: [
      { id: "mem_1", revision: 1, state: "approved", text: "Prices render in USD." },
    ],
    eligibleSkills: [
      {
        id: "skl_1",
        revision: 2,
        state: "approved",
        kind: "hermes_skill",
        text: "Check visible totals after coupon apply.",
      },
    ],
  });

  const out = await runHermesTurn({
    sessionId: "hrm_test_001",
    personaName: "Senior UX & Accessibility Auditor",
    personaSoul: "Inspect hierarchy, contrast, and square corners.",
    skills: ["e2e-explore", "ux-accessibility", "unbox-traces"],
    runContext,
    frontierScreens: [{ screen: "a3", name: "Billing Settings", runs: 0, why: ["no-move-out"] }],
    memoryReceipt: {
      mode: "observation",
      rationale: "Discovered Billing Settings lacks keyboard focus ring on Cancel.",
      proposal: {
        title: "Billing Settings Cancel focus ring",
        body: "Verify visible keyboard focus outline on Cancel action.",
      },
    },
  });

  assert.equal(out.ok, true);
  assert.equal(out.loadedSkills.length, 3);
  assert.equal(out.memoryReceipt.schema, "qa.hermes-memory-receipt.v1");
  assert.equal(out.memoryReceipt.runContextDigest, runContext.contextDigest);
  assert.equal(out.memoryReceipt.memoryReadCount, 1);
  assert.equal(out.memoryReceipt.eligibleSkillsReadCount, 1);
  assert.equal(out.memoryReceipt.mode, "observation");

  // Explicit no_new_memory receipt is valid when nothing new was learned.
  const noMemOut = await runHermesTurn({
    sessionId: "hrm_test_none",
    skills: ["e2e-explore"],
    runContext,
    memoryReceipt: {
      mode: "no_new_memory",
      rationale: "Confirmed existing approved USD currency rule still holds.",
    },
  });
  assert.equal(noMemOut.memoryReceipt.mode, "no_new_memory");
  assert.equal(noMemOut.memoryReceipt.proposal, null);

  // Missing session-end memoryReceipt must NEVER be silently skipped.
  await assert.rejects(
    runHermesTurn({
      sessionId: "hrm_test_missing_receipt",
      skills: ["e2e-explore"],
      runContext,
    }),
    /memoryReceipt/i,
  );

  // Missing session-start runContext must fail closed.
  await assert.rejects(
    runHermesTurn({
      sessionId: "hrm_test_missing_ctx",
      skills: ["e2e-explore"],
      memoryReceipt: { mode: "no_new_memory", rationale: "Cannot bypass session-start read." },
    }),
    /runContext/i,
  );

  // Tampered RunContext digest must fail closed.
  await assert.rejects(
    runHermesTurn({
      sessionId: "hrm_test_tampered_ctx",
      skills: ["e2e-explore"],
      runContext: { ...runContext, contextDigest: "0".repeat(64) },
      memoryReceipt: { mode: "no_new_memory", rationale: "Tampered digest test." },
    }),
    /contextDigest/i,
  );

  // Unapproved memory must fail closed.
  assert.throws(
    () =>
      buildSessionRunContext({
        workspaceId: "ws_test",
        projectId: "prj_test",
        approvedMemory: [{ id: "mem_unapproved", revision: 1, state: "proposed", text: "Unreviewed." }],
      }),
    /approved Project Memory/i,
  );

  // Secret-like values in proposal or rationale must fail closed (both Node and Python) and scrub cleanly.
  await assert.rejects(
    runHermesTurn({
      sessionId: "hrm_test_secret_proposal",
      skills: ["e2e-explore"],
      runContext,
      memoryReceipt: {
        mode: "skill_proposal",
        rationale: "Found auth token Bearer synthetic_secret_token_1234567890 in response.",
        proposal: { title: "Auth check", body: "Verify auth headers." },
      },
    }),
    /credential|secret/i,
  );
  assert.equal(
    scrubSecretText("Header Authorization: Bearer synthetic_secret_token_1234567890"),
    "Header Authorization: [REDACTED]",
  );

  // Missing proposal.body or invalid mode must fail closed.
  await assert.rejects(
    runHermesTurn({
      sessionId: "hrm_test_missing_body",
      skills: ["e2e-explore"],
      runContext,
      memoryReceipt: { mode: "observation", rationale: "Missing proposal body.", proposal: { title: "Only title" } },
    }),
  );
  await assert.rejects(
    runHermesTurn({
      sessionId: "hrm_test_bad",
      skills: ["e2e-explore"],
      runContext,
      memoryReceipt: { mode: "invalid_mode", rationale: "" },
    }),
  );
});

test("mandatory session-start read and session-end skill_proposal round-trip against local @qa-army/api", async (t) => {
  const store = await openStore({ pglite: new PGlite() });
  const workspaceId = "hermes-" + randomUUID().slice(0, 8);
  const projectId = "catalog";
  const server = createApiServer({ store, workspaceId });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const apiBase = `http://127.0.0.1:${server.address().port}`;

  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await store.close();
  });

  const api = async (method, path, body) => {
    const res = await fetch(`${apiBase}${path}`, {
      method,
      headers: body ? { "content-type": "application/json" } : {},
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json();
    assert.ok(res.ok, `${method} ${path} -> ${res.status}: ${JSON.stringify(data)}`);
    return data;
  };

  const wsPath = `/v1/workspaces/${workspaceId}`;
  const projPath = `${wsPath}/projects/${projectId}`;
  await api("PUT", wsPath, { id: workspaceId, name: "Hermes Workspace" });
  await api("PUT", projPath, { id: projectId, workspaceId, name: "Catalog", origin: "http://127.0.0.1:4301" });

  const source = {
    url: "http://127.0.0.1:4301/",
    excerpt: "All checks passed",
    digest: sha256("All checks passed"),
    observedAt: new Date().toISOString(),
  };
  await api("PUT", `${projPath}/memory/fact-1/versions/1`, {
    id: "fact-1",
    workspaceId,
    projectId,
    revision: 1,
    state: "approved",
    text: "Catalog renders USD pricing.",
    sources: [source],
  });
  await api("PUT", `${projPath}/tests/tst-1/versions/1`, {
    id: "tst-1",
    workspaceId,
    projectId,
    revision: 1,
    name: "Catalog check",
    contextDigest: sha256(JSON.stringify(source)),
    memoryRevisions: [{ id: "fact-1", revision: 1 }],
    steps: [{ id: "step-1", label: "Check catalog", url: source.url, expectedText: source.excerpt, source }],
  });
  const engines = await api("GET", "/v1/engines");
  const run = await api("POST", `${projPath}/runs`, {
    workspaceId,
    projectId,
    testId: "tst-1",
    testRevision: 1,
    contextDigest: sha256(JSON.stringify(source)),
    memoryRevisions: [{ id: "fact-1", revision: 1 }],
    candidate: { revision: "a".repeat(40), artifactDigest: sha256("app"), previewUrl: source.url },
    engine: engines[0],
    spend: { unit: "run", units: 0, reservationId: "local" },
    idempotencyKey: "hermes-e2e-1",
  });

  // Seed one approved hermes_skill so session-start reads both eligible-facts and eligible-skills.
  const proposedSkill = await api("POST", `${projPath}/memory/skill-proposals`, {
    id: "skill-1",
    runId: run.runId,
    text: "Always wait for network idle before reading catalog prices.",
  });
  await api("PUT", `${projPath}/memory/skill-1/versions/2`, {
    ...proposedSkill,
    revision: 2,
    state: "approved",
  });

  // 1. Mandatory session-start read pins approved Memory + eligible-skills into RunContext.
  const turn = await runHermesTurn(
    {
      sessionId: "hrm_api_roundtrip",
      apiBase,
      workspaceId,
      projectId,
      skills: ["e2e-explore"],
      memoryReceipt: {
        mode: "skill_proposal",
        rationale: "Captured reusable catalog coupon verification skill.",
        proposal: {
          title: "Coupon total check",
          body: "Verify subtotal decreases after applying valid promo code.",
        },
      },
    },
    { fetchSessionContext: true },
  );

  assert.equal(turn.memoryReceipt.memoryReadCount, 1);
  assert.equal(turn.memoryReceipt.eligibleSkillsReadCount, 1);

  // 2. Mandatory session-end commit persists proposed hermes_skill awaiting human approval.
  const committed = await commitSessionMemoryReceipt({
    apiBase,
    workspaceId,
    projectId,
    runId: run.runId,
    proposalId: "skill-2",
    receipt: turn.memoryReceipt,
  });
  assert.equal(committed.committed, true);
  assert.equal(committed.mode, "skill_proposal");
  assert.equal(committed.memory.state, "proposed");
  assert.equal(committed.memory.kind, "hermes_skill");
});
