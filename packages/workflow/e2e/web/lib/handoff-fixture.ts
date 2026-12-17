// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const FORBIDDEN_KEY_RE =
  /(?:password|passwd|secret|token|cookie|cookies|otp|passcode|authorization|api[_-]?key|session|bearer|private[_-]?key|credential|storage[_-]?state|disposable[_-]?inbox)/i;
const FORBIDDEN_VALUE_RE = [
  /^Bearer\s+[A-Za-z0-9._~+/=-]+$/i,
  /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/,
  /(?:^|;\s*)(?:set-cookie|sid|session|session_token|password|passwd|otp)=/i,
];
const PLACEHOLDER_RE = /\{\{handoff\.([a-z][a-zA-Z0-9_]{0,63})\}\}/g;

export interface AuthContinuationState {
  strategy: 'REUSE_SESSION_IF_SIGNED_IN' | 'CONTINUE_IN_SAME_CONTEXT';
  status: 'REUSED_EXISTING_AUTH_STATE' | 'EXECUTED_AUTH_PREFIX';
  verifiedOrigin: string;
  verifiedAccountId?: string | null;
  verifiedAccountRole?: string | null;
  skippedPrefixStepOrdinals: readonly number[];
  resetBeforeAuthPrefix: boolean;
}

export interface VerifiedHandoffContext {
  mode: 'REUSED_EXISTING_STATE' | 'EXECUTED_SOURCE_PREFIX';
  outputs: Record<string, string>;
  creationIntentId: string;
  continuationToken: string;
  cleanupOwnerRunId: string;
  authContinuation?: AuthContinuationState;
}

export function validateHandoffOutputValues(outputs: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, raw] of Object.entries(outputs)) {
    if (FORBIDDEN_KEY_RE.test(key)) {
      throw new Error(`Forbidden secret key "${key}" cannot cross a step handoff boundary.`);
    }
    const val = String(raw ?? '').trim();
    if (!val) throw new Error(`Verified handoff output "${key}" is empty.`);
    if (FORBIDDEN_VALUE_RE.some((pattern) => pattern.test(val))) {
      throw new Error(`Verified handoff output "${key}" resembles secret or session credential material.`);
    }
    clean[key] = val;
  }
  return clean;
}

export interface SessionIdentitySnapshot {
  currentUrl: string;
  authenticated: boolean;
  origin?: string | null;
  accountId?: string | null;
  role?: string | null;
  userHint?: string | null;
  hasExpectedSelector?: boolean;
}

export function verifySessionIdentityMatches(params: {
  requiredOrigin: string;
  requiredAccountId?: string | null;
  requiredAccountRole?: string | null;
  requiredUserHint?: string | null;
  requiresIdentityCheck: boolean;
  snapshot: SessionIdentitySnapshot;
}): { matches: boolean; reason: string } {
  let observedOrigin: string;
  try {
    observedOrigin = new URL(params.snapshot.currentUrl).origin;
  } catch {
    return { matches: false, reason: 'Current browser URL has no valid origin.' };
  }
  if (observedOrigin !== params.requiredOrigin) {
    return {
      matches: false,
      reason: `Origin mismatch: expected ${params.requiredOrigin}, observed ${observedOrigin}.`,
    };
  }
  // Never treat "URL != /login" alone as signed-in: require explicit authenticated identity evidence.
  if (!params.snapshot.authenticated) {
    return { matches: false, reason: 'Browser session is not confirmed authenticated.' };
  }
  if (params.requiresIdentityCheck && !params.snapshot.hasExpectedSelector && params.snapshot.accountId === undefined && params.snapshot.role === undefined && params.snapshot.userHint === undefined) {
    return { matches: false, reason: 'Authenticated identity proof (session API or selector) is absent.' };
  }
  if (params.snapshot.origin && params.snapshot.origin !== params.requiredOrigin) {
    return { matches: false, reason: `Session origin mismatch: ${params.snapshot.origin}.` };
  }
  if (params.requiredAccountId && params.snapshot.accountId !== params.requiredAccountId) {
    return {
      matches: false,
      reason: `Test Account lease mismatch: expected ${params.requiredAccountId}, got ${params.snapshot.accountId ?? 'none'}.`,
    };
  }
  if (params.requiredAccountRole && params.snapshot.role !== params.requiredAccountRole) {
    return {
      matches: false,
      reason: `Account role mismatch: expected ${params.requiredAccountRole}, got ${params.snapshot.role ?? 'none'}.`,
    };
  }
  if (params.requiredUserHint && params.snapshot.userHint !== params.requiredUserHint) {
    return {
      matches: false,
      reason: `Account identity mismatch: expected ${params.requiredUserHint}, got ${params.snapshot.userHint ?? 'none'}.`,
    };
  }
  return { matches: true, reason: 'Verified target origin, identity, and Test Account lease match.' };
}

