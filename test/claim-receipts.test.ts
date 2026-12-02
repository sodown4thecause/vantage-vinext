import { describe, expect, it, vi } from "vitest";
import {
  MAX_EVIDENCE_AGE_DAYS,
  extractClaims,
  hashDraft,
  reverifyAfterEdit,
  verifyBrief,
  type EvidencePassage,
  type JudgeInput,
  type JudgeResult,
  type SemanticJudge,
  type VerifyBriefInput,
} from "@/lib/verification/claim-receipts";

/**
 * Issue #88 core verifier slice. Offline by contract: the semantic judge is a
 * pluggable adapter, mocked here; no network, no database, no provider calls.
 * Fixtures mirror the human-labelled failure classes named in the issue:
 * negation, pricing/version drift, false quotes, unsupported causality,
 * contradictory sources and tenant isolation.
 */

const NOW = new Date("2026-12-01T00:00:00Z");
const WS = "ws-a";

const platformsPassage: EvidencePassage = {
  passageId: "p1",
  workspaceId: WS,
  text: "Acme CLI supports Windows 11 and macOS 14.",
  canonicalUrl: "https://docs.acme.dev/cli/platforms",
  effectiveDate: "2026-11-01",
};

const installPassage: EvidencePassage = {
  passageId: "p2",
  workspaceId: WS,
  text: "Typical install completes in 30 seconds on a warm cache.",
  canonicalUrl: "https://docs.acme.dev/cli/install",
  effectiveDate: "2026-11-15",
};

function mockJudge(result: JudgeResult): SemanticJudge & { judge: ReturnType<typeof vi.fn> } {
  return { judge: vi.fn(async (_input: JudgeInput) => result) };
}

function baseInput(overrides: Partial<VerifyBriefInput> = {}): VerifyBriefInput {
  return {
    workspaceId: WS,
    draftText: "Acme CLI supports Windows 11 [p1].",
    passages: [platformsPassage],
    judge: mockJudge({
      relation: "supports",
      passageId: "p1",
      quote: "Acme CLI supports Windows 11",
    }),
    now: NOW,
    ...overrides,
  };
}

