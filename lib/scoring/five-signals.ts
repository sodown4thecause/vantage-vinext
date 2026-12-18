import type { CollectedConversation } from "@/lib/collectors/types";
import type { CostContext } from "@/lib/costs/meter";

/**
 * Five-signal scorer (fit, intent, evidence, momentum, timing) — the pure
 * core of `FiveSignalScorerAgent` (ADR Section 1, issue #7).
 *
 * Deterministic heuristics by default: zero model calls, zero spend, fully
 * testable in plain node. The `cost` CostContext seam (Slice 10) plus the
 * optional `enrich` hook are where a future paid model-based enrichment
 * would attach — always behind the durable approval gate, never silently.
 *
 * Draftability (product-frame.md): a thread where a genuinely helpful,
 * KB-grounded answer can win outranks one where a link could be inserted.
 */

export const SCORER_VERSION = "five-signals/1.0.0";

export type SignalName = "fit" | "intent" | "evidence" | "momentum" | "timing";

/** Injectable scorer seam (deterministic default, optional typed decision scorer). */
export type ConversationScorer = {
  version: string;
  score(
    conversation: CollectedConversation,
    profile: ProductProfile,
  ): FiveSignalScore | Promise<FiveSignalScore>;
};

export type SignalScore = {
  /** 0..1, rounded to 3 decimals for deterministic storage and comparisons. */
  score: number;
  rationale: string;
};

export type FiveSignalScore = {
  signals: Record<SignalName, SignalScore>;
  /** Weighted overall, 0..1. */
  overall: number;
  /** True when the thread looks winnable by an expert-first answer. */
  draftable: boolean;
  scorerVersion: string;
};

/** What the product is and what it helps with; supplied by URL onboarding. */
export type ProductProfile = {
  name?: string;
  /** Problem/domain phrases, e.g. "dev tools", "go-to-market", "seo". */
  keywords: string[];
  competitorNames?: string[];
};

export type ScoreOptions = {
  /** Injectable clock for deterministic tests; epoch ms. */
  now?: number;
  /** Slice 10 cost-attribution seam; carried for future metered enrichment. */
  cost?: CostContext;
};

export const SIGNAL_WEIGHTS: Record<SignalName, number> = {
  fit: 0.25,
  intent: 0.25,
  evidence: 0.15,
  momentum: 0.15,
  timing: 0.2,
};

const INTENT_PATTERNS = [
  /\blooking for\b/i,
  /\brecommend(?:ation|ations)?\b/i,
  /\balternative(?:s)? to\b/i,
  /\bhow do (?:i|you|we)\b/i,
  /\bhow to\b/i,
  /\bbest (?:tool|tools|way|library|service)\b/i,
  /\banyone (?:using|tried|know)\b/i,
  /\bswitching from\b/i,
  /\bwhat do you use\b/i,
  /\bvs\.?\b/i,
  /\?/,
];

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, value));
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000;
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function scoreFit(text: string, profile: ProductProfile): SignalScore {
  const keywords = profile.keywords.filter(k => k.trim().length >= 2);
  if (!keywords.length) {
    return { score: 0.5, rationale: "No profile keywords configured; neutral fit." };
  }
  const haystack = text.toLowerCase();
  const matched = keywords.filter(k => haystack.includes(k.toLowerCase()));
  const competitors = (profile.competitorNames ?? []).filter(c =>
    haystack.includes(c.toLowerCase()),
  );
  // Saturation at ~3 keyword hits; competitor threads are fit evidence too.
  const score = clamp01(matched.length / 3 + (competitors.length ? 0.2 : 0));
  const parts: string[] = [];
  if (matched.length) parts.push(`keywords: ${matched.slice(0, 5).join(", ")}`);
  if (competitors.length) parts.push(`competitors: ${competitors.join(", ")}`);
  return {
    score: round3(score),
    rationale: parts.length
      ? `Matched ${parts.join("; ")}.`
      : "No profile keyword or competitor overlap.",
  };
}

function scoreIntent(text: string): SignalScore {
  const matches = INTENT_PATTERNS.filter(p => p.test(text)).length;
  // One strong buying/question signal is meaningful; three saturates.
  const score = clamp01(matches / 3);
  return {
    score: round3(score),
    rationale: matches
      ? `${matches} question/buying signal${matches === 1 ? "" : "s"} (looking-for, recommendation, how-to, vs, …).`
      : "No question or buying-language signals.",
  };
}

