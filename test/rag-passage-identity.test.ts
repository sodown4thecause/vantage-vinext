import { expect, it, vi } from "vitest";
import { retrieve } from "@/lib/rag/retrieve";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({ execute, insert: () => ({ values: vi.fn() }) }) }));

it("keeps the same passage ID across row-ID churn, not different scopes or content", async () => {
  const row = { id: "chunk1", evidence_id: "doc1", source: "docs", external_id: "guide", content_hash: "v1", ordinal: 0, heading_path: "Install", text: "Use the CLI.", score: 1 };
  async function cite(workspaceId: string, change: Partial<typeof row> = {}) {
    execute.mockResolvedValueOnce({ rows: [{ ...row, ...change }] });
    const result = await retrieve({ workspaceId, query: "CLI" }, { embed: async () => [], rerank: async () => null });
    expect(result.refused).toBe(false);
    return result.passages[0]!.passageId;
  }
  const first = await cite("mine");
  expect(first).toMatch(/^p1:[a-f0-9]{64}$/);
  expect(await cite("mine", { id: "chunk2", evidence_id: "doc2" })).toBe(first);
  for (const change of [{ source: "blog" }, { external_id: "other" }, { content_hash: "v2" }, { ordinal: 1 }, { text: "Changed chunk." }, { heading_path: "Using" }]) {
    expect(await cite("mine", change)).not.toBe(first);
  }
  expect(await cite("theirs")).not.toBe(first);
});
