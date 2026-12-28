// What a customer's first Project does by itself after its exploration: a few journeys are written down as Tests, run
// in parallel, and judged. The workflow only keeps this going. What is started, read, judged and saved is the business
// of the activities, so that plan limits and metering stay where every other Run has them.
import type { DiscoveryExecutionResult, ExploreReconSeed } from './discovery-run.ts';
import type { ExploreBlocked } from './work-lifecycle.ts';
import type { FastProbeOutput, OnboardingProjectWorkflowInput, StarterSuiteCommitResult } from './onboarding-project.ts';

/** One thing a visitor comes to the site to do. */
export interface FirstRunJourney {
  readonly name: string;
  /** What the visitor wants. */
  readonly goal: string;
  /** What the site shows when that worked. */
  readonly expected: string;
  readonly startRoute: string;
  /** Three to six milestones, in plain words. */
  readonly steps: readonly string[];
  /** It cannot be done without an account. */
  readonly needsSignIn?: boolean;
}

/** Where the first Runs stand. Only the activities read `data`. */
export interface FirstRunState {
  readonly done: boolean;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface FirstRunActivities {
  /** Waits for what the first probe did not wait for: the site's own map. Null when there is no more to come. */
  finishRecon(input: { readonly request: OnboardingProjectWorkflowInput; readonly probe: FastProbeOutput }): Promise<ExploreReconSeed | null>;
  /** Two to four journeys worth checking first. None when no model answered: the explored paths are used then. */
  planFirstRunJourneys(input: {
    readonly request: OnboardingProjectWorkflowInput;
    readonly probe: FastProbeOutput;
    readonly exploreResult: DiscoveryExecutionResult;
  }): Promise<{ readonly journeys: readonly FirstRunJourney[] }>;
  /** Starts the Runs that the plan allows. */
  startFirstRun(input: {
    readonly request: OnboardingProjectWorkflowInput;
    readonly probe: FastProbeOutput;
    readonly suite: StarterSuiteCommitResult;
    readonly signInRoute?: string;
    /** Why the site could not be explored. */
    readonly blocked?: ExploreBlocked;
  }): Promise<FirstRunState>;
  /** Reads the Runs, judges the finished ones, starts what waited for a place, and saves the assessment so far. `last`: say what is known now and end. */
  advanceFirstRun(input: { readonly request: OnboardingProjectWorkflowInput; readonly state: FirstRunState; readonly last: boolean }): Promise<FirstRunState>;
}

/** A worker without first Runs only explores. */
export const noFirstRun: FirstRunActivities = {
  finishRecon: async () => null,
  planFirstRunJourneys: async () => ({ journeys: [] }),
  startFirstRun: async () => ({ done: true, data: {} }),
  advanceFirstRun: async ({ state }) => ({ ...state, done: true }),
};
