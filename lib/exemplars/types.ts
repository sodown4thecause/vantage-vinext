/**
 * Exemplar feedback types (issue #89). An exemplar is a human-judged example
 * from a real developer conversation: a preferred reply or an explicit
 * no-reply call, with provenance, consent and policy version. Popularity
 * (upvotes/score) is never a quality label and has no field here.
 */

export const EXEMPLAR_JUDGMENTS = ["preferred", "no_reply"] as const;
export type ExemplarJudgment = (typeof EXEMPLAR_JUDGMENTS)[number];

export const EXEMPLAR_STATUSES = ["saved", "excluded"] as const;
export type ExemplarStatus = (typeof EXEMPLAR_STATUSES)[number];

/** Holdout side is fixed per community+thread; see splitForThread. */
export type ExemplarSplit = "train" | "holdout";

export type ExemplarSource = {
  community: string;
  threadId: string;
  /** As submitted; the view stores the canonical form. */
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

export type SaveExemplarInput = {
  source: ExemplarSource;
  /** Short permitted excerpt; empty for a no-reply judgment. */
  excerpt: string;
  judgment: ExemplarJudgment;
  /** The human reason this example is useful (or why no reply was right). */
  why: string;
  tags: string[];
  consent: ExemplarConsent;
  policyVersion: string;
  /** The weaker option the preferred one was compared against. */
  weakerExcerpt?: string | null;
  approvedDraftDiff?: ApprovedDraftDiff | null;
};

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
