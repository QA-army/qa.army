// SPDX-License-Identifier: MIT
// Self-Improvement Memory (SIM) ledger for Verified Fix & repair outer loops (arXiv:2611.18856v2 §3.2, App. D).
// Append-only per-problem attempt history recording rationale, pre-eval predictions, and post-eval
// observed outcomes + provenance across commits and models. Never read by runtime Test assertions.

import { createHash } from 'node:crypto';
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const SIM_LEDGER_SCHEMA = 'qa.sim-ledger.v1';

export type SimAttemptOutcome =
  | 'PENDING'
  | 'VERIFIED'
  | 'UNVERIFIED'
  | 'PATCH_INVALID'
  | 'REJECTED'
  | 'CANCELLED'
  | 'EXPIRED';

export interface SimLedgerScope {
  readonly workspace_id: string;
  readonly project_id: string;
}

export interface SimCarriedFrom {
  readonly source_scope: string;
  readonly reason: string;
}

export interface SimAttemptProvenance {
  readonly repository: string;
  readonly test_id: string;
  readonly test_hash: string;
  readonly pr_number: number;
  readonly pr_head_sha: string;
  readonly fix_head_sha: string | null;
  readonly model_id: string | null;
  readonly domain: string;
}

export interface SimAttempt {
  readonly attempt_id: string;
  readonly round: number;
  readonly job_id: string;
  readonly claim_id: string | null;
  readonly accepted: boolean;
  readonly outcome: SimAttemptOutcome;
  readonly what: string;
  readonly files: readonly string[];
  readonly predicted: readonly string[];
  readonly fixed: readonly string[];
  readonly missed: readonly string[];
  readonly passed: number;
  readonly total: number;
  readonly provenance: SimAttemptProvenance;
  readonly recorded_at: string;
  readonly observed_at: string | null;
}

export interface SimProblemEntry {
  readonly id: string;
  readonly fingerprint: string;
  readonly fingerprints?: readonly string[];
  readonly name: string;
  readonly opened_round: number;
  readonly attempts: readonly SimAttempt[];
}

export interface SimLedgerDocument {
  readonly schema: typeof SIM_LEDGER_SCHEMA;
  readonly scope: SimLedgerScope;
  readonly next_id: number;
  readonly carried_from: SimCarriedFrom | null;
  readonly aliases: Readonly<Record<string, string>>;
  readonly problems: readonly SimProblemEntry[];
}

export interface SimContextAttempt {
  readonly round: number;
  readonly accepted: boolean;
  readonly outcome: SimAttemptOutcome;
  readonly what: string;
  readonly files: readonly string[];
  readonly predicted: readonly string[];
  readonly fixed: readonly string[];
  readonly missed: readonly string[];
  readonly passed: number;
  readonly total: number;
  readonly model_id: string | null;
  readonly pr_head_sha: string;
  readonly fix_head_sha: string | null;
  readonly domain: string;
}

export interface SimContextEntry {
  readonly id: string;
  readonly name: string;
  readonly fingerprint: string;
  readonly attempts: readonly SimContextAttempt[];
}

export interface SimContextFilter {
  readonly fingerprint?: string;
  readonly testId?: string;
  readonly files?: readonly string[];
  readonly maxProblems?: number;
  readonly maxAttemptsPerProblem?: number;
  readonly maxChars?: number;
}

export interface RecordProposedAttemptInput {
  readonly attempt_id: string;
  readonly fingerprint: string;
  readonly problem_name: string;
  readonly job_id: string;
  readonly claim_id: string | null;
  readonly accepted: boolean;
  readonly outcome: SimAttemptOutcome;
  readonly what: string;
  readonly files: readonly string[];
  readonly predicted: readonly string[];
  readonly provenance: SimAttemptProvenance;
  readonly recorded_at: string;
}

export interface ReconcileAttemptOutcomeInput {
  readonly attempt_id?: string;
  readonly job_id: string;
  readonly claim_id?: string | null;
  readonly outcome: Exclude<SimAttemptOutcome, 'PENDING'>;
  readonly observed_fixed?: readonly string[];
  readonly observed_missed?: readonly string[];
  readonly passed?: number;
  readonly total?: number;
  readonly fix_head_sha?: string | null;
  readonly observed_at: string;
}

function normalizeLabel(value: string): string {
  return value.trim().replace(/\s+/g, ' ').toLowerCase();
}

function dedupeSorted(values: readonly string[]): readonly string[] {
  return [...new Set(values.map((v) => v.trim()).filter(Boolean))].sort((a, b) => a.localeCompare(b));
}

