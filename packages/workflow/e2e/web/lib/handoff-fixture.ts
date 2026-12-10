// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

const FORBIDDEN_KEY_RE =
  /(?:password|passwd|secret|token|cookie|otp|passcode|authorization|api[_-]?key|session|bearer|private[_-]?key|credential)/i;
const PLACEHOLDER_RE = /\{\{handoff\.([a-z][a-zA-Z0-9_]{0,63})\}\}/g;

export interface VerifiedHandoffContext {
  mode: 'REUSED_EXISTING_STATE' | 'EXECUTED_SOURCE_PREFIX';
  outputs: Record<string, string>;
  creationIntentId: string;
  continuationToken: string;
  cleanupOwnerRunId: string;
}

export function validateHandoffOutputValues(outputs: Record<string, string>): Record<string, string> {
  const clean: Record<string, string> = {};
  for (const [key, raw] of Object.entries(outputs)) {
    if (FORBIDDEN_KEY_RE.test(key)) {
      throw new Error(`Forbidden secret key "${key}" cannot cross a step handoff boundary.`);
    }
    const val = String(raw ?? '').trim();
    if (!val) throw new Error(`Verified handoff output "${key}" is empty.`);
    clean[key] = val;
  }
  return clean;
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
  const idx = doc.records.findIndex((r) => r.runId === record.runId && r.attemptNo === record.attemptNo);
  if (idx >= 0) doc.records[idx] = { ...doc.records[idx], ...record };
  else doc.records.push(record);
  const tmp = `${ledgerFile}.${process.pid}.tmp`;
  writeFileSync(tmp, JSON.stringify(doc, null, 2), 'utf8');
  renameSync(tmp, ledgerFile);
}
