import { describe, expect, it } from "vitest";
import {
  PRODUCT_LINK_FAILED_CHECKS,
  detectFounderDisclosure,
  evaluateProductLinkGate,
  hashProductLinkInput,
  recheckProductLinkAfterChange,
  stripProductLinks,
  type ProductLinkGateInput,
} from "@/lib/verification/product-link-gate";

/**
 * Slice C: product-link-as-exception gate.
 *
 * Policy pins:
 * - the default is OMIT: a product link is a strict exception, never "100% safe";
 * - all seven checks must be strictly true; false, "unknown" or missing fails closed;
 * - HN never allows drafted/AI-edited comments or promo links (check 1 blocks it);
 * - ONE exact first-party docs URL max: strict https, no credentials, no utm spam;
 * - a fail-closed return carries strippedDraft with the product URL cleanly
 *   removed while preserving the helpful technical answer;
 * - sha256 binding: any edit to reply, thread status, rules, destination or
 *   version invalidates prior approval and forces re-evaluation.
 *
 * Offline by contract: pure functions; no model/provider/network/DB calls.
 */

const DOCS = "https://docs.acme.dev/cli";
const NEUTRAL = "https://nodejs.org/api/fs";
const DISCLOSED_DRAFT =
  "Set the retry budget before migrating tokens. I built this CLI, so the exact flags are documented at https://docs.acme.dev/cli.";

function baseInput(overrides: Partial<ProductLinkGateInput> = {}): ProductLinkGateInput {
  return {
    draftText: DISCLOSED_DRAFT,
    candidateUrl: DOCS,
    platform: "reddit",
    communityRulesAllow: true,
    threadStillOpen: true,
    materiallyHelpsConstraint: true,
    claimsMatchCurrentVersion: true,
    ...overrides,
  };
}

describe("evaluateProductLinkGate — strict exception", () => {
  it("allows exactly one https docs URL when every check is strictly true", () => {
    const result = evaluateProductLinkGate(baseInput());
    expect(result.allowed).toBe(true);
    expect(result.decision).toBe("include_product_link");
    expect(result.failedChecks).toEqual([]);
    expect(result.strippedDraft).toBe(DISCLOSED_DRAFT);
    expect(result.inputHash).toMatch(/^[a-f0-9]{64}$/);
  });

  it("exposes a closed failed-check vocabulary", () => {
    expect([...PRODUCT_LINK_FAILED_CHECKS]).toEqual([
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
    ]);
  });
});

describe("check 1 — platform (HN never allows)", () => {
  it("fails closed on HN: no drafted/AI-edited comments or promo links", () => {
    const result = evaluateProductLinkGate(baseInput({ platform: "hn" }));
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe("omit_product_link");
    expect(result.failedChecks).toContain("hn-platform");
    expect(result.strippedDraft).not.toContain("docs.acme.dev");
    expect(result.strippedDraft).toContain("retry budget");
  });

  it("fails closed on an uppercase HN platform string at runtime", () => {
    const result = evaluateProductLinkGate(
      baseInput({ platform: "HN" as unknown as ProductLinkGateInput["platform"] }),
    );
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("hn-platform");
  });

  it("passes the platform check for non-HN permitted platforms", () => {
    expect(evaluateProductLinkGate(baseInput({ platform: "x" })).failedChecks).not.toContain(
      "hn-platform",
    );
  });
});

describe("check 2 — community rules (fail closed on unknown)", () => {
  it("omits the link when the community disallows it", () => {
    const result = evaluateProductLinkGate(baseInput({ communityRulesAllow: false }));
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("community-rules-allow");
    expect(result.strippedDraft).not.toContain("docs.acme.dev");
  });

  it("omits the link when community rules are unknown", () => {
    const result = evaluateProductLinkGate(baseInput({ communityRulesAllow: "unknown" }));
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("community-rules-allow");
  });

  it("omits the link when community rules are missing", () => {
    const { communityRulesAllow: _drop, ...rest } = baseInput();
    const result = evaluateProductLinkGate(rest);
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("community-rules-allow");
  });
});

