// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
// Durable step-handoff ledger, secret-output guardrail, at-most-once parent continuation lock,
// and Run-owned crash/cancel cleanup reconciliation (outside Temporal workflow V8 sandbox).

import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname } from 'node:path';
import type { RunHandoffReceipt } from '@qa-army-platform/contracts';
import { isForbiddenSecretOutputName } from './plan-step-handoff.ts';

export type HandoffExecutionMode = 'NONE' | 'REUSED_EXISTING_STATE' | 'EXECUTED_SOURCE_PREFIX' | 'BLOCKED';
export type HandoffCleanupStatus = 'NOT_NEEDED' | 'PENDING' | 'CLEANED_UP' | 'CLEANUP_FAILED';

export interface HandoffLedgerRecord {
  runId: string;
  attemptNo: number;
  workspaceId: string;
  projectId: string;
  mappingId: string | null;
  mode: HandoffExecutionMode;
  creationIntentId: string;
  provisionalEntityType: string | null;
  provisionalEntityId: string | null;
  ownershipConfirmedAt: string | null;
  verifiedOutputs: Record<string, string> | null;
  continuationToken: string | null;
  continuationDispatchedCount: number;
  cleanupOwnerRunId: string;
  cleanupStatus: HandoffCleanupStatus;
  cleanupCompletedAt: string | null;
  cleanupError: string | null;
  receipt: RunHandoffReceipt | null;
  createdAt: string;
  updatedAt: string;
}

const SECRET_VALUE_PATTERNS = [
  /^Bearer\s+[A-Za-z0-9._~+/=-]+$/i,
  /^eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}$/,
  /(?:^|;\s*)(?:set-cookie|sid|session|session_token|password|passwd|otp)=/i,
];

export function validateSafeVerifiedOutputs(outputs: Record<string, string>): Record<string, string> {
  const sanitized: Record<string, string> = {};
  for (const [key, rawValue] of Object.entries(outputs)) {
    if (isForbiddenSecretOutputName(key)) {
      throw new Error(`Forbidden secret key "${key}" cannot enter verified step handoff outputs.`);
    }
    const value = String(rawValue ?? '').trim();
    if (!value) {
      throw new Error(`Verified handoff output "${key}" must be non-empty.`);
    }
    for (const pattern of SECRET_VALUE_PATTERNS) {
      if (pattern.test(value)) {
        throw new Error(`Verified handoff output "${key}" resembles secret/credential material.`);
      }
    }
    sanitized[key] = value;
  }
  return sanitized;
}

export function deterministicCreationIntentId(runId: string, attemptNo: number, mappingId: string | null): string {
  const hex = createHash('sha256')
    .update(`creation-intent:${runId}:${attemptNo}:${mappingId ?? 'none'}`)
    .digest('hex')
    .slice(0, 24);
  return `hid_${hex}`;
}

export function deterministicContinuationToken(creationIntentId: string, entityId: string): string {
  const hex = createHash('sha256')
    .update(`continuation:${creationIntentId}:${entityId}`)
    .digest('hex')
    .slice(0, 24);
  return `cont_${hex}`;
}

function ledgerKey(runId: string, attemptNo: number): string {
  return `${runId}::${attemptNo}`;
}

export class StepHandoffLedgerStore {
  protected readonly records = new Map<string, HandoffLedgerRecord>();
  protected readonly byIntent = new Map<string, string>();
  protected readonly byContinuation = new Map<string, string>();

