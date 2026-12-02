import fs from "node:fs";
import path from "node:path";
import { beforeEach, describe, expect, expectTypeOf, it, vi } from "vitest";
import type {
  ExemplarJudgment,
  ExemplarSplit,
  ExemplarStatus,
  SaveExemplarInput,
} from "@/lib/exemplars/types";

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";

/**
 * Issue #89: workspace-scoped exemplar store, API and policy tests.
 *
 * Policy pins from the issue and docs/product-frame.md:
 * - save / exclude / export / delete lifecycle, isolated per workspace;
 * - consent + source origin + permalink + original postedAt + approved draft
 *   diff + policy/version + human why/tag + no-reply judgment;
 * - useForLearning is an explicit opt-in gate: only eligible examples reach
 *   learning;
 * - canonical permalink dedup; thread duplicates never cross train/holdout
 *   (split is a pure function of community + thread, never of time);
 * - upvotes are never a quality label;
 * - metrics and telemetry are aggregates/ids only, never raw text.
 *
 * Route conventions follow test/artifacts-route.test.ts: memory backend,
 * 400 invalid_request, authorization status + {error:"forbidden"},
 * 404 not_found, 204 empty delete.
 */

const captureSpy = vi.hoisted(() => vi.fn());
vi.mock("@/lib/analytics/posthog", () => ({
  requestAnalytics: async () => ({
    analytics: { capture: captureSpy, isFeatureEnabled: async () => false },
  }),
}));

const EXCERPT_SENTINEL = "EXCERPT-SENTINEL-9f3a";
const WHY_SENTINEL = "WHY-SENTINEL-7c1b";
const WEAKER_SENTINEL = "WEAKER-SENTINEL-2d8e";
const DIFF_SENTINEL = "DIFF-SENTINEL-4b6f";

const validSource = {
  community: "hacker-news",
  threadId: "item-41234567",
  permalink: "https://news.ycombinator.com/item?id=41234567",
  postedAt: "2026-05-14T09:30:00.000Z",
};

const validInput = {
  source: validSource,
  excerpt: EXCERPT_SENTINEL,
  judgment: "preferred" as const,
  why: WHY_SENTINEL,
  tags: ["latency", "founder-edit"],
  consent: { consentToStore: true as const, useForLearning: true },
  policyVersion: "reply-policy@3",
  weakerExcerpt: WEAKER_SENTINEL,
  approvedDraftDiff: { draftId: "draft-1", diff: DIFF_SENTINEL },
};

const validBody = { workspaceId: DEV_WORKSPACE_ID, ...validInput };

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  captureSpy.mockClear();
  vi.resetModules();
  const { resetExemplarMemoryStore } = await import("@/lib/exemplars/store");
  resetExemplarMemoryStore();
});

