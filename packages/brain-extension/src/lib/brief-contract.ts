/**
 * The offline brief generator. Turns a founder's own URL + excerpt into exactly
 * one answerable question, one attributed supporting passage, and one eligible
 * developer/AI community — or, when the inputs don't support a destination, one
 * concrete next test and no destination at all.
 *
 * Pure and deterministic: no network, no storage, no product mention in output.
 */

export interface CommunityRule {
  id: string;
  name: string;
  /** Whether this community's rules are known (vs. must-be-checked). */
  rulesKnown: boolean;
  /** Whether the community permits an AI-assisted technical contribution. */
  allowsAiText: boolean;
  reason: string;
}

export const COMMUNITIES: readonly CommunityRule[] = [
  {
    id: "hacker-news",
    name: "Hacker News",
    rulesKnown: true,
    allowsAiText: false,
    reason:
      "Technical founders discuss dev tools daily; the culture rewards primary sources and research over polished copy.",
  },
  {
    id: "dev-community",
    name: "DEV Community",
    rulesKnown: true,
    allowsAiText: true,
    reason:
      "Practitioner audience for developer and AI tooling; long-form, evidence-led technical posts are on-topic.",
  },
  {
    id: "indie-hackers",
    name: "Indie Hackers",
    rulesKnown: true,
    allowsAiText: true,
    reason:
      "Solo founders share what they build and learn; a genuinely useful technical contribution fits the community.",
  },
  {
    id: "reddit-r-programming",
    name: "r/programming",
    rulesKnown: false,
    allowsAiText: false,
    reason:
      "A large developer audience, but subreddit-specific rules vary and must be checked per community before publishing.",
  },
];

export interface EvidenceInput {
  /** Attribution source for the passage. */
  url: string;
  /** The uninterpreted, user-provided source text. */
  excerpt: string;
  /** The conditions under which the quoted claim holds. */
  conditions?: string;
  /** What the evidence does NOT cover. */
  limit?: string;
}

export interface BriefInput {
  /** Who the tool serves (the ICP). Required. */
  audience: string;
  /** The decision that person faces (optional ICP detail). */
  decision?: string;
  evidence: EvidenceInput;
  /** Removed from output so the contribution still helps without mention. */
  productName?: string;
  productUrl?: string;
  /** Override the community catalog (tests pass an ineligible list). */
  communities?: readonly CommunityRule[];
}

export interface SupportingPassage {
  text: string;
  source: string;
  conditions: string;
  limit: string;
}

export interface CommunityRef {
  id: string;
  name: string;
  reason: string;
  ruleCheck: string;
}

export interface Brief {
  kind: "brief";
  illustrative?: boolean;
  suggestedQuestion: string;
  supportingPassage: SupportingPassage;
  community: CommunityRef;
}

export type NoFitReason =
  | "missing-audience"
  | "unsupported-evidence"
  | "no-eligible-community";

export interface NoFit {
  kind: "no-fit";
  reason: NoFitReason;
  /** One concrete next test. No destination. */
  nextTest: string;
}

export type BriefResult = Brief | NoFit;

export function isSupportedEvidence(evidence: EvidenceInput): boolean {
  const url = evidence.url?.trim() ?? "";
  return isHttpUrl(url) && Boolean(evidence.excerpt?.trim());
}

/** A source must be a real http(s) URL — never javascript:, file:, ftp:, etc. */
export function isHttpUrl(value: string): boolean {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "http:" || parsed.protocol === "https:";
  } catch {
    return false;
  }
}

export function pickCommunity(
  communities: readonly CommunityRule[],
): CommunityRule | undefined {
  return communities.find((c) => c.rulesKnown && c.allowsAiText);
}

const REGEX_ESCAPE = /[.*+?^${}()|[\]\\]/g;

export function stripProductMention(
  text: string,
  productName?: string,
  productUrl?: string,
): string {
  let out = text;
  if (productUrl?.trim()) {
    const escaped = productUrl.trim().replace(REGEX_ESCAPE, "\\$&");
    out = out.replace(new RegExp(escaped, "g"), " ");
  }
  if (productName?.trim()) {
    const escaped = productName.trim().replace(REGEX_ESCAPE, "\\$&");
    out = out.replace(new RegExp(`\\b${escaped}\\b`, "gi"), " ");
  }
  return out.replace(/\s{2,}/g, " ").trim();
}

