// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { once } from "node:events";
import { PGlite } from "@electric-sql/pglite";
import { createApiServer } from "../http.mjs";
import { openStore } from "../store.mjs";

const fixture = async (name) => JSON.parse(await readFile(new URL(import.meta.resolve("@qa-army/contracts/examples/" + name + ".json")), "utf8"));
const digest = (v) => createHash("sha256").update(v).digest("hex");

test("Workspace Memory and Test Accounts share across Projects while isolating Project-only records and foreign Workspaces", async (t) => {
  const store = await openStore({ pglite: new PGlite() });
  const workspaceId = "wsp-" + randomUUID();
  const otherWorkspaceId = "wsp-" + randomUUID();
  const servers = [];
  t.after(async () => {
    for (const s of servers) await new Promise((r) => s.close(r));
    await store.close();
  });
  async function serve(scope) {
    const server = createApiServer({ store, workspaceId: scope });
    servers.push(server);
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    const base = "http://127.0.0.1:" + server.address().port;
    return async function request(method, path, expected, data) {
      const res = await fetch(base + path, {
        method,
        headers: { "content-type": "application/json" },
        body: data === undefined ? undefined : JSON.stringify(data),
        signal: AbortSignal.timeout(5000),
      });
      const body = await res.json();
      assert.equal(res.status, expected, JSON.stringify(body));
      return body;
    };
  }

  const req = await serve(workspaceId);
  const otherReq = await serve(otherWorkspaceId);
  const ws = "/v1/workspaces/" + workspaceId;
  await req("PUT", ws, 200, { id: workspaceId, name: "Multi-app Product" });
  await otherReq("PUT", "/v1/workspaces/" + otherWorkspaceId, 200, { id: otherWorkspaceId, name: "Foreign" });

  const projectA = { id: "web-app", workspaceId, name: "Web App", origin: "https://web.example.test" };
  const projectB = { id: "mac-app", workspaceId, name: "Mac App", origin: "https://mac.example.test" };
  await req("PUT", ws + "/projects/" + projectA.id, 200, projectA);
  await req("PUT", ws + "/projects/" + projectB.id, 200, projectB);

  // 1. Save Workspace-scoped Memory and Project A-only Memory.
  const wsMem = {
    id: "mem-ws-refund",
    workspaceId,
    scope: "workspace",
    revision: 1,
    state: "approved",
    text: "Admins can always issue full refunds.",
    sources: [],
  };
  await req("PUT", ws + "/memory/" + wsMem.id + "/versions/1", 200, wsMem);

  const projAMem = {
    id: "mem-web-nav",
    workspaceId,
    projectId: projectA.id,
    scope: "project",
    revision: 1,
    state: "approved",
    text: "Click the top-right gear icon in the Web header.",
    sources: [],
  };
  await req("PUT", ws + "/projects/" + projectA.id + "/memory/" + projAMem.id + "/versions/1", 200, projAMem);

  // Project A sees both; Project B sees only Workspace Memory; Workspace endpoint lists all.
  const memA = await req("GET", ws + "/projects/" + projectA.id + "/memory", 200);
  const memB = await req("GET", ws + "/projects/" + projectB.id + "/memory", 200);
  const memW = await req("GET", ws + "/memory", 200);
  assert.deepEqual(memA.map((m) => m.id).sort(), ["mem-web-nav", "mem-ws-refund"]);
  assert.deepEqual(memB.map((m) => m.id), ["mem-ws-refund"]);
  assert.deepEqual(memW.map((m) => m.id).sort(), ["mem-web-nav", "mem-ws-refund"]);
  assert.deepEqual((await req("GET", ws + "/memory/eligible-facts", 200)).map((m) => m.id), ["mem-ws-refund"]);

  // Both Project A and Project B can pin Workspace Memory and admit Runs.
  const engines = await req("GET", "/v1/engines", 200);
  const admissionTemplate = await fixture("admission");
  const makeTest = (proj, memPins, testAccountId) => {
    const src = { url: proj.origin + "/", excerpt: "OK", digest: digest("OK"), observedAt: "2026-10-01T00:00:00Z" };
    return {
      id: "test-" + proj.id,
      workspaceId,
      projectId: proj.id,
      revision: 1,
      name: "Check " + proj.name,
      steps: [{ id: "step-1", label: "Check home", url: proj.origin + "/", expectedText: "OK", source: src }],
      memoryRevisions: memPins,
      contextDigest: digest(proj.id + ":" + JSON.stringify(memPins)),
      ...(testAccountId ? { testAccountId } : {}),
    };
  };

  // Project B pinning Project A's memory is rejected at admission.
  const testBBadPin = makeTest(projectB, [{ id: projAMem.id, revision: 1 }]);
  await req("PUT", ws + "/projects/" + projectB.id + "/tests/" + testBBadPin.id + "/versions/1", 200, testBBadPin);
  await req("POST", ws + "/projects/" + projectB.id + "/runs", 409, {
    ...admissionTemplate,
    workspaceId,
    projectId: projectB.id,
    testId: testBBadPin.id,
    testRevision: 1,
    contextDigest: testBBadPin.contextDigest,
    memoryRevisions: testBBadPin.memoryRevisions,
    candidate: { ...admissionTemplate.candidate, previewUrl: projectB.origin + "/" },
    engine: engines[0],
    idempotencyKey: "bad-pin-b",
  });

  // 2. Save Workspace Test Account and Project A-only Test Account.
  const wsAccountId = "tac_" + "1".repeat(32);
  const projAAccountId = "tac_" + "2".repeat(32);
  await req("PUT", ws + "/test-accounts/" + wsAccountId, 200, {
    id: wsAccountId,
    workspaceId,
    scope: "workspace",
    name: "Shared Admin",
    loginUrl: "https://auth.example.test/login",
    allowedOrigins: ["https://auth.example.test"],
    usernameLabel: "Email",
    passwordLabel: "Password",
    submitLabel: "Sign in",
    identityText: "Signed in",
  });
  await req("PUT", ws + "/projects/" + projectA.id + "/test-accounts/" + projAAccountId, 200, {
    id: projAAccountId,
    workspaceId,
    projectId: projectA.id,
    scope: "project",
    name: "Web Only",
    loginUrl: projectA.origin + "/login",
    allowedOrigins: [projectA.origin],
    usernameLabel: "Email",
    passwordLabel: "Password",
    submitLabel: "Sign in",
    identityText: "Signed in",
  });

  assert.deepEqual((await req("GET", ws + "/projects/" + projectA.id + "/test-accounts", 200)).map((a) => a.id).sort(), [wsAccountId, projAAccountId]);
  assert.deepEqual((await req("GET", ws + "/projects/" + projectB.id + "/test-accounts", 200)).map((a) => a.id), [wsAccountId]);
  assert.deepEqual((await req("GET", ws + "/test-accounts", 200)).map((a) => a.id).sort(), [wsAccountId, projAAccountId]);

  // Project B cannot bind Project A-only Test Account.
  const testBWithProjAAccount = makeTest(projectB, [{ id: wsMem.id, revision: 1 }], projAAccountId);
  testBWithProjAAccount.id = "test-b-bad-acct";
  await req("PUT", ws + "/projects/" + projectB.id + "/tests/" + testBWithProjAAccount.id + "/versions/1", 404, testBWithProjAAccount);

  // Project A and Project B can both bind the Workspace Test Account + Workspace Memory and admit Runs.
  for (const proj of [projectA, projectB]) {
    const t = makeTest(proj, [{ id: wsMem.id, revision: 1 }], wsAccountId);
    t.id = "shared-" + proj.id;
    await req("PUT", ws + "/projects/" + proj.id + "/tests/" + t.id + "/versions/1", 200, t);
    const run = await req("POST", ws + "/projects/" + proj.id + "/runs", 202, {
      ...admissionTemplate,
      workspaceId,
      projectId: proj.id,
      testId: t.id,
      testRevision: 1,
      contextDigest: t.contextDigest,
      memoryRevisions: t.memoryRevisions,
      testAccountId: wsAccountId,
      candidate: { ...admissionTemplate.candidate, previewUrl: proj.origin + "/" },
      engine: engines[0],
      idempotencyKey: "shared-" + proj.id,
    });
    assert.equal(run.state, "queued");
  }

  // 3. Cross-scope Memory ID collision returns 409 Conflict (never 500).
  await req("PUT", ws + "/projects/" + projectA.id + "/memory/" + wsMem.id + "/versions/1", 409, {
    ...wsMem,
    projectId: projectA.id,
    scope: "project",
  });
  await req("PUT", ws + "/memory/" + projAMem.id + "/versions/1", 409, {
    id: projAMem.id,
    workspaceId,
    scope: "workspace",
    revision: 1,
    state: "approved",
    text: projAMem.text,
    sources: [],
  });

  // 3b. Workspace Memory context returns memories, accounts, slim tests (without steps), and provenanceRunProjects.
  const ctx = await req("GET", ws + "/memory/context", 200);
  assert.deepEqual(ctx.memories, await req("GET", ws + "/memory", 200));
  assert.deepEqual(ctx.testAccounts, await req("GET", ws + "/test-accounts", 200));
  const fullTestsA = await req("GET", ws + "/projects/" + projectA.id + "/tests", 200);
  const fullTestsB = await req("GET", ws + "/projects/" + projectB.id + "/tests", 200);
  const expectedSlim = [...fullTestsA, ...fullTestsB]
    .sort((a, b) => a.projectId.localeCompare(b.projectId) || a.id.localeCompare(b.id) || b.revision - a.revision)
    .map(({ id, projectId: pid, revision, name, memoryRevisions, testAccountId }) => ({
      id, projectId: pid, revision, name, memoryRevisions, ...(testAccountId ? { testAccountId } : {}),
    }));
  assert.deepEqual(ctx.tests, expectedSlim);
  for (const item of ctx.tests) assert.equal("steps" in item, false);
  assert.deepEqual(ctx.provenanceRunProjects, {});

  // Empty Workspace returns empty arrays cleanly.
  const emptyCtx = await otherReq("GET", "/v1/workspaces/" + otherWorkspaceId + "/memory/context", 200);
  assert.deepEqual(emptyCtx, { memories: [], testAccounts: [], tests: [], provenanceRunProjects: {} });

  // 4. Cross-Workspace access and Workspace-revoking a Project-scoped account are rejected with 404.
  await otherReq("GET", ws + "/memory", 404);
  await otherReq("GET", ws + "/memory/context", 404);
  await otherReq("GET", ws + "/test-accounts", 404);
  await req("DELETE", ws + "/test-accounts/" + projAAccountId, 404);
  await otherReq("DELETE", ws + "/test-accounts/" + wsAccountId, 404);
});

