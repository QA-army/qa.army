// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import {
  isForbiddenSecretOutputName,
  resolveStepHandoff,
  revalidatePinnedMapping,
  validateStepHandoffMapping,
} from "./dist/temporal/plan-step-handoff.js";

const consumerTest = {
  workspaceId: "wsp_1",
  projectId: "prj_qa",
  testId: "tst_integrations",
  name: "Open Project Integrations",
  version: 1,
  enabled: true,
  requiredAccountRole: "owner",
  steps: [
    { id: "c1", position: 1, type: "act", title: "Open Integrations for existing Project", enabled: true },
    { id: "c2", position: 2, type: "assert", title: "Integrations heading visible", enabled: true },
  ],
};

const fiveStepOnboard = {
  workspaceId: "wsp_1",
  projectId: "prj_qa",
  testId: "tst_onboard_5",
  name: "Onboard a new Project",
  version: 2,
  enabled: true,
  requiredAccountRole: "owner",
  steps: [
    { id: "s1", position: 1, type: "login", title: "Sign in", enabled: true },
    { id: "s2", position: 2, type: "act", title: "Open the Workspace", enabled: true },
    { id: "s3", position: 3, type: "act", title: "Create a Project", enabled: true },
    { id: "s4", position: 4, type: "assert", title: "Verify the new Project is visible with ID and Workspace", enabled: true },
    { id: "s5", position: 5, type: "act", title: "Generate the first Test", enabled: true },
  ],
};

const fourStepCreate = {
  workspaceId: "wsp_1",
  projectId: "prj_qa",
  testId: "tst_create_4",
  name: "Create a Project",
  version: 1,
  enabled: true,
  requiredAccountRole: "owner",
  steps: fiveStepOnboard.steps.slice(0, 4),
};

// 1. 5-step Onboard a new Project truncates cleanly at Step 4 (omits Step 5).
{
  const res = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, fiveStepOnboard],
  });
  assert.equal(res.status, "RESOLVED");
  assert.equal(res.hermesCalls, 0);
  assert.equal(res.mapping?.sourceTestId, "tst_onboard_5");
  assert.equal(res.mapping?.includedStepOrdinalEnd, 4);
  assert.deepEqual(res.mapping?.includedStepIds, ["s1", "s2", "s3", "s4"]);
  assert.deepEqual(res.mapping?.omittedStepIds, ["s5"]);
  assert.equal(res.mapping?.terminalAssertStepId, "s4");
}

// 2. 4-step Create a Project uses full prefix with empty omittedStepIds.
{
  const res = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, fourStepCreate],
  });
  assert.equal(res.status, "RESOLVED");
  assert.deepEqual(res.mapping?.omittedStepIds, []);
  assert.equal(res.mapping?.includedStepOrdinalEnd, 4);
}

// 3. Pinned mapping revalidation returns 0 Hermes calls without invoking planner.
{
  const initial = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, fiveStepOnboard],
  });
  assert.ok(initial.mapping);
  let hermesInvoked = 0;
  const second = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, fiveStepOnboard],
    pinnedMapping: initial.mapping,
    invokeHermesPlanner: async () => {
      hermesInvoked++;
      throw new Error("Should not call Hermes when pinned mapping validates");
    },
  });
  assert.equal(hermesInvoked, 0);
  assert.equal(second.status, "RESOLVED");
  assert.equal(second.hermesCalls, 0);
}

// 4. Editing source Test (version bump / Step 4 assertion change) invalidates pinned mapping and triggers 1 replan.
{
  const initial = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, fiveStepOnboard],
  });
  assert.ok(initial.mapping);
  const updatedSource = {
    ...fiveStepOnboard,
    version: 3,
    steps: fiveStepOnboard.steps.map((s) =>
      s.id === "s4" ? { ...s, title: "Verify created Project ID and Workspace ID visible" } : s,
    ),
  };
  let hermesInvoked = 0;
  const replanned = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, updatedSource],
    pinnedMapping: initial.mapping,
    invokeHermesPlanner: async () => {
      hermesInvoked++;
      return {
        status: "RESOLVED",
        summary: "Replanned after source Step 4 assertion edit.",
        sourceTestId: "tst_onboard_5",
        sourceTestVersion: 3,
        includedStepIds: ["s1", "s2", "s3", "s4"],
        omittedStepIds: ["s5"],
        terminalAssertStepId: "s4",
        outputs: [
          { name: "projectId", type: "id", redactionClass: "PUBLIC_IDENTIFIER", extractHint: "Project ID" },
          { name: "workspaceId", type: "id", redactionClass: "PUBLIC_IDENTIFIER", extractHint: "Workspace ID" },
        ],
        cleanupStrategy: { kind: "API_DELETE", endpointTemplate: "/api/projects/{{handoff.projectId}}", reverseOrder: true },
      };
    },
  });
  assert.equal(hermesInvoked, 1);
  assert.equal(replanned.hermesCalls, 1);
  assert.equal(replanned.status, "RESOLVED");
  assert.equal(replanned.mapping?.provenance.invalidatedMappingId, initial.mapping.mappingId);
  assert.match(replanned.mapping?.provenance.invalidationReason ?? "", /v2 does not match current authorized v3/);
}

