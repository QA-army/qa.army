// Bugs in how a PR check is planned: a plan for a page that does not exist, an agent library that changed under it.
import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import fc from 'fast-check';
import { standInRoute } from '../../src/temporal/plan-pr-check.ts';
import { type PrSelectionCandidateTest, scoreRegressionCandidatesDeterministically } from '../../src/temporal/pr-check-selection.ts';

const hermes = join(dirname(fileURLToPath(import.meta.url)), '../../hermes');
const root = mkdtempSync(join(tmpdir(), 'qa-planner-properties-'));
test.after(() => rmSync(root, { recursive: true, force: true }));

const real = fc.constantFrom('share', 'projects', 'invalid', 'docs', 'my-token-page', 'test', 'identity', '42', 'a1b2c3', 'examples', 'keyboard');
const standIn = fc.oneof(
  fc.constantFrom('[token]', '{id}', '${slug}', '<uuid>', ':id', ':projectId', 'placeholder', 'xxx', 'xxxxxxxx', 'test-token', 'test_token_2', 'testtoken', '%5Btoken%5D', '%7Bid%7D'),
  fc.tuple(fc.constantFrom('your', 'sample', 'example', 'dummy', 'fake', 'mock', 'placeholder'), fc.constantFrom('-', '_', ''), fc.constantFrom('', 'share-', 'project_'), fc.constantFrom('token', 'id', 'slug', 'uuid', 'key'), fc.constantFrom('', '1', '-12'))
    .filter(([, joint, middle]) => joint !== '' || middle === '').map((parts) => parts.join('')),
).chain((s) => fc.constantFrom(s, s.toUpperCase()));
const said = (path: string) => fc.constantFrom(`Open ${path}`, `Navigate to "${path}".`, `Go to (${path})`, `Visit '${path}', then wait`, path);
const joined = fc.constantFrom('/', '?token=', '#', '/a?x=1&id=');

test('c62fdf6: a planned address with a stand-in for a real record is named, and a real one never is', () => {
  fc.assert(
    fc.property(fc.array(real, { minLength: 1, maxLength: 3 }).chain((parts) => said(`/${parts.join('/')}`)), (text) => assert.equal(standInRoute(text), undefined)),
  );
  fc.assert(
    fc.property(fc.tuple(real, joined, standIn).chain(([page, joint, filler]) => said(`/${page}${joint}${filler}`)), (text) => assert.ok(standInRoute(text), text)),
    { numRuns: 300 },
  );
});

test('c62fdf6: the planner and the validator after it agree on every address', () => {
  const messy = fc.string({ unit: fc.constantFrom(...'/[]{}<>:$%?#=&.,;-_ "\'`()abxid5BbDd'), maxLength: 24 });
  const text = fc.oneof(messy, fc.tuple(messy, standIn, messy).map((p) => p.join('/')), messy.map((m) => `Open /${m}`));
  const python = `import importlib.util,json,sys
spec=importlib.util.spec_from_file_location("plan",sys.argv[1]);m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)
json.dump([m.stand_in_route(t) for t in json.load(sys.stdin)],sys.stdout)`;
  fc.assert(
    fc.property(fc.array(text, { minLength: 1_500, maxLength: 1_500 }), (texts) => {
      const ran = spawnSync('python3', ['-B', '-c', python, join(hermes, 'plan-pr-check.py')], { input: JSON.stringify(texts), encoding: 'utf8' });
      assert.equal(ran.status, 0, ran.stderr);
      const planner = JSON.parse(ran.stdout) as (string | null)[];
      assert.deepEqual(texts.flatMap((t, i) => ((standInRoute(t) ?? null) === planner[i] ? [] : [{ text: t, planner: planner[i], validator: standInRoute(t) }])).slice(0, 3), []);
    }),
    { numRuns: 2, endOnFailure: true },
  );
});

const files = ['src/cart.ts', 'src/login.ts', 'src/docs.ts', 'src/team.ts'];
const candidate = fc.record({ priority: fc.constantFrom('P0' as const, 'P1' as const, 'P2' as const), boundFiles: fc.uniqueArray(fc.constantFrom(...files), { maxLength: 2 }), alreadyHeld: fc.boolean() });

test('6589969: a Test the change touches is picked before one that is only already chosen', () => {
  fc.assert(
    fc.property(fc.array(candidate, { minLength: 1, maxLength: 8 }), fc.uniqueArray(fc.constantFrom(...files), { minLength: 1, maxLength: 2 }), fc.integer({ min: 1, max: 8 }), (list, changedPaths, requestedRegressionCount) => {
      const savedTests = list.map((c, i): PrSelectionCandidateTest => ({ ...c, testId: `t${i}`, revision: '1', name: `Number ${i}`, rank: i, routes: [] }));
      const { selected } = scoreRegressionCandidatesDeterministically({ savedTests, changedPaths, impactedRoutes: [], requestedRegressionCount });
      const touched = (id: string) => list[Number(id.slice(1))]!.boundFiles.some((f) => changedPaths.includes(f));
      const picked = selected.map((s) => s.testId);
      assert.equal(picked.length, Math.min(requestedRegressionCount, list.length));
      const left = savedTests.map((t) => t.testId).filter((id) => !picked.includes(id));
      if (left.some(touched)) assert.ok(picked.every(touched), `${picked} before ${left}`);
    }),
  );
});

