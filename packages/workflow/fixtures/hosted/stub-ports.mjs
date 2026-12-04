// SPDX-License-Identifier: MIT
// Stub ports for the hosted PR check worker's boot journey (verify-pr-check-hosted-boot.mjs). The
// release owner's real module has the same shape: createPorts(env) returns every port of
// pr-check-worker-factory.ts, injected, with nothing left for the worker to default.
// Each port call is appended to QA_ARMY_STUB_PORTS_LOG (JSON lines) so the journey can prove the
// worker called the injected port and not a local default.
//   QA_ARMY_STUB_PORTS_LOG    where calls are recorded (required)
//   QA_ARMY_STUB_STORE_DB     the Store's SQLite file, QA_ARMY_STUB_EVIDENCE_DIR its evidence (required)
//   QA_ARMY_STUB_OMIT         a port name to leave out (the journey's negative check)
import { appendFile } from "node:fs/promises";
import { SqliteStore } from "../../src/store/sqlite.ts";
import { LocalEvidenceStore } from "../../src/runs/evidence.ts";

export async function createPorts(env) {
  for (const name of ["QA_ARMY_STUB_PORTS_LOG", "QA_ARMY_STUB_STORE_DB", "QA_ARMY_STUB_EVIDENCE_DIR"]) if (!env[name]) throw new Error(`stub ports: set ${name}`);
  const record = (port, detail) => appendFile(env.QA_ARMY_STUB_PORTS_LOG, `${JSON.stringify({ port, at: new Date().toISOString(), pid: process.pid, arch: process.arch, platform: process.platform, ...detail })}\n`);
  const ports = {
    store: new SqliteStore(env.QA_ARMY_STUB_STORE_DB),
    evidence: new LocalEvidenceStore(env.QA_ARMY_STUB_EVIDENCE_DIR),
    async resolvePrTarget(input) {
      await record("resolvePrTarget", { verificationId: input.verificationId });
      return { repo: input.repo, prNumber: input.prNumber, headSha: input.headSha, previewUrl: input.previewUrl, resolvedBy: "stub-ports module" };
    },
    async publishPrCheck(summary) {
      await record("publishPrCheck", { verificationId: summary.verificationId, phase: summary.phase, conclusion: summary.conclusion });
      return { published: false, checkRunId: null, detail: "stub-ports module" };
    },
    async admitPrCheckRun(input) {
      await record("admitPrCheckRun", { idempotencyKey: input.idempotencyKey, chargeable: input.chargeable ?? true });
      return { refused: "WALLET_EXHAUSTED", message: "stub-ports module: the wallet has no Runs left" };
    },
    users: null,
  };
  if (env.QA_ARMY_STUB_OMIT) delete ports[env.QA_ARMY_STUB_OMIT];
  return ports;
}
