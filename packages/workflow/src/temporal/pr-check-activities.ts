// The PR check's activities (temporal/pr-check.ts). Everything they touch comes in through
// PrCheckDeps, as with the run workflow's activities (activities.ts): the reference store, the
// evidence store, and two ports the release owner implements, resolvePrTarget (the signed event's
// exact head and preview) and publishPrCheck (the GitHub check on that head). Each activity reads
// and writes through the store and holds nothing between calls, so a parent can move between workers.
// Activities are retried, so each is idempotent: admitPrCheckRun keys the Run by verification, Test
// and attempt, and a second call returns the same Run (https://docs.temporal.io/activity-definition).
import { createHash } from 'node:crypto';
import type { TestStep, VerifyEvidence } from '@qa-army-platform/contracts';
import type { RunJob } from '../runs/engine.ts';
import type { EvidenceStore } from '../runs/evidence.ts';
import { readStoredSteps, STEPS_FILE } from '../runs/steps.ts';
import { VIDEO_FILE } from '../runs/e2e/evidence.ts';
import { asEvidenceFacts, asStatusStamp, statusOfRun, statusReason } from '../status/run-status.ts';
import type { ProjectRecord, RunRecord, Store } from '../store/store.ts';
import type { DynamicSubject } from './dynamic-validation.ts';
import type { ExploreFindingRecord } from './discovery-run.ts';
import type { IntentSynthesisTriggerInput } from './intent-synthesis.ts';
import { prCheckAdmissionKey } from './pr-check.ts';
import type { AdmitPrCheckRunInput, AdmittedRun, AssertionResult, EngineReceipt, PrCheckExploreGoal, PrCheckInput, PrCheckItem, PrCheckPlannerSkipped, PrCheckSummary, PrCheckTest, PrTarget, PublishedCheck } from './pr-check.ts';
import {
  scoreRegressionCandidatesDeterministically,
  type PrCheckSelectionInput,
  type PrCheckSelectionResult,
  type PrSelectionActivities,
  type PrSelectionCandidates,
  type PrSelectionCandidateTest,
  type PrSelectionDynamicPlan,
  type PrSelectionRegressionPlan,
} from './pr-check-selection.ts';

/** The e2e Web lane's original recording (devices/local-chromium/farm.ts WEB_RECORDING_FILE). */
const ORIGINAL_RECORDING = 'recording.webm';

/** The release owner's ports. Unset: the stubs below, which bind the start input and publish nothing. */
export interface PrCheckPorts {
  /** The exact head and preview for this verification, from the verified GitHub event and its Vercel deployment. */
  resolvePrTarget(input: PrCheckInput): Promise<PrTarget>;
  /** The aggregate on the exact head's GitHub check. Idempotent per verification attempt. */
  publishPrCheck(summary: PrCheckSummary): Promise<PublishedCheck>;
  /**
   * The Test's canonical Run for this verification attempt, queued, with the job its child runs: the
   * hosted platform's own admission (wallet reservation, canonical Run ID), idempotent on
   * pr:{verificationId}:{testId}:{attempt} (release/prcheck-l0/hosted-store-contract.md §1). Unset:
   * the local admission below, on the reference store.
   */
  admitPrCheckRun(input: AdmitPrCheckRunInput & { idempotencyKey: string }): Promise<AdmittedRun | AdmissionRefused>;
  /**
   * ADR-007: In-workflow Hermes PR check planning (`planPrCheck` over API projection).
   * Selects Regression + Dynamic coverage (including bounded `e2e explore` goals or `plannerSkipped`).
   */
  selectPrCheckTests?(input: { check: PrCheckInput; target: PrTarget }): Promise<{
    tests: PrCheckTest[];
    dynamicSubjects?: DynamicSubject[];
    exploreGoals?: PrCheckExploreGoal[];
    plannerSkipped?: PrCheckPlannerSkipped;
  }>;
  /**
   * ADR-007: Compiles an `e2e explore` issue finding into a saved repro Test for clean-session replay.
   */
  confirmExploreFinding?(input: {
    check: PrCheckInput;
    target: PrTarget;
    goal: PrCheckExploreGoal;
    finding: ExploreFindingRecord;
  }): Promise<PrCheckTest | null>;
  /**
   * Child workflow activities for PrCheckSelectionWorkflow on CONTROL_QUEUE.
   */
  selectionActivities?: Partial<PrSelectionActivities>;
  /**
   * Trigger IntentScreengraphSynthesisWorkflow when a PR check finishes cleanly (`PR_CHECK_COMPLETED`).
   */
  onPrCheckCompleted?(input: IntentSynthesisTriggerInput): Promise<{ readonly dispatched: boolean } | void>;
}

