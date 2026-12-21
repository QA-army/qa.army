#!/usr/bin/env node
// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
//
// Standalone intelligent regression test picker for any unified git diff and saved test catalog.
// Uses optional BYO ANTHROPIC_API_KEY or OPENAI_API_KEY for a single-shot LLM pick and falls back
// deterministically to path/route/token/priority scoring when no key is set or --llm off is passed.
//
//   npm run pr:select -- --diff changes.patch --tests tests.json --count 5 [--routes /billing,/login] [--llm auto|off]

import { readFile } from 'node:fs/promises';
import { parseArgs } from 'node:util';
import {
  buildRegressionPickerPrompt,
  parseRegressionPickerResponse,
  selectRegressionCandidatesWithLlm,
} from '../../packages/workflow/dist/temporal/pr-check-selection.js';

function extractChangedPaths(diffText) {
  const paths = new Set();
  for (const line of diffText.split(/\r?\n/)) {
    const gitMatch = /^diff --git a\/.+ b\/(.+)$/.exec(line);
    if (gitMatch && gitMatch[1] && gitMatch[1] !== '/dev/null') {
      paths.add(gitMatch[1].trim());
      continue;
    }
    const plusMatch = /^\+\+\+ b\/(.+)$/.exec(line);
    if (plusMatch && plusMatch[1] && plusMatch[1] !== '/dev/null') {
      paths.add(plusMatch[1].trim());
    }
  }
  return [...paths].slice(0, 200);
}

function normalizeCandidate(raw, index) {
  const testId = String(raw?.testId ?? raw?.id ?? '').trim();
  if (!testId) return null;
  const priority = raw?.priority === 'P0' || raw?.priority === 'P2' ? raw.priority : 'P1';
  return {
    testId,
    revision: String(raw?.revision ?? '1'),
    name: String(raw?.name ?? raw?.title ?? testId),
    ...(typeof raw?.description === 'string' ? { description: raw.description } : {}),
    priority,
    rank: Number.isFinite(raw?.rank) ? Number(raw.rank) : index + 1,
    routes: Array.isArray(raw?.routes) ? raw.routes.filter((r) => typeof r === 'string') : [],
    boundFiles: Array.isArray(raw?.boundFiles) ? raw.boundFiles.filter((f) => typeof f === 'string') : [],
    alreadyHeld: Boolean(raw?.alreadyHeld),
  };
}

function createByoLlmPicker(env) {
  const anthropicKey = env.ANTHROPIC_API_KEY?.trim();
  if (anthropicKey) {
    const model = env.QA_ARMY_SELECTOR_MODEL?.trim() || 'claude-haiku-4-5-20251001';
    return async (request) => {
      const prompt = buildRegressionPickerPrompt(request);
      const res = await fetch('https://api.anthropic.com/v1/messages', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          'x-api-key': anthropicKey,
          'anthropic-version': '2023-06-01',
        },
        body: JSON.stringify({
          model,
          max_tokens: 512,
          temperature: 0,
          system: prompt.system,
          messages: [{ role: 'user', content: prompt.user }],
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return null;
      const body = await res.json();
      const text = Array.isArray(body?.content)
        ? body.content.map((b) => (b?.type === 'text' ? b.text : '')).join('')
        : '';
      return parseRegressionPickerResponse(text);
    };
  }

  const openaiKey = env.OPENAI_API_KEY?.trim();
  if (openaiKey) {
    const model = env.QA_ARMY_SELECTOR_MODEL?.trim() || 'gpt-4o-mini';
    const baseUrl = (env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1').replace(/\/$/, '');
    return async (request) => {
      const prompt = buildRegressionPickerPrompt(request);
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          authorization: `Bearer ${openaiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0,
          max_tokens: 512,
          messages: [
            { role: 'system', content: prompt.system },
            { role: 'user', content: prompt.user },
          ],
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) return null;
      const body = await res.json();
      const text = body?.choices?.[0]?.message?.content ?? '';
      return parseRegressionPickerResponse(String(text));
    };
  }

  return null;
}

async function main() {
  const { values } = parseArgs({
    options: {
      diff: { type: 'string' },
      tests: { type: 'string' },
      count: { type: 'string', default: '5' },
      routes: { type: 'string', default: '' },
      llm: { type: 'string', default: 'auto' },
    },
  });

  if (!values.diff || !values.tests || (values.llm !== 'auto' && values.llm !== 'off')) {
    throw new Error(
      'Usage: npm run pr:select -- --diff changes.patch --tests tests.json [--count 5] [--routes /a,/b] [--llm auto|off]',
    );
  }

  const [diffText, testsRaw] = await Promise.all([
    readFile(values.diff, 'utf8'),
    readFile(values.tests, 'utf8'),
  ]);
  const parsed = JSON.parse(testsRaw);
  const rawList = Array.isArray(parsed) ? parsed : Array.isArray(parsed?.tests) ? parsed.tests : null;
  if (!rawList) throw new Error('Tests file must be a JSON array or an object with a "tests" array.');

  const savedTests = rawList.map(normalizeCandidate).filter(Boolean);
  const changedPaths = extractChangedPaths(diffText);
  const impactedRoutes = values.routes
    ? values.routes.split(',').map((r) => r.trim()).filter(Boolean)
    : [];
  const requestedRegressionCount = Number.parseInt(values.count, 10);
  if (!Number.isFinite(requestedRegressionCount) || requestedRegressionCount < 0 || requestedRegressionCount > 50) {
    throw new Error('--count must be an integer between 0 and 50.');
  }

  const result = await selectRegressionCandidatesWithLlm({
    savedTests,
    changedPaths,
    impactedRoutes,
    requestedRegressionCount,
    autoSelectFromDiff: true,
    llmPick: values.llm === 'off' ? null : createByoLlmPicker(process.env),
  });

  console.log(
    JSON.stringify(
      {
        mode: result.mode,
        changedPathsCount: changedPaths.length,
        candidatesCount: savedTests.length,
        selected: result.selectedRegression,
        rationale: result.rationale,
      },
      null,
      2,
    ),
  );
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
