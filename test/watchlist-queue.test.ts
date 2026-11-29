import { describe, expect, it } from "vitest";

import type { RankedConversation } from "@/lib/agents/types";
import type { CollectedConversation } from "@/lib/collectors/types";
import { canonicalUrl } from "@/lib/collectors/firecrawl-forum-sweep";
import { classifyIntent, planQueue, threadKey } from "@/lib/jobs/queue";
import { scoreConversation } from "@/lib/scoring/five-signals";

const NOW = Date.parse("2026-11-29T00:00:00.000Z");
const OPTIONS = { liveHours: 72, archivalDays: 30, maxItems: 20, now: NOW };

function ranked(
  url: string,
  postedAt: string | undefined,
  text = "Looking for recommendations on a GTM tool for dev tools?",
): RankedConversation {
  const conversation: CollectedConversation = {
    url,
    title: text,
    text,
    ...(postedAt ? { postedAt } : {}),
    provenance: { provider: "fixture", sourceType: "web_search", mocked: true },
  };
  return {
    conversation,
    score: scoreConversation(conversation, { keywords: ["gtm", "dev tools"] }, { now: NOW }),
    operationId: "op-1",
    rankedAt: new Date(NOW).toISOString(),
  };
}

describe("thread identity", () => {
  it("collapses Reddit permalink shapes for the same post into one key", () => {
    const id = threadKey("https://www.reddit.com/r/dev/comments/q8v2k1/best_tool/?utm_source=share");
    expect(threadKey("https://old.reddit.com/r/dev/comments/q8v2k1/another_slug/?context=3")).toBe(id);
    expect(threadKey("https://www.reddit.com/r/dev/comments/q8v2k1")).toBe(id);
  });

  it("keeps different posts, hosts and non-thread pages separate", () => {
    const a = threadKey("https://www.reddit.com/r/dev/comments/q8v2k1/x");
    expect(threadKey("https://www.reddit.com/r/dev/comments/q8v2k2/x")).not.toBe(a);
    expect(threadKey("https://forum.example/r/dev/comments/q8v2k1/x")).not.toBe(a);
    expect(threadKey("https://www.reddit.com/r/dev/wiki/index")).toBe("reddit:/r/dev/wiki/index");
  });

  it("keeps a case-sensitive path as a distinct thread but ignores host case", () => {
    const upper = threadKey("https://Forum.Example/Threads/ABC-1");
    expect(threadKey("https://forum.example/Threads/abc-1")).not.toBe(upper);
    expect(threadKey("https://forum.example/threads/abc-1")).not.toBe(upper);
    expect(threadKey("https://FORUM.EXAMPLE/Threads/ABC-1")).toBe(upper);
  });

  it("rejects non-public URLs instead of queueing them", () => {
    expect(threadKey("javascript:alert(1)")).toBeUndefined();
    expect(threadKey("http://localhost:3000/thread")).toBeUndefined();
  });
});

describe("intent classification", () => {
  it("favours help and comparison threads", () => {
    expect(classifyIntent("Best GTM tool? Looking for recommendations")).toBe("help");
    expect(classifyIntent("Tool A vs Tool B for a solo dev")).toBe("comparison");
    expect(classifyIntent("Shipped our changelog today")).toBe("other");
  });
});

