import { describe, expect, it } from "vitest";
import { getTableColumns } from "drizzle-orm";

import { billingSubscriptions } from "@/lib/db/schema";
import { dryRunOpenNextMigration, reconcileOpenNextMigration } from "@/lib/migration/opennext-crosswalk";

const W1 = "10000000-0000-4000-8000-000000000001";
const W2 = "10000000-0000-4000-8000-000000000002";
const W3 = "10000000-0000-4000-8000-000000000003";
const D1 = "20000000-0000-4000-8000-000000000001";
const D2 = "20000000-0000-4000-8000-000000000002";
const O1 = "30000000-0000-4000-8000-000000000001";
const L1 = "40000000-0000-4000-8000-000000000001";
const CREATED = "2026-11-01T00:00:00.000Z";
const AS_OF = "2026-12-01T00:00:00.000Z";

function subscription() {
  return {
    id: "polar-sub-a", userId: "user-a", polarCustomerId: "polar-customer-a",
    productId: "polar-product-original", plan: "pro" as string | null, status: "active",
    cancelAtPeriodEnd: true, currentPeriodEnd: "2026-11-30T00:00:00.000Z",
    endedAt: null as string | null, polarModifiedAt: CREATED, createdAt: CREATED, updatedAt: CREATED,
  };
}

function fixture() {
  return {
    users: [
      { id: "user-a", name: "Example A", email: "a@example.invalid", emailVerified: true, image: null, createdAt: CREATED, updatedAt: CREATED },
      { id: "user-b", name: "Example B", email: "b@example.invalid", emailVerified: false, image: null, createdAt: CREATED, updatedAt: CREATED },
    ],
    subscriptions: [],
    workspaces: [
      { id: W1, name: "Project A", ownerUserId: "user-a", plan: "free", createdAt: CREATED },
      { id: W2, name: "Project B", ownerUserId: "user-b", plan: "free", createdAt: CREATED },
    ],
  };
}

function documentRow(overrides: Record<string, unknown> = {}) {
  return {
    id: D1, workspaceId: W1, platform: "hn", urlCanonical: "https://example.invalid/item/1",
    authorRef: "author-a" as string | null, title: "Example thread" as string | null,
    postedAt: CREATED as string | null, contentMd: "Sanitized body text.", contentHash: "hash-1",
    collectedAt: CREATED, createdAt: CREATED, ...overrides,
  };
}

function opportunityRow(overrides: Record<string, unknown> = {}) {
  return {
    id: O1, workspaceId: W1, status: "opportunity", title: "Example opportunity",
    summary: "Sanitized summary", whyItMatters: "", whyNow: "", recommendedAction: "",
    confidence: 0.5, urgency: 0.5, score: 0.5, coverage: "unknown",
    clusterKey: "cluster-1", createdAt: CREATED, updatedAt: CREATED, ...overrides,
  };
}

function linkRow(overrides: Record<string, unknown> = {}) {
  return { id: L1, workspaceId: W1, opportunityId: O1, documentId: D1, createdAt: CREATED, ...overrides };
}

function savedFixture() {
  return {
    ...fixture(),
    opportunities: [opportunityRow()],
    documents: [documentRow()],
    opportunityEvidence: [linkRow()],
  };
}

