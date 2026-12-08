// SPDX-License-Identifier: MIT
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  FileSimLedger,
  SIM_LEDGER_SCHEMA,
  assertionPredictionKey,
  createSimLedger,
  failureFingerprint,
  mergeProblems,
  reconcileAttemptOutcome,
  recordProposedAttempt,
  resolveProblemId,
  scrubSimText,
  selectSimContext,
} from './src/fix/sim-ledger.ts';
import { createLocalFixCloud, LocalFixWallet, LocalGitPublisher } from './src/fix/local-fix-cloud.ts';
import { SqliteStore } from './src/store/sqlite.ts';

const HERE = dirname(fileURLToPath(import.meta.url));

test('failureFingerprint is deterministic across whitespace and case, and assertionPredictionKey formats cleanly', () => {
  const a = failureFingerprint({
    testId: 'tst_123',
    assertionPosition: 2,
    assertionTitle: '  Verify   Integrations Heading is Visible ',
  });
  const b = failureFingerprint({
    testId: 'tst_123',
    assertionPosition: 2,
    assertionTitle: 'verify integrations heading is visible',
  });
  const c = failureFingerprint({
    testId: 'tst_123',
    assertionPosition: 3,
    assertionTitle: 'verify integrations heading is visible',
  });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.equal(assertionPredictionKey('tst_123', 2), 'tst_123#assert:2');
});

