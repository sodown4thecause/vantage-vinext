import { describe, expect, it } from "vitest";
import { createMeter } from "@/lib/experiments/budget";
import { createNeonPorts, PROVIDER_ESTIMATES } from "@/lib/experiments/ports";
import { splitForThread } from "@/lib/exemplars/store";

const workspaceId = "11111111-1111-4111-8111-111111111111";

function fakeSql(answer: (query: string) => unknown[] = () => []) {
  const queries: { text: string; values: unknown[] }[] = [];
  const sql = (async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    queries.push({ text, values });
    return answer(text);
  }) as never;
  return { sql, queries };
}

function meter() {
  return createMeter([
    { provider: "neon_gateway", units: 1 },
    { provider: "treg_free", units: 5 },
  ]);
}

const base = { workspaceId, experimentId: "exp-1", day: "2027-01-10" };

function treg(body: unknown) {
  const requests: { url: string; headers: Record<string, string>; body: unknown }[] = [];
  const fetcher = (async (url: string, init: RequestInit) => {
    requests.push({ url, headers: init.headers as Record<string, string>, body: JSON.parse(init.body as string) });
    return new Response(JSON.stringify(body), { status: 200 });
  }) as typeof fetch;
  return { requests, fetcher };
}

const exemplarRow = {
  id: "e1", community: "node", threadId: "t", permalink: "https://reddit.com/t", postedAt: new Date("2026-12-01"),
  excerpt: "x", judgment: "no_reply", why: "w", tags: ["a"], consent: { consentToStore: true, useForLearning: true },
  policyVersion: "p", skipReason: "already-answered", targetStage: "gate", status: "saved", split: "train",
  createdAt: new Date("2026-12-02"),
};

describe("database reads", () => {
  it("only selects, always inside the workspace", async () => {
    const { sql, queries } = fakeSql();
    const ports = createNeonPorts({ ...base, sql, meter: meter() });
    await ports.labels(["jev"]);
    await ports.trainExemplars();
    await ports.trainThreads(5);
    await ports.gscRows();
    await ports.citationHistory();
    expect(queries.length).toBeGreaterThanOrEqual(5);
    for (const query of queries) {
      expect(query.text.trim()).toMatch(/^select/i);
      expect(query.text).not.toMatch(/\b(insert|update|delete)\b/i);
      expect(query.text).toContain("workspace_id");
      expect(query.values).toContain(workspaceId);
    }
    const exemplarReads = queries.filter((query) => /from exemplars\b/.test(query.text) && !/\b(from|join) threads\b/.test(query.text));
    for (const query of exemplarReads) expect(query.text).toContain("split = 'train'");
  });

  it("leaves threads saved as holdout examples out of labels and briefs", async () => {
    const { sql, queries } = fakeSql();
    const ports = createNeonPorts({ ...base, sql, meter: meter() });
    await ports.labels(["jev"]);
    await ports.trainThreads(5);
    for (const { text } of queries) expect(text).toMatch(/not exists \([\s\S]*split = 'holdout'/);
    expect(queries[0]!.text).toMatch(/join threads/);
  });

  it("reads exemplars with their stored vectors", async () => {
    const { sql } = fakeSql((text) => (text.includes("embedding") ? [{ id: "e1", embedding: "[0.5,0.25]" }] : [exemplarRow]));
    const { views, embeddings } = await createNeonPorts({ ...base, sql, meter: meter() }).trainExemplars();
    expect(views[0]).toMatchObject({ id: "e1", split: "train", skipReason: "already-answered", source: { community: "node" } });
    expect(embeddings).toEqual({ e1: [0.5, 0.25] });
  });

  it("works before the embedding column exists", async () => {
    const { sql } = fakeSql((text) => {
      if (text.includes("embedding")) throw Object.assign(new Error("column does not exist"), { code: "42703" });
      return [exemplarRow];
    });
    const { views, embeddings } = await createNeonPorts({ ...base, sql, meter: meter() }).trainExemplars();
    expect(views.map((view) => view.id)).toEqual(["e1"]);
    expect(embeddings).toEqual({});
  });

  it("leaves out examples not offered for learning, and their vectors", async () => {
    const rows = [exemplarRow, { ...exemplarRow, id: "e2", consent: { consentToStore: true, useForLearning: false } }, { ...exemplarRow, id: "e3", why: " " }];
    const { sql } = fakeSql((text) => (text.includes("embedding") ? rows.map(({ id }) => ({ id, embedding: "[1]" })) : rows));
    const { views, embeddings } = await createNeonPorts({ ...base, sql, meter: meter() }).trainExemplars();
    expect(views.map((view) => view.id)).toEqual(["e1"]);
    expect(Object.keys(embeddings)).toEqual(["e1"]);
  });

  it("splits the collector's community-less Reddit links by thread id", async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `xyz${i}`);
    const { sql } = fakeSql(() => ids.map((id) => ({ source: "anyapi", url: `https://www.reddit.com/comments/${id}/`, title: id, excerpt: "" })));
    const threads = await createNeonPorts({ ...base, sql, meter: meter() }).trainThreads(40);
    expect(threads.map((thread) => thread.text.trim())).toEqual(ids.filter((id) => splitForThread("reddit", id) === "train"));
    expect(threads.length).toBeLessThan(40);
  });

  it("returns only train threads and never Hacker News", async () => {
    const ids = Array.from({ length: 30 }, (_, i) => `abc${i}`);
    const rows = [
      { source: "hn", url: "https://news.ycombinator.com/item?id=1", title: "hn", excerpt: "hn" },
      ...ids.map((id) => ({ source: "reddit", url: `https://www.reddit.com/r/node/comments/${id}/x`, title: `T ${id}`, excerpt: "e".repeat(5_000) })),
    ];
    const { sql } = fakeSql(() => rows);
    const threads = await createNeonPorts({ ...base, sql, meter: meter() }).trainThreads(10);
    expect(threads).toHaveLength(10);
    for (const thread of threads) {
      const id = /comments\/(abc\d+)/.exec(thread.url)![1]!;
      expect(splitForThread("node", id)).toBe("train");
      expect(thread.text.length).toBeLessThanOrEqual(2_000);
    }
  });

  it("asks for one site and its latest window only", async () => {
    const { sql, queries } = fakeSql(() => [{ query: "q", page: "p", clicks: 1, impressions: 2, position: 3, ctr: 0.5 }]);
    expect(await createNeonPorts({ ...base, sql, meter: meter() }).gscRows()).toHaveLength(1);
    expect(queries[0]!.text).toMatch(/order by day_end desc[\s\S]*limit 1/);
  });

  it("reads citation history as index lists", async () => {
    const { sql } = fakeSql(() => [{ details: { asked: ["1"], cited: [] } }, { details: { nonsense: true } }]);
    expect(await createNeonPorts({ ...base, sql, meter: meter() }).citationHistory()).toEqual([{ asked: ["1"], cited: [] }]);
  });
});

