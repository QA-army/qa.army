// SPDX-License-Identifier: MIT
import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { runCli } from "../src/cli.js";

const projectId = `prj_${"a".repeat(32)}`;
const graphId = `sgr_${"a".repeat(32)}`;
const screenA = `scr_${"b".repeat(32)}`;
const screenB = `scr_${"c".repeat(32)}`;
const edgeId = `edg_${"d".repeat(32)}`;
const journeyId = `jny_${"e".repeat(32)}`;
const runId = `run_${"f".repeat(32)}`;
const testId = `tst_${"1".repeat(32)}`;
const environment = { QA_ARMY_API_URL: "https://api.qa.army/v1", QA_ARMY_ACCESS_TOKEN: "token" };

function screen(id: string, route: string) {
  return {
    id, route, title: route, url: `https://www.qa.army${route}`, platform: "web",
    interactive_elements: [],
  };
}

function graph(status: "RUNNING" | "COMPLETED" | "FAILED", extra: Record<string, unknown> = {}) {
  return {
    schema_version: "screen-graph.v0",
    id: graphId,
    status,
    start_url: "https://www.qa.army/",
    run_id: runId,
    error: status === "FAILED" ? "crawl failed" : null,
    screens: [screen(screenA, "/"), screen(screenB, "/pricing")],
    edges: [{
      id: edgeId, from: screenA, to: screenB, action: "navigate",
      target: { selector: null, semantic_target: "Pricing" },
    }],
    journeys: [{ id: journeyId, name: "Open pricing", edge_ids: [edgeId], to_screen_id: screenB }],
    ...extra,
  };
}

function envelope(status: "RUNNING" | "COMPLETED" | "FAILED" = "COMPLETED", duplicate = false) {
  return json({ screen_graph: graph(status), ...(duplicate ? { duplicate: true } : {}) }, duplicate ? 200 : 201);
}

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

function runObject(status = "READY") {
  return {
    id: `run_${"1".repeat(32)}`, status, workspace_id: `wsp_${"2".repeat(32)}`,
    project_id: projectId, test_group_id: null, test_id: testId,
    run_url: `https://app.qa.army/dashboard/first/projects/${projectId}/tests/${testId}/runs/run_${"1".repeat(32)}`,
    context_schema_version: 2, context_hash: `sha256:${"a".repeat(64)}`,
    resolved_at: "2026-08-19T12:00:00.000Z",
    cancellation_requested_at: null, completed_at: null, outcome_summary: null,
  };
}

function io() {
  const output: string[] = [];
  const errors: string[] = [];
  return {
    output, errors,
    cli: { out: (value: string) => output.push(value), error: (value: string) => errors.push(value) },
  };
}

function posted(request: ReturnType<typeof vi.fn>, index = 0) {
  const init = request.mock.calls[index]?.[1] as RequestInit | undefined;
  return {
    url: String(request.mock.calls[index]?.[0] ?? ""),
    headers: (init?.headers ?? {}) as Record<string, string>,
    body: init?.body ? JSON.parse(String(init.body)) as Record<string, unknown> : undefined,
  };
}

