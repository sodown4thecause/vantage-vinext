import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";

import {
  reverifyAfterEdit,
  verifyBrief,
  type EvidencePassage,
  type JudgeInput,
  type JudgeResult,
  type SemanticJudge,
  type VerifyBriefInput,
} from "@/lib/verification/claim-receipts";
import { buildClaimReceiptSpec } from "@/lib/verification/receipt-spec";
import { workspaceCatalog } from "@/lib/ui/catalog";

/**
 * Issue #88 wiring slice: the verifier from lib/verification/claim-receipts.ts
 * is already unit-tested; this file covers the pieces that connect it to the
 * app — the reply-brief server route (auth/workspace scoping), the constrained
 * json-render receipt display, the abstain/block policy surface, and recheck
 * after a copy edit. Offline by contract: a mocked judge, no network/db.
 */

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const OTHER_WORKSPACE_ID = "00000000-0000-4000-8000-000000000002";
const NOW = new Date("2026-12-01T00:00:00Z");

const platformsPassage: EvidencePassage = {
  passageId: "p1",
  workspaceId: DEV_WORKSPACE_ID,
  text: "Acme CLI supports Windows 11 and macOS 14.",
  canonicalUrl: "https://docs.acme.dev/cli/platforms",
  effectiveDate: "2026-11-01",
};

const installPassage: EvidencePassage = {
  passageId: "p2",
  workspaceId: DEV_WORKSPACE_ID,
  text: "Typical install completes in 30 seconds on a warm cache.",
  canonicalUrl: "https://docs.acme.dev/cli/install",
  effectiveDate: "2026-11-15",
};

function mockJudge(result: JudgeResult): SemanticJudge & { judge: ReturnType<typeof vi.fn> } {
  return { judge: vi.fn(async (_input: JudgeInput) => result) };
}

