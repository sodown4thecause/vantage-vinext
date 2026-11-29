import { describe, expect, it } from "vitest";
import { assertRealProvider, fixturesAllowed, isFixtureProvider } from "@/lib/collectors/provenance";
import { allCollectors, collectors, getCollector } from "@/lib/collectors/registry";
import type { CollectedConversation } from "@/lib/collectors/types";
import { xCollector } from "@/lib/collectors/x";

const DEMO_ENV = { VANTAGE_DEMO_FIXTURES: "true", NODE_ENV: "development" };

describe("collector registry (Slice 10 light subset)", () => {
  it("registers firecrawl-forum-sweep, the fixture watchlist lane and x; no cron, no other lanes yet", () => {
    expect(Object.keys(collectors).sort()).toEqual(["firecrawl-forum-sweep", "fixture-watchlist", "x"]);
    expect(allCollectors.map(c => c.name).sort()).toEqual(["firecrawl-forum-sweep", "fixture-watchlist", "x"]);
    expect(getCollector("x")).toBe(xCollector);
    expect(getCollector("hn")).toBeUndefined();
  });
});

describe("fixture provenance policy", () => {
  it("fails closed on fixture data in production unless ALLOW_FIXTURES opts in", () => {
    expect(isFixtureProvider("fixture")).toBe(true);
    expect(isFixtureProvider("scavio")).toBe(false);
    expect(fixturesAllowed({ NODE_ENV: "production" })).toBe(false);
    expect(fixturesAllowed({ NODE_ENV: "production", ALLOW_FIXTURES: "true" })).toBe(true);
    expect(fixturesAllowed({ NODE_ENV: "development" })).toBe(true);
    expect(() => assertRealProvider({ provider: "fixture" }, "x", { NODE_ENV: "production" }))
      .toThrow("fixture fallback is disabled in production");
    expect(() => assertRealProvider({ provider: "fixture" }, "x", { NODE_ENV: "production", ALLOW_FIXTURES: "true" }))
      .not.toThrow();
    expect(() => assertRealProvider({ provider: "scavio" }, "x", { NODE_ENV: "production" })).not.toThrow();
  });
});

describe("five-signal scorer provenance parity", () => {
  it("adapter-fetched X conversations carry source tags + provenance like Firecrawl-discovered ones", async () => {
    const result = await xCollector.run(
      { workspaceId: "ws-1", sourceId: "src-x", config: { query: "social listening", limit: 2 } },
      { env: DEMO_ENV },
    );
    expect(result.conversations).toHaveLength(2);
    const conversation: CollectedConversation = result.conversations[0]!;
    // Same CollectedConversation contract as the firecrawl-forum-sweep collector
    // (covered in test/forum-sweep.test.ts): url/title/text + provenance tags.
    expect(conversation.url).toBe("https://x.com/builder_jane/status/x-fixture-1");
    expect(conversation.author).toBe("builder_jane");
    expect(conversation.text).toContain("@builder_jane");
    expect(conversation.postedAt).toBe("2026-09-18T15:20:00.000Z");
    expect(conversation.metrics).toEqual({ likes: 12, reposts: 3, replies: 5 });
    expect(conversation.provenance).toEqual({ provider: "fixture", sourceType: "x", mocked: true,
      query: "social listening" });
    expect(result.nextState?.cursor).toBeNull();
  });

  it("marks scavio-sourced provenance as unmocked live data", () => {
    // Type-level contract: provenance.provider is the adapter name, mocked only for fixtures.
    const live: CollectedConversation["provenance"] = { provider: "scavio", sourceType: "x", mocked: false };
    expect(isFixtureProvider(live.provider)).toBe(false);
  });
});
