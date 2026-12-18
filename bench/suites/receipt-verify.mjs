// SPDX-License-Identifier: AGPL-3.0-only
// Offline SHA-256 Receipt verification throughput and tamper-rejection benchmark.

import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, symlink, unlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { createReceipt, verifyReceiptBytes, verifyReceiptDirectory } from "@qa-army/receipt";
import { round2, summarizeSamples } from "../lib/bench-utils.mjs";

export async function runReceiptVerifyBenchmark({ bytesRounds = 250, dirRounds = 60 } = {}) {
  const receiptUrl = import.meta.resolve("@qa-army/contracts/examples/receipt.json");
  const fixture = JSON.parse(await readFile(new URL("receipt.json", receiptUrl), "utf8"));
  const run = JSON.parse(await readFile(new URL("run.json", receiptUrl), "utf8"));
  const observationPath = fileURLToPath(new URL("evidence/observation.txt", receiptUrl));
  const observationBytes = await readFile(observationPath);
  const candidate = fixture.admission.candidate;

  assert.deepEqual(createReceipt(run), fixture);

  const bytesMap = new Map([["observation.txt", observationBytes]]);
  const bytesTimesMs = [];
  const tBytes0 = performance.now();
  for (let i = 0; i < bytesRounds; i += 1) {
    const t0 = performance.now();
    const out = verifyReceiptBytes(fixture, candidate, bytesMap);
    assert.equal(out.integrity, "verified");
    bytesTimesMs.push(round2(performance.now() - t0));
  }
  const bytesTotalMs = round2(performance.now() - tBytes0);
  const bytesOpsPerSec = round2((bytesRounds / bytesTotalMs) * 1000);

  const tempDir = await mkdtemp(join(tmpdir(), "qa-bench-receipt-"));
  try {
    const evidenceDir = join(tempDir, "evidence");
    await mkdir(evidenceDir, { recursive: true });
    const artifactPath = join(evidenceDir, "observation.txt");
    await writeFile(artifactPath, observationBytes);

    // Warm up
    await verifyReceiptDirectory(fixture, candidate, evidenceDir);

    const dirTimesMs = [];
    const tDir0 = performance.now();
    for (let i = 0; i < dirRounds; i += 1) {
      const t0 = performance.now();
      const out = await verifyReceiptDirectory(fixture, candidate, evidenceDir);
      assert.equal(out.integrity, "verified");
      dirTimesMs.push(round2(performance.now() - t0));
    }
    const dirTotalMs = round2(performance.now() - tDir0);
    const dirOpsPerSec = round2((dirRounds / dirTotalMs) * 1000);

    // 6 real tamper-rejection checks
    const tamperResults = [];
    const expectReject = async (name, fn) => {
      let rejected = false;
      try {
        await fn();
      } catch {
        rejected = true;
      }
      assert.equal(rejected, true, `Tamper vector "${name}" should have been rejected`);
      tamperResults.push(name);
    };

    // 1. Wrong candidate revision
    await expectReject("wrong-revision", () =>
      verifyReceiptDirectory(fixture, { ...candidate, revision: "f".repeat(40) }, evidenceDir),
    );
    // 2. Unbound evidence stepId
    const unbound = structuredClone(fixture);
    delete unbound.evidence[0].stepId;
    await expectReject("unbound-step", () => verifyReceiptDirectory(unbound, candidate, evidenceDir));
    // 3. Extra unexpected file in evidence dir
    const extraPath = join(evidenceDir, "extra.txt");
    await writeFile(extraPath, observationBytes);
    await expectReject("extra-file", () => verifyReceiptDirectory(fixture, candidate, evidenceDir));
    await unlink(extraPath);
    // 4. Modified artifact bytes (same size)
    const flipped = Buffer.from(observationBytes);
    flipped[0] ^= 0xff;
    await writeFile(artifactPath, flipped);
    await expectReject("bit-flip", () => verifyReceiptDirectory(fixture, candidate, evidenceDir));
    // 5. Missing artifact file
    await unlink(artifactPath);
    await expectReject("missing-file", () => verifyReceiptDirectory(fixture, candidate, evidenceDir));
    // 6. Symlinked artifact file
    await symlink(observationPath, artifactPath);
    await expectReject("symlink-file", () => verifyReceiptDirectory(fixture, candidate, evidenceDir));

    return {
      schema: "qa.receipt-verify-bench.v1",
      recordedAt: new Date().toISOString(),
      environment: {
        platform: process.platform,
        arch: process.arch,
        nodeVersion: process.version,
      },
      bytesRounds,
      bytesTotalMs,
      bytesOpsPerSec,
      bytesSummary: summarizeSamples(bytesTimesMs),
      dirRounds,
      dirTotalMs,
      dirOpsPerSec,
      dirSummary: summarizeSamples(dirTimesMs),
      tamperVectorsBlocked: tamperResults.length,
      tamperVectorsTotal: 6,
      tamperVectors: tamperResults,
    };
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const report = await runReceiptVerifyBenchmark();
  process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
}
