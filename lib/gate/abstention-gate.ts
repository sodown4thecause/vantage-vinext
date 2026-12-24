/**
 * Slice 1 abstention gate (docs/thewayforward.md, PR #118).
 *
 * One binary question per ingested thread: is there a live question or unmet
 * need where this founder can add something specific, supported, and still
 * missing? Deterministic structural rules run FIRST at zero model cost and
 * 100% precision; only the ambiguous residual reaches the pluggable judge.
 *
 * Fail-closed on skipping: without a wired (or with a throwing) judge the
 * gate never hides a thread — lost opportunities censor the founder's own
 * training data. Engagement metrics (likes/views/upvotes/followers) are
 * stripped before any judge call; popularity is never a quality label.
 *
 * Dependency-free pure module: no model/provider calls, no DB, no env.
 */

/** Stored with each founder decision so a policy change is visible later. */
export const ABSTENTION_GATE_VERSION = "abstention-gate/1";

export const SKIP_REASONS = [
  "already-answered",
  "no-concrete-opening",
  "nothing-new-from-this-founder",
  "insufficient-evidence",
] as const;
/** Closed enum shared verbatim (1:1) with the founder skip-feedback UI. */
export type SkipReason = (typeof SKIP_REASONS)[number];

export function isSkipReason(value: unknown): value is SkipReason {
  return (
    typeof value === "string" &&
    (SKIP_REASONS as readonly string[]).includes(value)
  );
}

export type GatePlatform = "hn" | "reddit" | "x";

export type GateThreadInput = {
  platform: GatePlatform;
  community: string;
  threadId: string;
  title?: string;
  body: string;
  author?: string | null;
  flair?: string | null;
  /** OP follow-up replies, used only for resolution confirmation. */
  opReplies?: string[];
  ageHours: number;
  /** Engagement metrics — stripped before any judge call, never a signal. */
  metrics?: Record<string, number>;
  /**
   * Set by ingestion when the thread itself could not be fetched/loaded.
   * Surfaces fail-open with status "error" rather than masquerading as a
   * normal surface or an already-answered skip.
   */
  loadError?: string | null;
};

export type GateMode = "shadow" | "enforce";

/** OctoSift tri-state: never conflate a gate error with a real skip. */
export type GateStatus = "surface" | "skip" | "error";

/** What the residual judge sees: named structural fields only, no metrics. */
export type ResidualJudgeInput = {
  platform: GatePlatform;
  community: string;
  threadId: string;
  title: string;
  body: string;
  author: string | null;
  flair: string | null;
  opReplies: string[];
  ageHours: number;
};

export type JudgeVerdict = {
  decision: "surface" | "skip";
  reason?: SkipReason;
  rationale: string;
};

/** Pluggable binary seam for the ambiguous residual. Never called live here. */
export type ResidualGateJudge = (
  input: ResidualJudgeInput,
) => JudgeVerdict | Promise<JudgeVerdict>;

export type GateConfig = {
  /** Shadow first (default): would-skips still surface, flagged for review. */
  mode?: GateMode;
  /** Permanent exploration slice of would-skips, default 0.10. */
  explorationRate?: number;
  /** Global median reply window; ageHours > window is stale. Default 72. */
  maxAgeHours?: number;
  /** Per-community median reply windows override the global default. */
  communityMaxAgeHours?: Record<string, number>;
  judge?: ResidualGateJudge;
};

export type GateResult = {
  decision: "surface" | "skip";
  reason: SkipReason | null;
  /** Deterministic rule id, `residual_judge`, `residual_error`, or `residual_unwired`. */
  rule: string | null;
  researchLinksOnly: boolean;
  rationale: string;
  mode: GateMode;
  /** Effective outcome: a gate error is never reported as a skip. */
  gateStatus: GateStatus;
  /** Present only when gateStatus === "error"; the fail-open reason. */
  errorReason?: string;
  /** Shadow mode: the raw gate decision before shadow surfacing. */
  shadowDecision?: "surface" | "skip";
  /** Enforce mode: surfaced only via the permanent exploration slice. */
  explorationFlag?: boolean;
  originalGateDecision?: "surface" | "skip";
};

const DEFAULT_MAX_AGE_HOURS = 72;
const DEFAULT_EXPLORATION_RATE = 0.1;

/**
 * FNV-1a over the canonical thread key (community + "\0" + threadId), the
 * same key shape as the pinned exemplar split but an INDEPENDENT hash use:
 * exploration membership must never reseed or depend on splitForThread.
 */
function explorationBucket(community: string, threadId: string): number {
  let hash = 0x811c9dc5;
  const key = `${community}\u0000${threadId}`;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % 100;
}

const SOLVED_FLAIRS = new Set(["solved", "answered", "resolved"]);
const REMOVED_MARKERS = new Set(["[deleted]", "[removed]"]);