test('pre-eval recordProposedAttempt, idempotency, and post-eval reconcileAttemptOutcome preserve prior attempts', () => {
  const scope = { workspace_id: 'wsp_1', project_id: 'prj_1' };
  let doc = createSimLedger(scope);
  assert.equal(doc.schema, SIM_LEDGER_SCHEMA);

  const fp = failureFingerprint({
    testId: 'tst_1',
    assertionPosition: 1,
    assertionTitle: 'Verify checkout button works',
  });
  const pred = assertionPredictionKey('tst_1', 1);

  doc = recordProposedAttempt(doc, {
    attempt_id: 'fix_1:vfc_1',
    fingerprint: fp,
    problem_name: 'Verify checkout button works',
    job_id: 'fix_1',
    claim_id: 'vfc_1',
    accepted: true,
    outcome: 'PENDING',
    what: 'Update click handler in checkout.html',
    files: ['checkout.html', 'checkout.html'],
    predicted: [pred],
    provenance: {
      repository: 'acme/app',
      test_id: 'tst_1',
      test_hash: 'hash_1',
      pr_number: 42,
      pr_head_sha: 'aaaa1111',
      fix_head_sha: null,
      model_id: 'claude-opus-5-5',
      domain: 'verified-fix',
    },
    recorded_at: '2026-12-06T10:00:00.000Z',
  });

  // Duplicate attempt_id is idempotent.
  const dup = recordProposedAttempt(doc, {
    attempt_id: 'fix_1:vfc_1',
    fingerprint: fp,
    problem_name: 'Verify checkout button works',
    job_id: 'fix_1',
    claim_id: 'vfc_1',
    accepted: true,
    outcome: 'PENDING',
    what: 'Should not overwrite',
    files: ['other.html'],
    predicted: [pred],
    provenance: {
      repository: 'acme/app',
      test_id: 'tst_1',
      test_hash: 'hash_1',
      pr_number: 42,
      pr_head_sha: 'aaaa1111',
      fix_head_sha: null,
      model_id: 'claude-opus-5-5',
      domain: 'verified-fix',
    },
    recorded_at: '2026-12-06T10:00:05.000Z',
  });
  assert.deepEqual(dup, doc);

  assert.equal(doc.problems.length, 1);
  assert.equal(doc.problems[0].id, 'P1');
  assert.equal(doc.problems[0].attempts[0].outcome, 'PENDING');
  assert.deepEqual(doc.problems[0].attempts[0].predicted, [pred]);
  assert.deepEqual(doc.problems[0].attempts[0].fixed, []);
  assert.deepEqual(doc.problems[0].attempts[0].missed, []);

  // Reconcile Attempt #1 as UNVERIFIED.
  doc = reconcileAttemptOutcome(doc, {
    job_id: 'fix_1',
    claim_id: 'vfc_1',
    outcome: 'UNVERIFIED',
    observed_fixed: [],
    observed_missed: [pred],
    passed: 0,
    total: 1,
    fix_head_sha: 'bbbb2222',
    observed_at: '2026-12-06T10:02:00.000Z',
  });

  assert.equal(doc.problems[0].attempts[0].outcome, 'UNVERIFIED');
  assert.deepEqual(doc.problems[0].attempts[0].missed, [pred]);
  assert.equal(doc.problems[0].attempts[0].passed, 0);
  assert.equal(doc.problems[0].attempts[0].total, 1);

  // Attempt #2 under same P1 with a different model & PR head.
  doc = recordProposedAttempt(doc, {
    attempt_id: 'fix_2:vfc_2',
    fingerprint: fp,
    problem_name: 'Verify checkout button works',
    job_id: 'fix_2',
    claim_id: 'vfc_2',
    accepted: true,
    outcome: 'PENDING',
    what: 'Fix form submit route and preserve disabled guard',
    files: ['checkout.html'],
    predicted: [pred],
    provenance: {
      repository: 'acme/app',
      test_id: 'tst_1',
      test_hash: 'hash_1',
      pr_number: 43,
      pr_head_sha: 'cccc3333',
      fix_head_sha: null,
      model_id: 'gemini-3-8-flash',
      domain: 'verified-fix',
    },
    recorded_at: '2026-12-06T10:05:00.000Z',
  });

  doc = reconcileAttemptOutcome(doc, {
    job_id: 'fix_2',
    claim_id: 'vfc_2',
    outcome: 'VERIFIED',
    observed_fixed: [pred],
    observed_missed: [],
    passed: 1,
    total: 1,
    fix_head_sha: 'dddd4444',
    observed_at: '2026-12-06T10:07:00.000Z',
  });

  assert.equal(doc.problems[0].attempts.length, 2);
  assert.equal(doc.problems[0].attempts[0].round, 1);
  assert.equal(doc.problems[0].attempts[0].outcome, 'UNVERIFIED');
  assert.equal(doc.problems[0].attempts[1].round, 2);
  assert.equal(doc.problems[0].attempts[1].outcome, 'VERIFIED');
  assert.deepEqual(doc.problems[0].attempts[1].fixed, [pred]);
  assert.equal(doc.problems[0].attempts[1].passed, 1);
  assert.equal(doc.problems[0].attempts[1].total, 1);

  // Cross-model & cross-commit provenance preserved in selectSimContext.
  const ctx = selectSimContext(doc, { fingerprint: fp });
  assert.equal(ctx.length, 1);
  assert.equal(ctx[0].attempts.length, 2);
  assert.equal(ctx[0].attempts[0].model_id, 'claude-opus-5-5');
  assert.equal(ctx[0].attempts[0].pr_head_sha, 'aaaa1111');
  assert.equal(ctx[0].attempts[1].model_id, 'gemini-3-8-flash');
  assert.equal(ctx[0].attempts[1].fix_head_sha, 'dddd4444');
});

