import { beforeEach, describe, expect, it, vi } from "vitest";
import { runScan, type ScanDeps } from "@/lib/agents/scan";
import { createLocalScorer } from "@/lib/agents/score-batch";
import {
  InMemoryConversationStore,
  InMemoryRunStore,
  InMemorySourceCursorStore,
} from "@/lib/agents/store";
import type { ScanRequest } from "@/lib/agents/types";
import { getCollector } from "@/lib/collectors/registry";
import type { CollectedConversation } from "@/lib/collectors/types";
import { PaidCallDeniedError } from "@/lib/providers/paid-call";
import { scoreConversation } from "@/lib/scoring/five-signals";

vi.mock("@/lib/collectors/registry", async () => {
  const actual = await vi.importActual<typeof import("@/lib/collectors/registry")>("@/lib/collectors/registry");
  return { ...actual, getCollector: vi.fn(actual.getCollector) };
});

const NOW = new Date("2026-11-08T09:00:00.000Z");

function conversation(url: string, title = "Looking for dev tools recommendations"): CollectedConversation {
  return {
    url,
    title,
    text: "How do I choose between 3 providers? Looking for recommendations for my go-to-market stack.",
    postedAt: "2026-11-08T08:00:00.000Z",
    metrics: { likes: 3, replies: 2 },
    provenance: { provider: "fixture", sourceType: "web_search", mocked: true },
  };
}

function request(overrides: Partial<ScanRequest> = {}): ScanRequest {
  return {
    workspaceId: "ws-1",
    operationId: "op-1",
    sources: [{ collector: "firecrawl-forum-sweep", sourceId: "forums", config: { queries: ["dev tools"] } }],
    ...overrides,
  };
}

type TestDeps = ScanDeps & {
  conversations: InMemoryConversationStore;
  runs: InMemoryRunStore;
  cursors: InMemorySourceCursorStore;
};

function deps(overrides: Partial<Omit<ScanDeps, "runs" | "cursors">> = {}): TestDeps {
  const conversations = new InMemoryConversationStore();
  const runs = new InMemoryRunStore();
  const cursors = new InMemorySourceCursorStore();
  return {
    runs,
    cursors,
    conversations,
    profile: { keywords: ["dev tools", "go-to-market"] },
    scoreBatch: createLocalScorer({ conversations }),
    now: () => NOW,
    ...overrides,
  };
}

function mockCollector(result: {
  conversations: CollectedConversation[];
  cursor?: string | null;
  failures?: string[];
}) {
  const run = vi.fn(async (_ctx: { sourceId: string; cursor?: string | null }) => ({
    conversations: result.conversations,
    ...(result.failures?.length ? { partial: true, failures: result.failures } : {}),
    nextState: { cursor: result.cursor ?? null },
  }));
  vi.mocked(getCollector).mockReturnValue({ name: "fake", run });
  return run;
}

beforeEach(() => {
  vi.mocked(getCollector).mockClear();
});

