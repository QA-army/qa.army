// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { tmpdir } from "node:os";
import { parseArgs } from "node:util";
import { validateContract } from "@qa-army/contracts";

const idPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const identity = parts => hash(JSON.stringify(parts));

async function boundedFile(path) {
  const file = await open(path, constants.O_RDONLY | constants.O_NONBLOCK);
  try {
    const stat = await file.stat();
    if (!stat.isFile() || stat.size > 4 * 1024 * 1024) throw new Error("Expected a regular input file of at most 4 MiB.");
    const bytes = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < bytes.length) {
      const { bytesRead } = await file.read(bytes, offset, bytes.length - offset, offset);
      if (!bytesRead) throw new Error("Input changed during read.");
      offset += bytesRead;
    }
    if ((await file.stat()).size !== stat.size) throw new Error("Input changed during read.");
    return bytes;
  } finally { await file.close(); }
}

function changedFiles(patch) {
  const files = new Set();
  // Git's numstat mode parses patch headers without applying changes. A reverse
  // pass includes the preimage path when a rename crosses coverage boundaries.
  for (const direction of [[], ["--reverse"]]) {
    let records;
    try {
      records = execFileSync("git", ["apply", "--numstat", "-z", ...direction, "-"], {
        cwd: tmpdir(), input: patch, encoding: "utf8", stdio: ["pipe", "pipe", "pipe"], maxBuffer: 8 * 1024 * 1024,
      });
    } catch { throw new Error("Expected a valid Git patch."); }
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
      if (typeof pin?.id !== "string" || !idPattern.test(pin.id) || !Number.isSafeInteger(pin.revision) || pin.revision < 1) {
        throw new Error("Coverage must reference immutable Project revisions.");
      }
      const prior = selected.get(pin.id);
      if (prior && prior.revision !== pin.revision) throw new Error("Conflicting revisions in the selected coverage.");
      selected.set(pin.id, { id: pin.id, revision: pin.revision });
    }
  }
  return [...selected.values()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

async function main() {
  const { values } = parseArgs({ options: {
    diff: { type: "string" }, candidate: { type: "string" }, coverage: { type: "string" }, pr: { type: "string" },
  } });
  if (!values.diff || !values.candidate || !values.coverage || !/^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*#[1-9]\d*$/.test(values.pr ?? "") || values.pr.length > 255) {
    throw new Error("Usage: npm run pr:test -- --pr REPOSITORY#NUMBER --diff CHANGE.patch --candidate BUILD.json --coverage TRUSTED.json");
  }
  const api = new URL(process.env.QA_ARMY_API ?? "http://127.0.0.1:4400");
  if (!["127.0.0.1", "[::1]", "localhost"].includes(api.hostname) || !["http:", "https:"].includes(api.protocol) ||
      api.username || api.password || api.pathname !== "/" || api.search || api.hash) {
    throw new Error("QA_ARMY_API must be a loopback HTTP(S) origin.");
  }
  async function request(method, path, body) {
    const result = await fetch(new URL(path, api), {
      method, redirect: "error", signal: AbortSignal.timeout(30000),
      ...(body && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    if (!result.ok) throw new Error(method + " " + path + " returned HTTP " + result.status);
    return result.json();
  }
  const [patch, build, map] = await Promise.all([values.diff, values.candidate, values.coverage].map(boundedFile));
  const { diffDigest, ...binding } = JSON.parse(build);
  if (diffDigest !== hash(patch)) throw new Error("Patch differs from the trusted build record.");
  const candidate = validateContract("Candidate", binding);
  const { workspaceId, projectId, rules } = JSON.parse(map);
  if (![workspaceId, projectId].every(v => typeof v === "string" && idPattern.test(v)) || !Array.isArray(rules)) {
    throw new Error("Coverage requires a Workspace, Project and rules.");
  }
  const files = changedFiles(patch);
  const matchedFiles = new Set();
  const affected = rules.filter(rule => {
    if (!Array.isArray(rule.paths) || !rule.paths.every(path => typeof path === "string" && path.length > 0)) {
      throw new Error("Each coverage rule needs repository-relative paths.");
    }
    const matches = files.filter(file => rule.paths.some(path => path.endsWith("/") ? file.startsWith(path) : file === path));
    for (const file of matches) matchedFiles.add(file);
    return matches.length > 0;
  });
  if (!affected.length) throw new Error("Changed paths have no configured coverage.");
  const base = "/v1/workspaces/" + workspaceId + "/projects/" + projectId;
  const testPins = selectPins(affected, "tests");
  const facts = selectPins(affected, "memory");
  const skills = selectPins(affected, "skills");
  if (!testPins.length || !facts.length) throw new Error("Selected coverage requires a saved Test and an approved Memory assertion.");
  if (skills.some(skill => facts.some(fact => fact.id === skill.id))) throw new Error("Select each Memory ID once.");
  const readTest = pin => request("GET", base + "/tests/" + pin.id + "/versions/" + pin.revision);
  async function resolveEligible(pins, collection) {
    return Promise.all(pins.map(async pin => {
      const result = await request("GET", base + "/memory/eligible-" + collection + "?id=" + encodeURIComponent(pin.id));
      return result.find(entry => entry.id === pin.id && entry.revision === pin.revision);
    }));
  }
  const [saved, approvedFacts, approvedSkills, engines] = await Promise.all([
    Promise.all(testPins.map(readTest)), resolveEligible(facts, "facts"), resolveEligible(skills, "skills"), request("GET", "/v1/engines"),
  ]);
  const engine = engines.find(e => e.name === "temporal" && e.adapter.name === "e2e" && e.adapter.target === "web");
  if (!engine) throw new Error("Local Temporal Web e2e adapter unavailable.");

  const scope = { workspaceId, projectId };
  const memoryRevisions = [...facts, ...skills];
  const candidateKey = [values.pr, candidate.revision, candidate.artifactDigest, candidate.previewUrl, diffDigest];
  const dynamicPin = { id: "pr-" + identity([...candidateKey, memoryRevisions]), revision: 1 };
  const runKey = (kind, test) => "pr-" + identity([...candidateKey, kind, test.id, test.revision]);
  let dynamic;
  if ([...approvedFacts, ...approvedSkills].some(item => !item)) {
    // Reopen an admitted delivery using its frozen Test. Never form a new plan with a retired pin.
    const keys = [...saved.map(test => runKey("regression", test)), runKey("dynamic", dynamicPin)];
    const previous = await Promise.all(keys.map(key => request("GET", base + "/runs?idempotencyKey=" + key)));
    const admitted = previous.flatMap((rows, index) => rows.filter(run => run.admission.idempotencyKey === keys[index]));
    if (admitted.length !== keys.length) {
      const existing = admitted.map(run => base + "/runs/" + run.runId);
      const recovery = existing.length ? " Already admitted: " + existing.join(", ") : "";
      throw new Error("Memory changed. Refresh the pinned coverage for a new admission." + recovery);
    }
    dynamic = await readTest(dynamicPin);
  } else {
    if (approvedFacts.some(fact => !fact.sources.length)) throw new Error("A selected Memory fact lacks a grounding source.");
    const steps = approvedFacts.flatMap(fact => fact.sources.map((source, i) => ({
      id: "assert-" + identity([fact.id, fact.revision, i]).slice(0, 24),
      label: "Verify approved Project expectation", url: source.url, expectedText: source.excerpt, source,
    })));
    const context = [memoryRevisions, steps];
    if (approvedSkills.length) {
      context.push(approvedSkills.map(({ id, revision, text, provenance }) =>
        [id, revision, text, provenance.testId, provenance.testRevision, provenance.runId, provenance.attemptId]));
    }
    dynamic = validateContract("TestVersion", {
      ...scope, ...dynamicPin, name: "Changed behavior", memoryRevisions, steps, contextDigest: identity(context),
    });
    await request("PUT", base + "/tests/" + dynamic.id + "/versions/1", dynamic);
  }
  const coverage = [...saved.map(test => ["regression", test]), ["dynamic", dynamic]].map(([kind, test]) => ({
    kind, test, key: runKey(kind, test),
  }));
  const runs = [];
  try {
    for (const { kind, test, key } of coverage) {
      const run = await request("POST", base + "/runs", {
        ...scope, testId: test.id, testRevision: test.revision, contextDigest: test.contextDigest,
        memoryRevisions: test.memoryRevisions, candidate, engine, spend: { unit: "run", units: 0, reservationId: "local" },
        idempotencyKey: key,
      });
      runs.push({ kind, testId: test.id, testRevision: test.revision, runId: run.runId, attemptId: run.attemptId, runPath: base + "/runs/" + run.runId });
    }
  } finally {
    console.log(JSON.stringify({ pr: values.pr, revision: candidate.revision, artifactDigest: candidate.artifactDigest,
      diffDigest, ...(skills.length ? { skillRevisions: skills } : {}), changedFileCount: files.length, uncoveredFileCount: files.length - matchedFiles.size, runs }));
  }
}
main().catch(error => { console.error(error.message); process.exitCode = 1; });
