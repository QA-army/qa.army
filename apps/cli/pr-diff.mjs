// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { parseArgs } from "node:util";
import { boundedFile, prepareDiff } from "./prepare-diff.mjs";
import { writePrContext } from "../api/pr-context.mjs";
import { admitPrCoverage } from "../api/pr-coverage.mjs";
import { localRequest } from "./local-request.mjs";

async function main() {
  const { values } = parseArgs({
    options: {
      prepare: { type: "string" },
      diff: { type: "string" },
      candidate: { type: "string" },
      coverage: { type: "string" },
      pr: { type: "string" },
    },
  });
  if (
    !values.diff ||
    !values.candidate ||
    !values.coverage ||
    !/^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*#[1-9]\d*$/.test(values.pr ?? "") ||
    values.pr.length > 255
  ) {
    throw new Error(
      "Usage: npm run pr:test -- --pr REPOSITORY#NUMBER --diff CHANGE.patch --candidate BUILD.json --coverage TRUSTED.json",
    );
  }
  const request = localRequest();
  const [patch, build, map] = await Promise.all(
    [values.diff, values.candidate, values.coverage].map(boundedFile),
  );
  const context = prepareDiff(values.pr, patch, build, map);
  const { workspaceId, projectId } = context;
  const base = "/v1/workspaces/" + workspaceId + "/projects/" + projectId;
  if (values.prepare) {
    const deliveryId = await writePrContext(values.prepare, context);
    console.log(JSON.stringify({ workspaceId, projectId, deliveryId }));
    return;
  }
  const ops = {
    readTest: (pin) => request("GET", base + "/tests/" + pin.id + "/versions/" + pin.revision),
    facts: (id) => request("GET", base + "/memory/eligible-facts?id=" + encodeURIComponent(id)),
    skills: (id) => request("GET", base + "/memory/eligible-skills?id=" + encodeURIComponent(id)),
    engines: () => request("GET", "/v1/engines"),
    byKey: (key) => request("GET", base + "/runs?idempotencyKey=" + key),
    saveTest: (test) => request("PUT", base + "/tests/" + test.id + "/versions/" + test.revision, test),
    admit: (input) => request("POST", base + "/runs", input),
  };
  try {
    console.log(JSON.stringify(await admitPrCoverage(context, ops)));
  } catch (error) {
    if (error.partialAdmission) console.log(JSON.stringify(error.partialAdmission));
    throw error;
  }
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
