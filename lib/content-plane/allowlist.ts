/**
 * Directus content-plane allowlist (D8).
 *
 * Directus may introspect/write ONLY these collections. Tenant tables must be
 * invisible to Directus — enforced by schema isolation + a dedicated DB role
 * with no USAGE on the tenant schema and no grants on denied tables (the real
 * control), plus this allowlist as a testable contract.
 *
 * Spike finding (2026-11-09, directus/directus:11.17.4, Postgres 16): a
 * no-grant role on the SAME schema still leaks table existence/names via
 * `information_schema` introspection; schema isolation (tenant tables in a
 * schema Directus does not inspect and the role cannot USAGE) is required for
 * "invisible", not just "inaccessible".
 */

export const CONTENT_PLANE_ALLOWED_COLLECTIONS = [
  "site_content",
  "changelog_entries",
  "docs_pages",
  "email_templates",
  "artifact_templates",
  "media_files",
] as const;

export type ContentPlaneAllowedCollection =
  (typeof CONTENT_PLANE_ALLOWED_COLLECTIONS)[number];

export const CONTENT_PLANE_DENIED_TABLES = [
  "workspaces",
  "workspace_members",
  "users",
  "evidence",
  "chunks",
  "artifacts",
  "citations",
  "credentials",
  "oauth_clients",
  "oauth_grants",
  "approvals",
  "usage",
  "runs",
] as const;

export type ContentPlaneDeniedTable =
  (typeof CONTENT_PLANE_DENIED_TABLES)[number];

export type DirectusSnapshotLike = {
  collections?: Array<{ collection: string } | string>;
  fields?: Array<{ collection?: string }>;
  relations?: Array<{ collection?: string; related_collection?: string | null }>;
};

/** Normalized collection name from a snapshot entry. */
export function snapshotCollectionName(
  entry: { collection: string } | string,
): string {
  return typeof entry === "string" ? entry : entry.collection;
}

/**
 * Returns denied table names found anywhere in a Directus schema snapshot.
 * Use in `test/content-plane.allowlist.test.ts` and in deployment checks.
 */
export function findDeniedCollectionsInSnapshot(
  snapshot: DirectusSnapshotLike,
): ContentPlaneDeniedTable[] {
  const denied = new Set<string>(CONTENT_PLANE_DENIED_TABLES);
  const found = new Set<ContentPlaneDeniedTable>();

  for (const entry of snapshot.collections ?? []) {
    const name = snapshotCollectionName(entry);
    if (denied.has(name)) found.add(name as ContentPlaneDeniedTable);
  }
  for (const field of snapshot.fields ?? []) {
    if (field.collection && denied.has(field.collection)) {
      found.add(field.collection as ContentPlaneDeniedTable);
    }
  }
  for (const rel of snapshot.relations ?? []) {
    if (rel.collection && denied.has(rel.collection)) {
      found.add(rel.collection as ContentPlaneDeniedTable);
    }
    if (rel.related_collection && denied.has(rel.related_collection)) {
      found.add(rel.related_collection as ContentPlaneDeniedTable);
    }
  }

  return CONTENT_PLANE_DENIED_TABLES.filter((name) => found.has(name));
}

/** Collections visible to Directus that are neither allowed nor system. */
export function findUnexpectedCollections(
  collections: Array<string | { collection: string }>,
  options: { allowSystem?: boolean } = {},
): string[] {
  const allowSystem = options.allowSystem ?? true;
  const allowed = new Set<string>(CONTENT_PLANE_ALLOWED_COLLECTIONS);
  const unexpected: string[] = [];
  for (const entry of collections) {
    const name = snapshotCollectionName(entry);
    if (allowSystem && name.startsWith("directus_")) continue;
    if (!allowed.has(name)) unexpected.push(name);
  }
  return unexpected;
}
