// SPDX-License-Identifier: MIT
// Unit & Temporal workflow tests for FirecrawlContextCrawlWorkflow on CONTROL_QUEUE.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { ApplicationFailure } from '@temporalio/activity';
import { Connection, WorkflowClient } from '@temporalio/client';
import { bundleWorkflowCode } from '@temporalio/worker';
import {
  CONTROL_QUEUE,
  FIRECRAWL_CONTEXT_CRAWL_WORKFLOW_TYPE,
  LocalEvidenceStore,
} from '../src/index.ts';
import { createPrCheckWorker } from '../src/pr-check-worker-factory.ts';
import { SqliteStore } from '../src/store/sqlite.ts';

const here = dirname(fileURLToPath(import.meta.url));
const workflowRoot = join(here, '..');

async function freePort(): Promise<number> {
  return await new Promise((resolve, reject) => {
    const srv = createServer();
    srv.listen(0, '127.0.0.1', () => {
      const addr = srv.address();
      if (!addr || typeof addr === 'string') {
        srv.close(() => reject(new Error('Failed to bind ephemeral port')));
        return;
      }
      srv.close(() => resolve(addr.port));
    });
    srv.on('error', reject);
  });
}

test('Temporal workflow bundle compiles FirecrawlContextCrawlWorkflow without sandbox violations', async () => {
  const bundle = await bundleWorkflowCode({
    workflowsPath: join(workflowRoot, 'src/temporal/workflows.ts'),
  });
  assert.ok(bundle.code.includes('FirecrawlContextCrawlWorkflow'));
});

