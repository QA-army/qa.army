// SPDX-License-Identifier: AGPL-3.0-only
// The QA.army agent for Momentic's QA Bench (https://github.com/momentic-ai/qa-bench).
// It plugs into the harness as an extra agent, so the harness, its fixtures and its grader stay
// unchanged: the harness starts the fixture and the clock, this agent runs one self-hosted QA.army
// bug hunt (packages/hunt) on the fixture's URL with the brief's inputs, and the confirmed bugs are
// saved as report.json in the format the harness's Codex reader grades. Only bugs whose repro test
// failed on the reported defect are submitted, unless QA_ARMY_REPORT=all.
import { spawn, type ChildProcess } from 'node:child_process';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, '../..');
const HUNT_BIN = join(REPO_ROOT, 'packages/hunt/bin/qa-army-hunt.mjs');
const PASSWORD_ENV = 'QA_BENCH_ACCOUNT_PASSWORD_';
/** e2e's shortest redactable secret. */
const MIN_SECRET = 6;
// The report is written a minute before the harness's cutoff.
const SAFETY_MS = 60_000;

type Fixture = {
  name: string;
  username: string;
  password: string;
  authentication?: string;
  additionalAccounts?: { name: string; username: string; password: string; role: string }[];
  productArea?: { name: string; scope: string; entryPoints: { path: string; directions: string }[]; testResponsiveness?: boolean };
  entryPath?: string;
  testResponsiveness?: boolean;
};

type AgentContext = {
  fixture: Fixture;
  targetUrl?: URL;
  timeLimitMs?: number;
  reportDirectory: string;
  runDirectory: string;
};

export type QaArmyOptions = {
  model: string;
  effort?: string;
  plannerModel?: string;
  concurrency: number;
  report: 'confirmed' | 'not-rejected' | 'all';
  maxUsd?: number;
  video: boolean;
  cdpEndpoint?: string;
};

export function qaArmyOptionsFromEnv(env: NodeJS.ProcessEnv = process.env): QaArmyOptions {
  const model = env.QA_ARMY_MODEL?.trim() || 'openai/gpt-6.1-sol';
  return {
    model,
    effort: env.QA_ARMY_EFFORT?.trim() || (model.startsWith('openai/') ? 'medium' : undefined),
    plannerModel: env.QA_ARMY_PLANNER_MODEL?.trim() || undefined,
    concurrency: Number(env.QA_ARMY_CONCURRENCY ?? 4),
    report: env.QA_ARMY_REPORT === 'all' || env.QA_ARMY_REPORT === 'confirmed' ? env.QA_ARMY_REPORT : 'not-rejected',
    maxUsd: env.QA_ARMY_MAX_USD ? Number(env.QA_ARMY_MAX_USD) : undefined,
    video: env.QA_ARMY_VIDEO !== '0',
    cdpEndpoint: env.QA_ARMY_CDP_ENDPOINT?.trim() || undefined,
  };
}

/** The fixture's accounts, as the brief lists them (bugbash-brief.ts, fixtures/accounts.ts). */
export function fixtureAccounts(fixture: Fixture) {
  return [
    { name: 'fixture', username: fixture.username, password: fixture.password, role: 'Primary fixture account' },
    ...(fixture.additionalAccounts ?? []),
  ].filter((a) => a.username);
}

/** The hunt input for one run: the brief's facts, with passwords named by environment variable. */
export function huntInput(context: AgentContext, options: QaArmyOptions, minutes: number, personas: unknown[]) {
  const { fixture } = context;
  if (!context.targetUrl) throw new Error('QA.army needs the fixture URL');
  const area = fixture.productArea;
  const accounts = fixtureAccounts(fixture);
  const responsive = area ? (area.testResponsiveness ?? false) : (fixture.testResponsiveness ?? false);
  // e2e redacts a credential's password from every log and report, which needs 6 or more characters. A
  // fixture account with a shorter password (Saleor's seeded admin uses "admin") is a public benchmark
  // login, so it goes to the explorers as plain sign-in text instead of a credential.
  const secure = accounts.map((a, i) => ({ ...a, index: i })).filter((a) => a.password.length >= MIN_SECRET);
  const plain = accounts.filter((a) => a.password.length < MIN_SECRET);
  const redact = (text: string) => secure.reduce((t, a) => t.split(a.password).join("the credential's password"), text);
  const context_ = [
    'Do not change credentials for the supplied accounts. You may create other test accounts and change theirs.',
    ...plain.map((a) => `Sign-in for the ${a.role.toLowerCase()} (${a.name}): username ${a.username}, password ${a.password}.`),
    responsive ? 'Also test at desktop, tablet and mobile widths (about 1440, 768 and 390 CSS pixels).' : null,
    fixture.authentication ? `How to sign in: ${redact(fixture.authentication)}` : null,
  ]
    .filter(Boolean)
    .join(' ');
  return {
    targetUrl: context.targetUrl.href,
    scope: area ? `The ${area.name} area: ${area.scope}` : `The whole app at ${context.targetUrl.href}`,
    entryPoints: area ? area.entryPoints : [{ path: fixture.entryPath ?? '/', directions: 'Start here and explore the app.' }],
    accounts: secure.map((a) => ({ name: a.name, username: a.username, role: a.role, passwordEnv: `${PASSWORD_ENV}${a.index}` })),
    model: options.model,
    ...(options.plannerModel ? { plannerModel: options.plannerModel } : {}),
    ...(options.effort ? { effort: options.effort } : {}),
    minutes,
    concurrency: options.concurrency,
    personas,
    context: context_,
    video: options.video,
    ...(options.cdpEndpoint ? { cdpEndpoint: options.cdpEndpoint } : {}),
    ...(options.maxUsd ? { maxUsd: options.maxUsd } : {}),
  };
}

