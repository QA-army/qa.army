// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import { api, ApiError, runPath, type Receipt, type Run, type RunLocation } from "./api";

export interface ReceiptCopy {
  readonly receipt: Receipt;
  /** The exact bytes served, kept so a download matches what a trusted channel may have recorded. */
  readonly bytes: Uint8Array;
  readonly sha256: string | null;
}

export interface CheckResult {
  readonly label: string;
  readonly ok: boolean;
  readonly detail: string;
}

export async function sha256Hex(bytes: Uint8Array): Promise<string | null> {
  if (!globalThis.crypto?.subtle) return null;
  const digest = await crypto.subtle.digest("SHA-256", bytes as Uint8Array<ArrayBuffer>);
  return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

export async function fetchReceipt(location: RunLocation, signal?: AbortSignal): Promise<ReceiptCopy> {
  // Read the bytes once, then parse them, so the downloaded file is byte-identical.
  const response = await fetch(`${runPath(location.workspaceId, location.projectId, location.runId)}/receipt`, {
    signal, credentials: "same-origin", headers: { accept: "application/json" },
  }).catch((error: unknown) => {
    if (signal?.aborted) throw error;
    throw new ApiError("unavailable", null, null, "The receipt could not be reached.");
  });
  if (!response.ok) {
    // Re-read through the typed client so the Problem body becomes a classified ApiError.
    await api.getReceipt(location, signal);
    throw new ApiError("invalid", response.status, null, `The receipt answered HTTP ${response.status}.`);
  }
  const bytes = new Uint8Array(await response.arrayBuffer());
  let receipt: Receipt;
  try { receipt = JSON.parse(new TextDecoder().decode(bytes)) as Receipt; }
  catch { throw new ApiError("invalid", response.status, null, "The receipt is not valid JSON."); }
  return { receipt, bytes, sha256: await sha256Hex(bytes) };
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object") {
    return `{${Object.keys(value).sort().map((key) => `${JSON.stringify(key)}:${canonical((value as Record<string, unknown>)[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

/**
 * A browser self-check: the receipt agrees with the Run snapshot and with the evidence bytes
 * this server serves. All inputs come from the same server, so a pass proves consistency,
 * not provenance or candidate binding. That requires the offline verifier with the expected
 * revision and artifact digest from the candidate's release record.
 */
export async function selfCheck(run: Run, copy: ReceiptCopy, signal?: AbortSignal): Promise<CheckResult[]> {
  const { receipt } = copy;
  const results: CheckResult[] = [];
  const same = (a: unknown, b: unknown) => canonical(a) === canonical(b);
  const scope = receipt.workspaceId === run.workspaceId && receipt.projectId === run.projectId
    && receipt.runId === run.runId && receipt.attemptId === run.attemptId;
  results.push({ label: "Run identity", ok: scope, detail: scope ? "Workspace, Project, Run and attempt match this Run." : "The receipt names a different Workspace, Project, Run or attempt." });
  results.push({ label: "Admission", ok: same(receipt.admission, run.admission), detail: same(receipt.admission, run.admission) ? "Test revision, candidate, engine and spend match the admitted Run." : "The receipt's admission differs from this Run's admission." });
  results.push({ label: "Verdict", ok: receipt.verdict === run.state, detail: receipt.verdict === run.state ? `Both report ${receipt.verdict}.` : `Receipt says ${receipt.verdict}; the Run says ${run.state}.` });
  results.push({ label: "Steps", ok: same(receipt.steps, run.steps), detail: same(receipt.steps, run.steps) ? `${receipt.steps.length} recorded step${receipt.steps.length === 1 ? "" : "s"} match.` : "Recorded steps differ from this Run." });
  for (const item of receipt.evidence) {
    const label = `Evidence ${item.file}`;
    const scoped = item.workspaceId === run.workspaceId && item.projectId === run.projectId && item.runId === run.runId && item.attemptId === run.attemptId;
    if (!scoped) { results.push({ label, ok: false, detail: "Evidence is scoped to a different Run or attempt." }); continue; }
    try {
      const bytes = await api.getEvidenceBytes(run, item.id, signal);
      const digest = await sha256Hex(bytes);
      if (digest === null) { results.push({ label, ok: false, detail: "This browser cannot compute SHA-256 here (a secure context is required)." }); continue; }
      const ok = bytes.length === item.bytes && digest === item.sha256;
      results.push({ label, ok, detail: ok ? `${bytes.length} bytes, SHA-256 ${digest.slice(0, 16)}… matches the manifest.` : `Served ${bytes.length} bytes with SHA-256 ${digest.slice(0, 16)}…; manifest lists ${item.bytes} bytes and ${item.sha256.slice(0, 16)}….` });
    } catch (error) {
      if (signal?.aborted) throw error;
      results.push({ label, ok: false, detail: error instanceof Error ? error.message : "Evidence could not be read." });
    }
  }
  if (receipt.evidence.length === 0) results.push({ label: "Evidence", ok: false, detail: "The receipt lists no evidence, so there is nothing to check." });
  return results;
}

export function downloadBytes(bytes: Uint8Array, name: string, type: string) {
  const url = URL.createObjectURL(new Blob([bytes as Uint8Array<ArrayBuffer>], { type }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = name;
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}
