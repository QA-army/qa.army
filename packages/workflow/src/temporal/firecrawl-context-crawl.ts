// FirecrawlContextCrawlWorkflow: asynchronous, background deep site-context crawl on qa-army-control.
// Runs outside foreground Onboarding, + Add test, and PR Check paths (0ms foreground latency).
// Workflow sandbox rules: no Node built-ins, no I/O, no clocks; activities are imported as types only.
import { ActivityFailure, isCancellation, ParentClosePolicy, patched, proxyActivities, startChild, WorkflowIdReusePolicy } from '@temporalio/workflow';
import {
  INTENT_SYNTHESIS_WORKFLOW_TYPE,
  intentSynthesisWorkflowId,
  type IntentSynthesisTriggerInput,
} from './intent-synthesis.ts';
import { CONTROL_QUEUE } from './shared.ts';

export const FIRECRAWL_CONTEXT_CRAWL_WORKFLOW_TYPE = 'FirecrawlContextCrawlWorkflow';

export type SiteContextCrawlTrigger = 'ONBOARDING' | 'PROJECT_CREATE' | 'DOCS_UPDATE' | 'REFRESH';

export interface FirecrawlContextCrawlInput {
  readonly workspaceId: string;
  readonly projectId: string;
  readonly targetUrl: string;
  readonly docsUrl?: string | null;
  readonly planTier?: string;
  readonly actorUserId?: string | null;
  readonly trigger?: SiteContextCrawlTrigger;
}

export interface FirecrawlScrapedPageSummary {
  readonly url: string;
  readonly path: string;
  readonly sourceKind: 'TARGET' | 'DOCS';
  readonly title: string | null;
  readonly description: string | null;
  readonly contentSha256: string;
  readonly fencedMarkdown: string;
  readonly byteLength: number;
  readonly changed: boolean;
}

export interface MapAndScrapePublicPagesResult {
  readonly safeTargetUrl: string;
  readonly safeDocsUrl: string | null;
  readonly planTier: string;
  readonly pageCap: number;
  readonly totalPages: number;
  readonly changedPageCount: number;
  readonly existingSnapshotPresent: boolean;
  readonly existingDigestSha256?: string | null;
  readonly authWallDetected: boolean;
  readonly pages: readonly FirecrawlScrapedPageSummary[];
  readonly discoveredRoutes: readonly string[];
  readonly unavailableReason?: string;
}

export interface SiteContextRouteSummary {
  readonly route: string;
  readonly title: string;
  readonly purpose: string;
}

export interface ExtractedSiteContextPack {
  readonly productSummary: string;
  readonly entities: readonly string[];
  readonly businessRules: readonly string[];
  readonly authWallDetected: boolean;
  readonly keyRoutes: readonly SiteContextRouteSummary[];
  readonly digestMarkdown: string;
  readonly digestSha256: string;
  readonly usedLlm: boolean;
}

export interface PersistSiteContextSnapshotInput {
  readonly request: FirecrawlContextCrawlInput;
  readonly scrape: MapAndScrapePublicPagesResult;
  readonly pack: ExtractedSiteContextPack | null;
}

export interface PersistSiteContextSnapshotResult {
  readonly snapshotId: string | null;
  readonly persistedPages: number;
  readonly digestSha256: string | null;
  readonly skippedUnchanged: boolean;
}

export interface EmitGovernedContextProposalsInput {
  readonly request: FirecrawlContextCrawlInput;
  readonly scrape: MapAndScrapePublicPagesResult;
  readonly pack: ExtractedSiteContextPack | null;
  readonly snapshotId: string | null;
}

export interface EmitGovernedContextProposalsResult {
  readonly proposedMemoryCount: number;
  readonly frontierHintCount: number;
}

export interface FirecrawlContextCrawlResult {
  readonly status: 'COMPLETED' | 'SKIPPED_UNCHANGED' | 'DEGRADED';
  readonly pagesScraped: number;
  readonly changedPageCount: number;
  readonly llmCalls: number;
  readonly snapshotId: string | null;
  readonly proposedMemoryCount: number;
  readonly frontierHintCount: number;
  readonly reason?: string;
}

export interface FirecrawlContextCrawlActivities {
  mapAndScrapePublicPages(input: FirecrawlContextCrawlInput): Promise<MapAndScrapePublicPagesResult>;
  extractSiteContextPack(input: {
    readonly request: FirecrawlContextCrawlInput;
    readonly scrape: MapAndScrapePublicPagesResult;
  }): Promise<ExtractedSiteContextPack>;
  persistSiteContextSnapshot(input: PersistSiteContextSnapshotInput): Promise<PersistSiteContextSnapshotResult>;
  emitGovernedContextProposals(input: EmitGovernedContextProposalsInput): Promise<EmitGovernedContextProposalsResult>;
}

const siteContextActs = proxyActivities<FirecrawlContextCrawlActivities>({
  taskQueue: CONTROL_QUEUE,
  startToCloseTimeout: '2 minutes',
  retry: {
    maximumAttempts: 2,
    initialInterval: '2 seconds',
    maximumInterval: '15 seconds',
  },
});

