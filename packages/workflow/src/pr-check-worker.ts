// A worker process for the PR check and its Web Runs: the reference's runs and device workers
// (backend/src/temporal/worker.ts createWorkers, the same queues and options) with the reference
// E2eDeviceEngine on the Web lane, plus the PR check's activities on the runs queue. Like the
// reference worker (backend/src/worker.ts), it shares one SQLite store and evidence directory with
// whatever reads the Runs. The orchestration queue (loop workflows) is not served here: the OSS
// package does not carry them.
//
//   TEMPORAL_ADDRESS         default 127.0.0.1:7233; TEMPORAL_NAMESPACE default "default"
//   QA_ARMY_DB               the reference SQLite store (default .qaarmy/runs.db)
//   QA_ARMY_EVIDENCE_DIR     local evidence (default .qaarmy/evidence)
//   QA_ARMY_WORK_DIR         per-attempt runner output and the e2e root (default .qaarmy/work)
//   QA_ARMY_DEVICE_SLOTS     Web attempts this worker runs at once: the device queue's concurrency (default 1)
//   QA_ARMY_TEST_USERS       the Test Account pool, {"users":[{"email","password","otp"?,"label"?}]}, or
//   QA_ARMY_USER_EMAIL, QA_ARMY_USER_PASSWORD (QA_ARMY_USER_OTP) one shared Test Account: the reference
//                            TestUserPool (qa-army/users.ts). Each run leases one account exclusively for the
//                            whole run and the workflow's finally releases it (success, failure, cancel).
//                            The credentials stay in this process: the lease is a reference, and only the
//                            e2e child gets the values, as env (QAARMY_USER_*) and an e2e secret. Unset: no
//                            pool, and a login step is refused.
//   QAARMY_AGENT_MODEL, QAARMY_AGENT_REGION and the AWS default credential chain: the reference agent's
//                            Bedrock model (e2e/web/lib/agent.ts), read only by the e2e child
//
// The reference engine runs the e2e project at <e2eRoot>/e2e/mobile. The Web lane's project is
// e2e/web, so the worker makes a private e2e root whose e2e/mobile is a link to it, and the engine
// stays byte-identical to the reference.
import { lstat, mkdir, readlink, symlink, unlink } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NativeConnection, Worker } from '@temporalio/worker';
import { LocalChromiumFarm, pgidRecordingSpawn, previewBuild } from './devices/local-chromium/farm.ts';
import { E2eDeviceEngine } from './runs/e2e/device-engine.ts';
import { spawnRunner } from './runs/e2e/suite-engine.ts';
import { LocalEvidenceStore } from './runs/evidence.ts';
import { accountsFromEnv, TestUserPool } from './qa-army/users.ts';
import { SqliteStore } from './store/sqlite.ts';
import { createActivities } from './temporal/activities.ts';
import { createPrCheckActivities } from './temporal/pr-check-activities.ts';
import { DEVICE_QUEUE, RUNS_QUEUE } from './temporal/shared.ts';

export const WORKFLOWS_PATH = fileURLToPath(new URL('./temporal/workflows.ts', import.meta.url));
const WEB_PROJECT = resolve(dirname(fileURLToPath(import.meta.url)), '../e2e/web');

/** <workDir>/e2e-root, whose e2e/mobile is the Web project. */
async function webE2eRoot(workDir: string): Promise<string> {
  const root = join(workDir, 'e2e-root');
  const link = join(root, 'e2e', 'mobile');
  await mkdir(dirname(link), { recursive: true });
  const existing = await lstat(link).catch(() => null);
  if (existing?.isSymbolicLink() && (await readlink(link)) === WEB_PROJECT) return root;
  if (existing) await unlink(link);
  await symlink(WEB_PROJECT, link, 'dir');
  return root;
}

async function main(): Promise<void> {
  const store = new SqliteStore(resolve(process.env.QA_ARMY_DB ?? '.qaarmy/runs.db'));
  const evidence = new LocalEvidenceStore(resolve(process.env.QA_ARMY_EVIDENCE_DIR ?? '.qaarmy/evidence'));
  const workDir = resolve(process.env.QA_ARMY_WORK_DIR ?? '.qaarmy/work');
  const e2eRoot = await webE2eRoot(workDir);
  const deviceSlots = Math.max(1, Math.min(10, Number(process.env.QA_ARMY_DEVICE_SLOTS ?? 1) || 1));

  // Throws on a malformed pool, naming the entry and field, never a value (reference worker.ts).
  const accounts = accountsFromEnv(process.env);
  const users = accounts.length > 0 ? new TestUserPool(accounts, { log: (line) => console.warn(`qa-army worker: ${line}`) }) : undefined;
  const pool = users;
  const farm = new LocalChromiumFarm({ projectDir: join(e2eRoot, 'e2e', 'mobile'), evidence, workDir });
  const engine = new E2eDeviceEngine({
    e2eRoot,
    farm,
    build: async () => previewBuild({ targetUrl: null }),
    // The reference real lane's wiring when there is a pool; without one, the Web lane runs signed out.
    ...(pool ? { user: (ref: string) => pool.credentials(ref) } : { user: () => undefined, needsUser: false }),
    evidence,
    workDir,
    backend: 'PR preview',
    env: process.env,
    // The reference runner, with its process group recorded so the farm can stop one a lost worker left running.
    spawn: pgidRecordingSpawn(spawnRunner),
  });
  const { runFlow, ...control } = createActivities({
    store,
    engines: { real: engine },
    preflight: { real: () => engine.preflight() },
    sweepDevice: (runId) => engine.sweep(runId),
    evidence,
    ...(users ? { users } : {}),
    // previewRecording, screengraph and appMap stay unset: the OSS package carries only their outcome types,
    // and each is best-effort evidence beside the verdict (activities.ts answers 'off').
  });
  const prCheck = createPrCheckActivities({ store, evidence });

  const connection = await NativeConnection.connect({ address: process.env.TEMPORAL_ADDRESS ?? '127.0.0.1:7233' });
  const namespace = process.env.TEMPORAL_NAMESPACE ?? 'default';
  const workers = [
    await Worker.create({ connection, namespace, taskQueue: RUNS_QUEUE, workflowsPath: WORKFLOWS_PATH, activities: { ...control, ...prCheck } }),
    await Worker.create({ connection, namespace, taskQueue: DEVICE_QUEUE, activities: { runFlow }, maxConcurrentActivityTaskExecutions: deviceSlots }),
  ];
  console.log(`qa-army pr-check worker: queues ${RUNS_QUEUE}, ${DEVICE_QUEUE}; lane real = ${engine.name}; device slots ${deviceSlots}; e2e project ${WEB_PROJECT}; users ${users ? users.describe() : 'none'}`);
  const stop = () => workers.forEach((w) => w.shutdown());
  process.once('SIGINT', stop);
  process.once('SIGTERM', stop);
  try {
    await Promise.all(workers.map((w) => w.run()));
  } finally {
    await connection.close();
    await store.close?.();
  }
}

await main();
