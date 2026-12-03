import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CorrectionSubmitError,
  buildCorrectionRequest,
  correctionFailureMessage,
  emptyCorrection,
  nextComposerAction,
  submitCorrection,
  WorkflowComposerView,
  type CorrectionForm,
} from "@/app/workspace/composer";
import { LearnedFromYouPill } from "@/components/learned-from-you-pill";
import { WhyIStoppedCard } from "@/components/why-i-stopped-card";
import type { ContentRecommendation, ProvenanceCitation } from "@/lib/workflows/content-ledger";
import { WORKFLOWS } from "@/lib/workflows/catalog";
import {
  SKIP_REASONS,
  evaluateAbstentionGate,
  type GateConfig,
  type GateThreadInput,
} from "@/lib/gate/abstention-gate";
import { parseSafeHttpUrl } from "@/lib/ui/safe-http-url";
import {
  EXPLORATION_CHECK_LABEL,
  SKIP_REASON_LABELS,
  summarizeAbstentions,
  type AbstentionRecord,
} from "@/lib/workspace/abstention-summary";

/**
 * Slice A hero cards (docs/superpowers/plans/2026-12-03-workspace-hero-cards.md).
 *
 * Hard boundaries pinned here: gate errors are never shown as skips, every
 * rendered link is http(s)-only, and the founder correction reaches the ledger
 * through the real routes with no network and no provider call.
 */
function thread(overrides: Partial<GateThreadInput> = {}): GateThreadInput {
  return {
    platform: "reddit",
    community: "r/SaaS",
    threadId: "t3_abc123",
    title: "How do you keep tokens valid during a migration?",
    body: "We're moving auth providers and existing tokens keep expiring. Any concrete workaround?",
    author: "op_user",
    flair: null,
    opReplies: [],
    ageHours: 3,
    ...overrides,
  };
}

/** Enforce with the exploration slice off: the outcome is the raw gate decision. */
const RAW: GateConfig = { mode: "enforce", explorationRate: 0 };

/** Runs the real gate (no judge wired → zero model cost) and shapes the record the card receives. */
async function gated(input: GateThreadInput, config: GateConfig = RAW): Promise<AbstentionRecord> {
  const result = await evaluateAbstentionGate(input, config);
  return {
    platform: input.platform,
    community: input.community,
    threadId: input.threadId,
    title: input.title,
    result,
  };
}

describe("parseSafeHttpUrl", () => {
  it("accepts http(s) and returns the parsed URL the DOM will render", () => {
    expect(parseSafeHttpUrl("https://example.com/a?b=1")?.href).toBe(
      "https://example.com/a?b=1",
    );
    expect(parseSafeHttpUrl("http://example.com:8080/x")?.hostname).toBe("example.com");
    // Whitespace and case are normalized by the URL parser, never re-trimmed by hand.
    expect(parseSafeHttpUrl("  HTTPS://Example.com/x  ")?.href).toBe("https://example.com/x");
  });

  it.each([
    "javascript:alert(1)",
    " javascript:alert(1)",
    "java\nscript:alert(1)",
    "JAVASCRIPT:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "vbscript:msgbox(1)",
    "file:///etc/passwd",
    "mailto:founder@example.com",
    "//evil.example/x",
    "/relative/path",
    "https://user:secret@example.com/x",
    "https://user@example.com/x",
    "",
    "   ",
    "not a url",
  ])("blocks %j", (value) => {
    expect(parseSafeHttpUrl(value)).toBeNull();
  });

  it.each([undefined, null, 42, {}, ["https://example.com"]])("blocks non-string input %j", (value) => {
    expect(parseSafeHttpUrl(value)).toBeNull();
  });
});