  async recordCreationIntent(params: {
    runId: string;
    attemptNo: number;
    workspaceId: string;
    projectId: string;
    mappingId: string | null;
    provisionalEntityType?: string;
    now?: Date;
  }): Promise<HandoffLedgerRecord> {
    const key = ledgerKey(params.runId, params.attemptNo);
    const existing = this.records.get(key);
    if (existing) return existing;

    const timestamp = (params.now ?? new Date()).toISOString();
    const creationIntentId = deterministicCreationIntentId(params.runId, params.attemptNo, params.mappingId);
    const record: HandoffLedgerRecord = {
      runId: params.runId,
      attemptNo: params.attemptNo,
      workspaceId: params.workspaceId,
      projectId: params.projectId,
      mappingId: params.mappingId,
      mode: 'EXECUTED_SOURCE_PREFIX',
      creationIntentId,
      provisionalEntityType: params.provisionalEntityType ?? 'project',
      provisionalEntityId: null,
      ownershipConfirmedAt: null,
      verifiedOutputs: null,
      continuationToken: null,
      continuationDispatchedCount: 0,
      cleanupOwnerRunId: params.runId,
      cleanupStatus: 'PENDING',
      cleanupCompletedAt: null,
      cleanupError: null,
      receipt: null,
      createdAt: timestamp,
      updatedAt: timestamp,
    };
    this.records.set(key, record);
    this.byIntent.set(creationIntentId, key);
    await this.flush();
    return record;
  }

  async markExistingStateReused(params: {
    runId: string;
    attemptNo: number;
    workspaceId: string;
    projectId: string;
    mappingId: string | null;
    verifiedOutputs: Record<string, string>;
    now?: Date;
  }): Promise<HandoffLedgerRecord> {
    const outputs = validateSafeVerifiedOutputs(params.verifiedOutputs);
    const timestamp = (params.now ?? new Date()).toISOString();
    const creationIntentId = deterministicCreationIntentId(params.runId, params.attemptNo, params.mappingId);
    const key = ledgerKey(params.runId, params.attemptNo);
    const existing = this.records.get(key);
    const continuationToken =
      existing?.continuationToken ?? deterministicContinuationToken(creationIntentId, outputs.projectId ?? 'existing');
    const record: HandoffLedgerRecord = {
      runId: params.runId,
      attemptNo: params.attemptNo,
      workspaceId: params.workspaceId,
      projectId: params.projectId,
      mappingId: params.mappingId,
      mode: 'REUSED_EXISTING_STATE',
      creationIntentId,
      provisionalEntityType: null,
      provisionalEntityId: null,
      ownershipConfirmedAt: null,
      verifiedOutputs: outputs,
      continuationToken,
      continuationDispatchedCount: existing?.continuationDispatchedCount ?? 0,
      cleanupOwnerRunId: params.runId,
      cleanupStatus: 'NOT_NEEDED',
      cleanupCompletedAt: timestamp,
      cleanupError: null,
      receipt: existing?.receipt ?? null,
      createdAt: existing?.createdAt ?? timestamp,
      updatedAt: timestamp,
    };
    this.records.set(key, record);
    this.byIntent.set(creationIntentId, key);
    this.byContinuation.set(continuationToken, key);
    await this.flush();
    return record;
  }

  async confirmOwnershipAndContinuation(params: {
    creationIntentId: string;
    entityId: string;
    verifiedOutputs: Record<string, string>;
    now?: Date;
  }): Promise<{ alreadyConfirmed: boolean; record: HandoffLedgerRecord }> {
    const key = this.byIntent.get(params.creationIntentId);
    if (!key) {
      throw new Error(`Unknown creationIntentId "${params.creationIntentId}"`);
    }
    const record = this.records.get(key)!;
    const outputs = validateSafeVerifiedOutputs(params.verifiedOutputs);
    if (record.ownershipConfirmedAt && record.continuationToken) {
      return { alreadyConfirmed: true, record };
    }

    const timestamp = (params.now ?? new Date()).toISOString();
    const continuationToken = deterministicContinuationToken(record.creationIntentId, params.entityId);
    const updated: HandoffLedgerRecord = {
      ...record,
      provisionalEntityId: params.entityId,
      ownershipConfirmedAt: timestamp,
      verifiedOutputs: outputs,
      continuationToken,
      updatedAt: timestamp,
    };
    this.records.set(key, updated);
    this.byContinuation.set(continuationToken, key);
    await this.flush();
    return { alreadyConfirmed: false, record: updated };
  }

