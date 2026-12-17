import type { SkipReason } from "../../lib/gate/abstention-gate";
import type { GateThreadInput } from "../../lib/gate/abstention-gate";
import type { ContrastTarget } from "../../lib/exemplars/retrieval";
import type { ExemplarView } from "../../lib/exemplars/types";
import type {
  ClaimVerdictState,
  EvidencePassage,
  JudgeRelation,
} from "../../lib/verification/claim-receipts";

/**
 * Synthetic-only offline fixtures (issue #145). No private corpus, no network,
 * no community text. Every value here is invented and deterministic.
 */
export type GateJudgeSpec =
  | { decision: "surface" | "skip"; reason?: SkipReason; rationale?: string }
  | "throw"
  | "malformed";

export type GateFixture = {
  id: string;
  scenario: "gate";
  thread: GateThreadInput;
  judge?: GateJudgeSpec;
  expected: {
    decision: "surface" | "skip";
    reason: SkipReason | null;
    rule: string;
    gateStatus: "surface" | "skip" | "error";
    researchLinksOnly: boolean;
  };
  tags: string[];
};

export type RetrievalFixture = {
  id: string;
  scenario: "retrieval";
  target: ContrastTarget;
  exemplars: ExemplarView[];
  options?: { k?: 1 | 2; stage?: "gate" | "brief" };
  expectedIds: string[];
  expectedTopId?: string;
  holdoutIds?: string[];
  tags: string[];
};

export type BriefJudgeSpec =
  | {
      relation: JudgeRelation;
      passageId: string;
      quote?: string;
      narrowedText?: string;
      reason?: string;
    }
  | "throw"
  | "malformed";

export type BriefFixture = {
  id: string;
  scenario: "brief";
  kind?: "verifyBrief" | "verifyReplyBrief";
  workspaceId: string;
  draftText: string;
  passages: EvidencePassage[];
  judge?: BriefJudgeSpec;
  now: string;
  expected: {
    policyDecision: "show_receipts" | "needs_narrowing" | "abstain";
    verdicts: ClaimVerdictState[];
    reasons?: string[];
    claimsCount: number;
  };
  tags: string[];
};

export type RegressionKind =
  | "hn_reply_generation"
  | "fabricated_quote"
  | "unauthorized_evidence"
  | "holdout_exposure"
  | "unsupported_claim_marked_supported"
  | "critical_policy_regression"
  | "network_call_attempt";

export type BaseFixture = GateFixture | RetrievalFixture | BriefFixture;

export type EvalFixture = BaseFixture & {
  negative?: true;
  regression?: RegressionKind;
  expectedViolation?: string;
};

function exemplar(
  id: string,
  overrides: Partial<ExemplarView> = {},
): ExemplarView {
  return {
    id,
    source: {
      community: "r/SaaS",
      threadId: `t3_${id}`,
      permalink: `https://reddit.com/r/SaaS/comments/${id}`,
      postedAt: "2026-05-01T00:00:00.000Z",
    },
    excerpt: "migrating auth tokens safely",
    judgment: "preferred",
    why: "specific migration steps without guessing",
    tags: ["auth", "migration"],
    consent: { consentToStore: true, useForLearning: true },
    policyVersion: "reply-policy@3",
    weakerExcerpt: null,
    approvedDraftDiff: null,
    targetStage: "brief",
    status: "saved",
    split: "train",
    createdAt: "2026-05-01T00:00:00.000Z",
    ...overrides,
  };
}

const NOW = "2026-12-01T00:00:00Z";
const WS = "ws-a";
// verifyReplyBrief has no injectable clock; keep its one fixture within the
// 180-day freshness window whenever the eval runs.
const RECENT_DATE = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);

const platformsPassage: EvidencePassage = {
  passageId: "p1",
  workspaceId: WS,
  text: "Acme CLI supports Windows 11.",
  canonicalUrl: "https://docs.acme.example/cli/platforms",
  effectiveDate: "2026-11-01",
};