describe("summarizeAbstentions", () => {
  it("groups held-back threads under the closed four reasons in SKIP_REASONS order", async () => {
    const summary = summarizeAbstentions([
      await gated(thread({ flair: "solved" })),
      await gated(thread({ threadId: "t3_stale", ageHours: 100 })),
      await gated(thread({ threadId: "t3_gone", body: "[removed]" })),
      await gated(thread({ threadId: "t3_hn", platform: "hn", community: "item" })),
      await gated(thread({ threadId: "t3_judged" }), {
        ...RAW,
        // Local test double at the judge seam: no live model call.
        judge: () => ({ decision: "skip", rationale: "The question is too vague to answer." }),
      }),
    ]);

    expect(summary.checked).toBe(5);
    expect(summary.skipTotal).toBe(5);
    expect(summary.skips.map((group) => group.reason)).toEqual([...SKIP_REASONS]);
    expect(summary.skips.map((group) => group.items.length)).toEqual([2, 1, 1, 1]);
    expect(summary.errors).toEqual([]);
    expect(summary.exploration).toEqual([]);

    const [answered, opening, nothingNew, evidence] = summary.skips;
    expect(answered.items.map((item) => item.rule)).toEqual(["solved_flair", "stale_reply_window"]);
    expect(opening.items[0]).toMatchObject({
      key: "reddit:r/SaaS:t3_gone",
      rule: "op_unavailable",
      reason: "no-concrete-opening",
    });
    expect(nothingNew.items[0].rule).toBe("hn_research_only");
    // A judge skip with no reason is filed as insufficient evidence, exactly as the gate filed it.
    expect(evidence.items[0]).toMatchObject({
      rule: "residual_judge",
      reason: "insufficient-evidence",
      rationale: "The question is too vague to answer.",
    });
  });

  it("never reports a gate error as a skip", async () => {
    const failed = await gated(thread({ threadId: "t3_404", loadError: "404 Not Found" }));
    const thrown = await gated(thread({ threadId: "t3_judge_down" }), {
      ...RAW,
      judge: () => {
        throw new Error("judge unavailable");
      },
    });
    const skipped = await gated(thread({ threadId: "t3_real_skip", flair: "solved" }));
    // Preconditions: these are real error outcomes from the gate, not hand-built.
    expect(failed.result.gateStatus).toBe("error");
    expect(thrown.result.gateStatus).toBe("error");

    const summary = summarizeAbstentions([failed, thrown, skipped]);

    expect(summary.errors.map((item) => [item.key, item.errorReason, item.rule])).toEqual([
      ["reddit:r/SaaS:t3_404", "404 Not Found", "thread_load_error"],
      ["reddit:r/SaaS:t3_judge_down", "judge unavailable", "residual_error"],
    ]);
    expect(summary.skipTotal).toBe(1);
    const heldBack = summary.skips.flatMap((group) => group.items.map((item) => item.key));
    expect(heldBack).toEqual(["reddit:r/SaaS:t3_real_skip"]);
  });

  it("keeps an exploration-slice would-skip out of the held-back tally, with the reason it would have had", async () => {
    const flagged = await gated(thread({ flair: "solved" }), {
      mode: "enforce",
      explorationRate: 1,
    });
    expect(flagged.result.explorationFlag).toBe(true);

    const summary = summarizeAbstentions([flagged]);

    expect(summary.exploration).toHaveLength(1);
    expect(summary.exploration[0]).toMatchObject({
      reason: "already-answered",
      rule: "solved_flair",
      title: "How do you keep tokens valid during a migration?",
    });
    expect(summary.skipTotal).toBe(0);
    expect(summary.skips.every((group) => group.items.length === 0)).toBe(true);
  });

  it("splits a default-rate batch into exploration checks and real skips with nothing lost or double-counted", async () => {
    // Default config in enforce mode: the permanent ~10% exploration slice.
    const records = await Promise.all(
      Array.from({ length: 60 }, (_, i) => gated(thread({ threadId: `t3_batch_${i}`, flair: "solved" }), { mode: "enforce" })),
    );

    const summary = summarizeAbstentions(records);

    expect(summary.checked).toBe(60);
    expect(summary.exploration.length + summary.skipTotal).toBe(60);
    // The slice is a real slice: some flagged, most still held back.
    expect(summary.exploration.length).toBeGreaterThan(0);
    expect(summary.exploration.length).toBeLessThan(60);
    const flaggedKeys = new Set(summary.exploration.map((item) => item.key));
    const skippedKeys = new Set(summary.skips.flatMap((group) => group.items.map((item) => item.key)));
    for (const record of records) {
      const key = `${record.platform}:${record.community}:${record.threadId}`;
      expect(flaggedKeys.has(key)).toBe(record.result.explorationFlag === true);
      expect(skippedKeys.has(key)).toBe(record.result.gateStatus === "skip");
    }
    expect(summary.skips.find((group) => group.reason === "already-answered")?.items).toHaveLength(summary.skipTotal);
  });

  it("does not count a shadow-mode would-skip as held back", async () => {
    // Shadow mode (the gate's default) surfaces would-skips; nothing was actually stopped.
    const shadow = await gated(thread({ flair: "solved" }), { mode: "shadow" });
    expect(shadow.result.shadowDecision).toBe("skip");

    const summary = summarizeAbstentions([shadow]);

    expect(summary.checked).toBe(1);
    expect(summary.skipTotal).toBe(0);
    expect(summary.exploration).toEqual([]);
    expect(summary.errors).toEqual([]);
  });

  it("files an out-of-enum skip reason under insufficient evidence instead of inventing a fifth bucket", () => {
    const base = { rationale: "", researchLinksOnly: false, mode: "enforce" as const, decision: "skip" as const, rule: "external" };
    const summary = summarizeAbstentions([
      { platform: "reddit", community: "r/SaaS", threadId: "t3_off", result: { ...base, gateStatus: "skip", reason: "boring" as never } },
      { platform: "reddit", community: "r/SaaS", threadId: "t3_null", result: { ...base, gateStatus: "skip", reason: null } },
    ]);

    expect(summary.skips.map((group) => group.reason)).toEqual([...SKIP_REASONS]);
    expect(summary.skips.find((group) => group.reason === "insufficient-evidence")?.items.map((item) => item.key))
      .toEqual(["reddit:r/SaaS:t3_off", "reddit:r/SaaS:t3_null"]);
    expect(summary.skipTotal).toBe(2);
  });

  it("returns an all-zero summary when nothing was checked", () => {
    const summary = summarizeAbstentions([]);
    expect(summary.checked).toBe(0);
    expect(summary.skipTotal).toBe(0);
    expect(summary.skips.map((group) => group.items)).toEqual([[], [], [], []]);
    expect(summary.errors).toEqual([]);
    expect(summary.exploration).toEqual([]);
  });

  it("labels every SkipReason with founder-facing copy and names the exploration check verbatim", () => {
    expect(Object.keys(SKIP_REASON_LABELS)).toEqual([...SKIP_REASONS]);
    expect(Object.values(SKIP_REASON_LABELS).every((label) => label.length > 0)).toBe(true);
    expect(EXPLORATION_CHECK_LABEL).toBe("Exploration check — did I miss this?");
  });
});