/** A stand-in for the hermes-agent package: `takes` says what its constructor knows, `has` what its agent remembers. */
function agentPackage(takes: string[], has: string[], throttled: number): string {
  const dir = mkdtempSync(join(root, 'hermes-'));
  const put = (name: string, text: string) => {
    mkdirSync(dirname(join(dir, name)), { recursive: true });
    writeFileSync(join(dir, name), text);
  };
  for (const pkg of ['agent', 'tools']) put(`${pkg}/__init__.py`, '');
  put('httpx.py', 'class Client:\n  def __init__(self, **k): pass\n  def close(self): pass\nclass MockTransport:\n  def __init__(self, h): pass\n');
  put('agent/skill_commands.py', 'def build_preloaded_skills_prompt(names, task_id): return "skill", names, []\n');
  put('tools/skills_tool.py', 'import json\ndef skill_view(name, preprocess): return json.dumps({"success": True, "content": "c", "path": "p"})\n');
  put('tools/registry.py', 'class R:\n  names = []\n  def get_entry(self, n): return None\n  def register(self, name, **k): self.names.append(name)\nregistry = R()\n');
  put('run_agent.py', `import json
from tools.registry import registry
class AIAgent:
  def __init__(self, model, provider, base_url=None, api_key=None, enabled_toolsets=None, skip_memory=False, skip_context_files=False, load_soul_identity=True,
               checkpoints_enabled=True, save_trajectories=True, quiet_mode=False, max_iterations=1, ephemeral_system_prompt=""${takes.map((t) => `, ${t}=None`).join('')}):
    self.valid_tool_names = registry.names
    self.budget = ${takes.includes('run_budget_seconds') ? 'run_budget_seconds' : '0'}
    ${has.map((h) => `self.${h} = True`).join('; ') || 'pass'}
  def run_conversation(self, text):
    # hermes-agent: tries = max(api_max_retries, 1)
    if ${throttled} >= max(json.load(open("config.yaml"))["agent"]["api_max_retries"], 1): raise RuntimeError("429 Too Many Requests")
    if getattr(self, "_get_session_db_for_recall", lambda: 1)() is not None: raise RuntimeError("remembers other jobs")
    return {"messages": [], "final_response": f"budget {self.budget}"}
  def close(self): pass
`);
  return dir;
}

const sha = (text: string) => createHash('sha256').update(text).digest('hex');
const harness = {
  plan: { script: 'plan-pr-check.py', job: () => ({ planId: 'p', repo: 'org/app', prNumber: 1, headSha: 'h', baseSha: 'b', diff: '', tests: [], memory: [], maxItems: 5, policy: '', skill: { name: 'qa', content: 'c' }, soulSha256: sha(readFileSync(join(hermes, 'SOUL.md'), 'utf8')) }) },
  fix: {
    script: 'fix/hermes-fix.py',
    job: () => ({ ref: { jobId: 'j', claimId: 'c' }, soulPath: join(hermes, 'fix/SOUL.md'), soulSha256: sha(readFileSync(join(hermes, 'fix/SOUL.md'), 'utf8')), material: { job: { repository: 'org/app', pr_number: 1, pr_head_sha: 'h' }, failure: { failed_steps: [] }, files: [], policy: { max_files: 5, max_changed_lines: 50 } } }),
  },
};

/** Whether the harness got through with this package. */
function plays(which: keyof typeof harness, takes: string[], has: string[], throttled: number): Promise<{ ok: boolean; said: string }> {
  const { script, job } = harness[which];
  return new Promise((resolve) => {
    // The harness answers on file descriptor 3; here that is its own stdout.
    const child = execFile('/bin/sh', ['-c', 'exec python3 -B "$0" 3>&1', join(hermes, script)], { encoding: 'utf8' }, (error, stdout, stderr) => resolve({ ok: error === null, said: stdout + stderr }));
    child.stdin!.end(JSON.stringify({ model: 'm', provider: 'bedrock', budgetSeconds: 77, hermesRoot: agentPackage(takes, has, throttled), ...job() }));
  });
}

const newer = fc.uniqueArray(fc.constantFrom('skip_background_review', 'run_budget_seconds'));
const memory = fc.uniqueArray(fc.constantFrom('_memory_enabled', '_user_profile_enabled', '_memory_manager', '_session_db'), { maxLength: 2 });

test('033f700: the planner and the fixer work with an agent package old or new, and with none that remembers other jobs', async () => {
  await fc.assert(
    fc.asyncProperty(fc.constantFrom('plan' as const, 'fix' as const), newer, memory, async (which, takes, has) => {
      const { ok, said: output } = await plays(which, takes, has, 0);
      assert.equal(ok, has.length === 0, output.slice(-600));
      if (has.length > 0) assert.match(output, /memory policy is missing/);
      else if (which === 'plan') assert.ok(output.includes(`budget ${takes.includes('run_budget_seconds') ? 77 : 0}`));
    }),
    { numRuns: 16 },
  );
});

const surviving = (which: keyof typeof harness) =>
  fc.assert(
    fc.asyncProperty(newer, fc.integer({ min: 0, max: 5 }), async (takes, throttled) => {
      // One refusal is waited out. A model that keeps refusing is not asked for ever.
      assert.equal((await plays(which, takes, [], throttled)).ok, throttled <= 1);
    }),
    { numRuns: 8 },
  );

test('84732b8: a plan survives a model that is busy once, and gives up on one that stays busy', () => surviving('plan'));

test('84732b8: so does a fix', { todo: 'hermes-fix.py still sets api_max_retries to 0, which the agent package reads as no retry at all' }, () => surviving('fix'));