export function scrubHandoffLedgerRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(record)) {
    if (FORBIDDEN_KEY_RE.test(key)) continue;
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      out[key] = scrubHandoffLedgerRecord(value as Record<string, unknown>);
    } else if (typeof value === 'string' && FORBIDDEN_VALUE_RE.some((p) => p.test(value))) {
      out[key] = '[REDACTED]';
    } else {
      out[key] = value;
    }
  }
  return out;
}

export function resolveHandoffText(text: string, outputs: Readonly<Record<string, string>>): string {
  return text.replace(PLACEHOLDER_RE, (_full, key: string) => {
    if (FORBIDDEN_KEY_RE.test(key)) {
      throw new Error(`Forbidden secret placeholder "{{handoff.${key}}}" rejected.`);
    }
    if (!Object.hasOwn(outputs, key)) {
      throw new Error(`Missing verified handoff output "${key}" for placeholder replacement.`);
    }
    return outputs[key]!;
  });
}

export function resolveHandoffUrlTemplate(template: string, outputs: Readonly<Record<string, string>>): string {
  return template.replace(PLACEHOLDER_RE, (_full, key: string) => {
    if (FORBIDDEN_KEY_RE.test(key) || !Object.hasOwn(outputs, key)) {
      throw new Error(`Cannot resolve URL placeholder "{{handoff.${key}}}".`);
    }
    return encodeURIComponent(outputs[key]!);
  });
}

export function intentIdFor(runId: string, attemptNo: number, mappingId: string): string {
  const hex = createHash('sha256').update(`creation-intent:${runId}:${attemptNo}:${mappingId}`).digest('hex').slice(0, 24);
  return `hid_${hex}`;
}

export function continuationTokenFor(creationIntentId: string, entityId: string): string {
  const hex = createHash('sha256').update(`continuation:${creationIntentId}:${entityId}`).digest('hex').slice(0, 24);
  return `cont_${hex}`;
}

export function upsertLedgerSnapshot(ledgerFile: string | undefined, record: Record<string, unknown>): void {
  if (!ledgerFile) return;
  mkdirSync(dirname(ledgerFile), { recursive: true });
  let doc: { records: Record<string, unknown>[] } = { records: [] };
  if (existsSync(ledgerFile)) {
    try {
      const parsed = JSON.parse(readFileSync(ledgerFile, 'utf8')) as { records?: Record<string, unknown>[] };
      if (Array.isArray(parsed.records)) doc = { records: parsed.records };
    } catch {
      // Preserve existing write path by resetting corrupt partial state only if unreadable.
    }
  }
  const cleanRecord = scrubHandoffLedgerRecord(record);
  const idx = doc.records.findIndex((r) => r.runId === cleanRecord.runId && r.attemptNo === cleanRecord.attemptNo);
  if (idx >= 0) doc.records[idx] = { ...doc.records[idx], ...cleanRecord };
  else doc.records.push(cleanRecord);
  const tmp = `${ledgerFile}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
  renameSync(tmp, ledgerFile);
}
