// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { execFile, execFileSync } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { agentTool } from "./verify-agent-stdio.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");

// Use the same account-bound Test selected in the Workspace. Only the worker has the credentials.
export async function exerciseAccountDiff({ directory, contextDirectory, api, target, workspaceId, projectId, accountId, html, request }) {
  const repository = join(directory, "checkout");
  await mkdir(repository, { mode: 0o700 });
  await mkdir(contextDirectory, { mode: 0o700 });
  const env = {
    HOME: repository, PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_AUTHOR_NAME: "QA.army", GIT_COMMITTER_NAME: "QA.army",
    GIT_AUTHOR_EMAIL: "engineering@qa.army", GIT_COMMITTER_EMAIL: "engineering@qa.army",
  };
  const git = (...args) => execFileSync("git", args, { cwd: repository, env, encoding: "utf8" });
  git("init", "--quiet");
  git("commit", "--allow-empty", "--quiet", "-m", "Initialize orders fixture");
  const baseRevision = git("rev-parse", "HEAD").trim();
  await writeFile(join(repository, "orders.html"), html);
  git("add", "orders.html");
  git("commit", "--quiet", "-m", "Serve the reviewed orders page");
  const revision = git("rev-parse", "HEAD").trim();
  const patch = git("diff", "--binary", baseRevision, revision);
  const patchPath = join(directory, "orders.patch");
  const candidate = { revision, artifactDigest: sha256(html), previewUrl: target + "/" };
  const buildPath = join(directory, "build.json");
  const coverage = join(directory, "coverage.json");
  const job = join(directory, "job.json");
  const project = api + "/v1/workspaces/" + workspaceId + "/projects/" + projectId;
  const loginPage = await fetch(target + "/signin");
  assert.equal(loginPage.status, 200);
  const source = { url: target + "/signin", excerpt: "Sign in", digest: sha256(await loginPage.text()), observedAt: new Date().toISOString() };
  await request("PUT", project + "/memory/sign-in/versions/1", 200, {
    workspaceId, projectId, id: "sign-in", revision: 1, state: "approved", text: "The sign-in form is available.", sources: [source],
  });
  const tests = [{ id: "orders", revision: 2 }];
  await writeFile(patchPath, patch);
  await writeFile(buildPath, JSON.stringify({ ...candidate, diffDigest: sha256(patch) }));
  await writeFile(coverage, JSON.stringify({ workspaceId, projectId, rules: [{ paths: ["orders.html"], tests, memory: [{ id: "sign-in", revision: 1 }] }] }));
  await writeFile(job, JSON.stringify({ pr: "store#8", repository, baseRevision, coverage, candidate: buildPath, contextDirectory }));
  const clientEnv = { ...env, QA_ARMY_API: api, QA_ARMY_PR_JOB: job };
  const inspect = await agentTool(clientEnv, "inspect_current_diff");
  assert.ok(!inspect.isError);
  assert.deepEqual(JSON.parse(inspect.content[0].text).tests, [{ ...tests[0], testAccountId: accountId }]);
  const delivery = await agentTool(clientEnv, "test_current_diff");
  assert.ok(!delivery.isError);
  const admission = JSON.parse(delivery.content[0].text);
  const cliPath = fileURLToPath(new URL("./pr-diff.mjs", import.meta.url));
  // The API and worker share this event loop. Keep it available while the CLI calls back.
  const run = promisify(execFile);
  const args = [cliPath, "--pr", "store#8", "--diff", patchPath, "--coverage", coverage, "--candidate", buildPath];
  const cli = await run(process.execPath, args, { env: clientEnv });
  assert.deepEqual(JSON.parse(cli.stdout), admission);
  const prepared = await run(process.execPath, [...args, "--prepare", contextDirectory], { env: clientEnv });
  const direct = await request("POST", project + "/pr-diff-runs", 202, { deliveryId: JSON.parse(prepared.stdout).deliveryId });
  assert.deepEqual(direct, admission);
  assert.deepEqual(admission.runs.map(row => row.kind), ["regression", "dynamic"]);
  return { candidate, runs: admission.runs };
}