type HuntCandidate = { title: string; expected: string; actual: string; reproduction: string[]; path?: string; severity: number; kind: string; status: string };
type HuntReport = {
  status: string;
  confirmed: HuntCandidate[];
  unverified: HuntCandidate[];
  rejected: HuntCandidate[];
  rounds: { charters: { slug: string; persona: string; startRoute: string }[] }[];
  cost: { exploreUsd: number; verifyUsd: number; plannerInputTokens: number; plannerOutputTokens: number };
  model: string;
  plannerModel: string;
};

/** A hunt candidate as a QA Bench finding (FindingSchema: name, summary, expected, actual, reproSteps). */
export function toFinding(c: HuntCandidate) {
  return {
    name: c.title,
    summary: `${c.actual}${c.path ? ` (on ${c.path})` : ''}`.slice(0, 2000),
    expected: c.expected,
    actual: c.actual,
    reproSteps: c.reproduction.length > 0 ? c.reproduction : [`Open ${c.path ?? '/'}`],
  };
}

/** Planner tokens at list price, where the harness knows the model's price; null when it does not. */
export function plannerUsd(report: HuntReport, prices: Record<string, { short: { input: number; output: number } }>) {
  const { cost } = report;
  if (cost.plannerInputTokens === 0 && cost.plannerOutputTokens === 0) return 0;
  const [provider, ...rest] = report.plannerModel.split('/');
  const id = rest.join('/');
  const price = provider === 'openai' ? prices[id]?.short : undefined;
  if (!price) return null;
  return (cost.plannerInputTokens * price.input + cost.plannerOutputTokens * price.output) / 1_000_000;
}

class QaArmyAgent {
  readonly shouldSendBudgetReminder = false;
  private child: ChildProcess | undefined;
  private exited: Promise<number | null> | undefined;

  constructor(
    private readonly context: AgentContext,
    private readonly options: QaArmyOptions,
    private readonly personas: unknown[],
    private readonly prices: Record<string, { short: { input: number; output: number } }>,
  ) {}

  private get huntDir() {
    return join(this.context.reportDirectory, 'hunt');
  }

  async start(_message: string, signal: AbortSignal, deadlineMs?: number) {
    const deadline = deadlineMs ?? Date.now() + (this.context.timeLimitMs ?? 7_200_000);
    const minutes = Math.floor((deadline - Date.now() - SAFETY_MS) / 60_000);
    if (minutes < 8) throw new Error('QA.army needs a time limit of at least 9 minutes');
    await mkdir(this.huntDir, { recursive: true });
    await mkdir(this.context.runDirectory, { recursive: true });
    const input = huntInput(this.context, this.options, minutes, this.personas);
    const inputFile = join(this.context.runDirectory, 'qa-army-hunt-input.json');
    await writeFile(inputFile, `${JSON.stringify(input, null, 2)}\n`, 'utf8');
    const env: NodeJS.ProcessEnv = { ...process.env };
    fixtureAccounts(this.context.fixture).forEach((a, i) => {
      env[`${PASSWORD_ENV}${i}`] = a.password;
    });
    const child = spawn(process.execPath, [HUNT_BIN, '--input', inputFile, '--out', this.huntDir], {
      env,
      detached: true,
      stdio: ['ignore', 'inherit', 'inherit'],
    });
    this.child = child;
    this.exited = new Promise((resolveExit, reject) => {
      child.on('error', reject);
      child.on('close', (code) => resolveExit(code));
    });
    signal.addEventListener('abort', () => void this.terminate(), { once: true });
    return {
      completion: this.exited.then((code) => {
        if (code !== 0) throw new Error(`qa-army-hunt exited with ${code}`);
      }),
    };
  }

