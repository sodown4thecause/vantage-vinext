/**
 * Synthetic offline fixtures for the #144 benchmark validation/review work.
 * Every value here is invented: no real posts, authors, urls or PII.
 */
import type {
  BenchmarkCase,
  BenchmarkManifest,
  OldBenchmarkCase,
  SourceId,
} from "@/lib/eval/benchmark-manifest";
import type { AgentJudgment, SpotCheckCandidate } from "@/lib/eval/benchmark-review";

export const T0 = "2026-11-01T00:00:00.000Z";
export const T1 = "2026-11-02T00:00:00.000Z";
export const T2 = "2026-11-03T00:00:00.000Z";
export const DELETE_AFTER = "2027-11-01T00:00:00.000Z";

export function isoDaysAfter(base: string, days: number): string {
  return new Date(new Date(base).getTime() + days * 86_400_000).toISOString();
}

export function makeCase(overrides: Partial<BenchmarkCase> = {}): BenchmarkCase {
  const id = overrides.id ?? "syn-001";
  const source = overrides.source ?? "reddit";
  return {
    id,
    corpus: "fresh",
    source,
    threadId: `syn-thread-${id}`,
    parentId: `syn-parent-${id}`,
    community: "synthetic-community",
    canonicalUrl: `https://example.invalid/${source}/${id}`,
    publishedAt: T0,
    collectedAt: T1,
    resolvedStatus: "unresolved",
    rights: {
      status: "permitted",
      basis: "synthetic offline fixture permission",
      permittedExcerptKinds: ["title", "body", "metadata"],
      maxExcerptChars: 280,
    },
    retention: {
      retentionDays: 365,
      deleteAfter: DELETE_AFTER,
      sourceDeletedAt: null,
    },
    excerpts: [
      { kind: "title", text: `Synthetic thread ${id} about a synthetic build error` },
    ],
    labelProvenance: {
      kind: "human-reviewed",
      reviewerId: "synthetic-reviewer-1",
      model: null,
      reviewedAt: T2,
      blinded: true,
    },
    slices: [],
    privacy: "public-permitted",
    ...overrides,
  };
}

export function makeOldCase(
  overrides: Partial<OldBenchmarkCase> = {},
): OldBenchmarkCase {
  const { corpus: _ignoredCorpus, ...rest } = overrides;
  return {
    ...makeCase({ id: "old-001", ...rest }),
    ...rest,
    // corpus must stay "old" even if a caller overrides fields.
    corpus: "old",
  };
}

export function makeManifest(
  overrides: Partial<BenchmarkManifest> = {},
): BenchmarkManifest {
  return {
    type: "contextfordev.developer-benchmark-manifest",
    schemaVersion: "1.0.0",
    sourceRegistryVersion: "1.0.0",
    createdAt: T1,
    cases: [makeCase()],
    oldCases: [makeOldCase()],
    exclusions: [],
    deletions: [],
    holdout: { target: 80, frozenIds: [] },
    ...overrides,
  };
}

export const BUCKET_SOURCES: Record<string, { sources: SourceId[]; count: number }> = {
  x: { sources: ["x"], count: 50 },
  reddit: { sources: ["reddit"], count: 60 },
  "hacker-news": { sources: ["hacker-news"], count: 30 },
  devto: { sources: ["devto"], count: 25 },
  stackoverflow: { sources: ["stackoverflow"], count: 20 },
  "github-discussions-other": {
    sources: ["github-discussions", "other"],
    count: 15,
  },
};

export function makeTargetCases(): BenchmarkCase[] {
  const cases: BenchmarkCase[] = [];
  let seq = 0;
  for (const [bucket, { sources, count }] of Object.entries(BUCKET_SOURCES)) {
    for (let i = 0; i < count; i += 1) {
      seq += 1;
      const source = sources[i % sources.length];
      const slices: BenchmarkCase["slices"] = [];
      // Spread overlapping slices across non-HN cases while keeping HN out of
      // the non-hn-skip slice.
      if (bucket !== "hacker-news" && seq <= 60) slices.push("non-hn-skip");
      if (seq <= 40) slices.push("trap");
      if (seq % 2 === 0 && slices.length < 1) slices.push("near-tie");
      cases.push(
        makeCase({
          id: `cov-${String(seq).padStart(3, "0")}`,
          source,
          slices,
          threadId: `cov-thread-${seq}`,
          parentId: seq % 3 === 0 ? null : `cov-parent-${seq}`,
        }),
      );
    }
  }
  // Ensure the overlapping slice targets are actually present in the fixture.
  const ensureSlice = (slice: BenchmarkCase["slices"][number], needed: number) => {
    let have = cases.filter((c) => c.slices.includes(slice)).length;
    for (const c of cases) {
      if (have >= needed) break;
      if (c.slices.includes(slice)) continue;
      if (slice === "non-hn-skip" && c.source === "hacker-news") continue;
      c.slices.push(slice);
      have += 1;
    }
  };
  ensureSlice("non-hn-skip", 60);
  ensureSlice("trap", 40);
  ensureSlice("near-tie", 30);
  ensureSlice("obsolete-claim", 20);
  ensureSlice("disguised-promo", 20);
  return cases;
}

export function makeOldCases(count = 36): OldBenchmarkCase[] {
  return Array.from({ length: count }, (_, i) =>
    makeOldCase({
      id: `old-${String(i + 1).padStart(3, "0")}`,
      threadId: `old-thread-${i + 1}`,
      parentId: i % 2 === 0 ? null : `old-parent-${i + 1}`,
      slices: [],
    }),
  );
}

export function makeSpotCandidate(
  overrides: Partial<SpotCheckCandidate> = {},
): SpotCheckCandidate {
  const id = overrides.id ?? "cand-001";
  return {
    id,
    source: "reddit",
    threadId: `cand-thread-${id}`,
    parentId: `cand-parent-${id}`,
    community: "synthetic-community",
    title: `Synthetic spot check ${id}`,
    excerpts: [{ kind: "body", text: `Synthetic body for ${id}` }],
    ...overrides,
  };
}

export function makeAgentJudgment(
  overrides: Partial<AgentJudgment> = {},
): AgentJudgment {
  const id = overrides.candidateId ?? "cand-001";
  return {
    candidateId: id,
    decision: "surface",
    reason: "Synthetic agent reason",
    best: "answer-a",
    worst: "answer-b",
    tieOrAlternate: { kind: "none", ref: null, reason: null },
    model: "synthetic-agent-model",
    createdAt: T1,
    ...overrides,
  };
}
