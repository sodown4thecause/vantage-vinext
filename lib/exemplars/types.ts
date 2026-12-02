/**
 * Exemplar feedback types (issue #89). An exemplar is a human-judged example
 * from a real developer conversation: a preferred reply or an explicit
 * no-reply call, with provenance, consent and policy version. Popularity
 * (upvotes/score) is never a quality label and has no field here.
 */

import { isSkipReason, type SkipReason } from "../gate/abstention-gate";

export const EXEMPLAR_JUDGMENTS = ["preferred", "no_reply"] as const;
export type ExemplarJudgment = (typeof EXEMPLAR_JUDGMENTS)[number];

export const EXEMPLAR_STATUSES = ["saved", "excluded"] as const;
export type ExemplarStatus = (typeof EXEMPLAR_STATUSES)[number];

/**
 * Train/holdout side — pinned split contract (issue #89).
 *
 * `splitForThread(community, threadId)` (lib/exemplars/store.ts) is a pure
 * function: FNV-1a over `community + "\0" + threadId`; holdout iff
 * `hash % 4 === 0` (~25% of threads), train otherwise. Time is never an
 * input, so every comment of one thread lands on the same side regardless
 * of postedAt or capture order — zero leakage by thread, time or community.
 * The same (community, threadId) pair always yields the same side; a thread
 * id reused in another community is a different holdout universe. Changing
 * the hash or modulus re-splits history: downstream #90 / eval suites must
 * reuse splitForThread as-is, never reimplement or reseed it.
 */
export type ExemplarSplit = "train" | "holdout";

/**
 * Slice 2: the stage an exemplar trains — the abstention-gate decision or the
 * reply-brief contrast. Derived from the founder's feedback kind via
 * routeFounderFeedback; the store drops any caller-invented value.
 */
export type ExemplarTargetStage = "gate" | "brief";

/**
 * Slice 2 capture loop: founder feedback routes the example. The skip enum
 * is the SAME vocabulary the gate emits (1:1), so one tap becomes a gate
 * training example with zero labeling pipeline. Unexplained deletions and
 * edits without a reason stay unlabeled (null) and are never saved.
 */
export type FounderFeedback =
  | { kind: "skip"; skipReason: SkipReason }
  | { kind: "edit"; diff: string; reason?: string | null }
  | { kind: "delete"; reason?: string | null };

export function routeFounderFeedback(
  feedback: FounderFeedback,
): ExemplarTargetStage | null {
  // Untrusted payloads: null/undefined/non-object input stays unlabeled.
  if (feedback == null || typeof feedback !== "object") return null;
  if (feedback.kind === "skip") {
    // Runtime guard: untrusted callers cannot inject out-of-enum reasons.
    return isSkipReason(feedback.skipReason) ? "gate" : null;
  }
  if (feedback.kind === "edit") {
    const hasDiff = typeof feedback.diff === "string" && feedback.diff.trim().length > 0;
    const hasReason =
      typeof feedback.reason === "string" && feedback.reason.trim().length > 0;
    return hasDiff && hasReason ? "brief" : null;
  }
  // Deletions never train, explained or not.
  return null;
}

export type ExemplarSource = {
  community: string;
  threadId: string;
  /** As submitted; the view stores the canonical form (http(s) only). */
  permalink: string;
  /** Original post date, ISO 8601 — never replaced by capture time. */
  postedAt: string;
};

export type ExemplarConsent = {
  /** Must be explicitly true; storing without consent is invalid. */
  consentToStore: true;
  /** Separate opt-in: only true admits the exemplar to learning. */
  useForLearning: boolean;
};

export type ApprovedDraftDiff = {
  draftId: string;
  diff: string;
};

type SaveExemplarFields = {
  source: ExemplarSource;
  /** The human reason this example is useful (or why no reply was right). */
  why: string;
  tags: string[];
  consent: ExemplarConsent;
  policyVersion: string;
  /** The weaker option the preferred one was compared against. */
  weakerExcerpt?: string | null;
  approvedDraftDiff?: ApprovedDraftDiff | null;
  /** Slice 2: the closed-enum skip reason, shared 1:1 with the gate. */
  skipReason?: SkipReason;
  /** Which stage this exemplar trains: the abstention gate or the brief. */
  targetStage?: ExemplarTargetStage;
};