test('FirecrawlContextCrawlWorkflow executes pipeline, skips LLM on unchanged hashes, and fails open on errors', async () => {
  const work = mkdtempSync(join(tmpdir(), 'qa-firecrawl-ctx-'));
  const port = await freePort();
  const address = `127.0.0.1:${port}`;
  const server = spawn(
    'temporal',
    ['server', 'start-dev', '--ip', '127.0.0.1', '--port', String(port), '--headless'],
    { stdio: 'ignore' },
  );

  let controlWorker: Awaited<ReturnType<typeof createPrCheckWorker>> | undefined;
  let running: Promise<void> | undefined;
  let connection: Connection | undefined;

  try {
    for (let i = 0; i < 60; i++) {
      try {
        connection = await Connection.connect({ address });
        break;
      } catch {
        await new Promise((r) => setTimeout(r, 250));
      }
    }
    assert.ok(connection, 'Temporal dev server did not start in time');

    const trace: string[] = [];
    let llmExtractCalls = 0;
    let mode: 'happy' | 'unchanged' | 'scrape_fail' | 'extract_fail' = 'happy';

    const siteContextActivities = {
      async mapAndScrapePublicPages(input: { projectId: string; targetUrl: string }) {
        trace.push(`scrape:${mode}:${input.projectId}`);
        if (mode === 'scrape_fail') {
          throw ApplicationFailure.nonRetryable('Firecrawl upstream 503', 'DISCOVERY_UNAVAILABLE');
        }
        return {
          safeTargetUrl: input.targetUrl,
          safeDocsUrl: null,
          planTier: 'FREE',
          pageCap: 15,
          totalPages: 2,
          changedPageCount: mode === 'unchanged' ? 0 : 2,
          existingSnapshotPresent: mode === 'unchanged',
          existingDigestSha256: mode === 'unchanged' ? 'a'.repeat(64) : null,
          authWallDetected: false,
          pages: [
            {
              url: `${input.targetUrl.replace(/\/$/, '')}/`,
              path: '/',
              sourceKind: 'TARGET' as const,
              title: 'Acme Home',
              description: 'Acme SaaS',
              contentSha256: 'b'.repeat(64),
              fencedMarkdown: '<<<UNTRUSTED_PAGE_CONTENT>>>\n# Acme\n<<<END_UNTRUSTED_PAGE_CONTENT>>>',
              byteLength: 42,
              changed: mode !== 'unchanged',
            },
          ],
          discoveredRoutes: ['/', '/pricing'],
        };
      },
      async extractSiteContextPack() {
        llmExtractCalls += 1;
        trace.push(`extract:${mode}`);
        if (mode === 'extract_fail') {
          throw ApplicationFailure.nonRetryable('Bedrock throttled', 'PLANNING_UNAVAILABLE');
        }
        return {
          productSummary: 'Acme SaaS platform',
          entities: ['Workspace', 'Billing'],
          businessRules: ['Free tier includes 100 runs'],
          authWallDetected: false,
          keyRoutes: [{ route: '/pricing', title: 'Pricing', purpose: 'Compare plans' }],
          digestMarkdown: '# Acme SaaS\n- /pricing: Compare plans',
          digestSha256: 'c'.repeat(64),
          usedLlm: true,
        };
      },
      async persistSiteContextSnapshot(input: { pack: unknown }) {
        trace.push(`persist:${mode}:${input.pack ? 'with_pack' : 'no_pack'}`);
        return {
          snapshotId: 'scs_' + '1'.repeat(32),
          persistedPages: 2,
          digestSha256: input.pack ? 'c'.repeat(64) : 'a'.repeat(64),
          skippedUnchanged: mode === 'unchanged',
        };
      },
      async emitGovernedContextProposals() {
        trace.push(`propose:${mode}`);
        return {
          proposedMemoryCount: 2,
          frontierHintCount: 1,
        };
      },
    };

    controlWorker = await createPrCheckWorker({
      hosted: true,
      workerRole: 'control',
      ports: {
        store: new SqliteStore(join(work, 'store.db')),
        evidence: new LocalEvidenceStore(join(work, 'evidence')),
        users: null,
        async resolvePrTarget(input) {
          return {
            repo: input.repo,
            prNumber: input.prNumber,
            headSha: input.headSha,
            previewUrl: input.previewUrl,
            resolvedBy: 'test',
          };
        },
        async admitPrCheckRun() {
          throw new Error('unused');
        },
        async publishPrCheck() {
          return { published: true, checkRunId: 'chk_1', detail: 'ok' };
        },
        siteContextActivities,
      },
      temporal: { address, namespace: 'default' },
      workDir: join(work, 'control'),
      deviceSlots: 1,
      env: process.env,
    });

    running = controlWorker.run();
    const client = new WorkflowClient({ connection });

    // 1. Happy path runs full 4-activity pipeline
    mode = 'happy';
    const happyRes = await client.execute(FIRECRAWL_CONTEXT_CRAWL_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'site-ctx:happy',
      workflowExecutionTimeout: '1 minute',
      args: [
        {
          workspaceId: 'wsp_' + '1'.repeat(32),
          projectId: 'prj_' + '2'.repeat(32),
          targetUrl: 'https://acme.example.com/',
          planTier: 'FREE',
          trigger: 'ONBOARDING',
        },
      ],
    });
    assert.deepEqual(happyRes, {
      status: 'COMPLETED',
      pagesScraped: 2,
      changedPageCount: 2,
      llmCalls: 1,
      snapshotId: 'scs_' + '1'.repeat(32),
      proposedMemoryCount: 2,
      frontierHintCount: 1,
    });
    assert.equal(llmExtractCalls, 1);

    // 2. Unchanged page hashes skip extractSiteContextPack completely (0 LLM calls)
    mode = 'unchanged';
    const unchangedRes = await client.execute(FIRECRAWL_CONTEXT_CRAWL_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'site-ctx:unchanged',
      workflowExecutionTimeout: '1 minute',
      args: [
        {
          workspaceId: 'wsp_' + '1'.repeat(32),
          projectId: 'prj_' + '2'.repeat(32),
          targetUrl: 'https://acme.example.com/',
          planTier: 'FREE',
          trigger: 'REFRESH',
        },
      ],
    });
    assert.deepEqual(unchangedRes, {
      status: 'SKIPPED_UNCHANGED',
      pagesScraped: 2,
      changedPageCount: 0,
      llmCalls: 0,
      snapshotId: 'scs_' + '1'.repeat(32),
      proposedMemoryCount: 0,
      frontierHintCount: 0,
    });
    assert.equal(llmExtractCalls, 1, 'unchanged hashes must trigger 0 additional LLM calls');
    assert.ok(trace.includes('persist:unchanged:no_pack'));

    // 3. Scrape failure fails open cleanly as DEGRADED
    mode = 'scrape_fail';
    const scrapeFailRes = await client.execute(FIRECRAWL_CONTEXT_CRAWL_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'site-ctx:scrape-fail',
      workflowExecutionTimeout: '1 minute',
      args: [
        {
          workspaceId: 'wsp_' + '1'.repeat(32),
          projectId: 'prj_' + '2'.repeat(32),
          targetUrl: 'https://acme.example.com/',
        },
      ],
    });
    assert.equal(scrapeFailRes.status, 'DEGRADED');
    assert.equal(scrapeFailRes.llmCalls, 0);
    assert.match(scrapeFailRes.reason ?? '', /Firecrawl upstream 503/);

    // 4. LLM extraction failure fails open cleanly as DEGRADED while persisting scraped pages
    mode = 'extract_fail';
    const extractFailRes = await client.execute(FIRECRAWL_CONTEXT_CRAWL_WORKFLOW_TYPE, {
      taskQueue: CONTROL_QUEUE,
      workflowId: 'site-ctx:extract-fail',
      workflowExecutionTimeout: '1 minute',
      args: [
        {
          workspaceId: 'wsp_' + '1'.repeat(32),
          projectId: 'prj_' + '2'.repeat(32),
          targetUrl: 'https://acme.example.com/',
        },
      ],
    });
    assert.equal(extractFailRes.status, 'DEGRADED');
    assert.equal(extractFailRes.llmCalls, 0);
    assert.ok(trace.includes('persist:extract_fail:with_pack') === false);
    assert.ok(trace.includes('persist:extract_fail:no_pack'));
    assert.ok(!trace.includes('propose:extract_fail'));
  } finally {
    try {
      controlWorker?.shutdown();
    } catch {}
    await running?.catch(() => {});
    await connection?.close().catch(() => {});
    server.kill('SIGKILL');
    rmSync(work, { recursive: true, force: true });
  }
});