describe("queue planning", () => {
  it("creates one item per thread and isolates stale, unknown and duplicate rows", () => {
    const plan = planQueue(
      [
        ranked("https://www.reddit.com/r/dev/comments/aaa/live/?utm_source=share", "2026-11-28T09:00:00.000Z"),
        ranked("https://old.reddit.com/r/dev/comments/aaa/dup/?context=3", "2026-11-28T09:00:00.000Z"),
        ranked("https://github.com/org/repo/discussions/1", "2026-11-10T12:00:00.000Z"),
        ranked("https://www.reddit.com/r/dev/comments/bbb/old/", "2026-08-01T08:00:00.000Z"),
        ranked("https://stackoverflow.com/questions/1/no-date", undefined),
        ranked("https://stackoverflow.com/questions/2/bad-date", "not-a-date"),
      ],
      OPTIONS,
    );

    expect(plan.items.map((item) => item.window)).toEqual(["live", "archival"]);
    expect(plan.read).toBe(5);
    expect(plan.duplicates).toBe(1);
    expect(plan.isolated.map((entry) => entry.reason).sort()).toEqual([
      "duplicate",
      "stale",
      "unknown_timestamp",
      "unknown_timestamp",
    ]);
    // Nothing stale or undated leaks into the queue.
    expect(plan.items.some((item) => item.url.endsWith("/old/"))).toBe(false);
  });

  it("ranks live before archival and answers-first intent before the rest", () => {
    const plan = planQueue(
      [
        ranked("https://a.example/archival", "2026-11-10T12:00:00.000Z", "Shipped our changelog"),
        ranked("https://b.example/other-live", "2026-11-28T20:00:00.000Z", "Shipped our changelog"),
        ranked("https://c.example/help-live", "2026-11-28T18:00:00.000Z", "Best GTM tool? Looking for recommendations"),
      ],
      OPTIONS,
    );

    expect(plan.items.map((item) => item.url)).toEqual([
      "https://c.example/help-live",
      "https://b.example/other-live",
      "https://a.example/archival",
    ]);
    expect(plan.items.map((item) => item.window)).toEqual(["live", "live", "archival"]);
  });

  it("stores the canonical URL, not the tracking-parameter original", () => {
    const original =
      "https://www.reddit.com/r/dev/comments/aaa/live/?utm_source=share&utm_medium=web#comment";
    const plan = planQueue([ranked(original, "2026-11-28T09:00:00.000Z")], OPTIONS);

    expect(plan.items[0]?.url).toBe(canonicalUrl(original));
    expect(plan.items[0]?.url).not.toContain("utm_source");
    expect(plan.items[0]?.url).not.toContain("#");
  });

  it("does not let an undated or stale first copy hide a valid copy of the thread", () => {
    const valid = "https://www.reddit.com/r/dev/comments/ccc/live/";
    const undatedFirst = planQueue(
      [ranked(valid, undefined), ranked(valid, "2026-11-28T10:00:00.000Z")],
      OPTIONS,
    );
    expect(undatedFirst.items.map((item) => item.window)).toEqual(["live"]);
    expect(undatedFirst.duplicates).toBe(1);
    expect(undatedFirst.isolated.map((entry) => entry.reason)).toEqual(["duplicate"]);

    const staleFirst = planQueue(
      [ranked(valid, "2026-08-01T08:00:00.000Z"), ranked(valid, "2026-11-20T10:00:00.000Z")],
      OPTIONS,
    );
    expect(staleFirst.items.map((item) => item.window)).toEqual(["archival"]);
    expect(staleFirst.duplicates).toBe(1);
  });

  it("caps instead of promising a count, and reports the cap", () => {
    const rows = Array.from({ length: 5 }, (_, i) =>
      ranked(`https://x.example/thread-${i}`, "2026-11-28T10:00:00.000Z"),
    );
    const plan = planQueue(rows, { ...OPTIONS, maxItems: 2 });

    expect(plan.items).toHaveLength(2);
    expect(plan.capped).toBe(true);
    expect(plan.read).toBe(5);
  });

  it("is deterministic, so a replayed scan cannot duplicate a thread", () => {
    const rows = [ranked("https://www.reddit.com/r/dev/comments/aaa/live/", "2026-11-28T09:00:00.000Z")];
    const first = planQueue(rows, OPTIONS);
    const replay = planQueue([...rows, ...rows], OPTIONS);

    expect(replay.items.map((item) => item.url)).toEqual(first.items.map((item) => item.url));
    expect(replay.duplicates).toBe(1);
  });
});