const renderCard = (records: readonly AbstentionRecord[]) =>
  renderToStaticMarkup(createElement(WhyIStoppedCard, { records }));

describe("WhyIStoppedCard", () => {
  it("is a labelled section that names each held-back reason with its count and threads", async () => {
    const html = renderCard([
      await gated(thread({ threadId: "t3_flair", flair: "solved", title: "Solved by flair" })),
      await gated(thread({ threadId: "t3_stale", ageHours: 100, title: "Too old to join" })),
      await gated(thread({ threadId: "t3_gone", body: "[removed]", title: "OP is gone" })),
    ]);

    // The section's accessible name resolves to its heading.
    const labelledBy = /<section[^>]*aria-labelledby="([^"]+)"/.exec(html)?.[1];
    expect(labelledBy).toBeDefined();
    expect(html).toMatch(new RegExp(`<h2[^>]*id="${labelledBy}"[^>]*>Why I stopped</h2>`));
    expect(html).toContain("3 threads checked · 3 held back");
    // Each reason names its count; reasons with no threads are not shown.
    expect(html).toMatch(/Already answered <[^>]+>\(2\)<\/span>/);
    expect(html).toMatch(/No concrete opening <[^>]+>\(1\)<\/span>/);
    expect(html).not.toContain("Not enough evidence");
    expect(html).not.toContain("Nothing new from you");
    // Every held-back thread is listed with why it was held back.
    for (const title of ["Solved by flair", "Too old to join", "OP is gone"]) {
      expect(html).toContain(title);
    }
    expect(html).toContain("Thread flair marks it resolved: solved.");
  });

  it("renders nothing when no threads were checked", () => {
    expect(renderCard([])).toBe("");
  });

  it("tells the founder nothing was held back when every thread was surfaced", async () => {
    const html = renderCard([
      await gated(thread({ threadId: "t3_open", title: "An open question" })),
    ]);
    expect(html).toContain("1 thread checked");
    expect(html).toContain("Nothing was held back");
    expect(html).not.toContain(EXPLORATION_CHECK_LABEL);
    expect(html).not.toContain("Couldn&#x27;t check");
  });

  it("highlights exploration-slice items under the verbatim check heading, apart from held-back threads", async () => {
    const flagged = await gated(
      thread({ threadId: "t3_flag", flair: "solved", title: "Kept for the exploration check" }),
      { mode: "enforce", explorationRate: 1 },
    );
    const held = await gated(thread({ threadId: "t3_skip", flair: "solved", title: "Really held back" }));

    const html = renderCard([flagged, held]);

    const checkAt = html.indexOf(`<h3 class="text-base font-semibold">${EXPLORATION_CHECK_LABEL}</h3>`);
    expect(checkAt).toBeGreaterThan(-1);
    // The flagged thread is listed under the check; the real skip stays with the held-back reasons.
    expect(html.indexOf("Kept for the exploration check")).toBeGreaterThan(checkAt);
    expect(html.indexOf("Really held back")).toBeLessThan(checkAt);
    expect(html.indexOf("Really held back")).toBeGreaterThan(-1);
    // The would-be reason travels with the flagged thread.
    expect(html).toContain("Would have been held back:");
    expect(html).toContain("Already answered");
    expect(html).toContain("1 held back");
    expect(html).toContain("1 kept for an exploration check");
  });

  it("lists gate errors as not skipped, with the failure reason, never under a skip reason", async () => {
    const failed = await gated(
      thread({ threadId: "t3_404", title: "Could not be loaded", loadError: "404 Not Found" }),
    );
    const held = await gated(thread({ threadId: "t3_skip", flair: "solved", title: "Really held back" }));

    const html = renderCard([failed, held]);

    const errorsAt = html.indexOf("Couldn&#x27;t check");
    expect(errorsAt).toBeGreaterThan(-1);
    expect(html.indexOf("Could not be loaded")).toBeGreaterThan(errorsAt);
    expect(html.indexOf("Really held back")).toBeLessThan(errorsAt);
    expect(html).toContain("404 Not Found");
    expect(html).toContain("were not skipped");
    // One held back, one not checked: the two counts never merge.
    expect(html).toContain("1 held back");
    expect(html).toContain("1 could not be checked");
  });

  it("escapes thread text instead of rendering it as markup", async () => {
    const html = renderCard([
      await gated(thread({ threadId: "t3_xss", flair: "solved", title: '<img src=x onerror="alert(1)">' })),
    ]);
    expect(html).not.toContain("<img");
    expect(html).toContain("&lt;img src=x onerror=");
  });

  it("stays pure JSX: no hero-card source has a raw-HTML escape hatch", () => {
    for (const file of [
      "components/why-i-stopped-card.tsx",
      "components/learned-from-you-pill.tsx",
      "app/workspace/composer.tsx",
    ]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toContain("dangerouslySetInnerHTML");
      expect(source, file).not.toContain("innerHTML");
    }
  });
});