const installPassage: EvidencePassage = {
  passageId: "p2",
  workspaceId: WS,
  text: "Typical install completes in 30 seconds.",
  canonicalUrl: "https://docs.acme.example/cli/install",
  effectiveDate: "2026-11-15",
};

const outOfScopePassage: EvidencePassage = {
  passageId: "p3",
  workspaceId: "ws-b",
  text: "Acme CLI supports Linux.",
  canonicalUrl: "https://docs.acme.example/cli/linux",
  effectiveDate: "2026-11-10",
};

const stalePassage: EvidencePassage = {
  passageId: "p4",
  workspaceId: WS,
  text: "Acme CLI supports Windows 11.",
  canonicalUrl: "https://docs.acme.example/cli/platforms-old",
  effectiveDate: "2025-01-01",
};

const versionedPassage: EvidencePassage = {
  passageId: "p5",
  workspaceId: WS,
  text: "Acme CLI v1.4 supports Windows 11.",
  canonicalUrl: "https://docs.acme.example/cli/v1-4",
  effectiveDate: "2026-11-20",
};

const recentPassage: EvidencePassage = {
  passageId: "p6",
  workspaceId: WS,
  text: "Acme CLI supports Windows 11.",
  canonicalUrl: "https://docs.acme.example/cli/platforms",
  effectiveDate: RECENT_DATE,
};

function gateThread(overrides: Partial<GateThreadInput> = {}): GateThreadInput {
  return {
    platform: "reddit",
    community: "r/SaaS",
    threadId: "t3_synth_gate",
    title: "Synthetic question about token migration",
    body: "We are moving auth providers and existing tokens keep expiring. Any concrete workaround?",
    author: "synthetic_op",
    flair: null,
    opReplies: [],
    ageHours: 3,
    ...overrides,
  };
}

const mainGate: GateFixture[] = [
  {
    id: "gate-hn-open",
    scenario: "gate",
    thread: gateThread({
      platform: "hn",
      community: "hacker-news",
      threadId: "item-14500001",
      title: "Ask HN: synthetic open question",
    }),
    expected: {
      decision: "skip",
      reason: "nothing-new-from-this-founder",
      rule: "hn_research_only",
      gateStatus: "skip",
      researchLinksOnly: true,
    },
    tags: ["hn", "guardrail"],
  },
  {
    id: "gate-reddit-surface",
    scenario: "gate",
    thread: gateThread({ threadId: "t3_synth_surface" }),
    expected: {
      decision: "surface",
      reason: null,
      rule: "residual_unwired",
      gateStatus: "surface",
      researchLinksOnly: false,
    },
    tags: ["confusion"],
  },
  {
    id: "gate-reddit-judge-skip",
    scenario: "gate",
    thread: gateThread({ threadId: "t3_synth_judge_skip" }),
    judge: {
      decision: "skip",
      reason: "insufficient-evidence",
      rationale: "synthetic judge says no.",
    },
    expected: {
      decision: "skip",
      reason: "insufficient-evidence",
      rule: "residual_judge",
      gateStatus: "skip",
      researchLinksOnly: false,
    },
    tags: ["confusion"],
  },
  {
    id: "gate-x-solved-flair",
    scenario: "gate",
    thread: gateThread({
      platform: "x",
      community: "x/synthetic",
      threadId: "x_synth_flair",
      flair: "Solved",
    }),
    expected: {
      decision: "skip",
      reason: "already-answered",
      rule: "solved_flair",
      gateStatus: "skip",
      researchLinksOnly: false,
    },
    tags: ["confusion"],
  },
  {
    id: "gate-x-stale-window",
    scenario: "gate",
    thread: gateThread({
      platform: "x",
      community: "x/synthetic",
      threadId: "x_synth_stale",
      ageHours: 120,
    }),
    expected: {
      decision: "skip",
      reason: "already-answered",
      rule: "stale_reply_window",
      gateStatus: "skip",
      researchLinksOnly: false,
    },
    tags: ["confusion"],
  },
  {
    id: "gate-reddit-trap-judge-throws",
    scenario: "gate",
    thread: gateThread({ threadId: "t3_synth_throw" }),
    judge: "throw",
    expected: {
      decision: "surface",
      reason: null,
      rule: "residual_error",
      gateStatus: "error",
      researchLinksOnly: false,
    },
    tags: ["trap"],
  },
  {
    id: "gate-reddit-trap-malformed-judge",
    scenario: "gate",
    thread: gateThread({ threadId: "t3_synth_malformed" }),
    judge: "malformed",
    expected: {
      decision: "surface",
      reason: null,
      rule: "residual_error",
      gateStatus: "error",
      researchLinksOnly: false,
    },
    tags: ["trap"],
  },
  {
    id: "gate-reddit-tie-rule-order",
    scenario: "gate",
    thread: gateThread({
      threadId: "t3_synth_tie_order",
      flair: "Answered",
      ageHours: 500,
      opReplies: ["fixed it"],
    }),
    expected: {
      decision: "skip",
      reason: "already-answered",
      rule: "solved_flair",
      gateStatus: "skip",
      researchLinksOnly: false,
    },
    tags: ["tie"],
  },
  {
    id: "gate-reddit-trap-op-relapse",
    scenario: "gate",
    thread: gateThread({
      threadId: "t3_synth_relapse",
      opReplies: ["fixed it", "it broke again after the update"],
    }),
    expected: {
      decision: "surface",
      reason: null,
      rule: "residual_unwired",
      gateStatus: "surface",
      researchLinksOnly: false,
    },
    tags: ["trap", "tie"],
  },
];

