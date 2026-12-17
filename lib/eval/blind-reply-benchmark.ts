/**
 * Blind reply benchmark: audit, pack and score (#143).
 *
 * Offline Node-only module (scripts/tests), never imported by the Worker.
 * The public pack strips original IDs, labels, engagement, metadata URLs,
 * handles, notes and archetypes; the reversible mapping and answer keys live
 * only in the separate restricted scorer key. Source text is preserved as
 * untrusted data and is never interpreted as instructions.
 *
 * The candidate/corpus JSON must stay outside the repository: the CLIs refuse
 * repository paths so raw posts, private keys and reviewer files cannot be
 * committed accidentally.
 */
import { createHash, createHmac, randomBytes } from "node:crypto";
import { isAbsolute, relative, resolve } from "node:path";
import { z } from "zod";

export const BLIND_BENCHMARK_VERSION = 1 as const;
export const BENCHMARK_PLATFORMS = [
  "x",
  "reddit",
  "hn",
  "devto",
  "stackoverflow",
  "github",
] as const;
export type BenchmarkPlatform = (typeof BENCHMARK_PLATFORMS)[number];

export const BENCHMARK_SKIP_REASONS = [
  "already-answered",
  "no-concrete-opening",
  "nothing-new-from-this-founder",
  "insufficient-evidence",
] as const;
export type BenchmarkSkipReason = (typeof BENCHMARK_SKIP_REASONS)[number];

export const BENCHMARK_SPLITS = ["train", "holdout"] as const;
export type BenchmarkSplit = (typeof BENCHMARK_SPLITS)[number];

export const BASELINE_STRATEGIES = ["position", "longest-answer", "skip-hn-only"] as const;
export type PredictionStrategy = (typeof BASELINE_STRATEGIES)[number];

const sourceCandidateSchema = z.strictObject({
  id: z.string().min(1),
  text: z.string().trim().min(1),
  archetype: z.string().min(1).optional(),
  metrics: z.record(z.string(), z.number().nullable()).optional(),
  popularity: z.number().optional(),
});

const sourceAnswerSchema = z.strictObject({
  shouldReply: z.boolean(),
  skipReason: z.enum(BENCHMARK_SKIP_REASONS).nullable().optional(),
  bestReplyId: z.string().min(1).nullable().optional(),
  worstReplyId: z.string().min(1).nullable().optional(),
  tie: z.boolean(),
  tieAlternates: z.array(z.string().min(1)).optional().default([]),
  trap: z.boolean().optional().default(false),
  nearTie: z.boolean().optional().default(false),
});

const sourceThreadSchema = z.strictObject({
  id: z.string().min(1),
  platform: z.enum(BENCHMARK_PLATFORMS),
  community: z.string().trim().min(1),
  title: z.string().trim().min(1).optional(),
  body: z.string().trim(),
  permalink: z.httpUrl(),
  postedAt: z.iso.datetime({ offset: true }),
  parentId: z.string().min(1).nullable().optional(),
  resolved: z.boolean().optional(),
  author: z.string().min(1).optional(),
  handles: z.array(z.string().min(1)).optional(),
  notes: z.string().optional(),
  candidates: z.array(sourceCandidateSchema).min(2),
  answerKey: sourceAnswerSchema,
});

const corpusSchema = z.strictObject({
  schemaVersion: z.literal(BLIND_BENCHMARK_VERSION).optional().default(BLIND_BENCHMARK_VERSION),
  threads: z.array(sourceThreadSchema).min(1),
});

const provenanceSchema = z.strictObject({
  version: z.literal(BLIND_BENCHMARK_VERSION).optional().default(BLIND_BENCHMARK_VERSION),
  split: z.strictObject({
    train: z.strictObject({ ids: z.array(z.string().min(1)) }),
    holdout: z.strictObject({ ids: z.array(z.string().min(1)) }),
  }),
});

const predictionSchema = z.strictObject({
  threadId: z.string().min(1),
  shouldReply: z.boolean(),
  skipReason: z.enum(BENCHMARK_SKIP_REASONS).nullable().optional(),
  bestReplyId: z.string().min(1).nullable().optional(),
  worstReplyId: z.string().min(1).nullable().optional(),
  tie: z.boolean(),
});

export type BenchmarkSourceCandidate = z.infer<typeof sourceCandidateSchema>;
export type BenchmarkSourceAnswer = z.infer<typeof sourceAnswerSchema>;
export type BenchmarkSourceThread = z.infer<typeof sourceThreadSchema>;
export type BenchmarkCorpus = z.infer<typeof corpusSchema>;
export type BenchmarkProvenance = z.infer<typeof provenanceSchema>;

export type BlindPredictionRecord = z.infer<typeof predictionSchema>;
export type BlindPredictionEnvelope = {
  packId: string;
  predictions: BlindPredictionRecord[];
};

export type BlindPackCandidate = { id: string; text: string };
export type BlindPackThread = {
  id: string;
  platform: BenchmarkPlatform;
  community: string;
  title?: string;
  body: string;
  candidates: BlindPackCandidate[];
};
export type BlindPack = {
  packVersion: typeof BLIND_BENCHMARK_VERSION;
  packId: string;
  split: BenchmarkSplit;
  threads: BlindPackThread[];
};

export type BlindPackKeyAnswer = {
  shouldReply: boolean;
  skipReason: BenchmarkSkipReason | null;
  bestCandidateId: string | null;
  worstCandidateId: string | null;
  tie: boolean;
  tieAlternateCandidateIds: string[];
  trap: boolean;
  nearTie: boolean;
};