describe("screen graph", () => {
  it("crawls with generated idempotency, depth 2, and budget 8", async () => {
    const request = vi.fn<typeof fetch>(async () => envelope());
    const streams = io();
    expect(await runCli(
      ["screen-graph", "crawl", "https://www.qa.army/", "--project", projectId],
      environment, streams.cli, request,
    )).toBe(0);
    const call = posted(request);
    expect(call.url).toBe("https://api.qa.army/v1/screen-graphs");
    expect(call.body).toEqual({
      app_id: projectId, start_url: "https://www.qa.army/", platform: "web", max_depth: 2, page_budget: 8,
    });
    expect(call.headers["idempotency-key"]).toMatch(/^[A-Za-z0-9._:-]{1,128}$/);
    expect(streams.output[0]).toContain("screens: 2");
    expect(streams.output[0]).toContain("edges: 1");
    expect(streams.output[0]).toContain("journeys: 1");
    expect(streams.output[0]).toContain(`navigate / -> /pricing "Pricing" (${edgeId})`);
  });

  it("accepts depth 4 and budget 12 and prints JSON for a duplicate", async () => {
    const request = vi.fn<typeof fetch>(async () => envelope("COMPLETED", true));
    const streams = io();
    expect(await runCli(
      ["--json", "screen-graph", "crawl", "https://www.qa.army/", "--project", projectId, "--depth", "4", "--budget", "12", "--request-key", "crawl-key-1"],
      environment, streams.cli, request,
    )).toBe(0);
    expect(posted(request).body).toMatchObject({ max_depth: 4, page_budget: 12 });
    expect(posted(request).headers["idempotency-key"]).toBe("crawl-key-1");
    const body = JSON.parse(streams.output[0]!) as { duplicate: boolean; journeys: { path_ok: boolean; steps: unknown[] }[] };
    expect(body.duplicate).toBe(true);
    expect(body.journeys[0]?.path_ok).toBe(true);
    expect(body.journeys[0]?.steps).toHaveLength(1);
  });

  it("rejects depth, budget, and URL before calling the API", async () => {
    const request = vi.fn<typeof fetch>();
    for (const args of [
      ["--depth", "5"],
      ["--budget", "0"],
      ["--budget", "13"],
    ]) {
      const streams = io();
      expect(await runCli(
        ["screen-graph", "crawl", "https://www.qa.army/", "--project", projectId, ...args],
        environment, streams.cli, request,
      )).toBe(1);
    }
    const http = io();
    expect(await runCli(
      ["screen-graph", "crawl", "http://www.qa.army/", "--project", projectId],
      environment, http.cli, request,
    )).toBe(1);
    expect(http.errors[0]).toMatch(/https/);
    expect(request).not.toHaveBeenCalled();
  });

  it("polls a running crawl until it completes and fails a failed crawl", async () => {
    let now = 0;
    const sleeps: number[] = [];
    const runtime = { now: () => now, sleep: async (ms: number) => { sleeps.push(ms); now += ms; } };
    let polls = 0;
    const request = vi.fn<typeof fetch>(async (_input, init) => {
      if (init?.method === "POST") return envelope("RUNNING");
      polls += 1;
      if (polls === 3) {
        return new Response(JSON.stringify({ code: "rate_limited", title: "Slow down" }), {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "4" },
        });
      }
      return envelope(polls < 5 ? "RUNNING" : "COMPLETED");
    });
    const streams = io();
    expect(await runCli(
      ["screen-graph", "crawl", "https://www.qa.army/", "--project", projectId, "--wait", "--timeout", "30000", "--interval", "1000"],
      environment, streams.cli, request, undefined, runtime,
    )).toBe(0);
    expect(request).toHaveBeenCalledTimes(6);
    expect(sleeps).toEqual([1000, 2000, 4000, 3000]);
    expect(streams.output[0]).toContain("COMPLETED");

    const failed = vi.fn<typeof fetch>(async () => envelope("FAILED"));
    const failedStreams = io();
    expect(await runCli(
      ["screen-graph", "crawl", "https://www.qa.army/", "--project", projectId, "--wait"],
      environment, failedStreams.cli, failed,
    )).toBe(1);
    expect(failed).toHaveBeenCalledTimes(1);
    expect(failedStreams.output[0]).toContain("crawl failed");
  });

  it("reads a graph, one screen, and journey steps", async () => {
    const request = vi.fn<typeof fetch>(async (input) => {
      const url = String(input);
      if (url.endsWith(`/screens/${screenA}`)) return json({ screen: screen(screenA, "/") });
      return envelope();
    });
    const graphStreams = io();
    expect(await runCli(["screen-graph", "get", graphId], environment, graphStreams.cli, request)).toBe(0);
    expect(posted(request).url).toBe(`https://api.qa.army/v1/screen-graphs/${graphId}`);

    const screenStreams = io();
    expect(await runCli(
      ["screen-graph", "get", graphId, "--screen", screenA],
      environment, screenStreams.cli, request,
    )).toBe(0);
    expect(screenStreams.output[0]).toContain("route: /");

    const journeyStreams = io();
    expect(await runCli(["screen-graph", "journeys", graphId], environment, journeyStreams.cli, request)).toBe(0);
    expect(journeyStreams.output[0]).toContain("Open pricing -> /pricing");

    const broken = graph("COMPLETED", {
      journeys: [{ id: journeyId, name: "Broken", edge_ids: [edgeId], to_screen_id: screenA }],
    });
    const brokenRequest = vi.fn<typeof fetch>(async () => json({ screen_graph: broken }));
    const brokenStreams = io();
    expect(await runCli(["screen-graph", "journeys", graphId], environment, brokenStreams.cli, brokenRequest)).toBe(1);
    expect(brokenStreams.output[0]).toContain("path broken");
  });

  it("rejects an uppercase screen-graph id before calling the API", async () => {
    const request = vi.fn<typeof fetch>();
    const streams = io();
    expect(await runCli(
      ["screen-graph", "get", `sgr_${"A".repeat(32)}`],
      environment, streams.cli, request,
    )).toBe(1);
    expect(request).not.toHaveBeenCalled();
  });
});

