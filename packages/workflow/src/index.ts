// Public package entry for @qa-army/workflow (used by apps/worker and QA-army/platform Bridge).
export * from '@qa-army-platform/contracts/posthog';
export * from './temporal/shared.ts';
export * from './temporal/activities.ts';
export * from './temporal/workflows.ts';
export type * from './temporal/group-batch.ts';
export type * from './temporal/discovery-run.ts';
export type * from './temporal/test-generation.ts';
export type * from './temporal/onboarding-project.ts';
export { FIRECRAWL_CONTEXT_CRAWL_WORKFLOW_TYPE } from './temporal/firecrawl-context-crawl.ts';
export type * from './temporal/firecrawl-context-crawl.ts';
export type * from './temporal/bug-hunt.ts';
export type * from './temporal/scout-coordinator.ts';
export * from './runs/engine.ts';
export * from './runs/lifecycle.ts';
export * from './runs/evidence.ts';
export * from './runs/manifest.ts';
export {
  liveScreens,
  placeRun,
  placementsOf,
  makeAppMapPlacement,
  mergeScreens,
  splitScreen,
  renameScreen,
  appMapWords,
} from './runs/app-map.ts';
export type { AppMapOutcome, PlacementDecision } from './runs/app-map.ts';
export {
  pathOf,
  frontierOf,
  sightingsOf,
  coverageOf,
  diffOf,
} from './appmap/queries.ts';
export type {
  PathStep,
  PathAnswer,
  FrontierWhy,
  FrontierScreen,
  BuildField,
  Sighting,
  ScreenRef,
  MoveRef,
  Coverage as AppMapCoverage,
  BuildDiff as AppMapBuildDiff,
} from './appmap/queries.ts';
export {
  STATUS_RULES,
  STATUSES,
  STATUS_LABEL,
  UNKNOWN_EVIDENCE,
  DEFAULT_GATE_POLICY,
  asConfirmation,
  asEvidenceFacts,
  asStatusStamp,
  statusOf,
  lifecycleOf,
  verdictOf,
  stampRun,
  statusOfRun,
  aggregateStatus,
  passesReleaseGate,
  statusReason,
  parseGatePolicy,
  checkConclusion,
  commitStatusState,
} from './status/run-status.ts';
export type {
  RunStatus,
  Verdict as RunStatusVerdict,
  Lifecycle,
  Confirmation,
  RerunResult,
  MockedFacts,
  EvidenceFacts,
  RunFacts,
  StatusStamp,
  GatePolicy,
  GatePolicyInput,
} from './status/run-status.ts';
export type * from './store/store.ts';

/** Canonical Temporal task queues per architecture research (e2e default, Midscene specialist, Hermes macOS/desktop). */
export const ADAPTER_TASK_QUEUES = {
  e2e: {
    web: 'tq-e2e-web',
    mobile: 'tq-e2e-mobile',
    desktop: 'tq-e2e-desktop',
  },
  midscene: {
    web: 'tq-midscene-web',
    desktop: 'tq-midscene-desktop',
    bridge: 'tq-midscene-bridge',
  },
  hermes: {
    desktop: 'tq-hermes-desktop',
    macos: 'tq-hermes-macos',
  },
} as const;

export function taskQueueForAdapter(adapterName: string, target = 'web'): string {
  if (adapterName === 'midscene') return `tq-midscene-${target}`;
  if (adapterName === 'e2e') return `tq-e2e-${target}`;
  if (adapterName === 'hermes') return `tq-hermes-${target}`;
  return `tq-${adapterName}-${target}`;
}