export function createSimLedger(
  scope: SimLedgerScope,
  carriedFrom: SimCarriedFrom | null = null,
): SimLedgerDocument {
  return {
    schema: SIM_LEDGER_SCHEMA,
    scope: { workspace_id: scope.workspace_id, project_id: scope.project_id },
    next_id: 1,
    carried_from: carriedFrom ? { ...carriedFrom } : null,
    aliases: {},
    problems: [],
  };
}

export function assertionPredictionKey(testId: string, assertionPosition: number): string {
  return `${testId}#assert:${assertionPosition}`;
}

export function failureFingerprint(input: {
  readonly testId: string;
  readonly assertionPosition: number;
  readonly assertionTitle: string;
}): string {
  const payload = `${input.testId}\n${input.assertionPosition}\n${normalizeLabel(input.assertionTitle)}`;
  return createHash('sha256').update(payload).digest('hex');
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /\bBearer\s+\S+/gi,
  /\b(?:sk|ghp|gho|github_pat|AKIA)[-_][A-Za-z0-9_-]{12,}/g,
  /\bAKIA[A-Z0-9]{16}\b/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----/g,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----/g,
  /\beyJ[A-Za-z0-9_-]+\.eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g,
  /(?:password|api[_ -]?key|secret|access[_ -]?token)\s*[:=]\s*\S+/gi,
  /([?&])(?:token|code|key|signature|X-Amz-\w+)=[^&\s]+/gi,
];

export function scrubSimText(value: string, maxLen = 1000): string {
  let cleaned = value.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/gu, ' ');
  for (let i = 0; i < SECRET_PATTERNS.length; i++) {
    const pattern = SECRET_PATTERNS[i]!;
    if (i === SECRET_PATTERNS.length - 1) {
      cleaned = cleaned.replace(pattern, '$1[REDACTED]');
    } else {
      cleaned = cleaned.replace(pattern, '[REDACTED]');
    }
  }
  cleaned = cleaned.replace(/\s+/g, ' ').trim();
  if (maxLen <= 0) return '';
  if (cleaned.length <= maxLen) return cleaned;
  return cleaned.slice(0, maxLen).trimEnd();
}

function problemFingerprints(problem: SimProblemEntry): readonly string[] {
  return dedupeSorted([problem.fingerprint, ...(problem.fingerprints ?? [])]);
}

export function resolveProblemId(doc: SimLedgerDocument, id: string): string {
  const visited = new Set<string>();
  let current = id;
  while (Object.prototype.hasOwnProperty.call(doc.aliases, current) && !visited.has(current)) {
    visited.add(current);
    const next = doc.aliases[current];
    if (!next) break;
    current = next;
  }
  return current;
}

export function recordProposedAttempt(
  doc: SimLedgerDocument,
  input: RecordProposedAttemptInput,
): SimLedgerDocument {
  for (const problem of doc.problems) {
    if (problem.attempts.some((a) => a.attempt_id === input.attempt_id)) {
      return doc;
    }
  }

  const normalizedName = normalizeLabel(input.problem_name);
  let targetIdx = input.fingerprint
    ? doc.problems.findIndex((p) => problemFingerprints(p).includes(input.fingerprint))
    : -1;
  if (targetIdx === -1 && !input.fingerprint && normalizedName) {
    targetIdx = doc.problems.findIndex((p) => normalizeLabel(p.name) === normalizedName);
  }

  const files = dedupeSorted(input.files);
  const predicted = dedupeSorted(input.predicted);
  const what = scrubSimText(input.what, 1000) || 'No rationale recorded';
  const isPending = input.outcome === 'PENDING';

  const makeAttempt = (round: number): SimAttempt => ({
    attempt_id: input.attempt_id,
    round,
    job_id: input.job_id,
    claim_id: input.claim_id,
    accepted: input.accepted,
    outcome: input.outcome,
    what,
    files,
    predicted,
    fixed: [],
    missed: isPending ? [] : [...predicted],
    passed: 0,
    total: predicted.length,
    provenance: {
      repository: input.provenance.repository,
      test_id: input.provenance.test_id,
      test_hash: input.provenance.test_hash,
      pr_number: input.provenance.pr_number,
      pr_head_sha: input.provenance.pr_head_sha,
      fix_head_sha: input.provenance.fix_head_sha,
      model_id: input.provenance.model_id,
      domain: input.provenance.domain,
    },
    recorded_at: input.recorded_at,
    observed_at: isPending ? null : input.recorded_at,
  });

  if (targetIdx === -1) {
    const newProblem: SimProblemEntry = {
      id: `P${doc.next_id}`,
      fingerprint: input.fingerprint,
      name: scrubSimText(input.problem_name, 200) || input.fingerprint.slice(0, 12),
      opened_round: 1,
      attempts: [makeAttempt(1)],
    };
    return {
      ...doc,
      next_id: doc.next_id + 1,
      problems: [...doc.problems, newProblem],
    };
  }

  const existing = doc.problems[targetIdx]!;
  const updatedProblem: SimProblemEntry = {
    ...existing,
    attempts: [...existing.attempts, makeAttempt(existing.attempts.length + 1)],
  };
  const problems = doc.problems.map((p, idx) => (idx === targetIdx ? updatedProblem : p));
  return { ...doc, problems };
}