  async authorizeParentContinuation(
    continuationToken: string,
  ): Promise<{ authorized: true; record: HandoffLedgerRecord } | { authorized: false; reason: string; record?: HandoffLedgerRecord }> {
    const key = this.byContinuation.get(continuationToken);
    if (!key) {
      return { authorized: false, reason: 'UNKNOWN_CONTINUATION' };
    }
    const record = this.records.get(key)!;
    if (record.continuationDispatchedCount >= 1) {
      return { authorized: false, reason: 'DUPLICATE_CONTINUATION', record };
    }
    const updated: HandoffLedgerRecord = {
      ...record,
      continuationDispatchedCount: record.continuationDispatchedCount + 1,
      updatedAt: new Date().toISOString(),
    };
    this.records.set(key, updated);
    await this.flush();
    return { authorized: true, record: updated };
  }

  async reconcileRunCleanup(params: {
    runId: string;
    deleteEntity: (record: HandoffLedgerRecord) => Promise<void>;
    now?: Date;
  }): Promise<{ cleaned: number; failed: number; results: Array<{ creationIntentId: string; status: HandoffCleanupStatus; error?: string }> }> {
    const owned = [...this.records.values()]
      .filter(
        (r) =>
          r.cleanupOwnerRunId === params.runId &&
          r.mode === 'EXECUTED_SOURCE_PREFIX' &&
          Boolean(r.ownershipConfirmedAt) &&
          Boolean(r.provisionalEntityId) &&
          r.cleanupStatus !== 'CLEANED_UP',
      )
      .sort((a, b) => b.attemptNo - a.attemptNo);

    let cleaned = 0;
    let failed = 0;
    const results: Array<{ creationIntentId: string; status: HandoffCleanupStatus; error?: string }> = [];

    for (const record of owned) {
      const key = ledgerKey(record.runId, record.attemptNo);
      const timestamp = (params.now ?? new Date()).toISOString();
      try {
        await params.deleteEntity(record);
        const updated: HandoffLedgerRecord = {
          ...record,
          cleanupStatus: 'CLEANED_UP',
          cleanupCompletedAt: timestamp,
          cleanupError: null,
          updatedAt: timestamp,
        };
        this.records.set(key, updated);
        cleaned++;
        results.push({ creationIntentId: record.creationIntentId, status: 'CLEANED_UP' });
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        const updated: HandoffLedgerRecord = {
          ...record,
          cleanupStatus: 'CLEANUP_FAILED',
          cleanupError: message.slice(0, 500),
          updatedAt: timestamp,
        };
        this.records.set(key, updated);
        failed++;
        results.push({ creationIntentId: record.creationIntentId, status: 'CLEANUP_FAILED', error: message });
      }
    }
    if (owned.length > 0) await this.flush();
    return { cleaned, failed, results };
  }

  getRecord(runId: string, attemptNo: number): HandoffLedgerRecord | undefined {
    return this.records.get(ledgerKey(runId, attemptNo));
  }

  listByRun(runId: string): HandoffLedgerRecord[] {
    return [...this.records.values()].filter((r) => r.runId === runId).sort((a, b) => a.attemptNo - b.attemptNo);
  }

  protected async flush(): Promise<void> {}
}

export class FileStepHandoffLedgerStore extends StepHandoffLedgerStore {
  private readonly filePath: string;

  constructor(filePath: string) {
    super();
    this.filePath = filePath;
  }

  static async open(filePath: string): Promise<FileStepHandoffLedgerStore> {
    const store = new FileStepHandoffLedgerStore(filePath);
    if (existsSync(filePath)) {
      const raw = JSON.parse(await readFile(filePath, 'utf8')) as { records?: HandoffLedgerRecord[] };
      for (const rec of raw.records ?? []) {
        const key = ledgerKey(rec.runId, rec.attemptNo);
        store.records.set(key, rec);
        store.byIntent.set(rec.creationIntentId, key);
        if (rec.continuationToken) store.byContinuation.set(rec.continuationToken, key);
      }
    }
    return store;
  }

  protected override async flush(): Promise<void> {
    await mkdir(dirname(this.filePath), { recursive: true });
    const tmp = `${this.filePath}.${process.pid}.tmp`;
    await writeFile(tmp, JSON.stringify({ records: [...this.records.values()] }, null, 2), 'utf8');
    await rename(tmp, this.filePath);
  }
}
