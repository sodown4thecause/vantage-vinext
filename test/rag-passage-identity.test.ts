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

// Decoy chunks so the target can sit at any rank among siblings, which is what
// the original test missed: identity must hold across query and rank, not just
// row-id churn.
const decoys = [
  { id: "chunkB", evidence_id: "doc2", source: "docs", external_id: "other", content_hash: "v9", ordinal: 0, heading_path: "", text: "Unrelated B.", score: 1 },
  { id: "chunkC", evidence_id: "doc3", source: "blog", external_id: "post", content_hash: "v3", ordinal: 1, heading_path: "Setup", text: "Unrelated C.", score: 1 },
];

const DECOY_IDS = new Set(["doc2", "doc3"]);

async function idFor(query: string, rows: unknown[]) {
  execute.mockResolvedValueOnce({ rows });
  const result = await retrieve({ workspaceId: "mine", query }, { embed: async () => [], rerank: async () => null });
  expect(result.refused).toBe(false);
  // The target is the only chunk that is not a decoy, so identity can be
  // asserted even as its own row fields churn.
  return result.passages.find((p) => !DECOY_IDS.has(p.evidenceId))!.passageId;
}

it("keeps the same passage ID across query, rank and sibling churn, not scope or content", async () => {
  const first = await idFor("CLI", [chunk(), ...decoys]);
  expect(first).toMatch(/^p1:[a-f0-9]{64}$/);

  // Varying the query string must not move the identity.
  expect(await idFor("command line interface", [chunk(), ...decoys])).toBe(first);
  expect(await idFor("how do I install it", [chunk(), ...decoys])).toBe(first);

  // Varying the candidate rank (first, middle, last) must not move it either.
  expect(await idFor("CLI", [chunk(), ...decoys])).toBe(first);
  expect(await idFor("CLI", [decoys[0], chunk(), decoys[1]])).toBe(first);
  expect(await idFor("CLI", [...decoys, chunk()])).toBe(first);

  // Row UUID / evidence-id churn is not identity.
  expect(await idFor("CLI", [chunk({ id: "chunkA-renamed", evidence_id: "doc1-renamed" }), ...decoys])).toBe(first);

  // Different content or source still changes the identity.
  for (const change of [{ source: "blog" }, { external_id: "other" }, { content_hash: "v2" }, { ordinal: 1 }, { text: "Changed chunk." }, { heading_path: "Using" }]) {
    expect(await idFor("CLI", [chunk(change), ...decoys])).not.toBe(first);
  }

  // A different workspace is a different scope.
  execute.mockResolvedValueOnce({ rows: [chunk()] });
  const other = await retrieve({ workspaceId: "theirs", query: "CLI" }, { embed: async () => [], rerank: async () => null });
  expect(other.passages[0]!.passageId).not.toBe(first);
});
