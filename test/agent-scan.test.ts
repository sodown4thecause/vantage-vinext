import { beforeEach, describe, expect, it, vi } from "vitest";
import { runScan, type ScanDeps } from "@/lib/agents/scan";
import { InMemoryConversationStore, InMemoryRunStore } from "@/lib/agents/store";
import type { ScanRequest } from "@/lib/agents/types";
import { getCollector } from "@/lib/collectors/registry";
import type { CollectedConversation } from "@/lib/collectors/types";
import { createMemoryGeoProvenanceStore } from "@/lib/geo/provenance/memory";
import type { GeoProvenanceStore } from "@/lib/geo/provenance/repository";
import { PaidCallDeniedError } from "@/lib/providers/paid-call";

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

function deps(overrides: Partial<ScanDeps> = {}): ScanDeps {
  return {
    conversations: new InMemoryConversationStore(),
    runs: new InMemoryRunStore(),
    profile: { keywords: ["dev tools", "go-to-market"] },
    now: () => NOW,
    ...overrides,
  };
}

function mockCollector(result: { conversations: CollectedConversation[]; cursor?: string | null; failures?: string[] }) {
  const run = vi.fn(async (_ctx: { sourceId: string }) => ({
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

describe("runScan", () => {
  it("collects, scores and stores ranked conversations with milestones", async () => {
    const d = deps();
    mockCollector({ conversations: [conversation("https://a.example"), conversation("https://b.example")], cursor: "cur-1" });
    const result = await runScan(request(), d);

    expect(result.collected).toBe(2);
    expect(result.scored).toBe(2);
    expect(result.replayed).toBe(false);
    expect(result.partial).toBe(false);
    expect(result.cursors).toEqual({ forums: "cur-1" });
    expect(result.ranked[0]!.score.scorerVersion).toBeTruthy();
    expect(d.conversations.listRanked()).toHaveLength(2);

    const run = d.runs.getRun("op-1")!;
    expect(run.status).toBe("done");
    expect(run.milestones.map(m => m.key)).toEqual(["collected:forums", "scored", "stored"]);
    expect(run.workspaceId).toBe("ws-1");
    expect(run.agent).toBe("GtmCollectorAgent");
  });

  it("replays a completed operationId without re-collecting", async () => {
    const d = deps();
    const run = mockCollector({ conversations: [conversation("https://a.example")] });
    await runScan(request(), d);
    const second = await runScan(request(), d);
    expect(run).toHaveBeenCalledTimes(1);
    expect(second.replayed).toBe(true);
    expect(second.collected).toBe(0);
    expect(second.ranked).toHaveLength(1);
  });

  it("dedupes by canonical URL across sources and skips already-scored threads", async () => {
    const d = deps();
    mockCollector({ conversations: [conversation("https://a.example"), conversation("https://a.example")] });
    const first = await runScan(request(), d);
    expect(first.collected).toBe(1);
    expect(first.scored).toBe(1);

    // New operation, same thread: not rescored at the same scorer version.
    const second = await runScan(request({ operationId: "op-2" }), d);
    expect(second.collected).toBe(1);
    expect(second.skipped).toBe(1);
    expect(second.scored).toBe(0);
    expect(d.conversations.listRanked()).toHaveLength(1);
  });

  it("resumes from milestones: completed sources are not re-collected", async () => {
    const d = deps();
    mockCollector({ conversations: [conversation("https://a.example")] });
    const req = request({
      sources: [
        { collector: "firecrawl-forum-sweep", sourceId: "forums", config: {} },
        { collector: "x", sourceId: "x", config: {} },
      ],
    });
    // Simulate a crash after the forums source completed.
    d.runs.beginRun({
      operationId: "op-1", agent: "GtmCollectorAgent", workspaceId: "ws-1",
      status: "running", startedAt: NOW.toISOString(),
      milestones: [{ key: "collected:forums", at: NOW.toISOString() }],
    });
    const run = mockCollector({ conversations: [conversation("https://x.example")] });
    const result = await runScan(req, d);
    expect(run).toHaveBeenCalledTimes(1);
    expect(run.mock.calls[0]![0].sourceId).toBe("x");
    expect(result.ranked.map(r => r.conversation.url)).toEqual(["https://x.example"]);
  });

  it("marks paid-call denials terminal and partial, without throwing", async () => {
    const d = deps();
    vi.mocked(getCollector).mockReturnValue({
      name: "fake",
      run: vi.fn(async () => { throw new PaidCallDeniedError("Approval pending (ap-1)", "firecrawl"); }),
    });
    const result = await runScan(request(), d);
    expect(result.partial).toBe(true);
    expect(result.failures[0]).toContain("Approval pending (ap-1)");
    expect(result.scored).toBe(0);
    expect(d.runs.getRun("op-1")!.status).toBe("done");
  });

  it("surfaces unknown collectors as failures and continues", async () => {
    const d = deps();
    vi.mocked(getCollector).mockReturnValue(undefined);
    const result = await runScan(request(), d);
    expect(result.partial).toBe(true);
    expect(result.failures[0]).toContain("unknown collector");
  });

  it("propagates collector failures per source while other sources continue", async () => {
    const d = deps();
    const run = vi.fn(async (ctx: { sourceId: string }) => {
      if (ctx.sourceId === "forums") throw new Error("upstream 503");
      return { conversations: [conversation("https://x.example")], nextState: { cursor: null } };
    });
    vi.mocked(getCollector).mockReturnValue({ name: "fake", run });
    const result = await runScan(request({
      sources: [
        { collector: "firecrawl-forum-sweep", sourceId: "forums", config: {} },
        { collector: "x", sourceId: "x", config: {} },
      ],
    }), d);
    expect(result.partial).toBe(true);
    expect(result.failures[0]).toContain("upstream 503");
    expect(result.scored).toBe(1);
  });

  it("records provenance evidence without changing the scan result", async () => {
    const store = createMemoryGeoProvenanceStore();
    const d = deps({ geoProvenance: store });
    mockCollector({
      conversations: [conversation("https://a.example"), conversation("https://b.example")],
    });

    const result = await runScan(request(), d);

    expect(result.collected).toBe(2);
    const runs = await store.listRuns("ws-1");
    expect(runs).toHaveLength(1);
    expect(runs[0]!.observations[0]!.citations).toHaveLength(2);
  });

  it("does not fail the scan when provenance recording fails", async () => {
    const failing: GeoProvenanceStore = {
      record: async () => {
        throw new Error("provenance down");
      },
      listRuns: async () => [],
      getRun: async () => null,
    };
    const d = deps({ geoProvenance: failing });
    mockCollector({ conversations: [conversation("https://a.example")] });

    const result = await runScan(request(), d);

    expect(result.collected).toBe(1);
    expect(d.runs.getRun("op-1")!.status).toBe("done");
  });
});
