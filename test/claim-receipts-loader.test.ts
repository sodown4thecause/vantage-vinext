import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ retrieve: vi.fn() }));
vi.mock("@/lib/rag/retrieve", () => ({ retrieve: mocks.retrieve }));

import { defaultEvidenceLoader } from "@/lib/verification/reply-brief";

/**
 * Issue #88 P1 server-side evidence seam. The reply-brief route must never
 * trust client-supplied passages; it loads evidence through `defaultEvidenceLoader`
 * from lib/rag/retrieve.ts, scoped to the authorized workspace, and abstains
 * (empty) on any failure. These tests mock the RAG layer only; no DB/AI.
 */

describe("defaultEvidenceLoader (server-side evidence seam)", () => {
  beforeEach(() => {
    mocks.retrieve.mockReset();
  });

  it("returns [] when there is no query (fail closed → abstain)", async () => {
    const loader = defaultEvidenceLoader();
    expect(await loader({ workspaceId: "ws-a" })).toEqual([]);
    expect(mocks.retrieve).not.toHaveBeenCalled();
  });

  it("maps workspace-scoped retrieval onto EvidencePassage[]", async () => {
    mocks.retrieve.mockResolvedValue({
      passages: [{ evidenceId: "p1", ordinal: 0, text: "Acme CLI supports Windows 11.", score: 1 }],
      refused: false,
    });
    const loader = defaultEvidenceLoader();
    const passages = await loader({ workspaceId: "ws-a", query: "cli", passageIds: ["p1#0"] });
    expect(passages).toEqual([
      { passageId: "p1#0", workspaceId: "ws-a", text: "Acme CLI supports Windows 11." },
    ]);
    expect(mocks.retrieve).toHaveBeenCalledWith({ workspaceId: "ws-a", query: "cli" });
  });

  it("filters to the requested passageIds within the authorized workspace", async () => {
    mocks.retrieve.mockResolvedValue({
      passages: [
        { evidenceId: "p1", ordinal: 0, text: "A.", score: 1 },
        { evidenceId: "p2", ordinal: 0, text: "B.", score: 1 },
      ],
      refused: false,
    });
    const loader = defaultEvidenceLoader();
    const passages = await loader({ workspaceId: "ws-a", query: "cli", passageIds: ["p2#0"] });
    expect(passages.map((p) => p.passageId)).toEqual(["p2#0"]);
  });

  it("gives each retrieved chunk a unique passageId (no collisions within one document)", async () => {
    mocks.retrieve.mockResolvedValue({
      passages: [
        { evidenceId: "doc-1", ordinal: 0, text: "First chunk.", score: 1 },
        { evidenceId: "doc-1", ordinal: 1, text: "Second chunk.", score: 0.9 },
      ],
      refused: false,
    });
    const loader = defaultEvidenceLoader();
    const passages = await loader({ workspaceId: "ws-a", query: "cli" });
    expect(passages.map((p) => p.passageId)).toEqual(["doc-1#0", "doc-1#1"]);
  });

  it("returns [] when retrieval throws or refuses (fail closed → abstain)", async () => {
    const loader = defaultEvidenceLoader();

    mocks.retrieve.mockRejectedValue(new Error("no db"));
    expect(await loader({ workspaceId: "ws-a", query: "cli" })).toEqual([]);

    mocks.retrieve.mockResolvedValue({ passages: [], refused: true });
    expect(await loader({ workspaceId: "ws-a", query: "cli" })).toEqual([]);
  });
});
