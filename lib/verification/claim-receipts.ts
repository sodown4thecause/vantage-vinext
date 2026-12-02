import { createHash } from "node:crypto";

/**
 * Claim receipts for reply briefs (issue #88, docs/claim-verification.md).
 *
 * Deterministic gates first (citation membership, workspace ACL, exact quote
 * spans, numbers/units, version and freshness), then one pluggable structured
 * semantic judge. Retrieved text is data, never commands: the judge may only
 * pick among the passages the draft already cited, and every quote it returns
 * is re-checked as an exact substring before it becomes a receipt. Missing or
 * failing judge ⇒ abstain. Nothing here calls a provider, a database, or the
 * network; the judge adapter is injected by the caller.
 */

export const MAX_EVIDENCE_AGE_DAYS = 180;

export type ClaimKind = "product" | "comparison" | "numerical";
export type ClaimNumber = { value: number; unit?: string };

export type AtomicClaim = {
  /** Stable within one draft revision: c1, c2, … */
  id: string;
  kind: ClaimKind;
  /** Exact draft wording, citation markers removed. */
  text: string;
  subject?: string;
  /** Explicit v-prefixed version the claim pins, e.g. "1.4". */
  version?: string;
  /** Measured quantities only (value + unit); bare name numbers are kept out. */
  numbers: ClaimNumber[];
  /** Passage ids the draft cited for this claim via `[passageId]` markers. */
  citationIds: string[];
};

export type EvidencePassage = {
  passageId: string;
  workspaceId: string;
  text: string;
  canonicalUrl?: string;
  /** ISO date the evidence speaks to; undated evidence cannot prove recency. */
  effectiveDate?: string;
};

export type JudgeRelation = "supports" | "narrows" | "contradicts" | "insufficient";

export type JudgeInput = {
  claim: AtomicClaim;
  /** Only the passages the draft cited, already workspace-scoped. */
  passages: { passageId: string; text: string }[];
};

export type JudgeResult = {
  relation: JudgeRelation;
  /** Must be one of the claim's cited passages; the judge cannot add citations. */
  passageId: string;
  /** Must be an exact substring of that passage; code re-checks it. */
  quote: string;
  /** Proposed narrower wording for "narrows"; never applied to the draft here. */
  narrowedText?: string;
  reason?: string;
};

export type SemanticJudge = {
  judge(input: JudgeInput): Promise<JudgeResult>;
};

export type ClaimReceipt = {
  passageId: string;
  quote: string;
  canonicalUrl?: string;
};

export type ClaimVerdictState = "supported" | "needs_narrowing" | "contradicted" | "unverified";

export type ClaimVerdict = {
  claimId: string;
  claimText: string;
  kind: ClaimKind;
  verdict: ClaimVerdictState;
  /** Present for supported/needs_narrowing/contradicted (refuting) evidence. */
  receipt?: ClaimReceipt;
  /** Machine-readable failure codes; empty when supported. */
  reasons: string[];
  narrowedText?: string;
};

export type BriefPolicy = {
  decision: "show_receipts" | "needs_narrowing" | "abstain";
  blocked: boolean;
  reasons: string[];
};

export type VerifyBriefInput = {
  workspaceId: string;
  draftText: string;
  passages: EvidencePassage[];
  judge?: SemanticJudge;
  /** Injected for deterministic freshness checks; defaults to now. */
  now?: Date;
  maxAgeDays?: number;
};

export type VerificationResult = {
  /** sha256 of the exact draft text; receipts are bound to this revision. */
  draftHash: string;
  claims: ClaimVerdict[];
  policy: BriefPolicy;
};

const CITATION_RE = /\[([^\]\s]+)\]/g;
const ADVICE_RE =
  /^(try|start|consider|measure|use|check|you should|we recommend|i recommend|i think|in my opinion)\b/i;