describe("canonical permalink + split helpers", () => {
  it("canonicalizes permalinks: lowercase host, no fragment/tracking params/trailing slash", async () => {
    const { canonicalizePermalink } = await import("@/lib/exemplars/store");
    // HN identity lives in the query string: `id` must survive canonicalization.
    expect(
      canonicalizePermalink("https://News.YCombinator.com/item?id=41234567#reply"),
    ).toBe("https://news.ycombinator.com/item?id=41234567");
    expect(
      canonicalizePermalink("https://example.com/thread/?utm_source=x&ref=y"),
    ).toBe("https://example.com/thread");
    expect(canonicalizePermalink("https://example.com/thread/")).toBe(
      "https://example.com/thread",
    );
  });

  it("rejects non-http(s) permalink schemes with a validation error", async () => {
    const { canonicalizePermalink } = await import("@/lib/exemplars/store");
    for (const permalink of [
      "javascript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "ftp://example.com/thread",
      "mailto:dev@example.com",
    ]) {
      expect(() => canonicalizePermalink(permalink), permalink).toThrow(TypeError);
    }
  });

  it("rejects permalinks with embedded username/password credentials", async () => {
    const { canonicalizePermalink } = await import("@/lib/exemplars/types");
    for (const permalink of [
      "https://user:pass@news.ycombinator.com/item?id=41234567",
      "https://user@news.ycombinator.com/item?id=41234567",
      "https://:pass@news.ycombinator.com/item?id=41234567",
    ]) {
      expect(() => canonicalizePermalink(permalink), permalink).toThrow(TypeError);
    }
  });
  it("strips the trailing slash before query params, so slash variants canonicalize identically", async () => {
    const { canonicalizePermalink } = await import("@/lib/exemplars/store");
    expect(canonicalizePermalink("https://example.com/thread/?id=5")).toBe(
      "https://example.com/thread?id=5",
    );
    expect(canonicalizePermalink("https://example.com/thread/?id=5")).toBe(
      canonicalizePermalink("https://example.com/thread?id=5"),
    );
    // Root path keeps its slash; identity params survive tracking cleanup.
    expect(canonicalizePermalink("https://example.com/?id=5&utm_source=x")).toBe(
      "https://example.com/?id=5",
    );
  });

  it("normalizes mobile/old host aliases to the canonical community host", async () => {
    const { canonicalizePermalink } = await import("@/lib/exemplars/store");
    expect(canonicalizePermalink("https://mobile.twitter.com/u/status/1")).toBe(
      "https://x.com/u/status/1",
    );
    expect(canonicalizePermalink("https://m.twitter.com/u/status/1")).toBe(
      "https://x.com/u/status/1",
    );
    for (const host of ["old.reddit.com", "i.reddit.com", "np.reddit.com"]) {
      expect(canonicalizePermalink(`https://${host}/r/dev/comments/abc`)).toBe(
        "https://reddit.com/r/dev/comments/abc",
      );
    }
  });

  it("exports the one canonicalizer from the types contract module for downstream reuse", async () => {
    const fromTypes = await import("@/lib/exemplars/types");
    const fromStore = await import("@/lib/exemplars/store");
    // #90 / eval suites must reuse this exact function, never a second copy.
    expect(fromTypes.canonicalizePermalink).toBe(fromStore.canonicalizePermalink);
    expect(fromTypes.canonicalizePermalink("https://example.com/thread/?id=5")).toBe(
      "https://example.com/thread?id=5",
    );
  });

  it("split is deterministic per community+thread and ignores time entirely", async () => {
    const { splitForThread } = await import("@/lib/exemplars/store");
    const a = splitForThread("hacker-news", "item-41234567");
    expect(["train", "holdout"]).toContain(a);
    expect(splitForThread("hacker-news", "item-41234567")).toBe(a);
    // Same thread id in another community is a different holdout universe.
    const both = new Set(
      Array.from({ length: 40 }, (_, i) => splitForThread("reddit", `t-${i}`)),
    );
    expect(both).toEqual(new Set(["train", "holdout"]));
  });
});