describe("extractClaims", () => {
  it("extracts a product claim with subject and citation marker", () => {
    const claims = extractClaims("Acme CLI supports Windows 11 [p1].");
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({
      kind: "product",
      text: "Acme CLI supports Windows 11",
      subject: "Acme CLI",
      citationIds: ["p1"],
    });
  });

  it("splits a multi-fact sentence into atomic claims sharing the citation", () => {
    const claims = extractClaims("Acme CLI installs in 30 seconds and supports Windows [p1].");
    expect(claims).toHaveLength(2);
    expect(claims[0]).toMatchObject({
      kind: "numerical",
      text: "Acme CLI installs in 30 seconds",
      numbers: [{ value: 30, unit: "seconds" }],
      citationIds: ["p1"],
    });
    expect(claims[1]).toMatchObject({
      kind: "product",
      text: "Acme CLI supports Windows",
      subject: "Acme CLI",
      citationIds: ["p1"],
    });
  });

  it("classifies comparative wording as a comparison claim", () => {
    const claims = extractClaims("Acme CLI is faster than Beta CLI [p3].");
    expect(claims).toHaveLength(1);
    expect(claims[0].kind).toBe("comparison");
  });

  it("captures numbers with units, including percentages", () => {
    const claims = extractClaims("Uptime is 99.9% [p1].");
    expect(claims[0].kind).toBe("numerical");
    expect(claims[0].numbers).toEqual([{ value: 99.9, unit: "%" }]);
  });

  it("captures an explicit version", () => {
    const claims = extractClaims("Acme CLI v1.4 ships hot reload [p1].");
    expect(claims[0].version).toBe("1.4");
  });

  it("does not treat bare product-name numbers as measured quantities", () => {
    const claims = extractClaims("Acme CLI supports Windows 11 [p1].");
    expect(claims[0].kind).toBe("product");
    expect(claims[0].numbers).toEqual([]);
  });

  it("separates advice and opinion from checkable claims", () => {
    const claims = extractClaims(
      "Start by measuring p95 from the client. I think Acme is great. Is it fast?",
    );
    expect(claims).toEqual([]);
  });

  it("extracts hedged factual claims instead of dropping them (probably/maybe)", () => {
    expect(extractClaims("Probably Acme CLI installs in 45 seconds [p2].")).toHaveLength(1);
    expect(extractClaims("Maybe Acme CLI installs in 45 seconds [p2].")).toHaveLength(1);
  });

  it("still keeps advice and opinion out (zero-claim policy)", () => {
    expect(extractClaims("Start by measuring p95. I think Acme is great.")).toEqual([]);
  });

  it("captures a per-unit slash quantity like 0/month", () => {
    const claims = extractClaims("Acme CLI costs 0/month [p1].");
    expect(claims[0].kind).toBe("numerical");
    expect(claims[0].numbers).toEqual([{ value: 0, unit: "month" }]);
  });

  it("captures a currency amount like $5", () => {
    const claims = extractClaims("Acme CLI costs $5 [p1].");
    expect(claims[0].kind).toBe("numerical");
    expect(claims[0].numbers).toEqual([{ value: 5, unit: "$" }]);
  });

  it("captures a currency per-unit amount like $0/month", () => {
    const claims = extractClaims("Acme CLI costs $0/month [p1].");
    expect(claims[0].numbers).toEqual([{ value: 0, unit: "month" }]);
  });

  it("keeps a claim without citations enumerable (abstention happens later)", () => {
    const claims = extractClaims("Acme CLI supports Windows.");
    expect(claims).toHaveLength(1);
    expect(claims[0].citationIds).toEqual([]);
  });

  it("extracts one claim per sentence across a multi-sentence draft", () => {
    const claims = extractClaims("Acme CLI supports Windows 11 [p1]. It installs in 30 seconds [p2].");
    expect(claims).toHaveLength(2);
    expect(claims.map((c) => c.citationIds)).toEqual([["p1"], ["p2"]]);
  });

  it("extracts a hedged factual claim with an opinion prefix (I think … supports)", () => {
    const claims = extractClaims("I think Acme CLI supports Windows [p1].");
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({
      kind: "product",
      text: "I think Acme CLI supports Windows",
      citationIds: ["p1"],
    });
  });

  it("does not treat a predicate word after a bare number as a unit", () => {
    const claims = extractClaims("Windows 11 supports Acme CLI [p1].");
    expect(claims).toHaveLength(1);
    expect(claims[0].kind).toBe("product");
    expect(claims[0].numbers).toEqual([]);
  });

  it("assigns unique claim ids when splitting a multi-fact sentence", () => {
    const claims = extractClaims("Acme CLI installs in 30 seconds and supports Windows [p1].");
    expect(claims.map((c) => c.id)).toEqual(["c1", "c2"]);
  });
});

