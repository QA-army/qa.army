#!/usr/bin/env node
// SPDX-License-Identifier: AGPL-3.0-only
import { parseCli, USAGE } from '../src/cli.mjs';
import { runHunt } from '../src/hunt.mjs';

const controller = new AbortController();
process.on('SIGINT', () => controller.abort());
process.on('SIGTERM', () => controller.abort());

try {
  const options = await parseCli(process.argv.slice(2));
  if (options.help) {
    process.stdout.write(USAGE);
  } else {
    const report = await runHunt({
      ...options,
      signal: controller.signal,
      log: (line) => process.stderr.write(`qa-army-hunt: ${line}\n`),
    });
    process.stdout.write(
      `${JSON.stringify({ huntId: report.huntId, status: report.status, confirmed: report.confirmed.length, rejected: report.rejected.length, unverified: report.unverified.length, report: `${options.outDir ?? report.huntDir}/hunt-report.json` })}\n`,
    );
  }
} catch (error) {
  process.stderr.write(`qa-army-hunt: ${error instanceof Error ? error.message : String(error)}\n`);
  process.exitCode = 2;
}