describe("offline OpenNext migration crosswalk", () => {
  it("preserves identity and project/workspace IDs without mutating the export", () => {
    const source = fixture();
    const before = structuredClone(source);
    const result = dryRunOpenNextMigration(source, { asOf: AS_OF });
    expect(result.mode).toBe("dry-run");
    expect(result.snapshot.users).toEqual(source.users);
    expect(result.snapshot.workspaces[0]).toEqual({
      id: W1, name: "Project A", slug: `opennext-${W1}`, plan: "free", createdAt: CREATED,
    });
    expect(result.snapshot.members).toContainEqual({
      workspaceId: W1, userId: "user-a", role: "owner", createdAt: CREATED,
    });
    expect(result.counts.users).toEqual({ input: 2, unique: 2, duplicates: 0, created: 2, unchanged: 0 });
    expect(result.reauthRequired).toBe(true);
    expect(source).toEqual(before);
  });

  it("normalizes mixed-case emails to lowercase for Better Auth OTP lookup", () => {
    const source = fixture();
    source.users[0].email = "Mixed.Case@Example.invalid";
    const before = structuredClone(source);
    const result = dryRunOpenNextMigration(source, { asOf: AS_OF });
    expect(result.snapshot.users[0]).toEqual({ ...before.users[0], email: "mixed.case@example.invalid" });
    expect(source).toEqual(before);
  });

  it("makes identical duplicates and repeated dry-run application no-ops", () => {
    const source = fixture();
    source.users.push({ ...source.users[0] });
    source.workspaces.push({ ...source.workspaces[0] });
    const first = dryRunOpenNextMigration(source, { asOf: AS_OF });
    const retry = dryRunOpenNextMigration(source, { asOf: AS_OF, existing: first.snapshot });
    expect(first.counts.users).toEqual({ input: 3, unique: 2, duplicates: 1, created: 2, unchanged: 0 });
    expect(retry.snapshot).toEqual(first.snapshot);
    expect(retry.counts.users).toEqual({ input: 3, unique: 2, duplicates: 1, created: 0, unchanged: 2 });
    expect(retry.changes.every((change) => change.action === "unchanged")).toBe(true);
    expect(dryRunOpenNextMigration({
      ...source, users: [...source.users].reverse(), workspaces: [...source.workspaces].reverse(),
    }, { asOf: AS_OF })).toEqual(first);
  });

  it("reconciles missing, unexpected and changed records even when counts agree", () => {
    const expected = dryRunOpenNextMigration(fixture(), { asOf: AS_OF }).snapshot;
    const actual = structuredClone(expected);
    actual.users[0].name = "Changed";
    actual.users[1].id = "replacement";
    const report = reconcileOpenNextMigration(expected, actual);
    expect(report.ok).toBe(false);
    expect(report.differences).toEqual(expect.arrayContaining([
      { entity: "users", id: "user-a", kind: "changed" },
      { entity: "users", id: "user-b", kind: "missing" },
      { entity: "users", id: "replacement", kind: "unexpected" },
    ]));
    expect(reconcileOpenNextMigration(expected, expected)).toEqual({ ok: true, differences: [] });
  });

  it.each(["duplicate-id", "email-collision", "orphan-owner", "multiple-workspaces", "unknown-field"])(
    "rejects %s rather than merging or leaking identity data",
    (scenario) => {
      const source = fixture();
      if (scenario === "duplicate-id") source.users.push({ ...source.users[0], email: "secret@example.invalid" });
      if (scenario === "email-collision") source.users[1].email = "A@example.invalid";
      if (scenario === "orphan-owner") source.workspaces[0].ownerUserId = "missing";
      if (scenario === "multiple-workspaces") source.workspaces[1].ownerUserId = "user-a";
      if (scenario === "unknown-field") Object.assign(source.users[0], { password: "must-not-be-exported" });
      expect(() => dryRunOpenNextMigration(source, { asOf: AS_OF })).toThrow(/migration:/);
      try { dryRunOpenNextMigration(source, { asOf: AS_OF }); } catch (error) {
        expect(String(error)).not.toMatch(/secret@example|must-not-be-exported/);
      }
    },
  );

  it("never overwrites a divergent existing row or silently reparents a workspace", () => {
    const source = fixture();
    const existing = dryRunOpenNextMigration(source, { asOf: AS_OF }).snapshot;
    const before = structuredClone(existing);
    source.workspaces[0].name = "Different project";
    expect(() => dryRunOpenNextMigration(source, { asOf: AS_OF, existing })).toThrow(/conflict/);
    expect(existing).toEqual(before);
    source.workspaces[0].name = "Project A";
    existing.members[0].userId = "user-b";
    expect(() => dryRunOpenNextMigration(source, { asOf: AS_OF, existing })).toThrow(/migration:/);
  });

  it("preserves unrelated existing rows rather than deleting them", () => {
    const source = fixture();
    const existing = dryRunOpenNextMigration(source, { asOf: AS_OF }).snapshot;
    const subset = { ...source, users: [source.users[0]], workspaces: [source.workspaces[0]] };
    expect(dryRunOpenNextMigration(subset, { asOf: AS_OF, existing }).snapshot).toEqual(existing);
  });

  it.each([
    ["active", null, "pro"],
    ["trialing", null, "pro"],
    ["past_due", null, "pro"],
    ["canceled", null, "free"],
    ["unpaid", null, "free"],
    ["active", AS_OF, "free"],
    ["active", "2026-12-02T00:00:00.000Z", "pro"],
  ])("matches legacy %s entitlement at a fixed clock, endedAt=%s", (status, endedAt, effectivePlan) => {
    const sub = { ...subscription(), status, endedAt };
    const result = dryRunOpenNextMigration({ ...fixture(), subscriptions: [sub] }, { asOf: AS_OF });
    expect(result.snapshot.billingSubscriptions).toEqual([{ ...sub, workspaceId: W1, trialEnd: null }]);
    expect(result.snapshot.entitlements).toContainEqual({
      workspaceId: W1, userId: "user-a", effectivePlan, asOf: AS_OF,
      subscriptionIds: effectivePlan === "pro" ? ["polar-sub-a"] : [],
      operatorGranted: false,
    });
    // A snapshot of paid access must not become an irrevocable runtime plan flag.
    expect(result.snapshot.workspaces[0].plan).toBe("free");
    expect(result.blockers).toContain("billing-runtime");
  });

  it("preserves operator grants and never infers a plan from a product ID", () => {
    const source = fixture();
    source.workspaces[1].plan = "pro";
    const result = dryRunOpenNextMigration({
      ...source, subscriptions: [{ ...subscription(), plan: null }],
    }, { asOf: AS_OF });
    expect(result.snapshot.entitlements.map((row) => row.effectivePlan)).toEqual(["free", "pro"]);
    expect(result.snapshot.entitlements[1].operatorGranted).toBe(true);
    // Free-pilot safety: the operator grant lives only in the entitlements retention record.
    expect(result.snapshot.workspaces[1].plan).toBe("free");
    expect(result.blockers).toContain("billing-runtime");
  });

  it("rejects orphan subscriptions and a Polar customer associated with two users", () => {
    expect(() => dryRunOpenNextMigration({
      ...fixture(), subscriptions: [{ ...subscription(), userId: "missing" }],
    }, { asOf: AS_OF })).toThrow(/migration:/);
    expect(() => dryRunOpenNextMigration({
      ...fixture(), subscriptions: [subscription(), { ...subscription(), id: "polar-sub-b", userId: "user-b" }],
    }, { asOf: AS_OF })).toThrow(/migration:/);
  });

  it("does not replace a newer subscription snapshot with a stale or changed retry", () => {
    const source = { ...fixture(), subscriptions: [subscription()] };
    const existing = dryRunOpenNextMigration(source, { asOf: AS_OF }).snapshot;
    expect(dryRunOpenNextMigration(source, { asOf: AS_OF, existing }).snapshot).toEqual(existing);
    source.subscriptions[0].polarModifiedAt = "2026-10-01T00:00:00.000Z";
    expect(() => dryRunOpenNextMigration(source, { asOf: AS_OF, existing })).toThrow(/conflict/);
  });

  it("maps saved opportunities and evidence with stable IDs and workspace scoping", () => {
    const source = savedFixture();
    const before = structuredClone(source);
    const result = dryRunOpenNextMigration(source, { asOf: AS_OF });
    expect(result.snapshot.evidence).toEqual([{
      id: D1, workspaceId: W1, source: "hn", externalId: D1,
      url: "https://example.invalid/item/1", author: "author-a", title: "Example thread",
      body: "Sanitized body text.", publishedAt: CREATED, contentHash: "hash-1", createdAt: CREATED,
    }]);
    expect(result.snapshot.opportunities).toEqual([opportunityRow()]);
    expect(result.snapshot.opportunityEvidence).toEqual([linkRow()]);
    expect(result.counts.documents).toEqual({ input: 1, unique: 1, duplicates: 0, created: 1, unchanged: 0 });
    expect(result.blockers).toContain("opportunity-schema");
    expect(dryRunOpenNextMigration(fixture(), { asOf: AS_OF }).blockers).toEqual([]);
    expect(source).toEqual(before);
  });

  it("makes duplicate saved-data retries no-ops without deleting unrelated rows", () => {
    const source = savedFixture();
    source.documents.push(documentRow());
    source.opportunities.push(opportunityRow());
    source.opportunityEvidence.push(linkRow());
    const first = dryRunOpenNextMigration(source, { asOf: AS_OF });
    const retry = dryRunOpenNextMigration(source, { asOf: AS_OF, existing: first.snapshot });
    expect(first.counts.documents).toEqual({ input: 2, unique: 1, duplicates: 1, created: 1, unchanged: 0 });
    expect(retry.snapshot).toEqual(first.snapshot);
    expect(retry.changes.every((change) => change.action === "unchanged")).toBe(true);
    const subset = { ...source, documents: [], opportunities: [], opportunityEvidence: [] };
    expect(dryRunOpenNextMigration(subset, { asOf: AS_OF, existing: first.snapshot }).snapshot)
      .toEqual(first.snapshot);
  });

  it("keeps existing evidence rows without a URL importable", () => {
    const existing = dryRunOpenNextMigration(savedFixture(), { asOf: AS_OF }).snapshot;
    existing.evidence[0].url = null;
    const subset = { ...fixture(), documents: [], opportunities: [], opportunityEvidence: [] };
    const result = dryRunOpenNextMigration(subset, { asOf: AS_OF, existing });
    expect(result.snapshot.evidence).toEqual(existing.evidence);
  });

  it.each(["link-workspace", "document-workspace"])(
    "rejects cross-tenant evidence attachment (%s mismatch) without leaking content",
    (scenario) => {
      const source = savedFixture();
      if (scenario === "link-workspace") source.opportunityEvidence[0] = linkRow({ workspaceId: W2 });
      if (scenario === "document-workspace") {
        source.documents.push(documentRow({ id: D2, workspaceId: W2 }));
        source.opportunityEvidence[0] = linkRow({ documentId: D2 });
      }
      expect(() => dryRunOpenNextMigration(source, { asOf: AS_OF })).toThrow(/cross-tenant/);
      try { dryRunOpenNextMigration(source, { asOf: AS_OF }); } catch (error) {
        expect(String(error)).not.toMatch(/Sanitized body text|example\.invalid/);
      }
    },
  );

  it.each(["opportunity", "document", "link-opportunity", "link-document"])(
    "rejects orphan %s records",
    (scenario) => {
      const source = savedFixture();
      if (scenario === "opportunity") source.opportunities[0] = opportunityRow({ workspaceId: W3 });
      if (scenario === "document") source.documents[0] = documentRow({ workspaceId: W3 });
      if (scenario === "link-opportunity") source.opportunityEvidence[0] = linkRow({ opportunityId: W3 });
      if (scenario === "link-document") source.opportunityEvidence[0] = linkRow({ documentId: W3 });
      expect(() => dryRunOpenNextMigration(source, { asOf: AS_OF })).toThrow(/orphan/);
    },
  );

  it.each([
    ["cluster-key", /cluster conflict/],
    ["document-hash", /document identity conflict/],
    ["link-pair", /duplicate evidence link/],
  ])("rejects duplicate %s identity carried by different IDs", (scenario, reason) => {
      const source = savedFixture();
      if (scenario === "cluster-key") source.opportunities.push(opportunityRow({ id: W3 }));
      if (scenario === "document-hash") source.documents.push(documentRow({ id: D2 }));
      if (scenario === "link-pair") source.opportunityEvidence.push(linkRow({ id: W3 }));
      expect(() => dryRunOpenNextMigration(source, { asOf: AS_OF })).toThrow(reason);
    },
  );

  it("never overwrites a divergent existing evidence row on retry", () => {
    const source = savedFixture();
    const existing = dryRunOpenNextMigration(source, { asOf: AS_OF }).snapshot;
    const before = structuredClone(existing);
    source.documents[0].contentMd = "Different body.";
    expect(() => dryRunOpenNextMigration(source, { asOf: AS_OF, existing })).toThrow(/conflict/);
    expect(existing).toEqual(before);
  });

  it("reconciles saved-data drift even when totals agree", () => {
    const expected = dryRunOpenNextMigration(savedFixture(), { asOf: AS_OF }).snapshot;
    const actual = structuredClone(expected);
    actual.evidence[0].body = "Changed body.";
    actual.opportunities[0].status = "ignore";
    const report = reconcileOpenNextMigration(expected, actual);
    expect(report.ok).toBe(false);
    expect(report.differences).toEqual(expect.arrayContaining([
      { entity: "evidence", id: D1, kind: "changed" },
      { entity: "opportunities", id: O1, kind: "changed" },
    ]));
  });

  it("reports the failing record path without leaking values", () => {
    const source = savedFixture();
    source.documents[0].postedAt = "not-a-timestamp";
    expect(() => dryRunOpenNextMigration(source, { asOf: AS_OF }))
      .toThrow(/documents\.0\.postedAt/);
    try { dryRunOpenNextMigration(source, { asOf: AS_OF }); } catch (error) {
      expect(String(error)).not.toMatch(/not-a-timestamp|Sanitized body text|example\.invalid/);
    }
  });
  it("rejects a subscription whose owner has no workspace to land in", () => {
    const source = fixture();
    source.workspaces = [source.workspaces[0]];
    expect(() => dryRunOpenNextMigration({
      ...source, subscriptions: [{ ...subscription(), userId: "user-b" }],
    }, { asOf: AS_OF })).toThrow(/orphan subscription/);
  });

  it("makes billing-subscription retries no-ops without deleting unrelated rows", () => {
    const source = { ...fixture(), subscriptions: [subscription()] };
    const first = dryRunOpenNextMigration(source, { asOf: AS_OF });
    expect(first.counts.subscriptions).toEqual({ input: 1, unique: 1, duplicates: 0, created: 1, unchanged: 0 });
    const retry = dryRunOpenNextMigration(source, { asOf: AS_OF, existing: first.snapshot });
    expect(retry.snapshot).toEqual(first.snapshot);
    expect(retry.counts.subscriptions.created).toBe(0);
    expect(retry.counts.subscriptions.unchanged).toBe(1);
  });

  it("projects subscriptions into exactly the billing_subscriptions columns", () => {
    const result = dryRunOpenNextMigration(
      { ...fixture(), subscriptions: [subscription()] },
      { asOf: AS_OF },
    );
    const projected = Object.keys(result.snapshot.billingSubscriptions[0]).sort();
    const columns = Object.keys(getTableColumns(billingSubscriptions)).sort();
    expect(projected).toEqual(columns);
    expect(projected).toContain("workspaceId");
  });

});