function scoreEvidence(conversation: CollectedConversation): SignalScore {
  const text = conversation.text;
  let score = 0;
  const reasons: string[] = [];
  if (text.length >= 280) {
    score += 0.35;
    reasons.push("substantive body (>=280 chars)");
  } else if (text.length >= 120) {
    score += 0.2;
    reasons.push("some body text");
  }
  if (/\d/.test(text)) {
    score += 0.2;
    reasons.push("concrete numbers");
  }
  if (/```|`[^`]+`|\b(?:npm|pip|pnpm|yarn|git) \w+/.test(text)) {
    score += 0.25;
    reasons.push("code or command specifics");
  }
  if (/https?:\/\//.test(text)) {
    score += 0.2;
    reasons.push("linked evidence");
  }
  return {
    score: round3(clamp01(score)),
    rationale: reasons.length
      ? `Specifics to answer against: ${reasons.join(", ")}.`
      : "Thin text; little for a grounded reply to build on.",
  };
}

function scoreMomentum(conversation: CollectedConversation): SignalScore {
  const m = conversation.metrics;
  if (!m || (m.likes == null && m.reposts == null && m.replies == null)) {
    return { score: 0.3, rationale: "No engagement metrics; neutral-low momentum." };
  }
  // Replies weigh most: an active thread is one a helpful answer can win.
  const activity = (m.replies ?? 0) * 3 + (m.likes ?? 0) + (m.reposts ?? 0) * 2;
  const score = Math.log1p(activity) / Math.log1p(200);
  return {
    score: round3(clamp01(score)),
    rationale: `replies=${m.replies ?? 0}, likes=${m.likes ?? 0}, reposts=${m.reposts ?? 0} (log-scaled).`,
  };
}

function scoreTiming(conversation: CollectedConversation, now: number): SignalScore {
  if (!conversation.postedAt) {
    return { score: 0.4, rationale: "No post timestamp; neutral timing." };
  }
  const posted = Date.parse(conversation.postedAt);
  if (Number.isNaN(posted)) {
    return { score: 0.4, rationale: "Unparseable post timestamp; neutral timing." };
  }
  const ageHours = Math.max(0, (now - posted) / 3_600_000);
  // 24h half-life: fresh threads first, week-old threads still score ~0.1.
  const score = Math.pow(0.5, ageHours / 24);
  return {
    score: round3(score),
    rationale: `Posted ${round3(ageHours)}h ago; 24h half-life decay.`,
  };
}

/** Score one conversation on all five signals. Pure; never performs I/O. */
export function scoreConversation(
  conversation: CollectedConversation,
  profile: ProductProfile,
  options: ScoreOptions = {},
): FiveSignalScore {
  const now = options.now ?? Date.now();
  const text = `${conversation.title}\n${conversation.text}`;
  const signals: Record<SignalName, SignalScore> = {
    fit: scoreFit(text, profile),
    intent: scoreIntent(text),
    evidence: scoreEvidence(conversation),
    momentum: scoreMomentum(conversation),
    timing: scoreTiming(conversation, now),
  };
  const overall = round3(
    (Object.keys(SIGNAL_WEIGHTS) as SignalName[]).reduce(
      (sum, name) => sum + signals[name].score * SIGNAL_WEIGHTS[name],
      0,
    ),
  );
  // Draftability = a genuinely helpful answer can win here: real question,
  // on-profile topic, enough specifics to ground a reply. Momentum/timing
  // affect rank, not draftability.
  const draftable =
    signals.intent.score >= 0.34 && signals.fit.score >= 0.34 && signals.evidence.score >= 0.4;
  return { signals, overall, draftable, scorerVersion: SCORER_VERSION };
}

/**
 * Order ranked conversations for the digest: overall desc, fresher first on
 * ties, URL as the final deterministic tiebreak. Draftable threads win ties
 * on overall too — draftability outranks link-insertion opportunities.
 */
export function compareRanked(
  a: { conversation: CollectedConversation; score: FiveSignalScore },
  b: { conversation: CollectedConversation; score: FiveSignalScore },
): number {
  if (a.score.overall !== b.score.overall) return b.score.overall - a.score.overall;
  if (a.score.draftable !== b.score.draftable) return a.score.draftable ? -1 : 1;
  const at = Date.parse(a.conversation.postedAt ?? "") || 0;
  const bt = Date.parse(b.conversation.postedAt ?? "") || 0;
  if (at !== bt) return bt - at;
  return a.conversation.url.localeCompare(b.conversation.url);
}
