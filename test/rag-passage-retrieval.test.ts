import { describe, expect, it, vi } from "vitest";
import { coalesceNeighbors, retrieve } from "@/lib/rag/retrieve";

const { execute } = vi.hoisted(() => ({ execute: vi.fn() }));
vi.mock("@/lib/db/client", () => ({ getDb: () => ({ execute, insert: () => ({ values: vi.fn() }) }) }));

/** A full chunk row, shaped the way the retriever's SQL returns it. */
const row = (overrides: Record<string, unknown> = {}) => ({
  id: "c0",
  evidence_id: "ev1",
  source: "docs",
  external_id: "guide",
  content_hash: "v1",
  ordinal: 0,
  heading_path: "Install",
  text: "Run the installer.",
  title: "Install guide",
  url: "https://example.test/guide",
  start_offset: 0,
  end_offset: 18,
  expires_at: null,
  score: 1,
  ...overrides,
});

/** Flattens the drizzle `sql` template's chunks back into one string. */
function sqlText(arg: unknown): string {
  const chunks = (arg as { queryChunks?: Array<unknown> }).queryChunks ?? [];
  return chunks
    .map((c) => {
      if (typeof c === "string" || typeof c === "number") return String(c);
      const value = (c as { value?: string[] }).value;
      return Array.isArray(value) ? value.join("") : "";
    })
    .join("");
}

const noDense = { embed: async () => [], rerank: async () => null } as const;

describe("chunk-level lexical ranking", () => {
  it("scores the chunk text plus its title and heading, never the parent document's search vector", async () => {
    execute.mockResolvedValueOnce({ rows: [row()] });
    await retrieve({ workspaceId: "ws", query: "installer" }, noDense);

    const sql = sqlText(execute.mock.calls[0]![0]);
    expect(sql).toContain("to_tsvector('english', c.text)");
    expect(sql).toContain("coalesce(e.title, '')");
    expect(sql).toContain("coalesce(c.heading_path, '')");
    expect(sql).toContain("plainto_tsquery('english',");
    expect(sql).not.toContain("e.search_vector");
  });
});

describe("pre-migration schema fallback", () => {
  it("falls back to a legacy query when offset/expiry columns are missing (42703)", async () => {
    const missing = Object.assign(new Error('column "start_offset" does not exist'), { code: "42703" });
    execute.mockRejectedValueOnce(missing);
    execute.mockResolvedValueOnce({
      rows: [row({ start_offset: undefined, end_offset: undefined, expires_at: undefined })],
    });
    const result = await retrieve({ workspaceId: "ws", query: "installer" }, noDense);

    expect(result.refused).toBe(false);
    expect(result.passages[0]).toMatchObject({
      text: "Run the installer.",
      startOffset: null,
      endOffset: null,
    });

    // The fallback query must not reference the columns migration 0003 adds.
    const legacySql = sqlText(execute.mock.calls[execute.mock.calls.length - 1]![0]);
    expect(legacySql).not.toContain("start_offset");
    expect(legacySql).not.toContain("end_offset");
    expect(legacySql).not.toContain("expires_at");
  });
});

describe("passage fields", () => {
  it("returns offsets, url, content hash and workspace scope alongside the id", async () => {
    execute.mockResolvedValueOnce({
      rows: [row({ start_offset: 10, end_offset: 40, url: "https://example.test/guide#install", content_hash: "abc123" })],
    });
    const result = await retrieve({ workspaceId: "ws", query: "installer" }, noDense);

    expect(result.refused).toBe(false);
    expect(result.passages[0]).toMatchObject({
      workspaceId: "ws",
      evidenceId: "ev1",
      contentHash: "abc123",
      startOffset: 10,
      endOffset: 40,
      url: "https://example.test/guide#install",
    });
  });

  it("preserves null offsets for legacy rows instead of fabricating 0..length", async () => {
    execute.mockResolvedValueOnce({ rows: [row({ start_offset: null, end_offset: null })] });
    const result = await retrieve({ workspaceId: "ws", query: "installer" }, noDense);

    expect(result.refused).toBe(false);
    expect(result.passages[0]).toMatchObject({ startOffset: null, endOffset: null });
  });
});

