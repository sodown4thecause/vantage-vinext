import { afterEach, expect, it, vi } from "vitest";
import type { LedgerEntry } from "@/lib/ledger/types";
import type { ContentRecommendation } from "@/lib/workflows/content-ledger";
import { DEV_WORKSPACE_ID as workspaceId } from "@/lib/workspace/access";

function post(path: string, body: object) {
  return new Request(`https://vantage.test/api/workspace/${path}`, {
    method: "POST",
    body: JSON.stringify({ workspaceId, ...body }),
  });
}

afterEach(() => vi.unstubAllEnvs());

it("reads GTM evidence before recommending and honors a founder redirect on the next run", async () => {
  vi.stubEnv("VANTAGE_BACKEND", "memory");
  const ledger = await import("@/app/api/workspace/ledger/route");
  const orchestrator = await import("@/app/api/workspace/orchestrator/route");
  const eventInput = {
    topic: "release notes",
    kind: "competitor_event",
    writtenBy: "workflow:gtm",
    summary: "A competitor published a release-notes guide",
    sourceUrl: "https://competitor.example/guide",
  };
  const seed = await ledger.POST(post("ledger", eventInput));
  expect(seed.status).toBe(201);
  const { entry: event } = await seed.json() as { entry: LedgerEntry };

  const run = async (topic?: string) => {
    const response = await orchestrator.POST(post("orchestrator", { workflow: "content", topic }));
    expect(response.status).toBe(200);
    const body = await response.json() as { recommendation: ContentRecommendation };
    expect(body).toMatchObject({ ok: true, workflow: "content", outcome: "recommended" });
    return body.recommendation;
  };
  expect(await run("onboarding")).toMatchObject({ action: "baseline", ledgerConflicts: 0, provenance: [] });
  const pivot = await run(" Release Notes ");
  expect(pivot).toMatchObject({
    action: "pivot",
    provenance: [{
      label: `Pivoted: ${event.summary} [ledger ${event.id}]`,
      ledgerEntryId: event.id,
      sourceUrl: event.sourceUrl,
    }],
  });

  // Retrying Door 3 against the same active competitor_event is idempotent:
  // reuses the existing active decisionId instead of appending a duplicate row.
  const retryPivot = await run("release notes");
  expect(retryPivot.decisionId).toBe(pivot.decisionId);

  const decisions = await ledger.GET(new Request(
    `https://vantage.test/api/workspace/ledger?workspaceId=${workspaceId}&kind=decision&topic=release%20notes`,
  ));
  const { entries } = await decisions.json() as { entries: LedgerEntry[] };
  expect(entries).toHaveLength(1);
  expect(entries).toMatchObject([{
    id: pivot.decisionId, writtenBy: "workflow:content", evidenceRefId: event.id,
  }]);

  const correctionRes = await ledger.POST(post("ledger", {
    kind: "correction",
    topic: "migration checklists",
    writtenBy: "founder",
    summary: "Publish a migration checklist for self-hosted teams",
    sourceUrl: "https://founder.example/editorial-plan",
    supersedesId: pivot.decisionId,
  }));
  expect(correctionRes.status).toBe(201);
  const { entry: correction } = await correctionRes.json() as { entry: LedgerEntry };
  const redirected = await run("release notes");
  expect(redirected.message).toContain(correction.summary);
  expect(redirected.provenance).toMatchObject([{
    ledgerEntryId: correction.id, sourceUrl: correction.sourceUrl,
  }]);
  expect((await run()).provenance[0].ledgerEntryId).toBe(correction.id);
});

it("keeps the Door 3 recommendation and its citation available to the composer", async () => {
  const { nextComposerAction } = await import("@/app/workspace/composer");
  const recommendation = {
    action: "pivot" as const,
    message: "Publish a troubleshooting guide.",
    ledgerConflicts: 1,
    provenance: [{
      label: "Pivoted: Competitor launched a guide [ledger entry-1]",
      ledgerEntryId: "entry-1",
      sourceUrl: "https://competitor.example/guide",
      kind: "competitor_event" as const,
      summary: "Competitor launched a guide",
    }],
  };
  expect(nextComposerAction({ ok: true, workflow: "content", outcome: "recommended", recommendation }))
    .toEqual({ kind: "recommendation", recommendation });
});
