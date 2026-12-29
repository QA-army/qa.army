// The PR check worker process (pr-check-worker-factory.ts createPrCheckWorker). Two modes:
//
// Local (the OSS worker, HOSTED unset): the reference SQLite store and evidence directory, the local
// admission, the resolvePrTarget/publishPrCheck port stubs and the env Test Account pool:
//   TEMPORAL_ADDRESS         default 127.0.0.1:7233; TEMPORAL_NAMESPACE default "default"
//   QA_ARMY_DB               the reference SQLite store (default .qaarmy/runs.db)
//   QA_ARMY_EVIDENCE_DIR     local evidence (default .qaarmy/evidence)
//   QA_ARMY_TEST_USERS       the Test Account pool, {"users":[{"email","password","otp"?,"label"?,"origins"?}]}, or
//   QA_ARMY_USER_EMAIL, QA_ARMY_USER_PASSWORD (QA_ARMY_USER_OTP) one shared Test Account: the reference
//                            TestUserPool (qa-army/users.ts). Each run leases one account exclusively for the
//                            whole run and the workflow's finally releases it (success, failure, cancel).
//                            The credentials stay in this process: the lease is a reference, and only the
//                            e2e child gets the values, as env (QAARMY_USER_*) and an e2e secret. Unset: no
//                            pool, and a login step is refused. The password and the code are entered only on
//                            the Run's own site, the account's login sites (origins, a list, or QA_ARMY_USER_ORIGINS,
//                            comma-separated) and https sites on the Run's own registered domain. List every other address where people sign in, exactly.
//
// Hosted (HOSTED=1): no local default at all. Every port comes from the module QA_ARMY_PORTS_MODULE
// names, whose `createPorts(env)` returns { store, evidence, admitPrCheckRun, resolvePrTarget,
// publishPrCheck, users } (users may be null, never absent). TEMPORAL_ADDRESS and TEMPORAL_NAMESPACE
// are required. A missing port or setting stops the worker at start.
//
// Both modes:
//   QA_ARMY_WORK_DIR           per-attempt runner output and the e2e root (default .qaarmy/work)
//   MAX_CONCURRENT_RUN_ACTIVITIES  Web & explore attempts this worker runs at once (1 to 50; falls back to QA_ARMY_DEVICE_SLOTS, default 1)
//   QA_ARMY_DEVICE_SLOTS       Legacy alias for MAX_CONCURRENT_RUN_ACTIVITIES (1 to 50, default 1)
//   LOCAL_CHROMIUM_CONCURRENCY per-host local Chromium slots before ODR remote spillover (falls back to QA_ARMY_LOCAL_BROWSER_SLOTS, default 3 with ODR)
//   QA_ARMY_LOCAL_BROWSER_SLOTS  Legacy alias for LOCAL_CHROMIUM_CONCURRENCY
//   ODR_REMOTE_CDP_CONCURRENCY remote ODR CDP spillover concurrency cap (0 to 50; 0 disables ODR spillover unless QA_ARMY_ODR_SPILLOVER_ENABLED=true)
//   QA_ARMY_ODR_SPILLOVER_ENABLED  enable instant ODR cloud browser spillover when local slots are busy (default true)
//   QA_ARMY_ODR_BROWSER_POOLS  optional JSON pool config (hyperbrowser, browserbase, steel, kernel)
//   QA_ARMY_WORKFLOW_BUNDLE    a prebuilt workflow bundle (bundleWorkflowCode output); unset: bundled at start
//   QAARMY_AGENT_MODEL, QAARMY_AGENT_EFFORT, QAARMY_EXPLORE_EFFORT, QAARMY_BREAKER_FILE,
//   QAARMY_JUDGE_MODEL, QAARMY_FAST_MODEL, QAARMY_STEP_ROUTING, QAARMY_PROMPT_CACHING,
//   QAARMY_AGENT_REGION and the AWS default credential chain: the reference agent's Bedrock/Anthropic/Gemini
//                              models (e2e/web/lib/agent.ts), read only by the e2e child
//
// The reference engine runs the e2e project at <e2eRoot>/e2e/mobile. The Web lane's project is
// e2e/web, so the worker makes a private e2e root whose e2e/mobile is a link to it, and the engine
// stays byte-identical to the reference.
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createPrCheckWorker, resolveMaxConcurrentRunActivities, type PrCheckWorkerPorts, type PrCheckWorkerRole } from './pr-check-worker-factory.ts';

export { WORKFLOWS_PATH } from './pr-check-worker-factory.ts';

function parseWorkerRole(raw: string | undefined): PrCheckWorkerRole {
  if (!raw || raw === 'all') return 'all';
  if (raw === 'control' || raw === 'runner') return 'runner' === raw ? 'runner' : 'control';
  throw new Error(`Invalid QA_ARMY_WORKER_ROLE: ${raw} (expected all, control, or runner)`);
}

async function main(): Promise<void> {
  const env = process.env;
  const hosted = env.HOSTED === '1';
  const workerRole = parseWorkerRole(env.QA_ARMY_WORKER_ROLE);
  let ports: Partial<PrCheckWorkerPorts> = {};
  if (hosted) {
    const missing = ['QA_ARMY_PORTS_MODULE', 'TEMPORAL_ADDRESS', 'TEMPORAL_NAMESPACE'].filter((name) => !env[name]);
    if (missing.length > 0) throw new Error(`HOSTED=1: set ${missing.join(', ')}; a hosted worker has no local default`);
    const module = (await import(pathToFileURL(resolve(env.QA_ARMY_PORTS_MODULE!)).href)) as { createPorts?: (env: NodeJS.ProcessEnv) => Promise<Partial<PrCheckWorkerPorts>> | Partial<PrCheckWorkerPorts> };
    if (typeof module.createPorts !== 'function') throw new Error('HOSTED=1: QA_ARMY_PORTS_MODULE must export createPorts(env)');
    ports = await module.createPorts(env);
  } else if (env.QA_ARMY_PORTS_MODULE?.trim()) {
    const module = (await import(pathToFileURL(resolve(env.QA_ARMY_PORTS_MODULE.trim())).href)) as { createPorts?: (env: NodeJS.ProcessEnv) => Promise<Partial<PrCheckWorkerPorts>> | Partial<PrCheckWorkerPorts> };
    if (typeof module.createPorts !== 'function') throw new Error('QA_ARMY_PORTS_MODULE must export createPorts(env)');
    ports = await module.createPorts(env);
  }
  const apiKey = env.TEMPORAL_API_KEY?.trim();
  const worker = await createPrCheckWorker({
    hosted,
    ports,
    workerRole,
    temporal: {
      address: env.TEMPORAL_ADDRESS ?? '127.0.0.1:7233',
      namespace: env.TEMPORAL_NAMESPACE ?? 'default',
      tls: env.TEMPORAL_TLS === 'true',
      ...(apiKey ? { apiKey } : {}),
    },
    workDir: env.QA_ARMY_WORK_DIR ?? '.qaarmy/work',
    deviceSlots: resolveMaxConcurrentRunActivities(env),
    env,
    ...(env.QA_ARMY_WORKFLOW_BUNDLE ? { workflowBundlePath: env.QA_ARMY_WORKFLOW_BUNDLE } : {}),
  });
  console.log(worker.describe);
  process.once('SIGINT', () => worker.shutdown());
  process.once('SIGTERM', () => worker.shutdown());
  await worker.run();
}

await main();
