// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army

import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, mkdir, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const WORKFLOW_DIR = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(WORKFLOW_DIR, "../..");
const ROOT_NODE_MODULES = join(REPO_ROOT, "node_modules");
const E2E_BIN = join(ROOT_NODE_MODULES, ".bin", "e2e");

async function listen(server) {
  await new Promise((resolveListen, rejectListen) => {
    server.once("error", rejectListen).listen(0, "127.0.0.1", resolveListen);
  });
  return `http://127.0.0.1:${server.address().port}`;
}

function runE2e({ cwd, args }) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(E2E_BIN, args, {
      cwd,
      env: { ...process.env, CI: "1", NO_COLOR: "1" },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => { stdout += chunk; });
    child.stderr.on("data", (chunk) => { stderr += chunk; });
    child.on("error", rejectRun);
    child.on("exit", (code, signal) => resolveRun({ code, signal, stdout, stderr }));
  });
}

function collectAllSteps(steps = []) {
  const out = [];
  for (const step of steps) {
    out.push(step);
  }
  return out;
}

assert.ok(existsSync(E2E_BIN), `Missing e2e CLI binary at ${E2E_BIN}`);

let projectSeq = 0;
let integrationsBroken = false;
let omittedSuffixHits = 0;
const projects = new Map();
const createdIds = [];
const deletedIds = [];