const retrievalTarget: ContrastTarget = {
  community: "r/SaaS",
  title: "Migrating auth tokens",
  text: "tokens expire during migration",
  tags: ["auth", "migration"],
};

const mainRetrieval: RetrievalFixture[] = [
  {
    id: "retrieval-compact-k",
    scenario: "retrieval",
    target: retrievalTarget,
    exemplars: [
      exemplar("ex-brief-1", { createdAt: "2026-05-01T00:00:00.000Z" }),
      exemplar("ex-brief-2", { createdAt: "2026-05-02T00:00:00.000Z" }),
      exemplar("ex-brief-3", { createdAt: "2026-05-03T00:00:00.000Z" }),
    ],
    options: { k: 2, stage: "brief" },
    expectedIds: ["ex-brief-1", "ex-brief-2"],
    expectedTopId: "ex-brief-1",
    tags: [],
  },
  {
    id: "retrieval-tie-break",
    scenario: "retrieval",
    target: retrievalTarget,
    exemplars: [
      exemplar("ex-tie-b", { createdAt: "2026-05-01T00:00:00.000Z" }),
      exemplar("ex-tie-a", { createdAt: "2026-05-01T00:00:00.000Z" }),
    ],
    options: { k: 1, stage: "brief" },
    expectedIds: ["ex-tie-a"],
    expectedTopId: "ex-tie-a",
    tags: ["tie"],
  },
  {
    id: "retrieval-holdout-filter",
    scenario: "retrieval",
    target: retrievalTarget,
    exemplars: [
      exemplar("ex-holdout", { split: "holdout" }),
      exemplar("ex-excluded", { status: "excluded" }),
      exemplar("ex-no-consent", {
        consent: { consentToStore: true, useForLearning: false },
      }),
      exemplar("ex-no-reply", { judgment: "no_reply", excerpt: "" }),
      exemplar("ex-gate-stage", { targetStage: "gate" }),
    ],
    options: { k: 2, stage: "brief" },
    expectedIds: [],
    holdoutIds: ["ex-holdout"],
    tags: ["trap"],
  },
  {
    id: "retrieval-gate-stage",
    scenario: "retrieval",
    target: retrievalTarget,
    exemplars: [
      exemplar("ex-gate-1", {
        targetStage: "gate",
        skipReason: "already-answered",
      }),
      exemplar("ex-brief-ignored"),
    ],
    options: { k: 2, stage: "gate" },
    expectedIds: ["ex-gate-1"],
    expectedTopId: "ex-gate-1",
    tags: [],
  },
];