const DEV_WORKSPACE_ID = "00000000-0000-4000-8000-000000000001";
const LEDGER_ID = "6d1c0f4a-1111-4222-8333-444455556666";

const correctionCitation: ProvenanceCitation = {
  kind: "correction",
  label: `Founder correction: Publish a migration checklist [ledger ${LEDGER_ID}]`,
  summary: "Publish a migration checklist for self-hosted teams",
  sourceUrl: "https://founder.example/editorial-plan",
  ledgerEntryId: LEDGER_ID,
};

const pivotCitation: ProvenanceCitation = {
  kind: "competitor_event",
  label: `Pivoted: A competitor published a release-notes guide [ledger ${LEDGER_ID}]`,
  summary: "A competitor published a release-notes guide",
  sourceUrl: "https://competitor.example/guide",
  ledgerEntryId: LEDGER_ID,
};

const renderPill = (citation: ProvenanceCitation) =>
  renderToStaticMarkup(createElement(LearnedFromYouPill, { citation }));

describe("LearnedFromYouPill", () => {
  it("marks a founder correction as learned from you, citing the ledger entry and a safe source link", () => {
    const html = renderPill(correctionCitation);
    expect(html).toContain("Learned from you");
    expect(html).not.toContain("Pivoted from ledger");
    expect(html).toContain(`[ledger ${LEDGER_ID}]`);
    expect(html).toContain(`<a href="https://founder.example/editorial-plan"`);
    // The link names its destination and says it opens in a new tab.
    expect(html).toContain(">founder.example<");
    expect(html).toContain("opens in a new tab");
    expect(html).toContain(`target="_blank"`);
    expect(html).toContain(`rel="noopener noreferrer"`);
    // The message above already is the founder's summary; the pill does not repeat it.
    expect(html).not.toContain("Publish a migration checklist for self-hosted teams");
  });

  it("marks a competitor pivot as pivoted from ledger and keeps the evidence summary", () => {
    const html = renderPill(pivotCitation);
    expect(html).toContain("Pivoted from ledger");
    expect(html).not.toContain("Learned from you");
    expect(html).toContain("A competitor published a release-notes guide");
    expect(html).toContain(`[ledger ${LEDGER_ID}]`);
    expect(html).toContain(`<a href="https://competitor.example/guide"`);
  });

  it.each([
    "javascript:alert(1)",
    " java\nscript:alert(1)",
    "data:text/html,<script>alert(1)</script>",
    "//evil.example/x",
    "https://user:secret@competitor.example/guide",
  ])("never turns %j into a link", (sourceUrl) => {
    const html = renderPill({ ...pivotCitation, sourceUrl });
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("href=");
    expect(html).not.toContain("javascript:");
    expect(html).not.toContain("evil.example");
    // The citation itself still stands: only the unsafe link is withheld.
    expect(html).toContain("Pivoted from ledger");
    expect(html).toContain(`[ledger ${LEDGER_ID}]`);
    expect(html).toContain("No safe source link");
  });

  it.each([
    ["HTTPS://Competitor.example/Guide", "https://competitor.example/Guide"],
    ["http://competitor.example/guide", "http://competitor.example/guide"],
  ])("renders the validated URL for %j, not the raw string", (sourceUrl, href) => {
    expect(renderPill({ ...pivotCitation, sourceUrl })).toContain(`<a href="${href}"`);
  });
});