describe("exemplar store: workspace isolation and lifecycle", () => {
  it("never lists, excludes, restores or deletes across workspaces", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const saved = await memoryExemplarStore.save("ws-a", validInput);

    expect(await memoryExemplarStore.list("ws-b")).toEqual([]);
    expect(await memoryExemplarStore.learning("ws-b")).toEqual([]);
    expect(await memoryExemplarStore.exclude("ws-b", saved.id)).toBeNull();
    expect(await memoryExemplarStore.restore("ws-b", saved.id)).toBeNull();
    expect(await memoryExemplarStore.delete("ws-b", saved.id)).toBe(false);
    // The foreign attempts did not touch ws-a's exemplar.
    const [still] = await memoryExemplarStore.list("ws-a");
    expect(still?.status).toBe("saved");
  });

  it("saves with provenance, canonical permalink, split and pinned view shape", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const view = await memoryExemplarStore.save("ws-a", {
      ...validInput,
      source: { ...validSource, permalink: `${validSource.permalink}&utm_source=x#frag` },
    });
    expect(Object.keys(view).sort()).toEqual(
      [
        "id",
        "source",
        "excerpt",
        "judgment",
        "why",
        "tags",
        "consent",
        "policyVersion",
        "weakerExcerpt",
        "approvedDraftDiff",
        "status",
        "split",
        "createdAt",
      ].sort(),
    );
    expect(view.source.permalink).toBe("https://news.ycombinator.com/item?id=41234567");
    expect(view.source.postedAt).toBe(validSource.postedAt);
    expect(view.status).toBe("saved");
    expect(view.split).toBe(
      (await import("@/lib/exemplars/store")).splitForThread(
        validSource.community,
        validSource.threadId,
      ),
    );
    expect(Number.isNaN(Date.parse(view.createdAt))).toBe(false);
  });

  it("rejects a duplicate canonical permalink within the workspace only", async () => {
    const { memoryExemplarStore, DuplicatePermalinkError } = await import(
      "@/lib/exemplars/store"
    );
    await memoryExemplarStore.save("ws-a", validInput);
    await expect(
      memoryExemplarStore.save("ws-a", {
        ...validInput,
        source: { ...validSource, permalink: `${validSource.permalink}#again` },
      }),
    ).rejects.toBeInstanceOf(DuplicatePermalinkError);
    // Another workspace may keep the same public thread.
    await expect(memoryExemplarStore.save("ws-b", validInput)).resolves.toBeTruthy();
  });

  it("refuses to save a non-http(s) permalink and stores nothing", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    await expect(
      memoryExemplarStore.save("ws-a", {
        ...validInput,
        source: { ...validSource, permalink: "javascript:alert(1)" },
      }),
    ).rejects.toThrow(TypeError);
    expect(await memoryExemplarStore.list("ws-a")).toEqual([]);
  });

  it("dedupes trailing-slash and host-alias variants of the same permalink", async () => {
    const { memoryExemplarStore, DuplicatePermalinkError } = await import(
      "@/lib/exemplars/store"
    );
    await memoryExemplarStore.save("ws-a", {
      ...validInput,
      source: { ...validSource, permalink: "https://example.com/thread/?id=5" },
    });
    await expect(
      memoryExemplarStore.save("ws-a", {
        ...validInput,
        source: { ...validSource, permalink: "https://example.com/thread?id=5" },
      }),
    ).rejects.toBeInstanceOf(DuplicatePermalinkError);
    await memoryExemplarStore.save("ws-a", {
      ...validInput,
      source: {
        ...validSource,
        community: "reddit",
        threadId: "t3-abc",
        permalink: "https://old.reddit.com/r/dev/comments/abc",
      },
    });
    await expect(
      memoryExemplarStore.save("ws-a", {
        ...validInput,
        source: {
          ...validSource,
          community: "reddit",
          threadId: "t3-abc",
          permalink: "https://np.reddit.com/r/dev/comments/abc",
        },
      }),
    ).rejects.toBeInstanceOf(DuplicatePermalinkError);
  });

  it("keeps every comment of one thread on one split side, whatever the dates", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const first = await memoryExemplarStore.save("ws-a", validInput);
    const later = await memoryExemplarStore.save("ws-a", {
      ...validInput,
      source: {
        ...validSource,
        permalink: "https://news.ycombinator.com/item?id=41234568",
        postedAt: "2026-09-02T18:00:00.000Z",
      },
    });
    expect(later.split).toBe(first.split);
    const metrics = await memoryExemplarStore.metrics("ws-a");
    expect(metrics.bySplit[first.split]).toBe(2);
  });

  it("exclude removes from learning, restore re-admits only if still opted in", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const saved = await memoryExemplarStore.save("ws-a", validInput);
    expect((await memoryExemplarStore.learning("ws-a")).map((e) => e.id)).toEqual([
      saved.id,
    ]);

    const excluded = await memoryExemplarStore.exclude("ws-a", saved.id);
    expect(excluded?.status).toBe("excluded");
    expect(await memoryExemplarStore.learning("ws-a")).toEqual([]);

    const restored = await memoryExemplarStore.restore("ws-a", saved.id);
    expect(restored?.status).toBe("saved");
    expect((await memoryExemplarStore.learning("ws-a")).map((e) => e.id)).toEqual([
      saved.id,
    ]);
  });

  it("delete removes the exemplar entirely", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const saved = await memoryExemplarStore.save("ws-a", validInput);
    expect(await memoryExemplarStore.delete("ws-a", saved.id)).toBe(true);
    expect(await memoryExemplarStore.list("ws-a")).toEqual([]);
    expect(await memoryExemplarStore.delete("ws-a", saved.id)).toBe(false);
    // Dedup dies with the row: the permalink can be saved again.
    await expect(memoryExemplarStore.save("ws-a", validInput)).resolves.toBeTruthy();
  });

  it("returns defensive copies: callers cannot mutate stored records", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const input = {
      ...validInput,
      tags: [...validInput.tags],
      approvedDraftDiff: { draftId: "draft-1", diff: DIFF_SENTINEL },
    };
    const saved = await memoryExemplarStore.save("ws-a", input);
    // Mutate every returned surface deeply; none may reach the Map record.
    saved.excerpt = "MUTATED";
    saved.tags.push("mutated");
    saved.consent.useForLearning = false;
    saved.source.community = "mutated";
    saved.approvedDraftDiff!.diff = "MUTATED";
    // Mutating the save input after the call must not reach the record either.
    input.approvedDraftDiff!.diff = "MUTATED-INPUT";
    input.tags.push("mutated-input");
    const fetched = await memoryExemplarStore.get("ws-a", saved.id);
    expect(fetched?.excerpt).toBe(EXCERPT_SENTINEL);
    expect(fetched?.tags).toEqual(["latency", "founder-edit"]);
    expect(fetched?.consent.useForLearning).toBe(true);
    expect(fetched?.source.community).toBe("hacker-news");
    expect(fetched?.approvedDraftDiff?.diff).toBe(DIFF_SENTINEL);
    const [listed] = await memoryExemplarStore.list("ws-a");
    listed!.excerpt = "MUTATED";
    listed!.consent.useForLearning = false;
    const excluded = await memoryExemplarStore.exclude("ws-a", saved.id);
    excluded!.excerpt = "MUTATED";
    excluded!.status = "saved";
    const restored = await memoryExemplarStore.restore("ws-a", saved.id);
    restored!.excerpt = "MUTATED";
    restored!.tags.length = 0;
    const [learned] = await memoryExemplarStore.learning("ws-a");
    learned!.excerpt = "MUTATED";
    learned!.why = "MUTATED";
    const after = await memoryExemplarStore.get("ws-a", saved.id);
    expect(after?.excerpt).toBe(EXCERPT_SENTINEL);
    expect(after?.why).toBe(WHY_SENTINEL);
    expect(after?.status).toBe("saved");
    expect(after?.tags).toEqual(["latency", "founder-edit"]);
    expect(after?.consent.useForLearning).toBe(true);
    expect(after?.approvedDraftDiff?.diff).toBe(DIFF_SENTINEL);
  });
  it("lists newest first", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const first = await memoryExemplarStore.save("ws-a", validInput);
    const second = await memoryExemplarStore.save("ws-a", {
      ...validInput,
      source: { ...validSource, permalink: "https://news.ycombinator.com/item?id=9" },
    });
    expect((await memoryExemplarStore.list("ws-a")).map((e) => e.id)).toEqual([
      second.id,
      first.id,
    ]);
  });
});