const fixtureServer = createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://127.0.0.1");
  const cookie = req.headers.cookie ?? "";
  const isAuthedCookie = /(?:^|;\s*)sid=qa-session-1(?:;|$)/.test(cookie);
  const isAuthedToken = req.headers["x-qa-auth"] === "tok_local_1";

  if (req.method === "GET" && url.pathname === "/login") {
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><title>Sign in</title><body>
      <h1>Staging Sign-in</h1>
      <button id="sign-in-btn" type="button">Sign in as Staging Account</button>
      <script>
        document.getElementById("sign-in-btn").addEventListener("click", async () => {
          const r = await fetch("/api/login", { method: "POST" });
          if (r.ok) window.location.href = "/workspace";
        });
      </script>
    </body></html>`);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/login") {
    res.writeHead(200, {
      "content-type": "application/json",
      "set-cookie": "sid=qa-session-1; HttpOnly; Path=/",
    });
    res.end(JSON.stringify({ ok: true, workspaceId: "wsp_local_1" }));
    return;
  }

  if (req.method === "GET" && url.pathname === "/workspace") {
    if (!isAuthedCookie) {
      res.writeHead(302, { location: "/login" });
      res.end();
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    res.end(`<!doctype html><html lang="en"><title>PR Testing Workspace</title><body>
      <h1>PR Testing Workspace</h1>
      <button id="create-project" type="button">Create Project</button>
      <div id="project-output"></div>
      <script>
        document.getElementById("create-project").addEventListener("click", async () => {
          const r = await fetch("/api/projects", { method: "POST" });
          const data = await r.json();
          const out = document.getElementById("project-output");
          out.innerHTML = '<div id="created-project" data-project-id="' + data.id + '" data-workspace-id="' + data.workspaceId + '">Created ' + data.id + '</div>';
        });
      </script>
    </body></html>`);
    return;
  }

  if (req.method === "POST" && url.pathname === "/api/projects") {
    if (!isAuthedCookie) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthenticated" }));
      return;
    }
    const id = `prj_local_${++projectSeq}`;
    const record = { id, workspaceId: "wsp_local_1", name: `Temp ${id}` };
    projects.set(id, record);
    createdIds.push(id);
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify(record));
    return;
  }

  const projectMatch = /^\/api\/projects\/([^/]+)$/.exec(url.pathname);
  if (projectMatch) {
    const id = decodeURIComponent(projectMatch[1]);
    // Require explicit x-qa-auth header so test proves e2e request does not silently rely on browser cookies.
    if (!isAuthedToken) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "missing explicit x-qa-auth header" }));
      return;
    }
    if (req.method === "GET") {
      const record = projects.get(id);
      if (!record) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(record));
      return;
    }
    if (req.method === "DELETE") {
      const existed = projects.delete(id);
      if (!existed) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "not found" }));
        return;
      }
      deletedIds.push(id);
      res.writeHead(204);
      res.end();
      return;
    }
  }

  const suffixMatch = /^\/api\/projects\/([^/]+)\/generate-first-test$/.exec(url.pathname);
  if (req.method === "POST" && suffixMatch) {
    omittedSuffixHits++;
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true }));
    return;
  }

  const integrationsMatch = /^\/projects\/([^/]+)\/integrations$/.exec(url.pathname);
  if (req.method === "GET" && integrationsMatch) {
    if (!isAuthedCookie) {
      res.writeHead(302, { location: "/login" });
      res.end();
      return;
    }
    const id = decodeURIComponent(integrationsMatch[1]);
    if (!projects.has(id)) {
      res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
      res.end("<!doctype html><html><body><h1>Project Not Found</h1></body></html>");
      return;
    }
    res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
    if (integrationsBroken) {
      res.end(`<!doctype html><html lang="en"><title>Broken</title><body>
        <h1>Service Unavailable</h1>
        <p data-project-id="wrong-id">Integrations failed to render for ${id}</p>
      </body></html>`);
      return;
    }
    res.end(`<!doctype html><html lang="en"><title>Integrations</title><body>
      <h1>Integrations</h1>
      <p data-project-id="${id}">GitHub and Slack configured for ${id}</p>
    </body></html>`);
    return;
  }

  res.writeHead(404, { "content-type": "text/plain" });
  res.end("Not found");
});

const origin = await listen(fixtureServer);
const tempDir = await mkdtemp(join(tmpdir(), "qa-e2e-handoff-primitives-"));

try {
  await symlink(ROOT_NODE_MODULES, join(tempDir, "node_modules"), "dir");
  await mkdir(join(tempDir, "tests"), { recursive: true });

  await writeFile(
    join(tempDir, "e2e.config.ts"),
    `import { defineConfig } from 'e2e';
import { web } from '@e2e-dev/web';

export default defineConfig({
  targets: [
    {
      name: 'web-chromium',
      engine: web(),
      app: { url: ${JSON.stringify(origin)} },
    },
  ],
  timeout: 60_000,
  actionTimeout: 10_000,
  assertionTimeout: 4_000,
  workers: 1,
  retries: 0,
  video: 'off',
});
`,
    "utf8",
  );

  await writeFile(
    join(tempDir, "tests", "handoff.e2e.ts"),
    `import { expect } from 'e2e';
import { test as base } from '@e2e-dev/web';

export interface VerifiedProjectHandoff {
  projectId: string;
  workspaceId: string;
}

base.setup('authenticate staging account', { sessions: ['signed-in'] }, async ({ app, screen, session }) => {
  await app.open('/login');
  await screen.getByRole('button', 'Sign in as Staging Account').tap();
  await expect(screen.getByRole('button', 'Create Project')).toBeVisible();
  await session.save('signed-in');
});

const handoffTest = base.extend<{ handoff: VerifiedProjectHandoff }>({
  handoff: async ({ app, browser, request, screen }, use) => {
    const verified = await base.step<VerifiedProjectHandoff>('Used Onboard a new Project, Steps 1–4', async () => {
      await app.open('/workspace');
      await screen.getByRole('button', 'Create Project').tap();
      const createdNode = browser.locator('#created-project');
      await expect(createdNode).toBeVisible();
      const projectId = await createdNode.getAttribute('data-project-id');
      if (!projectId) throw new Error('Missing created data-project-id attribute');

      const readback = await request.get('/api/projects/' + encodeURIComponent(projectId), {
        headers: { 'x-qa-auth': 'tok_local_1' },
      });
      if (readback.status !== 200) {
        throw new Error('Authenticated API readback failed with status ' + readback.status);
      }
      const record = await readback.json<{ id: string; workspaceId: string }>();
      if (record.id !== projectId || record.workspaceId !== 'wsp_local_1') {
        throw new Error('Readback identity mismatch: ' + JSON.stringify(record));
      }
      return { projectId: record.id, workspaceId: record.workspaceId };
    });

    try {
      await use(verified);
    } finally {
      await base.step('Teardown Run-owned Project', async () => {
        const deleted = await request.delete('/api/projects/' + encodeURIComponent(verified.projectId), {
          headers: { 'x-qa-auth': 'tok_local_1' },
        });
        if (deleted.status !== 204) {
          throw new Error('Cleanup failed with status ' + deleted.status);
        }
      });
    }
  },
});

handoffTest('Open Project Integrations', { session: 'signed-in' }, async ({ app, browser, handoff, screen }) => {
  await base.step('Open Project Integrations', async () => {
    await app.open('/projects/' + encodeURIComponent(handoff.projectId) + '/integrations');
    await expect(screen.getByRole('heading', 'Integrations')).toBeVisible();
    await expect(browser.locator('[data-project-id="' + handoff.projectId + '"]')).toBeVisible();
  });
});
`,
    "utf8",
  );

  // Case 1: Passing journey with setup session, nested test.step<T>(), authenticated request readback, and reverse teardown.
  integrationsBroken = false;
  const passOutDir = join(tempDir, "out-pass");
  const passResult = await runE2e({
    cwd: tempDir,
    args: ["run", "--output", passOutDir, "--reporter", "json", "tests/handoff.e2e.ts"],
  });
  assert.equal(passResult.code, 0, `Expected pass run exit code 0, got ${passResult.code}\nSTDOUT:\n${passResult.stdout}\nSTDERR:\n${passResult.stderr}`);

  const passReport = JSON.parse(await readFile(join(passOutDir, "report.json"), "utf8"));
  assert.equal(passReport.run?.runner?.version, "0.26.1", `Expected runner 0.26.1, got ${passReport.run?.runner?.version}`);
  const passSetup = (passReport.run?.results ?? []).find((r) => r.kind === "setup" && r.titlePath?.at(-1) === "authenticate staging account");
  assert.ok(passSetup && passSetup.status === "passed", `Expected setup session test to pass, got results: ${JSON.stringify((passReport.run?.results ?? []).map((r) => ({ kind: r.kind, titlePath: r.titlePath, status: r.status })))}`);
  const passConsumer = (passReport.run?.results ?? []).find((r) => r.kind === "test" && r.titlePath?.at(-1) === "Open Project Integrations");
  assert.ok(passConsumer, "Expected Open Project Integrations result in pass report");
  assert.equal(passConsumer.status, "passed");

  const passSteps = collectAllSteps(passConsumer.attempts?.[0]?.steps ?? []);
  const setupStep = passSteps.find((s) => s.label === "Used Onboard a new Project, Steps 1–4");
  const consumerStep = passSteps.find((s) => s.label === "Open Project Integrations");
  const teardownStep = passSteps.find((s) => s.label === "Teardown Run-owned Project");
  assert.ok(setupStep && setupStep.kind === "step" && setupStep.status === "passed", `Expected passing nested setup step, got ${JSON.stringify(passSteps)}`);
  assert.ok(consumerStep && consumerStep.kind === "step" && consumerStep.status === "passed", "Expected passing nested consumer step");
  assert.ok(teardownStep && teardownStep.kind === "step" && teardownStep.status === "passed", "Expected passing teardown step");
  assert.ok(passSteps.some((s) => s.parent === setupStep.index), "Expected child steps nested under Used Onboard a new Project, Steps 1–4");

  assert.equal(omittedSuffixHits, 0, "Expected Step 5 (/generate-first-test) never to execute");
  assert.deepEqual(createdIds, ["prj_local_1"]);
  assert.deepEqual(deletedIds, ["prj_local_1"]);
  assert.equal(projects.size, 0, "Expected zero lingering Projects after passing run teardown");

  // Case 2: Broken Integrations assertion must fail truthfully while still tearing down the Run-owned Project.
  integrationsBroken = true;
  const failOutDir = join(tempDir, "out-fail");
  const failResult = await runE2e({
    cwd: tempDir,
    args: ["run", "--output", failOutDir, "--reporter", "json", "tests/handoff.e2e.ts"],
  });
  assert.notEqual(failResult.code, 0, "Expected broken Integrations target to fail");

  const failReport = JSON.parse(await readFile(join(failOutDir, "report.json"), "utf8"));
  const failConsumer = (failReport.run?.results ?? []).find((r) => r.kind === "test" && r.titlePath?.at(-1) === "Open Project Integrations");
  assert.ok(failConsumer, "Expected Open Project Integrations result in fail report");
  assert.equal(failConsumer.status, "failed");

  const failSteps = collectAllSteps(failConsumer.attempts?.[0]?.steps ?? []);
  const failSetupStep = failSteps.find((s) => s.label === "Used Onboard a new Project, Steps 1–4");
  const failConsumerStep = failSteps.find((s) => s.label === "Open Project Integrations");
  const failTeardownStep = failSteps.find((s) => s.label === "Teardown Run-owned Project");
  assert.ok(failSetupStep && failSetupStep.status === "passed", "Expected setup step to pass before consumer failure");
  assert.ok(failConsumerStep && failConsumerStep.status === "failed", "Expected consumer Integrations step to fail truthfully");
  assert.ok(failTeardownStep && failTeardownStep.status === "passed", "Expected fixture teardown to run even after consumer failure");

  assert.equal(omittedSuffixHits, 0, "Expected Step 5 never to execute even on failure");
  assert.deepEqual(createdIds, ["prj_local_1", "prj_local_2"]);
  assert.deepEqual(deletedIds, ["prj_local_1", "prj_local_2"]);
  assert.equal(projects.size, 0, "Expected zero lingering Projects after failed run teardown");

  console.log("Verified e2e@0.26.1 test.setup/session.save, test.extend reverse teardown on pass & fail, test.step<T>() hierarchy, and authenticated request readback.");
} finally {
  fixtureServer.closeAllConnections();
  await new Promise((done) => fixtureServer.close(done));
  await rm(tempDir, { recursive: true, force: true });
}
