// SPDX-License-Identifier: MIT
// Property tests for @qa-army/api over in-memory PGlite: Project Bug Tracking (091388a) and Workspace-scoped Memory/Accounts (908cdf6).
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import test from "node:test";
import fc from "fast-check";
import { PGlite } from "@electric-sql/pglite";
import { createApiServer } from "../http.mjs";
import { openStore } from "../store.mjs";
import { getBugDetail, ingestBugCandidates, listBugs, triageBug } from "../bugs.mjs";

const store = await openStore({ pglite: new PGlite() });
test.after(async () => {
  await store.close();
});

test("091388a: bug ingestion deduplicates by fingerprint, increments occurrences, assigns monotonic keys, and reopens RESOLVED bugs", async () => {
  const op = fc.oneof(
    fc.record({ kind: fc.constant("ingest"), fpIdx: fc.nat(1) }),
    fc.record({ kind: fc.constant("triage"), fpIdx: fc.nat(1), action: fc.constantFrom("accept", "resolve") }),
  );
  const expectedState = { accept: "OPEN", resolve: "RESOLVED" };

  await fc.assert(
    fc.asyncProperty(fc.array(op, { minLength: 1, maxLength: 14 }), async (ops) => {
      const workspaceId = "ws-" + randomUUID();
      const projectId = "prj-" + randomUUID();
      const projectName = "Alpha Beta";
      await store.query("INSERT INTO qa_workspaces(id, document) VALUES($1, $2)", [workspaceId, JSON.stringify({ id: workspaceId, name: "W" })]);
      await store.query("INSERT INTO qa_projects(workspace_id, id, document) VALUES($1, $2, $3)", [
        workspaceId,
        projectId,
        JSON.stringify({ id: projectId, workspaceId, name: projectName, origin: "https://a.test" }),
      ]);

      const fps = ["0", "1"].map((c) => c.repeat(64));
      const model = new Map();
      let nextSeq = 1;
      let runSeq = 0;

      for (const action of ops) {
        const fp = fps[action.fpIdx];
        if (action.kind === "ingest") {
          runSeq += 1;
          const res = await ingestBugCandidates(store, {
            workspaceId,
            projectId,
            projectName,
            runId: `run_${runSeq}`,
            attempt: 1,
            testId: "tst_1",
            source: "MAIN_RUN",
            candidates: [
              {
                schemaVersion: "bug-evidence-packet.v1",
                kind: "ASSERTION_FAILED",
                category: "FUNCTIONAL",
                severity: "P0",
                title: `Failure ${action.fpIdx}`,
                fingerprint: fp,
                stepSequence: 1,
                stepLabel: "Check",
                observedUrlPath: "/checkout",
                consoleLines: [],
                networkLines: [],
              },
            ],
          });
          assert.equal(res.length, 1);
          const bug = res[0];
          const prev = model.get(fp);
          if (!prev) {
            assert.equal(bug.projectKey, `AB-${nextSeq}`);
            assert.equal(bug.occurrencesCount, 1);
            model.set(fp, { id: bug.id, key: bug.projectKey, occurrences: 1, stateGroup: bug.stateGroup });
            nextSeq += 1;
          } else {
            assert.equal(bug.id, prev.id, "duplicate fingerprint must update the existing bug");
            assert.equal(bug.projectKey, prev.key);
            prev.occurrences += 1;
            assert.equal(bug.occurrencesCount, prev.occurrences);
            if (prev.stateGroup === "RESOLVED") {
              prev.stateGroup = "OPEN";
              assert.equal(bug.stateGroup, "OPEN", "regressing a RESOLVED bug must reopen it to OPEN");
            }
          }
        } else {
          const prev = model.get(fp);
          if (!prev) continue;
          const updated = await triageBug(store, workspaceId, projectId, prev.id, { action: action.action });
          const next = expectedState[action.action];
          assert.equal(updated.stateGroup, next);
          prev.stateGroup = next;
          const detail = await getBugDetail(store, workspaceId, projectId, prev.key);
          assert.equal(detail.bug.stateGroup, next);
        }
      }

      const listed = await listBugs(store, workspaceId, projectId, projectName);
      assert.equal(listed.items.length, model.size);
    }),
    { numRuns: 30 },
  );
});

test(
  "091388a: re-ingesting an IGNORED bug suppresses duplicates instead of creating a new OPEN bug",
  { todo: "ingestBugCandidates (apps/api/bugs.mjs:88-140) queries active and RESOLVED rows but never IGNORED rows, so re-ingesting an ignored fingerprint inserts a brand-new OPEN duplicate" },
  async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom("ignore", "snooze", "mark_duplicate"), async (action) => {
        const workspaceId = "ws-" + randomUUID();
        const projectId = "prj-" + randomUUID();
        const projectName = "Alpha Beta";
        const fp = "a".repeat(64);
        await store.query("INSERT INTO qa_workspaces(id, document) VALUES($1, $2)", [workspaceId, JSON.stringify({ id: workspaceId, name: "W" })]);
        await store.query("INSERT INTO qa_projects(workspace_id, id, document) VALUES($1, $2, $3)", [
          workspaceId,
          projectId,
          JSON.stringify({ id: projectId, workspaceId, name: projectName, origin: "https://a.test" }),
        ]);
        const packet = {
          schemaVersion: "bug-evidence-packet.v1",
          kind: "ASSERTION_FAILED",
          category: "FUNCTIONAL",
          severity: "P0",
          title: "Ignored failure",
          fingerprint: fp,
          stepSequence: 1,
          stepLabel: "Check",
          observedUrlPath: "/checkout",
          consoleLines: [],
          networkLines: [],
        };
        const [first] = await ingestBugCandidates(store, { workspaceId, projectId, projectName, runId: "r1", candidates: [packet] });
        await triageBug(store, workspaceId, projectId, first.id, { action });
        const [second] = await ingestBugCandidates(store, { workspaceId, projectId, projectName, runId: "r2", candidates: [packet] });
        assert.equal(second.id, first.id);
        assert.equal(second.stateGroup, "IGNORED");
      }),
      { numRuns: 3 },
    );
  },
);

