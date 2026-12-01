// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { createHash } from "node:crypto";
import { validateContract } from "@qa-army/contracts";
const identity = (parts) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

export async function admitPrCoverage(context, ops) {
  const {
    pr,
    workspaceId,
    projectId,
    candidate,
    diffDigest,
    changedFileCount,
    uncoveredFileCount,
    testPins,
    facts,
    skills,
  } = context;
  const base = "/v1/workspaces/" + workspaceId + "/projects/" + projectId;
  async function resolveEligible(pins, read) {
    return Promise.all(
      pins.map(async (pin) =>
        (await read(pin.id)).find((entry) => entry.id === pin.id && entry.revision === pin.revision),
      ),
    );
  }
  const [saved, approvedFacts, approvedSkills, engines] = await Promise.all([
    Promise.all(testPins.map(ops.readTest)),
    resolveEligible(facts, ops.facts),
    resolveEligible(skills, ops.skills),
    ops.engines(),
  ]);
  const engine = engines.find(
    (e) => e.name === "temporal" && e.adapter.name === "e2e" && e.adapter.target === "web",
  );
  if (!engine) throw new Error("Local Temporal Web e2e adapter unavailable.");

  const scope = { workspaceId, projectId };
  const memoryRevisions = [...facts, ...skills];
  const candidateKey = [pr, candidate.revision, candidate.artifactDigest, candidate.previewUrl, diffDigest];
  const dynamicPin = { id: "pr-" + identity([...candidateKey, memoryRevisions]), revision: 1 };
  const runKey = (kind, test) => "pr-" + identity([...candidateKey, kind, test.id, test.revision]);
  let dynamic;
  if ([...approvedFacts, ...approvedSkills].some((item) => !item)) {
    // Reopen an admitted delivery using its frozen Test. Never form a new plan with a retired pin.
    const keys = [...saved.map((test) => runKey("regression", test)), runKey("dynamic", dynamicPin)];
    const previous = await Promise.all(keys.map((key) => ops.byKey(key)));
    const admitted = previous.flatMap((rows, index) =>
      rows.filter((run) => run.admission.idempotencyKey === keys[index]),
    );
    if (admitted.length !== keys.length) {
      const existing = admitted.map((run) => base + "/runs/" + run.runId);
      const recovery = existing.length ? " Already admitted: " + existing.join(", ") : "";
      const error = new Error("Memory changed. Refresh the pinned coverage for a new admission." + recovery);
      error.admittedRunIds = admitted.map(run => run.runId);
      throw error;
    }
    dynamic = await ops.readTest(dynamicPin);
  } else {
    if (approvedFacts.some((fact) => !fact.sources.length))
      throw new Error("A selected Memory fact lacks a grounding source.");
    const steps = approvedFacts.flatMap((fact) =>
      fact.sources.map((source, i) => ({
        id: "assert-" + identity([fact.id, fact.revision, i]).slice(0, 24),
        label: "Verify approved Project expectation",
        url: source.url,
        expectedText: source.excerpt,
        source,
      })),
    );
    const context = [memoryRevisions, steps];
    if (approvedSkills.length) {
      context.push(
        approvedSkills.map(({ id, revision, text, provenance }) => [
          id,
          revision,
          text,
          provenance.testId,
          provenance.testRevision,
          provenance.runId,
          provenance.attemptId,
        ]),
      );
    }
    dynamic = validateContract("TestVersion", {
      ...scope,
      ...dynamicPin,
      name: "Changed behavior",
      memoryRevisions,
      steps,
      contextDigest: identity(context),
    });
    await ops.saveTest(dynamic);
  }
  const coverage = [...saved.map((test) => ["regression", test]), ["dynamic", dynamic]].map(
    ([kind, test]) => ({
      kind,
      test,
      key: runKey(kind, test),
    }),
  );
  const runs = [];
  try {
    for (const { kind, test, key } of coverage) {
      const run = await ops.admit({
        ...scope,
        testId: test.id,
        testRevision: test.revision,
        contextDigest: test.contextDigest,
        memoryRevisions: test.memoryRevisions,
        candidate,
        engine,
        spend: { unit: "run", units: 0, reservationId: "local" },
        idempotencyKey: key,
      });
      runs.push({
        kind,
        testId: test.id,
        testRevision: test.revision,
        runId: run.runId,
        attemptId: run.attemptId,
        runPath: base + "/runs/" + run.runId,
      });
    }
  } catch (error) {
    error.partialAdmission = summary();
    throw error;
  }
  return summary();
  function summary() {
    return {
      pr,
      revision: candidate.revision,
      artifactDigest: candidate.artifactDigest,
      diffDigest,
      ...(skills.length ? { skillRevisions: skills } : {}),
      changedFileCount,
      uncoveredFileCount,
      runs,
    };
  }
}