describe("Door 3 recommendation provenance (real ledger, memory backend)", () => {
  beforeEach(() => {
    // Fresh module registry = a fresh in-memory ledger per test.
    vi.resetModules();
    vi.stubEnv("VANTAGE_BACKEND", "memory");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("carries the structured provenance and topic the pill and the correction form need", async () => {
    const { appendLedgerEntry } = await import("@/lib/ledger/store");
    const { recommendContent } = await import("@/lib/workflows/content-ledger");
    const event = appendLedgerEntry(DEV_WORKSPACE_ID, {
      kind: "competitor_event",
      topic: "Release Notes",
      writtenBy: "workflow:gtm",
      summary: "A competitor published a release-notes guide",
      sourceUrl: "https://competitor.example/guide",
    });

    const pivot = recommendContent(DEV_WORKSPACE_ID);
    expect(pivot.provenance).toEqual([{
      label: `Pivoted: ${event.summary} [ledger ${event.id}]`,
      sourceUrl: event.sourceUrl,
      ledgerEntryId: event.id,
      kind: "competitor_event",
      summary: event.summary,
    }]);
    expect(pivot.topic).toBe("release notes");
    expect(pivot.decisionId).toBeDefined();

    appendLedgerEntry(DEV_WORKSPACE_ID, {
      kind: "correction",
      topic: "Migration Checklists",
      writtenBy: "founder",
      summary: "Publish a migration checklist for self-hosted teams",
      sourceUrl: "https://founder.example/editorial-plan",
      supersedesId: pivot.decisionId,
    });
    const redirected = recommendContent(DEV_WORKSPACE_ID);
    expect(redirected.provenance[0]).toMatchObject({
      kind: "correction",
      ledgerEntryId: expect.any(String),
      summary: "Publish a migration checklist for self-hosted teams",
    });
    expect(redirected.message).toBe("Publish a migration checklist for self-hosted teams");
    expect(redirected.topic).toBe("migration checklists");
    expect(redirected.decisionId).toBeUndefined();
  });

  it("leaves topic and provenance empty on the zero-conflict baseline", async () => {
    const { recommendContent } = await import("@/lib/workflows/content-ledger");
    const baseline = recommendContent(DEV_WORKSPACE_ID);
    expect(baseline).toMatchObject({ action: "baseline", provenance: [] });
    expect(baseline.topic).toBeUndefined();
  });
});

const DECISION_ID = "11111111-1111-4111-8111-111111111111";

const pivot: ContentRecommendation = {
  action: "pivot",
  message: "For release notes, publish a troubleshooting guide focused on a specific reader problem.",
  ledgerConflicts: 1,
  provenance: [pivotCitation],
  topic: "release notes",
  decisionId: DECISION_ID,
};

const redirected: ContentRecommendation = {
  action: "pivot",
  message: correctionCitation.summary,
  ledgerConflicts: 0,
  provenance: [correctionCitation],
  topic: "migration checklists",
};

const baseline: ContentRecommendation = {
  action: "baseline",
  message: "Start with a practical guide that answers one specific reader question.",
  ledgerConflicts: 0,
  provenance: [],
};

const validForm: CorrectionForm = {
  topic: "Migration Checklists",
  summary: "Publish a migration checklist for self-hosted teams",
  sourceUrl: "https://founder.example/editorial-plan",
};

describe("buildCorrectionRequest", () => {
  it("builds a founder correction that supersedes the recommendation's decision", () => {
    const request = buildCorrectionRequest({
      workspaceId: DEV_WORKSPACE_ID,
      recommendation: pivot,
      form: {
        topic: "  Migration Checklists ",
        summary: "  Publish a migration checklist for self-hosted teams  ",
        sourceUrl: " HTTPS://Founder.example/Plan ",
      },
    });
    expect(request).toEqual({
      ok: true,
      body: {
        workspaceId: DEV_WORKSPACE_ID,
        kind: "correction",
        writtenBy: "founder",
        topic: "Migration Checklists",
        summary: "Publish a migration checklist for self-hosted teams",
        sourceUrl: "https://founder.example/Plan",
        supersedesId: DECISION_ID,
      },
    });
  });

  it.each([baseline, redirected])(
    "omits supersedesId when $action recommendation has no decision to supersede",
    (recommendation) => {
      const request = buildCorrectionRequest({ workspaceId: DEV_WORKSPACE_ID, recommendation, form: validForm });
      expect(request.ok).toBe(true);
      expect(request.ok && request.body).not.toHaveProperty("supersedesId");
    },
  );

  it.each([
    ["an empty topic", { ...validForm, topic: "   " }],
    ["an empty correction", { ...validForm, summary: "" }],
    ["a javascript: source link", { ...validForm, sourceUrl: "javascript:alert(1)" }],
    ["a data: source link", { ...validForm, sourceUrl: "data:text/html,x" }],
    ["a credentialed source link", { ...validForm, sourceUrl: "https://user:secret@example.com/x" }],
    ["a non-URL source link", { ...validForm, sourceUrl: "see my notes" }],
  ])("refuses %s before anything is sent", (_name, form) => {
    const request = buildCorrectionRequest({ workspaceId: DEV_WORKSPACE_ID, recommendation: pivot, form });
    expect(request.ok).toBe(false);
    expect(request.ok === false && request.error.length).toBeGreaterThan(0);
  });

  it("starts a correction from the recommendation's topic, or blank on the baseline", () => {
    expect(emptyCorrection(pivot)).toEqual({ topic: "release notes", summary: "", sourceUrl: "" });
    expect(emptyCorrection(baseline)).toEqual({ topic: "", summary: "", sourceUrl: "" });
    expect(emptyCorrection(null)).toEqual({ topic: "", summary: "", sourceUrl: "" });
  });
});

/** Routes a fetch to the real handlers on a fresh module registry (fresh in-memory ledger). */
async function routedFetch() {
  const ledger = await import("@/app/api/workspace/ledger/route");
  const orchestrator = await import("@/app/api/workspace/orchestrator/route");
  const calls: { path: string; init?: RequestInit }[] = [];
  const fetcher: typeof fetch = async (input, init) => {
    const url = new URL(String(input), "https://vantage.test");
    calls.push({ path: url.pathname, init });
    if (url.pathname === "/api/workspace/ledger") return ledger.POST(new Request(url, init));
    if (url.pathname === "/api/workspace/orchestrator") {
      return orchestrator.POST(new Request(url, init));
    }
    throw new Error(`unexpected request to ${url.pathname}`);
  };
  const tapDoor3 = () =>
    fetcher("/api/workspace/orchestrator", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId: DEV_WORKSPACE_ID, workflow: "content" }),
    });
  return { calls, fetcher, tapDoor3 };
}

