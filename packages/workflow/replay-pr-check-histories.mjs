// SPDX-License-Identifier: MIT
// Replays recorded PR check histories (parent prCheckWorkflow and child testRunWorkflow) against the
// workflow code in this checkout, with Temporal's replayer: a nondeterministic change to either
// workflow fails here before it can fail a running check (https://docs.temporal.io/develop/typescript/testing-suite#replay).
//
//   node replay-pr-check-histories.mjs <dir-or-file>...   every *-history.json found is replayed
// Writes one line per history and exits non-zero if any replay fails. Needs no Temporal service.
import { readdir, readFile, stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import proto from "@temporalio/proto";
import { DefaultLogger, Runtime, Worker } from "@temporalio/worker";

const { History } = proto.temporal.api.history.v1;
Runtime.install({ logger: new DefaultLogger("WARN") });
// QA_ARMY_REPLAY_WORKFLOWS: another workflows.ts to replay against (a negative control); default: this checkout's.
const workflowsPath = process.env.QA_ARMY_REPLAY_WORKFLOWS ? resolve(process.env.QA_ARMY_REPLAY_WORKFLOWS) : fileURLToPath(new URL("./src/temporal/workflows.ts", import.meta.url));

async function histories(path) {
  const info = await stat(path);
  if (info.isFile()) return path.endsWith("-history.json") ? [path] : [];
  const found = [];
  for (const name of (await readdir(path)).sort()) found.push(...(await histories(join(path, name))));
  return found;
}

const files = (await Promise.all(process.argv.slice(2).map((p) => histories(resolve(p))))).flat();
if (files.length === 0) throw new Error("No *-history.json found in the given paths");
let failed = 0;
for (const file of files) {
  const history = History.fromObject(JSON.parse(await readFile(file, "utf8"))); // the saved fetchHistory() object
  const type = history.events?.[0]?.workflowExecutionStartedEventAttributes?.workflowType?.name ?? "?";
  try {
    await Worker.runReplayHistory({ workflowsPath, replayName: file }, history);
    console.log(`ok   ${type} ${file} (${history.events?.length ?? 0} events)`);
  } catch (error) {
    failed++;
    console.log(`FAIL ${type} ${file}: ${String(error?.cause ?? error).slice(0, 400)}`);
  }
}
console.log(failed ? `\n${failed} of ${files.length} replay(s) failed` : `\nall ${files.length} histories replay on the current code`);
process.exit(failed ? 1 : 0);