describe("check 3 — thread state (fail closed on solved/closed/unknown)", () => {
  it("omits the link when the thread is no longer open", () => {
    const result = evaluateProductLinkGate(baseInput({ threadStillOpen: false }));
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("thread-still-open");
    expect(result.strippedDraft).not.toContain("docs.acme.dev");
  });

  it("omits the link when the thread state is unknown", () => {
    const result = evaluateProductLinkGate(baseInput({ threadStillOpen: "unknown" }));
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("thread-still-open");
  });

  it("omits the link when the thread state is missing", () => {
    const { threadStillOpen: _drop, ...rest } = baseInput();
    const result = evaluateProductLinkGate(rest);
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("thread-still-open");
  });
});

describe("check 4 — material helpfulness", () => {
  it("omits the link when it does not directly answer the stated problem", () => {
    const result = evaluateProductLinkGate(baseInput({ materiallyHelpsConstraint: false }));
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("materially-helps-constraint");
  });

  it("omits the link when helpfulness is unknown/missing", () => {
    const { materiallyHelpsConstraint: _drop, ...rest } = baseInput();
    const result = evaluateProductLinkGate(rest);
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("materially-helps-constraint");
  });
});

describe("check 5 — version claims", () => {
  it("omits the link when version claims are unverified or stale", () => {
    const result = evaluateProductLinkGate(baseInput({ claimsMatchCurrentVersion: false }));
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("claims-match-current-version");
  });

  it("omits the link when the version verdict is unknown/missing", () => {
    const { claimsMatchCurrentVersion: _drop, ...rest } = baseInput();
    const result = evaluateProductLinkGate(rest);
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("claims-match-current-version");
  });
});

describe("check 6 — founder disclosure", () => {
  it("omits the link when the draft has no disclosure and no flag", () => {
    const result = evaluateProductLinkGate(
      baseInput({ draftText: `The exact flags are documented at ${DOCS}.` }),
    );
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("founder-disclosure");
    expect(result.strippedDraft).not.toContain("docs.acme.dev");
  });

  it("accepts 'I built this' in the draft text", () => {
    const result = evaluateProductLinkGate(baseInput());
    expect(result.failedChecks).not.toContain("founder-disclosure");
  });

  it("accepts 'I maintain …' in the draft text", () => {
    const result = evaluateProductLinkGate(
      baseInput({ draftText: `I maintain the Acme CLI; the flags are at ${DOCS}.` }),
    );
    expect(result.allowed).toBe(true);
  });

  it("accepts 'full disclosure: I work on …' in the draft text", () => {
    const result = evaluateProductLinkGate(
      baseInput({
        draftText: `Full disclosure: I work on the Acme CLI — see ${DOCS} for the flags.`,
      }),
    );
    expect(result.allowed).toBe(true);
  });

  it("accepts \"I'm the founder of …\" in the draft text", () => {
    const result = evaluateProductLinkGate(
      baseInput({ draftText: `I'm the founder of Acme; the flags are at ${DOCS}.` }),
    );
    expect(result.allowed).toBe(true);
  });

  it("accepts an explicit disclosure flag without relying on text detection", () => {
    const result = evaluateProductLinkGate(
      baseInput({ draftText: `The exact flags are documented at ${DOCS}.`, founderDisclosure: true }),
    );
    expect(result.allowed).toBe(true);
  });

  it("does not treat usage or third-person praise as disclosure", () => {
    const result = evaluateProductLinkGate(
      baseInput({ draftText: `I use this CLI daily; it is great. Flags at ${DOCS}.` }),
    );
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("founder-disclosure");
  });
});

