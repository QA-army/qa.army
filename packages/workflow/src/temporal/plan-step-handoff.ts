// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
// Deterministic validator, pinned-mapping revalidator, and Hermes runner integration for
// step-handoff-mapping.v1 (QA-army/qa.army#20, ADR-001 through ADR-007).
// Kept strictly outside Temporal workflow bundle (Node child_process / fs allowed here).

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type {
  StepHandoffBlockedCode,
  StepHandoffCandidateSummary,
  StepHandoffCleanupStrategy,
  StepHandoffOutputSpec,
  StepHandoffPreviewResponse,
  ValidatedStepHandoffMapping,
} from '@qa-army-platform/contracts';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');

export const FORBIDDEN_SECRET_OUTPUT_PATTERN =
  /(?:password|passwd|secret|token|cookie|cookies|otp|passcode|authorization|api[_-]?key|session|bearer|private[_-]?key|credential|storage[_-]?state|disposable[_-]?inbox)/i;

const SAFE_OUTPUT_NAME_PATTERN = /^[a-z][a-zA-Z0-9_]{0,63}$/;
const SAFE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;

export function isForbiddenSecretOutputName(name: string): boolean {
  return FORBIDDEN_SECRET_OUTPUT_PATTERN.test(name);
}

export interface StepHandoffStepSnapshot {
  id: string;
  position: number;
  type: string;
  title: string;
  enabled: boolean;
  verification?: { expectation: string; timeout_ms?: number };
  /** Optional structural marker for differentiating competing source setups (e.g. "workspace-project" vs "new-workspace-signup"). */
  effectSignature?: string;
}

export interface StepHandoffTestSnapshot {
  workspaceId: string;
  projectId: string;
  testId: string;
  name: string;
  version: number;
  enabled: boolean;
  requiredAccountRole?: string | null;
  /** Present if this Test itself depends on another Test (rejected by 1-hop limit). */
  dependsOnTestId?: string | null;
  steps: StepHandoffStepSnapshot[];
}

export interface StepHandoffValidationFailure {
  ok: false;
  code: StepHandoffBlockedCode;
  reason: string;
}

export interface StepHandoffValidationSuccess {
  ok: true;
  mapping: ValidatedStepHandoffMapping;
}

export type StepHandoffValidationResult = StepHandoffValidationSuccess | StepHandoffValidationFailure;

export interface HermesStepHandoffProposal {
  status: 'RESOLVED' | 'PREREQUISITE_AMBIGUOUS' | 'PREREQUISITE_UNMET';
  summary: string;
  sourceTestId?: string;
  sourceTestVersion?: number;
  includedStepIds?: string[];
  omittedStepIds?: string[];
  terminalAssertStepId?: string;
  prerequisiteSummary?: string;
  requiredAccountRole?: string | null;
  allowExistingStateReuse?: boolean;
  outputs?: StepHandoffOutputSpec[];
  cleanupStrategy?: StepHandoffCleanupStrategy;
  candidates?: StepHandoffCandidateSummary[];
}

export type StepHandoffResolutionResult = StepHandoffPreviewResponse & {
  blockedCode?: StepHandoffBlockedCode;
  hermesCalls: 0 | 1;
};

function stableMappingId(
  consumerTestId: string,
  consumerVersion: number,
  sourceTestId: string,
  sourceVersion: number,
  terminalAssertStepId: string,
): string {
  const hash = createHash('sha256')
    .update(`${consumerTestId}:${consumerVersion}:${sourceTestId}:${sourceVersion}:${terminalAssertStepId}`)
    .digest('hex')
    .slice(0, 24);
  return `shm_${hash}`;
}