/**
 * A no-reply judgment stores no excerpt: the discriminated union makes
 * `excerpt: ""` the only value TypeScript accepts for judgment "no_reply".
 * The API boundary (app/api/workspace/exemplars/route.ts) enforces the same
 * rule with a 400, so untrusted callers cannot bypass the type.
 */
export type SaveExemplarInput =
  | (SaveExemplarFields & {
      judgment: "preferred";
      /** Short permitted excerpt. */
      excerpt: string;
    })
  | (SaveExemplarFields & { judgment: "no_reply"; excerpt: "" });

export type ExemplarView = {
  id: string;
  source: ExemplarSource;
  excerpt: string;
  judgment: ExemplarJudgment;
  why: string;
  tags: string[];
  consent: ExemplarConsent;
  policyVersion: string;
  weakerExcerpt: string | null;
  approvedDraftDiff: ApprovedDraftDiff | null;
  /** Slice 2 vocabulary: present on gate exemplars saved from a one-tap skip. */
  skipReason?: SkipReason;
  targetStage?: ExemplarTargetStage;
  status: ExemplarStatus;
  split: ExemplarSplit;
  createdAt: string;
};

/** Counts only — never excerpt/why/permalink text (issue #89 policy). */
export type ExemplarMetrics = {
  total: number;
  saved: number;
  excluded: number;
  eligible: number;
  byJudgment: Record<ExemplarJudgment, number>;
  bySplit: Record<ExemplarSplit, number>;
  byCommunity: Record<string, number>;
  /** postedAt month buckets ("2026-05"), so time never identifies a thread. */
  byMonth: Record<string, number>;
};

/** Params that never identify a comment; identity params (HN `id`) survive. */
const TRACKING_PARAMS = new Set(["fbclid", "gclid", "ref"]);

/** Alternate hosts for the same community; canonical form dedupes across them. */
const HOST_ALIASES = new Map([
  ["mobile.twitter.com", "x.com"],
  ["m.twitter.com", "x.com"],
  ["old.reddit.com", "reddit.com"],
  ["i.reddit.com", "reddit.com"],
  ["np.reddit.com", "reddit.com"],
]);

/**
 * The one canonical permalink form — pinned contract (issue #89). Lives in
 * this dependency-free module so downstream #90 / eval suites can import it
 * without the store backend; they must reuse this exact function, never a
 * second copy, because dedup keys on its output.
 *
 * - http(s) only: any other scheme (javascript:, data:, ftp:, mailto:, ...)
 *   throws TypeError — a permalink is a fetchable public web address.
 * - No embedded credentials: a username or password in the URL throws
 *   TypeError — a public permalink never carries secrets.
 * - Host lowercased (URL parser); aliases collapse: mobile/m.twitter.com →
 *   x.com, old/i/np.reddit.com → reddit.com.
 * - Fragment dropped; tracking params (utm_*, fbclid, gclid, ref) dropped;
 *   identity params (e.g. HN `id`) survive; remaining params sorted.
 * - Trailing slash stripped from the pathname BEFORE query reattachment, so
 *   "/thread/?id=5" and "/thread?id=5" canonicalize identically; root "/" kept.
 */
export function canonicalizePermalink(raw: string): string {
  const url = new URL(raw);
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new TypeError(`permalink must be an http(s) URL, got ${url.protocol}`);
  }
  if (url.username || url.password) {
    throw new TypeError("permalink must not embed username/password credentials");
  }
  url.hostname = HOST_ALIASES.get(url.hostname) ?? url.hostname;
  url.hash = "";
  for (const key of [...url.searchParams.keys()]) {
    if (key.startsWith("utm_") || TRACKING_PARAMS.has(key)) {
      url.searchParams.delete(key);
    }
  }
  url.searchParams.sort();
  // Strip the slash on the pathname itself: with surviving query params the
  // serialized URL ends in the query string, never in "/".
  if (url.pathname !== "/" && url.pathname.endsWith("/")) {
    url.pathname = url.pathname.slice(0, -1);
  }
  return url.toString();
}