export function reconcileAttemptOutcome(
  doc: SimLedgerDocument,
  input: ReconcileAttemptOutcomeInput,
): SimLedgerDocument {
  let targetProblemIdx = -1;
  let targetAttemptIdx = -1;

  if (input.attempt_id) {
    for (let pi = 0; pi < doc.problems.length; pi++) {
      const ai = doc.problems[pi]!.attempts.findIndex((a) => a.attempt_id === input.attempt_id);
      if (ai !== -1) {
        targetProblemIdx = pi;
        targetAttemptIdx = ai;
        break;
      }
    }
  } else {
    let bestRecordedAt = '';
    for (let pi = 0; pi < doc.problems.length; pi++) {
      const attempts = doc.problems[pi]!.attempts;
      for (let ai = 0; ai < attempts.length; ai++) {
        const a = attempts[ai]!;
        if (a.outcome !== 'PENDING' || a.job_id !== input.job_id) continue;
        if (input.claim_id !== undefined && input.claim_id !== null && a.claim_id !== input.claim_id) continue;
        if (targetProblemIdx === -1 || a.recorded_at >= bestRecordedAt) {
          targetProblemIdx = pi;
          targetAttemptIdx = ai;
          bestRecordedAt = a.recorded_at;
        }
      }
    }
  }

  if (targetProblemIdx === -1 || targetAttemptIdx === -1) return doc;

  const problem = doc.problems[targetProblemIdx]!;
  const attempt = problem.attempts[targetAttemptIdx]!;
  const fixed = dedupeSorted(input.observed_fixed ?? []);
  const fixedSet = new Set(fixed);
  const missed =
    input.observed_missed !== undefined
      ? dedupeSorted(input.observed_missed)
      : input.outcome === 'VERIFIED'
        ? []
        : attempt.predicted.filter((p) => !fixedSet.has(p));
  const passed = input.passed ?? fixed.length;
  const total = input.total ?? Math.max(attempt.predicted.length, fixed.length + missed.length);

  const updatedAttempt: SimAttempt = {
    ...attempt,
    outcome: input.outcome,
    fixed,
    missed,
    passed,
    total,
    provenance: {
      ...attempt.provenance,
      fix_head_sha: input.fix_head_sha !== undefined ? input.fix_head_sha : attempt.provenance.fix_head_sha,
    },
    observed_at: input.observed_at,
  };

  const updatedProblem: SimProblemEntry = {
    ...problem,
    attempts: problem.attempts.map((a, idx) => (idx === targetAttemptIdx ? updatedAttempt : a)),
  };

  return {
    ...doc,
    problems: doc.problems.map((p, idx) => (idx === targetProblemIdx ? updatedProblem : p)),
  };
}

export function mergeProblems(
  doc: SimLedgerDocument,
  fromId: string,
  intoId: string,
): SimLedgerDocument {
  const resolvedFrom = resolveProblemId(doc, fromId);
  const resolvedInto = resolveProblemId(doc, intoId);
  if (resolvedFrom === resolvedInto) return doc;

  const fromProblem = doc.problems.find((p) => p.id === resolvedFrom);
  const intoProblem = doc.problems.find((p) => p.id === resolvedInto);
  if (!fromProblem || !intoProblem) return doc;

  const mergedAttempts = [...intoProblem.attempts, ...fromProblem.attempts]
    .sort((a, b) => a.recorded_at.localeCompare(b.recorded_at) || a.attempt_id.localeCompare(b.attempt_id))
    .map((a, idx) => ({ ...a, round: idx + 1 }));

  const updatedAliases: Record<string, string> = {};
  for (const [alias, target] of Object.entries(doc.aliases)) {
    updatedAliases[alias] = target === resolvedFrom ? resolvedInto : target;
  }
  updatedAliases[resolvedFrom] = resolvedInto;

  const problems = doc.problems
    .filter((p) => p.id !== resolvedFrom)
    .map((p) =>
      p.id === resolvedInto
        ? {
            ...p,
            fingerprints: dedupeSorted([
              ...problemFingerprints(p),
              ...problemFingerprints(fromProblem),
            ]),
            opened_round: Math.min(p.opened_round, fromProblem.opened_round),
            attempts: mergedAttempts,
          }
        : p,
    );

  return {
    ...doc,
    aliases: updatedAliases,
    problems,
  };
}