  async send() {
    // The hunt rewrites its report after every change, so there is nothing to flush on a reminder.
  }

  async terminate() {
    const child = this.child;
    if (!child || child.exitCode !== null || child.signalCode !== null) return;
    try {
      process.kill(-child.pid!, 'SIGTERM');
    } catch {
      return;
    }
    const killer = setTimeout(() => {
      try {
        process.kill(-child.pid!, 'SIGKILL');
      } catch {
        // gone
      }
    }, 60_000);
    await this.exited?.catch(() => null);
    clearTimeout(killer);
  }

  async collectResults() {
    const raw = await readFile(join(this.huntDir, 'hunt-report.json'), 'utf8').catch(() => null);
    if (raw === null) throw new Error('The QA.army hunt wrote no report, so there is nothing to grade');
    const report = JSON.parse(raw) as HuntReport;
    // not-rejected (the default): confirmed bugs and findings whose repro could not settle them, but never a
    // finding whose repro passed. confirmed: only bugs a failing repro proved. all: every merged finding.
    const submitted =
      this.options.report === 'confirmed'
        ? report.confirmed
        : this.options.report === 'all'
          ? [...report.confirmed, ...report.unverified, ...report.rejected]
          : [...report.confirmed, ...report.unverified];
    const charters = report.rounds.flatMap((r) => r.charters);
    await writeFile(
      join(this.context.reportDirectory, 'report.json'),
      `${JSON.stringify(
        {
          bugs: submitted.map(toFinding),
          areasExplored: [...new Set(charters.map((c) => `${c.startRoute} [${c.persona}]`))],
          limitations: report.status === 'completed' ? [] : [`The hunt ended ${report.status}.`],
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    const planner = plannerUsd(report, this.prices);
    const estimatedUsd = planner === null ? null : report.cost.exploreUsd + report.cost.verifyUsd + planner;
    await writeFile(
      join(this.context.reportDirectory, 'cost.json'),
      `${JSON.stringify(
        {
          estimatedUsd,
          // e2e's own estimate of explorer and repro model spend, plus planner tokens at list price.
          // A local browser adds no browser cost.
          costComplete: estimatedUsd !== null,
          exploreUsd: report.cost.exploreUsd,
          verifyUsd: report.cost.verifyUsd,
          plannerUsd: planner,
          plannerInputTokens: report.cost.plannerInputTokens,
          plannerOutputTokens: report.cost.plannerOutputTokens,
        },
        null,
        2,
      )}\n`,
      'utf8',
    );
    return { bugCount: submitted.length, costUsd: estimatedUsd };
  }
}

/** The extra agent to hand runFullAppCli, given the harness's own modules. */
export async function qaArmyExtraAgent(qaBenchDir: string, options = qaArmyOptionsFromEnv()) {
  const { codexRunner } = await import(pathToFileURL(join(qaBenchDir, 'src/agents/codex/runner.ts')).href);
  const { openaiPrices } = await import(pathToFileURL(join(qaBenchDir, 'src/agents/model-pricing.ts')).href);
  const { DEFAULT_PERSONAS } = await import(pathToFileURL(join(REPO_ROOT, 'packages/hunt/src/personas.mjs')).href);
  return {
    'qa-army': {
      reader: { ...codexRunner, name: 'qa-army', reportDirectory: 'qa-army' },
      create: () => ({
        name: 'qa-army',
        reportSubdirectory: 'qa-army',
        concurrency: 1,
        config: {
          model: options.model,
          effort: options.effort ?? 'default',
          report: options.report,
          planner: options.plannerModel ?? options.model,
        },
        validateEnvironment(timeLimitMs: number) {
          if (timeLimitMs < 9 * 60_000) throw new Error('QA.army needs --minutes 9 or more');
        },
        create(context: AgentContext) {
          const responsive = context.fixture.productArea
            ? (context.fixture.productArea.testResponsiveness ?? false)
            : (context.fixture.testResponsiveness ?? false);
          // The layout hunter only where the brief asks for other widths, so every agent tests the same scope.
          const personas = (DEFAULT_PERSONAS as { id: string }[]).filter((p) => responsive || p.id !== 'layout');
          return new QaArmyAgent(context, options, personas, openaiPrices);
        },
      }),
    },
  };
}