describe("model calls", () => {
  it("meters each call and keeps decisions out of the call log", async () => {
    const budget = meter();
    const seen: unknown[] = [];
    const ports = createNeonPorts({
      ...base, sql: fakeSql().sql, meter: budget,
      decide: async (input) => {
        seen.push(input.call);
        return { choice: "yes", confidence: 1, modelId: "jev", latencyMs: 1 };
      },
      generate: async () => "g".repeat(9_000),
    });
    expect(await ports.judge({ state: { a: "b" }, instructions: "i", criteria: { yes: "y", no: "n" } })).toBe("yes");
    expect((await ports.generate("p")).length).toBeLessThanOrEqual(2_000);
    expect(seen).toEqual([{ suppressLog: true }]);
    expect(budget.used().neon_gateway).toBeCloseTo(PROVIDER_ESTIMATES.decisionUsd + PROVIDER_ESTIMATES.generationUsd);
  });

  it("makes one attempt per charge, with a length and time limit", async () => {
    const seen: Record<string, unknown>[] = [];
    const ports = createNeonPorts({
      ...base, sql: fakeSql().sql, meter: meter(),
      decide: async (input) => { seen.push(input.limits as never); return { choice: "yes", confidence: 1, modelId: "jev", latencyMs: 1 }; },
      generate: async (_prompt, limits) => { seen.push(limits as never); return "brief"; },
    });
    await ports.judge({ state: { a: "b" }, instructions: "i", criteria: { yes: "y", no: "n" } });
    await ports.generate("p");
    for (const limits of seen) expect(limits).toMatchObject({ maxRetries: 0, abortSignal: expect.any(AbortSignal) });
    expect(seen[1]).toMatchObject({ maxOutputTokens: expect.any(Number) });
  });

  it("fails on an empty brief instead of judging it", async () => {
    const ports = createNeonPorts({ ...base, sql: fakeSql().sql, meter: meter(), generate: async () => "  " });
    await expect(ports.generate("p")).rejects.toThrow();
  });

  it("does not call a provider it cannot pay for", async () => {
    let calls = 0;
    const ports = createNeonPorts({
      ...base, sql: fakeSql().sql, meter: createMeter([]),
      generate: async () => { calls += 1; return "x"; },
    });
    await expect(ports.generate("p")).rejects.toThrow(/reservation/);
    expect(calls).toBe(0);
  });
});

