import { createHash } from "node:crypto";

/**
 * Product-link-as-exception gate (Slice C, docs/product-frame.md).
 *
 * A draft reply may include ONE exact first-party docs URL, and only as a
 * strict exception — never a default and never "100% safe": approval covers
 * this URL, this draft revision, this thread state and these community rules,
 * nothing more. Every check below must be strictly true; false, "unknown" or
 * missing fails closed to omit_product_link, carrying a strippedDraft that
 * cleanly removes the product URL while preserving the helpful technical
 * answer.
 *
 * HN never allows drafted/AI-edited comments or promo links, so the platform
 * check blocks it outright; Reddit-style communities must separately confirm
 * their written rules permit the link before it is allowed.
 *
 * Fail-closed like lib/verification/claim-receipts.ts: a deterministic,
 * dependency-free pure module — no model/provider calls, no DB, no network.
 * recheckProductLinkAfterChange binds a SHA-256 hash over the whole gate
 * input, so any edit to the reply, thread status, rules, destination URL or
 * version verdict invalidates a prior approval and forces re-evaluation.
 */

/** Closed vocabulary shared by the gate result and any future UI mapping. */
export const PRODUCT_LINK_FAILED_CHECKS = [
  "hn-platform",
  "community-rules-allow",
  "thread-still-open",
  "materially-helps-constraint",
  "claims-match-current-version",
  "founder-disclosure",
  "url-invalid",
  "url-not-https",
  "url-has-credentials",
  "url-has-tracking-params",
  "url-not-first-party-docs",
  "multiple-product-links",
  "draft-url-mismatch",
] as const;
export type ProductLinkFailedCheck = (typeof PRODUCT_LINK_FAILED_CHECKS)[number];

export type ProductLinkPlatform = "hn" | "reddit" | "x";

export type ProductLinkGateInput = {
  draftText: string;
  /** The one exact first-party docs URL proposed as the exception. */
  candidateUrl: string;
  platform: ProductLinkPlatform;
  /** true only when this community's written rules permit the link. */
  communityRulesAllow?: boolean | "unknown";
  /** true only while the thread is still open; solved/closed/unknown all omit. */
  threadStillOpen?: boolean | "unknown";
  /** true only when the link directly answers OP's stated technical problem. */
  materiallyHelpsConstraint?: boolean;
  /** true only when no unverified/contradicted/stale version claims remain. */
  claimsMatchCurrentVersion?: boolean;
  /** Explicit disclosure flag; draft-text detection runs when it is not true. */
  founderDisclosure?: boolean;
  /** Optional allowlist of first-party docs hostnames; when supplied, candidate must match. */
  allowedDocsHosts?: readonly string[];
};

export type ProductLinkGateResult = {
  allowed: boolean;
  decision: "include_product_link" | "omit_product_link";
  /** Every failed check, in gate order 1–7; empty only when allowed. */
  failedChecks: ProductLinkFailedCheck[];
  /** On allow, the draft unchanged; on omit, the draft with links stripped. */
  strippedDraft: string;
  /** sha256 over the whole gate input; recheckProductLinkAfterChange keys on it. */
  inputHash: string;
};