test('mergeProblems merges P2 into P1, maintains aliases, and preserves ordered attempts', () => {
  let doc = createSimLedger({ workspace_id: 'wsp_1', project_id: 'prj_1' });
  doc = recordProposedAttempt(doc, {
    attempt_id: 'a1',
    fingerprint: 'fp1',
    problem_name: 'Missing heading',
    job_id: 'j1',
    claim_id: 'c1',
    accepted: true,
    outcome: 'UNVERIFIED',
    what: 'Try 1',
    files: ['a.html'],
    predicted: ['t1#assert:0'],
    provenance: {
      repository: 'acme/app',
      test_id: 't1',
      test_hash: 'h1',
      pr_number: 1,
      pr_head_sha: 'sha1',
      fix_head_sha: 'sha1f',
      model_id: 'm1',
      domain: 'verified-fix',
    },
    recorded_at: '2026-12-06T09:00:00.000Z',
  });
  doc = recordProposedAttempt(doc, {
    attempt_id: 'a2',
    fingerprint: 'fp2',
    problem_name: 'Heading absent on route',
    job_id: 'j2',
    claim_id: 'c2',
    accepted: true,
    outcome: 'VERIFIED',
    what: 'Try 2',
    files: ['b.html'],
    predicted: ['t1#assert:0'],
    provenance: {
      repository: 'acme/app',
      test_id: 't1',
      test_hash: 'h1',
      pr_number: 2,
      pr_head_sha: 'sha2',
      fix_head_sha: 'sha2f',
      model_id: 'm2',
      domain: 'verified-fix',
    },
    recorded_at: '2026-12-06T09:10:00.000Z',
  });

  doc = mergeProblems(doc, 'P2', 'P1');
  assert.equal(doc.problems.length, 1);
  assert.equal(doc.problems[0].id, 'P1');
  assert.equal(doc.aliases.P2, 'P1');
  assert.equal(resolveProblemId(doc, 'P2'), 'P1');
  assert.equal(doc.problems[0].attempts.length, 2);
  assert.deepEqual(
    doc.problems[0].attempts.map((a) => [a.attempt_id, a.round]),
    [['a1', 1], ['a2', 2]],
  );

  // Merged-away fingerprint fp2 remains searchable and attaches new attempts to P1.
  const ctxByMergedFp = selectSimContext(doc, { fingerprint: 'fp2' });
  assert.equal(ctxByMergedFp.length, 1);
  assert.equal(ctxByMergedFp[0].id, 'P1');
  doc = recordProposedAttempt(doc, {
    attempt_id: 'a3',
    fingerprint: 'fp2',
    problem_name: 'Heading absent on route',
    job_id: 'j3',
    claim_id: 'c3',
    accepted: true,
    outcome: 'PENDING',
    what: 'Try 3 on merged fp2',
    files: ['b.html'],
    predicted: ['t1#assert:0'],
    provenance: {
      repository: 'acme/app',
      test_id: 't1',
      test_hash: 'h1',
      pr_number: 3,
      pr_head_sha: 'sha3',
      fix_head_sha: null,
      model_id: 'm3',
      domain: 'verified-fix',
    },
    recorded_at: '2026-12-06T09:20:00.000Z',
  });
  assert.equal(doc.problems.length, 1);
  assert.equal(doc.problems[0].attempts.length, 3);
});

test('recordProposedAttempt does not merge distinct fingerprints that share a problem_name', () => {
  let doc = createSimLedger({ workspace_id: 'wsp_1', project_id: 'prj_1' });
  doc = recordProposedAttempt(doc, {
    attempt_id: 'same_title_1',
    fingerprint: 'fp_assert_0',
    problem_name: 'Home heading visible',
    job_id: 'j_st_1',
    claim_id: 'c_st_1',
    accepted: true,
    outcome: 'UNVERIFIED',
    what: 'Fix assertion 0',
    files: ['a.html'],
    predicted: ['t1#assert:0'],
    provenance: {
      repository: 'acme/app', test_id: 't1', test_hash: 'h1',
      pr_number: 1, pr_head_sha: 'sha1', fix_head_sha: 'sha1f', model_id: 'm1', domain: 'verified-fix',
    },
    recorded_at: '2026-12-06T09:00:00.000Z',
  });
  doc = recordProposedAttempt(doc, {
    attempt_id: 'same_title_2',
    fingerprint: 'fp_assert_1',
    problem_name: 'Home heading visible',
    job_id: 'j_st_2',
    claim_id: 'c_st_2',
    accepted: true,
    outcome: 'PENDING',
    what: 'Fix assertion 1',
    files: ['b.html'],
    predicted: ['t2#assert:1'],
    provenance: {
      repository: 'acme/app', test_id: 't2', test_hash: 'h2',
      pr_number: 2, pr_head_sha: 'sha2', fix_head_sha: null, model_id: 'm2', domain: 'verified-fix',
    },
    recorded_at: '2026-12-06T09:05:00.000Z',
  });
  assert.equal(doc.problems.length, 2);
  assert.deepEqual(selectSimContext(doc, { fingerprint: 'fp_assert_1' }).map((e) => e.fingerprint), ['fp_assert_1']);
});

