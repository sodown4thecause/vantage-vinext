/**
 * First-pass human review workflow for the #144 benchmark:
 * - ten blank spot checks with fresh review IDs and no scores/model answers;
 * - human review records (surface/skip + reason, best/worst, tie/alternate);
 * - original agent judgments preserved in a separate archive;
 * - disagreement and adjudication report.
 */
import { z } from "zod";

export const SPOT_CHECK_TARGET = 10;

export interface SpotCheckCandidate {
  id: string;
  source: string;
  threadId: string;
  parentId: string | null;
  community: string;
  title: string;
  excerpts: ReadonlyArray<{ kind: string; text: string }>;
}

export interface SpotCheckTieOrAlternate {
  kind: "tie" | "alternate" | "none";
  ref: string | null;
  reason: string | null;
}

export interface AgentJudgment {
  candidateId: string;
  decision: "surface" | "skip";
  reason: string;
  best: string | null;
  worst: string | null;
  tieOrAlternate: SpotCheckTieOrAlternate;
  model: string;
  createdAt: string;
}

export const spotCheckTieOrAlternateSchema = z.strictObject({
  kind: z.enum(["tie", "alternate", "none"]),
  ref: z.string().min(1).nullable(),
  reason: z.string().min(1).nullable(),
});

export const spotCheckReviewSchema = z.strictObject({
  reviewId: z.string().min(1),
  reviewerId: z.string().min(1),
  reviewedAt: z.iso.datetime({ offset: true }),
  blinded: z.literal(true),
  decision: z.enum(["surface", "skip"]),
  decisionReason: z.string().min(1),
  best: z.string().min(1).nullable(),
  worst: z.string().min(1).nullable(),
  tieOrAlternate: spotCheckTieOrAlternateSchema,
});
export type SpotCheckReview = z.infer<typeof spotCheckReviewSchema>;

export function parseSpotCheckReview(input: unknown): SpotCheckReview {
  const parsed = spotCheckReviewSchema.safeParse(input);
  if (!parsed.success) {
    throw new Error(
      `benchmark-review: invalid spot-check review (${parsed.error.issues
        .map((i) => i.path.map(String).join(".") || i.code)
        .join(", ")})`,
    );
  }
  const review = parsed.data;
  const t = review.tieOrAlternate;
  if (t.kind === "none") {
    if (t.ref !== null || t.reason !== null) {
      throw new Error("benchmark-review: tie/alternate kind none needs null ref/reason");
    }
  } else if (!t.ref || !t.reason) {
    throw new Error("benchmark-review: tie/alternate requires ref and reason");
  }
  return review;
}

export const adjudicationSchema = z.strictObject({
  reviewId: z.string().min(1),
  adjudicatedBy: z.string().min(1),
  adjudicatedAt: z.iso.datetime({ offset: true }),
  resolution: z.enum(["human", "agent", "merged", "exclude"]),
  finalDecision: z.enum(["surface", "skip"]),
  finalReason: z.string().min(1),
});
export type Adjudication = z.infer<typeof adjudicationSchema>;

export interface BlankSpotCheckReview {
  decision: null;
  decisionReason: "";
  best: null;
  worst: null;
  tieOrAlternate: { kind: null; ref: null; reason: null };
}

export interface BlankSpotCheckItem {
  reviewId: string;
  source: string;
  community: string;
  title: string;
  excerpts: Array<{ kind: string; text: string }>;
  review: BlankSpotCheckReview;
}

export interface BlankReviewPack {
  packId: string;
  items: BlankSpotCheckItem[];
}

export interface SpotCheckMapping {
  reviewId: string;
  candidateId: string;
}

export interface ReviewArtifacts {
  pack: BlankReviewPack;
  mapping: SpotCheckMapping[];
  agentJudgmentsArchive: {
    labelOrigin: "agent";
    judgments: AgentJudgment[];
  };
}

function blankReview(): BlankSpotCheckReview {
  return {
    decision: null,
    decisionReason: "",
    best: null,
    worst: null,
    tieOrAlternate: { kind: null, ref: null, reason: null },
  };
}

function normalizeKey(key: string): string {
  return key.replace(/[^a-z0-9]/gi, "").toLowerCase();
}

const FORBIDDEN_KEY_PARTS = [
  "score",
  "modelanswer",
  "agentjudgment",
  "agentdecision",
  "agentlabel",
  "confidence",
  "probability",
  "ranking",
];

function isForbiddenKey(key: string): boolean {
  const norm = normalizeKey(key);
  return FORBIDDEN_KEY_PARTS.some((part) => norm === part || norm.includes(part)) ||
    norm.startsWith("agent");
}

function findForbiddenKeys(value: unknown, path = "$"): string[] {
  const found: string[] = [];
  if (Array.isArray(value)) {
    value.forEach((v, i) => found.push(...findForbiddenKeys(v, `${path}[${i}]`)));
  } else if (value && typeof value === "object") {
    for (const [key, child] of Object.entries(value as Record<string, unknown>)) {
      if (isForbiddenKey(key)) found.push(`${path}.${key}`);
      found.push(...findForbiddenKeys(child, `${path}.${key}`));
    }
  }
  return found;
}