/** Markdown link `[label](url)`, bare URLs, and `<url>` autolinks. */
const MARKDOWN_LINK_RE = /\[([^\]]*)\]\(([^)]*)\)/g;
const URL_TOKEN_RE = /<https?:\/\/[^\s<>]+>|https?:\/\/[^\s<>"'`\[\]()]+/g;
/** Trailing sentence punctuation stays in the prose, never in the URL token. */
const TRAILING_PUNCT = ".,;:!?";

/** First-person founder disclosure phrasing; anything else needs the flag. */
const DISCLOSURE_PATTERNS: readonly RegExp[] = [
  /\bi\s+(?:built|made|created|wrote|developed)\s+(?:this|it|that|the|a|my)\b/i,
  /\bi\s+(?:maintain|maintained)\b/i,
  /\bi(?:'m| am)\s+(?:(?:the|a|an)\s+)?(?:founder|maintainer|author|creator|developer)\b/i,
  /\bfull\s+disclosure\b/i,
  /\bi\s+work\s+(?:on|for|at)\b/i,
];

function parseUrl(raw: string): URL | undefined {
  try {
    return new URL(raw);
  } catch {
    return undefined;
  }
}

function trimTrailingPunctuation(token: string): string {
  let end = token.length;
  while (end > 0 && TRAILING_PUNCT.includes(token[end - 1])) end -= 1;
  return token.slice(0, end);
}

export function detectFounderDisclosure(draftText: string): boolean {
  return DISCLOSURE_PATTERNS.some((re) => re.test(draftText));
}

/**
 * Markdown links count once: each construct collapses to its inner URL, so a
 * URL-shaped label never double-counts as a second product link.
 */
function collapseMarkdownLinks(draftText: string): string {
  return draftText.replace(MARKDOWN_LINK_RE, (_whole: string, _label: string, rawUrl: string) =>
    rawUrl.trim().replace(/^<|>$/g, ""),
  );
}

type DraftUrl = { token: string; href: string; hostname: string };

function extractDraftUrls(draftText: string): DraftUrl[] {
  const urls: DraftUrl[] = [];
  for (const match of draftText.matchAll(URL_TOKEN_RE)) {
    const token = match[0];
    const inner = token.startsWith("<") ? token.slice(1, -1) : token;
    const parsed = parseUrl(trimTrailingPunctuation(inner));
    if (parsed) urls.push({ token, href: parsed.href, hostname: parsed.hostname });
  }
  return urls;
}

function normalizeAllowedHosts(hosts?: readonly string[]): Set<string> | undefined {
  if (hosts === undefined) return undefined;
  return new Set(
    hosts
      .map((h) => h.trim().toLowerCase().replace(/^https?:\/\//, "").replace(/\/.*$/, ""))
      .filter(Boolean),
  );
}

function checkCandidateUrl(
  candidate: URL,
  allowedHosts?: Set<string>,
): ProductLinkFailedCheck[] {
  const failures: ProductLinkFailedCheck[] = [];
  if (candidate.protocol !== "https:") failures.push("url-not-https");
  if (candidate.username || candidate.password) failures.push("url-has-credentials");
  let hasTrackingParams = false;
  for (const key of candidate.searchParams.keys()) {
    if (key.toLowerCase().startsWith("utm_")) hasTrackingParams = true;
  }
  if (hasTrackingParams) failures.push("url-has-tracking-params");
  const isBareRoot = candidate.pathname === "" || candidate.pathname === "/";
  const offHost = allowedHosts !== undefined && !allowedHosts.has(candidate.hostname.toLowerCase());
  if (isBareRoot || offHost) failures.push("url-not-first-party-docs");
  return failures;
}

function checkDraftLinks(
  draftText: string,
  candidate: URL,
  allowedHosts?: Set<string>,
): ProductLinkFailedCheck[] {
  const failures: ProductLinkFailedCheck[] = [];
  const candidateHost = candidate.hostname.toLowerCase();
  const productLinks = extractDraftUrls(collapseMarkdownLinks(draftText)).filter((u) => {
    const host = u.hostname.toLowerCase();
    return host === candidateHost || Boolean(allowedHosts?.has(host));
  });
  if (productLinks.length > 1) failures.push("multiple-product-links");
  // Approval is for the EXACT candidate URL, so any other product-host link
  // in the draft is a bait-and-switch, not the approved destination.
  if (productLinks.some((u) => u.href !== candidate.href)) {
    failures.push("draft-url-mismatch");
  }
  return failures;
}

/** Collapse removal debris without touching the surviving prose content. */
function tidyStripped(text: string): string {
  return text
    .split("\n")
    .map((line) =>
      line
        .replace(/[ \t]+/g, " ")
        .replace(/[ \t]+([.,;:!?])/g, "$1")
        .replace(/[ \t]+\)/g, ")")
        .trimEnd(),
    )
    .join("\n")
    .replace(/\([ \t]*\)/g, "")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

export function stripProductLinks(
  draftText: string,
  candidateUrl: string,
  allowedDocsHosts?: readonly string[],
): string {
  const candidate = parseUrl(candidateUrl);
  const allowedHosts = normalizeAllowedHosts(allowedDocsHosts);

  function isProductUrl(raw: string): boolean {
    const parsed = parseUrl(raw);
    if (!parsed) return false;
    const host = parsed.hostname.toLowerCase();
    // An unparseable candidate cannot attribute links, so every link is
    // suspect: strip them all rather than leave a possible product link.
    return !candidate || host === candidate.hostname.toLowerCase() || Boolean(allowedHosts?.has(host));
  }

  const withoutMarkdownLinks = draftText.replace(
    MARKDOWN_LINK_RE,
    (whole: string, label: string, rawUrl: string) => {
      const url = rawUrl.trim().replace(/^<|>$/g, "");
      if (!isProductUrl(url)) return whole;
      // The label is display prose: keep it unless it is itself a link.
      return /https?:\/\//.test(label) ? "" : label;
    },
  );

  const withoutLinks = withoutMarkdownLinks.replace(URL_TOKEN_RE, (token: string) => {
    const inner = token.startsWith("<") ? token.slice(1, -1) : token;
    const url = trimTrailingPunctuation(inner);
    if (!isProductUrl(url)) return token;
    // Trailing sentence punctuation stays in the text; the URL does not.
    return token.startsWith("<") ? "" : token.slice(url.length);
  });

  return tidyStripped(withoutLinks);
}

/** sha256 over every gate input field: any edit anywhere invalidates approval. */
export function hashProductLinkInput(input: ProductLinkGateInput): string {
  const bound = {
    draftText: input.draftText,
    candidateUrl: input.candidateUrl,
    platform: input.platform,
    communityRulesAllow: input.communityRulesAllow ?? null,
    threadStillOpen: input.threadStillOpen ?? null,
    materiallyHelpsConstraint: input.materiallyHelpsConstraint ?? null,
    claimsMatchCurrentVersion: input.claimsMatchCurrentVersion ?? null,
    founderDisclosure: input.founderDisclosure ?? null,
    allowedDocsHosts: input.allowedDocsHosts
      ? [...input.allowedDocsHosts].map((h) => h.trim().toLowerCase()).sort()
      : null,
  };
  return createHash("sha256").update(JSON.stringify(bound)).digest("hex");
}

/**
 * Evaluate all seven checks and decide include vs omit. Every check must be
 * strictly true; the default is always omit — a link is the exception.
 */
export function evaluateProductLinkGate(input: ProductLinkGateInput): ProductLinkGateResult {
  const failedChecks: ProductLinkFailedCheck[] = [];

  if (typeof input.platform === "string" && input.platform.trim().toLowerCase() === "hn") {
    failedChecks.push("hn-platform");
  }
  if (input.communityRulesAllow !== true) failedChecks.push("community-rules-allow");
  if (input.threadStillOpen !== true) failedChecks.push("thread-still-open");
  if (input.materiallyHelpsConstraint !== true) failedChecks.push("materially-helps-constraint");
  if (input.claimsMatchCurrentVersion !== true) failedChecks.push("claims-match-current-version");
  if (input.founderDisclosure !== true && !detectFounderDisclosure(input.draftText)) {
    failedChecks.push("founder-disclosure");
  }

  const allowedHosts = normalizeAllowedHosts(input.allowedDocsHosts);
  const candidate = parseUrl(input.candidateUrl);
  if (candidate) {
    failedChecks.push(...checkCandidateUrl(candidate, allowedHosts));
    failedChecks.push(...checkDraftLinks(input.draftText, candidate, allowedHosts));
  } else {
    failedChecks.push("url-invalid");
  }

  const allowed = failedChecks.length === 0;
  return {
    allowed,
    decision: allowed ? "include_product_link" : "omit_product_link",
    failedChecks,
    strippedDraft: allowed
      ? input.draftText
      : stripProductLinks(input.draftText, input.candidateUrl, input.allowedDocsHosts),
    inputHash: hashProductLinkInput(input),
  };
}

/**
 * Recheck after any change. The result is bound to a SHA-256 hash of the
 * whole input: an unchanged input keeps its prior result (no re-evaluation);
 * any edit to the reply, thread status, community rules, destination URL,
 * version verdict or disclosure state invalidates the prior approval and
 * re-evaluates from scratch.
 */
export function recheckProductLinkAfterChange(
  previous: ProductLinkGateResult,
  input: ProductLinkGateInput,
): ProductLinkGateResult {
  if (hashProductLinkInput(input) === previous.inputHash) return previous;
  return evaluateProductLinkGate(input);
}