test('scrubSimText redacts secrets and selectSimContext enforces maxProblems, maxAttemptsPerProblem, and maxChars', () => {
  const dirty =
    'Using Bearer tok1234567890 with ghp_abcdef1234567890 and sk-secretkey123456 ' +
    'and eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjMifQ.sig123 ' +
    'https://example.com/file?X-Amz-Signature=deadbeef&other=1';
  const scrubbed = scrubSimText(dirty, 500);
  assert.ok(!scrubbed.includes('tok1234567890'));
  assert.ok(!scrubbed.includes('ghp_abcdef1234567890'));
  assert.ok(!scrubbed.includes('sk-secretkey123456'));
  assert.ok(!scrubbed.includes('eyJhbGciOiJIUzI1NiJ9'));
  assert.ok(!scrubbed.includes('deadbeef'));
  assert.ok(scrubbed.includes('[REDACTED]'));

  let doc = createSimLedger({ workspace_id: 'wsp_1', project_id: 'prj_1' });
  for (let p = 1; p <= 4; p++) {
    for (let a = 1; a <= 4; a++) {
      doc = recordProposedAttempt(doc, {
        attempt_id: `p${p}_a${a}`,
        fingerprint: `fp_${p}`,
        problem_name: `Problem ${p}`,
        job_id: `job_${p}_${a}`,
        claim_id: `clm_${p}_${a}`,
        accepted: true,
        outcome: 'UNVERIFIED',
        what: `Attempt ${a} for problem ${p} with detailed rationale padding `.repeat(3),
        files: [`file_${p}.html`],
        predicted: [`t1#assert:${p}`],
        provenance: {
          repository: 'acme/app',
          test_id: 't1',
          test_hash: 'h1',
          pr_number: p,
          pr_head_sha: `sha_${p}_${a}`,
          fix_head_sha: null,
          model_id: 'm1',
          domain: 'verified-fix',
        },
        recorded_at: `2026-12-06T10:0${p}:0${a}.000Z`,
      });
    }
  }

  const limited = selectSimContext(doc, {
    testId: 't1',
    maxProblems: 2,
    maxAttemptsPerProblem: 2,
    maxChars: 900,
  });
  assert.ok(limited.length >= 1 && limited.length <= 2);
  for (const entry of limited) {
    assert.ok(entry.attempts.length <= 2);
  }
  const serialized = JSON.stringify(limited);
  assert.ok(serialized.length <= 900);
  // Valid JSON round-trip guaranteed (never truncated mid-JSON).
  assert.doesNotThrow(() => JSON.parse(serialized));
});

