// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { validateContract } from "../index.js";

const examples = new URL("../examples/", import.meta.url);
const load = async (name) => JSON.parse(await readFile(new URL(name + ".json", examples), "utf8"));
const pairs = {workspace:"WorkspaceView", project:"Project", test:"TestVersion", memory:"Memory", admission:"Admission", queued:"Run", run:"Run", receipt:"Receipt"};
for (const [file, type] of Object.entries(pairs)) validateContract(type, await load(file));
const run = await load("run");
const events = await load("events");
for (const event of events) validateContract("RunEvent", event);
assert.deepEqual(events.map(e => e.sequence), [1, 2, 3, 4, 5, 6]);
assert.equal(events.at(-1).sequence, run.lastSequence);
const receipt = await load("receipt");
assert.deepEqual(receipt.steps, run.steps);
assert.deepEqual(receipt.admission, run.admission);
for (const artifact of receipt.evidence) {
  const bytes = await readFile(new URL("evidence/" + artifact.file, examples));
  assert.equal(bytes.length, artifact.bytes);
  assert.equal(createHash("sha256").update(bytes).digest("hex"), artifact.sha256);
}
assert.throws(() => validateContract("Run", { ...run, state: "success-ish" }));
assert.throws(() => validateContract("Candidate", { ...run.admission.candidate, revision: "unknown" }));
assert.throws(() => validateContract("Evidence", { ...receipt.evidence[0], file: "../observation.txt" }));
const memory = await load("memory");
assert.throws(() => validateContract("Memory", { ...memory, state: "unreviewed" }));
console.log("Contract examples, event cursor, evidence bytes and rejection vectors verified.");
