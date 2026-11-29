// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile, writeFile, mkdtemp, mkdir, rm, symlink, unlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { createReceipt, verifyReceiptBytes } from "../index.js";

const receiptUrl = import.meta.resolve("@qa-army/contracts/examples/receipt.json");
const url = name => new URL(name, receiptUrl);
const fixture = JSON.parse(await readFile(url("receipt.json"), "utf8"));
const run = JSON.parse(await readFile(url("run.json"), "utf8"));
assert.deepEqual(createReceipt(run), fixture);
const bytes = await readFile(url("evidence/observation.txt"));
const candidate = fixture.admission.candidate;
verifyReceiptBytes(fixture, candidate, new Map([["observation.txt", bytes]]));
const temporary = await mkdtemp(join(tmpdir(), "qa-army-receipt-"));
try {
  const evidence = join(temporary, "evidence");
  await mkdir(evidence);
  const receipt = join(temporary, "receipt.json");
  await writeFile(receipt, JSON.stringify(fixture));
  const artifact = join(evidence, "observation.txt");
  const invoke = (revision = candidate.revision) => JSON.parse(execFileSync(process.execPath, [fileURLToPath(new URL("../cli.js", import.meta.url)), "--receipt", receipt, "--evidence", evidence, "--revision", revision, "--artifact-digest", candidate.artifactDigest], { encoding: "utf8", stdio: ["ignore","pipe","pipe"] }));
  assert.throws(() => invoke());
  await writeFile(artifact, bytes);
  assert.equal(invoke().artifacts, 1);
  const unbound = structuredClone(fixture);
  delete unbound.evidence[0].stepId;
  await writeFile(receipt, JSON.stringify(unbound));
  assert.throws(() => invoke());
  const empty = structuredClone(fixture);
  empty.evidence[0].bytes = 0;
  empty.evidence[0].sha256 = "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855";
  await writeFile(receipt, JSON.stringify(empty));
  await writeFile(artifact, "");
  assert.throws(() => invoke());
  await writeFile(artifact, bytes);
  await writeFile(receipt, JSON.stringify(fixture));
  assert.throws(() => invoke("f".repeat(40)));
  await writeFile(join(evidence, "extra.txt"), bytes);
  assert.throws(() => invoke());
  await unlink(join(evidence, "extra.txt"));
  await writeFile(artifact, Buffer.alloc(bytes.length));
  assert.throws(() => invoke());
  await unlink(artifact);
  await symlink(fileURLToPath(url("evidence/observation.txt")), artifact);
  assert.throws(() => invoke());
  console.log("Offline receipt CLI accepted the bound candidate and rejected missing, additional, tampered, symlinked and wrong-candidate evidence.");
} finally {
  await rm(temporary, { recursive: true, force: true });
}
