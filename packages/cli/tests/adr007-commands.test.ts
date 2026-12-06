import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli.js";

describe("ADR-007 unified CLI commands (explore, app-map, personas, hunt, signals)", () => {
  const projectId = "prj_0123456789abcdef0123456789abcdef";
  const env = {
    QA_ARMY_ACCESS_TOKEN: "tok_test_bearer_token_valid_length_12345",
    QA_ARMY_API_URL: "https://api.qa.army",
  };

  it("dispatches 50-parallel persona bug hunt preserving caller --request-key", async () => {
    const calls: { url: string; method: string; idempotencyKey: string | null; body: unknown }[] = [];
    const fakeFetch: typeof fetch = async (input, init) => {
      const headers = new Headers(init?.headers);
      calls.push({
        url: String(input),
        method: init?.method ?? "GET",
        idempotencyKey: headers.get("Idempotency-Key"),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(
        JSON.stringify({ id: "hnt_0123456789abcdef0123456789abcdef", status: "RUNNING", count: 50 }),
        { status: 202, headers: { "content-type": "application/json" } },
      );
    };

    const p1 = "per_11111111111111111111111111111111";
    const p2 = "per_22222222222222222222222222222222";
    const p3 = "per_33333333333333333333333333333333";
    const p4 = "per_44444444444444444444444444444444";
    const out: string[] = [];
    const code = await runCli(
      [
        "hunt",
        "start",
        "--project",
        projectId,
        "--count",
        "50",
        "--personas",
        `${p1},${p2},${p3},${p4}`,
        "--verify-repros",
        "true",
        "--request-key",
        "hunt-req-20261205-001",
      ],
      env,
      { out: (s) => out.push(s), error: () => {} },
      fakeFetch,
    );

    expect(code).toBe(0);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`https://api.qa.army/v1/projects/${projectId}/hunts`);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.idempotencyKey).toBe("hunt-req-20261205-001");
    expect(calls[0]!.body).toEqual({
      count: 50,
      persona_ids: [p1, p2, p3, p4],
      verify_repros: true,
    });
  });

  it("queries AppMap frontier and dispatches read-only explore runs", async () => {
    const urls: string[] = [];
    const fakeFetch: typeof fetch = async (input) => {
      urls.push(String(input));
      return new Response(JSON.stringify({ frontier: [{ screen: "a1", name: "Checkout", runs: 0 }] }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    };

    const out: string[] = [];
    const c1 = await runCli(
      ["app-map", "frontier", "--project", projectId, "--min-runs", "2"],
      env,
      { out: (s) => out.push(s), error: () => {} },
      fakeFetch,
    );
    expect(c1).toBe(0);
    expect(urls[0]).toBe(`https://api.qa.army/v1/projects/${projectId}/app-map/frontier?min_runs=2`);

    const c2 = await runCli(
      ["explore", "create", "--project", projectId, "--goal", "Explore checkout", "--max-steps", "8"],
      env,
      { out: (s) => out.push(s), error: () => {} },
      fakeFetch,
    );
    expect(c2).toBe(0);
    expect(urls[1]).toBe(`https://api.qa.army/v1/projects/${projectId}/explore-runs`);
  });
});