// 5. Click-only source Test (no assert Step) is rejected (PREREQUISITE_UNMET).
{
  const clickOnly = {
    ...fourStepCreate,
    testId: "tst_click_only",
    steps: [
      { id: "c1", position: 1, type: "act", title: "Create a Project", enabled: true },
      { id: "c2", position: 2, type: "act", title: "Click Create", enabled: true },
    ],
  };
  const res = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, clickOnly],
  });
  assert.equal(res.status, "PREREQUISITE_UNMET");
  assert.equal(res.blockedCode, "PREREQUISITE_UNMET");
}

// 6. Secret output keys are rejected by deterministic validator.
{
  const initial = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, fourStepCreate],
  });
  assert.ok(initial.mapping);
  for (const secretName of ["password", "sessionToken", "api_key", "cookie"]) {
    assert.equal(isForbiddenSecretOutputName(secretName), true);
    const bad = {
      ...initial.mapping,
      outputs: [{ name: secretName, type: "id", redactionClass: "PUBLIC_IDENTIFIER", extractHint: "secret" }],
    };
    const verdict = validateStepHandoffMapping({
      mapping: bad,
      consumerTest,
      authorizedTests: [consumerTest, fourStepCreate],
    });
    assert.equal(verdict.ok, false);
    assert.equal(verdict.code, "INVALID_MAPPING");
  }
}

// 7. Self-cycle and 2-hop chain are rejected with CYCLE_REJECTED.
{
  const initial = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, fourStepCreate],
  });
  assert.ok(initial.mapping);
  const selfCycle = validateStepHandoffMapping({
    mapping: { ...initial.mapping, sourceTestId: consumerTest.testId },
    consumerTest,
    authorizedTests: [consumerTest, fourStepCreate],
  });
  assert.equal(selfCycle.ok, false);
  assert.equal(selfCycle.code, "CYCLE_REJECTED");

  const twoHop = validateStepHandoffMapping({
    mapping: initial.mapping,
    consumerTest,
    authorizedTests: [consumerTest, { ...fourStepCreate, dependsOnTestId: "tst_parent_seed" }],
  });
  assert.equal(twoHop.ok, false);
  assert.equal(twoHop.code, "CYCLE_REJECTED");
}

// 8. Cross-Workspace and role-incompatible sources are rejected with SCOPE_DENIED.
{
  const initial = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, fourStepCreate],
  });
  assert.ok(initial.mapping);
  const foreignWorkspace = validateStepHandoffMapping({
    mapping: initial.mapping,
    consumerTest,
    authorizedTests: [consumerTest, { ...fourStepCreate, workspaceId: "wsp_other" }],
  });
  assert.equal(foreignWorkspace.ok, false);
  assert.equal(foreignWorkspace.code, "SCOPE_DENIED");

  const wrongRole = revalidatePinnedMapping({
    pinned: initial.mapping,
    consumerTest,
    authorizedTests: [consumerTest, { ...fourStepCreate, requiredAccountRole: "viewer" }],
    requiredAccountRole: "owner",
  });
  assert.equal(wrongRole.valid, false);
}

// 9. Ambiguous incompatible sources return PREREQUISITE_AMBIGUOUS with candidates.
{
  const billingProject = {
    ...fourStepCreate,
    testId: "tst_billing_prj",
    name: "Create billed Enterprise Project",
    steps: fourStepCreate.steps.map((s) => ({ ...s, effectSignature: "paid-enterprise-project" })),
  };
  const sandboxProject = {
    ...fourStepCreate,
    testId: "tst_sandbox_prj",
    name: "Create ephemeral Sandbox Project",
    steps: fourStepCreate.steps.map((s) => ({ ...s, effectSignature: "ephemeral-sandbox-project" })),
  };
  const res = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, billingProject, sandboxProject],
  });
  assert.equal(res.status, "PREREQUISITE_AMBIGUOUS");
  assert.equal(res.blockedCode, "PREREQUISITE_AMBIGUOUS");
  assert.equal(res.candidates?.length, 2);
}

// 10. Equivalent sources pick shortest prefix and deterministic sourceTestId tie-break.
{
  const shortB = {
    ...fourStepCreate,
    testId: "tst_b_short",
    name: "Quick Create Project B",
    steps: fourStepCreate.steps.slice(2, 4).map((s, idx) => ({ ...s, position: idx + 1 })),
  };
  const shortA = {
    ...shortB,
    testId: "tst_a_short",
    name: "Quick Create Project A",
  };
  const res = await resolveStepHandoff({
    consumerTest,
    authorizedTests: [consumerTest, fiveStepOnboard, shortB, shortA],
  });
  assert.equal(res.status, "RESOLVED");
  assert.equal(res.mapping?.sourceTestId, "tst_a_short");
  assert.equal(res.mapping?.includedStepOrdinalEnd, 2);
}

console.log("Verified all 10 step-handoff validation, revalidation, cycle/secret/scope rejection, ambiguity, and tie-break cases.");