/** Stripped text must still carry a real claim, not just leftover punctuation. */
function isMeaningfulPassage(text: string): boolean {
  const trimmed = text.trim();
  return trimmed.length >= 3 && /[\p{L}\p{N}]/u.test(trimmed);
}

function buildQuestion(audience: string, decision: string | undefined, excerpt: string): string {
  const who = audience.trim();
  const deciding = decision?.trim() ? ` who is deciding ${decision.trim()}` : "";
  const grounding = excerpt.trim().replace(/\s+/g, " ");
  const snippet = grounding.length > 140 ? `${grounding.slice(0, 137).trimEnd()}…` : grounding;
  return `What is the one answerable question a ${who}${deciding} asks that this evidence can answer directly: "${snippet}"?`;
}

function ruleCheckFor(community: CommunityRule): string {
  return community.allowsAiText
    ? "Rules known and permit an AI-assisted, genuinely useful technical contribution."
    : "Rules known but exclude AI-generated text — do not publish.";
}

export function buildBrief(input: BriefInput): BriefResult {
  const audience = input.audience?.trim() ?? "";
  if (!audience) {
    return {
      kind: "no-fit",
      reason: "missing-audience",
      nextTest:
        "Ask one founder: who exactly does your tool serve, and what decision do they face right now?",
    };
  }

  if (!isSupportedEvidence(input.evidence)) {
    return {
      kind: "no-fit",
      reason: "unsupported-evidence",
      nextTest:
        "Paste a URL and a short excerpt that states one specific, checkable claim from a first-party or licensed source.",
    };
  }

  const communities = input.communities ?? COMMUNITIES;
  const community = pickCommunity(communities);
  if (!community) {
    return {
      kind: "no-fit",
      reason: "no-eligible-community",
      nextTest:
        "No cataloged community currently permits an AI-assisted contribution; open the community's rules page and confirm before suggesting it.",
    };
  }

  // Product redaction runs on the quoted passage before it becomes output, so
  // an excerpt that was only a product mention collapses to no-fit instead of
  // emitting an empty (or meaningless) supporting passage.
  const passageText = stripProductMention(
    input.evidence.excerpt,
    input.productName,
    input.productUrl,
  );
  if (!isMeaningfulPassage(passageText)) {
    return {
      kind: "no-fit",
      reason: "unsupported-evidence",
      nextTest:
        "Removing your product name or link leaves no usable passage. Paste an excerpt that states a checkable claim without naming your product.",
    };
  }

  const suggestedQuestion = stripProductMention(
    buildQuestion(audience, input.decision, passageText),
    input.productName,
    input.productUrl,
  );

  return {
    kind: "brief",
    suggestedQuestion,
    supportingPassage: {
      text: passageText,
      // Source policy: attribution is always the validated user-supplied URL,
      // never rewritten by product redaction.
      source: input.evidence.url.trim(),
      conditions:
        input.evidence.conditions?.trim() ||
        "Conditions not stated — verify the source before relying on this passage.",
      limit:
        input.evidence.limit?.trim() ||
        "Limit not stated — this passage covers nothing beyond what is quoted.",
    },
    community: {
      id: community.id,
      name: community.name,
      reason: community.reason,
      ruleCheck: ruleCheckFor(community),
    },
  };
}

export function buildIllustrativeSample(): Brief {
  return {
    kind: "brief",
    illustrative: true,
    suggestedQuestion:
      "When a solo developer ships a dev tool without a marketer, what is the one question their target user asks that a focused, evidence-led write-up can answer?",
    supportingPassage: {
      text: "A short, attributed excerpt from your own source appears here — quoted exactly, not paraphrased.",
      source: "your-source.example",
      conditions: "Applies only to the context of the quoted source.",
      limit: "Covers nothing the source does not state.",
    },
    community: {
      id: "dev-community",
      name: "DEV Community",
      reason:
        "Practitioner audience for developer and AI tooling; long-form, evidence-led technical posts are on-topic.",
      ruleCheck: "Rules known and permit an AI-assisted, genuinely useful technical contribution.",
    },
  };
}