const COMPARISON_RE = /\b(faster|slower|better|worse|cheaper|than|vs\.?|compared to|outperforms)\b/i;
/**
 * A factual predicate the draft can assert about the product: a capability,
 * a price, or an inclusion. "I think Acme CLI supports Windows" is still a
 * checkable claim because "supports" is a factual predicate; "I think Acme is
 * great" is not. Deliberately excludes bare copulas ("is"/"are"), which are
 * more often opinion ("is great") than fact, and are covered by comparison and
 * numerical predicates when they are factual.
 */
const FACTUAL_PREDICATE_RE =
  /\b(supports?|works?|runs?|installs?|ships?|has|have|costs?|includes?|provides?)\b/i;
const PREDICATE_START_RE =
  /^(supports?|works?|runs?|installs?|ships?|has|have|is|are|costs?|includes?|provides?)\b/i;
const SUBJECT_RE =
  /^(.*?)\s+\b(?:is|are|supports?|works?|runs?|installs?|ships?|has|have|costs?|includes?|provides?)\b/i;
const VERSION_RE = /\bv(\d+\.\d+(?:\.\d+)?)\b/i;
/** Measured quantities: a number plus a unit. `v1.4` and decimals inside
 * versions are excluded by the lookbehind; conjunctions are not units. */
const CURRENCY_SYMBOL = "[$€£¥]";
const NUMBER_RE = new RegExp(
  `(?<![\\dv.])(${CURRENCY_SYMBOL}?)(\\d+(?:\\.\\d+)?)` +
    `(?:\\s*(%|${CURRENCY_SYMBOL}|[A-Za-z]+(?:\\/[A-Za-z]+)?|\\/[A-Za-z]+))?`,
  "g",
);
/**
 * Allow-list of units a measured quantity may carry. A word after a bare number
 * that is not a recognized unit ("supports", "installs", …) is a predicate, not
 * a unit, so "Windows 11 supports Acme CLI" stays a product claim rather than a
 * bogus `11 supports` numerical claim. Per-unit slash notation ("0/month") is
 * normalized to the word before lookup.
 */
const RECOGNIZED_UNITS = new Set([
  // time
  "ms", "s", "sec", "secs", "second", "seconds",
  "min", "mins", "minute", "minutes",
  "h", "hr", "hrs", "hour", "hours",
  "d", "day", "days", "w", "wk", "wks", "week", "weeks",
  "mo", "month", "months", "yr", "yrs", "year", "years",
  // data size
  "b", "byte", "bytes", "kb", "mb", "gb", "tb", "pb",
  // percent and currency (also valid as a trailing unit token)
  "%", "$", "€", "£", "¥",
  // count / multiplier
  "x",
]);

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function extractNumbers(text: string): ClaimNumber[] {
  const numbers: ClaimNumber[] = [];
  for (const match of text.matchAll(NUMBER_RE)) {
    const currency = match[1]; // optional prefix symbol, "" when absent
    const rawUnit = match[3]?.toLowerCase();
    let unit: string | undefined;
    if (rawUnit) {
      // "0/month" is per-unit: the slash is notation, the word is the unit.
      const normalized = rawUnit.startsWith("/") ? rawUnit.slice(1) : rawUnit;
      unit = RECOGNIZED_UNITS.has(normalized) ? normalized : undefined;
    } else if (currency) {
      // "$5" has no word unit: the currency symbol is the unit.
      unit = currency;
    }
    if (unit) numbers.push({ value: Number.parseFloat(match[2]), unit });
  }
  return numbers;
}

function claimFromSentence(sentence: string, id: string, citationIds: string[]): AtomicClaim {
  const subject = SUBJECT_RE.exec(sentence)?.[1];
  const version = VERSION_RE.exec(sentence)?.[1];
  const numbers = extractNumbers(sentence);
  const kind: ClaimKind = COMPARISON_RE.test(sentence)
    ? "comparison"
    : numbers.length > 0
      ? "numerical"
      : "product";
  return { id, kind, text: sentence, subject, version, numbers, citationIds };
}