const bodyOf = (call: { init?: RequestInit }) => JSON.parse(String(call.init?.body));

describe("submitCorrection (real routes, memory backend, no network)", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.stubEnv("VANTAGE_BACKEND", "memory");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("saves the correction, re-runs Door 3, and returns the redirect the founder sees next", async () => {
    const { appendLedgerEntry, readActiveLedger } = await import("@/lib/ledger/store");
    appendLedgerEntry(DEV_WORKSPACE_ID, {
      kind: "competitor_event",
      topic: "release notes",
      writtenBy: "workflow:gtm",
      summary: "A competitor published a release-notes guide",
      sourceUrl: "https://competitor.example/guide",
    });
    const { calls, fetcher, tapDoor3 } = await routedFetch();

    // The founder tapped "What should I publish this week?" and got a competitor pivot.
    const first = nextComposerAction(await (await tapDoor3()).json());
    if (first.kind !== "recommendation") throw new Error("Door 3 did not recommend");
    expect(first.recommendation.provenance[0].kind).toBe("competitor_event");
    calls.length = 0;

    const request = buildCorrectionRequest({
      workspaceId: DEV_WORKSPACE_ID,
      recommendation: first.recommendation,
      form: validForm,
    });
    if (!request.ok) throw new Error(request.error);
    const refreshed = await submitCorrection(fetcher, request.body);

    // Wiring: the ledger append comes first, then exactly what tapping Door 3 again sends.
    expect(calls.map((call) => [call.path, call.init?.method])).toEqual([
      ["/api/workspace/ledger", "POST"],
      ["/api/workspace/orchestrator", "POST"],
    ]);
    expect(bodyOf(calls[0])).toEqual({
      workspaceId: DEV_WORKSPACE_ID,
      kind: "correction",
      writtenBy: "founder",
      topic: "Migration Checklists",
      summary: "Publish a migration checklist for self-hosted teams",
      sourceUrl: "https://founder.example/editorial-plan",
      supersedesId: first.recommendation.decisionId,
    });
    expect(bodyOf(calls[1])).toEqual({ workspaceId: DEV_WORKSPACE_ID, workflow: "content" });

    // The ledger holds the founder's correction; the superseded decision is no longer active.
    expect(readActiveLedger(DEV_WORKSPACE_ID, { kind: "correction" })).toMatchObject([{
      writtenBy: "founder",
      topic: "migration checklists",
      supersedesId: first.recommendation.decisionId,
    }]);
    expect(readActiveLedger(DEV_WORKSPACE_ID, { kind: "decision" })).toEqual([]);

    // The redirect is immediate and is what Door 3 keeps answering afterwards.
    expect(refreshed).toMatchObject({
      message: "Publish a migration checklist for self-hosted teams",
      topic: "migration checklists",
      provenance: [{ kind: "correction" }],
    });
    const again = nextComposerAction(await (await tapDoor3()).json());
    expect(again).toEqual({ kind: "recommendation", recommendation: refreshed });
  });

  it("does not re-run Door 3 when the ledger rejects the correction", async () => {
    const { readActiveLedger } = await import("@/lib/ledger/store");
    const { calls, fetcher } = await routedFetch();

    const outcome = submitCorrection(fetcher, {
      workspaceId: DEV_WORKSPACE_ID,
      kind: "correction",
      writtenBy: "founder",
      topic: validForm.topic,
      summary: validForm.summary,
      sourceUrl: validForm.sourceUrl,
      // An id this workspace never recorded: the ledger refuses the supersession.
      supersedesId: crypto.randomUUID(),
    });
    await expect(outcome).rejects.toBeInstanceOf(CorrectionSubmitError);
    await expect(outcome).rejects.toMatchObject({ stage: "save" });

    expect(calls.map((call) => call.path)).toEqual(["/api/workspace/ledger"]);
    expect(readActiveLedger(DEV_WORKSPACE_ID)).toEqual([]);
  });

  it.each([
    ["a failed refresh", JSON.stringify({ error: "request_failed" }), 500],
    ["a refresh that dispatches instead of recommending", JSON.stringify({
      ok: true, workflow: "gtm", outcome: "dispatched", action: "first-scan", scan: { status: "queued" },
    }), 202],
  ])("reports %s after the ledger saved, instead of showing a stale recommendation", async (_name, refreshBody, status) => {
    const fetcher: typeof fetch = async (input) =>
      String(input).endsWith("/ledger")
        ? new Response("{}", { status: 201 })
        : new Response(refreshBody, { status });
    const outcome = submitCorrection(fetcher, {
      workspaceId: DEV_WORKSPACE_ID,
      kind: "correction",
      writtenBy: "founder",
      topic: validForm.topic,
      summary: validForm.summary,
      sourceUrl: validForm.sourceUrl,
    });
    await expect(outcome).rejects.toMatchObject({ stage: "refresh" });
  });
});

