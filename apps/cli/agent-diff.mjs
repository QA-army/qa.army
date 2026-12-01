// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { execFileSync } from "node:child_process";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, sep } from "node:path";
import { validateContract } from "@qa-army/contracts";
import { boundedFile, prepareDiff } from "./prepare-diff.mjs";
import { localRequest } from "./local-request.mjs";
import { writePrContext } from "../api/pr-context.mjs";

async function configuredJob() {
  // Paths and the base come from the developer's host configuration, never a tool call or patch.
  const job = JSON.parse(await boundedFile(process.env.QA_ARMY_PR_JOB));
  if (
    ![job.repository, job.candidate, job.coverage, job.contextDirectory].every(
      (p) => typeof p === "string" && isAbsolute(p),
    ) ||
    !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(job.baseRevision)
  )
    throw new Error("Invalid local PR job.");
  const root = await realpath(job.repository);
  const files = [process.env.QA_ARMY_PR_JOB, job.candidate, job.coverage, job.contextDirectory];
  const external = await Promise.all(files.map((file) => realpath(file)));
  for (const file of external) {
    const path = relative(root, file);
    if (path !== ".." && !path.startsWith(".." + sep) && !isAbsolute(path))
      throw new Error("Keep trusted PR configuration outside the candidate checkout.");
  }
  return {
    ...job,
    repository: root,
    candidate: external[1],
    coverage: external[2],
    contextDirectory: external[3],
  };
}

export async function readConfiguredScope() {
  const job = await configuredJob();
  const { workspaceId, projectId } = JSON.parse(await boundedFile(job.coverage));
  if (
    ![workspaceId, projectId].every(
      (id) => typeof id === "string" && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(id),
    )
  )
    throw new Error("Invalid local Project scope.");
  return { workspaceId, projectId };
}

export async function prepareConfiguredDiff() {
  const job = await configuredJob();
  const [build, map] = await Promise.all([job.candidate, job.coverage].map(boundedFile));
  const head = JSON.parse(build).revision;
  if (!/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(head)) throw new Error("Invalid candidate revision.");
  let patch;
  try {
    patch = execFileSync(
      "git",
      [
        "-c",
        "core.fsmonitor=false",
        "-c",
        "protocol.allow=never",
        "diff",
        "--binary",
        "--no-ext-diff",
        "--no-textconv",
        job.baseRevision,
        head,
        "--",
      ],
      {
        cwd: job.repository,
        maxBuffer: 4 * 1024 * 1024,
        timeout: 15_000,
        stdio: ["ignore", "pipe", "pipe"],
        env: {
          PATH: process.env.PATH,
          GIT_CONFIG_NOSYSTEM: "1",
          GIT_CONFIG_GLOBAL: "/dev/null",
          GIT_TERMINAL_PROMPT: "0",
          GIT_NO_LAZY_FETCH: "1",
        },
      },
    );
  } catch {
    throw new Error("Could not read the two local Git revisions.");
  }
  const context = prepareDiff(job.pr, patch, build, map);
  const deliveryId = await writePrContext(job.contextDirectory, context);
  return { workspaceId: context.workspaceId, projectId: context.projectId, deliveryId, context };
}

export async function submitConfiguredDiff() {
  const request = localRequest();
  const { workspaceId, projectId, deliveryId } = await prepareConfiguredDiff();
  const result = await request(
    "POST",
    "/v1/workspaces/" + workspaceId + "/projects/" + projectId + "/pr-diff-runs",
    { deliveryId },
  );
  return validateContract("PrDiffAdmission", result);
}
