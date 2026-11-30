// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { validateContract } from "@qa-army/contracts";

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");

export async function boundedFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024)
      throw new Error("Expected a regular input file of at most 4 MiB.");
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("Input changed during read.");
      offset += bytesRead;
    }
    if ((await file.stat()).size !== stat.size) throw new Error("Input changed during read.");
    return bytes;
  } finally {
    await file.close();
  }
}

function changedFiles(patch) {
  const files = new Set();
  // Git's numstat mode parses patch headers without applying changes. A reverse
  // pass includes the preimage path when a rename crosses coverage boundaries.
  for (const direction of [[], ["--reverse"]]) {
    let records;
    try {
      records = execFileSync("git", ["apply", "--numstat", "-z", ...direction, "-"], {
        cwd: tmpdir(),
        env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null" },
        timeout: 15000,
        input: patch,
        encoding: "utf8",
        stdio: ["pipe", "pipe", "pipe"],
        maxBuffer: 8 * 1024 * 1024,
      });
    } catch {
      throw new Error("Expected a valid Git patch.");
    }
    for (const record of records.split("\0").filter(Boolean)) {
      const match = /^(?:\d+|-)\t(?:\d+|-)\t(.+)$/s.exec(record);
      if (!match) throw new Error("Unrecognized Git numstat record.");
      files.add(match[1]);
    }
  }
  return [...files];
}

function selectPins(rules, field) {
  const selected = new Map();
  for (const rule of rules) {
    for (const pin of rule[field] ?? []) {
      if (
        typeof pin?.id !== "string" ||
        !idPattern.test(pin.id) ||
        !Number.isSafeInteger(pin.revision) ||
        pin.revision < 1
      ) {
        throw new Error("Coverage must reference immutable Project revisions.");
      }
      const prior = selected.get(pin.id);
      if (prior && prior.revision !== pin.revision)
        throw new Error("Conflicting revisions in the selected coverage.");
      selected.set(pin.id, { id: pin.id, revision: pin.revision });
    }
  }
  return [...selected.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}

export function prepareDiff(pr, patch, build, map) {
  const { diffDigest, ...binding } = JSON.parse(build);
  if (diffDigest !== hash(patch)) throw new Error("Patch differs from the trusted build record.");
  const candidate = validateContract("Candidate", binding);
  const { workspaceId, projectId, rules, unmatched } = JSON.parse(map);
  if (
    ![workspaceId, projectId].every((v) => typeof v === "string" && idPattern.test(v)) ||
    !Array.isArray(rules)
  ) {
    throw new Error("Coverage requires a Workspace, Project and rules.");
  }
  const files = changedFiles(patch);
  const matchedFiles = new Set();
  const affected = rules.filter((rule) => {
    if (
      !Array.isArray(rule.paths) ||
      !rule.paths.every((path) => typeof path === "string" && path.length > 0)
    ) {
      throw new Error("Each coverage rule needs repository-relative paths.");
    }
    const matches = files.filter((file) =>
      rule.paths.some((path) => (path.endsWith("/") ? file.startsWith(path) : file === path)),
    );
    for (const file of matches) matchedFiles.add(file);
    return matches.length > 0;
  });
  // A base-owned fallback can ground an assertion for a path without a saved rule.
  // Unknown paths supply no instruction, locator, expected text or URL.
  const fallbackApplied = files.length > matchedFiles.size && unmatched !== undefined;
  if (fallbackApplied) affected.push(unmatched);
  if (!affected.length) throw new Error("Changed paths have no configured coverage.");
  const testPins = selectPins(affected, "tests");
  const facts = selectPins(affected, "memory");
  const skills = selectPins(affected, "skills");
  if ((!testPins.length && !fallbackApplied) || !facts.length)
    throw new Error("Selected coverage requires a saved Test and an approved Memory assertion.");
  if (skills.some((skill) => facts.some((fact) => fact.id === skill.id)))
    throw new Error("Select each Memory ID once.");
  return validateContract("PrDiffContext", {
    pr,
    workspaceId,
    projectId,
    candidate,
    diffDigest,
    testPins,
    facts,
    skills,
    changedFileCount: files.length,
    uncoveredFileCount: files.length - matchedFiles.size,
  });
}