function projectAttempt(a: SimAttempt): SimContextAttempt {
  return {
    round: a.round,
    accepted: a.accepted,
    outcome: a.outcome,
    what: a.what,
    files: a.files,
    predicted: a.predicted,
    fixed: a.fixed,
    missed: a.missed,
    passed: a.passed,
    total: a.total,
    model_id: a.provenance.model_id,
    pr_head_sha: a.provenance.pr_head_sha,
    fix_head_sha: a.provenance.fix_head_sha,
    domain: a.provenance.domain,
  };
}

export function selectSimContext(
  doc: SimLedgerDocument,
  filter: SimContextFilter = {},
): readonly SimContextEntry[] {
  const maxProblems = filter.maxProblems ?? 6;
  const maxAttemptsPerProblem = filter.maxAttemptsPerProblem ?? 5;
  const maxChars = filter.maxChars ?? 6000;
  if (maxProblems <= 0 || maxAttemptsPerProblem <= 0 || maxChars < 2) return [];

  const filterFiles = new Set((filter.files ?? []).filter(Boolean));
  const hasCriterion =
    Boolean(filter.fingerprint) || Boolean(filter.testId) || filterFiles.size > 0;

  const scored = doc.problems
    .map((p) => {
      let score = 0;
      if (filter.fingerprint && problemFingerprints(p).includes(filter.fingerprint)) score += 1000;
      if (filter.testId && p.attempts.some((a) => a.provenance.test_id === filter.testId)) {
        score += 100;
      }
      if (filterFiles.size > 0) {
        const problemFiles = new Set(p.attempts.flatMap((a) => a.files));
        let overlap = 0;
        for (const f of filterFiles) {
          if (problemFiles.has(f)) overlap++;
        }
        score += overlap * 10;
      }
      const latestAt = p.attempts.reduce(
        (max, a) => (a.recorded_at > max ? a.recorded_at : max),
        '',
      );
      return { problem: p, score, latestAt };
    })
    .filter((item) => !hasCriterion || item.score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.latestAt.localeCompare(a.latestAt) ||
        a.problem.id.localeCompare(b.problem.id),
    )
    .slice(0, maxProblems);

  const selected: SimContextEntry[] = [];
  for (const { problem } of scored) {
    const recent = problem.attempts.slice(-maxAttemptsPerProblem).map(projectAttempt);
    for (let start = 0; start < recent.length; start++) {
      const candidate: SimContextEntry = {
        id: problem.id,
        name: problem.name,
        fingerprint: problem.fingerprint,
        attempts: recent.slice(start),
      };
      const serialized = JSON.stringify([...selected, candidate]);
      if (serialized.length <= maxChars) {
        selected.push(candidate);
        break;
      }
    }
  }
  return selected;
}

export class FileSimLedger {
  readonly #file: string;
  readonly #scope: SimLedgerScope;

  constructor(file: string, scope: SimLedgerScope) {
    this.#file = file;
    this.#scope = { workspace_id: scope.workspace_id, project_id: scope.project_id };
  }

  read(): SimLedgerDocument {
    try {
      const raw = JSON.parse(readFileSync(this.#file, 'utf8')) as SimLedgerDocument;
      if (raw && raw.schema === SIM_LEDGER_SCHEMA && Array.isArray(raw.problems)) {
        return raw;
      }
    } catch {
      // Missing or unreadable ledger initializes cleanly on first read/write.
    }
    return createSimLedger(this.#scope);
  }

  write(doc: SimLedgerDocument): void {
    const dir = dirname(this.#file);
    mkdirSync(dir, { recursive: true });
    const tmp = `${this.#file}.tmp-${process.pid}-${Date.now()}`;
    writeFileSync(tmp, JSON.stringify(doc, null, 2));
    renameSync(tmp, this.#file);
  }

  recordProposedAttempt(input: RecordProposedAttemptInput): SimLedgerDocument {
    const next = recordProposedAttempt(this.read(), input);
    this.write(next);
    return next;
  }

  reconcileAttemptOutcome(input: ReconcileAttemptOutcomeInput): SimLedgerDocument {
    const next = reconcileAttemptOutcome(this.read(), input);
    this.write(next);
    return next;
  }

  mergeProblems(fromId: string, intoId: string): SimLedgerDocument {
    const next = mergeProblems(this.read(), fromId, intoId);
    this.write(next);
    return next;
  }

  selectContext(filter: SimContextFilter = {}): readonly SimContextEntry[] {
    return selectSimContext(this.read(), filter);
  }
}