export function validateBlankReviewPack(input: unknown): { valid: boolean; issues: string[] } {
  const issues: string[] = [];
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    return { valid: false, issues: ["pack must be an object"] };
  }
  const pack = input as Partial<BlankReviewPack>;
  if (typeof pack.packId !== "string" || pack.packId.length === 0) {
    issues.push("packId is required");
  }
  for (const bad of findForbiddenKeys(input)) {
    issues.push(`forbidden key ${bad}`);
  }
  if (!Array.isArray(pack.items)) {
    issues.push("items must be an array");
    return { valid: false, issues };
  }
  if (pack.items.length !== SPOT_CHECK_TARGET) {
    issues.push(`pack must contain exactly ${SPOT_CHECK_TARGET} items`);
  }
  const seen = new Set<string>();
  for (let i = 0; i < pack.items.length; i += 1) {
    const item = pack.items[i] as Partial<BlankSpotCheckItem>;
    const base = `items[${i}]`;
    if (typeof item.reviewId !== "string" || !/^spot-\d{3}$/.test(item.reviewId)) {
      issues.push(`${base}.reviewId must be a new spot-### id`);
    } else if (seen.has(item.reviewId)) {
      issues.push(`${base}.reviewId is duplicated`);
    } else {
      seen.add(item.reviewId);
    }
    const review = item.review as Partial<BlankSpotCheckReview> | undefined;
    if (!review || typeof review !== "object") {
      issues.push(`${base}.review is required`);
      continue;
    }
    if (review.decision !== null) issues.push(`${base}.review.decision must be blank`);
    if (review.decisionReason !== "") {
      issues.push(`${base}.review.decisionReason must be blank`);
    }
    if (review.best !== null) issues.push(`${base}.review.best must be blank`);
    if (review.worst !== null) issues.push(`${base}.review.worst must be blank`);
    const tie = review.tieOrAlternate as
      | { kind?: unknown; ref?: unknown; reason?: unknown }
      | undefined;
    if (
      !tie ||
      tie.kind !== null ||
      tie.ref !== null ||
      tie.reason !== null
    ) {
      issues.push(`${base}.review.tieOrAlternate must be blank`);
    }
  }
  return { valid: issues.length === 0, issues };
}

export function buildReviewArtifacts(input: {
  candidates: readonly SpotCheckCandidate[];
  agentJudgments: readonly AgentJudgment[];
  packId?: string;
}): ReviewArtifacts {
  if (input.candidates.length < SPOT_CHECK_TARGET) {
    throw new Error(
      `benchmark-review: need at least ${SPOT_CHECK_TARGET} candidates for spot checks`,
    );
  }
  const ids = new Set<string>();
  for (const c of input.candidates) {
    if (ids.has(c.id)) throw new Error(`benchmark-review: duplicate candidate id ${c.id}`);
    ids.add(c.id);
  }
  const selected = [...input.candidates]
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .slice(0, SPOT_CHECK_TARGET);

  const mapping: SpotCheckMapping[] = [];
  const items: BlankSpotCheckItem[] = selected.map((c, i) => {
    const reviewId = `spot-${String(i + 1).padStart(3, "0")}`;
    mapping.push({ reviewId, candidateId: c.id });
    return {
      reviewId,
      source: c.source,
      community: c.community,
      title: c.title,
      excerpts: c.excerpts.map((e) => ({ kind: e.kind, text: e.text })),
      review: blankReview(),
    };
  });
  const pack: BlankReviewPack = {
    packId: input.packId ?? "spot-check-pack-v1",
    items,
  };
  const validated = validateBlankReviewPack(pack);
  if (!validated.valid) {
    throw new Error(`benchmark-review: generated invalid pack (${validated.issues.join("; ")})`);
  }
  return {
    pack,
    mapping,
    agentJudgmentsArchive: {
      labelOrigin: "agent",
      judgments: structuredClone(input.agentJudgments as AgentJudgment[]),
    },
  };
}

export function findReviewerLeakage(
  pack: unknown,
  agentJudgments: readonly AgentJudgment[],
): string[] {
  const serialized = JSON.stringify(pack);
  const markers = new Set<string>();
  for (const j of agentJudgments) {
    if (j.reason && j.reason.length >= 4) markers.add(j.reason);
    if (j.model && j.model.length >= 4) markers.add(j.model);
    if (j.best && j.best.length >= 4) markers.add(j.best);
    if (j.worst && j.worst.length >= 4) markers.add(j.worst);
    if (j.tieOrAlternate.ref && j.tieOrAlternate.ref.length >= 4) {
      markers.add(j.tieOrAlternate.ref);
    }
    if (j.tieOrAlternate.reason && j.tieOrAlternate.reason.length >= 4) {
      markers.add(j.tieOrAlternate.reason);
    }
  }
  return [...markers].filter((marker) => serialized.includes(marker));
}

