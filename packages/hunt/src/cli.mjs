// SPDX-License-Identifier: AGPL-3.0-only
// `qa-army-hunt`: run a bug hunt from the command line or from a JSON input file.
// Passwords never go on the command line: an account names the environment variable that holds it.
import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';

export const USAGE = `Usage: qa-army-hunt --url <app url> --scope <area> --entry <path>[|directions] ... --model <provider/model> --minutes <n> [options]

  --input <file>         JSON with any of the options below (flags override it)
  --url <url>            the app under test (http or https)
  --scope <text>         the area to hunt in, in a sentence or two
  --entry <path|text>    an entry point and optional directions (repeatable)
  --account <spec>       name:username:PASSWORD_ENV[:role], the password read from that variable (repeatable)
  --model <spec>         openai/<id>, anthropic/<id>, google/<id>, bedrock/<id> or gateway/<provider>/<id>
  --planner-model <spec> a different model for charters and repro plans (default: --model)
  --effort <level>       reasoning effort where the provider takes one: minimal, low, medium, high
  --minutes <n>          the hunt's time budget, 8 to 1440
  --concurrency <n>      explorers and repro runs at once, 1 to 8 (default 4)
  --personas <file>      JSON array of personas {id, name, system, charterShape} (default: QA.army's six)
  --context <text>       what explorers must know about this app (seed data, what not to click)
  --no-verify            skip repro tests and report every merged finding as unverified
  --no-video             record no explorer or repro videos (needs no ffmpeg)
  --max-usd <n>          stop starting paid work once e2e's cost estimates would pass this many dollars
  --cdp-endpoint <url>   drive a browser someone else hosts (OpenDeviceRouter, a CDP container) instead of launching Chromium
  --out <dir>            where hunt-report.json goes (default: the hunt directory)
`;

/** Parses argv into runHunt options. Pure apart from reading --input and --personas files. */
export async function parseCli(argv, env = process.env) {
  const { values } = parseArgs({
    args: argv,
    options: {
      input: { type: 'string' },
      url: { type: 'string' },
      scope: { type: 'string' },
      entry: { type: 'string', multiple: true },
      account: { type: 'string', multiple: true },
      model: { type: 'string' },
      'planner-model': { type: 'string' },
      effort: { type: 'string' },
      minutes: { type: 'string' },
      concurrency: { type: 'string' },
      personas: { type: 'string' },
      context: { type: 'string' },
      'no-verify': { type: 'boolean', default: false },
      'no-video': { type: 'boolean', default: false },
      'max-usd': { type: 'string' },
      out: { type: 'string' },
      'cdp-endpoint': { type: 'string' },
      help: { type: 'boolean', default: false },
    },
    strict: true,
  });
  if (values.help) return { help: true };
  const file = values.input ? JSON.parse(await readFile(values.input, 'utf8')) : {};
  const entryPoints = values.entry
    ? values.entry.map((e) => {
        const bar = e.indexOf('|');
        return bar >= 0 ? { path: e.slice(0, bar).trim(), directions: e.slice(bar + 1).trim() } : { path: e.trim() };
      })
    : file.entryPoints;
  const accounts = values.account ? values.account.map((spec) => parseAccount(spec, env)) : (file.accounts ?? []).map((a) => accountFromFile(a, env));
  const personas = values.personas ? JSON.parse(await readFile(values.personas, 'utf8')) : file.personas;
  const options = {
    targetUrl: values.url ?? file.targetUrl,
    scope: values.scope ?? file.scope,
    entryPoints,
    accounts,
    model: values.model ?? file.model,
    plannerModel: values['planner-model'] ?? file.plannerModel,
    effort: values.effort ?? file.effort,
    minutes: Number(values.minutes ?? file.minutes),
    concurrency: values.concurrency !== undefined ? Number(values.concurrency) : file.concurrency,
    personas,
    context: values.context ?? file.context,
    verify: values['no-verify'] ? false : file.verify !== false,
    outDir: values.out ?? file.outDir,
    cdpEndpoint: values['cdp-endpoint'] ?? file.cdpEndpoint,
    video: values['no-video'] ? false : file.video !== false,
    ...(values['max-usd'] !== undefined || file.maxUsd !== undefined ? { maxUsd: Number(values['max-usd'] ?? file.maxUsd) } : {}),
  };
  for (const [key, value] of Object.entries({ url: options.targetUrl, scope: options.scope, model: options.model })) {
    if (!value) throw new Error(`--${key} is required\n\n${USAGE}`);
  }
  if (!Array.isArray(options.entryPoints) || options.entryPoints.length === 0) throw new Error(`--entry is required\n\n${USAGE}`);
  for (const e of options.entryPoints) {
    if (typeof e?.path !== 'string' || !e.path.startsWith('/')) throw new Error(`Entry point "${e?.path}" must be a path starting with /`);
  }
  if (!Number.isFinite(options.minutes)) throw new Error(`--minutes is required\n\n${USAGE}`);
  return options;
}

function parseAccount(spec, env) {
  const [name, username, passwordEnv, role] = spec.split(':');
  if (!name || !username || !passwordEnv) throw new Error(`--account must be name:username:PASSWORD_ENV[:role] (got "${spec}")`);
  return accountFromFile({ name, username, passwordEnv, ...(role ? { role } : {}) }, env);
}

function accountFromFile(a, env) {
  const passwordEnv = String(a?.passwordEnv ?? '');
  if (!/^[A-Z_][A-Z0-9_]*$/.test(passwordEnv)) throw new Error(`Account ${a?.name}: passwordEnv must name an environment variable`);
  const password = env[passwordEnv];
  if (!password) throw new Error(`Account ${a?.name}: ${passwordEnv} is not set`);
  return { name: String(a.name), username: String(a.username), password, ...(a.role ? { role: String(a.role) } : {}) };
}