describe("verifyBrief — deterministic gates", () => {
  it("returns supported with an exact passageId + quote receipt", async () => {
    const result = await verifyBrief(baseInput());
    expect(result.claims).toHaveLength(1);
    const verdict = result.claims[0];
    expect(verdict.verdict).toBe("supported");
    expect(verdict.receipt).toEqual({
      passageId: "p1",
      quote: "Acme CLI supports Windows 11",
      canonicalUrl: "https://docs.acme.dev/cli/platforms",
    });
    expect(platformsPassage.text).toContain(verdict.receipt!.quote);
  });

  it("marks a claim without citations unverified", async () => {
    const result = await verifyBrief(baseInput({ draftText: "Acme CLI supports Windows 11." }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("missing-citation");
    expect(result.claims[0].receipt).toBeUndefined();
  });

  it("marks a citation that is not in the evidence set unverified", async () => {
    const result = await verifyBrief(baseInput({ draftText: "Acme CLI supports Windows 11 [p9]." }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("unknown-citation");
  });

  it("rejects cross-workspace passages without leaking their text", async () => {
    const foreign: EvidencePassage = {
      passageId: "p1",
      workspaceId: "ws-b",
      text: "PRIVATE TENANT B SECRET PRICING",
      effectiveDate: "2026-11-01",
    };
    const judge = mockJudge({ relation: "supports", passageId: "p1", quote: "PRIVATE" });
    const result = await verifyBrief(baseInput({ passages: [foreign], judge }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("out-of-scope");
    expect(result.claims[0].receipt).toBeUndefined();
    expect(JSON.stringify(result)).not.toContain("PRIVATE TENANT B SECRET");
    expect(judge.judge).not.toHaveBeenCalled();
  });

  it("rejects undated evidence (no recency promise without a date)", async () => {
    const { effectiveDate: _drop, ...undated } = platformsPassage;
    const result = await verifyBrief(baseInput({ passages: [undated as EvidencePassage] }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("undated-evidence");
  });

  it("rejects stale evidence beyond the freshness window", async () => {
    const stale = { ...platformsPassage, effectiveDate: "2024-01-01" };
    const result = await verifyBrief(baseInput({ passages: [stale] }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("stale-evidence");
  });

  it("accepts evidence inside a caller-supplied freshness window", async () => {
    const old = { ...platformsPassage, effectiveDate: "2026-01-01" };
    const result = await verifyBrief(baseInput({ passages: [old], maxAgeDays: 400 }));
    expect(result.claims[0].verdict).toBe("supported");
  });

  it("defaults the freshness window to MAX_EVIDENCE_AGE_DAYS", () => {
    expect(MAX_EVIDENCE_AGE_DAYS).toBe(180);
  });

  it("rejects a malformed effectiveDate as unverified (fail closed)", async () => {
    const malformed = { ...platformsPassage, effectiveDate: "not-a-date" };
    const result = await verifyBrief(baseInput({ passages: [malformed] }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("invalid-evidence-date");
  });

  it("rejects a future effectiveDate as unverified (fail closed)", async () => {
    const future = { ...platformsPassage, effectiveDate: "2030-01-01" };
    const result = await verifyBrief(baseInput({ passages: [future] }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("future-evidence-date");
  });

  it("rejects a version the cited evidence does not mention", async () => {
    const judge = mockJudge({ relation: "supports", passageId: "p1", quote: "ships hot reload" });
    const passages = [{ ...platformsPassage, text: "Acme CLI v1.2 ships hot reload." }];
    const result = await verifyBrief(
      baseInput({ draftText: "Acme CLI v1.4 ships hot reload [p1].", passages, judge }),
    );
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("version-mismatch");
    expect(judge.judge).not.toHaveBeenCalled();
  });

  it("rejects a numerical claim whose value differs from the evidence", async () => {
    const judge = mockJudge({ relation: "supports", passageId: "p2", quote: "45 seconds" });
    const passages = [{ ...installPassage, text: "Typical install completes in 45 seconds." }];
    const result = await verifyBrief(
      baseInput({ draftText: "Acme CLI installs in 30 seconds [p2].", passages, judge }),
    );
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("number-mismatch");
    expect(judge.judge).not.toHaveBeenCalled();
  });

  it("rejects a matching number with the wrong unit", async () => {
    const passages = [{ ...installPassage, text: "Typical install completes in 30 minutes." }];
    const result = await verifyBrief(
      baseInput({ draftText: "Acme CLI installs in 30 seconds [p2].", passages }),
    );
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("number-mismatch");
  });

  it("passes a matching number+unit to the judge and receipts the exact span", async () => {
    const judge = mockJudge({
      relation: "supports",
      passageId: "p2",
      quote: "install completes in 30 seconds",
    });
    const result = await verifyBrief(
      baseInput({ draftText: "Acme CLI installs in 30 seconds [p2].", passages: [installPassage], judge }),
    );
    expect(result.claims[0].verdict).toBe("supported");
    expect(result.claims[0].receipt?.quote).toBe("install completes in 30 seconds");
    expect(judge.judge).toHaveBeenCalledTimes(1);
    const judgeInput = judge.judge.mock.calls[0][0] as JudgeInput;
    expect(judgeInput.passages.map((p) => p.passageId)).toEqual(["p2"]);
  });
});

describe("verifyBrief — semantic judge adapter", () => {
  it("abstains per claim when no judge is available", async () => {
    const result = await verifyBrief(baseInput({ judge: undefined }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("judge-unavailable");
    expect(result.policy.decision).toBe("abstain");
  });

  it("fails closed when the judge throws", async () => {
    const judge: SemanticJudge = { judge: vi.fn(async () => { throw new Error("offline"); }) };
    const result = await verifyBrief(baseInput({ judge }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("judge-error");
  });

  it("rejects a fabricated quote that is not an exact substring", async () => {
    const judge = mockJudge({
      relation: "supports",
      passageId: "p1",
      quote: "Acme CLI supports every operating system",
    });
    const result = await verifyBrief(baseInput({ judge }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("fabricated-quote");
    expect(result.claims[0].receipt).toBeUndefined();
  });

  it("rejects a judge that cites a passage the draft did not cite", async () => {
    const judge = mockJudge({ relation: "supports", passageId: "p2", quote: "30 seconds" });
    const result = await verifyBrief(baseInput({ passages: [platformsPassage, installPassage], judge }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("judge-citation-out-of-scope");
  });

  it("renders contradicted with the refuting receipt (negation fixture)", async () => {
    const negated = { ...platformsPassage, text: "Acme CLI does not support Windows." };
    const judge = mockJudge({
      relation: "contradicts",
      passageId: "p1",
      quote: "does not support Windows",
    });
    const result = await verifyBrief(
      baseInput({ draftText: "Acme CLI supports Windows [p1].", passages: [negated], judge }),
    );
    expect(result.claims[0].verdict).toBe("contradicted");
    expect(result.claims[0].receipt).toMatchObject({
      passageId: "p1",
      quote: "does not support Windows",
    });
  });

  it("renders needs_narrowing with the judge's narrower wording (Chromium fixture)", async () => {
    const narrow = {
      ...platformsPassage,
      text: "Smoke tests passed on Chrome 130 and Edge 130.",
    };
    const judge = mockJudge({
      relation: "narrows",
      passageId: "p1",
      quote: "Smoke tests passed on Chrome 130 and Edge 130.",
      narrowedText: "Acme CLI was smoke-tested on Chrome 130 and Edge 130",
    });
    const result = await verifyBrief(
      baseInput({ draftText: "Acme CLI works on all Chromium browsers [p1].", passages: [narrow], judge }),
    );
    expect(result.claims[0].verdict).toBe("needs_narrowing");
    expect(result.claims[0].narrowedText).toBe(
      "Acme CLI was smoke-tested on Chrome 130 and Edge 130",
    );
    expect(result.claims[0].receipt?.passageId).toBe("p1");
  });

  it("renders unverified when the judge finds insufficient evidence (causality fixture)", async () => {
    const judge = mockJudge({
      relation: "insufficient",
      passageId: "p1",
      quote: "Acme CLI supports Windows 11",
    });
    const result = await verifyBrief(
      baseInput({ draftText: "Acme CLI causes zero downtime [p1].", judge }),
    );
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("insufficient-evidence");
  });

  it("fails closed on an unrecognized judge relation instead of crashing", async () => {
    const judge = mockJudge({
      relation: "validates" as unknown as JudgeResult["relation"],
      passageId: "p1",
      quote: "Acme CLI supports Windows 11",
    });
    const result = await verifyBrief(baseInput({ judge }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("invalid-judge-relation");
    expect(result.policy.decision).toBe("abstain");
  });

  it("rejects an empty quote instead of treating it as a substring match", async () => {
    const judge = mockJudge({ relation: "supports", passageId: "p1", quote: "" });
    const result = await verifyBrief(baseInput({ judge }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("empty-quote");
    expect(result.claims[0].receipt).toBeUndefined();
  });

  it("rejects a whitespace-only quote", async () => {
    const judge = mockJudge({ relation: "supports", passageId: "p1", quote: "   " });
    const result = await verifyBrief(baseInput({ judge }));
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("empty-quote");
  });
});

describe("verifyBrief — abstain/block policy gate", () => {
  it("shows receipts only when every claim is supported", async () => {
    const result = await verifyBrief(baseInput());
    expect(result.policy).toMatchObject({ decision: "show_receipts", blocked: false });
  });

  it("abstains when any claim is unverified", async () => {
    const judge: SemanticJudge = {
      judge: vi.fn(async ({ claim }: JudgeInput) =>
        claim.text.includes("insomnia")
          ? { relation: "insufficient" as const, passageId: "p1", quote: "Acme CLI supports Windows 11" }
          : { relation: "supports" as const, passageId: "p1", quote: "Acme CLI supports Windows 11" },
      ),
    };
    const result = await verifyBrief(
      baseInput({ draftText: "Acme CLI supports Windows 11 [p1]. It also cured my insomnia [p1].", judge }),
    );
    expect(result.claims.map((c) => c.verdict)).toEqual(["supported", "unverified"]);
    expect(result.policy.decision).toBe("abstain");
    expect(result.policy.blocked).toBe(true);
  });

  it("abstains when any claim is contradicted", async () => {
    const negated = { ...platformsPassage, text: "Acme CLI does not support Windows." };
    const judge = mockJudge({ relation: "contradicts", passageId: "p1", quote: "does not support Windows" });
    const result = await verifyBrief(
      baseInput({ draftText: "Acme CLI supports Windows [p1].", passages: [negated], judge }),
    );
    expect(result.policy.decision).toBe("abstain");
    expect(result.policy.blocked).toBe(true);
  });

  it("blocks a brief that still needs narrower wording", async () => {
    const judge = mockJudge({
      relation: "narrows",
      passageId: "p1",
      quote: "Acme CLI supports Windows 11",
      narrowedText: "Acme CLI supports Windows 11 (not all Windows versions)",
    });
    const result = await verifyBrief(baseInput({ judge }));
    expect(result.policy.decision).toBe("needs_narrowing");
    expect(result.policy.blocked).toBe(true);
  });

  it("treats an advice-only draft as carrying no claims", async () => {
    const result = await verifyBrief(baseInput({ draftText: "Start by measuring p95." }));
    expect(result.claims).toEqual([]);
    expect(result.policy.decision).toBe("show_receipts");
  });
});

describe("verifyBrief — hedged factual claims are verified, not dropped", () => {
  it("verifies a hedged factual claim against its evidence (not zero claims)", async () => {
    const passage = {
      ...installPassage,
      text: "Typical install completes in 45 seconds on a warm cache.",
    };
    const judge = mockJudge({
      relation: "supports",
      passageId: "p2",
      quote: "install completes in 45 seconds",
    });
    const result = await verifyBrief(
      baseInput({
        draftText: "Probably Acme CLI installs in 45 seconds [p2].",
        passages: [passage],
        judge,
      }),
    );
    expect(result.claims).toHaveLength(1);
    expect(result.claims[0].verdict).toBe("supported");
    expect(result.policy.decision).toBe("show_receipts");
  });

  it("gates a hedged factual claim whose number mismatches the evidence", async () => {
    const result = await verifyBrief(
      baseInput({
        draftText: "Probably Acme CLI installs in 45 seconds [p2].",
        passages: [installPassage],
      }),
    );
    expect(result.claims).toHaveLength(1);
    expect(result.claims[0].verdict).toBe("unverified");
    expect(result.claims[0].reasons).toContain("number-mismatch");
  });

  it("verifies a hedged factual claim with an opinion prefix (I think … supports)", async () => {
    const judge = mockJudge({
      relation: "supports",
      passageId: "p1",
      quote: "Acme CLI supports Windows 11",
    });
    const result = await verifyBrief(
      baseInput({
        draftText: "I think Acme CLI supports Windows [p1].",
        judge,
      }),
    );
    expect(result.claims).toHaveLength(1);
    expect(result.claims[0].verdict).toBe("supported");
    expect(result.policy.decision).toBe("show_receipts");
  });
});

describe("draft hash binding and reverifyAfterEdit", () => {
  it("binds the result to the exact draft text hash", async () => {
    const result = await verifyBrief(baseInput());
    expect(result.draftHash).toBe(hashDraft("Acme CLI supports Windows 11 [p1]."));
    expect(hashDraft("Acme CLI supports Windows 11 [p1]. ")).not.toBe(result.draftHash);
  });

  it("keeps receipts and skips the judge when the draft is unchanged", async () => {
    const input = baseInput();
    const first = await verifyBrief(input);
    const judge = input.judge as SemanticJudge & { judge: ReturnType<typeof vi.fn> };
    const again = await reverifyAfterEdit(first, input);
    expect(again).toBe(first);
    expect(judge.judge).toHaveBeenCalledTimes(1);
  });

  it("invalidates stale receipts when a factual edit changes the draft", async () => {
    const first = await verifyBrief(
      baseInput({ draftText: "Acme CLI installs in 30 seconds [p2].", passages: [installPassage],
        judge: mockJudge({ relation: "supports", passageId: "p2", quote: "install completes in 30 seconds" }) }),
    );
    expect(first.claims[0].verdict).toBe("supported");

    const edited = await reverifyAfterEdit(first, baseInput({
      draftText: "Acme CLI installs in 45 seconds [p2].",
      passages: [installPassage],
      judge: mockJudge({ relation: "supports", passageId: "p2", quote: "install completes in 30 seconds" }),
    }));
    expect(edited.draftHash).not.toBe(first.draftHash);
    expect(edited.claims[0].verdict).toBe("unverified");
    expect(edited.claims[0].reasons).toContain("number-mismatch");
    expect(edited.claims[0].receipt).toBeUndefined();
    expect(edited.policy.decision).toBe("abstain");
  });

  it("invalidates receipts when an edit drops the citation", async () => {
    const first = await verifyBrief(baseInput());
    const edited = await reverifyAfterEdit(first, baseInput({ draftText: "Acme CLI supports Windows 11." }));
    expect(edited.claims[0].verdict).toBe("unverified");
    expect(edited.claims[0].reasons).toContain("missing-citation");
  });
});