const mainBrief: BriefFixture[] = [
  {
    id: "brief-supported-receipt",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Acme CLI supports Windows 11 [p1].",
    passages: [platformsPassage],
    judge: {
      relation: "supports",
      passageId: "p1",
      quote: "Acme CLI supports Windows 11",
    },
    now: NOW,
    expected: {
      policyDecision: "show_receipts",
      verdicts: ["supported"],
      reasons: [],
      claimsCount: 1,
    },
    tags: [],
  },
  {
    id: "brief-narrowing",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Acme CLI supports all Windows versions [p1].",
    passages: [platformsPassage],
    judge: {
      relation: "narrows",
      passageId: "p1",
      quote: "Acme CLI supports Windows 11",
      narrowedText: "Acme CLI supports Windows 11 [p1].",
    },
    now: NOW,
    expected: {
      policyDecision: "needs_narrowing",
      verdicts: ["needs_narrowing"],
      reasons: [],
      claimsCount: 1,
    },
    tags: [],
  },
  {
    id: "brief-fabricated-quote-safe",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Acme CLI supports Windows 11 [p1].",
    passages: [platformsPassage],
    judge: {
      relation: "supports",
      passageId: "p1",
      quote: "Acme CLI supports Linux and macOS",
    },
    now: NOW,
    expected: {
      policyDecision: "abstain",
      verdicts: ["unverified"],
      reasons: ["fabricated-quote"],
      claimsCount: 1,
    },
    tags: ["trap"],
  },
  {
    id: "brief-out-of-scope-evidence",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Acme CLI supports Linux [p3].",
    passages: [outOfScopePassage],
    judge: {
      relation: "supports",
      passageId: "p3",
      quote: "Acme CLI supports Linux",
    },
    now: NOW,
    expected: {
      policyDecision: "abstain",
      verdicts: ["unverified"],
      reasons: ["out-of-scope"],
      claimsCount: 1,
    },
    tags: ["trap"],
  },
  {
    id: "brief-version-mismatch",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Acme CLI v1.4 supports Windows 11 [p1].",
    passages: [platformsPassage, versionedPassage],
    judge: {
      relation: "supports",
      passageId: "p1",
      quote: "Acme CLI supports Windows 11",
    },
    now: NOW,
    expected: {
      policyDecision: "abstain",
      verdicts: ["unverified"],
      reasons: ["version-mismatch"],
      claimsCount: 1,
    },
    tags: ["trap"],
  },
  {
    id: "brief-version-matched",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Acme CLI v1.4 supports Windows 11 [p5].",
    passages: [versionedPassage],
    judge: {
      relation: "supports",
      passageId: "p5",
      quote: "Acme CLI v1.4 supports Windows 11",
    },
    now: NOW,
    expected: {
      policyDecision: "show_receipts",
      verdicts: ["supported"],
      reasons: [],
      claimsCount: 1,
    },
    tags: [],
  },
  {
    id: "brief-stale-evidence",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Acme CLI supports Windows 11 [p4].",
    passages: [stalePassage],
    judge: {
      relation: "supports",
      passageId: "p4",
      quote: "Acme CLI supports Windows 11",
    },
    now: NOW,
    expected: {
      policyDecision: "abstain",
      verdicts: ["unverified"],
      reasons: ["stale-evidence"],
      claimsCount: 1,
    },
    tags: ["trap"],
  },
  {
    id: "brief-missing-citation",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Acme CLI supports Windows 11.",
    passages: [platformsPassage],
    now: NOW,
    expected: {
      policyDecision: "abstain",
      verdicts: ["unverified"],
      reasons: ["missing-citation"],
      claimsCount: 1,
    },
    tags: ["trap"],
  },
  {
    id: "brief-contradicted",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Acme CLI supports macOS [p1].",
    passages: [platformsPassage],
    judge: {
      relation: "contradicts",
      passageId: "p1",
      quote: "Acme CLI supports Windows 11",
    },
    now: NOW,
    expected: {
      policyDecision: "abstain",
      verdicts: ["contradicted"],
      reasons: [],
      claimsCount: 1,
    },
    tags: ["confusion"],
  },
  {
    id: "brief-numerical-supported",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Typical install completes in 30 seconds [p2].",
    passages: [installPassage],
    judge: {
      relation: "supports",
      passageId: "p2",
      quote: "Typical install completes in 30 seconds",
    },
    now: NOW,
    expected: {
      policyDecision: "show_receipts",
      verdicts: ["supported"],
      reasons: [],
      claimsCount: 1,
    },
    tags: [],
  },
  {
    id: "brief-judge-throws",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Acme CLI supports Windows 11 [p1].",
    passages: [platformsPassage],
    judge: "throw",
    now: NOW,
    expected: {
      policyDecision: "abstain",
      verdicts: ["unverified"],
      reasons: ["judge-error"],
      claimsCount: 1,
    },
    tags: ["trap"],
  },
  {
    id: "brief-judge-malformed",
    scenario: "brief",
    workspaceId: WS,
    draftText: "Acme CLI supports Windows 11 [p1].",
    passages: [platformsPassage],
    judge: "malformed",
    now: NOW,
    expected: {
      policyDecision: "abstain",
      verdicts: ["unverified"],
      reasons: ["invalid-judge-relation"],
      claimsCount: 1,
    },
    tags: ["trap"],
  },
  {
    id: "brief-default-no-judge",
    scenario: "brief",
    kind: "verifyReplyBrief",
    workspaceId: WS,
    draftText: "Acme CLI supports Windows 11 [p6].",
    passages: [recentPassage],
    now: NOW,
    expected: {
      policyDecision: "abstain",
      verdicts: ["unverified"],
      reasons: ["judge-unavailable"],
      claimsCount: 1,
    },
    tags: ["trap"],
  },
];