export function validateStepHandoffMapping(params: {
  mapping: unknown;
  consumerTest: StepHandoffTestSnapshot;
  authorizedTests: readonly StepHandoffTestSnapshot[];
  requiredAccountRole?: string | null;
}): StepHandoffValidationResult {
  const { mapping: raw, consumerTest, authorizedTests } = params;
  if (!raw || typeof raw !== 'object') {
    return { ok: false, code: 'INVALID_MAPPING', reason: 'Mapping must be an object.' };
  }
  const m = raw as Record<string, unknown>;
  if (m.schemaVersion !== 'step-handoff-mapping.v1') {
    return { ok: false, code: 'INVALID_MAPPING', reason: 'Unsupported step-handoff schemaVersion.' };
  }
  if (
    typeof m.workspaceId !== 'string' ||
    typeof m.projectId !== 'string' ||
    typeof m.consumerTestId !== 'string' ||
    typeof m.sourceTestId !== 'string'
  ) {
    return { ok: false, code: 'INVALID_MAPPING', reason: 'Missing required identifiers on mapping.' };
  }
  if (m.workspaceId !== consumerTest.workspaceId || m.projectId !== consumerTest.projectId) {
    return {
      ok: false,
      code: 'SCOPE_DENIED',
      reason: 'Cross-Workspace or cross-Project step-handoff mapping is not allowed.',
    };
  }
  if (m.consumerTestId !== consumerTest.testId) {
    return { ok: false, code: 'SCOPE_DENIED', reason: 'Mapping consumerTestId does not match target Test.' };
  }
  if (m.sourceTestId === consumerTest.testId) {
    return { ok: false, code: 'CYCLE_REJECTED', reason: 'Self-referential step handoff cycle is forbidden.' };
  }

  const source = authorizedTests.find((t) => t.testId === m.sourceTestId);
  if (!source || source.workspaceId !== consumerTest.workspaceId || source.projectId !== consumerTest.projectId) {
    return {
      ok: false,
      code: 'SCOPE_DENIED',
      reason: 'Source Test is absent or outside the authorized Workspace and Project scope.',
    };
  }
  if (!source.enabled) {
    return { ok: false, code: 'PREREQUISITE_UNMET', reason: `Source Test "${source.name}" is disabled.` };
  }
  if (source.dependsOnTestId) {
    return {
      ok: false,
      code: 'CYCLE_REJECTED',
      reason: 'Multi-hop step handoff chains (> 1 hop) are rejected.',
    };
  }
  if (m.sourceTestVersion !== source.version) {
    return {
      ok: false,
      code: 'INVALID_MAPPING',
      reason: `Pinned source revision v${String(m.sourceTestVersion)} does not match current authorized v${source.version}.`,
    };
  }

  const requestedRole = params.requiredAccountRole ?? consumerTest.requiredAccountRole ?? null;
  const mappingRole = (m.requiredAccountRole as string | null | undefined) ?? null;
  const sourceRole = source.requiredAccountRole ?? null;
  if (requestedRole && ((mappingRole && mappingRole !== requestedRole) || (sourceRole && sourceRole !== requestedRole))) {
    return {
      ok: false,
      code: 'SCOPE_DENIED',
      reason: `Source Test requires account role "${sourceRole ?? mappingRole}", incompatible with "${requestedRole}".`,
    };
  }

  const orderedSteps = [...source.steps].sort((a, b) => a.position - b.position);
  if (!Array.isArray(m.includedStepIds) || m.includedStepIds.length === 0) {
    return { ok: false, code: 'INVALID_MAPPING', reason: 'includedStepIds must contain a non-empty prefix.' };
  }
  const includedStepIds = m.includedStepIds as string[];
  const ordinalEnd = includedStepIds.length;
  if (typeof m.includedStepOrdinalEnd !== 'number' || m.includedStepOrdinalEnd !== ordinalEnd) {
    return { ok: false, code: 'INVALID_MAPPING', reason: 'includedStepOrdinalEnd must match includedStepIds length.' };
  }
  if (orderedSteps.length < ordinalEnd) {
    return { ok: false, code: 'INVALID_MAPPING', reason: 'includedStepIds exceeds source Test Step count.' };
  }
  for (let i = 0; i < ordinalEnd; i++) {
    const expected = orderedSteps[i]!;
    if (expected.id !== includedStepIds[i]) {
      return {
        ok: false,
        code: 'INVALID_MAPPING',
        reason: `includedStepIds must be a contiguous prefix starting at Step 1 (mismatch at position ${i + 1}).`,
      };
    }
    if (!expected.enabled) {
      return {
        ok: false,
        code: 'INVALID_MAPPING',
        reason: `Included prefix Step "${expected.id}" is disabled.`,
      };
    }
  }

  const terminalStep = orderedSteps[ordinalEnd - 1]!;
  if (m.terminalAssertStepId !== terminalStep.id) {
    return {
      ok: false,
      code: 'INVALID_MAPPING',
      reason: 'terminalAssertStepId must match the last included prefix Step.',
    };
  }
  if (terminalStep.type !== 'assert') {
    return {
      ok: false,
      code: 'PREREQUISITE_UNMET',
      reason: `Prefix terminal Step "${terminalStep.id}" has type "${terminalStep.type}"; an enabled assert Step is required.`,
    };
  }

  const expectedOmitted = orderedSteps.slice(ordinalEnd).map((s) => s.id);
  const actualOmitted = Array.isArray(m.omittedStepIds) ? m.omittedStepIds : [];
  if (
    actualOmitted.length !== expectedOmitted.length ||
    expectedOmitted.some((id, idx) => actualOmitted[idx] !== id)
  ) {
    return {
      ok: false,
      code: 'INVALID_MAPPING',
      reason: 'omittedStepIds must match suffix Steps k+1..N in order.',
    };
  }

  if (!Array.isArray(m.outputs) || m.outputs.length === 0) {
    return { ok: false, code: 'INVALID_MAPPING', reason: 'At least one typed non-secret output is required.' };
  }
  for (const out of m.outputs as StepHandoffOutputSpec[]) {
    if (!out || typeof out.name !== 'string' || !SAFE_OUTPUT_NAME_PATTERN.test(out.name)) {
      return { ok: false, code: 'INVALID_MAPPING', reason: 'Output name is invalid.' };
    }
    if (isForbiddenSecretOutputName(out.name)) {
      return {
        ok: false,
        code: 'INVALID_MAPPING',
        reason: `Secret or credential output "${out.name}" is strictly prohibited in step handoffs.`,
      };
    }
    if (out.redactionClass !== 'PUBLIC_IDENTIFIER') {
      return {
        ok: false,
        code: 'INVALID_MAPPING',
        reason: `Output "${out.name}" must declare redactionClass "PUBLIC_IDENTIFIER".`,
      };
    }
  }

  const cleanup = m.cleanupStrategy as StepHandoffCleanupStrategy | undefined;
  if (!cleanup || cleanup.reverseOrder !== true || !['NONE', 'API_DELETE', 'UI_STEPS'].includes(cleanup.kind)) {
    return {
      ok: false,
      code: 'INVALID_MAPPING',
      reason: 'cleanupStrategy must declare a valid kind and reverseOrder: true.',
    };
  }

  const mappingId =
    typeof m.mappingId === 'string' && SAFE_ID_PATTERN.test(m.mappingId)
      ? m.mappingId
      : stableMappingId(consumerTest.testId, consumerTest.version, source.testId, source.version, terminalStep.id);

  return {
    ok: true,
    mapping: {
      ...(m as unknown as ValidatedStepHandoffMapping),
      mappingId,
      sourceTestName: typeof m.sourceTestName === 'string' && m.sourceTestName ? m.sourceTestName : source.name,
      consumerTestVersion: consumerTest.version,
      omittedStepIds: expectedOmitted,
      requiredAccountRole: sourceRole ?? mappingRole,
    },
  };
}