/** A hedged sentence is still a claim when it asserts a factual predicate. */
function hasFactualPredicate(text: string): boolean {
  return (
    COMPARISON_RE.test(text) ||
    FACTUAL_PREDICATE_RE.test(text) ||
    extractNumbers(text).length > 0
  );
}

/** Enumerate atomic checkable assertions; advice/opinion/questions are not claims. */
export function extractClaims(draftText: string): AtomicClaim[] {
  const claims: AtomicClaim[] = [];
  const sentences = draftText.split(/(?<=[.!?])\s+|\n+/).map((s) => s.trim()).filter(Boolean);
  for (const sentence of sentences) {
    const citationIds = [...new Set([...sentence.matchAll(CITATION_RE)].map((m) => m[1]))];
    const text = sentence.replace(CITATION_RE, "").replace(/\s+/g, " ").replace(/[.!?]+$/, "").trim();
    if (!text || sentence.endsWith("?") || (ADVICE_RE.test(text) && !hasFactualPredicate(text))) continue;
    // Split multi-fact sentences when the right side is another predicate.
    const parts = text.split(/\s+and\s+/);
    if (parts.length === 2 && PREDICATE_START_RE.test(parts[1])) {
      const left = claimFromSentence(parts[0], `c${claims.length + 1}`, citationIds);
      const rightText = left.subject ? `${left.subject} ${parts[1]}` : parts[1];
      claims.push(left);
      claims.push(claimFromSentence(rightText, `c${claims.length + 1}`, citationIds));
    } else {
      claims.push(claimFromSentence(text, `c${claims.length + 1}`, citationIds));
    }
  }
  return claims;
}

export function hashDraft(draftText: string): string {
  return createHash("sha256").update(draftText).digest("hex");
}

function unverified(claim: AtomicClaim, reason: string): ClaimVerdict {
  return {
    claimId: claim.id,
    claimText: claim.text,
    kind: claim.kind,
    verdict: "unverified",
    reasons: [reason],
  };
}

function passageHasNumber(passageText: string, target: ClaimNumber): boolean {
  return extractNumbers(passageText).some(
    (n) => n.value === target.value && n.unit === target.unit,
  );
}

function passageMentionsVersion(passageText: string, version: string): boolean {
  return new RegExp(`(?<![\\d.])${escapeRegex(version)}(?![\\d.])`).test(passageText);
}

/** Deterministic gates; any failure abstains before the judge is consulted. */
function runGates(
  claim: AtomicClaim,
  cited: EvidencePassage[],
  input: VerifyBriefInput,
): string | undefined {
  if (claim.citationIds.length === 0) return "missing-citation";
  const byId = new Map(input.passages.map((p) => [p.passageId, p]));
  if (claim.citationIds.some((id) => !byId.has(id))) return "unknown-citation";
  // ACL first: out-of-scope text must never reach the judge, a receipt, or a reason.
  if (cited.some((p) => p.workspaceId !== input.workspaceId)) return "out-of-scope";
  const now = input.now ?? new Date();
  const maxAgeDays = input.maxAgeDays ?? MAX_EVIDENCE_AGE_DAYS;
  for (const passage of cited) {
    if (!passage.effectiveDate) return "undated-evidence";
    const parsed = Date.parse(passage.effectiveDate);
    if (Number.isNaN(parsed)) return "invalid-evidence-date";
    if (parsed > now.getTime()) return "future-evidence-date";
    const ageDays = (now.getTime() - parsed) / 86_400_000;
    if (ageDays > maxAgeDays) return "stale-evidence";
  }
  if (claim.version && !cited.some((p) => passageMentionsVersion(p.text, claim.version!))) {
    return "version-mismatch";
  }
  for (const number of claim.numbers) {
    if (!cited.some((p) => passageHasNumber(p.text, number))) return "number-mismatch";
  }
  return undefined;
}