/** The hosted admission's refusal: a code (TEST_NOT_FOUND, TEST_DISABLED, PLATFORM_UNSUPPORTED, TEST_REVISION_CHANGED, WALLET_EXHAUSTED, …) and no Run. */
export interface AdmissionRefused {
  refused: string;
  message?: string;
}

export interface PrCheckDeps {
  store: Store;
  evidence: EvidenceStore;
  now?: () => Date;
  ports?: Partial<PrCheckPorts>;
}

const SHA = /^[0-9a-f]{40}$/;

/** Port stub: the start input is the binding. Seat 2 replaces it with the signed event's resolver. */
export async function stubResolvePrTarget(input: PrCheckInput): Promise<PrTarget> {
  if (!SHA.test(input.headSha)) throw new Error('headSha must be a full 40-character commit SHA');
  const url = new URL(input.previewUrl);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('previewUrl must be http(s)');
  // No secret in workflow history: a preview URL carrying credentials or a bypass token is refused (fetch those at attempt time).
  if (url.username || url.password || [...url.searchParams.keys()].some((k) => /bypass|token|secret|signature/i.test(k))) throw new Error('previewUrl must carry no credentials or bypass token');
  return { repo: input.repo, prNumber: input.prNumber, headSha: input.headSha, previewUrl: url.href, resolvedBy: 'start-input (port stub)' };
}

/** Port stub: nothing is published, and the result says so. */
export async function stubPublishPrCheck(summary: PrCheckSummary): Promise<PublishedCheck> {
  return { published: false, checkRunId: null, detail: `publishPrCheck is a port stub: ${summary.phase ?? 'TERMINAL'} ${summary.conclusion ?? 'in progress'} for ${summary.repo}#${summary.prNumber} @ ${summary.headSha} was not sent to GitHub` };
}

