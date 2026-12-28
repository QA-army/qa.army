// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import assert from "node:assert/strict";
import test from "node:test";
import { readStructuredBugEvidence, type BugEvidencePacket } from "../src/bugs/bug-model.ts";

test("readStructuredBugEvidence extracts expected, actual, and non-empty reproduction steps", () => {
  const packet = {
    schemaVersion: "bug-evidence-packet.v1",
    kind: "ASSERTION_FAILED",
    category: "FUNCTIONAL",
    severity: "P1",
    title: "Quincy does not answer product questions",
    fingerprint: "fp_1",
    stepSequence: 5,
    stepLabel: "Ask Quincy about pricing",
    observedUrlPath: "/",
    consoleLines: [],
    networkLines: [],
    expected: "  Quincy replies with product information.  ",
    actual: "Posts static handoff text.",
    reproduction: ["  Open homepage ", "", "   ", "Click Quincy chat launcher", 42],
  } as unknown as BugEvidencePacket;

  assert.deepEqual(readStructuredBugEvidence(packet), {
    expected: "Quincy replies with product information.",
    actual: "Posts static handoff text.",
    reproduction: ["Open homepage", "Click Quincy chat launcher"],
  });
});

test("readStructuredBugEvidence handles packets without optional structured fields", () => {
  const minimal: BugEvidencePacket = {
    schemaVersion: "bug-evidence-packet.v1",
    kind: "LATENCY_REGRESSION",
    category: "LATENCY_CPU",
    severity: "P2",
    title: "Slow route",
    fingerprint: "fp_2",
    stepSequence: 1,
    stepLabel: "Load",
    observedUrlPath: "/",
    consoleLines: [],
    networkLines: [],
  };

  assert.deepEqual(readStructuredBugEvidence(minimal), {
    expected: null,
    actual: null,
    reproduction: [],
  });
});
