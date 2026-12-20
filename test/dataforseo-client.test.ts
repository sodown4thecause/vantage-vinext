import { afterEach, describe, expect, it, vi } from "vitest";

import { SEO_CAPABILITIES } from "@/lib/dataforseo/capabilities";
import {
  runDataForSeoCapability,
  type DataForSeoCapabilityInput,
} from "@/lib/dataforseo/client";
import type { SeoCapabilityId } from "@/lib/dataforseo/types";

const USER = "dataforseo-user";
const PASS = "s3cr3t-pass";
const FIXED_NOW = new Date("2026-12-17T10:00:00.000Z");

const ENV = {
  DATAFORSEO_USERNAME: USER,
  DATAFORSEO_PASSWORD: PASS,
};

function input(
  overrides: Partial<DataForSeoCapabilityInput> = {},
): DataForSeoCapabilityInput {
  return {
    capability: "serp_snapshot",
    site: "https://example.com/path",
    market: "us",
    question: "best widgets",
    ...overrides,
  };
}

function jsonResponse(body: unknown, init: ResponseInit = {}): Response {
  return new Response(JSON.stringify(body), {
    status: 200,
    headers: { "content-type": "application/json" },
    ...init,
  });
}

function serpPayload(items: unknown[], extra: Record<string, unknown> = {}) {
  return {
    status_code: 20000,
    status_message: "Ok.",
    cost: 0.05,
    tasks: [
      {
        status_code: 20000,
        status_message: "Ok.",
        cost: 0.05,
        result: [{ items }],
      },
    ],
    ...extra,
  };
}

