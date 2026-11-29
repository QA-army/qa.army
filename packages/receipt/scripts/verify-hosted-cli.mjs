// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, sign } from "node:crypto";
import { spawnSync } from "node:child_process";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

// Exercise the npm-installed command. A bin symlink must actually run the verifier.
const invoke = (args, cwd) => spawnSync("qa-army-verify-hosted-receipt", args, { cwd, encoding: "utf8" });
const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
const folder = await mkdtemp(join(tmpdir(), "qa-army-hosted-receipt-"));
try {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  const der = publicKey.export({ type: "spki", format: "der" });
  const keyId = "p256-" + sha256(der);
  const id = "evd_" + "a".repeat(32);
  const bytes = Buffer.from("Expected the sample order to be ready. Observed pending.");
  const origin = "https://example.test";
  const candidate = { component: "web-archive", revision: "a".repeat(40), artifactDigest: "b".repeat(64) };
  const receipt = {
    schemaVersion: "hosted-run-receipt.v1", workspaceId: "sample", projectId: "orders",
    runId: "run-001", attemptId: "attempt-001", verdict: "failed", cleanup: "STOPPED",
    admission: { targetOrigin: origin, candidate }, evidenceScope: "authorized-run-downloads",
    steps: [{ id: "status", sequence: 1, enabled: true, status: "failed", assertion: "failed", evidenceIds: [id] }],
    evidence: [{ id, file: id, kind: "STATE_TRACE", bytes: bytes.length, sha256: sha256(bytes) }]
  };
  const payloadType = "application/vnd.qa-army.hosted-run-receipt.v1+json";
  const payload = Buffer.from(JSON.stringify(receipt));
  const message = Buffer.concat([Buffer.from(`DSSEv1 ${Buffer.byteLength(payloadType)} ${payloadType} ${payload.length} `), payload]);
  const envelope = { payloadType, payload: payload.toString("base64"), signatures: [{ keyid: keyId, sig: sign("sha256", message, privateKey).toString("base64") }] };
  await writeFile(join(folder, "receipt.json"), JSON.stringify(envelope));
  await writeFile(join(folder, "issuer.json"), JSON.stringify({ keyId, algorithm: "ECDSA_SHA_256", spki: der.toString("base64") }));
  await mkdir(join(folder, "evidence"));
  const evidence = join(folder, "evidence", id);
  await writeFile(evidence, bytes);
  const args = ["--receipt", "receipt.json", "--key", "issuer.json", "--key-id", keyId, "--workspace", "sample",
    "--project", "orders", "--run", "run-001", "--attempt", "attempt-001", "--origin", origin, "--evidence", "evidence",
    "--revision", candidate.revision, "--artifact-digest", candidate.artifactDigest];
  const verified = invoke(args, folder);
  assert.equal(verified.status, 0, verified.error?.message ?? verified.stderr);
  const summary = JSON.parse(verified.stdout);
  assert.equal(summary.producerAuthenticated, true);
  assert.equal(summary.candidateVerified, true);
  assert.equal(summary.verdict, "failed");

  assert.equal(invoke([], folder).status, 1);
  const wrongOrigin = args.map(value => value === origin ? "https://elsewhere.test" : value);
  assert.equal(invoke(wrongOrigin, folder).status, 1);
  await writeFile(evidence, Buffer.alloc(bytes.length));
  const modified = invoke(args, folder);
  assert.equal(modified.status, 1);
  assert.match(modified.stderr, /Evidence digest mismatch/);
  console.log("Installed hosted verifier authenticated the signed fixture, retained its failed verdict, and rejected invalid inputs and changed evidence.");
} finally {
  await rm(folder, { recursive: true, force: true });
}