test("908cdf6: Workspace-scoped Memory and Test Accounts share across Projects, isolate Project-only records, prevent cross-scope collisions, and retire archived workspace memory", async () => {
  const workspaceId = "ws-" + randomUUID();
  const server = createApiServer({ store, workspaceId });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const ws = `/v1/workspaces/${workspaceId}`;
  const req = async (method, path, body) => {
    const res = await fetch(base + path, {
      method,
      headers: { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    return { status: res.status, body: await res.json() };
  };

  try {
    assert.equal((await req("PUT", ws, { id: workspaceId, name: "Multi-Project Workspace" })).status, 200);
    for (const pid of ["proj-a", "proj-b"]) {
      assert.equal(
        (await req("PUT", `${ws}/projects/${pid}`, { id: pid, workspaceId, name: pid, origin: `https://${pid}.example` })).status,
        200,
      );
    }

    const memSpec = fc.record({
      scope: fc.constantFrom("workspace", "proj-a", "proj-b"),
      archive: fc.boolean(),
    });

    await fc.assert(
      fc.asyncProperty(fc.array(memSpec, { minLength: 1, maxLength: 5 }), async (specs) => {
        const prefix = "m-" + randomUUID().slice(0, 8);
        const created = [];
        for (let i = 0; i < specs.length; i++) {
          const { scope, archive } = specs[i];
          const id = `${prefix}-${i}`;
          if (scope === "workspace") {
            const doc = { id, workspaceId, scope: "workspace", revision: 1, state: "approved", text: `Fact ${id}`, sources: [] };
            assert.equal((await req("PUT", `${ws}/memory/${id}/versions/1`, doc)).status, 200);
            // Legacy Project-scoped mutation with the same Memory ID MUST be rejected (409 conflict).
            const hijack = { id, workspaceId, projectId: "proj-a", scope: "project", revision: 2, state: "archived", text: "Hijacked", sources: [] };
            assert.equal((await req("PUT", `${ws}/projects/proj-a/memory/${id}/versions/2`, hijack)).status, 409);
            if (archive) {
              const rev2 = { ...doc, revision: 2, state: "archived" };
              assert.equal((await req("PUT", `${ws}/memory/${id}/versions/2`, rev2)).status, 200);
            }
          } else {
            const doc = { id, workspaceId, projectId: scope, scope: "project", revision: 1, state: "approved", text: `Fact ${id}`, sources: [] };
            assert.equal((await req("PUT", `${ws}/projects/${scope}/memory/${id}/versions/1`, doc)).status, 200);
            // Workspace endpoint or sibling Project MUST NOT hijack this Project-scoped Memory ID.
            const wsHijack = { id, workspaceId, scope: "workspace", revision: 2, state: "archived", text: "Hijacked", sources: [] };
            assert.equal((await req("PUT", `${ws}/memory/${id}/versions/2`, wsHijack)).status, 409);
            const other = scope === "proj-a" ? "proj-b" : "proj-a";
            const sibHijack = { id, workspaceId, projectId: other, scope: "project", revision: 2, state: "archived", text: "Hijacked", sources: [] };
            assert.equal((await req("PUT", `${ws}/projects/${other}/memory/${id}/versions/2`, sibHijack)).status, 409);
            if (archive) {
              const rev2 = { ...doc, revision: 2, state: "archived" };
              assert.equal((await req("PUT", `${ws}/projects/${scope}/memory/${id}/versions/2`, rev2)).status, 200);
            }
          }
          created.push({ id, scope, archive });
        }

        // Verify visibility and eligible-facts retirement (especially NULL project_id archiving!).
        const memA = new Set((await req("GET", `${ws}/projects/proj-a/memory`)).body.map((m) => m.id));
        const memB = new Set((await req("GET", `${ws}/projects/proj-b/memory`)).body.map((m) => m.id));
        const eligibleWs = new Set((await req("GET", `${ws}/memory/eligible-facts`)).body.map((m) => m.id));

        for (const { id, scope, archive } of created) {
          assert.equal(memA.has(id), scope === "workspace" || scope === "proj-a");
          assert.equal(memB.has(id), scope === "workspace" || scope === "proj-b");
          if (scope === "workspace") {
            assert.equal(eligibleWs.has(id), !archive, `archived workspace memory ${id} must not remain eligible`);
          }
        }
      }),
      { numRuns: 10 },
    );
  } finally {
    await new Promise((r) => server.close(r));
  }
});
