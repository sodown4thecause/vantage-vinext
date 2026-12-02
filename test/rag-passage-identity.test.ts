import { expect, it, vi } from "vitest";
import { retrieve } from "@/lib/rag/retrieve";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({ execute, insert: () => ({ values: vi.fn() }) }) }));

const chunk = (overrides: Record<string, unknown> = {}) => ({
  id: "chunkA",
  evidence_id: "doc1",
  source: "docs",
  external_id: "guide",
  content_hash: "v1",
  ordinal: 0,
  heading_path: "Install",
  text: "Use the CLI.",
  score: 1,
  ...overrides,
});

// Decoy chunks so the target can sit at any rank among siblings.
const decoys = [
  { id: "chunkB", evidence_id: "doc2", source: "docs", external_id: "other", content_hash: "v9", ordinal: 0, heading_path: "", text: "Unrelated B.", score: 1 },
  { id: "chunkC", evidence_id: "doc3", source: "blog", external_id: "post", content_hash: "v3", ordinal: 1, heading_path: "Setup", text: "Unrelated C.", score: 1 },
];

const DECOY_IDS = new Set(["doc2", "doc3"]);

/** Runs a retrieval and returns the target's identity plus its returned index. */
async function locate(query: string, rows: unknown[]) {
  execute.mockResolvedValueOnce({ rows });
  const result = await retrieve({ workspaceId: "mine", query }, { embed: async () => [], rerank: async () => null });
  expect(result.refused).toBe(false);
  const index = result.passages.findIndex((p) => !DECOY_IDS.has(p.evidenceId));
  return { id: result.passages[index]!.passageId, index };
}

it("keeps the same passage ID across query, rank and sibling churn, not scope or content", async () => {
  const first = (await locate("CLI", [chunk(), ...decoys])).id;
  expect(first).toMatch(/^p1:[a-f0-9]{64}$/);

  // Varying the query string must not move the identity.
  expect((await locate("command line interface", [chunk(), ...decoys])).id).toBe(first);
  expect((await locate("how do I install it", [chunk(), ...decoys])).id).toBe(first);

  // Distinct scores must genuinely move the target's returned index across
  // first/middle/last, while its identity stays fixed — identity is rank-free.
  const ranks = [
    await locate("CLI", [chunk({ score: 3 }), { ...decoys[0], score: 2 }, { ...decoys[1], score: 1 }]),
    await locate("CLI", [chunk({ score: 2 }), { ...decoys[0], score: 3 }, { ...decoys[1], score: 1 }]),
    await locate("CLI", [chunk({ score: 1 }), { ...decoys[0], score: 3 }, { ...decoys[1], score: 2 }]),
  ];
  expect(ranks.map((rank) => rank.index)).toEqual([0, 1, 2]);
  expect(ranks.every((rank) => rank.id === first)).toBe(true);

  // Row UUID / evidence-id churn is not identity.
  expect((await locate("CLI", [chunk({ id: "chunkA-renamed", evidence_id: "doc1-renamed" }), ...decoys])).id).toBe(first);

  // Different content or source still changes the identity.
  for (const change of [{ source: "blog" }, { external_id: "other" }, { content_hash: "v2" }, { ordinal: 1 }, { text: "Changed chunk." }, { heading_path: "Using" }]) {
    expect((await locate("CLI", [chunk(change), ...decoys])).id).not.toBe(first);
  }

  // A different workspace is a different scope.
  execute.mockResolvedValueOnce({ rows: [chunk()] });
  const other = await retrieve({ workspaceId: "theirs", query: "CLI" }, { embed: async () => [], rerank: async () => null });
  expect(other.passages[0]!.passageId).not.toBe(first);
});
