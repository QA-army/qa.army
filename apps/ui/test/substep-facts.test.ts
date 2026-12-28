// SPDX-License-Identifier: MIT
// Substep facts in words (memory, policy, human steps) and the per-step log window on the Run page.
import assert from "node:assert/strict";
import test from "node:test";
import { hitlText, memoryText, policyText, substepFactsOf } from "../src/run-page/run/substep-row.ts";
import { stepLogsOf } from "../src/run-page/run/step-logs.ts";

test("memory, policy and human steps read in plain words", () => {
  assert.equal(memoryText({ source: "replay", found: 2, used: true }), "Recording of an earlier run · 2 recorded actions · replayed");
  assert.equal(memoryText({ source: "project", found: 1, used: false }), "Project memory · 1 note · not used");
  assert.equal(policyText({ name: "replay", from: "recording", to: "agent" }), "replay: recording → agent");
  assert.equal(policyText({ name: "vision.pixels", to: "allowed" }), "vision.pixels: allowed");
  const hitl = { capabilityId: "hitl.bug.confirm", ask: "Is this a real bug?", outcome: "waiting" as const };
  assert.equal(hitlText(hitl), "Waiting on a person");
  assert.equal(hitlText(hitl, true), "Not answered before the Run ended");
  assert.equal(hitlText({ ...hitl, outcome: "answered", waitedMs: 42_000 }, true), "Answered after 42 s");
});

test("substep facts parse the snake_case payload and drop bad values", () => {
  const facts = substepFactsOf({
    tag: "human",
    hitl: { capability_id: "hitl.bug.confirm", ask: "Real?", options: ["Yes", "No"], outcome: "waiting", waited_ms: 1000 },
    memory: { source: "replay", used: true, found: 3 },
    policy: { name: "replay", from: "recording", to: "agent" },
    tools: [{ name: "tap", args: "{}", result: "ok" }, { args: "no name" }],
  });
  assert.equal(facts.hitl?.capabilityId, "hitl.bug.confirm");
  assert.deepEqual(facts.hitl?.options, ["Yes", "No"]);
  assert.equal(facts.memory?.found, 3);
  assert.equal(facts.policy?.from, "recording");
  assert.equal(facts.tools?.length, 1);
  assert.equal(substepFactsOf({ hitl: { capability_id: "x", ask: "y", outcome: "maybe" } }).hitl ?? null, null);
});

test("step logs keep the step's window and list errors and failed requests first", () => {
  const rec = (kind: string, monotonicMs: number, payload: Record<string, unknown>) => ({ kind, monotonicMs, payload }) as never;
  const logs = stepLogsOf({
    console: [rec("console", 900, { level: "error", text: "before the step" }), rec("console", 1100, { level: "log", text: "fine" }), rec("console", 1500, { level: "warning", text: "slow" }), rec("console", 1800, { level: "error", text: "boom" })],
    network: [rec("network.request", 1200, { method: "GET", url: "https://a.test/ok", status: 200 }), rec("network.request", 1300, { method: "POST", url: "https://a.test/api/history", status: 409 })],
  }, 1000, 2000);
  assert.ok(logs);
  assert.equal(logs.console, 3);
  assert.equal(logs.network, 2);
  assert.match(logs.lines[0]!, /error {2}boom/);
  assert.match(logs.lines[1]!, /warn {2}slow/);
  assert.match(logs.lines[2]!, /POST \/api\/history {2}409/);
  assert.equal(logs.lines.some((line) => line.includes("before the step") || line.includes("fine")), false);
  assert.equal(stepLogsOf({ console: [], network: [] }, null, null), null);
});