describe("learning eligibility gate", () => {
  it("requires opt-in, consent, saved status and a human why", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const optedOut = await memoryExemplarStore.save("ws-a", {
      ...validInput,
      source: { ...validSource, permalink: "https://news.ycombinator.com/item?id=1" },
      consent: { consentToStore: true, useForLearning: false },
    });
    const noReply = await memoryExemplarStore.save("ws-a", {
      ...validInput,
      source: { ...validSource, permalink: "https://news.ycombinator.com/item?id=2" },
      judgment: "no_reply",
      excerpt: "",
      weakerExcerpt: null,
      approvedDraftDiff: null,
    });
    expect((await memoryExemplarStore.learning("ws-a")).map((e) => e.id)).toEqual([
      noReply.id,
    ]);
    expect(optedOut.status).toBe("saved"); // stored, just not eligible
  });

  it("never treats upvotes as a quality label", async () => {
    const { memoryExemplarStore, eligibleForLearning } = await import(
      "@/lib/exemplars/store"
    );
    const view = await memoryExemplarStore.save("ws-a", {
      ...validInput,
      // Untrusted extra fields must not leak into the view or the gate.
      ...({ upvotes: 9999, score: 9999, quality: "high" } as object),
    });
    expect(view).not.toHaveProperty("upvotes");
    expect(view).not.toHaveProperty("score");
    expect(view).not.toHaveProperty("quality");
    expect(eligibleForLearning(view)).toBe(true);
    expect(eligibleForLearning({ ...view, judgment: "no_reply" })).toBe(true);
    expect(eligibleForLearning({ ...view, why: "   " })).toBe(false);
    expect(
      eligibleForLearning({ ...view, consent: { consentToStore: true, useForLearning: false } }),
    ).toBe(false);
    expect(eligibleForLearning({ ...view, status: "excluded" })).toBe(false);
  });
});