describe("runScan durable checkpoints and handoff", () => {
  it("collects, calls the scorer handoff, persists cursors and completes milestones", async () => {
    const d = deps();
    const scorer = vi.fn(d.scoreBatch);
    d.scoreBatch = scorer;
    mockCollector({
      conversations: [conversation("https://a.example"), conversation("https://b.example")],
      cursor: "cur-1",
    });
    const result = await runScan(request(), d);

    expect(result).toMatchObject({ collected: 2, scored: 2, replayed: false, partial: false });
    expect(result.cursors).toEqual({ forums: "cur-1" });
    expect(scorer).toHaveBeenCalledTimes(1);
    expect(scorer.mock.calls[0]![3]).toMatchObject({
      operationId: "op-1", workspaceId: "ws-1", sourceId: "forums",
    });
    expect(d.conversations.listRanked()).toHaveLength(2);
    expect(d.cursors.getCursor("ws-1", "forums")).toBe("cur-1");
    expect(d.runs.getRun("op-1")).toMatchObject({ status: "done", workspaceId: "ws-1" });
    expect(d.runs.getRun("op-1")!.milestones.map(milestone => milestone.key))
      .toEqual(["collected:forums", "scored", "stored"]);
    expect(d.runs.getRun("op-1")!.result).toEqual(result);
  });

  it("faithfully replays the original result after unrelated global rankings change", async () => {
    const d = deps();
    const collector = mockCollector({ conversations: [conversation("https://a.example")], cursor: "cur-1" });
    const first = await runScan(request(), d);
    const extra = conversation("https://new-global-winner.example", "dev tools go-to-market recommendations");
    d.conversations.upsertRanked({
      conversation: extra,
      score: { ...scoreConversation(extra, { keywords: ["dev tools"] }, { now: NOW.getTime() }), overall: 1 },
      operationId: "another-op",
      rankedAt: NOW.toISOString(),
    });

    const replay = await runScan(request(), d);
    expect(replay).toEqual({ ...first, replayed: true });
    expect(replay.ranked.map(row => row.conversation.url)).toEqual(["https://a.example"]);
    expect(replay.collected).toBe(1);
    expect(replay.cursors).toEqual({ forums: "cur-1" });
    expect(collector).toHaveBeenCalledTimes(1);
  });

  it("replays more than 50 original rows and preserves partial failures", async () => {
    const d = deps();
    d.cursors.putCursor("ws-1", "x", "old-x-cursor", NOW.toISOString());
    const rows = Array.from({ length: 60 }, (_, index) => conversation(`https://example.com/${index}`));
    vi.mocked(getCollector).mockReturnValue({
      name: "fake",
      run: vi.fn(async (ctx: { sourceId: string }) => {
        if (ctx.sourceId === "x") throw new PaidCallDeniedError("Approval pending (ap-1)", "firecrawl");
        return { conversations: rows, nextState: { cursor: "forums-next" } };
      }),
    });
    const req = request({
      sources: [
        { collector: "firecrawl-forum-sweep", sourceId: "forums", config: {} },
        { collector: "x", sourceId: "x", config: {} },
      ],
    });
    const first = await runScan(req, d);
    expect(first.ranked).toHaveLength(60);
    expect(first.partial).toBe(true);
    expect(first.failures[0]).toContain("Approval pending (ap-1)");
    expect(first.cursors).toEqual({ forums: "forums-next", x: "old-x-cursor" });
    expect(await runScan(req, d)).toEqual({ ...first, replayed: true });
  });

  it("dedupes across sources and skips rows ranked by another operation", async () => {
    const d = deps();
    mockCollector({ conversations: [conversation("https://a.example"), conversation("https://a.example")] });
    const first = await runScan(request(), d);
    expect(first).toMatchObject({ collected: 1, scored: 1 });

    const second = await runScan(request({ operationId: "op-2" }), d);
    expect(second).toMatchObject({ collected: 1, skipped: 1, scored: 0, ranked: [] });
    expect(d.conversations.listRanked()).toHaveLength(1);
  });

  it("resumes a scorer failure from the raw checkpoint without another collector call", async () => {
    const d = deps();
    const collector = vi.fn(async (ctx: { sourceId: string }) => ({
      conversations: [conversation(`https://${ctx.sourceId}.example`)],
      nextState: { cursor: `${ctx.sourceId}-cursor` },
    }));
    vi.mocked(getCollector).mockReturnValue({ name: "fake", run: collector });
    d.scoreBatch = vi.fn(async () => { throw new Error("scorer RPC unavailable"); });
    const req = request({
      sources: [
        { collector: "firecrawl-forum-sweep", sourceId: "forums", config: {} },
        { collector: "x", sourceId: "x", config: {} },
      ],
    });
    await expect(runScan(req, d)).rejects.toThrow("scorer RPC unavailable");
    expect(collector).toHaveBeenCalledTimes(1);
    expect(d.runs.getRun("op-1")).toMatchObject({ status: "failed" });
    expect(d.runs.getRun("op-1")!.checkpoints!.forums).toMatchObject({ status: "collected" });
    expect(d.cursors.getCursor("ws-1", "forums")).toBe("forums-cursor");

    d.scoreBatch = createLocalScorer({ conversations: d.conversations });
    const resumed = await runScan(req, d);
    expect(collector).toHaveBeenCalledTimes(2); // only the not-yet-collected x source
    expect(collector.mock.calls[1]![0].sourceId).toBe("x");
    expect(resumed.ranked.map(row => row.conversation.url).sort())
      .toEqual(["https://forums.example", "https://x.example"]);
    expect(resumed).toMatchObject({ collected: 2, scored: 2, replayed: false });
    expect(resumed.cursors).toEqual({ forums: "forums-cursor", x: "x-cursor" });
    expect(d.runs.getRun("op-1")!.status).toBe("done");
  });

  it("resumes after all source checkpoints without re-collecting or re-scoring", async () => {
    const d = deps();
    const collector = mockCollector({ conversations: [conversation("https://a.example")], cursor: "next" });
    const scorer = vi.fn(d.scoreBatch);
    d.scoreBatch = scorer;
    vi.spyOn(d.runs, "saveScanResult").mockImplementationOnce(() => {
      throw new Error("simulated crash after source checkpoint");
    });

    await expect(runScan(request(), d)).rejects.toThrow("simulated crash");
    expect(d.runs.getRun("op-1")!.checkpoints!.forums).toMatchObject({ status: "scored" });
    expect(d.runs.getRun("op-1")!.status).toBe("failed");

    const resumed = await runScan(request(), d);
    expect(resumed).toMatchObject({ collected: 1, scored: 1, replayed: false });
    expect(resumed.ranked[0]!.conversation.url).toBe("https://a.example");
    expect(collector).toHaveBeenCalledTimes(1);
    expect(scorer).toHaveBeenCalledTimes(1);
  });

  it("feeds each durable cursor into the next recurring operation", async () => {
    const d = deps();
    let cursor = "cursor-1";
    const collector = vi.fn(async (ctx: { cursor?: string | null }) => {
      const seenCursor = ctx.cursor;
      const next = cursor;
      cursor = "cursor-2";
      return { conversations: [conversation(`https://example.com/${seenCursor ?? "initial"}`)], nextState: { cursor: next } };
    });
    vi.mocked(getCollector).mockReturnValue({ name: "fake", run: collector });

    await runScan(request(), d);
    await runScan(request({ operationId: "hour-2" }), d);
    expect(collector).toHaveBeenCalledTimes(2);
    expect(collector.mock.calls[0]![0].cursor).toBeUndefined();
    expect(collector.mock.calls[1]![0].cursor).toBe("cursor-1");
    expect(d.cursors.getCursor("ws-1", "forums")).toBe("cursor-2");
  });

  it("shares one in-flight operation and marks the duplicate as replayed", async () => {
    const d = deps();
    const scorer = vi.fn(d.scoreBatch);
    d.scoreBatch = scorer;
    let release!: (value: { conversations: CollectedConversation[]; nextState: { cursor: string } }) => void;
    const collector = vi.fn(() => new Promise<{
      conversations: CollectedConversation[];
      nextState: { cursor: string };
    }>(resolve => { release = resolve; }));
    vi.mocked(getCollector).mockReturnValue({ name: "fake", run: collector });

    const first = runScan(request(), d);
    const duplicate = runScan(request(), d);
    release({ conversations: [conversation("https://a.example")], nextState: { cursor: "next" } });
    const [original, replay] = await Promise.all([first, duplicate]);
    expect(original.replayed).toBe(false);
    expect(replay).toEqual({ ...original, replayed: true });
    expect(collector).toHaveBeenCalledTimes(1);
    expect(scorer).toHaveBeenCalledTimes(1);
  });

  it("surfaces unknown collectors and per-source upstream failures without losing other batches", async () => {
    const d = deps();
    vi.mocked(getCollector).mockReturnValueOnce(undefined).mockReturnValue({
      name: "fake",
      run: vi.fn(async () => ({ conversations: [conversation("https://x.example")], nextState: { cursor: null } })),
    });
    const result = await runScan(request({
      sources: [
        { collector: "missing", sourceId: "forums", config: {} },
        { collector: "x", sourceId: "x", config: {} },
      ],
    }), d);
    expect(result.partial).toBe(true);
    expect(result.failures[0]).toContain("unknown collector");
    expect(result.scored).toBe(1);
    expect(result.cursors).toEqual({ x: null });
  });

  it("rejects reuse of an operationId for another workspace or scan request", async () => {
    const d = deps();
    const collector = mockCollector({ conversations: [conversation("https://a.example")] });
    await runScan(request(), d);
    await expect(runScan(request({ workspaceId: "ws-2" }), d)).rejects.toThrow(/another workspace/);
    await expect(runScan(request({ sources: [] }), d)).rejects.toThrow(/different scan request/);
    expect(collector).toHaveBeenCalledTimes(1);
  });
});
