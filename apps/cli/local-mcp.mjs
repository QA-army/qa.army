// SPDX-License-Identifier: MIT
// Copyright (c) 2026 QA.army
import { McpServer } from "@modelcontextprotocol/server";
import { serveStdio } from "@modelcontextprotocol/server/stdio";
import { z } from "zod/v4";
import { prepareConfiguredDiff, readConfiguredScope, submitConfiguredDiff } from "./agent-diff.mjs";
import { localRequest, PartialDiffAdmission } from "./local-request.mjs";

// Validate the loopback boundary before advertising tools. No Cloud profile or token is loaded.
const request = localRequest();
const handle = serveStdio(() => {
  const server = new McpServer({ name: "qa-army-oss", version: "0.1.0" });
  function tool(name, description, schema, call) {
    server.registerTool(name, { description, inputSchema: schema }, async (input) => {
      try {
        const result = await call(input);
        return { content: [{ type: "text", text: JSON.stringify(result) }] };
      } catch (error) {
        if (error instanceof PartialDiffAdmission) return {
          isError: true, content: [{ type: "text", text: JSON.stringify({ admittedRunPaths: error.runPaths }) }],
        };
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: "Local request could not complete. Check the configured build, coverage and Run history.",
            },
          ],
        };
      }
    });
  }
  tool(
    "inspect_current_diff",
    "Inspect applicable saved Test revisions, opaque Test Account IDs, and approved Project Memory selected by the trusted coverage map.",
    z.strictObject({}),
    async () => {
      const { workspaceId, projectId, context } = await prepareConfiguredDiff();
      const base = "/v1/workspaces/" + workspaceId + "/projects/" + projectId;
      const tests = await Promise.all(
        context.testPins.map(async (pin) => {
          const t = await request("GET", base + "/tests/" + pin.id + "/versions/" + pin.revision);
          return {
            id: t.id,
            revision: t.revision,
            ...(t.testAccountId ? { testAccountId: t.testAccountId } : {}),
          };
        }),
      );
      const approvedMemory = [];
      for (const [collection, pins] of [
        ["facts", context.facts],
        ["skills", context.skills],
      ]) {
        for (const pin of pins) {
          const rows = await request(
            "GET",
            base + "/memory/eligible-" + collection + "?id=" + encodeURIComponent(pin.id),
          );
          const memory = rows.find((item) => item.id === pin.id && item.revision === pin.revision);
          if (!memory) throw new Error("Approved Project revision unavailable.");
          approvedMemory.push({ id: pin.id, revision: pin.revision, kind: collection, text: memory.text });
        }
      }
      return {
        pr: context.pr,
        revision: context.candidate.revision,
        changedFileCount: context.changedFileCount,
        uncoveredFileCount: context.uncoveredFileCount,
        tests,
        approvedMemory,
      };
    },
  );
  tool(
    "test_current_diff",
    "Run the configured local checkout diff. Returns admitted Runs; read their status for the verdict.",
    z.strictObject({}),
    submitConfiguredDiff,
  );
  tool(
    "read_diff_run",
    "Read a Run verdict and evidence links in the configured local Project.",
    z.strictObject({ runId: z.uuid() }),
    async ({ runId }) => {
      const { workspaceId, projectId } = await readConfiguredScope();
      const path = "/v1/workspaces/" + workspaceId + "/projects/" + projectId + "/runs/" + runId;
      const run = await request("GET", path);
      return {
        runId: run.runId,
        attemptId: run.attemptId,
        state: run.state,
        receiptState: run.receiptState,
        runPath: path,
        ...(run.receiptState === "available" ? { receiptPath: path + "/receipt" } : {}),
      };
    },
  );
  return server;
});
process.once("SIGINT", () => handle.close());
process.once("SIGTERM", () => handle.close());