describe("aggregate-only metrics", () => {
  it("counts by status/judgment/split/community/month and never exposes text", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    const a = await memoryExemplarStore.save("ws-a", validInput);
    await memoryExemplarStore.save("ws-a", {
      ...validInput,
      source: {
        community: "reddit",
        threadId: "t3-abc",
        permalink: "https://reddit.com/r/dev/comments/abc",
        postedAt: "2026-06-01T00:00:00.000Z",
      },
      judgment: "no_reply",
      excerpt: "",
      consent: { consentToStore: true, useForLearning: false },
    });
    await memoryExemplarStore.exclude("ws-a", a.id);

    const metrics = await memoryExemplarStore.metrics("ws-a");
    expect(metrics).toEqual({
      total: 2,
      saved: 1,
      excluded: 1,
      eligible: 0,
      byJudgment: { preferred: 1, no_reply: 1 },
      bySplit: { train: expect.any(Number), holdout: expect.any(Number) },
      byCommunity: { "hacker-news": 1, reddit: 1 },
      byMonth: { "2026-05": 1, "2026-06": 1 },
    });
    expect(metrics.bySplit.train + metrics.bySplit.holdout).toBe(2);
    const serialized = JSON.stringify(metrics);
    for (const sentinel of [EXCERPT_SENTINEL, WHY_SENTINEL, WEAKER_SENTINEL, DIFF_SENTINEL]) {
      expect(serialized).not.toContain(sentinel);
    }
    expect(serialized).not.toContain("news.ycombinator.com");
  });
  it("counts a '__proto__' community as an own key in byCommunity", async () => {
    const { memoryExemplarStore } = await import("@/lib/exemplars/store");
    await memoryExemplarStore.save("ws-a", {
      ...validInput,
      source: {
        ...validSource,
        community: "__proto__",
        permalink: "https://example.com/proto-thread",
      },
    });
    const metrics = await memoryExemplarStore.metrics("ws-a");
    expect(metrics.total).toBe(1);
    expect(Object.keys(metrics.byCommunity)).toEqual(["__proto__"]);
    expect(metrics.byCommunity["__proto__"]).toBe(1);
  });
});

async function loadRoute() {
  return await import("@/app/api/workspace/exemplars/route");
}
async function loadItemRoute() {
  return await import("@/app/api/workspace/exemplars/[id]/route");
}
async function loadExportRoute() {
  return await import("@/app/api/workspace/exemplars/export/route");
}

const getList = (query: string) =>
  new Request(`https://vantage.test/api/workspace/exemplars${query}`);