/** A correction form as the client wrapper prefills it for a competitor pivot. */
const idleCorrection = {
  form: emptyCorrection(pivot),
  state: "idle" as const,
  error: null as string | null,
  onEdit: () => {},
  onSubmit: () => {},
};

/** The same form once the founder has typed a redirect. */
const typedCorrection = { ...idleCorrection, form: validForm };

const renderComposer = (overrides: Partial<Parameters<typeof WorkflowComposerView>[0]> = {}) =>
  renderToStaticMarkup(
    createElement(WorkflowComposerView, {
      workflows: WORKFLOWS,
      state: "idle",
      note: null,
      onStart: () => {},
      ...overrides,
    }),
  );

describe("WorkflowComposerView hero cards", () => {
  it.each([
    [pivot, "Pivoted from ledger"],
    [redirected, "Learned from you"],
  ])("shows a $action recommendation with its provenance pill and an inline correction form", (recommendation, pill) => {
    const html = renderComposer({ recommendation, correction: idleCorrection });
    expect(html).toContain(recommendation.message);
    expect(html).toContain(pill);
    expect(html).toContain(`[ledger ${LEDGER_ID}]`);
    expect(html).toContain(`<a href="${recommendation.provenance[0].sourceUrl}"`);
    expect(html).not.toContain('role="alert"');
  });

  it("labels every correction field, ties each label to its control, and shows the prefilled topic", () => {
    const html = renderComposer({ recommendation: pivot, correction: idleCorrection });
    const formLabelledBy = /<form[^>]*aria-labelledby="([^"]+)"/.exec(html)?.[1];
    expect(html).toMatch(new RegExp(`<h3[^>]*id="${formLabelledBy}"[^>]*>Redirect this recommendation</h3>`));
    for (const [labelText, tag] of [["Topic", "input"], ["Your correction", "textarea"], ["Source link", "input"]] as const) {
      const id = new RegExp(`<label[^>]*for="([^"]+)"[^>]*>${labelText}</label>`).exec(html)?.[1];
      expect(id, labelText).toBeDefined();
      expect(html).toMatch(new RegExp(`<${tag}[^>]*id="${id}"`));
    }
    expect(html).toContain(`value="${pivot.topic}"`);
    expect(html).toContain(`value=""`);
    expect(html).toContain(">Save correction</button>");
  });

  it("renders what the founder typed", () => {
    const html = renderComposer({ recommendation: pivot, correction: typedCorrection });
    expect(html).toContain(`value="${validForm.topic}"`);
    expect(html).toContain(`value="${validForm.sourceUrl}"`);
    expect(html).toContain(`>${validForm.summary}</textarea>`);
  });

  it("never renders a raw provenance URL: javascript: is not a link", () => {
    const html = renderComposer({
      recommendation: { ...pivot, provenance: [{ ...pivotCitation, sourceUrl: "javascript:alert(1)" }] },
      correction: idleCorrection,
    });
    expect(html).not.toContain("<a ");
    expect(html).not.toContain("javascript:");
    expect(html).toContain("No safe source link");
  });

  it("renders no correction form while there is no recommendation", () => {
    const html = renderComposer();
    expect(html).not.toContain("<form");
    expect(html).not.toContain("Redirect this recommendation");
    expect(html).not.toContain('role="alert"');
  });

  it("shows a validation error as an alert without discarding the typed correction", () => {
    const html = renderComposer({
      recommendation: pivot,
      correction: { ...typedCorrection, state: "error", error: "The source link must be an http(s) URL." },
    });
    expect(html).toContain(`role="alert"`);
    expect(html).toContain("The source link must be an http(s) URL.");
    // The typed redirect survives the error: textarea value renders as content, input as a value attribute.
    expect(html).toContain(`>${validForm.summary}</textarea>`);
    expect(html).toContain(`value="${validForm.sourceUrl}"`);
  });

  it("tells the founder when the correction saved but the refresh failed", () => {
    expect(correctionFailureMessage(new CorrectionSubmitError("refresh"))).toContain(
      "Your correction is saved",
    );
    for (const error of [new CorrectionSubmitError("save"), new TypeError("network down")]) {
      expect(correctionFailureMessage(error)).toContain("Could not save your correction");
    }
  });

  it("disables the correction form while it is saving", () => {
    const html = renderComposer({ recommendation: pivot, correction: { ...idleCorrection, state: "saving" } });
    const submitAt = html.indexOf("Saving…");
    expect(submitAt).toBeGreaterThan(-1);
    expect(html.slice(html.lastIndexOf("<button", submitAt), submitAt)).toContain(`disabled=""`);
    expect(html.slice(html.lastIndexOf("<button", submitAt), submitAt)).toContain(`aria-busy="true"`);
  });

  it("announces the saved redirect", () => {
    const html = renderComposer({ recommendation: redirected, correction: { ...idleCorrection, state: "saved" } });
    expect(html).toMatch(/<p[^>]*role="status"[^>]*>[^<]*Saved/);
    expect(html).not.toContain('role="alert"');
  });
});