/** Affirmative OP resolution confirmations (clause-level, case-insensitive). */
const OP_CONFIRM_PATTERNS: RegExp[] = [
  /\b(?:thanks|thank you|ty)[,.!]?\s+(?:that|this|it) worked\b/i,
  /\b(?:that|this|it) worked\b/i,
  /\bfixed it\b/i,
  /\bworks (?:now|perfectly|great)\b/i,
  /\b(?:problem|issue) (?:is )?solved\b/i,
  /^\s*solved\s*$/i,
];
/** Precision first: any negation in the same clause voids a confirmation. */
const NEGATION =
  /\b(?:not|no|never|still|hasn't|haven't|hadn't|didn't|doesn't|don't|isn't|wasn't|aren't|won't|can't|couldn't|wouldn't)\b/i;
/**
 * Conditional, hypothetical, hedged or third-party phrasing is never a
 * first-person confirmation: "If this worked...", "it worked for another
 * user", "I assumed it worked", "wish this worked", "would have worked".
 */
const UNRELIABLE =
  /\b(?:if|would|wouldn't|could have|should have|might|may have|maybe|perhaps|probably|suppose|supposed|supposing|assume|assumed|assuming|wish|unless|whether|hypothetical|in theory|i think|i guess|i believe|not sure|another (?:user|person|guy|dev)|someone else|somebody else|for them|for him|for her|for another|for a friend|they|their|them)\b/i;
/**
 * Relapse / still-broken language. Evaluated in order across ALL replies so a
 * later relapse supersedes an earlier confirmation (and vice versa).
 */
const RELAPSE =
  /\b(?:broke|broken|breaks|crash(?:ed|es|ing)?|fail(?:ed|s|ing)?|stopped working|not working|doesn't work|didn't work|don't work|no longer|not anymore|still (?:broken|failing|fails|not|doesn't|does not|seeing|getting|happening|an issue|having|there)|spoke too soon|never ?mind|regress(?:ed|ion)?|relapsed|came back)\b/i;

type Clause = { text: string; question: boolean };

/**
 * Sentence and clause segmentation: sentence punctuation is preserved for the
 * question test, while conjunctions/commas separate the ordered claims inside
 * one sentence ("didn't work at first, but now it worked").
 */
function opClauses(reply: string): Clause[] {
  const out: Clause[] = [];
  for (const match of reply.matchAll(/([^.!?\n]+)([.!?]*)/g)) {
    const question = match[2].includes("?");
    for (const piece of match[1].split(
      /\b(?:but|however|though|although|yet|then)\b|[,;]/i,
    )) {
      const text = piece.trim();
      if (text) out.push({ text, question });
    }
  }
  return out;
}

function opConfirmedSolved(replies: string[]): boolean {
  let confirmed = false;
  // Chronological across ALL replies: the latest resolution state wins, so a
  // later "It broke again" overrides an earlier "fixed it".
  for (const reply of replies) {
    for (const clause of opClauses(reply)) {
      if (RELAPSE.test(clause.text)) {
        confirmed = false;
        continue;
      }
      if (clause.question) continue;
      if (NEGATION.test(clause.text) || UNRELIABLE.test(clause.text)) continue;
      if (OP_CONFIRM_PATTERNS.some((pattern) => pattern.test(clause.text))) {
        confirmed = true;
      }
    }
  }
  return confirmed;
}

function isRemovedMarker(value: string): boolean {
  return REMOVED_MARKERS.has(value.trim().toLowerCase());
}

function opUnavailable(thread: GateThreadInput): boolean {
  const author = thread.author?.trim();
  // Only an explicit removal marker means the OP is gone. An omitted author is
  // a normal ingestion shape and must never silently skip every thread.
  if (author && isRemovedMarker(author)) return true;
  const body = thread.body.trim();
  return body === "" || isRemovedMarker(body);
}

type RawDecision = Pick<
  GateResult,
  "decision" | "reason" | "rule" | "researchLinksOnly" | "rationale"
> & { errorReason?: string };

function skip(
  reason: SkipReason,
  rule: string,
  rationale: string,
  researchLinksOnly = false,
): RawDecision {
  return { decision: "skip", reason, rule, researchLinksOnly, rationale };
}

/** Fail-open error outcome: surfaced, but explicitly not a normal surface. */
function errorDecision(reason: string, rule: string): RawDecision {
  return {
    decision: "surface",
    reason: null,
    rule,
    researchLinksOnly: false,
    rationale: `Gate error (${rule}): ${reason}. Surfacing fail-open.`,
    errorReason: reason,
  };
}

function errorMessage(error: unknown): string {
  if (error instanceof Error && error.message.trim()) return error.message.trim();
  const text = String(error ?? "").trim();
  return text || "unknown error";
}

/** Structural rules in pinned order; null means the residual must judge. */
function structuralRules(
  thread: GateThreadInput,
  config: GateConfig,
): RawDecision | null {
  if (thread.platform === "hn") {
    return skip(
      "nothing-new-from-this-founder",
      "hn_research_only",
      "HN is research/links only; no reply is posted there.",
      true,
    );
  }
  if (thread.flair && SOLVED_FLAIRS.has(thread.flair.trim().toLowerCase())) {
    return skip(
      "already-answered",
      "solved_flair",
      `Thread flair marks it resolved: ${thread.flair.trim()}.`,
    );
  }
  if (opConfirmedSolved(thread.opReplies ?? [])) {
    return skip(
      "already-answered",
      "op_confirmed_solved",
      "OP follow-up reply confirms the issue is resolved.",
    );
  }
  if (opUnavailable(thread)) {
    return skip(
      "no-concrete-opening",
      "op_unavailable",
      "OP is deleted/inactive or the post body is gone; no concrete opening.",
    );
  }
  const window =
    config.communityMaxAgeHours?.[thread.community] ??
    config.maxAgeHours ??
    DEFAULT_MAX_AGE_HOURS;
  if (thread.ageHours > window) {
    return skip(
      "already-answered",
      "stale_reply_window",
      `Thread age ${thread.ageHours}h exceeds the ${window}h reply window.`,
    );
  }
  return null;
}

/** Judge input built from named fields only: metrics can never enter. */
function residualJudgeInput(thread: GateThreadInput): ResidualJudgeInput {
  return {
    platform: thread.platform,
    community: thread.community,
    threadId: thread.threadId,
    title: thread.title ?? "",
    body: thread.body,
    author: thread.author ?? null,
    flair: thread.flair ?? null,
    opReplies: [...(thread.opReplies ?? [])],
    ageHours: thread.ageHours,
  };
}

const UNWIRED: RawDecision = {
  decision: "surface",
  reason: null,
  rule: "residual_unwired",
  researchLinksOnly: false,
  rationale:
    "No structural rule fired and no residual judge is wired; surfacing fail-closed.",
};

async function residualDecision(
  thread: GateThreadInput,
  config: GateConfig,
): Promise<RawDecision> {
  if (!config.judge) return UNWIRED;
  let verdict: JudgeVerdict;
  try {
    verdict = await config.judge(residualJudgeInput(thread));
  } catch (error) {
    // Fail-open: a broken judge never hides a thread, but it is an error
    // outcome, not a normal surface and never an already-answered skip.
    return errorDecision(errorMessage(error), "residual_error");
  }
  const decision = verdict?.decision;
  if (decision !== "surface" && decision !== "skip") {
    return errorDecision("judge returned a malformed verdict", "residual_error");
  }
  const skipReason = isSkipReason(verdict.reason) ? verdict.reason : "insufficient-evidence";
  return {
    decision,
    reason: decision === "skip" ? skipReason : null,
    rule: "residual_judge",
    researchLinksOnly: false,
    rationale: String(verdict.rationale ?? ""),
  };
}

export async function evaluateAbstentionGate(
  thread: GateThreadInput,
  config: GateConfig = {},
): Promise<GateResult> {
  const mode = config.mode ?? "shadow";
  const loadError = thread.loadError?.trim();
  const raw: RawDecision = loadError
    ? errorDecision(loadError, "thread_load_error")
    : structuralRules(thread, config) ??
      (await residualDecision(thread, config));

  if (mode === "shadow") {
    return {
      ...raw,
      decision: "surface",
      mode,
      gateStatus: raw.errorReason ? "error" : "surface",
      shadowDecision: raw.decision,
    };
  }
  if (raw.errorReason) {
    return { ...raw, mode, gateStatus: "error" };
  }
  // Permanent exploration slice: ~10% of would-skips stay visible (flagged)
  // forever, so the gate never censors its own training data and the
  // false-skip rate stays measurable.
  if (raw.decision === "skip") {
    // Non-finite rates (NaN/Infinity) fall back to the default rather than
    // silently disabling the slice; finite values still clamp into [0,1].
    const configured = config.explorationRate;
    const rate = Number.isFinite(configured)
      ? (configured as number)
      : DEFAULT_EXPLORATION_RATE;
    const clamped = Math.min(1, Math.max(0, rate));
    const inSlice =
      explorationBucket(thread.community, thread.threadId) <
      Math.round(clamped * 100);
    if (inSlice) {
      return {
        ...raw,
        decision: "surface",
        mode,
        gateStatus: "surface",
        explorationFlag: true,
        originalGateDecision: "skip",
      };
    }
  }
  return { ...raw, mode, gateStatus: raw.decision };
}

export type FounderChoiceShadowResult = {
  gate: GateResult;
  /** True for a would-skip on a founder-chosen thread eligible for replies. */
  probableFalseSkip: boolean;
};

/**
 * Runs the gate silently on founder-pasted threads (#91 side panel). The
 * founder choosing a thread is ground truth that it deserved attention, so
 * a would-skip on a reply-eligible thread is a probable false skip, the calibration signal for
 * the gate. Always shadow semantics: nothing is hidden, nothing is flagged
 * for exploration; the signal is the skip itself.
 */
export async function evaluateShadowOnFounderChoice(
  thread: GateThreadInput,
  config: GateConfig = {},
): Promise<FounderChoiceShadowResult> {
  const gate = await evaluateAbstentionGate(thread, { ...config, mode: "shadow" });
  return {
    gate,
    probableFalseSkip: gate.shadowDecision === "skip" && !gate.researchLinksOnly,
  };
}