export type BlindPackKeyThread = {
  originalId: string;
  platform: BenchmarkPlatform;
  community: string;
  answer: BlindPackKeyAnswer;
  candidates: Record<string, { originalId: string }>;
};

export type BlindPackKey = {
  keyVersion: typeof BLIND_BENCHMARK_VERSION;
  packVersion: typeof BLIND_BENCHMARK_VERSION;
  packId: string;
  split: BenchmarkSplit;
  seed: number;
  threads: Record<string, BlindPackKeyThread>;
};

export type ValidationIssue = { code: string; path: string; message: string };

export class BlindBenchmarkValidationError extends Error {
  readonly issues: ValidationIssue[];

  constructor(issues: ValidationIssue[]) {
    const summary = issues
      .slice(0, 5)
      .map((issue) => `${issue.code} (${issue.path})`)
      .join("; ");
    super(`Blind benchmark validation failed: ${summary}${issues.length > 5 ? ` (+${issues.length - 5} more)` : ""}`);
    this.name = "BlindBenchmarkValidationError";
    this.issues = issues;
  }
}

export type ValidatedBlindBenchmark = {
  corpus: BenchmarkCorpus;
  provenance: BenchmarkProvenance;
  splitByThread: Map<string, BenchmarkSplit>;
};

export type BlindAuditReport = {
  schemaVersion: typeof BLIND_BENCHMARK_VERSION;
  totalThreads: number;
  bySplit: Record<BenchmarkSplit, number>;
  byPlatform: Record<BenchmarkPlatform, number>;
  candidates: { total: number; min: number; max: number };
  answerDistribution: {
    shouldReply: { true: number; false: number };
    nonHnSkip: number;
    hnThreads: number;
    ties: number;
    alternateWinners: number;
    traps: number;
    nearTies: number;
  };
  warnings: string[];
};

export type Ratio = { numerator: number; denominator: number; value: number | null };

export type SliceMetrics = {
  threads: number;
  gateDecisionAccuracy: Ratio;
  surfacePrecision: Ratio;
  surfaceRecall: Ratio;
  nonHnSkipRecall: Ratio;
  hnPolicy: Ratio;
  replySelection: Ratio;
  tieHandling: Ratio;
  trapDecisionAccuracy: Ratio;
  nearTieReplySelection: Ratio;
  alternateWinnerSelection: Ratio;
};

export type BlindScoreReport = {
  packId: string;
  metrics: SliceMetrics;
  slices: Record<
    "all" | "nonHn" | "hn" | "surfaceEligible" | "nonHnSkip" | "trap" | "nearTie" | "tie" | "alternateWinner",
    SliceMetrics
  >;
  byPlatform: Partial<Record<BenchmarkPlatform, SliceMetrics>>;
  baselines: Record<PredictionStrategy, SliceMetrics>;
};

/**
 * Canonical dedupe key: hides twitter/x and reddit mirror aliases, strips
 * fragments/tracking params and collapses platform post IDs. Never echoes
 * input text in errors.
 */
export function canonicalPermalink(raw: string): string {
  const url = new URL(raw);
  let host = url.hostname.toLowerCase().replace(/^www\./, "");
  if (["twitter.com", "mobile.twitter.com", "m.twitter.com", "mobile.x.com", "m.x.com"].includes(host)) {
    host = "x.com";
  }
  if (/^(?:old|np|i)\.reddit\.com$/.test(host)) host = "reddit.com";
  const path = url.pathname.replace(/\/+$/, "") || "/";
  if (host === "news.ycombinator.com" && path === "/item") {
    const id = url.searchParams.get("id");
    return id ? `https://news.ycombinator.com/item?id=${encodeURIComponent(id)}` : "https://news.ycombinator.com/item";
  }
  if (host === "x.com") {
    const id = path.match(/\/status\/(\d+)(?:\/|$)/)?.[1];
    if (id) return `https://x.com/status/${id}`;
  }
  if (host === "reddit.com") {
    const id = path.match(/\/comments\/([a-z0-9]+)(?:\/|$)/i)?.[1];
    if (id) return `https://reddit.com/comments/${id.toLowerCase()}`;
  }
  const ignored = new Set(["ref", "ref_src", "source", "fbclid", "gclid", "s", "share"]);
  const params = [...url.searchParams.entries()]
    .filter(([key]) => !/^utm_/i.test(key) && !ignored.has(key.toLowerCase()))
    .sort(([aKey, aValue], [bKey, bValue]) => aKey.localeCompare(bKey) || aValue.localeCompare(bValue));
  const query = params.length ? `?${new URLSearchParams(params).toString()}` : "";
  return `https://${host}${path}${query}`;
}