function errorMessage(error: unknown, fallback: string): string {
  const cause = error instanceof ActivityFailure ? error.cause : error;
  if (cause instanceof Error && cause.message) {
    return cause.message.slice(0, 200);
  }
  return error instanceof Error && error.message ? error.message.slice(0, 200) : fallback;
}

export async function FirecrawlContextCrawlWorkflow(
  input: FirecrawlContextCrawlInput,
): Promise<FirecrawlContextCrawlResult> {
  let scrape: MapAndScrapePublicPagesResult;
  try {
    scrape = await siteContextActs.mapAndScrapePublicPages(input);
  } catch (error) {
    if (isCancellation(error)) throw error;
    return {
      status: 'DEGRADED',
      pagesScraped: 0,
      changedPageCount: 0,
      llmCalls: 0,
      snapshotId: null,
      proposedMemoryCount: 0,
      frontierHintCount: 0,
      reason: errorMessage(error, 'Public site map/scrape failed'),
    };
  }

  if (scrape.unavailableReason && scrape.pages.length === 0) {
    return {
      status: 'DEGRADED',
      pagesScraped: 0,
      changedPageCount: 0,
      llmCalls: 0,
      snapshotId: null,
      proposedMemoryCount: 0,
      frontierHintCount: 0,
      reason: scrape.unavailableReason,
    };
  }

  // Content-hash dedupe invariant: unchanged pages skip LLM extraction completely (0 Bedrock calls).
  if (scrape.changedPageCount === 0 && scrape.existingSnapshotPresent) {
    let persisted: PersistSiteContextSnapshotResult | null = null;
    try {
      persisted = await siteContextActs.persistSiteContextSnapshot({
        request: input,
        scrape,
        pack: null,
      });
    } catch (error) {
      if (isCancellation(error)) throw error;
      return {
        status: 'DEGRADED',
        pagesScraped: scrape.totalPages,
        changedPageCount: 0,
        llmCalls: 0,
        snapshotId: null,
        proposedMemoryCount: 0,
        frontierHintCount: 0,
        reason: errorMessage(error, 'Unchanged snapshot refresh failed'),
      };
    }

    return {
      status: 'SKIPPED_UNCHANGED',
      pagesScraped: scrape.totalPages,
      changedPageCount: 0,
      llmCalls: 0,
      snapshotId: persisted?.snapshotId ?? null,
      proposedMemoryCount: 0,
      frontierHintCount: 0,
    };
  }

  let pack: ExtractedSiteContextPack | null = null;
  let degradedReason: string | undefined = scrape.unavailableReason;
  try {
    pack = await siteContextActs.extractSiteContextPack({ request: input, scrape });
  } catch (error) {
    if (isCancellation(error)) throw error;
    degradedReason = errorMessage(error, 'Site context extraction failed');
  }

  let persisted: PersistSiteContextSnapshotResult | null = null;
  try {
    persisted = await siteContextActs.persistSiteContextSnapshot({
      request: input,
      scrape,
      pack,
    });
  } catch (error) {
    if (isCancellation(error)) throw error;
    degradedReason ??= errorMessage(error, 'Site context snapshot persistence failed');
  }

  let proposals: EmitGovernedContextProposalsResult | null = null;
  if (pack !== null) {
    try {
      proposals = await siteContextActs.emitGovernedContextProposals({
        request: input,
        scrape,
        pack,
        snapshotId: persisted?.snapshotId ?? null,
      });
    } catch (error) {
      if (isCancellation(error)) throw error;
      degradedReason ??= errorMessage(error, 'Site context proposal emission failed');
    }
  }

  const llmCalls = pack?.usedLlm ? 1 : 0;
  if (persisted?.snapshotId && patched('intent-synthesis-trigger-v1')) {
    const synthInput: IntentSynthesisTriggerInput = {
      workspaceId: input.workspaceId,
      projectId: input.projectId,
      trigger: 'SITE_CONTEXT_UPDATED',
      sourceRef: {
        snapshotId: persisted.snapshotId,
        pagesScraped: scrape.totalPages,
        changedPageCount: scrape.changedPageCount,
      },
    };
    try {
      await startChild(INTENT_SYNTHESIS_WORKFLOW_TYPE, {
        workflowId: intentSynthesisWorkflowId(input.projectId),
        taskQueue: CONTROL_QUEUE,
        args: [synthInput],
        parentClosePolicy: ParentClosePolicy.ABANDON,
        workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
      });
    } catch (error) {
      if (isCancellation(error)) throw error;
      // Fail open: background synthesis must never degrade Firecrawl crawl status.
    }
  }
  return {
    status: degradedReason || pack === null ? 'DEGRADED' : 'COMPLETED',
    pagesScraped: scrape.totalPages,
    changedPageCount: scrape.changedPageCount,
    llmCalls,
    snapshotId: persisted?.snapshotId ?? null,
    proposedMemoryCount: proposals?.proposedMemoryCount ?? 0,
    frontierHintCount: proposals?.frontierHintCount ?? 0,
    ...(degradedReason ? { reason: degradedReason } : {}),
  };
}
