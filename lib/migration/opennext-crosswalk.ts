import { z } from "zod";

const id = z.string().min(1);
const uuid = z.uuid();
const instant = z.iso.datetime({ offset: true });
const userSchema = z.strictObject({
  id, name: z.string(), email: z.email(), emailVerified: z.boolean(),
  image: z.string().nullable(), createdAt: instant, updatedAt: instant,
});
const subscriptionSchema = z.strictObject({
  id, userId: id, polarCustomerId: id, productId: id,
  plan: z.enum(["pro"]).nullable(), status: id, cancelAtPeriodEnd: z.boolean(),
  currentPeriodEnd: instant.nullable(), endedAt: instant.nullable(),
  polarModifiedAt: instant.nullable(), createdAt: instant, updatedAt: instant,
});
const workspaceSchema = z.strictObject({
  id: uuid, name: z.string(), ownerUserId: id, plan: z.enum(["free", "pro"]),
  createdAt: instant,
});
const opportunitySchema = z.strictObject({
  id: uuid, workspaceId: uuid,
  status: z.enum(["ignore", "monitor", "opportunity", "review"]),
  title: z.string(), summary: z.string(), whyItMatters: z.string(),
  whyNow: z.string(), recommendedAction: z.string(),
  confidence: z.number(), urgency: z.number(), score: z.number(),
  coverage: z.string(), clusterKey: id, createdAt: instant, updatedAt: instant,
});
// Sanitized document export: metadata, rawSnapshotRef, sourceId and embedding
// fields stay behind; they carry raw payloads or are re-derived after cutover.
const documentSchema = z.strictObject({
  id: uuid, workspaceId: uuid, platform: id, urlCanonical: z.string(),
  authorRef: z.string().nullable(), title: z.string().nullable(),
  postedAt: instant.nullable(), contentMd: z.string(), contentHash: id,
  collectedAt: instant, createdAt: instant,
});
const evidenceLinkSchema = z.strictObject({
  id: uuid, workspaceId: uuid, opportunityId: uuid, documentId: uuid, createdAt: instant,
});
const sourceSchema = z.strictObject({
  users: z.array(userSchema),
  workspaces: z.array(workspaceSchema),
  subscriptions: z.array(subscriptionSchema),
  opportunities: z.array(opportunitySchema).default([]),
  documents: z.array(documentSchema).default([]),
  opportunityEvidence: z.array(evidenceLinkSchema).default([]),
});

export type OpenNextSnapshot = z.infer<typeof sourceSchema>;

const targetSchema = z.strictObject({
  users: z.array(userSchema),
  workspaces: z.array(workspaceSchema.omit({ ownerUserId: true }).extend({ slug: id })),
  members: z.array(z.strictObject({
    workspaceId: uuid, userId: id, role: z.literal("owner"), createdAt: instant,
  })),
  // Real vinext table shape (lib/db/schema.ts `billing_subscriptions`, added in #83),
  // minus derived columns. workspaceId is derived from the owner's workspace.
  // The old export has no trial end; the next Polar webhook fills it in.
  billingSubscriptions: z.array(subscriptionSchema.extend({ workspaceId: uuid, trialEnd: instant.nullable() })),
  entitlements: z.array(z.strictObject({
    workspaceId: uuid, userId: id, effectivePlan: z.enum(["free", "pro"]),
    asOf: instant, subscriptionIds: z.array(id), operatorGranted: z.boolean(),
  })),
  // Retention/reconciliation records: vinext has no opportunity queue tables yet.
  opportunities: z.array(opportunitySchema),
  opportunityEvidence: z.array(evidenceLinkSchema),
  // Real vinext table shape (lib/db/schema.ts `evidence`), minus derived columns.
  evidence: z.array(z.strictObject({
    id: uuid, workspaceId: uuid, source: id, externalId: id, url: z.string().nullable(),
    author: z.string().nullable(), title: z.string(), body: z.string(),
    publishedAt: instant.nullable(), contentHash: id, createdAt: instant,
  })),
});
export type MigrationSnapshot = z.infer<typeof targetSchema>;
type Row = Record<string, unknown>;
type Tables = Record<string, Row[]>;
type Change = { entity: string; id: string; action: "created" | "unchanged" };

function fail(reason: string): never {
  // Never include input values, evidence, email addresses or validation payloads.
  throw new Error(`migration: ${reason}`);
}

function parse<T>(schema: z.ZodType<T>, input: unknown): T {
  const result = schema.safeParse(input);
  if (result.success) return result.data;
  // Issue paths only (capped, deduped) — never values, emails or evidence text.
  const paths = [...new Set(result.error.issues.map((issue) => issue.path.join(".")))].slice(0, 5);
  fail(`invalid sanitized snapshot at ${paths.join(", ") || "(root)"}`);
}