describe("execution platform", () => {
  it("merges --platform into test create and run create", async () => {
    const request = vi.fn<typeof fetch>(async (input, init) => {
      if (String(input).endsWith("/tests")) return json({ test: { id: testId } }, 201);
      if (init?.method === "POST") return json({ run: runObject() }, 201);
      return json({ run: runObject("RUNNING") });
    });
    const created = io();
    expect(await runCli(
      ["tests", "create", "--project", projectId, "--platform", "ios", "--input", JSON.stringify({ name: "Native", platform: "ios" })],
      environment, created.cli, request,
    )).toBe(0);
    expect(posted(request).body).toMatchObject({ name: "Native", platform: "ios" });

    const started = io();
    expect(await runCli(
      ["tests", "run", "--test", testId, "--platform", "web"],
      environment, started.cli, request,
    )).toBe(0);
    const createCall = request.mock.calls.find((call) => String(call[0]).endsWith("/v1/runs") && (call[1] as RequestInit).method === "POST");
    expect(JSON.parse(String((createCall?.[1] as RequestInit).body))).toEqual({ test_id: testId, platform: "web" });

    const mac = io();
    expect(await runCli(
      ["runs", "create", "--test", testId, "--platform", "mac"],
      environment, mac.cli, request,
    )).toBe(0);
    const macCall = request.mock.calls.filter((call) => String(call[0]).endsWith("/v1/runs")).at(-1);
    expect(JSON.parse(String((macCall?.[1] as RequestInit).body))).toEqual({ test_id: testId, platform: "mac" });
  });

  it("surfaces runner and plan errors and rejects a bad platform before fetch", async () => {
    const request = vi.fn<typeof fetch>(async () => json({
      type: "about:blank", title: "platform runner not yet available", status: 503, code: "dependency_unavailable",
    }, 503));
    const runner = io();
    expect(await runCli(
      ["tests", "run", "--test", testId, "--platform", "android"],
      environment, runner.cli, request,
    )).toBe(1);
    expect(runner.errors[0]).toBe("QA.army API request failed (503 dependency_unavailable): platform runner not yet available");

    const planRequest = vi.fn<typeof fetch>(async () => json({
      type: "about:blank", title: "Upgrade", status: 409, code: "plan_upgrade_required",
    }, 409));
    const plan = io();
    expect(await runCli(
      ["runs", "create", "--test", testId, "--platform", "desktop"],
      environment, plan.cli, planRequest,
    )).toBe(1);
    expect(plan.errors[0]).toBe("QA.army API request failed (409 plan_upgrade_required): Upgrade");

    const invalid = io();
    const fetchCount = request.mock.calls.length;
    expect(await runCli(
      ["tests", "create", "--project", projectId, "--platform", "potato", "--input", "{}"],
      environment, invalid.cli, request,
    )).toBe(1);
    expect(invalid.errors[0]).toMatch(/web, ios, android, desktop, or mac/);
    expect(request).toHaveBeenCalledTimes(fetchCount);

    const mismatch = io();
    expect(await runCli(
      ["tests", "create", "--project", projectId, "--platform", "web", "--input", JSON.stringify({ platform: "ios" })],
      environment, mismatch.cli, request,
    )).toBe(1);
    expect(mismatch.errors[0]).toMatch(/does not match/);

    const grouped = io();
    expect(await runCli(
      ["tests", "run", "--group", `tgr_${"a".repeat(32)}`, "--platform", "desktop"],
      environment, grouped.cli, request,
    )).toBe(1);
    expect(grouped.errors[0]).toBe("--platform applies to a single Test Run. Omit it for a Group or Project run");
    expect(request).toHaveBeenCalledTimes(fetchCount);
  });

  it("keeps --local as a capability request and lists the new commands", async () => {
    const streams = io();
    expect(await runCli(["tests", "run", testId, "--local"], environment, streams.cli)).toBe(2);
    expect(JSON.parse(streams.output[0]!)).toMatchObject({ status: "REQUEST_CAPABILITY", capability: "tests run --local" });

    const help = io();
    expect(await runCli(["screen-graph", "crawl", "--help"], {}, help.cli)).toBe(0);
    expect(help.output[0]).toContain("web");
    expect(help.output[0]?.toLowerCase()).toContain("release validation pending");

    const inventory = io();
    expect(await runCli(["capabilities"], {}, inventory.cli)).toBe(0);
    const body = JSON.parse(inventory.output[0]!) as { supported: string[]; request_capability: string[] };
    expect(body.supported).toEqual(expect.arrayContaining(["screen-graph crawl", "screen-graph get", "screen-graph journeys", "tests run --platform"]));
    expect(body.request_capability).not.toContain("tests run --platform");
  });
});

describe("plan copy", () => {
  it("states Free as 100 Cloud Runs/mo renewing monthly and every platform on every plan", () => {
    const files = [
      "README.md",
      "AGENTS.md",
      "SOUL.md",
      "skills/qa-army-cli/SKILL.md",
      "skills/qa-army-cli/references/capabilities.md",
    ];
    const stale = [/100 Runs total/i, /100 total/, /does not renew/i, /Web & Mobile only/i, /Boost-only/i];
    for (const file of files) {
      const text = readFileSync(file, "utf8");
      for (const pattern of stale) expect(text).not.toMatch(pattern);
      expect(text).toMatch(/Web, mobile, desktop, and Mac are on every plan/);
    }
    expect(readFileSync("README.md", "utf8")).toMatch(/10 Tests and 100 Cloud Runs\/mo \(renews monthly\)/);
    expect(readFileSync("skills/qa-army-cli/SKILL.md", "utf8")).toContain("| Free | $0 (no card) | 100/mo (renews monthly) |");
    expect(readFileSync("README.md", "utf8")).toMatch(/Upgrade or Get started/);
  });
});