test("schema.sql upgrades legacy schemas where two Projects share Memory or Test Account IDs and preserves independent saves/resaves", async (t) => {
  const pglite = new PGlite();
  t.after(async () => {
    await pglite.close();
  });
  await pglite.exec(`
    CREATE TABLE qa_workspaces (id text PRIMARY KEY, document jsonb NOT NULL);
    CREATE TABLE qa_projects (workspace_id text REFERENCES qa_workspaces(id), id text NOT NULL, document jsonb NOT NULL, PRIMARY KEY (workspace_id, id));
    CREATE TABLE qa_tests (workspace_id text NOT NULL, project_id text NOT NULL, id text NOT NULL, revision bigint NOT NULL CHECK (revision > 0), document jsonb NOT NULL, PRIMARY KEY (workspace_id, project_id, id, revision), FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id));
    CREATE TABLE qa_memory (workspace_id text NOT NULL REFERENCES qa_workspaces(id), project_id text NOT NULL, id text NOT NULL, revision bigint NOT NULL CHECK (revision > 0), document jsonb NOT NULL, PRIMARY KEY (workspace_id, project_id, id, revision), FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id));
    CREATE TABLE qa_test_accounts (workspace_id text NOT NULL REFERENCES qa_workspaces(id), project_id text NOT NULL, id text NOT NULL, document jsonb NOT NULL, revoked boolean NOT NULL DEFAULT false, PRIMARY KEY (workspace_id, project_id, id), FOREIGN KEY (workspace_id, project_id) REFERENCES qa_projects(workspace_id, id));
    INSERT INTO qa_workspaces(id, document) VALUES ('wsp_1', '{"id":"wsp_1","name":"Legacy"}');
    INSERT INTO qa_projects(workspace_id, id, document) VALUES
      ('wsp_1', 'prj_a', '{"id":"prj_a","workspaceId":"wsp_1","name":"A","origin":"https://a.example.test"}'),
      ('wsp_1', 'prj_b', '{"id":"prj_b","workspaceId":"wsp_1","name":"B","origin":"https://b.example.test"}');
    INSERT INTO qa_memory(workspace_id, project_id, id, revision, document) VALUES
      ('wsp_1', 'prj_a', 'shared-mem', 1, '{"id":"shared-mem","workspaceId":"wsp_1","projectId":"prj_a","revision":1,"state":"approved","text":"A","sources":[]}'),
      ('wsp_1', 'prj_b', 'shared-mem', 1, '{"id":"shared-mem","workspaceId":"wsp_1","projectId":"prj_b","revision":1,"state":"approved","text":"B","sources":[]}');
    INSERT INTO qa_test_accounts(workspace_id, project_id, id, document) VALUES
      ('wsp_1', 'prj_a', 'tac_11111111111111111111111111111111', '{"id":"tac_11111111111111111111111111111111","workspaceId":"wsp_1","projectId":"prj_a","name":"A","loginUrl":"https://a.example.test/login","allowedOrigins":["https://a.example.test"],"usernameLabel":"Email","passwordLabel":"Password","submitLabel":"Sign in","identityText":"Signed in"}'),
      ('wsp_1', 'prj_b', 'tac_11111111111111111111111111111111', '{"id":"tac_11111111111111111111111111111111","workspaceId":"wsp_1","projectId":"prj_b","name":"B","loginUrl":"https://b.example.test/login","allowedOrigins":["https://b.example.test"],"usernameLabel":"Email","passwordLabel":"Password","submitLabel":"Sign in","identityText":"Signed in"}');
  `);

  const store = await openStore({ pglite });
  const { rows: memRows } = await store.query("SELECT project_id FROM qa_memory WHERE workspace_id='wsp_1' AND id='shared-mem' ORDER BY project_id");
  const { rows: acctRows } = await store.query("SELECT project_id FROM qa_test_accounts WHERE workspace_id='wsp_1' AND id='tac_11111111111111111111111111111111' ORDER BY project_id");
  assert.deepEqual(memRows.map((r) => r.project_id), ["prj_a", "prj_b"]);
  assert.deepEqual(acctRows.map((r) => r.project_id), ["prj_a", "prj_b"]);

  const server = createApiServer({ store, workspaceId: "wsp_1" });
  t.after(async () => new Promise((r) => server.close(r)));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const req = async (method, path, expected, data) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: JSON.stringify(data),
    });
    const body = await res.json();
    assert.equal(res.status, expected, JSON.stringify(body));
    return body;
  };
  // Idempotent resave and rev-2 advance work independently in prj_a and prj_b for shared memory ID.
  await req("PUT", "/v1/workspaces/wsp_1/projects/prj_a/memory/shared-mem/versions/1", 200, {
    id: "shared-mem", workspaceId: "wsp_1", projectId: "prj_a", revision: 1, state: "approved", text: "A", sources: [],
  });
  await req("PUT", "/v1/workspaces/wsp_1/projects/prj_b/memory/shared-mem/versions/2", 200, {
    id: "shared-mem", workspaceId: "wsp_1", projectId: "prj_b", revision: 2, state: "approved", text: "B v2", sources: [],
  });
  // Idempotent resave succeeds for migrated Project Test Account even when prj_b shares the same ID.
  await req("PUT", "/v1/workspaces/wsp_1/projects/prj_a/test-accounts/tac_11111111111111111111111111111111", 200, {
    id: "tac_11111111111111111111111111111111", workspaceId: "wsp_1", projectId: "prj_a", name: "A",
    loginUrl: "https://a.example.test/login", allowedOrigins: ["https://a.example.test"],
    usernameLabel: "Email", passwordLabel: "Password", submitLabel: "Sign in", identityText: "Signed in",
  });
});