function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const record = value as Row;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${canonical(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function key(row: Row): string {
  return typeof row.id === "string" ? row.id
    : canonical([row.workspaceId, row.userId ?? null]);
}

function unique<T extends Row>(rows: T[]): T[] {
  const byId = new Map<string, T>();
  for (const row of rows) {
    const previous = byId.get(key(row));
    if (previous && canonical(previous) !== canonical(row)) fail("duplicate ID conflict");
    byId.set(key(row), row);
  }
  return [...byId.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0).map(([, row]) => row);
}

function dedupe<T extends Tables>(tables: T): T {
  return Object.fromEntries(Object.entries(tables).map(([name, rows]) => [name, unique(rows)])) as T;
}

function assertUnique(values: string[], reason: string) {
  if (new Set(values).size !== values.length) fail(reason);
}

function validateTarget(snapshot: MigrationSnapshot) {
  assertUnique(snapshot.users.map((row) => row.email.toLowerCase()), "email identity conflict");
  assertUnique(snapshot.workspaces.map((row) => row.slug), "workspace slug conflict");
  assertUnique(snapshot.members.map((row) => row.userId), "multiple workspaces per user");
  assertUnique(snapshot.members.map((row) => row.workspaceId), "workspace ownership conflict");
  const users = new Set(snapshot.users.map((row) => row.id));
  const workspaces = new Set(snapshot.workspaces.map((row) => row.id));
  for (const member of snapshot.members) {
    if (!users.has(member.userId) || !workspaces.has(member.workspaceId)) fail("orphan membership");
  }
  if (snapshot.workspaces.length !== snapshot.members.length) fail("missing workspace owner");
  const customers = new Map<string, string>();
  for (const subscription of snapshot.billingSubscriptions) {
    if (!users.has(subscription.userId) || !workspaces.has(subscription.workspaceId)) {
      fail("orphan subscription");
    }
    // A subscription must land in its owner's own workspace (cross-tenant rejected).
    if (!snapshot.members.some((member) =>
      member.workspaceId === subscription.workspaceId && member.userId === subscription.userId)) {
      fail("subscription workspace conflict");
    }
    const owner = customers.get(subscription.polarCustomerId);
    if (owner && owner !== subscription.userId) fail("external customer ownership conflict");
    customers.set(subscription.polarCustomerId, subscription.userId);
  }
  for (const entitlement of snapshot.entitlements) {
    if (!snapshot.members.some((member) =>
      member.workspaceId === entitlement.workspaceId && member.userId === entitlement.userId)) {
      fail("entitlement ownership conflict");
    }
  }
  for (const opportunity of snapshot.opportunities) {
    if (!workspaces.has(opportunity.workspaceId)) fail("orphan opportunity");
  }
  assertUnique(snapshot.opportunities.map((row) => canonical([row.workspaceId, row.clusterKey])),
    "opportunity cluster conflict");
  for (const row of snapshot.evidence) {
    if (!workspaces.has(row.workspaceId)) fail("orphan evidence");
  }
  assertUnique(snapshot.evidence.map((row) => canonical([row.workspaceId, row.source, row.externalId, row.contentHash])),
    "evidence identity conflict");
  assertUnique(snapshot.opportunityEvidence.map((row) => canonical([row.opportunityId, row.documentId])),
    "duplicate evidence link");
  const opportunityWorkspace = new Map(snapshot.opportunities.map((row) => [row.id, row.workspaceId]));
  const evidenceWorkspace = new Map(snapshot.evidence.map((row) => [row.id, row.workspaceId]));
  for (const link of snapshot.opportunityEvidence) {
    const opportunity = opportunityWorkspace.get(link.opportunityId);
    const document = evidenceWorkspace.get(link.documentId);
    if (opportunity === undefined || document === undefined) fail("orphan evidence link");
    if (link.workspaceId !== opportunity || link.workspaceId !== document) fail("cross-tenant evidence link");
  }
}

function merge(expected: MigrationSnapshot, existing?: MigrationSnapshot) {
  const before = existing ? dedupe(parse(targetSchema, existing))
    : parse(targetSchema, Object.fromEntries(Object.keys(expected).map((name) => [name, []])));
  validateTarget(before);
  const changes: Change[] = [];
  const tables: Tables = {};
  for (const [entity, rows] of Object.entries(expected)) {
    const stored = new Map((before[entity as keyof MigrationSnapshot] as Row[]).map((row) => [key(row), row]));
    for (const row of rows) {
      const previous = stored.get(key(row));
      if (previous && canonical(previous) !== canonical(row)) fail("existing row conflict");
      changes.push({ entity, id: key(row), action: previous ? "unchanged" : "created" });
      stored.set(key(row), row);
    }
    tables[entity] = unique([...stored.values()]);
  }
  const snapshot = parse(targetSchema, tables);
  validateTarget(snapshot);
  return { snapshot, changes };
}

/** Compare contents, not only totals. No payloads are copied into diagnostics. */
export function reconcileOpenNextMigration(expected: MigrationSnapshot, actual: MigrationSnapshot) {
  const left = dedupe(parse(targetSchema, expected));
  const right = dedupe(parse(targetSchema, actual));
  const differences: Array<{ entity: string; id: string; kind: "missing" | "unexpected" | "changed" }> = [];
  for (const entity of Object.keys(left) as Array<keyof MigrationSnapshot>) {
    const want = new Map((left[entity] as Row[]).map((row) => [key(row), row]));
    const have = new Map((right[entity] as Row[]).map((row) => [key(row), row]));
    for (const [id, row] of want) {
      if (!have.has(id)) differences.push({ entity, id, kind: "missing" });
      else if (canonical(row) !== canonical(have.get(id))) differences.push({ entity, id, kind: "changed" });
    }
    for (const id of have.keys()) if (!want.has(id)) differences.push({ entity, id, kind: "unexpected" });
  }
  return { ok: differences.length === 0, differences };
}

function entitlementFor(
  workspace: OpenNextSnapshot["workspaces"][number],
  subscriptions: OpenNextSnapshot["subscriptions"],
  asOf: string,
): MigrationSnapshot["entitlements"][number] {
  // Exact legacy semantics: period-end cancellation and past_due retain access.
  const subscriptionIds = subscriptions.filter((row) =>
    row.userId === workspace.ownerUserId && row.plan === "pro" &&
    ["active", "trialing", "past_due"].includes(row.status) &&
    (row.endedAt === null || Date.parse(row.endedAt) > Date.parse(asOf)),
  ).map((row) => row.id).sort();
  const operatorGranted = workspace.plan === "pro";
  return {
    workspaceId: workspace.id, userId: workspace.ownerUserId,
    effectivePlan: operatorGranted || subscriptionIds.length ? "pro" : "free",
    asOf, subscriptionIds, operatorGranted,
  };
}

/** Offline projection only: never imports a database, auth or provider client. */
export function dryRunOpenNextMigration(
  input: unknown,
  options: { asOf: string; existing?: MigrationSnapshot },
) {
  parse(instant, options.asOf);
  const raw = parse(sourceSchema, input);
  const source = dedupe(raw);
  // Mirrors the source unique(workspace_id, content_hash) document constraint.
  assertUnique(source.documents.map((row) => canonical([row.workspaceId, row.contentHash])),
    "document identity conflict");
  const proposed: MigrationSnapshot = {
    // Better Auth lowercases the OTP address before lookup; mixed-case imports would strand users.
    users: source.users.map((user) => ({ ...user, email: user.email.trim().toLowerCase() })),
    workspaces: source.workspaces.map(({ ownerUserId: _owner, ...workspace }) => ({
      // Free-pilot contract: operator 'pro' grants stay in entitlements, never the runtime plan flag.
      ...workspace, plan: "free" as const, slug: `opennext-${workspace.id}`,
    })),
    // Subscriptions land in the real billing_subscriptions table (#83); workspaceId
    // is derived from the owner's workspace so a subscription cannot cross tenants.
    billingSubscriptions: source.subscriptions.map((subscription) => {
      const workspace = source.workspaces.find((row) => row.ownerUserId === subscription.userId);
      if (!workspace) fail("orphan subscription");
      return { ...subscription, workspaceId: workspace.id, trialEnd: null };
    }),
    entitlements: source.workspaces.map((workspace) => entitlementFor(workspace, source.subscriptions, options.asOf)),
    members: source.workspaces.map((workspace) => ({
      workspaceId: workspace.id, userId: workspace.ownerUserId,
      role: "owner", createdAt: workspace.createdAt,
    })),
    opportunities: source.opportunities,
    opportunityEvidence: source.opportunityEvidence,
    // Stable IDs: the document UUID is both the evidence row ID and externalId
    // (the convention test/rag-golden.test.ts uses), so retries reconcile exactly.
    evidence: source.documents.map((doc) => ({
      id: doc.id, workspaceId: doc.workspaceId, source: doc.platform,
      externalId: doc.id, url: doc.urlCanonical, author: doc.authorRef,
      title: doc.title ?? "", body: doc.contentMd, publishedAt: doc.postedAt,
      contentHash: doc.contentHash, createdAt: doc.createdAt,
    })),
  };
  validateTarget(proposed);
  const { snapshot, changes } = merge(proposed, options.existing);
  // documents land in the evidence table; report apply counts under the source name.
  const targetEntity: Record<string, string> = {
    documents: "evidence", subscriptions: "billingSubscriptions",
  };
  const counts = Object.fromEntries(Object.entries(source).map(([entity, rows]) => {
    const applied = targetEntity[entity] ?? entity;
    return [entity, {
      input: raw[entity as keyof OpenNextSnapshot].length,
      unique: rows.length,
      duplicates: raw[entity as keyof OpenNextSnapshot].length - rows.length,
      created: changes.filter((change) => change.entity === applied && change.action === "created").length,
      unchanged: changes.filter((change) => change.entity === applied && change.action === "unchanged").length,
    }];
  }));
  return {
    mode: "dry-run" as const,
    reauthRequired: true as const,
    blockers: [
      // #83 added the billing schema; only the Polar runtime/config and order/webhook
      // history remain, so the blocker is runtime-only now.
      ...(snapshot.billingSubscriptions.length || snapshot.entitlements.some((row) => row.operatorGranted)
        ? ["billing-runtime"] : []),
      ...(snapshot.opportunities.length ? ["opportunity-schema"] : []),
    ],
    snapshot, changes, counts,
  };
}