const post = (body: unknown) =>
  new Request("https://vantage.test/api/workspace/exemplars", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const patch = (id: string, body: unknown) =>
  new Request(`https://vantage.test/api/workspace/exemplars/${id}`, {
    method: "PATCH",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
const del = (id: string, query: string) =>
  new Request(`https://vantage.test/api/workspace/exemplars/${id}${query}`, {
    method: "DELETE",
  });
const itemCtx = (id: string) => ({ params: Promise.resolve({ id }) });

describe("GET/POST /api/workspace/exemplars", () => {
  it("400s an invalid list request before authorization", async () => {
    const { GET } = await loadRoute();
    for (const query of ["", "?workspaceId=nope"]) {
      const res = await GET(getList(query));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });

  it("403s a workspace the caller cannot access", async () => {
    const { GET, POST } = await loadRoute();
    const list = await GET(getList(`?workspaceId=${OTHER_WORKSPACE_ID}`));
    expect(list.status).toBe(403);
    expect(await list.json()).toEqual({ error: "forbidden" });
    const save = await POST(post({ ...validBody, workspaceId: OTHER_WORKSPACE_ID }));
    expect(save.status).toBe(403);
    expect(await save.json()).toEqual({ error: "forbidden" });
  });

  it("400s invalid save bodies (consent, provenance, judgment, why, policy)", async () => {
    const { POST } = await loadRoute();
    const invalid = [
      { ...validBody, consent: { consentToStore: false, useForLearning: true } },
      { ...validBody, consent: { consentToStore: true } },
      { ...validBody, judgment: "upvoted" },
      { ...validBody, why: "   " },
      { ...validBody, policyVersion: "" },
      { ...validBody, source: { ...validSource, permalink: "not-a-url" } },
      { ...validBody, source: { ...validSource, postedAt: "yesterday" } },
      { ...validBody, source: { ...validSource, threadId: "" } },
      { ...validBody, source: { ...validSource, community: "" } },
    ];
    for (const body of invalid) {
      const res = await POST(post(body));
      expect(res.status, JSON.stringify(body).slice(0, 100)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });

  it("400s javascript:, data:, ftp: and mailto: permalinks", async () => {
    const { POST } = await loadRoute();
    for (const permalink of [
      "javascript:alert(1)",
      "data:text/html;base64,PHNjcmlwdD4=",
      "ftp://example.com/thread",
      "mailto:dev@example.com",
    ]) {
      const res = await POST(
        post({ ...validBody, source: { ...validSource, permalink } }),
      );
      expect(res.status, permalink).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });

  it("201s an ISO-8601 postedAt with a numeric UTC offset", async () => {
    const { POST } = await loadRoute();
    const postedAt = "2026-05-14T09:30:00+02:00";
    const res = await POST(post({ ...validBody, source: { ...validSource, postedAt } }));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { exemplar: { source: { postedAt: string } } };
    expect(body.exemplar.source.postedAt).toBe(postedAt);
  });
  it("400s a no_reply judgment carrying a nonempty excerpt", async () => {
    const { POST } = await loadRoute();
    const res = await POST(
      post({ ...validBody, judgment: "no_reply", excerpt: EXCERPT_SENTINEL }),
    );
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual({ error: "invalid_request" });
    const ok = await POST(
      post({
        ...validBody,
        judgment: "no_reply",
        excerpt: "",
        weakerExcerpt: null,
        approvedDraftDiff: null,
      }),
    );
    expect(ok.status).toBe(201);
  });
  it("400s permalinks with embedded credentials", async () => {
    const { POST } = await loadRoute();
    for (const permalink of [
      "https://user:pass@news.ycombinator.com/item?id=41234567",
      "https://user@news.ycombinator.com/item?id=41234567",
    ]) {
      const res = await POST(
        post({ ...validBody, source: { ...validSource, permalink } }),
      );
      expect(res.status, permalink).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });
  it("201s a saved exemplar and lists it for the authorized workspace", async () => {
    const { GET, POST } = await loadRoute();
    const res = await POST(post(validBody));
    expect(res.status).toBe(201);
    const body = (await res.json()) as { exemplar: { id: string; status: string } };
    expect(body.exemplar.status).toBe("saved");
    const list = await GET(getList(`?workspaceId=${DEV_WORKSPACE_ID}`));
    expect(list.status).toBe(200);
    const listed = (await list.json()) as { exemplars: { id: string }[] };
    expect(listed.exemplars.map((e) => e.id)).toEqual([body.exemplar.id]);
  });

  it("409s a duplicate canonical permalink", async () => {
    const { POST } = await loadRoute();
    expect((await POST(post(validBody))).status).toBe(201);
    const res = await POST(
      post({
        ...validBody,
        source: { ...validSource, permalink: `${validSource.permalink}#dup` },
      }),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "duplicate_permalink" });
  });
  it("409s a trailing-slash variant with query params as the same permalink", async () => {
    const { POST } = await loadRoute();
    expect(
      (
        await POST(
          post({
            ...validBody,
            source: { ...validSource, permalink: "https://example.com/thread/?id=5" },
          }),
        )
      ).status,
    ).toBe(201);
    const res = await POST(
      post({
        ...validBody,
        source: { ...validSource, permalink: "https://example.com/thread?id=5" },
      }),
    );
    expect(res.status).toBe(409);
    expect(await res.json()).toEqual({ error: "duplicate_permalink" });
  });
});

describe("PATCH/DELETE /api/workspace/exemplars/[id]", () => {
  async function saveOne(): Promise<string> {
    const { POST } = await loadRoute();
    const res = await POST(post(validBody));
    return ((await res.json()) as { exemplar: { id: string } }).exemplar.id;
  }

  it("400s invalid id, workspaceId or action before authorization", async () => {
    const { PATCH } = await loadItemRoute();
    const badId = await PATCH(
      patch("not-a-uuid", { workspaceId: DEV_WORKSPACE_ID, action: "exclude" }),
      itemCtx("not-a-uuid"),
    );
    expect(badId.status).toBe(400);
    const badAction = await PATCH(
      patch(DEV_WORKSPACE_ID, { workspaceId: DEV_WORKSPACE_ID, action: "promote" }),
      itemCtx(DEV_WORKSPACE_ID),
    );
    expect(badAction.status).toBe(400);
  });

  it("403s a workspace the caller cannot access", async () => {
    const id = await saveOne();
    const { PATCH, DELETE } = await loadItemRoute();
    const res = await PATCH(
      patch(id, { workspaceId: OTHER_WORKSPACE_ID, action: "exclude" }),
      itemCtx(id),
    );
    expect(res.status).toBe(403);
    const gone = await DELETE(del(id, `?workspaceId=${OTHER_WORKSPACE_ID}`), itemCtx(id));
    expect(gone.status).toBe(403);
    // The dev workspace's exemplar is untouched by the foreign attempts.
    const { GET } = await loadRoute();
    const list = (await (await GET(getList(`?workspaceId=${DEV_WORKSPACE_ID}`))).json()) as {
      exemplars: { status: string }[];
    };
    expect(list.exemplars[0]?.status).toBe("saved");
  });

  it("excludes and restores, and 404s unknown ids", async () => {
    const id = await saveOne();
    const { PATCH } = await loadItemRoute();
    const missing = await PATCH(
      patch("00000000-0000-4000-8000-000000000099", {
        workspaceId: DEV_WORKSPACE_ID,
        action: "exclude",
      }),
      itemCtx("00000000-0000-4000-8000-000000000099"),
    );
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "not_found" });

    const excluded = await PATCH(
      patch(id, { workspaceId: DEV_WORKSPACE_ID, action: "exclude" }),
      itemCtx(id),
    );
    expect(excluded.status).toBe(200);
    expect(((await excluded.json()) as { exemplar: { status: string } }).exemplar.status).toBe(
      "excluded",
    );
    const restored = await PATCH(
      patch(id, { workspaceId: DEV_WORKSPACE_ID, action: "restore" }),
      itemCtx(id),
    );
    expect(((await restored.json()) as { exemplar: { status: string } }).exemplar.status).toBe(
      "saved",
    );
  });

  it("204s delete, then 404s; the list is empty afterwards", async () => {
    const id = await saveOne();
    const { DELETE } = await loadItemRoute();
    const removed = await DELETE(del(id, `?workspaceId=${DEV_WORKSPACE_ID}`), itemCtx(id));
    expect(removed.status).toBe(204);
    expect(await removed.text()).toBe("");
    const again = await DELETE(del(id, `?workspaceId=${DEV_WORKSPACE_ID}`), itemCtx(id));
    expect(again.status).toBe(404);
    const { GET } = await loadRoute();
    const list = (await (await GET(getList(`?workspaceId=${DEV_WORKSPACE_ID}`))).json()) as {
      exemplars: unknown[];
    };
    expect(list.exemplars).toEqual([]);
  });
});

describe("GET /api/workspace/exemplars/export", () => {
  const exportReq = (query: string) =>
    new Request(`https://vantage.test/api/workspace/exemplars/export${query}`);

  it("400s invalid workspace/scope and 403s a foreign workspace", async () => {
    const { GET } = await loadExportRoute();
    expect((await GET(exportReq(""))).status).toBe(400);
    expect(
      (await GET(exportReq(`?workspaceId=${DEV_WORKSPACE_ID}&scope=nope`))).status,
    ).toBe(400);
    const foreign = await GET(exportReq(`?workspaceId=${OTHER_WORKSPACE_ID}`));
    expect(foreign.status).toBe(403);
    expect(await foreign.json()).toEqual({ error: "forbidden" });
  });

  it("exports everything by default and only eligible examples for scope=learning", async () => {
    const { POST } = await loadRoute();
    const { PATCH } = await loadItemRoute();
    const kept = (await (await POST(post(validBody))).json()) as {
      exemplar: { id: string };
    };
    const optedOut = (await (
      await POST(
        post({
          ...validBody,
          source: { ...validSource, permalink: "https://news.ycombinator.com/item?id=2" },
          consent: { consentToStore: true, useForLearning: false },
        }),
      )
    ).json()) as { exemplar: { id: string } };
    await PATCH(
      patch(kept.exemplar.id, { workspaceId: DEV_WORKSPACE_ID, action: "exclude" }),
      itemCtx(kept.exemplar.id),
    );

    const { GET } = await loadExportRoute();
    const all = (await (
      await GET(exportReq(`?workspaceId=${DEV_WORKSPACE_ID}`))
    ).json()) as { exemplars: { id: string }[] };
    expect(all.exemplars.map((e) => e.id).sort()).toEqual(
      [kept.exemplar.id, optedOut.exemplar.id].sort(),
    );
    const learning = (await (
      await GET(exportReq(`?workspaceId=${DEV_WORKSPACE_ID}&scope=learning`))
    ).json()) as { exemplars: unknown[] };
    expect(learning.exemplars).toEqual([]);
  });
});

describe("telemetry is aggregates only", () => {
  it("captures lifecycle events with ids/community/split/judgment, never raw text", async () => {
    const { POST } = await loadRoute();
    const { PATCH, DELETE } = await loadItemRoute();
    const created = (await (await POST(post(validBody))).json()) as {
      exemplar: { id: string; split: string };
    };
    await PATCH(
      patch(created.exemplar.id, { workspaceId: DEV_WORKSPACE_ID, action: "exclude" }),
      itemCtx(created.exemplar.id),
    );
    await DELETE(
      del(created.exemplar.id, `?workspaceId=${DEV_WORKSPACE_ID}`),
      itemCtx(created.exemplar.id),
    );

    expect(captureSpy.mock.calls.map((call) => call[0])).toEqual([
      "exemplar_saved",
      "exemplar_excluded",
      "exemplar_deleted",
    ]);
    for (const call of captureSpy.mock.calls) {
      const properties = call[2] as Record<string, unknown>;
      expect(Object.keys(properties).sort()).toEqual(
        ["community", "exemplarId", "judgment", "split", "workspaceId"].sort(),
      );
      expect(properties.workspaceId).toBe(DEV_WORKSPACE_ID);
      expect(properties.exemplarId).toBe(created.exemplar.id);
      expect(properties.community).toBe("hacker-news");
      expect(properties.split).toBe(created.exemplar.split);
      expect(properties.judgment).toBe("preferred");
    }
    const serialized = JSON.stringify(captureSpy.mock.calls);
    for (const sentinel of [
      EXCERPT_SENTINEL,
      WHY_SENTINEL,
      WEAKER_SENTINEL,
      DIFF_SENTINEL,
      "news.ycombinator.com",
    ]) {
      expect(serialized).not.toContain(sentinel);
    }
  });
  it("exemplarEventProperties returns only the five allowlisted fields", async () => {
    const { exemplarEventProperties } = await import("@/lib/analytics/events");
    const properties = exemplarEventProperties({
      workspaceId: DEV_WORKSPACE_ID,
      exemplarId: "ex-1",
      community: "hacker-news",
      split: "train",
      judgment: "preferred",
      // Untrusted extras must be dropped, never spread into analytics.
      ...({
        excerpt: EXCERPT_SENTINEL,
        why: WHY_SENTINEL,
        permalink: "https://news.ycombinator.com/item?id=41234567",
        diff: DIFF_SENTINEL,
        upvotes: 9999,
      } as object),
    });
    expect(Object.keys(properties).sort()).toEqual(
      ["community", "exemplarId", "judgment", "split", "workspaceId"].sort(),
    );
    const serialized = JSON.stringify(properties);
    for (const sentinel of [EXCERPT_SENTINEL, WHY_SENTINEL, DIFF_SENTINEL, "9999"]) {
      expect(serialized).not.toContain(sentinel);
    }
  });
});

describe("schema and pinned-unapplied migration", () => {
  it("defines an exemplars table scoped to the workspace", async () => {
    const { getTableName } = await import("drizzle-orm");
    const { exemplars } = await import("@/lib/db/schema");
    expect(getTableName(exemplars)).toBe("exemplars");
    expect(exemplars.workspaceId).toBeTruthy();
    expect(exemplars.canonicalPermalink).toBeTruthy();
  });

  it("keeps the exemplar migration OUT of the applied journal (Liam applies it)", async () => {
    const journal = JSON.parse(
      fs.readFileSync(path.join(process.cwd(), "drizzle/meta/_journal.json"), "utf8"),
    ) as { entries: { tag: string }[] };
    expect(journal.entries.map((e) => e.tag)).not.toContain("0004_exemplars");
    const pending = fs.readFileSync(
      path.join(process.cwd(), "drizzle/pending/0004_exemplars.sql"),
      "utf8",
    );
    expect(pending).toContain('CREATE TABLE "exemplars"');
    expect(pending).toContain("workspace_id");
    expect(pending).toContain("canonical_permalink");
    expect(pending.toLowerCase()).toContain("unique");
  });
  it("pins closed union types on judgment/status/split and the no_reply excerpt contract", async () => {
    const { exemplars } = await import("@/lib/db/schema");
    type Row = typeof exemplars.$inferSelect;
    expectTypeOf<Row["judgment"]>().toEqualTypeOf<ExemplarJudgment>();
    expectTypeOf<Row["status"]>().toEqualTypeOf<ExemplarStatus>();
    expectTypeOf<Row["split"]>().toEqualTypeOf<ExemplarSplit>();
    // no_reply admits only the empty excerpt; preferred keeps a free string.
    expectTypeOf<Extract<SaveExemplarInput, { judgment: "no_reply" }>["excerpt"]>()
      .toEqualTypeOf<"">();
    expectTypeOf<Extract<SaveExemplarInput, { judgment: "preferred" }>["excerpt"]>()
      .toEqualTypeOf<string>();
  });
});