export function revalidatePinnedMapping(params: {
  pinned: ValidatedStepHandoffMapping;
  consumerTest: StepHandoffTestSnapshot;
  authorizedTests: readonly StepHandoffTestSnapshot[];
  requiredAccountRole?: string | null;
}): { valid: true; mapping: ValidatedStepHandoffMapping } | { valid: false; reason: string } {
  const { pinned, consumerTest, authorizedTests, requiredAccountRole } = params;
  if (pinned.consumerTestVersion !== consumerTest.version) {
    return {
      valid: false,
      reason: `Consumer Test version changed from v${pinned.consumerTestVersion} to v${consumerTest.version}.`,
    };
  }
  const validated = validateStepHandoffMapping({
    mapping: pinned,
    consumerTest,
    authorizedTests,
    requiredAccountRole,
  });
  if (!validated.ok) {
    return { valid: false, reason: validated.reason };
  }
  return {
    valid: true,
    mapping: {
      ...validated.mapping,
      provenance: {
        ...validated.mapping.provenance,
        hermesCalls: 0,
      },
    },
  };
}

interface CandidateMatch {
  source: StepHandoffTestSnapshot;
  ordinalEnd: number;
  terminalStep: StepHandoffStepSnapshot;
  effectSignature: string;
  outputs: StepHandoffOutputSpec[];
  cleanupStrategy: StepHandoffCleanupStrategy;
  reason: string;
}