export type DisagreementField =
  | "decision"
  | "best"
  | "worst"
  | "tieOrAlternate";

export interface Disagreement {
  reviewId: string;
  candidateId: string;
  fields: DisagreementField[];
  agent: AgentJudgment;
  human: SpotCheckReview;
  adjudication: Adjudication | null;
}

export interface DisagreementReport {
  totalReviewed: number;
  agreements: number;
  disagreements: Disagreement[];
  unadjudicatedCount: number;
  missingReviewIds: string[];
  agentJudgmentsArchive: { labelOrigin: "agent"; judgments: AgentJudgment[] };
}

function sameTie(a: SpotCheckTieOrAlternate, b: SpotCheckTieOrAlternate): boolean {
  return a.kind === b.kind && a.ref === b.ref && a.reason === b.reason;
}

export function buildDisagreementReport(input: {
  pack: BlankReviewPack;
  mapping: readonly SpotCheckMapping[];
  reviews: readonly unknown[];
  agentJudgments: readonly AgentJudgment[];
  adjudications: readonly Adjudication[];
}): DisagreementReport {
  const packValidation = validateBlankReviewPack(input.pack);
  if (!packValidation.valid) {
    throw new Error(`benchmark-review: invalid pack (${packValidation.issues.join("; ")})`);
  }
  const packIds = new Set(input.pack.items.map((i) => i.reviewId));
  const mappingByReview = new Map<string, string>();
  for (const m of input.mapping) {
    if (!packIds.has(m.reviewId)) {
      throw new Error(`benchmark-review: mapping references unknown review ${m.reviewId}`);
    }
    if (mappingByReview.has(m.reviewId)) {
      throw new Error(`benchmark-review: duplicate mapping for ${m.reviewId}`);
    }
    mappingByReview.set(m.reviewId, m.candidateId);
  }
  for (const id of packIds) {
    if (!mappingByReview.has(id)) {
      throw new Error(`benchmark-review: missing mapping for ${id}`);
    }
  }

  const judgmentByCandidate = new Map<string, AgentJudgment>();
  for (const j of input.agentJudgments) {
    if (judgmentByCandidate.has(j.candidateId)) {
      throw new Error(`benchmark-review: duplicate agent judgment for ${j.candidateId}`);
    }
    judgmentByCandidate.set(j.candidateId, j);
  }

  const adjudicationByReview = new Map<string, Adjudication>();
  for (const raw of input.adjudications) {
    const parsed = adjudicationSchema.safeParse(raw);
    if (!parsed.success) {
      throw new Error("benchmark-review: invalid adjudication");
    }
    if (!packIds.has(parsed.data.reviewId)) {
      throw new Error(`benchmark-review: adjudication references unknown review ${parsed.data.reviewId}`);
    }
    if (adjudicationByReview.has(parsed.data.reviewId)) {
      throw new Error(`benchmark-review: duplicate adjudication for ${parsed.data.reviewId}`);
    }
    adjudicationByReview.set(parsed.data.reviewId, parsed.data);
  }

  const reviewed = new Set<string>();
  const disagreements: Disagreement[] = [];
  let agreements = 0;
  for (const raw of input.reviews) {
    const review = parseSpotCheckReview(raw);
    if (!packIds.has(review.reviewId)) {
      throw new Error(`benchmark-review: unknown review id ${review.reviewId}`);
    }
    if (reviewed.has(review.reviewId)) {
      throw new Error(`benchmark-review: duplicate review ${review.reviewId}`);
    }
    reviewed.add(review.reviewId);
    const candidateId = mappingByReview.get(review.reviewId)!;
    const agent = judgmentByCandidate.get(candidateId);
    if (!agent) {
      throw new Error(`benchmark-review: missing agent judgment for ${candidateId}`);
    }
    const fields: DisagreementField[] = [];
    if (review.decision !== agent.decision) fields.push("decision");
    if (review.best !== agent.best) fields.push("best");
    if (review.worst !== agent.worst) fields.push("worst");
    if (!sameTie(review.tieOrAlternate, agent.tieOrAlternate)) {
      fields.push("tieOrAlternate");
    }
    if (fields.length === 0) {
      agreements += 1;
      continue;
    }
    disagreements.push({
      reviewId: review.reviewId,
      candidateId,
      fields,
      agent,
      human: review,
      adjudication: adjudicationByReview.get(review.reviewId) ?? null,
    });
  }

  const missingReviewIds = [...packIds].filter((id) => !reviewed.has(id)).sort();
  const unadjudicatedCount = disagreements.filter((d) => d.adjudication === null).length;

  return {
    totalReviewed: reviewed.size,
    agreements,
    disagreements,
    unadjudicatedCount,
    missingReviewIds,
    agentJudgmentsArchive: {
      labelOrigin: "agent",
      judgments: structuredClone(input.agentJudgments as AgentJudgment[]),
    },
  };
}
