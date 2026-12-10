// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import test from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { PGlite } from "@electric-sql/pglite";
import { createApiServer } from "../http.mjs";
import { openStore } from "../store.mjs";

const DIGEST = "2222222222222222222222222222222222222222222222222222222222222222";

function stepDef(id, label, origin, expectedText) {
  return {
    id,
    label,
    url: origin + "/workspace",
    expectedText,
    source: { url: origin + "/workspace", excerpt: expectedText, digest: DIGEST, observedAt: "2026-01-01T12:00:00Z" },
  };
}

test("POST handoff-preview and GET handoff-mappings persist, revalidate, invalidate on source edit, and isolate Workspaces", async (t) => {
  const connectionString = process.env.QA_ARMY_E2E_DATABASE_URL;
  const store = await openStore(connectionString ? { connectionString } : { pglite: new PGlite() });
  const workspaceId = "wsp-" + randomUUID();
  const projectId = "prj-app-" + randomUUID().slice(0, 8);
  const origin = "https://preview.example.test";
  const servers = [];
  t.after(async () => {
    for (const s of servers) await new Promise((resolve) => s.close(resolve));
    await store.close();
  });

  async function serve(scope) {
    const server = createApiServer({ store, workspaceId: scope });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    return async (method, path, expectedStatus, data) => {
      const res = await fetch(base + path, {
        method,
        headers: data === undefined ? {} : { "content-type": "application/json" },
        body: data === undefined ? undefined : JSON.stringify(data),
        signal: AbortSignal.timeout(5000),
      });
      const json = await res.json();
      assert.equal(res.status, expectedStatus, JSON.stringify(json));
      return json;
    };
  }

  const api = await serve(workspaceId);
  const wsPath = `/v1/workspaces/${workspaceId}`;
  const prjPath = `${wsPath}/projects/${projectId}`;

  await api("PUT", wsPath, 200, { id: workspaceId, name: "Step Handoff Workspace" });
  await api("PUT", prjPath, 200, { id: projectId, workspaceId, name: "Target App", origin });

  await api("PUT", `${prjPath}/tests/tst-onboard/versions/1`, 200, {
    id: "tst-onboard",
    workspaceId,
    projectId,
    revision: 1,
    name: "Onboard a new Project",
    contextDigest: DIGEST,
    steps: [
      stepDef("s1", "Sign in as Staging account", origin, "Signed in"),
      stepDef("s2", "Open Workspace", origin, "Workspace visible"),
      stepDef("s3", "Create a Project", origin, "Project form submitted"),
      stepDef("s4", "Verify the new Project is visible with ID and Workspace", origin, "Project ID visible in Workspace"),
      stepDef("s5", "Generate the first Test", origin, "Generated Test"),
    ],
    memoryRevisions: [],
  });

  await api("PUT", `${prjPath}/tests/tst-integrations/versions/1`, 200, {
    id: "tst-integrations",
    workspaceId,
    projectId,
    revision: 1,
    name: "Open Project Integrations",
    contextDigest: DIGEST,
    steps: [
      stepDef("c1", "Open Integrations for existing Project", origin, "Integrations heading"),
    ],
    memoryRevisions: [],
  });

  // Preview resolves and persists active mapping truncating suffix Step 5.
  const preview1 = await api("POST", `${prjPath}/tests/tst-integrations/handoff-preview`, 200, {});
  assert.equal(preview1.status, "RESOLVED");
  assert.equal(preview1.mapping.sourceTestId, "tst-onboard");
  assert.equal(preview1.mapping.includedStepOrdinalEnd, 4);
  assert.deepEqual(preview1.mapping.omittedStepIds, ["s5"]);

  const listed = await api("GET", `${prjPath}/tests/tst-integrations/handoff-mappings`, 200);
  assert.equal(listed.items.length, 1);
  assert.equal(listed.items[0].mappingId, preview1.mapping.mappingId);

  // Editing source Test version removes the verifying assert -> invalidates active mapping.
  await api("PUT", `${prjPath}/tests/tst-onboard/versions/2`, 200, {
    id: "tst-onboard",
    workspaceId,
    projectId,
    revision: 2,
    name: "Onboard a new Project",
    contextDigest: DIGEST,
    steps: [
      stepDef("s1", "Sign in as Staging account", origin, "Signed in"),
      stepDef("s3", "Click Create Project", origin, "Clicked"),
    ],
    memoryRevisions: [],
  });

  const preview2 = await api("POST", `${prjPath}/tests/tst-integrations/handoff-preview`, 200, {});
  assert.equal(preview2.status, "PREREQUISITE_UNMET");

  // Foreign Workspace cannot access this Project's mappings or preview.
  const other = await serve("wsp-other-" + randomUUID());
  await other("GET", `${prjPath}/tests/tst-integrations/handoff-mappings`, 404);
  await other("POST", `${prjPath}/tests/tst-integrations/handoff-preview`, 404, {});
});