// The PR check parent (prCheckWorkflow, exported with testRunWorkflow above), its activities and ports.
export * from './temporal/pr-check-activities.ts';
export * from './temporal/pr-check-selection.ts';
export type * from './temporal/pr-check.ts';
export {
  STEP_COMBINATION_WORKFLOW_TYPE,
  analyzeStepOverlapDeterministic,
  synthesizeCombinedStepsDeterministic,
  createLocalStepCombinationActivities,
} from './temporal/step-combination.ts';
export type * from './temporal/step-combination.ts';
export {
  INTENT_SYNTHESIS_WORKFLOW_TYPE,
  INTENT_SYNTHESIS_SIGNAL_NAME,
  intentSynthesisWorkflowId,
  deterministicIntentSynthesisFallback,
} from './temporal/intent-synthesis.ts';
export type * from './temporal/intent-synthesis.ts';
export { resolveEffectiveCapturePolicy } from './runs/e2e/device-engine.ts';
export {
  computeSkippedPrefixHash,
  plainLanguagePlan,
  isPlainLanguage,
  type PlainLanguagePlan,
  type PlainStep,
  type PlainStepType,
} from './runs/plain-language.ts';
export type { PrCheckFixLink, VerifiedFixOptIn } from './temporal/verified-fix-trigger.ts';
export { PR_CHECK_WORKFLOW_TYPE, PR_CHECK_MAX_TESTS, PR_CHECK_CONTRACT_PATCH, DYNAMIC_DIFFERENTIAL_PATCH, VERIFIED_FIX_PATCH, SUPERSESSION_PATCH, prSupersededSignal, prCheckWorkflowId, childWorkflowId, prCheckAdmissionKey, prEventSignal } from './temporal/pr-check.ts';
export { baseVerificationId, validateDynamic } from './temporal/dynamic-validation.ts';
export type * from './temporal/dynamic-validation.ts';
export {
  SIM_LEDGER_SCHEMA,
  FileSimLedger,
  assertionPredictionKey,
  createSimLedger,
  failureFingerprint,
  mergeProblems,
  reconcileAttemptOutcome,
  recordProposedAttempt,
  resolveProblemId,
  scrubSimText,
  selectSimContext,
} from './fix/sim-ledger.ts';
export type {
  ReconcileAttemptOutcomeInput,
  RecordProposedAttemptInput,
  SimAttempt,
  SimAttemptOutcome,
  SimAttemptProvenance,
  SimCarriedFrom,
  SimContextAttempt,
  SimContextEntry,
  SimContextFilter,
  SimLedgerDocument,
  SimLedgerScope,
  SimProblemEntry,
} from './fix/sim-ledger.ts';
export {
  LIVE_SUBSTEP_PREFIX,
  LIVE_ACTIVITY_LABELS,
  createExploreActivities,
  exploreFindingToBugPacket,
  formatExploreGoalWithRecon,
  normalizeBugEvidencePacket,
  parseBugCandidatesJson,
  parseExploreReport,
  parseFullExploreReport,
  parseLiveSubstepLine,
  resolveExploreStartUrl,
  toDiscoveryResult,
} from './runs/e2e/explore-engine.ts';
export {
  AI_TRACE_FILE,
  BUG_CANDIDATES_FILE,
  SCREENS_FILE,
  STEP_TELEMETRY_FILE,
  VIDEO_FILE,
  keepAttemptFiles,
  keepE2eEvidence,
} from './runs/e2e/evidence.ts';
export type {
  ExploreEngineDeps,
  ExploreGoalContext,
  ExploreSubstepEvent,
  ExploreSubstepPayload,
  LiveActivityPhase,
} from './runs/e2e/explore-engine.ts';
export { compileExploreTests } from './runs/e2e/compile-explore-tests.ts';
export type { CompileExploreTestsInput } from './runs/e2e/compile-explore-tests.ts';
export type {
  FarmDevice,
  FarmSession,
  FarmSessionLiveView,
  LiveViewProvider,
} from './devices/farm.ts';
export type {
  PreviewHeaderResolver,
  PreviewHeadersResult,
} from './devices/local-chromium/farm.ts';
export {
  HybridBrowserFarm,
  resolveLocalBrowserSlots,
  resolveOdrPoolsFromEnv,
  resolveOdrRemoteBrowserSlots,
} from './devices/hybrid-browser/farm.ts';
export {
  resolveMaxConcurrentRunActivities,
  resolveStepLevelExecutionEnabled,
  resolveStickyWorkerId,
  type StepLevelExecutionConfig,
} from './pr-check-worker-factory.ts';
export type {
  HybridBrowserFarmOptions,
  HybridBrowserFarmStats,
} from './devices/hybrid-browser/farm.ts';
export {
  createFileE2eCachePort,
  E2eDeviceEngine,
} from './runs/e2e/device-engine.ts';
export type {
  E2eCacheBundle,
  E2eCachePort,
} from './runs/e2e/device-engine.ts';
export {
  SUBSTEP_TAG,
  formatScreenDiff,
  substepsOf,
  toSubstepPayload,
} from './runs/e2e/substeps.ts';
export {
  MidsceneDeviceEngine,
  MidsceneStepRunner,
  attachMidsceneCdpPage,
  resolveMidsceneModelConfig,
} from './runs/midscene/engine.ts';
export type {
  AttachedMidsceneCdpPage,
  MidsceneAgentLike,
  MidsceneDeviceEngineOptions,
  MidsceneStepRunnerOptions,
} from './runs/midscene/engine.ts';
export {
  E2eStepRunner,
  classifyE2eStepFailure,
  liveSubstepToRunEventV2,
} from './runs/e2e/step-runner.ts';
export type {
  ClassifiedE2eStepOutcome,
  E2eStepRunnerOptions,
} from './runs/e2e/step-runner.ts';
export {
  LocalChromiumSessionManager,
} from './devices/local-chromium/session-manager.ts';
export type {
  FinalizeSessionOptions,
  LocalChromiumSessionManagerOptions,
  OpenLocalChromiumSessionInput,
} from './devices/local-chromium/session-manager.ts';
export {
  MacosDesktopFarm,
  type MacosDesktopFarmOptions,
} from './devices/macos/farm.ts';
export {
  MacosHermesEngine,
  type MacosHermesEngineOptions,
} from './runner/macos/engine.ts';