/** The canonical Run ID for one Test on one verification attempt: a UUID derived from that key, so a retried admit finds the same Run. */
export function prCheckRunId(verificationId: string, testId: string, attempt: number): string {
  const hex = createHash('sha256').update(`qa-army/pr-check/${verificationId}/${testId}/${attempt}`).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-8${hex.slice(13, 16)}-${((Number.parseInt(hex.slice(16, 18), 16) & 0x3f) | 0x80).toString(16)}${hex.slice(18, 20)}-${hex.slice(20, 32)}`;
}

/**
 * What a plain-language run in this project starts from: verbatim from the reference's
 * routes/tests.ts plainLanguageStart (with its SETUP_ROLE and settingsApp), which the OSS package
 * doesn't carry: the project's agentInstructions as the agent's context, and the enabled steps of its
 * setup tests, oldest first. A setup test run on its own doesn't get itself prepended.
 */
const SETUP_ROLE = 'setup';
function settingsApp(settings: unknown): string | undefined {
  const app = (settings as { app?: unknown } | null | undefined)?.app;
  return typeof app === 'string' && app.trim() ? app.trim() : undefined;
}
async function plainLanguageStart(store: Store, teamId: string, project: ProjectRecord, exceptTestId?: string): Promise<Pick<RunJob, 'agentContext' | 'setup' | 'app'>> {
  const setup: TestStep[] = [];
  let app: string | undefined;
  let cursor: string | undefined;
  do {
    const page = await store.listTests(teamId, project.id, { limit: 100, cursor });
    for (const test of page.items) {
      if (!test.enabled || (test.settings as { role?: unknown } | null)?.role !== SETUP_ROLE) continue;
      app ??= settingsApp(test.settings);
      if (test.id === exceptTestId) continue;
      setup.push(...test.steps.filter((s) => !s.disabled));
    }
    cursor = page.nextCursor ?? undefined;
  } while (cursor);
  return { ...(project.agentInstructions ? { agentContext: project.agentInstructions } : {}), ...(setup.length ? { setup } : {}), ...(app ? { app } : {}) };
}

/** Verbatim from the reference's routes/tests.ts readVerify: the test's settings.verify entries, shape-checked. */
function readVerify(settings: unknown): VerifyEvidence[] {
  const value = (settings as { verify?: unknown } | null | undefined)?.verify;
  if (!Array.isArray(value)) return [];
  const out: VerifyEvidence[] = [];
  for (const entry of value as unknown[]) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) continue;
    const { position, dom, explore, logs } = entry as Record<string, unknown>;
    if (typeof position !== 'number' || !Number.isInteger(position) || position < 1) continue;
    const check = typeof logs === 'object' && logs !== null ? (logs as Record<string, unknown>) : undefined;
    const readLogs = check && typeof check.match === 'string' && (check.expect === 'present' || check.expect === 'absent');
    out.push({
      position,
      ...(typeof dom === 'boolean' ? { dom } : {}),
      ...(typeof explore === 'boolean' ? { explore } : {}),
      ...(readLogs ? { logs: { match: check.match as string, expect: check.expect as 'present' | 'absent' } } : {}),
    });
  }
  return out.sort((a, b) => a.position - b.position);
}

export function createPrCheckActivities(deps: PrCheckDeps) {
  const { store, evidence } = deps;
  const now = deps.now ?? (() => new Date());
  const resolve = deps.ports?.resolvePrTarget ?? stubResolvePrTarget;
  const publish = deps.ports?.publishPrCheck ?? stubPublishPrCheck;
  const admit = deps.ports?.admitPrCheckRun;

  const refuse = (code: string, message: string): AdmittedRun => ({ admitted: false, runId: null, error: { code, message, stage: 'plan', retryable: false } });

  return {
    async resolvePrTarget(input: PrCheckInput): Promise<PrTarget> {
      return resolve(input);
    },

    /**
     * Creates (or finds) the Test's canonical Run for this verification attempt, as the reference's
     * run route does (routes/tests.ts: the same RunRecord fields and the same RunJob), with the PR
     * preview as its target URL and source github_app. Refuses a Test that isn't this Project's, is
     * disabled, isn't a Web Test, or was changed since the plan pinned its revision.
     */
    async admitPrCheckRun(input: AdmitPrCheckRunInput): Promise<AdmittedRun> {
      if (admit) {
        const got = await admit({ ...input, idempotencyKey: prCheckAdmissionKey(input.check.verificationId, input.test.testId, input.check.attempt) });
        return 'refused' in got ? refuse(got.refused, got.message ?? got.refused) : got;
      }
      const { check, target, test: selected } = input;
      const project = await store.getProject(check.teamId, check.projectId);
      if (!project) return refuse('PROJECT_NOT_FOUND', `Project ${check.projectId} is not in this Workspace`);
      const test = await store.getTest(check.teamId, selected.testId);
      if (!test || test.projectId !== project.id) return refuse('TEST_NOT_FOUND', `Test ${selected.testId} is not in Project ${project.id}`);
      if (!test.enabled) return refuse('TEST_DISABLED', `Test ${test.id} is disabled`);
      if (test.platform !== 'web') return refuse('PLATFORM_UNSUPPORTED', `Test ${test.id} is a ${test.platform} test; the PR check runs web tests`);
      if (test.updatedAt !== selected.revision) return refuse('TEST_REVISION_CHANGED', `Test ${test.id} is at revision ${test.updatedAt}, not the planned ${selected.revision}`);

      const runId = prCheckRunId(check.verificationId, test.id, check.attempt);
      const executionMode = test.settings?.executionMode ?? 'fast';
      // chargeable: false marks a differential base Run; the local store has no wallet, so it is only recorded.
      const prCheck = { repo: target.repo, prNumber: target.prNumber, headSha: target.headSha, previewUrl: target.previewUrl, verificationId: check.verificationId, attempt: check.attempt, coverage: selected.coverage, testRevision: selected.revision, chargeable: input.chargeable !== false };
      const preview = project.environments.find((e) => e.kind === 'pr_preview');
      if (!(await store.getRun(check.teamId, runId))) {
        const run: RunRecord = {
          teamId: check.teamId,
          id: runId,
          type: 'test',
          status: 'queued',
          source: 'github_app',
          platform: 'web',
          deviceModel: null,
          projectId: project.id,
          testId: test.id,
          userName: null,
          executionMode,
          autoRetryCount: null,
          input: { steps: test.steps, testId: test.id, platform: 'web', testTitle: test.title, prCheck },
          output: null,
          testPlan: null,
          error: null,
          stepResults: null,
          durationMs: null,
          webhookUrl: null,
          webhookStatus: null,
          // The project's PR Preview environment, as the reference route records the run's environment; the preview URL itself is input.prCheck's.
          externalRef: preview ? { environment: preview.kind, environmentKind: preview.kind, environmentName: preview.name, projectEnvironmentId: preview.id } : null,
          createdAt: now().toISOString(),
          startedAt: null,
          completedAt: null,
        };
        await store.createRun(run);
      }
      const { app, ...plain } = await plainLanguageStart(store, check.teamId, project, test.id);
      const verify = readVerify(test.settings);
      const job: RunJob = {
        runId,
        teamId: check.teamId,
        projectId: project.id,
        testId: test.id,
        testTitle: test.title,
        steps: test.steps,
        platform: 'web',
        deviceModel: null,
        executionMode,
        targetUrl: target.previewUrl,
        ...(preview ? { projectEnvironmentId: preview.id } : {}),
        ...plain,
        ...(app ? { app } : {}),
        ...(verify.length ? { verify } : {}),
      };
      return { admitted: true, runId, childInput: { teamId: check.teamId, runId, job } };
    },

    /** The child's terminal Run record, read back as the check reports it. Never re-judges: the Run's own stamp decides. */
    async readPrCheckRun(input: { teamId: string; runId: string; testId: string; childEnded: 'completed' | 'failed' }): Promise<Partial<PrCheckItem>> {
      const run = await store.getRun(input.teamId, input.runId);
      if (!run) return { status: 'ERROR', reason: 'RUN_MISSING: the child left no Run record' };
      let status = statusOfRun(run);
      const terminal = run.status === 'completed' || run.status === 'failed' || run.status === 'cancelled';
      const output = run.output && 'result' in run.output ? run.output : null;
      let reason: string | null = run.error ? `${run.error.code ?? 'ERROR'}: ${run.error.message ?? ''}` : (output?.description ?? null);
      if (!terminal) {
        status = 'ERROR';
        reason = `RUN_NOT_TERMINAL: the child ended (${input.childEnded}) with its Run ${run.status}`;
      }

      // The saved Test's assertions as the Run judged them (steps.json), each with the frame its judge saw.
      const stored = readStoredSteps(await evidence.get(input.teamId, input.runId, STEPS_FILE).then((e) => (e ? new TextDecoder().decode(e.bytes) : null), () => null));
      const saved = ((run.input?.steps ?? []) as TestStep[]).filter((s) => s.type === 'assert' && !s.disabled);
      const rows = stored?.steps.filter((s) => s.type === 'ASSERT') ?? [];
      // Each assertion names its saved step (position in the Test revision's steps, as the Verified Fix job
      // keys it) and reads the row that says it is that step's: a row's title is redacted, so it may not be the
      // saved one. Steps kept before rows said so are matched by title, the k-th saved assertion with a title to
      // the k-th judged row with it, so two assertions with one title never share a verdict.
      const byStep = stored?.steps.some((s) => s.testStep !== undefined) ?? false;
      const allSteps = (run.input?.steps ?? []) as TestStep[];
      const seen = new Map<string, number>();
      const assertions: AssertionResult[] = saved.map((step) => {
        const title = step.title ?? '';
        const position = allSteps.indexOf(step);
        const nth = seen.get(title) ?? 0;
        seen.set(title, nth + 1);
        const row = byStep ? rows.find((r) => r.testStep === position) : rows.filter((r) => r.title === step.title)[nth];
        const judged = row?.status === 'PASSED' || row?.status === 'FAILED';
        return { title, status: row?.status ?? 'NOT_RUN', evaluated: judged, judgedFrame: row?.screenshot ?? row?.failureScreenshot ?? null, stepId: `position:${position}`, position };
      });
      // An unevaluated required assertion is never green.
      if ((status === 'PASSED' || status === 'FLAKY' || status === 'MOCKED') && assertions.some((a) => !a.evaluated)) {
        status = 'ERROR';
        reason = `ASSERTION_UNEVALUATED: ${assertions.filter((a) => !a.evaluated).map((a) => a.title).join('; ')}`;
      } else if (terminal) {
        // A run that failed once says how its rerun ended, so a FLAKY item names its first failure.
        const facts = asStatusStamp((run as { statusStamp?: unknown }).statusStamp)?.facts;
        if (facts?.confirmation && status !== 'ERROR') reason = statusReason(status, facts, reason);
      }

      const items = await evidence.list(input.teamId, input.runId);
      const video = items.find((i) => i.name === VIDEO_FILE) ?? null;
      const original = items.find((i) => i.name === ORIGINAL_RECORDING) ?? null;
      return {
        status,
        verdict: output?.result ?? null,
        reason,
        assertions,
        replay: { video: video?.name ?? null, original: original?.name ?? null, sha256: video?.sha256 ?? null },
        engine: await engineReceipt(evidence, run),
      };
    },

    async publishPrCheck(summary: PrCheckSummary): Promise<PublishedCheck> {
      return publish(summary);
    },

    async selectPrCheckTests(input: { check: PrCheckInput; target: PrTarget }): Promise<{
      tests: PrCheckTest[];
      dynamicSubjects?: DynamicSubject[];
      exploreGoals?: PrCheckExploreGoal[];
      plannerSkipped?: PrCheckPlannerSkipped;
    }> {
      if (deps.ports?.selectPrCheckTests) {
        return await deps.ports.selectPrCheckTests(input);
      }
      return {
        tests: input.check.tests,
        ...(input.check.dynamicSubjects !== undefined ? { dynamicSubjects: input.check.dynamicSubjects } : {}),
        ...(input.check.exploreGoals !== undefined ? { exploreGoals: input.check.exploreGoals } : {}),
      };
    },

    async confirmExploreFinding(input: {
      check: PrCheckInput;
      target: PrTarget;
      goal: PrCheckExploreGoal;
      finding: ExploreFindingRecord;
    }): Promise<PrCheckTest | null> {
      if (deps.ports?.confirmExploreFinding) {
        return await deps.ports.confirmExploreFinding(input);
      }
      const project = await store.getProject(input.check.teamId, input.check.projectId);
      if (!project) return null;
      const steps: TestStep[] = [
        ...(input.goal.startRoute ? [{ type: 'act' as const, title: `Open ${input.goal.startRoute}` }] : []),
        ...input.finding.reproduction
          .map((s) => s.trim())
          .filter(Boolean)
          .map((title) => ({ type: 'act' as const, title })),
        {
          type: 'assert' as const,
          title: `${input.finding.expected.trim()} (observed failure: ${input.finding.actual.trim()})`.slice(0, 240),
        },
      ];
      if (steps.length < 2) {
        steps.unshift({ type: 'act', title: input.goal.goal.slice(0, 200) });
      }
      const ts = now().toISOString();
      const testId = `repro_${createHash('sha256').update(`${input.check.verificationId}:${input.goal.id}:${input.finding.id}:${input.check.attempt}`).digest('hex').slice(0, 26)}`;
      const existing = await store.getTest(input.check.teamId, testId);
      if (existing) {
        return { testId: existing.id, revision: existing.updatedAt, coverage: 'dynamic' };
      }
      await store.createTest({
        teamId: input.check.teamId,
        id: testId,
        title: `Repro: ${input.finding.title}`.slice(0, 120),
        enabled: true,
        platform: 'web',
        settings: {},
        steps,
        projectId: project.id,
        projectUrl: input.target.previewUrl,
        projectName: project.name,
        createdAt: ts,
        updatedAt: ts,
      });
      return { testId, revision: ts, coverage: 'dynamic' };
    },

    async onPrCheckCompleted(input: IntentSynthesisTriggerInput): Promise<{ readonly dispatched: boolean }> {
      if (!deps.ports?.onPrCheckCompleted) {
        return { dispatched: false };
      }
      const res = await deps.ports.onPrCheckCompleted(input);
      return { dispatched: Boolean(res && typeof res === 'object' && 'dispatched' in res && res.dispatched) };
    },
  };
}

/** The engine that ran, from the Run's kept e2e report (report.json) and its stamped facts. */
async function engineReceipt(evidence: EvidenceStore, run: RunRecord): Promise<EngineReceipt> {
  const facts = asEvidenceFacts((run as { evidenceFacts?: unknown }).evidenceFacts);
  const device = (run.input as { device?: { provider?: string; name?: string } } | null)?.device;
  const kept = await evidence.get(run.teamId, run.id, 'report.json').catch(() => null);
  let report: { run?: { runner?: { name: string; version: string }; targets?: { id: string; engine?: { name: string; version: string } }[]; results?: { kind?: string; attempts?: { environment?: { browser?: string }; steps?: { metrics?: { modelCalls?: number }; model?: { provider?: string; model?: string } }[] }[] }[] } } = {};
  try {
    report = kept ? JSON.parse(new TextDecoder().decode(kept.bytes)) : {};
  } catch {
    report = {};
  }
  const targetDef = report.run?.targets?.[0];
  const attempt = report.run?.results?.find((r) => r.kind === 'test')?.attempts?.at(-1);
  const browser = attempt?.environment?.browser ?? null;
  const steps = attempt?.steps ?? [];
  const models = [...new Set(steps.flatMap((s) => (s.model?.model ? [`${s.model.provider ?? 'unknown'}/${s.model.model}`] : [])))];
  return {
    runner: report.run?.runner ?? null,
    engine: targetDef?.engine ? { name: targetDef.engine.name, version: targetDef.engine.version } : null,
    target: targetDef?.id ?? null,
    browser,
    provider: device ? `${device.provider ?? ''}${device.name ? ` · ${device.name}` : ''}` : null,
    modelCalls: facts?.modelCalls ?? null,
    reportModelCalls: attempt ? steps.reduce((n, s) => n + (s.metrics?.modelCalls ?? 0), 0) : null,
    models,
  };
}

export type PrCheckActivities = ReturnType<typeof createPrCheckActivities>;

export function createPrCheckSelectionActivities(deps: PrCheckDeps): PrSelectionActivities {
  const { store } = deps;
  const ports = deps.ports?.selectionActivities;
  const legacySelect = deps.ports?.selectPrCheckTests;

  return {
    async loadPrSelectionCandidates(input: PrCheckSelectionInput): Promise<PrSelectionCandidates> {
      if (ports?.loadPrSelectionCandidates) {
        return ports.loadPrSelectionCandidates(input);
      }
      const listed = await store.listTests(input.check.teamId, input.check.projectId, { limit: 100 });
      const heldIds = new Set(input.check.tests.filter((t) => t.coverage === 'regression').map((t) => t.testId));
      const savedTests: PrSelectionCandidateTest[] = listed.items
        .filter((t) => t.enabled && t.platform === 'web')
        .map((t, index) => ({
          testId: t.id,
          revision: t.updatedAt,
          name: t.title,
          priority: 'P1' as const,
          rank: index + 1,
          routes: [],
          boundFiles: [],
          alreadyHeld: heldIds.has(t.id),
        }));
      return {
        verificationId: input.check.verificationId,
        projectId: input.check.projectId,
        headSha: input.target.headSha,
        ...(input.check.baseSha ? { baseSha: input.check.baseSha } : {}),
        preselectedRegression: input.check.tests.filter((t) => t.coverage === 'regression'),
        prDiffRef: input.prDiffRef
          ? { ...input.prDiffRef, changedPaths: [], changeSurface: 'UNCERTAIN' }
          : { filesChangedCount: 0, contextHash: input.target.headSha, changedPaths: [], changeSurface: 'UNCERTAIN' },
        savedTests,
        catalogJourneys: [],
        impactedRoutes: [],
        handoffMappings: [],
        effectiveConfig: {
          requestedRegressionCount: Number.isFinite(input.requestedRegressionCount)
            ? Math.max(0, Math.min(50, Math.floor(input.requestedRegressionCount)))
            : 5,
          dynamicEnabled: input.dynamicEnabled,
          maxDynamicTests: Number.isFinite(input.maxDynamicTests)
            ? Math.max(0, Math.min(10, Math.floor(input.maxDynamicTests)))
            : 10,
          autoSelectFromDiff: input.autoSelectFromDiff,
        },
      };
    },

    async selectIntelligentRegressionTests(input: {
      readonly selection: PrCheckSelectionInput;
      readonly candidates: PrSelectionCandidates;
    }): Promise<PrSelectionRegressionPlan> {
      if (ports?.selectIntelligentRegressionTests) {
        return ports.selectIntelligentRegressionTests(input);
      }
      const scored = scoreRegressionCandidatesDeterministically({
        savedTests: input.candidates.savedTests,
        changedPaths: input.candidates.prDiffRef.changedPaths,
        impactedRoutes: input.candidates.impactedRoutes,
        requestedRegressionCount: input.candidates.effectiveConfig.requestedRegressionCount,
      });
      return {
        selectedRegression: scored.selected,
        selectedJourneyIds: [],
        mode: 'deterministic-fallback',
        rationale: scored.rationale,
      };
    },

    async authorDynamicPrTests(input: {
      readonly selection: PrCheckSelectionInput;
      readonly candidates: PrSelectionCandidates;
      readonly selectedRegression: readonly PrCheckTest[];
    }): Promise<PrSelectionDynamicPlan> {
      if (ports?.authorDynamicPrTests) {
        return ports.authorDynamicPrTests(input);
      }
      if (!input.candidates.effectiveConfig.dynamicEnabled || input.candidates.effectiveConfig.maxDynamicTests <= 0) {
        return { dynamicTests: [] };
      }
      if (legacySelect) {
        const legacy = await legacySelect({
          check: { ...input.selection.check, tests: [...input.selectedRegression] },
          target: input.selection.target,
        });
        return {
          dynamicTests: legacy.tests.filter((t) => t.coverage === 'dynamic').slice(0, input.candidates.effectiveConfig.maxDynamicTests),
          ...(legacy.dynamicSubjects ? { dynamicSubjects: legacy.dynamicSubjects } : {}),
          ...(legacy.exploreGoals ? { exploreGoals: legacy.exploreGoals } : {}),
          ...(legacy.plannerSkipped ? { plannerSkipped: legacy.plannerSkipped } : {}),
        };
      }
      return {
        dynamicTests: input.selection.check.tests
          .filter((t) => t.coverage === 'dynamic')
          .slice(0, input.candidates.effectiveConfig.maxDynamicTests),
        ...(input.selection.check.dynamicSubjects ? { dynamicSubjects: input.selection.check.dynamicSubjects } : {}),
        ...(input.selection.check.exploreGoals ? { exploreGoals: input.selection.check.exploreGoals } : {}),
      };
    },

    async persistPrSelectionPlan(input: {
      readonly selection: PrCheckSelectionInput;
      readonly candidates: PrSelectionCandidates;
      readonly regressionPlan: PrSelectionRegressionPlan;
      readonly dynamicPlan: PrSelectionDynamicPlan;
    }): Promise<PrCheckSelectionResult> {
      if (ports?.persistPrSelectionPlan) {
        return ports.persistPrSelectionPlan(input);
      }
      const seen = new Set<string>();
      const tests: PrCheckTest[] = [];
      for (const item of [...input.regressionPlan.selectedRegression, ...input.dynamicPlan.dynamicTests]) {
        if (seen.has(item.testId)) continue;
        seen.add(item.testId);
        tests.push(item);
      }
      return {
        tests,
        ...(input.dynamicPlan.dynamicSubjects ? { dynamicSubjects: input.dynamicPlan.dynamicSubjects } : {}),
        ...(input.dynamicPlan.exploreGoals ? { exploreGoals: input.dynamicPlan.exploreGoals } : {}),
        ...(input.dynamicPlan.plannerSkipped ? { plannerSkipped: input.dynamicPlan.plannerSkipped } : {}),
        selectionMode: input.regressionPlan.mode,
        selectedJourneyIds: input.regressionPlan.selectedJourneyIds,
        rationale: input.regressionPlan.rationale,
      };
    },
  };
}
