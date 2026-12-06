import test from "node:test";
import assert from "node:assert/strict";
import { loadSkillRegistry, runHermesTurn, scrubHermesEnv } from "../index.js";

test("scrubHermesEnv strips all device, provider, bypass, and database secrets", () => {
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
    QA_ARMY_API_URL: "https://api.qa.army/v1",
  });

  assert.equal(scrubbed.QA_ARMY_API_URL, "https://api.qa.army/v1");
  assert.equal("HYPERBROWSER_API_KEY" in scrubbed, false);
  assert.equal("BROWSERSTACK_ACCESS_KEY" in scrubbed, false);
  assert.equal("APPETIZE_API_TOKEN" in scrubbed, false);
  assert.equal("TEST_ACCOUNT_PASSWORD" in scrubbed, false);
  assert.equal("VERCEL_AUTOMATION_BYPASS_SECRET" in scrubbed, false);
  assert.equal("DATABASE_URL" in scrubbed, false);
  assert.equal("PGPASSWORD" in scrubbed, false);
});

test("runHermesTurn loads declarative skills + Persona SOUL and enforces mandatory memory receipt", async () => {
  const registry = await loadSkillRegistry();
  assert.equal(registry.schema, "qa.skill-registry.v1");
  assert.ok(registry.skills.length >= 5);

  const out = await runHermesTurn({
    sessionId: "hrm_test_001",
    personaName: "Senior UX & Accessibility Auditor",
    personaSoul: "Inspect hierarchy, contrast, and square corners.",
    skills: ["e2e-explore", "ux-accessibility", "unbox-traces"],
    approvedMemory: [{ id: "mem_1", title: "Checkout currency", body: "Prices render in USD." }],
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
  assert.equal(out.memoryReceipt.memoryReadCount, 1);
  assert.equal(out.memoryReceipt.mode, "observation");

  // Missing rationale or invalid mode must fail closed.
  await assert.rejects(
    runHermesTurn({
      sessionId: "hrm_test_bad",
      skills: ["e2e-explore"],
      memoryReceipt: { mode: "invalid_mode", rationale: "" },
    }),
  );
});