test('createLocalFixCloud records SIM ledger entries and surfaces sim_history across sequential fix jobs', async () => {
  const workDir = mkdtempSync(join(tmpdir(), 'qa-sim-cloud-'));
  try {
    const repoDir = join(workDir, 'repo');
    const cloudDir = join(workDir, 'cloud');
    mkdirSync(repoDir, { recursive: true });
    mkdirSync(cloudDir, { recursive: true });

    const git = (args) =>
      execFileSync('git', ['-C', repoDir, ...args], {
        encoding: 'utf8',
        env: {
          PATH: '/usr/bin:/bin:/opt/homebrew/bin',
          GIT_AUTHOR_NAME: 'Test',
          GIT_AUTHOR_EMAIL: 'test@example.com',
          GIT_COMMITTER_NAME: 'Test',
          GIT_COMMITTER_EMAIL: 'test@example.com',
        },
      }).trim();

    git(['init', '-b', 'main']);
    writeFileSync(join(repoDir, 'index.html'), '<h1>Home</h1>\n');
    git(['add', 'index.html']);
    git(['commit', '-m', 'base']);
    const baseSha = git(['rev-parse', 'HEAD']);

    writeFileSync(join(repoDir, 'index.html'), '<h1>Broken</h1>\n');
    git(['add', 'index.html']);
    git(['commit', '-m', 'pr change']);
    const headSha1 = git(['rev-parse', 'HEAD']);

    const teamId = 'wsp-sim-test';
    const projectId = 'prj_sim_test';
    const testId = 'tst_sim_test';
    const assertionTitle = 'Verify Home heading is visible';
    const steps = [
      { type: 'navigate', title: 'Open home' },
      { type: 'assert', title: assertionTitle },
    ];

    const store = new SqliteStore(join(workDir, 'runs.db'));
    const nowIso = '2026-12-06T12:00:00.000Z';
    const makeFailedRun = async (runId) => {
      await store.createRun({
        id: runId,
        teamId,
        status: 'completed',
        projectId,
        testId,
        input: { testTitle: 'Home Check', steps },
        output: { result: 'FAILED', description: 'Expected Home heading' },
        createdAt: nowIso,
        updatedAt: nowIso,
      });
    };
    await makeFailedRun('run_fail_1');

    const wallet = new LocalFixWallet(join(workDir, 'wallet.json'), teamId, 100);
    const simLedger = new FileSimLedger(join(cloudDir, 'sim-ledger.json'), {
      workspace_id: teamId,
      project_id: 'repo_1',
    });

    const pr1 = {
      repository: 'acme/web',
      repositoryId: 'repo_1',
      number: 7,
      headRef: 'feature/fix-home',
      baseSha,
      headSha: headSha1,
      state: 'open',
      fork: false,
    };
    const cloud1 = createLocalFixCloud({
      dir: cloudDir,
      store,
      publisher: new LocalGitPublisher(repoDir, pr1, { name: 'QA.army', email: 'qa@qa.army' }),
      wallet,
      workspace: { id: teamId, slug: 'sim-test', ownerActorId: 'usr_owner', optedIn: true },
      pr: pr1,
      simLedger,
      async resolveFixTarget(sha) {
        return { url: `http://127.0.0.1:4000/${sha.slice(0, 8)}` };
      },
      soldier: {
        python: 'python3',
        hermesRoot: workDir,
        harness: join(HERE, 'hermes/fix/hermes-fix.py'),
        soulPath: join(HERE, 'hermes/fix/SOUL.md'),
        soulSha256: 'unused',
        model: 'claude-opus-5-5',
        provider: 'bedrock',
      },
    });

    const check1 = {
      actorId: 'actor_gh',
      deliveryHash: 'deliv_1',
      teamId,
      projectId,
      repo: 'acme/web',
      prNumber: 7,
      headSha: headSha1,
      previewUrl: 'http://127.0.0.1:3000/',
      verificationId: 'vrf_1',
      attempt: 1,
      tests: [],
    };
    const req1 = await cloud1.requestVerifiedFix({
      key: 'fix_key_1',
      actorId: 'usr_owner',
      check: check1,
      failed: {
        testId,
        revision: nowIso,
        runId: 'run_fail_1',
        assertion: assertionTitle,
        position: 1,
      },
    });
    assert.equal(req1.created, true);

    const cp1 = await cloud1.checkpointVerifiedFix({ jobId: req1.jobId, actorId: 'usr_owner' });
    assert.equal(cp1.state, 'PATCH');

    const mat1 = await cloud1.claimMaterial({ jobId: req1.jobId, claimId: cp1.claim.claimId });
    assert.deepEqual(mat1.sim_history, []);

    const prop1 = await cloud1.proposePatch(
      { jobId: req1.jobId, claimId: cp1.claim.claimId },
      {
        patch: { files: [{ path: 'index.html', content: '<h1>Almost</h1>\n' }] },
        rationale: 'First attempt changed heading to Almost',
        model_id: 'claude-opus-5-5',
      },
    );
    assert.equal(prop1.accepted, true);

    // Pre-verification state on disk is PENDING with predicted set.
    let diskDoc = JSON.parse(readFileSync(join(cloudDir, 'sim-ledger.json'), 'utf8'));
    assert.equal(diskDoc.problems.length, 1);
    assert.equal(diskDoc.problems[0].attempts[0].outcome, 'PENDING');
    assert.deepEqual(diskDoc.problems[0].attempts[0].predicted, [assertionPredictionKey(testId, 1)]);

    // Push + resolve target -> VERIFYING.
    await cloud1.checkpointVerifiedFix({ jobId: req1.jobId, actorId: 'usr_owner' });
    const cpVerify1 = await cloud1.checkpointVerifiedFix({ jobId: req1.jobId, actorId: 'usr_owner' });
    assert.equal(cpVerify1.state, 'VERIFY');

    await store.createRun({
      id: cpVerify1.verify.check.verificationId ? cloud1.jobs()[req1.jobId].verification_run_id : 'missing',
      teamId,
      status: 'completed',
      projectId,
      testId,
      input: { testTitle: 'Home Check', steps },
      output: { result: 'FAILED', description: 'Still not Home' },
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const obs1 = await cloud1.observeFixVerification({
      jobId: req1.jobId,
      actorId: 'usr_owner',
      runId: cloud1.jobs()[req1.jobId].verification_run_id,
      item: {
        status: 'FAILED',
        assertions: [{ position: 1, status: 'FAILED', evaluated: true, judgedFrame: true }],
      },
    });
    assert.equal(obs1.state, 'UNVERIFIED');

    diskDoc = JSON.parse(readFileSync(join(cloudDir, 'sim-ledger.json'), 'utf8'));
    assert.equal(diskDoc.problems[0].attempts[0].outcome, 'UNVERIFIED');
    assert.deepEqual(diskDoc.problems[0].attempts[0].missed, [assertionPredictionKey(testId, 1)]);

    // Job 2 on same failing assertion -> claimMaterial surfaces Attempt #1 in sim_history!
    await makeFailedRun('run_fail_2');
    const req2 = await cloud1.requestVerifiedFix({
      key: 'fix_key_2',
      actorId: 'usr_owner',
      check: check1,
      failed: {
        testId,
        revision: nowIso,
        runId: 'run_fail_2',
        assertion: assertionTitle,
        position: 1,
      },
    });
    assert.equal(req2.created, true);

    const cp2 = await cloud1.checkpointVerifiedFix({ jobId: req2.jobId, actorId: 'usr_owner' });
    assert.equal(cp2.state, 'PATCH');

    const mat2 = await cloud1.claimMaterial({ jobId: req2.jobId, claimId: cp2.claim.claimId });
    assert.equal(mat2.sim_history.length, 1);
    assert.equal(mat2.sim_history[0].id, 'P1');
    assert.equal(mat2.sim_history[0].attempts.length, 1);
    assert.equal(mat2.sim_history[0].attempts[0].outcome, 'UNVERIFIED');
    assert.equal(mat2.sim_history[0].attempts[0].what, 'First attempt changed heading to Almost');

    const prop2 = await cloud1.proposePatch(
      { jobId: req2.jobId, claimId: cp2.claim.claimId },
      {
        patch: { files: [{ path: 'index.html', content: '<h1>Home</h1>\n' }] },
        rationale: 'Restore exact Home heading',
        model_id: 'gemini-3-8-flash',
      },
    );
    assert.equal(prop2.accepted, true);

    await cloud1.checkpointVerifiedFix({ jobId: req2.jobId, actorId: 'usr_owner' });
    const cpVerify2 = await cloud1.checkpointVerifiedFix({ jobId: req2.jobId, actorId: 'usr_owner' });
    assert.equal(cpVerify2.state, 'VERIFY');

    await store.createRun({
      id: cloud1.jobs()[req2.jobId].verification_run_id,
      teamId,
      status: 'completed',
      projectId,
      testId,
      input: { testTitle: 'Home Check', steps },
      output: { result: 'PASS', description: 'Home heading visible' },
      createdAt: nowIso,
      updatedAt: nowIso,
    });
    const obs2 = await cloud1.observeFixVerification({
      jobId: req2.jobId,
      actorId: 'usr_owner',
      runId: cloud1.jobs()[req2.jobId].verification_run_id,
      item: {
        status: 'PASSED',
        assertions: [{ position: 1, status: 'PASSED', evaluated: true, judgedFrame: true }],
      },
    });
    assert.equal(obs2.state, 'VERIFIED');

    diskDoc = JSON.parse(readFileSync(join(cloudDir, 'sim-ledger.json'), 'utf8'));
    assert.equal(diskDoc.problems.length, 1);
    assert.equal(diskDoc.problems[0].attempts.length, 2);
    assert.equal(diskDoc.problems[0].attempts[0].outcome, 'UNVERIFIED');
    assert.equal(diskDoc.problems[0].attempts[1].outcome, 'VERIFIED');
    assert.deepEqual(diskDoc.problems[0].attempts[1].fixed, [assertionPredictionKey(testId, 1)]);

    // Job 3: unevaluated run mismatch does not record observed_missed against the assertion.
    await makeFailedRun('run_fail_3');
    const req3 = await cloud1.requestVerifiedFix({
      key: 'fix_key_3',
      actorId: 'usr_owner',
      check: check1,
      failed: {
        testId,
        revision: nowIso,
        runId: 'run_fail_3',
        assertion: assertionTitle,
        position: 1,
      },
    });
    const cp3 = await cloud1.checkpointVerifiedFix({ jobId: req3.jobId, actorId: 'usr_owner' });
    await cloud1.proposePatch(
      { jobId: req3.jobId, claimId: cp3.claim.claimId },
      {
        patch: { files: [{ path: 'index.html', content: '<h1>Almost</h1>\n' }] },
        rationale: 'Third try to test mismatch reconciliation',
        model_id: 'gemini-3-8-flash',
      },
    );
    await cloud1.checkpointVerifiedFix({ jobId: req3.jobId, actorId: 'usr_owner' });
    await cloud1.checkpointVerifiedFix({ jobId: req3.jobId, actorId: 'usr_owner' });
    const obs3 = await cloud1.observeFixVerification({
      jobId: req3.jobId,
      actorId: 'usr_owner',
      runId: 'wrong_run_id',
      item: { status: 'FAILED', assertions: [{ position: 1, status: 'FAILED', evaluated: true, judgedFrame: true }] },
    });
    assert.equal(obs3.state, 'UNVERIFIED');
    diskDoc = JSON.parse(readFileSync(join(cloudDir, 'sim-ledger.json'), 'utf8'));
    assert.equal(diskDoc.problems[0].attempts[2].outcome, 'UNVERIFIED');
    assert.deepEqual(diskDoc.problems[0].attempts[2].missed, []);
    assert.equal(diskDoc.problems[0].attempts[2].total, 0);
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }
});

test('hermes-fix.py preserves exact 3-tool inventory and surfaces prior_attempts from sim_history', () => {
  const script = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location("hermes_fix", sys.argv[1])
mod = importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

assert set(mod.TOOLS.keys()) == {"read_failure", "read_file", "submit_fix"}

base_material = {
    "job": {"id": "fix_1", "repository": "acme/web", "pr_number": 7, "pr_head_sha": "abc123"},
    "failure": {"run_id": "run_1", "test": {"id": "t1", "steps": []}, "outcome_summary": "failed", "failed_steps": ["assert 1"]},
    "files": [{"path": "index.html", "content": "<h1>Broken</h1>"}],
    "policy": {"max_files": 5, "max_changed_lines": 200},
}

tools_empty = mod.FixTools({"ref": {"jobId": "fix_1", "claimId": "vfc_1"}, "material": base_material})
rf_empty = tools_empty.read_failure()
assert rf_empty["prior_attempts"] == []
prompt_empty = mod.assignment(base_material)
assert "prior_attempts" not in prompt_empty

with_sim = dict(base_material, sim_history=[{"id": "P1", "name": "Verify Home", "attempts": [{"round": 1, "outcome": "UNVERIFIED"}]}])
tools_sim = mod.FixTools({"ref": {"jobId": "fix_1", "claimId": "vfc_1"}, "material": with_sim})
rf_sim = tools_sim.read_failure()
assert len(rf_sim["prior_attempts"]) == 1
assert rf_sim["prior_attempts"][0]["id"] == "P1"
prompt_sim = mod.assignment(with_sim)
assert "prior_attempts" in prompt_sim
print(json.dumps({"ok": True}))
`;
  const out = execFileSync('python3', ['-B', '-c', script, join(HERE, 'hermes/fix/hermes-fix.py')], {
    encoding: 'utf8',
  }).trim();
  assert.equal(JSON.parse(out).ok, true);
});