describe("neighbor coalescing", () => {
  it("coalesces adjacent chunks from the same source into one passage", async () => {
    execute.mockResolvedValueOnce({
      rows: [
        row({ id: "c0", ordinal: 0, text: "Run the installer.", start_offset: 0, end_offset: 18 }),
        row({ id: "c1", ordinal: 1, text: "Then configure it.", start_offset: 19, end_offset: 38 }),
      ],
    });
    const result = await retrieve({ workspaceId: "ws", query: "installer" }, noDense);

    expect(result.refused).toBe(false);
    expect(result.passages).toHaveLength(1);
    // A '\n'-joined run is synthetic text: its offsets cannot describe the
    // returned string, so the merged passage reports null offsets.
    expect(result.passages[0]).toMatchObject({
      evidenceId: "ev1",
      contentHash: "v1",
      headingPath: "Install",
      ordinal: 0,
      startOffset: null,
      endOffset: null,
      url: "https://example.test/guide",
      workspaceId: "ws",
    });
    expect(result.passages[0]!.text).toContain("Run the installer.");
    expect(result.passages[0]!.text).toContain("Then configure it.");
  });

  it("never merges across evidence, heading, content hash or workspace", () => {
    const base = { workspaceId: "ws", evidenceId: "ev1", source: "docs", externalId: "g", contentHash: "v1", headingPath: "Install", ordinal: 0, text: "a", startOffset: 0, endOffset: 1, url: null, title: null, score: 1 };
    expect(
      coalesceNeighbors([
        base,
        { ...base, ordinal: 1, text: "b", startOffset: 2, endOffset: 3 }, // same source: merges
      ]),
    ).toHaveLength(1);

    expect(
      coalesceNeighbors([
        base,
        { ...base, evidenceId: "ev2", ordinal: 1, text: "b" }, // different evidence
      ]),
    ).toHaveLength(2);

    expect(
      coalesceNeighbors([
        base,
        { ...base, contentHash: "v2", ordinal: 1, text: "b" }, // different version
      ]),
    ).toHaveLength(2);

    expect(
      coalesceNeighbors([
        base,
        { ...base, headingPath: "Uninstall", ordinal: 1, text: "b" }, // different heading
      ]),
    ).toHaveLength(2);

    expect(
      coalesceNeighbors([
        base,
        { ...base, workspaceId: "other", ordinal: 1, text: "b" }, // different workspace
      ]),
    ).toHaveLength(2);
  });

  it("never merges across an ordinal gap", () => {
    const base = { workspaceId: "ws", evidenceId: "ev1", source: "docs", externalId: "g", contentHash: "v1", headingPath: "Install", ordinal: 0, text: "a", startOffset: 0, endOffset: 1, url: null, title: null, score: 1 };
    expect(
      coalesceNeighbors([
        base,
        { ...base, ordinal: 2, text: "b" }, // ordinal 0 then 2: not adjacent
      ]),
    ).toHaveLength(2);
  });

  it("bounds a merged passage so a section never becomes the whole document", () => {
    const base = { workspaceId: "ws", evidenceId: "ev1", source: "docs", externalId: "g", contentHash: "v1", headingPath: "Install", ordinal: 0, text: "a".repeat(10), startOffset: 0, endOffset: 10, url: null, title: null, score: 1 };
    const chunks = [0, 1, 2, 3].map((i) => ({
      ...base,
      ordinal: i,
      text: "a".repeat(10),
      startOffset: i * 10,
      endOffset: i * 10 + 10,
    }));
    // Three 10-char chunks exceed the 25-char budget, so the run splits in two.
    const merged = coalesceNeighbors(chunks, 25);
    expect(merged.map((p) => p.ordinal)).toEqual([0, 2]);
    expect(merged).toHaveLength(2);
  });

  it("trims the overlapping prefix so a merged passage never duplicates a sentence", () => {
    const base = {
      workspaceId: "ws", evidenceId: "ev1", source: "docs", externalId: "g",
      contentHash: "v1", headingPath: "Install", ordinal: 0, text: "",
      startOffset: 0, endOffset: 0, url: null, title: null, score: 1,
    };
    const chunks = [
      { ...base, ordinal: 0, text: "Alpha beta. Gamma delta.", startOffset: 0, endOffset: 24 },
      { ...base, ordinal: 1, text: "Gamma delta. Epsilon.", startOffset: 12, endOffset: 33 },
    ];
    const merged = coalesceNeighbors(chunks);
    expect(merged).toHaveLength(1);
    const text = merged[0]!.text;
    expect(text.match(/Gamma delta\./g)).toHaveLength(1);
    expect(text).toContain("Alpha beta.");
    expect(text).toContain("Epsilon.");
  });

  it("does not duplicate the carried tail sentence for legacy null-offset chunks", () => {
    const base = {
      workspaceId: "ws", evidenceId: "ev1", source: "docs", externalId: "g",
      contentHash: "v1", headingPath: "Install", ordinal: 0, text: "",
      startOffset: null, endOffset: null, url: null, title: null, score: 1,
    };
    const chunks = [
      { ...base, ordinal: 0, text: "Alpha beta. Gamma delta." },
      { ...base, ordinal: 1, text: "Gamma delta. Epsilon." },
    ];
    const merged = coalesceNeighbors(chunks);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.text.match(/Gamma delta\./g)).toHaveLength(1);
    expect(merged[0]!.text).toContain("Alpha beta.");
    expect(merged[0]!.text).toContain("Epsilon.");
  });

  it("truncates a single oversized chunk so no passage exceeds maxChars", () => {
    const base = {
      workspaceId: "ws", evidenceId: "ev1", source: "docs", externalId: "g",
      contentHash: "v1", headingPath: "Install", ordinal: 0, text: "",
      startOffset: 0, endOffset: 0, url: null, title: null, score: 1,
    };
    const merged = coalesceNeighbors([{ ...base, text: "a".repeat(100), endOffset: 100 }], 25);
    expect(merged).toHaveLength(1);
    expect(merged[0]!.text.length).toBeLessThanOrEqual(25);
    expect(merged[0]!.endOffset).toBe(25);
  });

  it("splits an oversized initial chunk before coalescing neighbors", () => {
    const base = {
      workspaceId: "ws", evidenceId: "ev1", source: "docs", externalId: "g",
      contentHash: "v1", headingPath: "Install", ordinal: 0, text: "",
      startOffset: 0, endOffset: 0, url: null, title: null, score: 1,
    };
    const chunks = [
      { ...base, ordinal: 0, text: "a".repeat(30), startOffset: 0, endOffset: 30 },
      { ...base, ordinal: 1, text: "b".repeat(5), startOffset: 30, endOffset: 35 },
    ];
    const merged = coalesceNeighbors(chunks, 25);
    expect(merged.map((p) => p.ordinal)).toEqual([0, 1]);
    expect(merged.every((p) => p.text.length <= 25)).toBe(true);
  });

  it("counts the separator when bounding a merged passage", () => {
    const base = {
      workspaceId: "ws", evidenceId: "ev1", source: "docs", externalId: "g",
      contentHash: "v1", headingPath: "Install", ordinal: 0, text: "a".repeat(10),
      startOffset: 0, endOffset: 10, url: null, title: null, score: 1,
    };
    const chunks = [0, 1].map((i) => ({ ...base, ordinal: i, startOffset: i * 10, endOffset: i * 10 + 10 }));
    const merged = coalesceNeighbors(chunks, 20);
    expect(merged).toHaveLength(2);
    for (const passage of merged) {
      expect(passage.text.length).toBeLessThanOrEqual(20);
    }
  });
});