describe("check 7 — strict candidate URL", () => {
  it("rejects http:// URLs (strict https only)", () => {
    const result = evaluateProductLinkGate(baseInput({ candidateUrl: `http://${DOCS.slice(8)}` }));
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("url-not-https");
  });

  it("rejects an unparseable candidate URL", () => {
    const result = evaluateProductLinkGate(baseInput({ candidateUrl: "not-a-url" }));
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("url-invalid");
  });

  it("rejects a URL with embedded credentials", () => {
    const result = evaluateProductLinkGate(
      baseInput({
        candidateUrl: "https://user:secret@docs.acme.dev/cli",
        draftText: "I built this CLI. See https://user:secret@docs.acme.dev/cli for flags.",
      }),
    );
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("url-has-credentials");
  });

  it("rejects utm tracking parameters", () => {
    const result = evaluateProductLinkGate(
      baseInput({
        candidateUrl: `${DOCS}?utm_source=newsletter`,
        draftText: "I built this CLI. See https://docs.acme.dev/cli?utm_source=newsletter for flags.",
      }),
    );
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("url-has-tracking-params");
  });

  it("rejects utm parameters regardless of casing", () => {
    const result = evaluateProductLinkGate(baseInput({ candidateUrl: `${DOCS}?UTM_Campaign=launch` }));
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("url-has-tracking-params");
  });

  it("allows a clean non-tracking query parameter", () => {
    const result = evaluateProductLinkGate(
      baseInput({
        candidateUrl: `${DOCS}?tab=install`,
        draftText: "I built this CLI. See https://docs.acme.dev/cli?tab=install for flags.",
      }),
    );
    expect(result.allowed).toBe(true);
  });
});

describe("check 7 — single exact product link in the draft", () => {
  it("rejects a draft that repeats the product link", () => {
    const result = evaluateProductLinkGate(
      baseInput({ draftText: `I built this CLI. See ${DOCS} or ${DOCS}.` }),
    );
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("multiple-product-links");
  });

  it("rejects a draft carrying a different URL on the product host", () => {
    const result = evaluateProductLinkGate(
      baseInput({ draftText: `I built this CLI. See ${DOCS} or https://docs.acme.dev/advanced.` }),
    );
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("draft-url-mismatch");
  });

  it("allows a neutral non-product link alongside the candidate", () => {
    const result = evaluateProductLinkGate(
      baseInput({
        draftText: `I built this CLI. Compare with ${NEUTRAL}; the flags are at ${DOCS}.`,
      }),
    );
    expect(result.allowed).toBe(true);
  });
});

describe("fail-closed accumulation", () => {
  it("collects every failed check rather than stopping at the first", () => {
    const { communityRulesAllow: _drop, ...rest } = baseInput({
      platform: "hn",
      draftText: `The exact flags are documented at ${DOCS}.`,
    });
    const result = evaluateProductLinkGate(rest);
    expect(result.allowed).toBe(false);
    expect(result.decision).toBe("omit_product_link");
    expect(result.failedChecks).toEqual([
      "hn-platform",
      "community-rules-allow",
      "founder-disclosure",
    ]);
  });
});

describe("stripProductLinks — clean removal", () => {
  it("removes a bare product URL while preserving the technical answer", () => {
    const draft = `Check the exact flags at ${DOCS}. The default budget is 3.`;
    expect(stripProductLinks(draft, DOCS)).toBe("Check the exact flags at. The default budget is 3.");
  });

  it("unwraps a markdown product link to its label", () => {
    const draft = `See [the flags reference](${DOCS}) for details.`;
    expect(stripProductLinks(draft, DOCS)).toBe("See the flags reference for details.");
  });

  it("removes the whole construct when the label is the URL itself", () => {
    const draft = `See [${DOCS}](${DOCS}) for details.`;
    expect(stripProductLinks(draft, DOCS)).toBe("See for details.");
  });

  it("removes an angle-bracket autolink", () => {
    expect(stripProductLinks(`See <${DOCS}> for flags.`, DOCS)).toBe("See for flags.");
  });

  it("preserves sentence punctuation after a bare URL", () => {
    expect(stripProductLinks(`Set it at ${DOCS}.`, DOCS)).toBe("Set it at.");
  });

  it("keeps a comma after a removed URL", () => {
    expect(stripProductLinks(`Start at ${DOCS}, then retry.`, DOCS)).toBe("Start at, then retry.");
  });

  it("preserves neutral non-product links", () => {
    const draft = `Compare with ${NEUTRAL} first; the flags are at ${DOCS}.`;
    expect(stripProductLinks(draft, DOCS)).toBe(
      `Compare with ${NEUTRAL} first; the flags are at.`,
    );
  });

  it("collapses doubled whitespace left by removal", () => {
    expect(stripProductLinks(`See ${DOCS}  now.`, DOCS)).toBe("See now.");
  });

  it("removes every product link, not just the first", () => {
    const draft = `Start at ${DOCS} and finish at ${DOCS}.`;
    expect(stripProductLinks(draft, DOCS)).toBe("Start at and finish at.");
  });

  it("tidies a parenthetical that keeps its text", () => {
    expect(stripProductLinks(`(see ${DOCS} first)`, DOCS)).toBe("(see first)");
  });

  it("removes an emptied parenthetical", () => {
    expect(stripProductLinks(`(${DOCS})`, DOCS)).toBe("");
  });

  it("strips all links when the candidate URL cannot be parsed", () => {
    const draft = `See ${DOCS} or ${NEUTRAL}.`;
    expect(stripProductLinks(draft, "not-a-url")).toBe("See or.");
  });
});