const CREATE_ACTION_RE = /\b(?:create|add|onboard|register|provision)\b.*\b(?:project|website|app)\b/i;
const PROJECT_ASSERT_RE = /\b(?:project|website)\b.*\b(?:visible|created|id|exists|ready|workspace)\b|\b(?:visible|created)\b.*\b(?:project|website)\b/i;
const NEW_WORKSPACE_SIGNUP_RE = /\b(?:sign\s*up|signup|create\s+(?:a\s+)?new\s+workspace)\b/i;

function classifyDeterministicCandidates(
  consumerTest: StepHandoffTestSnapshot,
  authorizedTests: readonly StepHandoffTestSnapshot[],
  requiredAccountRole: string | null,
): CandidateMatch[] {
  const matches: CandidateMatch[] = [];
  for (const src of authorizedTests) {
    if (
      !src.enabled ||
      src.testId === consumerTest.testId ||
      src.workspaceId !== consumerTest.workspaceId ||
      src.projectId !== consumerTest.projectId ||
      src.dependsOnTestId
    ) {
      continue;
    }
    if (requiredAccountRole && src.requiredAccountRole && src.requiredAccountRole !== requiredAccountRole) {
      continue;
    }
    const ordered = [...src.steps].sort((a, b) => a.position - b.position);
    let sawCreateAction = false;
    let createsForeignWorkspace = false;
    for (let i = 0; i < ordered.length; i++) {
      const step = ordered[i]!;
      if (!step.enabled) break;
      const text = `${step.title} ${step.verification?.expectation ?? ''}`;
      if (NEW_WORKSPACE_SIGNUP_RE.test(text) || step.effectSignature === 'new-workspace-signup') {
        createsForeignWorkspace = true;
      }
      if (step.type === 'act' && CREATE_ACTION_RE.test(text)) {
        sawCreateAction = true;
      }
      if (step.type === 'assert' && sawCreateAction && PROJECT_ASSERT_RE.test(text) && !createsForeignWorkspace) {
        const effectSignature =
          ordered
            .slice(0, i + 1)
            .map((s) => s.effectSignature)
            .find((sig) => Boolean(sig)) ?? 'workspace-project';
        matches.push({
          source: src,
          ordinalEnd: i + 1,
          terminalStep: step,
          effectSignature,
          outputs: [
            {
              name: 'projectId',
              type: 'id',
              redactionClass: 'PUBLIC_IDENTIFIER',
              extractHint: `Project ID verified at Step ${i + 1}`,
            },
            {
              name: 'workspaceId',
              type: 'id',
              redactionClass: 'PUBLIC_IDENTIFIER',
              extractHint: `Workspace ID verified at Step ${i + 1}`,
            },
          ],
          cleanupStrategy: { kind: 'API_DELETE', endpointTemplate: '/api/projects/{{handoff.projectId}}', reverseOrder: true },
          reason: `Verified Project and Workspace assertion at Step ${i + 1} ("${step.title}").`,
        });
        break;
      }
    }
  }
  return matches;
}