function baseInput(overrides: Partial<VerifyBriefInput> = {}): VerifyBriefInput {
  return {
    workspaceId: DEV_WORKSPACE_ID,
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

async function loadRoute() {
  return await import("@/app/api/workspace/reply-brief/route");
}

const post = (body: unknown) =>
  new Request("https://vantage.test/api/workspace/reply-brief", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const validBody = {
  workspaceId: DEV_WORKSPACE_ID,
  draftText: "Acme CLI supports Windows 11 [p1].",
  passages: [platformsPassage],
};

beforeEach(async () => {
  process.env.VANTAGE_BACKEND = "memory";
  vi.resetModules();
});

describe("POST /api/workspace/reply-brief — auth and workspace scoping", () => {
  it("400s an invalid body before touching authorization", async () => {
    const { POST } = await loadRoute();
    const invalid = [
      {},
      { ...validBody, workspaceId: "not-a-uuid" },
      { ...validBody, draftText: "   " },
      { ...validBody, draftText: "" },
      { ...validBody, passages: [{ passageId: "p1", workspaceId: DEV_WORKSPACE_ID }] }, // missing text
      { ...validBody, passages: "nope" },
    ];
    for (const body of invalid) {
      const res = await POST(post(body));
      expect(res.status, JSON.stringify(body).slice(0, 80)).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_request" });
    }
  });

  it("403s a workspace the caller cannot access", async () => {
    const { POST } = await loadRoute();
    const res = await POST(post({ ...validBody, workspaceId: OTHER_WORKSPACE_ID }));
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({ error: "forbidden" });
  });

  it("abstains (judge unavailable) and returns the full verification result", async () => {
    const { POST } = await loadRoute();
    const res = await POST(post(validBody));
    expect(res.status).toBe(200);
    const body = (await res.json()) as {
      draftHash: string;
      claims: { verdict: string; reasons: string[]; receipt?: unknown }[];
      policy: { decision: string; blocked: boolean };
    };
    expect(body.claims).toHaveLength(1);
    expect(body.claims[0].verdict).toBe("unverified");
    expect(body.claims[0].reasons).toContain("judge-unavailable");
    expect(body.claims[0].receipt).toBeUndefined();
    expect(body.policy).toEqual({ decision: "abstain", blocked: true, reasons: ["c1:unverified"] });
    expect(typeof body.draftHash).toBe("string");
  });

  it("rejects a cross-workspace passage without leaking its text (tenant isolation)", async () => {
    const foreign = {
      passageId: "p1",
      workspaceId: OTHER_WORKSPACE_ID,
      text: "PRIVATE TENANT B SECRET PRICING",
      effectiveDate: "2026-11-01",
    };
    const { POST } = await loadRoute();
    const res = await POST(post({ ...validBody, passages: [foreign] }));
    expect(res.status).toBe(200);
    const body = (await res.json()) as { claims: { verdict: string; reasons: string[]; receipt?: unknown }[] };
    expect(body.claims[0].verdict).toBe("unverified");
    expect(body.claims[0].reasons).toContain("out-of-scope");
    expect(body.claims[0].receipt).toBeUndefined();
    expect(JSON.stringify(body)).not.toContain("PRIVATE TENANT B SECRET");
  });
});

describe("claim receipt spec builder", () => {
  it("builds a ClaimReceipt per claim with the exact passageId + quote receipt", async () => {
    const result = await verifyBrief(baseInput());
    const spec = buildClaimReceiptSpec(result);
    expect(spec.root).toBe("receipts");
    expect(spec.elements.receipts.type).toBe("ClaimReceipts");
    expect(spec.elements.receipts.props).toMatchObject({ decision: "show_receipts", blocked: false });

    const claimKey = spec.elements.receipts.children[0];
    const claim = spec.elements[claimKey];
    expect(claim.type).toBe("ClaimReceipt");
    expect(claim.props).toMatchObject({
      claimId: "c1",
      verdict: "supported",
      passageId: "p1",
      quote: "Acme CLI supports Windows 11",
      canonicalUrl: "https://docs.acme.dev/cli/platforms",
    });
  });

  it("validates against the constrained workspace catalog", async () => {
    const result = await verifyBrief(baseInput());
    const spec = buildClaimReceiptSpec(result);
    expect(workspaceCatalog.validate(spec).success).toBe(true);
  });

  it("marks the brief blocked + abstained when any claim is contradicted or unverified", async () => {
    const negated = { ...platformsPassage, text: "Acme CLI does not support Windows." };
    const contradicted = await verifyBrief(
      baseInput({
        draftText: "Acme CLI supports Windows [p1].",
        passages: [negated],
        judge: mockJudge({ relation: "contradicts", passageId: "p1", quote: "does not support Windows" }),
      }),
    );
    const spec = buildClaimReceiptSpec(contradicted);
    expect(spec.elements.receipts.props).toMatchObject({ decision: "abstain", blocked: true });
    expect(spec.elements[spec.elements.receipts.children[0]].props.verdict).toBe("contradicted");
  });

  it("blocks a brief that needs narrower wording", async () => {
    const narrowed = await verifyBrief(
      baseInput({
        judge: mockJudge({
          relation: "narrows",
          passageId: "p1",
          quote: "Acme CLI supports Windows 11",
          narrowedText: "Acme CLI supports Windows 11 (not every Windows version)",
        }),
      }),
    );
    const spec = buildClaimReceiptSpec(narrowed);
    expect(spec.elements.receipts.props).toMatchObject({ decision: "needs_narrowing", blocked: true });
    expect(spec.elements[spec.elements.receipts.children[0]].props.narrowedText).toBe(
      "Acme CLI supports Windows 11 (not every Windows version)",
    );
  });

  it("renders an empty receipts container for an advice-only draft", async () => {
    const result = await verifyBrief(baseInput({ draftText: "Start by measuring p95." }));
    const spec = buildClaimReceiptSpec(result);
    expect(spec.elements.receipts.props).toMatchObject({ decision: "show_receipts", blocked: false });
    expect(spec.elements.receipts.children).toEqual([]);
  });
});

describe("claim receipt rendering", () => {
  it("renders verdict, passageId and exact quote for a supported claim", async () => {
    const { ClaimReceiptView } = await import("@/components/claim-receipt");
    const html = renderToStaticMarkup(
      createElement(ClaimReceiptView, {
        claimId: "c1",
        claimText: "Acme CLI supports Windows 11",
        verdict: "supported",
        passageId: "p1",
        quote: "Acme CLI supports Windows 11",
        canonicalUrl: "https://docs.acme.dev/cli/platforms",
        reasons: [],
        narrowedText: null,
      }),
    );
    expect(html).toContain("Supported");
    expect(html).toContain("p1");
    expect(html).toContain("Acme CLI supports Windows 11");
    expect(html).toContain("https://docs.acme.dev/cli/platforms");
  });

  it("renders the abstained + blocked banner when the brief is blocked", async () => {
    const { ClaimReceiptsView } = await import("@/components/claim-receipt");
    const html = renderToStaticMarkup(
      createElement(ClaimReceiptsView, { decision: "abstain", blocked: true }, null),
    );
    expect(html).toContain("Abstained");
    expect(html).toContain("Blocked");
    expect(html).toContain('role="alert"');
  });

  it("renders an unverified claim with its reason, not a receipt", async () => {
    const { ClaimReceiptView } = await import("@/components/claim-receipt");
    const html = renderToStaticMarkup(
      createElement(ClaimReceiptView, {
        claimId: "c1",
        claimText: "Acme CLI supports Windows 11",
        verdict: "unverified",
        passageId: null,
        quote: null,
        canonicalUrl: null,
        reasons: ["judge-unavailable"],
        narrowedText: null,
      }),
    );
    expect(html).toContain("Unverified");
    expect(html).toContain("judge-unavailable");
    expect(html).not.toContain("Receipt:");
  });
});

describe("recheck after copy edit", () => {
  it("keeps receipts for an unchanged draft and invalidates them on a factual edit", async () => {
    const judge = mockJudge({ relation: "supports", passageId: "p2", quote: "install completes in 30 seconds" });
    const input = baseInput({
      draftText: "Acme CLI installs in 30 seconds [p2].",
      passages: [installPassage],
      judge,
    });
    const first = await verifyBrief(input);
    expect(first.policy.decision).toBe("show_receipts");

    const unchanged = await reverifyAfterEdit(first, input);
    expect(unchanged).toBe(first);
    expect(judge.judge).toHaveBeenCalledTimes(1);

    const edited = await reverifyAfterEdit(
      first,
      baseInput({
        draftText: "Acme CLI installs in 45 seconds [p2].",
        passages: [installPassage],
        judge,
      }),
    );
    expect(edited.draftHash).not.toBe(first.draftHash);
    expect(edited.policy).toMatchObject({ decision: "abstain", blocked: true });
    const spec = buildClaimReceiptSpec(edited);
    expect(spec.elements.receipts.props).toMatchObject({ decision: "abstain", blocked: true });
    expect(spec.elements[spec.elements.receipts.children[0]].props.verdict).toBe("unverified");
    expect(spec.elements[spec.elements.receipts.children[0]].props.quote).toBeNull();
  });
});