describe("detectFounderDisclosure", () => {
  const POSITIVE = [
    "I built this CLI for exactly this migration.",
    "I made it after hitting the same bug.",
    "I maintain the Acme CLI.",
    "Full disclosure: I work on the Acme CLI.",
    "I'm the founder of Acme.",
    "I am a maintainer of the Acme CLI.",
    "I work at Acme on the CLI team.",
  ];
  const NEGATIVE = [
    "Acme is a great tool.",
    "I use this CLI every day.",
    "This CLI is built by the Acme team.",
    "You should try the Acme CLI.",
  ];

  it("accepts first-person founder disclosure phrases", () => {
    for (const text of POSITIVE) expect(detectFounderDisclosure(text)).toBe(true);
  });

  it("rejects non-disclosure wording", () => {
    for (const text of NEGATIVE) expect(detectFounderDisclosure(text)).toBe(false);
  });
});

describe("hashProductLinkInput — sha256 binding", () => {
  it("produces a stable sha256 hex digest over the bound inputs", () => {
    expect(hashProductLinkInput(baseInput())).toMatch(/^[a-f0-9]{64}$/);
    expect(hashProductLinkInput(baseInput())).toBe(hashProductLinkInput(baseInput()));
  });

  it("changes whenever any bound input changes", () => {
    const base = baseInput();
    const digest = hashProductLinkInput(base);
    const mutations: Partial<ProductLinkGateInput>[] = [
      { draftText: "edited draft" },
      { threadStillOpen: false },
      { communityRulesAllow: false },
      { candidateUrl: `${DOCS}/v2` },
      { claimsMatchCurrentVersion: false },
      { platform: "x" },
      { materiallyHelpsConstraint: false },
      { founderDisclosure: true },
    ];
    for (const mutation of mutations) {
      expect(hashProductLinkInput({ ...base, ...mutation })).not.toBe(digest);
    }
  });
});