describe("treg calls", () => {
  it("is absent without a token", () => {
    const ports = createNeonPorts({ ...base, sql: fakeSql().sql, meter: meter() });
    expect(ports.search).toBeUndefined();
    expect(ports.citations).toBeUndefined();
  });

  it("searches on the free route and keeps only URL and text", async () => {
    const budget = meter();
    const { requests, fetcher } = treg({
      output: {
        posts: [
          { permalink: "/r/node/comments/a1/x", title: "Title", selftext: "Body".repeat(2_000), author: "someone" },
          { url: "http://insecure.example", title: "no" },
          { url: "https://reddit.com/empty" },
        ],
      },
      _treg: {},
    });
    const ports = createNeonPorts({ ...base, sql: fakeSql().sql, meter: budget, tregToken: "tok", fetcher });
    const { items } = await ports.search!("reddit", "deploy", 5, "0:0");
    expect(items).toHaveLength(1);
    expect(items[0]!.url).toBe("https://www.reddit.com/r/node/comments/a1/x");
    expect(items[0]!.text.startsWith("Title")).toBe(true);
    expect(items[0]!.text.length).toBeLessThanOrEqual(2_000);
    expect(JSON.stringify(items)).not.toContain("someone");
    expect(requests[0]!.url).toBe("https://treg.to/call/treg.reddit.search.posts:free");
    expect(requests[0]!.headers["Idempotency-Key"]).toBe("exp-1:2027-01-10:0:0");
    expect(requests[0]!.body).toEqual({ q: "deploy" });
    expect(budget.used().treg_free).toBe(1);
  });

  it("drops posts whose only text is a link, which nobody can judge", async () => {
    const { fetcher } = treg({
      output: {
        posts: [
          { url: "https://x.com/a/status/1", text: "https://t.co/abc123" },
          { url: "https://x.com/a/status/2", text: " https://t.co/abc123 https://t.co/def456 " },
          { url: "https://x.com/a/status/3", text: "How do I find users? https://t.co/abc123" },
        ],
      },
    });
    const ports = createNeonPorts({ ...base, sql: fakeSql().sql, meter: meter(), tregToken: "tok", fetcher });
    const { items } = await ports.search!("x", "users", 5, "0:0");
    expect(items.map((item) => item.url)).toEqual(["https://x.com/a/status/3"]);
  });

  it("caps results and treats an unknown body as an error, an empty list as zero", async () => {
    const many = { raw: { data: { children: Array.from({ length: 40 }, (_, i) => ({ data: { url: `https://a.com/${i}`, title: "t" } })) } } };
    const ports = (body: unknown) => createNeonPorts({ ...base, sql: fakeSql().sql, meter: meter(), tregToken: "tok", fetcher: treg(body).fetcher });
    expect((await ports(many).search!("x", "q", 100, "0:0")).items).toHaveLength(20);
    expect((await ports({ output: { tweets: [] } }).search!("x", "q", 5, "0:0")).items).toEqual([]);
    await expect(ports({ error: "quota" }).search!("x", "q", 5, "0:0")).rejects.toThrow();
    await expect(ports({ output: [{ weird: 1 }] }).search!("x", "q", 5, "0:0")).rejects.toThrow();
    await expect(ports({}).search!("web", "q", 5, "0:0")).rejects.toThrow();
  });

  it("returns only source URLs for an answer", async () => {
    const { requests, fetcher } = treg({ output: { result: { text: "answer", sources: [{ url: "https://a.com/x", title: "t" }, { nope: 1 }] } } });
    const ports = createNeonPorts({ ...base, sql: fakeSql().sql, meter: meter(), tregToken: "tok", fetcher });
    expect(await ports.citations!("which tool?", "1:0")).toEqual({ urls: ["https://a.com/x"], costUsd: 0 });
    expect(requests[0]!.url).toContain("cloro.ai-search.chatgpt.scrape:free");
    await expect(
      createNeonPorts({ ...base, sql: fakeSql().sql, meter: meter(), tregToken: "tok", fetcher: treg({}).fetcher }).citations!("q", "1:0"),
    ).rejects.toThrow();
  });
});