test("Memory persists userPersona, intentLayer, and flows while rejecting credentials and approval mutations", async (t) => {
  const store = await openStore({ pglite: new PGlite() });
  const workspaceId = "wsp-" + randomUUID();
  const server = createApiServer({ store, workspaceId });
  t.after(async () => {
    await new Promise((r) => server.close(r));
    await store.close();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const req = async (method, path, expected, data) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: data === undefined ? undefined : JSON.stringify(data),
    });
    const body = await res.json();
    assert.equal(res.status, expected, JSON.stringify(body));
    return body;
  };
  await req("PUT", `/v1/workspaces/${workspaceId}`, 200, { id: workspaceId, name: "Multi-vertical" });
  await req("PUT", `/v1/workspaces/${workspaceId}/projects/native-app`, 200, {
    id: "native-app", workspaceId, name: "Patient Portal", origin: "https://portal.example.test",
  });

  const proposed = {
    id: "mem-persona-flow",
    workspaceId,
    projectId: "native-app",
    scope: "project",
    revision: 1,
    state: "proposed",
    text: "Clinicians must confirm allergy alerts before signing prescriptions.",
    userPersona: "Attending Clinician",
    intentLayer: "business_intent",
    flows: ["Review patient chart", "Sign prescription"],
    sources: [],
  };
  const saved = await req("PUT", `/v1/workspaces/${workspaceId}/projects/native-app/memory/${proposed.id}/versions/1`, 200, proposed);
  assert.equal(saved.userPersona, "Attending Clinician");
  assert.equal(saved.intentLayer, "business_intent");
  assert.deepEqual(saved.flows, ["Review patient chart", "Sign prescription"]);

  // Approval cannot silently alter userPersona, intentLayer, or flows.
  await req("PUT", `/v1/workspaces/${workspaceId}/projects/native-app/memory/${proposed.id}/versions/2`, 422, {
    ...proposed,
    revision: 2,
    state: "approved",
    userPersona: "Different Persona",
  });

  // Approval with exact metadata succeeds.
  const approved = await req("PUT", `/v1/workspaces/${workspaceId}/projects/native-app/memory/${proposed.id}/versions/2`, 200, {
    ...proposed,
    revision: 2,
    state: "approved",
  });
  assert.equal(approved.state, "approved");

  // Credentials in userPersona or flows are rejected.
  await req("PUT", `/v1/workspaces/${workspaceId}/projects/native-app/memory/mem-bad-persona/versions/1`, 422, {
    id: "mem-bad-persona",
    workspaceId,
    projectId: "native-app",
    revision: 1,
    state: "proposed",
    text: "Valid text",
    userPersona: "Bearer supersecret-token-value",
    sources: [],
  });
  await req("PUT", `/v1/workspaces/${workspaceId}/projects/native-app/memory/mem-bad-flow/versions/1`, 422, {
    id: "mem-bad-flow",
    workspaceId,
    projectId: "native-app",
    revision: 1,
    state: "proposed",
    text: "Valid text",
    flows: ["password=mysecretvalue"],
    sources: [],
  });
});