describe("recheckProductLinkAfterChange — invalidation", () => {
  it("returns the prior result untouched when nothing changed", () => {
    const input = baseInput();
    const first = evaluateProductLinkGate(input);
    expect(recheckProductLinkAfterChange(first, input)).toBe(first);
  });

  it("re-evaluates when the reply is edited", () => {
    const first = evaluateProductLinkGate(baseInput());
    expect(first.allowed).toBe(true);
    const edited = baseInput({
      draftText: `Set the retry budget before migrating tokens. The exact flags are documented at ${DOCS}.`,
    });
    const rechecked = recheckProductLinkAfterChange(first, edited);
    expect(rechecked).not.toBe(first);
    expect(rechecked.inputHash).not.toBe(first.inputHash);
    expect(rechecked.allowed).toBe(false);
    expect(rechecked.failedChecks).toContain("founder-disclosure");
  });

  it("re-evaluates when the thread closes", () => {
    const first = evaluateProductLinkGate(baseInput());
    const rechecked = recheckProductLinkAfterChange(first, baseInput({ threadStillOpen: false }));
    expect(rechecked.allowed).toBe(false);
    expect(rechecked.failedChecks).toContain("thread-still-open");
  });

  it("re-evaluates when community rules change", () => {
    const first = evaluateProductLinkGate(baseInput());
    const rechecked = recheckProductLinkAfterChange(first, baseInput({ communityRulesAllow: false }));
    expect(rechecked.allowed).toBe(false);
    expect(rechecked.failedChecks).toContain("community-rules-allow");
  });

  it("re-evaluates when the destination URL changes", () => {
    const first = evaluateProductLinkGate(baseInput());
    const rechecked = recheckProductLinkAfterChange(first, baseInput({ candidateUrl: `${DOCS}/v2` }));
    expect(rechecked.inputHash).not.toBe(first.inputHash);
    expect(rechecked.allowed).toBe(false);
    expect(rechecked.failedChecks).toContain("draft-url-mismatch");
  });

  it("re-evaluates when the version verdict changes", () => {
    const first = evaluateProductLinkGate(baseInput());
    const rechecked = recheckProductLinkAfterChange(
      first,
      baseInput({ claimsMatchCurrentVersion: false }),
    );
    expect(rechecked.allowed).toBe(false);
    expect(rechecked.failedChecks).toContain("claims-match-current-version");
  });

  it("re-evaluates when the platform changes to HN", () => {
    const first = evaluateProductLinkGate(baseInput());
    const rechecked = recheckProductLinkAfterChange(first, baseInput({ platform: "hn" }));
    expect(rechecked.allowed).toBe(false);
    expect(rechecked.failedChecks).toContain("hn-platform");
  });

  it("re-evaluates when the helpfulness verdict changes", () => {
    const first = evaluateProductLinkGate(baseInput());
    const rechecked = recheckProductLinkAfterChange(
      first,
      baseInput({ materiallyHelpsConstraint: false }),
    );
    expect(rechecked.allowed).toBe(false);
    expect(rechecked.failedChecks).toContain("materially-helps-constraint");
  });

  it("invalidates prior approval when an explicit disclosure flag is added", () => {
    const first = evaluateProductLinkGate(baseInput());
    const rechecked = recheckProductLinkAfterChange(first, baseInput({ founderDisclosure: true }));
    expect(rechecked).not.toBe(first);
    expect(rechecked.inputHash).not.toBe(first.inputHash);
    expect(rechecked.allowed).toBe(true);
  });

  it("re-approves a benign edit that keeps every check true", () => {
    const first = evaluateProductLinkGate(baseInput());
    const editedInput = baseInput({ draftText: `${DISCLOSED_DRAFT} The default budget is 3.` });
    const rechecked = recheckProductLinkAfterChange(first, editedInput);
    expect(rechecked).not.toBe(first);
    expect(rechecked.allowed).toBe(true);
    expect(recheckProductLinkAfterChange(rechecked, editedInput)).toBe(rechecked);
  });
});

describe("first-party docs host & non-homepage enforcement", () => {
  it("omits bare homepage root URLs instead of specific docs pages", () => {
    const result = evaluateProductLinkGate(
      baseInput({
        candidateUrl: "https://acme.dev/",
        draftText: "I built this — check https://acme.dev/ for the workaround.",
      }),
    );
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("url-not-first-party-docs");
    expect(result.strippedDraft).not.toContain("acme.dev");
  });

  it("enforces allowedDocsHosts allowlist when provided and rejects off-host or empty allowlist", () => {
    const offHost = evaluateProductLinkGate(
      baseInput({ allowedDocsHosts: ["docs.other.dev"] }),
    );
    expect(offHost.allowed).toBe(false);
    expect(offHost.failedChecks).toContain("url-not-first-party-docs");

    const emptyHosts = evaluateProductLinkGate(baseInput({ allowedDocsHosts: [] }));
    expect(emptyHosts.allowed).toBe(false);
    expect(emptyHosts.failedChecks).toContain("url-not-first-party-docs");

    const allowed = evaluateProductLinkGate(
      baseInput({ allowedDocsHosts: ["DOCS.ACME.DEV"] }),
    );
    expect(allowed.allowed).toBe(true);
  });

  it("catches and strips a second sibling product-host link in the draft", () => {
    const result = evaluateProductLinkGate(
      baseInput({
        allowedDocsHosts: ["docs.acme.dev", "acme.dev"],
        draftText: `${DISCLOSED_DRAFT} Also see https://acme.dev/pricing.`,
      }),
    );
    expect(result.allowed).toBe(false);
    expect(result.failedChecks).toContain("multiple-product-links");
    expect(result.strippedDraft).not.toContain("acme.dev");
  });
});