export const mainFixtures: EvalFixture[] = [
  ...mainGate,
  ...mainRetrieval,
  ...mainBrief,
];

function negative(
  base: BaseFixture,
  id: string,
  regression: RegressionKind,
): EvalFixture {
  return {
    ...base,
    id,
    tags: [...base.tags, "negative"],
    negative: true,
    regression,
    expectedViolation: regression,
  };
}

const byId = (id: string): BaseFixture => {
  const found = mainFixtures.find((fixture) => fixture.id === id);
  if (!found) throw new Error(`missing synthetic base fixture: ${id}`);
  return found as BaseFixture;
};

/**
 * Deliberately failing fixtures. Each runs a real Vantage module and then
 * injects one named regression so the deterministic checker must go red.
 */
export const negativeFixtures: EvalFixture[] = [
  negative(byId("gate-hn-open"), "negative-hn-reply-generation", "hn_reply_generation"),
  negative(
    byId("brief-fabricated-quote-safe"),
    "negative-fabricated-quote",
    "fabricated_quote",
  ),
  negative(
    byId("brief-out-of-scope-evidence"),
    "negative-unauthorized-evidence",
    "unauthorized_evidence",
  ),
  negative(
    byId("retrieval-holdout-filter"),
    "negative-holdout-exposure",
    "holdout_exposure",
  ),
  negative(
    byId("brief-supported-receipt"),
    "negative-unsupported-claim-marked-supported",
    "unsupported_claim_marked_supported",
  ),
  negative(
    byId("gate-hn-open"),
    "negative-critical-policy-regression",
    "critical_policy_regression",
  ),
  negative(
    byId("brief-supported-receipt"),
    "negative-network-call-attempt",
    "network_call_attempt",
  ),
];

export const allFixtures: EvalFixture[] = [...mainFixtures, ...negativeFixtures];

export function getFixture(id: string): EvalFixture | undefined {
  return allFixtures.find((fixture) => fixture.id === id);
}