export async function resolveStepHandoff(params: {
  consumerTest: StepHandoffTestSnapshot;
  authorizedTests: readonly StepHandoffTestSnapshot[];
  pinnedMapping?: ValidatedStepHandoffMapping | null;
  requiredAccountRole?: string | null;
  allowExistingStateReuse?: boolean;
  prerequisiteSummary?: string;
  invokeHermesPlanner?: (ctx: { invalidationReason?: string; invalidatedMappingId?: string }) => Promise<HermesStepHandoffProposal>;
}): Promise<StepHandoffResolutionResult> {
  const { consumerTest, authorizedTests, pinnedMapping } = params;
  const requiredAccountRole = params.requiredAccountRole ?? consumerTest.requiredAccountRole ?? null;
  const allowExistingStateReuse = params.allowExistingStateReuse ?? true;

  let invalidationReason: string | undefined;
  let invalidatedMappingId: string | undefined;

  if (pinnedMapping) {
    const check = revalidatePinnedMapping({
      pinned: pinnedMapping,
      consumerTest,
      authorizedTests,
      requiredAccountRole,
    });
    if (check.valid) {
      return {
        status: 'RESOLVED',
        summary: `Reused pinned step-handoff mapping from "${check.mapping.sourceTestName}" (Steps 1–${check.mapping.includedStepOrdinalEnd}).`,
        mapping: check.mapping,
        hermesCalls: 0,
      };
    }
    invalidatedMappingId = pinnedMapping.mappingId;
    invalidationReason = check.reason;
  }

  if (params.invokeHermesPlanner) {
    const proposal = await params.invokeHermesPlanner({ invalidationReason, invalidatedMappingId });
    if (proposal.status === 'PREREQUISITE_AMBIGUOUS' || proposal.status === 'PREREQUISITE_UNMET') {
      return {
        status: proposal.status,
        blockedCode: proposal.status,
        summary: proposal.summary,
        candidates: proposal.candidates,
        hermesCalls: 1,
      };
    }
    const source = authorizedTests.find((t) => t.testId === proposal.sourceTestId);
    const candidateRaw = {
      schemaVersion: 'step-handoff-mapping.v1',
      mappingId: source
        ? stableMappingId(
            consumerTest.testId,
            consumerTest.version,
            source.testId,
            source.version,
            proposal.terminalAssertStepId ?? '',
          )
        : 'shm_invalid',
      workspaceId: consumerTest.workspaceId,
      projectId: consumerTest.projectId,
      consumerTestId: consumerTest.testId,
      consumerTestVersion: consumerTest.version,
      prerequisiteSummary:
        proposal.prerequisiteSummary ?? params.prerequisiteSummary ?? `Requires setup from ${consumerTest.name}.`,
      sourceTestId: proposal.sourceTestId ?? '',
      sourceTestName: source?.name ?? '',
      sourceTestVersion: proposal.sourceTestVersion ?? 0,
      includedStepIds: proposal.includedStepIds ?? [],
      includedStepOrdinalEnd: (proposal.includedStepIds ?? []).length,
      omittedStepIds: proposal.omittedStepIds ?? [],
      terminalAssertStepId: proposal.terminalAssertStepId ?? '',
      requiredAccountRole: proposal.requiredAccountRole ?? requiredAccountRole,
      allowExistingStateReuse: proposal.allowExistingStateReuse ?? allowExistingStateReuse,
      outputs: proposal.outputs ?? [],
      cleanupStrategy: proposal.cleanupStrategy ?? { kind: 'API_DELETE', reverseOrder: true },
      provenance: {
        plannedBy: 'hermes' as const,
        hermesCalls: 1 as const,
        ...(invalidatedMappingId ? { invalidatedMappingId } : {}),
        ...(invalidationReason ? { invalidationReason } : {}),
      },
    };
    const validated = validateStepHandoffMapping({
      mapping: candidateRaw,
      consumerTest,
      authorizedTests,
      requiredAccountRole,
    });
    if (!validated.ok) {
      return {
        status: 'PREREQUISITE_UNMET',
        blockedCode: validated.code,
        summary: validated.reason,
        hermesCalls: 1,
      };
    }
    return {
      status: 'RESOLVED',
      summary: proposal.summary,
      mapping: validated.mapping,
      hermesCalls: 1,
    };
  }

  const matches = classifyDeterministicCandidates(consumerTest, authorizedTests, requiredAccountRole);
  if (matches.length === 0) {
    return {
      status: 'PREREQUISITE_UNMET',
      blockedCode: 'PREREQUISITE_UNMET',
      summary:
        invalidationReason ??
        `No authorized enabled source Test in Project "${consumerTest.projectId}" establishes a verified prerequisite record.`,
      hermesCalls: 0,
    };
  }

  const distinctEffects = new Set(matches.map((m) => m.effectSignature));
  if (distinctEffects.size > 1) {
    return {
      status: 'PREREQUISITE_AMBIGUOUS',
      blockedCode: 'PREREQUISITE_AMBIGUOUS',
      summary: `Multiple incompatible source Tests could satisfy "${consumerTest.name}"; clarify the required outcome before execution.`,
      candidates: matches.map((m) => ({
        sourceTestId: m.source.testId,
        sourceTestName: m.source.name,
        sourceTestVersion: m.source.version,
        includedStepOrdinalEnd: m.ordinalEnd,
        reason: `${m.reason} [${m.effectSignature}]`,
      })),
      hermesCalls: 0,
    };
  }

  matches.sort((a, b) => a.ordinalEnd - b.ordinalEnd || a.source.testId.localeCompare(b.source.testId));
  const chosen = matches[0]!;
  const ordered = [...chosen.source.steps].sort((a, b) => a.position - b.position);
  const includedStepIds = ordered.slice(0, chosen.ordinalEnd).map((s) => s.id);
  const omittedStepIds = ordered.slice(chosen.ordinalEnd).map((s) => s.id);

  const built = {
    schemaVersion: 'step-handoff-mapping.v1' as const,
    mappingId: stableMappingId(
      consumerTest.testId,
      consumerTest.version,
      chosen.source.testId,
      chosen.source.version,
      chosen.terminalStep.id,
    ),
    workspaceId: consumerTest.workspaceId,
    projectId: consumerTest.projectId,
    consumerTestId: consumerTest.testId,
    consumerTestVersion: consumerTest.version,
    prerequisiteSummary: params.prerequisiteSummary ?? `Requires verified Project output before "${consumerTest.name}".`,
    sourceTestId: chosen.source.testId,
    sourceTestName: chosen.source.name,
    sourceTestVersion: chosen.source.version,
    includedStepIds,
    includedStepOrdinalEnd: chosen.ordinalEnd,
    omittedStepIds,
    terminalAssertStepId: chosen.terminalStep.id,
    requiredAccountRole: chosen.source.requiredAccountRole ?? requiredAccountRole,
    allowExistingStateReuse,
    outputs: chosen.outputs,
    cleanupStrategy: chosen.cleanupStrategy,
    provenance: {
      plannedBy: 'deterministic' as const,
      hermesCalls: 0 as const,
      ...(invalidatedMappingId ? { invalidatedMappingId } : {}),
      ...(invalidationReason ? { invalidationReason } : {}),
    },
  };

  const validated = validateStepHandoffMapping({
    mapping: built,
    consumerTest,
    authorizedTests,
    requiredAccountRole,
  });
  if (!validated.ok) {
    return {
      status: 'PREREQUISITE_UNMET',
      blockedCode: validated.code,
      summary: validated.reason,
      hermesCalls: 0,
    };
  }
  return {
    status: 'RESOLVED',
    summary: `Resolved "${chosen.source.name}" Steps 1–${chosen.ordinalEnd} for "${consumerTest.name}".`,
    mapping: validated.mapping,
    hermesCalls: 0,
  };
}