function fetchCapture(body: unknown) {
  return vi.fn(async (_url: string, _init?: RequestInit) =>
    jsonResponse(body),
  );
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("runDataForSeoCapability", () => {
  it("posts each capability to its catalog endpoint with Basic auth and an array body", async () => {
    for (const [capability, entry] of Object.entries(SEO_CAPABILITIES)) {
      const fetchImpl = fetchCapture(
        serpPayload([
          {
            title: "Result",
            url: "https://example.com/result",
            description: "description",
            rank_group: 1,
          },
        ]),
      );

      const result = await runDataForSeoCapability(
        input({
          capability: capability as SeoCapabilityId,
          question:
            capability === "keyword_gap"
              ? "compare example.com with competitor.io keywords"
              : "best widgets",
        }),
        { fetchImpl, env: ENV, now: () => FIXED_NOW },
      );

      expect(result.observations).toHaveLength(1);
      expect(fetchImpl).toHaveBeenCalledTimes(1);
      const [url, init] = fetchImpl.mock.calls[0]!;
      expect(url).toBe(`https://api.dataforseo.com${entry.endpoint}`);
      expect(init?.method).toBe("POST");
      const headers = new Headers(init?.headers);
      expect(headers.get("Authorization")).toBe(
        `Basic ${btoa(`${USER}:${PASS}`)}`,
      );
      expect(headers.get("Content-Type")).toBe("application/json");
      const body: unknown = JSON.parse(String(init?.body));
      expect(Array.isArray(body)).toBe(true);
      expect((body as unknown[]).length).toBeGreaterThan(0);
    }
  });

  it("bounds observations to eight and summaries to 400 characters with http(s) source URLs", async () => {
    const items = Array.from({ length: 12 }, (_, index) => ({
      title: `Result ${index} ${"x".repeat(600)}`,
      url:
        index === 0
          ? "javascript:alert(1)"
          : `https://example.com/result-${index}`,
      description: "y".repeat(600),
      rank_group: index + 1,
    }));
    const fetchImpl = fetchCapture(serpPayload(items));

    const result = await runDataForSeoCapability(input(), {
      fetchImpl,
      env: ENV,
      now: () => FIXED_NOW,
    });

    expect(result.observations).toHaveLength(8);
    expect(result.costUsd).toBe(0.05);
    for (const observation of result.observations) {
      expect(observation.summary.length).toBeGreaterThan(0);
      expect(observation.summary.length).toBeLessThanOrEqual(400);
      expect(observation.sourceUrl).toMatch(/^https?:\/\//);
      expect(observation.observedAt).toBe(FIXED_NOW.toISOString());
      expect(observation.capability).toBe("serp_snapshot");
      expect(observation.costUsd).toBe(0.05);
    }
    expect(result.observations[0]?.sourceUrl).toBe("https://example.com/path");
    expect(result.observations[1]?.sourceUrl).toBe(
      "https://example.com/result-1",
    );
  });

  it("sends distinct target domains for keyword_gap requests", async () => {
    const fetchImpl = fetchCapture(serpPayload([]));

    await runDataForSeoCapability(
      input({
        capability: "keyword_gap",
        site: "https://www.example.com/page",
        question: "compare example.com with competitor.io keywords",
      }),
      { fetchImpl, env: ENV, now: () => FIXED_NOW },
    );

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [, init] = fetchImpl.mock.calls[0]!;
    const body = JSON.parse(String(init?.body)) as Array<
      Record<string, unknown>
    >;
    expect(body[0]).toMatchObject({
      target1: "example.com",
      target2: "competitor.io",
    });
  });

  it("rejects keyword_gap before fetch when no distinct competitor domain is supplied", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse(serpPayload([])),
    );

    await expect(
      runDataForSeoCapability(
        input({
          capability: "keyword_gap",
          site: "https://example.com",
          question: "compare example.com keywords",
        }),
        { fetchImpl, env: ENV, now: () => FIXED_NOW },
      ),
    ).rejects.toThrow(/competitor domain/i);
    expect(fetchImpl).not.toHaveBeenCalled();

    const noDomainFetch = vi.fn(async (_url: string, _init?: RequestInit) =>
      jsonResponse(serpPayload([])),
    );
    await expect(
      runDataForSeoCapability(
        input({
          capability: "keyword_gap",
          site: "https://example.com",
          question: "compare keywords for my site",
        }),
        { fetchImpl: noDomainFetch, env: ENV, now: () => FIXED_NOW },
      ),
    ).rejects.toThrow(/competitor domain/i);
    expect(noDomainFetch).not.toHaveBeenCalled();
  });

  it("accepts flat keyword result rows from the keyword volume endpoint", async () => {
    const fetchImpl = fetchCapture({
      status_code: 20000,
      cost: 0.05,
      tasks: [
        {
          status_code: 20000,
          cost: 0.05,
          result: [
            {
              keyword: "widgets",
              search_volume: 1200,
              competition: "LOW",
              cpc: 0.5,
            },
          ],
        },
      ],
    });

    const result = await runDataForSeoCapability(
      input({ capability: "keyword_volume", question: "widgets" }),
      { fetchImpl, env: ENV, now: () => FIXED_NOW },
    );

    expect(result.observations).toHaveLength(1);
    expect(result.observations[0]?.summary).toContain("widgets");
    expect(result.observations[0]?.summary).toContain("1200");
    expect(result.observations[0]?.sourceUrl).toBe("https://example.com/path");
  });

  it("does not fabricate an observation when DataForSEO returns items: null", async () => {
    const fetchImpl = fetchCapture({
      status_code: 20000,
      cost: 0.05,
      tasks: [
        {
          status_code: 20000,
          cost: 0.05,
          result: [
            {
              target: "example.com",
              total_count: 0,
              items: null,
            },
          ],
        },
      ],
    });

    const result = await runDataForSeoCapability(
      input({ capability: "backlink_profile" }),
      { fetchImpl, env: ENV, now: () => FIXED_NOW },
    );

    expect(result.observations).toEqual([]);
    expect(result.costUsd).toBe(0.05);
  });

  it("accepts DATAFORSEO_LOGIN as an alias for DATAFORSEO_USERNAME", async () => {
    const fetchImpl = fetchCapture(serpPayload([]));
    await runDataForSeoCapability(input(), {
      fetchImpl,
      env: { DATAFORSEO_LOGIN: USER, DATAFORSEO_PASSWORD: PASS },
      now: () => FIXED_NOW,
    });
    const [, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(headers.get("Authorization")).toBe(
      `Basic ${btoa(`${USER}:${PASS}`)}`,
    );
  });

  it("throws before fetch when basic auth is missing", async () => {
    const cases: Array<[string, Record<string, string | undefined>]> = [
      ["missing username", { DATAFORSEO_PASSWORD: PASS }],
      ["missing password", { DATAFORSEO_USERNAME: USER }],
      ["missing password with login alias", { DATAFORSEO_LOGIN: USER }],
      [
        "empty values",
        { DATAFORSEO_USERNAME: " ", DATAFORSEO_PASSWORD: "" },
      ],
    ];

    for (const [label, env] of cases) {
      const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
        jsonResponse(serpPayload([])),
      );
      await expect(
        runDataForSeoCapability(input(), { fetchImpl, env, now: () => FIXED_NOW }),
        label,
      ).rejects.toThrow(/credentials/i);
      expect(fetchImpl, label).not.toHaveBeenCalled();
    }
  });

  it("passes a bounded abort signal to fetch and times out a hanging request", async () => {
    const okFetch = vi.fn(async (_url: string, init?: RequestInit) => {
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      return jsonResponse(serpPayload([]));
    });
    await runDataForSeoCapability(input(), {
      fetchImpl: okFetch,
      env: ENV,
      now: () => FIXED_NOW,
      timeoutMs: 1000,
    });

    vi.useFakeTimers();
    try {
      const hangingFetch = vi.fn(
        (_url: string, init?: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () =>
              reject(new Error("aborted")),
            );
          }),
      );
      const pending = runDataForSeoCapability(input(), {
        fetchImpl: hangingFetch,
        env: ENV,
        now: () => FIXED_NOW,
        timeoutMs: 100,
      });
      const assertion = expect(pending).rejects.toThrow(/timed out/i);
      await vi.advanceTimersByTimeAsync(101);
      await assertion;
      expect(hangingFetch).toHaveBeenCalledTimes(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects non-2xx responses without leaking credentials", async () => {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response(`provider body ${PASS}`, { status: 401 }),
    );

    let caught: unknown;
    try {
      await runDataForSeoCapability(input(), {
        fetchImpl,
        env: ENV,
        now: () => FIXED_NOW,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    const message = (caught as Error).message;
    expect(message).toBe("DataForSEO request failed with status 401");
    expect(message).not.toContain(USER);
    expect(message).not.toContain(PASS);
  });

  it("rejects invalid JSON, malformed task payloads, and failed task status codes", async () => {
    const invalidJson = vi.fn(async (_url: string, _init?: RequestInit) =>
      new Response("not json", { status: 200 }),
    );
    await expect(
      runDataForSeoCapability(input(), {
        fetchImpl: invalidJson,
        env: ENV,
        now: () => FIXED_NOW,
      }),
    ).rejects.toThrow(/parse/i);

    const missingTasks = fetchCapture({ status_code: 20000, tasks: [] });
    await expect(
      runDataForSeoCapability(input(), {
        fetchImpl: missingTasks,
        env: ENV,
        now: () => FIXED_NOW,
      }),
    ).rejects.toThrow(/parse/i);

    const failedTask = fetchCapture({
      status_code: 20000,
      tasks: [{ status_code: 40501, status_message: "failure" }],
    });
    await expect(
      runDataForSeoCapability(input(), {
        fetchImpl: failedTask,
        env: ENV,
        now: () => FIXED_NOW,
      }),
    ).rejects.toThrow(/status 40501/i);
  });

  it("never puts credentials in the request URL or logs them", async () => {
    const spies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
    ];
    const fetchImpl = fetchCapture(
      serpPayload([
        {
          title: "Result",
          url: "https://example.com/result",
          description: "description",
          rank_group: 1,
        },
      ]),
    );

    await runDataForSeoCapability(input(), {
      fetchImpl,
      env: ENV,
      now: () => FIXED_NOW,
    });

    const [url] = fetchImpl.mock.calls[0]!;
    expect(url).not.toContain(USER);
    expect(url).not.toContain(PASS);
    for (const spy of spies) expect(spy).not.toHaveBeenCalled();
  });
});
