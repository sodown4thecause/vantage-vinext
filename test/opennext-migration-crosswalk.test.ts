import { describe, expect, it } from "vitest";
import { dryRunOpenNextMigration, reconcileOpenNextMigration } from "@/lib/migration/opennext-crosswalk";

const W1 = "10000000-0000-4000-8000-000000000001";
const W2 = "10000000-0000-4000-8000-000000000002";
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
    expect(result.snapshot.subscriptions).toEqual([sub]);
    expect(result.snapshot.entitlements).toContainEqual({
      workspaceId: W1, userId: "user-a", effectivePlan, asOf: AS_OF,
      subscriptionIds: effectivePlan === "pro" ? ["polar-sub-a"] : [],
      operatorGranted: false,
    });
    // A snapshot of paid access must not become an irrevocable runtime plan flag.
    expect(result.snapshot.workspaces[0].plan).toBe("free");
    expect(result.blockers).toContain("billing-schema-and-runtime");
  });

  it("preserves operator grants and never infers a plan from a product ID", () => {
    const source = fixture();
    source.workspaces[1].plan = "pro";
    const result = dryRunOpenNextMigration({
      ...source, subscriptions: [{ ...subscription(), plan: null }],
    }, { asOf: AS_OF });
    expect(result.snapshot.entitlements.map((row) => row.effectivePlan)).toEqual(["free", "pro"]);
    expect(result.snapshot.entitlements[1].operatorGranted).toBe(true);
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
});