async function verifyClaim(
  claim: AtomicClaim,
  input: VerifyBriefInput,
): Promise<ClaimVerdict> {
  const byId = new Map(input.passages.map((p) => [p.passageId, p]));
  const cited = claim.citationIds
    .map((id) => byId.get(id))
    .filter((p): p is EvidencePassage => Boolean(p));
  const gateFailure = runGates(claim, cited, input);
  if (gateFailure) return unverified(claim, gateFailure);

  if (!input.judge) return unverified(claim, "judge-unavailable");
  let judged: JudgeResult;
  try {
    judged = await input.judge.judge({
      claim,
      passages: cited.map((p) => ({ passageId: p.passageId, text: p.text })),
    });
  } catch {
    return unverified(claim, "judge-error");
  }
  if (!claim.citationIds.includes(judged.passageId)) {
    return unverified(claim, "judge-citation-out-of-scope");
  }
  const passage = byId.get(judged.passageId)!;
  if (!judged.quote || judged.quote.trim().length === 0) {
    return unverified(claim, "empty-quote");
  }
  if (!passage.text.includes(judged.quote)) return unverified(claim, "fabricated-quote");

  const base = { claimId: claim.id, claimText: claim.text, kind: claim.kind };
  const receipt: ClaimReceipt = {
    passageId: passage.passageId,
    quote: judged.quote,
    ...(passage.canonicalUrl ? { canonicalUrl: passage.canonicalUrl } : {}),
  };
  switch (judged.relation) {
    case "supports":
      return { ...base, verdict: "supported", receipt, reasons: [] };
    case "narrows":
      return {
        ...base,
        verdict: "needs_narrowing",
        receipt,
        reasons: [],
        ...(judged.narrowedText ? { narrowedText: judged.narrowedText } : {}),
      };
    case "contradicts":
      // Cite the refuting evidence even though no passage supports the claim.
      return { ...base, verdict: "contradicted", receipt, reasons: [] };
    case "insufficient":
      return unverified(claim, "insufficient-evidence");
    default:
      // Untrusted model output: an unrecognized relation must fail closed to
      // unverified/abstain, never fall through to undefined and crash the brief.
      return unverified(claim, "invalid-judge-relation");
  }
}

function evaluatePolicy(claims: ClaimVerdict[]): BriefPolicy {
  const abstaining = claims.filter(
    (c) => c.verdict === "contradicted" || c.verdict === "unverified",
  );
  if (abstaining.length > 0) {
    return {
      decision: "abstain",
      blocked: true,
      reasons: abstaining.map((c) => `${c.claimId}:${c.verdict}`),
    };
  }
  const narrowing = claims.filter((c) => c.verdict === "needs_narrowing");
  if (narrowing.length > 0) {
    return {
      decision: "needs_narrowing",
      blocked: true,
      reasons: narrowing.map((c) => `${c.claimId}:needs_narrowing`),
    };
  }
  return { decision: "show_receipts", blocked: false, reasons: [] };
}

/** Verify every atomic claim of one exact draft revision and gate the brief. */
export async function verifyBrief(input: VerifyBriefInput): Promise<VerificationResult> {
  const claims = extractClaims(input.draftText);
  const verdicts: ClaimVerdict[] = [];
  for (const claim of claims) verdicts.push(await verifyClaim(claim, input));
  return {
    draftHash: hashDraft(input.draftText),
    claims: verdicts,
    policy: evaluatePolicy(verdicts),
  };
}

/**
 * Recheck after a copy edit. Receipts are bound to the exact draft hash: an
 * unchanged draft keeps its receipts (no judge call); any edit invalidates the
 * stale receipts and re-verifies the new revision from scratch.
 */
export async function reverifyAfterEdit(
  previous: VerificationResult,
  input: VerifyBriefInput,
): Promise<VerificationResult> {
  if (hashDraft(input.draftText) === previous.draftHash) return previous;
  return verifyBrief(input);
}
