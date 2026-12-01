// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

/** Worker processes per container, and so Runs that execute at the same time (1-5, default 2). */
export function parallelRuns(value = process.env.QA_ARMY_PARALLEL_RUNS) {
  if (value === undefined || value === "") return 2;
  if (!/^[1-5]$/.test(value)) throw new Error("QA_ARMY_PARALLEL_RUNS must be an integer from 1 to 5.");
  return Number(value);
}
