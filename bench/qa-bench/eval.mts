// SPDX-License-Identifier: AGPL-3.0-only
// Runs QA Bench with QA.army as an extra agent. From a qa-bench checkout:
//   QA_BENCH_DIR=$PWD pnpm exec tsx /path/to/qa.army/bench/qa-bench/eval.mts \
//     --agent qa-army --prevent-cheating --fixtures gitea/areas/labels --minutes 60
// Every other flag is the harness's own (pnpm eval --help).
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { qaArmyExtraAgent } from './qa-army-agent.mts';

const qaBenchDir = resolve(process.env.QA_BENCH_DIR ?? process.cwd());
const { runFullAppCli } = await import(pathToFileURL(join(qaBenchDir, 'src/index.ts')).href);
await runFullAppCli(process.argv.slice(2), { agents: await qaArmyExtraAgent(qaBenchDir) });