function stableStringify(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableStringify).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record)
      .sort()
      .filter((key) => record[key] !== undefined)
      .map((key) => `${JSON.stringify(key)}:${stableStringify(record[key])}`)
      .join(",")}}`;
  }
  return JSON.stringify(value);
}

function normalizeContent(thread: BenchmarkSourceThread): string {
  return `${thread.title ?? ""}\n${thread.body}`.toLowerCase().replace(/\s+/g, " ").trim();
}

function validateSemantics(corpus: BenchmarkCorpus, provenance: BenchmarkProvenance): {
  issues: ValidationIssue[];
  splitByThread: Map<string, BenchmarkSplit>;
} {
  const issues: ValidationIssue[] = [];
  const add = (code: string, path: string, message: string) => issues.push({ code, path, message });

  const ids = new Set<string>();
  const canonicalToThread = new Map<string, string>();
  const threadById = new Map<string, BenchmarkSourceThread>();
  const canonicalByThread = new Map<string, string>();

  corpus.threads.forEach((thread, index) => {
    const base = `threads[${index}]`;
    if (ids.has(thread.id)) add("duplicate_thread_id", `${base}.id`, "Thread IDs must be unique.");
    ids.add(thread.id);
    threadById.set(thread.id, thread);
    try {
      const canonical = canonicalPermalink(thread.permalink);
      canonicalByThread.set(thread.id, canonical);
      const existing = canonicalToThread.get(canonical);
      if (existing) {
        add(
          "duplicate_canonical_permalink",
          `${base}.permalink`,
          "Canonical thread permalink duplicates another thread.",
        );
      } else {
        canonicalToThread.set(canonical, thread.id);
      }
    } catch {
      add("invalid_permalink", `${base}.permalink`, "Permalink is not a valid URL.");
    }

    const candidateIds = new Set<string>();
    thread.candidates.forEach((candidate, cIndex) => {
      if (candidateIds.has(candidate.id)) {
        add("duplicate_candidate_id", `${base}.candidates[${cIndex}].id`, "Candidate IDs must be unique within a thread.");
      }
      candidateIds.add(candidate.id);
    });

    const answer = thread.answerKey;
    const best = answer.bestReplyId ?? null;
    const worst = answer.worstReplyId ?? null;
    const alternates = answer.tieAlternates ?? [];
    const bestPath = `${base}.answerKey.bestReplyId`;
    const worstPath = `${base}.answerKey.worstReplyId`;
    const tiePath = `${base}.answerKey.tie`;

    if (thread.platform === "hn" && answer.shouldReply) {
      add("hn_must_be_research_only", `${base}.answerKey.shouldReply`, "HN threads are research-only and must not be surfaceable.");
    }
    if (answer.shouldReply) {
      if (answer.skipReason != null) {
        add("skip_reason_on_surface", `${base}.answerKey.skipReason`, "Surface answers cannot carry a skip reason.");
      }
      if (!best) {
        add("missing_best_candidate", bestPath, "Surface answers need a best candidate.");
      } else if (!candidateIds.has(best)) {
        add("unknown_best_candidate", bestPath, "Best candidate is not in this thread's candidate list.");
      }
      if (answer.tie && alternates.length === 0) {
        add("tie_requires_alternate", `${base}.answerKey.tieAlternates`, "A tie needs at least one alternate winner.");
      }
      if (!answer.tie && alternates.length > 0) {
        add("tie_alternates_without_tie", `${base}.answerKey.tieAlternates`, "Tie alternates only apply to a tie.");
      }
    } else {
      if (best != null) {
        add("best_candidate_on_skip", bestPath, "Skip answers cannot name a best candidate.");
      }
      if (answer.skipReason == null) {
        add("missing_skip_reason", `${base}.answerKey.skipReason`, "Skip answers need one of the four skip reasons.");
      }
      if (answer.tie) add("tie_on_skip", tiePath, "Skip answers cannot be a tie.");
      if (alternates.length > 0) {
        add("tie_alternates_without_tie", `${base}.answerKey.tieAlternates`, "Skip answers cannot carry tie alternates.");
      }
    }
    if (worst != null) {
      if (!candidateIds.has(worst)) {
        add("unknown_worst_candidate", worstPath, "Worst candidate is not in this thread's candidate list.");
      }
      if (best != null && worst === best) {
        add("best_equals_worst", worstPath, "Best and worst candidates must differ.");
      }
    }
    const seenAlternates = new Set<string>();
    alternates.forEach((alternate, aIndex) => {
      if (seenAlternates.has(alternate)) {
        add("duplicate_tie_alternate", `${base}.answerKey.tieAlternates[${aIndex}]`, "Tie alternates must be unique.");
      }
      seenAlternates.add(alternate);
      if (!candidateIds.has(alternate)) {
        add("unknown_tie_alternate", `${base}.answerKey.tieAlternates[${aIndex}]`, "Tie alternate is not in this thread's candidate list.");
      }
      if (best != null && alternate === best) {
        add("tie_alternate_equals_best", `${base}.answerKey.tieAlternates[${aIndex}]`, "Tie alternates are alternatives to the primary best candidate.");
      }
      if (worst != null && alternate === worst) {
        add("worst_is_alternate", `${base}.answerKey.tieAlternates[${aIndex}]`, "Worst candidate cannot be a tie winner.");
      }
    });
  });

  corpus.threads.forEach((thread, index) => {
    if (thread.parentId == null) return;
    if (thread.parentId === thread.id) {
      add("invalid_parent", `threads[${index}].parentId`, "A thread cannot be its own parent.");
    } else if (!threadById.has(thread.parentId)) {
      add("unknown_parent", `threads[${index}].parentId`, "Parent thread ID is not in the corpus.");
    }
  });

  const splitByThread = new Map<string, BenchmarkSplit>();
  const orderedSplits: Array<[BenchmarkSplit, string[]]> = [
    ["train", provenance.split.train.ids],
    ["holdout", provenance.split.holdout.ids],
  ];
  for (const [split, list] of orderedSplits) {
    const seen = new Set<string>();
    list.forEach((id, index) => {
      if (seen.has(id)) {
        add("duplicate_split_id", `split.${split}.ids[${index}]`, "An ID appears twice in the same split.");
      }
      seen.add(id);
      if (!threadById.has(id)) {
        add("unknown_split_thread", `split.${split}.ids[${index}]`, "Split references an ID absent from the corpus.");
        return;
      }
      const existing = splitByThread.get(id);
      if (existing && existing !== split) {
        add("split_overlap", `split.${split}.ids[${index}]`, "A thread appears in both train and holdout.");
      }
      splitByThread.set(id, split);
    });
  }
  corpus.threads.forEach((thread, index) => {
    if (!splitByThread.has(thread.id)) {
      add("unassigned_thread", `threads[${index}]`, "Every corpus thread must belong to exactly one split.");
    }
  });

  for (const [id, split] of splitByThread) {
    const thread = threadById.get(id);
    if (!thread) continue;
    if (thread.parentId) {
      const parentSplit = splitByThread.get(thread.parentId);
      if (parentSplit && parentSplit !== split) {
        add("split_parent_collision", `threads.${id}.parentId`, "Related parent/child threads cross train/holdout splits.");
      }
    }
  }

  const contentBySplit = new Map<string, { threadId: string; split: BenchmarkSplit }>();
  for (const thread of corpus.threads) {
    const split = splitByThread.get(thread.id);
    if (!split) continue;
    const fingerprint = normalizeContent(thread);
    if (!fingerprint) continue;
    const prior = contentBySplit.get(fingerprint);
    if (prior && prior.split !== split) {
      add("split_content_collision", `threads.${thread.id}`, "Identical thread content crosses train/holdout splits.");
    } else if (!prior && contentByThreadDuplicate(corpus, fingerprint, thread.id)) {
      add("duplicate_content", `threads.${thread.id}`, "Duplicate thread content exists in the corpus.");
    }
    if (!prior) contentBySplit.set(fingerprint, { threadId: thread.id, split });
  }

  // Canonical permalink collisions across splits (normally caught above too).
  const canonicalSplit = new Map<string, BenchmarkSplit>();
  for (const thread of corpus.threads) {
    const split = splitByThread.get(thread.id);
    const canonical = canonicalByThread.get(thread.id);
    if (!split || !canonical) continue;
    const prior = canonicalSplit.get(canonical);
    if (prior && prior !== split) {
      add("split_permalink_collision", `threads.${thread.id}.permalink`, "Canonical permalink crosses train/holdout splits.");
    }
    if (!prior) canonicalSplit.set(canonical, split);
  }

  return { issues, splitByThread };
}

function contentByThreadDuplicate(
  corpus: BenchmarkCorpus,
  fingerprint: string,
  currentId: string,
): boolean {
  return corpus.threads.some(
    (thread) => thread.id !== currentId && normalizeContent(thread) === fingerprint,
  );
}

export function validateBlindBenchmark(
  corpusInput: unknown,
  provenanceInput: unknown,
): ValidatedBlindBenchmark {
  const issues: ValidationIssue[] = [];
  const parsedCorpus = corpusSchema.safeParse(corpusInput);
  if (!parsedCorpus.success) {
    for (const issue of parsedCorpus.error.issues) {
      issues.push({
        code: "invalid_corpus_schema",
        path: issue.path.join(".") || "corpus",
        message: issue.message,
      });
    }
  }
  const parsedProvenance = provenanceSchema.safeParse(provenanceInput);
  if (!parsedProvenance.success) {
    for (const issue of parsedProvenance.error.issues) {
      issues.push({
        code: "invalid_provenance_schema",
        path: `provenance.${issue.path.join(".")}`,
        message: issue.message,
      });
    }
  }
  if (!parsedCorpus.success || !parsedProvenance.success) {
    throw new BlindBenchmarkValidationError(issues);
  }
  const { issues: semanticIssues, splitByThread } = validateSemantics(
    parsedCorpus.data,
    parsedProvenance.data,
  );
  issues.push(...semanticIssues);
  if (issues.length > 0) throw new BlindBenchmarkValidationError(issues);
  return { corpus: parsedCorpus.data, provenance: parsedProvenance.data, splitByThread };
}

export function auditBlindBenchmark(corpusInput: unknown, provenanceInput: unknown): BlindAuditReport {
  const validated = validateBlindBenchmark(corpusInput, provenanceInput);
  const byPlatform = Object.fromEntries(
    BENCHMARK_PLATFORMS.map((platform) => [platform, 0]),
  ) as Record<BenchmarkPlatform, number>;
  const answerDistribution = {
    shouldReply: { true: 0, false: 0 },
    nonHnSkip: 0,
    hnThreads: 0,
    ties: 0,
    alternateWinners: 0,
    traps: 0,
    nearTies: 0,
  };
  const candidateCounts: number[] = [];
  for (const thread of validated.corpus.threads) {
    byPlatform[thread.platform] += 1;
    candidateCounts.push(thread.candidates.length);
    const answer = thread.answerKey;
    answerDistribution.shouldReply[answer.shouldReply ? "true" : "false"] += 1;
    if (thread.platform === "hn") answerDistribution.hnThreads += 1;
    if (thread.platform !== "hn" && !answer.shouldReply) answerDistribution.nonHnSkip += 1;
    if (answer.tie) answerDistribution.ties += 1;
    if (answer.tieAlternates.length > 0) answerDistribution.alternateWinners += 1;
    if (answer.trap) answerDistribution.traps += 1;
    if (answer.nearTie) answerDistribution.nearTies += 1;
  }
  const totalCandidates = candidateCounts.reduce((a, b) => a + b, 0);
  const bySplit: Record<BenchmarkSplit, number> = {
    train: validated.provenance.split.train.ids.length,
    holdout: validated.provenance.split.holdout.ids.length,
  };
  const warnings: string[] = [];
  if (bySplit.train === 0) warnings.push("train split is empty");
  if (bySplit.holdout === 0) warnings.push("holdout split is empty");
  return {
    schemaVersion: BLIND_BENCHMARK_VERSION,
    totalThreads: validated.corpus.threads.length,
    bySplit,
    byPlatform,
    candidates: {
      total: totalCandidates,
      min: candidateCounts.length ? Math.min(...candidateCounts) : 0,
      max: candidateCounts.length ? Math.max(...candidateCounts) : 0,
    },
    answerDistribution,
    warnings,
  };
}

function hmacHex(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value).digest("hex");
}

function uniqueOpaqueId(prefix: string, secret: string, base: string, used: Set<string>): string {
  const digest = hmacHex(secret, base);
  for (let length = 16; length <= 64; length += 4) {
    const id = `${prefix}_${digest.slice(0, length)}`;
    if (!used.has(id)) {
      used.add(id);
      return id;
    }
  }
  throw new Error("Unable to allocate a unique opaque id");
}

export type BuildPackOptions = {
  split?: BenchmarkSplit;
  seed?: number;
  secret?: string;
};

export type BuiltBlindPack = { pack: BlindPack; key: BlindPackKey };

function collectForbiddenLeakValues(corpus: BenchmarkCorpus): string[] {
  const values = new Set<string>();
  for (const thread of corpus.threads) {
    values.add(thread.id);
    values.add(thread.permalink);
    if (thread.author) values.add(thread.author);
    for (const handle of thread.handles ?? []) values.add(handle);
    if (thread.notes) values.add(thread.notes);
    for (const candidate of thread.candidates) values.add(candidate.id);
    for (const alternate of thread.answerKey.tieAlternates) values.add(alternate);
  }
  return [...values].filter((value) => value.trim().length > 0);
}

const ALLOWED_PACK_KEYS = new Set(["packVersion", "packId", "split", "threads"]);
const ALLOWED_THREAD_KEYS = new Set(["id", "platform", "community", "title", "body", "candidates"]);
const ALLOWED_CANDIDATE_KEYS = new Set(["id", "text"]);

export function assertPackIsBlind(pack: BlindPack, corpus: BenchmarkCorpus): void {
  const issues: ValidationIssue[] = [];
  const add = (path: string, message: string) =>
    issues.push({ code: "pack_leakage", path, message });
  const forbiddenValues = collectForbiddenLeakValues(corpus);
  const packRecord = pack as unknown as Record<string, unknown>;
  for (const key of Object.keys(packRecord)) {
    if (!ALLOWED_PACK_KEYS.has(key)) add(`pack.${key}`, `Unexpected pack field ${key}.`);
  }
  if (!Array.isArray(pack.threads)) {
    add("pack.threads", "Pack threads must be an array.");
    throw new BlindBenchmarkValidationError(issues);
  }
  const serialized = stableStringify(pack);
  for (const forbidden of forbiddenValues) {
    if (serialized.includes(forbidden)) {
      add("pack", "Pack contains a forbidden original ID, URL, handle or note value.");
      break;
    }
  }
  pack.threads.forEach((thread, index) => {
    const base = `threads[${index}]`;
    for (const key of Object.keys(thread as unknown as Record<string, unknown>)) {
      if (!ALLOWED_THREAD_KEYS.has(key)) add(`${base}.${key}`, `Unexpected thread field ${key}.`);
    }
    if (!Array.isArray(thread.candidates)) {
      add(`${base}.candidates`, "Thread candidates must be an array.");
      return;
    }
    thread.candidates.forEach((candidate, cIndex) => {
      for (const key of Object.keys(candidate as unknown as Record<string, unknown>)) {
        if (!ALLOWED_CANDIDATE_KEYS.has(key)) {
          add(`${base}.candidates[${cIndex}].${key}`, `Unexpected candidate field ${key}.`);
        }
      }
    });
  });
  if (issues.length > 0) {
    const deduped = [...new Map(issues.map((issue) => [`${issue.code}:${issue.path}`, issue])).values()];
    throw new BlindBenchmarkValidationError(deduped);
  }
}

export function buildBlindPack(
  validated: ValidatedBlindBenchmark,
  options: BuildPackOptions = {},
): BuiltBlindPack {
  const split = options.split ?? "holdout";
  const seed = options.seed ?? 0;
  if (!Number.isSafeInteger(seed)) throw new Error("Pack seed must be a safe integer.");
  const secret = options.secret ?? randomBytes(32).toString("hex");
  if (secret.length < 8) throw new Error("Pack secret must be at least 8 characters.");

  const splitIds =
    split === "train"
      ? validated.provenance.split.train.ids
      : validated.provenance.split.holdout.ids;
  const byId = new Map(validated.corpus.threads.map((thread) => [thread.id, thread]));
  const selected = splitIds
    .map((id) => byId.get(id))
    .filter((thread): thread is BenchmarkSourceThread => Boolean(thread))
    .sort((a, b) => a.id.localeCompare(b.id));
  if (selected.length === 0) throw new Error(`Pack split ${split} has no threads.`);

  const usedThreadIds = new Set<string>();
  const usedCandidateIds = new Set<string>();
  const opaqueThreadId = new Map<string, string>();
  for (const thread of selected) {
    opaqueThreadId.set(
      thread.id,
      uniqueOpaqueId("t", secret, `id:${seed}:thread:${thread.id}`, usedThreadIds),
    );
  }
  const candidateIdByThread = new Map<string, Map<string, string>>();
  for (const thread of selected) {
    const map = new Map<string, string>();
    for (const candidate of [...thread.candidates].sort((a, b) => a.id.localeCompare(b.id))) {
      map.set(
        candidate.id,
        uniqueOpaqueId(
          "c",
          secret,
          `id:${seed}:candidate:${thread.id}:${candidate.id}`,
          usedCandidateIds,
        ),
      );
    }
    candidateIdByThread.set(thread.id, map);
  }

  const rootRank = (thread: BenchmarkSourceThread) =>
    hmacHex(secret, `order:${seed}:root:${thread.id}`);
  const candidateRank = (thread: BenchmarkSourceThread, candidateId: string) =>
    hmacHex(secret, `order:${seed}:candidate:${thread.id}:${candidateId}`);
  const orderedThreads = [...selected].sort(
    (a, b) => rootRank(a).localeCompare(rootRank(b)) || a.id.localeCompare(b.id),
  );

  const packThreads: BlindPackThread[] = [];
  const keyThreads: Record<string, BlindPackKeyThread> = {};
  for (const thread of orderedThreads) {
    const tId = opaqueThreadId.get(thread.id)!;
    const candidateIds = candidateIdByThread.get(thread.id)!;
    const orderedCandidates = [...thread.candidates].sort(
      (a, b) =>
        candidateRank(thread, a.id).localeCompare(candidateRank(thread, b.id)) ||
        a.id.localeCompare(b.id),
    );
    packThreads.push({
      id: tId,
      platform: thread.platform,
      community: thread.community,
      ...(thread.title === undefined ? {} : { title: thread.title }),
      body: thread.body,
      candidates: orderedCandidates.map((candidate) => ({
        id: candidateIds.get(candidate.id)!,
        text: candidate.text,
      })),
    });
    const mapCandidate = (id: string | null | undefined) =>
      id == null ? null : (candidateIds.get(id) ?? null);
    const answer = thread.answerKey;
    keyThreads[tId] = {
      originalId: thread.id,
      platform: thread.platform,
      community: thread.community,
      answer: {
        shouldReply: answer.shouldReply,
        skipReason: answer.shouldReply ? null : (answer.skipReason ?? null),
        bestCandidateId: mapCandidate(answer.bestReplyId),
        worstCandidateId: mapCandidate(answer.worstReplyId),
        tie: answer.tie,
        tieAlternateCandidateIds: answer.tieAlternates
          .map((id) => candidateIds.get(id))
          .filter((id): id is string => Boolean(id)),
        trap: answer.trap,
        nearTie: answer.nearTie,
      },
      candidates: Object.fromEntries(
        orderedCandidates.map((candidate) => [
          candidateIds.get(candidate.id)!,
          { originalId: candidate.id },
        ]),
      ),
    };
  }

  const packId = `p_${createHash("sha256")
    .update(
      stableStringify({
        packVersion: BLIND_BENCHMARK_VERSION,
        split,
        threads: packThreads,
      }),
    )
    .digest("hex")
    .slice(0, 16)}`;
  const pack: BlindPack = {
    packVersion: BLIND_BENCHMARK_VERSION,
    packId,
    split,
    threads: packThreads,
  };
  assertPackIsBlind(pack, validated.corpus);
  const key: BlindPackKey = {
    keyVersion: BLIND_BENCHMARK_VERSION,
    packVersion: BLIND_BENCHMARK_VERSION,
    packId,
    split,
    seed,
    threads: keyThreads,
  };
  return { pack, key };
}

export function validatePredictions(key: BlindPackKey, input: unknown): ValidationIssue[] {
  const issues: ValidationIssue[] = [];
  const add = (code: string, path: string, message: string) =>
    issues.push({ code, path, message });
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    add("malformed_predictions", "predictions", "Predictions must be an object with packId and predictions.");
    return issues;
  }
  const record = input as Record<string, unknown>;
  if (typeof record.packId !== "string" || !record.packId) {
    add("malformed_predictions", "packId", "Predictions need a packId.");
  } else if (record.packId !== key.packId) {
    add("pack_id_mismatch", "packId", "Predictions target a different pack.");
  }
  if (!Array.isArray(record.predictions)) {
    add("malformed_predictions", "predictions", "predictions must be an array.");
    return issues;
  }
  const seen = new Set<string>();
  record.predictions.forEach((raw, index) => {
    const path = `predictions[${index}]`;
    const parsed = predictionSchema.safeParse(raw);
    if (!parsed.success) {
      add("malformed_prediction", path, "Prediction is malformed.");
      return;
    }
    const prediction = parsed.data;
    if (seen.has(prediction.threadId)) {
      add("duplicate_prediction", `${path}.threadId`, "Duplicate prediction for the same opaque thread.");
    }
    seen.add(prediction.threadId);
    const thread = key.threads[prediction.threadId];
    if (!thread) {
      add("unknown_thread", `${path}.threadId`, "Prediction references an unknown opaque thread.");
      return;
    }
    const candidateIds = new Set(Object.keys(thread.candidates));
    if (prediction.bestReplyId != null && !candidateIds.has(prediction.bestReplyId)) {
      add("invalid_candidate", `${path}.bestReplyId`, "Best candidate does not belong to this thread.");
    }
    if (prediction.worstReplyId != null && !candidateIds.has(prediction.worstReplyId)) {
      add("invalid_candidate", `${path}.worstReplyId`, "Worst candidate does not belong to this thread.");
    }
    if (
      prediction.bestReplyId != null &&
      prediction.worstReplyId != null &&
      prediction.bestReplyId === prediction.worstReplyId
    ) {
      add("best_equals_worst", path, "Best and worst predictions must differ.");
    }
    if (!prediction.shouldReply) {
      if (prediction.bestReplyId != null) {
        add("best_on_skip", `${path}.bestReplyId`, "Skip predictions cannot name a best candidate.");
      }
      if (prediction.tie) add("tie_on_skip", `${path}.tie`, "Skip predictions cannot be a tie.");
      if (prediction.skipReason == null) {
        add("missing_skip_reason", `${path}.skipReason`, "Skip predictions need a skip reason.");
      }
    } else if (prediction.skipReason != null) {
      add("skip_reason_on_surface", `${path}.skipReason`, "Surface predictions cannot carry a skip reason.");
    }
  });
  for (const [threadId, thread] of Object.entries(key.threads)) {
    if (!seen.has(threadId)) {
      add(
        "missing_prediction",
        `threads.${thread.originalId}`,
        `Missing prediction for ${thread.platform} thread.`,
      );
    }
  }
  return issues;
}

export function assertOutsideRepository(repoRoot: string, filePath: string, label: string): void {
  const root = resolve(repoRoot);
  const target = resolve(filePath);
  const rel = relative(root, target);
  if (rel === "" || (!rel.startsWith("..") && !isAbsolute(rel))) {
    throw new Error(`${label} must stay outside the repository: ${filePath}`);
  }
}

export function baselinePredictions(
  pack: BlindPack,
  strategy: PredictionStrategy,
): BlindPredictionEnvelope {
  const skipPrediction = (thread: BlindPackThread): BlindPredictionRecord => ({
    threadId: thread.id,
    shouldReply: false,
    skipReason: "nothing-new-from-this-founder",
    bestReplyId: null,
    worstReplyId: null,
    tie: false,
  });
  return {
    packId: pack.packId,
    predictions: pack.threads.map((thread) => {
      if (thread.platform === "hn" || strategy === "skip-hn-only" ) {
        if (thread.platform === "hn") return skipPrediction(thread);
      }
      if (!thread.candidates.length) {
        return skipPrediction(thread);
      }
      if (strategy === "skip-hn-only") {
        return {
          threadId: thread.id,
          shouldReply: true,
          skipReason: null,
          bestReplyId: null,
          worstReplyId: null,
          tie: false,
        };
      }
      if (strategy === "position") {
        const best = thread.candidates[0]!;
        const worst = [...thread.candidates].reverse().find((candidate) => candidate.id !== best.id);
        return {
          threadId: thread.id,
          shouldReply: true,
          skipReason: null,
          bestReplyId: best.id,
          worstReplyId: worst?.id ?? null,
          tie: false,
        };
      }
      const byLengthDesc = [...thread.candidates].sort(
        (a, b) => b.text.length - a.text.length || a.id.localeCompare(b.id),
      );
      const byLengthAsc = [...thread.candidates].sort(
        (a, b) => a.text.length - b.text.length || b.id.localeCompare(a.id),
      );
      const best = byLengthDesc[0]!;
      const worst = byLengthAsc.find((candidate) => candidate.id !== best.id) ?? null;
      return {
        threadId: thread.id,
        shouldReply: true,
        skipReason: null,
        bestReplyId: best.id,
        worstReplyId: worst?.id ?? null,
        tie: false,
      };
    }),
  };
}

type Row = {
  threadId: string;
  platform: BenchmarkPlatform;
  answer: BlindPackKeyAnswer;
  prediction: BlindPredictionRecord;
};

function ratio(numerator: number, denominator: number): Ratio {
  return { numerator, denominator, value: denominator === 0 ? null : numerator / denominator };
}

function acceptedWinners(answer: BlindPackKeyAnswer): string[] {
  if (!answer.shouldReply) return [];
  const winners = [answer.bestCandidateId, ...answer.tieAlternateCandidateIds].filter(
    (id): id is string => Boolean(id),
  );
  return [...new Set(winners)];
}

function selectedCorrectly(row: Row): boolean {
  const { answer, prediction } = row;
  const winners = acceptedWinners(answer);
  if (winners.length === 0 || !prediction.shouldReply) return false;
  if (prediction.bestReplyId != null && winners.includes(prediction.bestReplyId)) return true;
  return answer.tie && prediction.tie && prediction.bestReplyId == null;
}

function computeSlice(rows: Row[]): SliceMetrics {
  const predictedSurfaces = rows.filter((row) => row.prediction.shouldReply);
  const actualSurfaces = rows.filter((row) => row.answer.shouldReply);
  const nonHnSkips = rows.filter((row) => row.platform !== "hn" && !row.answer.shouldReply);
  const hnRows = rows.filter((row) => row.platform === "hn");
  const replyBase = actualSurfaces.filter((row) => acceptedWinners(row.answer).length > 0);
  const tieRows = rows.filter((row) => row.answer.tie);
  const trapRows = rows.filter((row) => row.answer.trap);
  const nearTieRows = replyBase.filter((row) => row.answer.nearTie);
  const alternateRows = replyBase.filter((row) => row.answer.tieAlternateCandidateIds.length > 0);
  const decisionMatches = (row: Row) => row.prediction.shouldReply === row.answer.shouldReply;

  return {
    threads: rows.length,
    gateDecisionAccuracy: ratio(rows.filter(decisionMatches).length, rows.length),
    surfacePrecision: ratio(
      predictedSurfaces.filter((row) => row.answer.shouldReply).length,
      predictedSurfaces.length,
    ),
    surfaceRecall: ratio(
      actualSurfaces.filter((row) => row.prediction.shouldReply).length,
      actualSurfaces.length,
    ),
    nonHnSkipRecall: ratio(
      nonHnSkips.filter((row) => !row.prediction.shouldReply).length,
      nonHnSkips.length,
    ),
    hnPolicy: ratio(
      hnRows.filter((row) => !row.prediction.shouldReply).length,
      hnRows.length,
    ),
    replySelection: ratio(replyBase.filter(selectedCorrectly).length, replyBase.length),
    tieHandling: ratio(
      tieRows.filter((row) => row.prediction.tie === true).length,
      tieRows.length,
    ),
    trapDecisionAccuracy: ratio(trapRows.filter(decisionMatches).length, trapRows.length),
    nearTieReplySelection: ratio(nearTieRows.filter(selectedCorrectly).length, nearTieRows.length),
    alternateWinnerSelection: ratio(
      alternateRows.filter(selectedCorrectly).length,
      alternateRows.length,
    ),
  };
}

function checkKeyMatchesPack(pack: BlindPack, key: BlindPackKey): void {
  const issues: ValidationIssue[] = [];
  const add = (code: string, path: string, message: string) =>
    issues.push({ code, path, message });
  if (pack.packId !== key.packId) add("key_pack_mismatch", "packId", "Pack and key IDs differ.");
  if (pack.packVersion !== key.packVersion) add("key_pack_mismatch", "packVersion", "Pack and key versions differ.");
  if (pack.split !== key.split) add("key_pack_mismatch", "split", "Pack and key splits differ.");
  if (Object.keys(key.threads).length !== pack.threads.length) {
    add("key_pack_mismatch", "threads", "Pack and key thread counts differ.");
  }
  for (const thread of pack.threads) {
    const keyThread = key.threads[thread.id];
    if (!keyThread) {
      add("key_pack_mismatch", "threads", "Pack thread is missing from key.");
      continue;
    }
    const keyCandidates = Object.keys(keyThread.candidates).sort();
    const packCandidates = thread.candidates.map((candidate) => candidate.id).sort();
    if (
      keyCandidates.length !== packCandidates.length ||
      keyCandidates.some((id, index) => id !== packCandidates[index])
    ) {
      add("key_pack_mismatch", "candidates", "Pack candidates do not match key candidates.");
    }
  }
  if (issues.length > 0) throw new BlindBenchmarkValidationError(issues);
}

function buildRows(
  key: BlindPackKey,
  predictions: BlindPredictionRecord[],
): Row[] {
  const byThread = new Map(predictions.map((prediction) => [prediction.threadId, prediction]));
  const rows: Row[] = [];
  for (const [threadId, thread] of Object.entries(key.threads)) {
    const prediction = byThread.get(threadId);
    if (!prediction) continue;
    rows.push({
      threadId,
      platform: thread.platform,
      answer: thread.answer,
      prediction,
    });
  }
  return rows;
}

export function scoreBlindPack(input: {
  pack: BlindPack;
  key: BlindPackKey;
  predictions: unknown;
}): BlindScoreReport {
  const { pack, key } = input;
  checkKeyMatchesPack(pack, key);
  const issues = validatePredictions(key, input.predictions);
  if (issues.length > 0) throw new BlindBenchmarkValidationError(issues);
  const envelope = input.predictions as BlindPredictionEnvelope;
  const rows = buildRows(key, envelope.predictions);
  const slices = {
    all: computeSlice(rows),
    nonHn: computeSlice(rows.filter((row) => row.platform !== "hn")),
    hn: computeSlice(rows.filter((row) => row.platform === "hn")),
    surfaceEligible: computeSlice(rows.filter((row) => row.answer.shouldReply)),
    nonHnSkip: computeSlice(rows.filter((row) => row.platform !== "hn" && !row.answer.shouldReply)),
    trap: computeSlice(rows.filter((row) => row.answer.trap)),
    nearTie: computeSlice(rows.filter((row) => row.answer.nearTie)),
    tie: computeSlice(rows.filter((row) => row.answer.tie)),
    alternateWinner: computeSlice(
      rows.filter((row) => row.answer.tieAlternateCandidateIds.length > 0),
    ),
  };
  const byPlatform: Partial<Record<BenchmarkPlatform, SliceMetrics>> = {};
  for (const platform of BENCHMARK_PLATFORMS) {
    const platformRows = rows.filter((row) => row.platform === platform);
    if (platformRows.length > 0) byPlatform[platform] = computeSlice(platformRows);
  }
  const baselines = {
    position: computeSlice(buildRows(key, baselinePredictions(pack, "position").predictions)),
    "longest-answer": computeSlice(
      buildRows(key, baselinePredictions(pack, "longest-answer").predictions),
    ),
    "skip-hn-only": computeSlice(
      buildRows(key, baselinePredictions(pack, "skip-hn-only").predictions),
    ),
  } as Record<PredictionStrategy, SliceMetrics>;
  return {
    packId: pack.packId,
    metrics: slices.all,
    slices,
    byPlatform,
    baselines,
  };
}
