import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WATCH_URLS } from "../lib/experiments/competitors";
import { diffLines, MAX_CONTENT_BYTES, normalisePage, readPage } from "../lib/experiments/page-diff";
import job from "../functions/competitorwatch";

const sql = vi.hoisted(() => vi.fn());
vi.mock("@neondatabase/serverless", () => ({ neon: () => sql }));

const page = (price: string, extra = "") =>
  `# Pricing\n\nThe starter plan is ${price} per month and includes five seats, daily scans and email alerts.\n` +
  `The team plan adds shared queues, exports and an audit log for every decision your team records.\n` +
  `Annual billing gives two months free. Cancel any time from the settings page.\n${extra}`;

describe("page normalisation", () => {
  it("ignores relative dates, social counters, images and whitespace", () => {
    const a = normalisePage("Updated 2 minutes ago\n\n1,204 stars   42 forks\nStar 1.2k\n![logo](https://x.invalid/a.png?v=1)\n[Docs](https://x.invalid/docs?ref=1)\nTrusted by 900+ teams");
    const b = normalisePage("Updated 3 days ago\r\n1,377 stars 51 forks\nStar 1.3k\n![logo](https://x.invalid/b.png?v=2)\n[Docs](https://x.invalid/docs?ref=2)\n\n\nTrusted by 1,100+ teams  ");
    expect(a).toBe(b);
  });

  it("keeps prices, limits and dates, and counts added and removed lines", () => {
    expect(normalisePage("$29 for 5 users, 2,000 mentions")).toBe("$29 for 5 users, 2,000 mentions");
    expect(diffLines("a\nb\nb\nc", "a\nb\nd")).toEqual({ added: 1, removed: 2 });
  });

  it("reads plausible provider shapes and rejects the rest", () => {
    const text = page("$29");
    for (const data of [
      { markdown: text },
      { data: { markdown: text, metadata: { statusCode: 200 } } },
      { results: [{ success: true, markdown: { raw_markdown: text } }] },
      { output: { text } },
    ]) expect(readPage(data)).toContain("starter plan is $29");
    for (const data of [
      null, "text", { html: text }, { markdown: "too short" },
      { markdown: `Just a moment... Checking your browser before accessing the site. ${"x ".repeat(200)}` },
      { markdown: `Sign in to continue. Forgot your password? ${"x ".repeat(200)}` },
      { data: { markdown: text, metadata: { statusCode: 404 } } },
      { success: false, markdown: text },
    ]) expect(readPage(data)).toBeNull();
  });

  it("caps stored text at 100 KB", () => {
    const read = readPage({ markdown: "é plan line\n".repeat(20_000) })!;
    expect(Buffer.byteLength(read)).toBeLessThanOrEqual(MAX_CONTENT_BYTES);
    expect(MAX_CONTENT_BYTES).toBe(100 * 1024);
  });

  it("watches the 24 researched vendor URLs", () => {
    expect(new Set(WATCH_URLS).size).toBe(24);
    for (const url of WATCH_URLS) expect(url).toMatch(/^https:\/\//);
  });
});

const workspace = "dc559c97-64e4-47a1-8e65-80b4408131ca";
const delivery = (name = "competitor-watch") => new Request("https://function.invalid/run", {
  method: "POST",
  headers: { "x-neon-trigger-invocation-id": "run-1" },
  body: JSON.stringify({ version: 1, invocation_id: "run-1", trigger: { id: "t", name, type: "schedule" },
    data: { scheduled_at: "2027-02-01T01:15:00Z" } }),
});

let stored: Map<string, { sha: string; content: string }[]>;
let reserved: number;
let budgetLeft: number;
let provider: ReturnType<typeof vi.fn>;
let inFlight = 0;
let peak: number;
let readBarrier: (() => Promise<void>) | null = null;

/** Answers each scrape with `answer(url, endpoint)`; a number is an HTTP error status. */
function scrape(answer: (url: string, endpoint: string) => unknown) {
  provider = vi.fn(async (input: string, init: RequestInit) => {
    peak = Math.max(peak, ++inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    inFlight -= 1;
    const { url } = JSON.parse(init.body as string);
    const result = answer(url, input.split("/call/")[1]!);
    return typeof result === "number" ? new Response("secret body", { status: result }) : Response.json(result);
  });
  vi.stubGlobal("fetch", provider);
}
const run = async () => (await job.fetch(delivery())).json() as Promise<Record<string, unknown>>;
const snapshots = () => [...stored.values()].reduce((sum, list) => sum + list.length, 0);

beforeEach(() => {
  vi.spyOn(console, "info").mockImplementation(() => {});
  vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", workspace);
  vi.stubEnv("DATABASE_URL", "postgres://fake.invalid/test");
  vi.stubEnv("TREG_TOKEN", "fake-token");
  stored = new Map();
  reserved = 0;
  budgetLeft = 1000;
  inFlight = 0;
  readBarrier = null;
  peak = 0;
  sql.mockReset();
  sql.mockImplementation(async (strings: TemplateStringsArray, ...values: unknown[]) => {
    const text = strings.join("?");
    expect(values).toContain(workspace);
    if (/insert into provider_budget_days/i.test(text)) {
      if (reserved >= budgetLeft) return [];
      return [{ reserved: ++reserved }];
    }
    if (/update provider_budget_days/i.test(text)) return [];
    if (/insert into competitor_snapshots/i.test(text)) {
      // Like the one-per-day unique index: the same content on the same day is stored once.
      expect(text).toMatch(/on conflict do nothing\s+returning id/);
      const [, url, sha, content] = values as string[];
      const list = stored.get(url!) ?? [];
      if (list.some((row) => row.sha === sha)) return [];
      stored.set(url!, [...list, { sha: sha!, content: content! }]);
      return [{ id: `${url}:${sha}` }];
    }
    if (/from competitor_snapshots/i.test(text)) {
      const last = stored.get(values[1] as string)?.at(-1);
      if (values[1] === WATCH_URLS[0]) await readBarrier?.();
      return last ? [last] : [];
    }
    throw new Error("unexpected query");
  });
  scrape(() => ({ markdown: page("$29") }));
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("competitor-watch function", () => {
  it("stores first snapshots, then only real changes, and does not repeat on redelivery", async () => {
    expect(await run()).toMatchObject({ ok: true, status: "done", checked: 24, firstSeen: 24, changed: 0, failed: 0, skipped: 0 });
    expect(snapshots()).toBe(24);
    expect(reserved).toBe(24);
    expect(peak).toBeLessThanOrEqual(4);
    const [first, init] = provider.mock.calls[0] as [string, RequestInit];
    expect(first).toBe("https://treg.to/call/crawl4ai.web.scrape:free");
    expect(Number((init.headers as Record<string, string>)["X-Treg-Route-Max-Cost"])).toBeGreaterThan(0);

    scrape(() => ({ markdown: page("$29", "Updated 5 minutes ago\n") }));
    await run();
    scrape((url) => ({ markdown: page(url === WATCH_URLS[0] ? "$49" : "$29", "Updated 9 minutes ago\n") }));
    const before = snapshots();
    expect(await run()).toMatchObject({ changed: 1, unchanged: 23, changedUrls: [WATCH_URLS[0]], addedLines: 1, removedLines: 1 });
    expect(snapshots()).toBe(before + 1);
    expect(await run()).toMatchObject({ changed: 0, unchanged: 24 });
    expect(snapshots()).toBe(before + 1);
  });

  it("reports one change when two deliveries read before either writes", async () => {
    await run();
    scrape((url) => ({ markdown: page(url === WATCH_URLS[0] ? "$49" : "$29") }));
    let waiting = 0;
    let open!: () => void;
    const both = new Promise<void>((resolve) => { open = resolve; });
    readBarrier = async () => {
      if (++waiting === 2) open();
      await both;
    };
    const before = snapshots();
    const reports = await Promise.all([run(), run()]);
    expect(waiting).toBe(2);
    expect(snapshots()).toBe(before + 1);
    expect(reports.map((report) => report.changed).sort()).toEqual([0, 1]);
  });

  it("falls back to firecrawl once and never overwrites with a failed page", async () => {
    scrape((url, endpoint) => {
      if (url === WATCH_URLS[0]) return endpoint === "firecrawl.web.scrape:free" ? { data: { markdown: page("$29") } } : 502;
      if (url === WATCH_URLS[1]) return { markdown: "Just a moment..." };
      return { markdown: page("$29") };
    });
    const report = await run();
    expect(report).toMatchObject({ ok: true, checked: 24, firstSeen: 23, failed: 1 });
    expect(stored.has(WATCH_URLS[1]!)).toBe(false);
    expect(reserved).toBe(26);
    expect(provider).toHaveBeenCalledTimes(26);
    const fallback = provider.mock.calls.map((call) => JSON.parse((call[1] as RequestInit).body as string))
      .find((body) => body.formats);
    expect(fallback.formats).toEqual(["markdown"]);
    expect(JSON.stringify(report)).not.toContain("secret body");
  });

  it("stops when the budget runs out and reports what it skipped", async () => {
    budgetLeft = 6;
    const report = await run();
    expect(report).toMatchObject({ ok: true, checked: 6, skipped: 18 });
    expect(provider).toHaveBeenCalledTimes(6);
  });

  it("is not ok when every page fails", async () => {
    scrape(() => 500);
    const response = await job.fetch(delivery());
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ ok: false, checked: 24, failed: 24 });
    expect(snapshots()).toBe(0);
  });

  it("does nothing without a treg token", async () => {
    vi.stubEnv("TREG_TOKEN", "");
    expect(await run()).toMatchObject({ ok: true, status: "no_data", checked: 0 });
    expect(provider).not.toHaveBeenCalled();
    expect(sql).not.toHaveBeenCalled();
  });

  it("rejects other triggers and a bad workspace without querying", async () => {
    expect((await job.fetch(delivery("gsc-opportunities"))).status).toBe(403);
    vi.stubEnv("CLIENT_ZERO_WORKSPACE_ID", "nope");
    expect((await job.fetch(delivery())).status).toBe(500);
    expect(sql).not.toHaveBeenCalled();
    expect(provider).not.toHaveBeenCalled();
  });
});
