#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { createHash, createPublicKey, verify } from "node:crypto";
import { constants } from "node:fs";
import { open, readFile, readdir, realpath } from "node:fs/promises";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const type = "application/vnd.qa-army.hosted-run-receipt.v1+json";
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
function check(ok, message) {
  if (!ok) throw new Error(message);
}
function base64(value, max) {
  check(typeof value === "string" && value.length > 0 && value.length <= max, "Invalid encoded field");
  const bytes = Buffer.from(value, "base64");
  check(bytes.toString("base64") === value, "Noncanonical base64");
  return bytes;
}

/** The caller pins the public fingerprint independently of the supplied envelope AND key file. */
export async function verifyHostedReceipt(envelope, key, expected, directory) {
  check(envelope?.payloadType === type && envelope.signatures?.length === 1, "Unsupported receipt envelope");
  const [signature] = envelope.signatures;
  const der = base64(key.spki, 400);
  const fingerprint = "p256-" + digest(der);
  check(
    expected.keyId === fingerprint &&
      key.keyId === fingerprint &&
      signature.keyid === fingerprint &&
      key.algorithm === "ECDSA_SHA_256",
    "Issuer trust mismatch",
  );
  const pub = createPublicKey({ key: der, format: "der", type: "spki" });
  check(
    pub.asymmetricKeyType === "ec" &&
      pub.asymmetricKeyDetails?.namedCurve === "prime256v1" &&
      pub.export({ format: "der", type: "spki" }).equals(der),
    "Unsupported issuer key",
  );
  const bytes = base64(envelope.payload, 2_000_000);
  const pae = Buffer.concat([
    Buffer.from(`DSSEv1 ${Buffer.byteLength(type)} ${type} ${bytes.length} `),
    bytes,
  ]);
  check(verify("sha256", pae, pub, base64(signature.sig, 192)), "Invalid receipt signature");
  const receipt = JSON.parse(bytes.toString("utf8"));
  check(
    receipt.schemaVersion === "hosted-run-receipt.v1" &&
      ["passed", "failed", "error", "cancelled"].includes(receipt.verdict) &&
      receipt.evidenceScope === "authorized-run-downloads",
    "Invalid receipt",
  );
  for (const k of ["workspaceId", "projectId", "runId", "attemptId"]) {
    check(
      typeof expected[k] === "string" && expected[k].length > 0 && expected[k] === receipt[k],
      "Run or tenant scope mismatch",
    );
  }
  if (expected.revision !== undefined || expected.artifactDigest !== undefined) {
    check(
      /^[a-f0-9]{40}$/.test(expected.revision) &&
        /^[a-f0-9]{64}$/.test(expected.artifactDigest) &&
        receipt.admission.candidate?.component === "web-archive" &&
        receipt.admission.candidate.revision === expected.revision &&
        receipt.admission.candidate.artifactDigest === expected.artifactDigest,
      "Candidate binding mismatch",
    );
  }
  check(
    typeof expected.targetOrigin === "string" && expected.targetOrigin === receipt.admission.targetOrigin,
    "Target origin mismatch",
  );
  check(Array.isArray(receipt.steps) && Array.isArray(receipt.evidence), "Invalid receipt inventories");
  const files = new Map(receipt.evidence.map((f) => [f.id, f]));
  const usedSteps = new Set(),
    observations = new Set();
  for (const [index, step] of receipt.steps.entries()) {
    check(
      step.sequence === index + 1 && !usedSteps.has(step.id) && Array.isArray(step.evidenceIds),
      "Invalid receipt step order",
    );
    usedSteps.add(step.id);
    if (step.assertion === "passed" || step.assertion === "failed") {
      check(
        step.status === step.assertion && step.evidenceIds.length > 0,
        "Missing evaluated assertion evidence",
      );
      for (const id of step.evidenceIds) {
        const file = files.get(id);
        check(
          file?.kind === "STATE_TRACE" && file.bytes > 0 && !observations.has(id),
          "Invalid assertion evidence binding",
        );
        observations.add(id);
      }
    }
  }
  if (receipt.verdict === "passed")
    check(
      receipt.cleanup === "STOPPED" &&
        receipt.steps.some((s) => s.assertion === "passed") &&
        receipt.steps.every((s) => (s.enabled ? s.status === "passed" : s.status === "skipped")),
      "Incomplete passing Run",
    );
  if (receipt.verdict === "failed")
    check(
      receipt.steps.some((s) => s.assertion === "failed"),
      "Missing failed assertion",
    );
  const entries = await readdir(directory, { withFileTypes: true });
  const names = new Set(entries.map((entry) => entry.name));
  check(
    Array.isArray(receipt.evidence) &&
      receipt.evidence.length > 0 &&
      entries.length === receipt.evidence.length &&
      entries.every((entry) => entry.isFile()),
    "Evidence inventory mismatch",
  );
  for (const file of receipt.evidence) {
    check(
      file.file === file.id &&
        /^evd_[a-f0-9]{32}$/.test(file.file) &&
        names.delete(file.file) &&
        Number.isSafeInteger(file.bytes) &&
        file.bytes >= 0 &&
        /^[a-f0-9]{64}$/.test(file.sha256),
      "Invalid evidence entry",
    );
    const handle = await open(
      join(directory, file.file),
      constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
    );
    try {
      const stat = await handle.stat();
      check(stat.isFile() && stat.size === file.bytes, "Evidence size mismatch");
      const h = createHash("sha256");
      let count = 0;
      for await (const part of handle.createReadStream({ autoClose: false })) {
        count += part.length;
        check(count <= file.bytes, "Evidence size changed during verification");
        h.update(part);
      }
      check(count === file.bytes && h.digest("hex") === file.sha256, "Evidence digest mismatch");
    } finally {
      await handle.close();
    }
  }
  return {
    producerAuthenticated: true,
    integrity: "verified",
    workspaceId: receipt.workspaceId,
    projectId: receipt.projectId,
    runId: receipt.runId,
    attemptId: receipt.attemptId,
    verdict: receipt.verdict,
    evidenceCount: entries.length,
    candidateVerified: expected.revision !== undefined,
  };
}

const cliEntry = process.argv[1] && (await realpath(process.argv[1]).catch(() => undefined));
if (cliEntry && import.meta.url === pathToFileURL(cliEntry).href) {
  try {
    const options = Object.fromEntries(
      [
        "receipt",
        "key",
        "key-id",
        "evidence",
        "workspace",
        "project",
        "run",
        "attempt",
        "origin",
        "revision",
        "artifact-digest",
      ].map((name) => [name, { type: "string" }]),
    );
    const { values: v } = parseArgs({ options });
    const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
    const summary = await verifyHostedReceipt(
      await readJson(v.receipt),
      await readJson(v.key),
      {
        keyId: v["key-id"],
        workspaceId: v.workspace,
        projectId: v.project,
        runId: v.run,
        attemptId: v.attempt,
        targetOrigin: v.origin,
        revision: v.revision,
        artifactDigest: v["artifact-digest"],
      },
      v.evidence,
    );
    console.log(JSON.stringify(summary));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