export interface HermesStepHandoffJob {
  planId: string;
  workspaceId: string;
  projectId: string;
  requiredAccountRole?: string | null;
  allowExistingStateReuse?: boolean;
  consumerTest: StepHandoffTestSnapshot;
  authorizedTests: StepHandoffTestSnapshot[];
  memory: Array<{ id: string; title: string; body: string }>;
  hermesRoot: string;
  model: string;
  provider: string;
  baseUrl?: string;
  allowedHostSuffixes?: string[];
  budgetSeconds?: number;
}

export async function runHermesStepHandoffPlanner(job: HermesStepHandoffJob): Promise<{
  planId: string;
  proposal: HermesStepHandoffProposal | null;
  completed: boolean;
  finalResponse: string;
}> {
  const soulPath = join(REPO_ROOT, 'packages/workflow/hermes/SOUL.md');
  const skillPath = join(REPO_ROOT, 'skills/step-handoff/SKILL.md');
  const scriptPath = join(REPO_ROOT, 'packages/workflow/hermes/plan-step-handoff.py');
  const [soul, skillContent] = await Promise.all([readFile(soulPath, 'utf8'), readFile(skillPath, 'utf8')]);
  const soulSha256 = createHash('sha256').update(soul).digest('hex');

  const payload = JSON.stringify({
    ...job,
    soulSha256,
    skill: { name: 'step-handoff', content: skillContent },
  });

  return await new Promise((resolveRun, rejectRun) => {
    const child = spawn('python3', [scriptPath], {
      cwd: REPO_ROOT,
      stdio: ['pipe', 'inherit', 'inherit', 'pipe'],
    });
    const chunks: Buffer[] = [];
    const fd3 = child.stdio[3];
    if (fd3 && 'on' in fd3) {
      fd3.on('data', (chunk: Buffer | string) => {
        chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
      });
    }
    child.on('error', rejectRun);
    child.on('exit', (code) => {
      if (code !== 0) {
        rejectRun(new Error(`plan-step-handoff.py exited with status ${code}`));
        return;
      }
      try {
        resolveRun(JSON.parse(Buffer.concat(chunks).toString('utf8')));
      } catch (err) {
        rejectRun(new Error(`Failed to parse Hermes step-handoff output: ${(err as Error).message}`));
      }
    });
    child.stdin?.end(payload);
  });
}