describe("coalesced ordering", () => {
  it("orders coalesced passages by score so the highest-scoring span is first", async () => {
    execute.mockResolvedValueOnce({
      rows: [
        row({ id: "low", ordinal: 0, text: "Lower scored.", start_offset: 0, end_offset: 13 }),
        row({ id: "high", ordinal: 5, text: "Higher scored.", start_offset: 20, end_offset: 34 }),
      ],
    });
    const result = await retrieve(
      { workspaceId: "ws", query: "x" },
      { embed: async () => [], rerank: async () => [0.5, 0.9] },
    );

    expect(result.refused).toBe(false);
    expect(result.passages[0]!.score).toBe(0.9);
    expect(result.passages[0]!.text).toContain("Higher scored.");
  });
});

describe("expiry", () => {
  it("excludes expired evidence and keeps live evidence", async () => {
    execute.mockResolvedValueOnce({
      rows: [
        row({ id: "live", evidence_id: "ev1", external_id: "a", text: "Current pricing.", expires_at: null }),
        row({ id: "dead", evidence_id: "ev2", external_id: "b", content_hash: "v2", text: "Stale pricing.", expires_at: "2000-01-01T00:00:00.000Z" }),
      ],
    });
    const result = await retrieve({ workspaceId: "ws", query: "pricing" }, noDense);

    expect(result.refused).toBe(false);
    expect(result.passages.map((p) => p.evidenceId)).toEqual(["ev1"]);
  });

  it("filters expired evidence in the query as well as in memory", async () => {
    execute.mockResolvedValueOnce({ rows: [row()] });
    await retrieve({ workspaceId: "ws", query: "installer" }, noDense);

    // Inspect the latest query actually issued and require the expiry predicate,
    // not merely that an `expires_at` column was selected.
    const sql = sqlText(execute.mock.calls[execute.mock.calls.length - 1]![0]);
    expect(sql).toContain("e.expires_at > now()");
  });
});

describe("refusal and fallback", () => {
  it("refuses an empty workspace with no_evidence", async () => {
    execute.mockResolvedValueOnce({ rows: [] });
    const result = await retrieve({ workspaceId: "ws", query: "anything" }, noDense);
    expect(result).toMatchObject({ refused: true, reason: "no_evidence" });
  });

  it("refuses a low-confidence rerank with low_confidence", async () => {
    execute.mockResolvedValueOnce({ rows: [row()] });
    const result = await retrieve({ workspaceId: "ws", query: "installer" }, { embed: async () => [], rerank: async () => [0.1] });
    expect(result).toMatchObject({ refused: true, reason: "low_confidence" });
  });

  it("still answers lexically when the dense arm is unavailable", async () => {
    execute.mockResolvedValueOnce({ rows: [row()] });
    const result = await retrieve(
      { workspaceId: "ws", query: "installer" },
      { embed: async () => { throw new Error("no AI binding"); }, rerank: async () => null },
    );
    expect(result.dense).toBe("skipped");
    expect(result.refused).toBe(false);
    expect(result.passages[0]!.text).toContain("Run the installer.");
  });
});
