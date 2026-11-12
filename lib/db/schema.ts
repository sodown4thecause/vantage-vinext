import { sql } from "drizzle-orm";
import {
  boolean,
  customType,
  index,
  integer,
  jsonb,
  numeric,
  pgEnum,
  pgTable,
  primaryKey,
  real,
  text,
  timestamp,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";

/**
 * One schema for one database. `workspace_id` is on every tenant-owned row and
 * every query filters it; the pool connection is shared, so isolation is a query
 * rule, not row-level security.
 *
 * Better Auth owns the singular `user` / `session` / `account` / `verification`
 * tables and reads them through the drizzle adapter, so their keys must keep the
 * names Better Auth expects.
 */

const tsvector = customType<{ data: string; driverData: string }>({
  dataType: () => "tsvector",
});

/* -------------------------------------------------------------------------- */
/* Better Auth                                                                 */
/* -------------------------------------------------------------------------- */

export const user = pgTable("user", {
  id: text("id").primaryKey(),
  name: text("name").notNull(),
  email: text("email").notNull().unique(),
  emailVerified: boolean("email_verified").notNull().default(false),
  image: text("image"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const session = pgTable(
  "session",
  {
    id: text("id").primaryKey(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    token: text("token").notNull().unique(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    ipAddress: text("ip_address"),
    userAgent: text("user_agent"),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
  },
  (table) => [index("session_user_idx").on(table.userId)],
);

export const account = pgTable(
  "account",
  {
    id: text("id").primaryKey(),
    accountId: text("account_id").notNull(),
    providerId: text("provider_id").notNull(),
    userId: text("user_id")
      .notNull()
      .references(() => user.id, { onDelete: "cascade" }),
    accessToken: text("access_token"),
    refreshToken: text("refresh_token"),
    idToken: text("id_token"),
    accessTokenExpiresAt: timestamp("access_token_expires_at", {
      withTimezone: true,
    }),
    refreshTokenExpiresAt: timestamp("refresh_token_expires_at", {
      withTimezone: true,
    }),
    scope: text("scope"),
    password: text("password"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("account_user_idx").on(table.userId)],
);

export const verification = pgTable(
  "verification",
  {
    id: text("id").primaryKey(),
    identifier: text("identifier").notNull(),
    value: text("value").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("verification_identifier_idx").on(table.identifier)],
);

/* -------------------------------------------------------------------------- */
/* Tenancy                                                                     */
/* -------------------------------------------------------------------------- */

export const workspaces = pgTable("workspaces", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  slug: text("slug").notNull().unique(),
  plan: text("plan").notNull().default("free"),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const workspaceMembers = pgTable(
  "workspace_members",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    role: text("role").notNull().default("owner"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    // One workspace per human in this slice; drop when multi-workspace arrives.
    uniqueIndex("workspace_members_user_unique").on(table.userId),
  ],
);

/** What the product is about. One row per workspace; absent means "not set". */
export const workspaceContext = pgTable("workspace_context", {
  workspaceId: uuid("workspace_id")
    .primaryKey()
    .references(() => workspaces.id, { onDelete: "cascade" }),
  product: text("product"),
  audience: text("audience"),
  competitors: text("competitors").array(),
  topics: text("topics").array(),
  updatedAt: timestamp("updated_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
});

export const savedArtifacts = pgTable(
  "saved_artifacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    lane: text("lane").notNull(),
    title: text("title").notNull(),
    blocks: jsonb("blocks").$type<unknown[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("saved_artifacts_workspace_idx").on(table.workspaceId, table.createdAt),
  ],
);

/* -------------------------------------------------------------------------- */
/* Evidence and retrieval                                                      */
/* -------------------------------------------------------------------------- */

export const evidence = pgTable(
  "evidence",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    source: text("source").notNull(),
    externalId: text("external_id").notNull(),
    url: text("url"),
    author: text("author"),
    title: text("title").notNull().default(""),
    body: text("body").notNull().default(""),
    publishedAt: timestamp("published_at", { withTimezone: true }),
    contentHash: text("content_hash").notNull(),
    embeddingModel: text("embedding_model"),
    embeddingVersion: text("embedding_version"),
    searchVector: tsvector("search_vector").generatedAlwaysAs(
      sql`to_tsvector('english', coalesce(title, '') || ' ' || coalesce(body, ''))`,
    ),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("evidence_identity_uidx").on(
      table.workspaceId,
      table.source,
      table.externalId,
      table.contentHash,
    ),
    index("evidence_search_vector_idx").using("gin", table.searchVector),
  ],
);

export const evidenceChunks = pgTable(
  "evidence_chunks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    evidenceId: uuid("evidence_id")
      .notNull()
      .references(() => evidence.id, { onDelete: "cascade" }),
    ordinal: integer("ordinal").notNull(),
    headingPath: text("heading_path").notNull().default(""),
    text: text("text").notNull(),
    tokens: integer("tokens").notNull().default(0),
    embedding: vector("embedding", { dimensions: 768 }),
  },
  (table) => [
    uniqueIndex("evidence_chunks_ordinal_uidx").on(
      table.evidenceId,
      table.ordinal,
    ),
    index("evidence_chunks_workspace_idx").on(table.workspaceId),
  ],
);

export const retrievalLogs = pgTable(
  "retrieval_logs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    queryHash: text("query_hash").notNull(),
    candidates: jsonb("candidates").$type<unknown>(),
    scores: jsonb("scores").$type<unknown>(),
    topScore: real("top_score"),
    refused: boolean("refused").notNull().default(false),
    latencyMs: integer("latency_ms").notNull().default(0),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("retrieval_logs_workspace_idx").on(table.workspaceId, table.createdAt),
  ],
);

/* -------------------------------------------------------------------------- */
/* Agent OAuth                                                                 */
/* -------------------------------------------------------------------------- */

export const oauthClients = pgTable("oauth_clients", {
  clientId: text("client_id").primaryKey(),
  clientName: text("client_name").notNull().default("MCP client"),
  redirectUris: text("redirect_uris").array().notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .notNull()
    .defaultNow(),
  lastUsedAt: timestamp("last_used_at", { withTimezone: true }),
});

export const oauthAuthorizationCodes = pgTable("oauth_authorization_codes", {
  codeHash: text("code_hash").primaryKey(),
  clientId: text("client_id").notNull(),
  userId: text("user_id").notNull(),
  workspaceId: uuid("workspace_id").notNull(),
  scopes: text("scopes").array().notNull(),
  codeChallenge: text("code_challenge").notNull(),
  redirectUri: text("redirect_uri").notNull(),
  expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
  consumedAt: timestamp("consumed_at", { withTimezone: true }),
});

export const oauthTokens = pgTable(
  "oauth_tokens",
  {
    tokenHash: text("token_hash").primaryKey(),
    kind: text("kind").notNull(),
    clientId: text("client_id").notNull(),
    userId: text("user_id").notNull(),
    workspaceId: uuid("workspace_id").notNull(),
    scopes: text("scopes").array().notNull(),
    audience: text("audience").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    revokedAt: timestamp("revoked_at", { withTimezone: true }),
    rotatedFrom: text("rotated_from"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("oauth_tokens_workspace_idx").on(table.workspaceId),
    index("oauth_tokens_family_idx").on(table.rotatedFrom),
  ],
);

/* -------------------------------------------------------------------------- */
/* Scan runs                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * Lifecycle of one scan. `queued`/`running` count as active: the partial unique
 * index below allows at most one active run per workspace, which is what makes a
 * duplicate enqueue or a retried message a no-op instead of a double scan.
 */
export const scanRunStatus = pgEnum("scan_run_status", [
  "queued",
  "running",
  "done",
  "partial",
  "failed",
]);

export const scanRunKind = pgEnum("scan_run_kind", ["first", "scheduled"]);

export const scanRuns = pgTable(
  "scan_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: scanRunKind("kind").notNull(),
    status: scanRunStatus("status").notNull().default("queued"),
    /** Documents read, relevant after scoring, and picked for the queue. */
    read: integer("read").notNull().default(0),
    relevant: integer("relevant").notNull().default(0),
    picked: integer("picked").notNull().default(0),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 })
      .notNull()
      .default("0"),
    capped: boolean("capped").notNull().default(false),
    /** Incremented on every claim, so a retried message is visible in the row. */
    attempts: integer("attempts").notNull().default(0),
    error: text("error"),
    startedAt: timestamp("started_at", { withTimezone: true }),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("scan_runs_workspace_idx").on(table.workspaceId, table.createdAt),
    index("scan_runs_status_idx").on(table.status, table.createdAt),
    uniqueIndex("scan_runs_active_unique")
      .on(table.workspaceId)
      .where(sql`${table.status} in ('queued', 'running')`),
  ],
);

/* -------------------------------------------------------------------------- */
/* Geo provenance                                                              */
/* -------------------------------------------------------------------------- */

/** How an engine answer was obtained. Unknown when the collector cannot say. */
export const geoAccessMode = pgEnum("geo_access_mode", [
  "api",
  "scraped_ui",
  "unknown",
]);

export const geoObservationStatus = pgEnum("geo_observation_status", [
  "ok",
  "error",
  "partial",
  "skipped",
]);

/**
 * One auditable GEO query/run. Unique per workspace + operation + prompt so a
 * retried scan or queue message reuses the same run instead of forking it.
 */
export const geoRuns = pgTable(
  "geo_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    scanRunId: uuid("scan_run_id").references(() => scanRuns.id, {
      onDelete: "cascade",
    }),
    operationId: text("operation_id").notNull(),
    prompt: text("prompt").notNull(),
    promptKey: text("prompt_key").notNull(),
    persona: text("persona"),
    market: text("market"),
    mode: text("mode").notNull().default("geo"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("geo_runs_operation_prompt_unique").on(
      table.workspaceId,
      table.operationId,
      table.promptKey,
    ),
    index("geo_runs_workspace_idx").on(table.workspaceId, table.createdAt),
    index("geo_runs_scan_run_idx").on(table.scanRunId),
  ],
);

/** One engine attempt for a run. Unique per run + engine (idempotent retries). */
export const geoObservations = pgTable(
  "geo_observations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    runId: uuid("run_id")
      .notNull()
      .references(() => geoRuns.id, { onDelete: "cascade" }),
    engine: text("engine").notNull(),
    accessMode: geoAccessMode("access_mode").notNull().default("unknown"),
    status: geoObservationStatus("status").notNull(),
    model: text("model"),
    provider: text("provider"),
    latencyMs: integer("latency_ms"),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }),
    error: text("error"),
    rawAnswer: text("raw_answer"),
    rawAnswerBlobRef: text("raw_answer_blob_ref"),
    metadata: jsonb("metadata").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("geo_observations_run_engine_unique").on(
      table.runId,
      table.engine,
    ),
    index("geo_observations_workspace_idx").on(
      table.workspaceId,
      table.createdAt,
    ),
  ],
);

/** A cited URL/passage extracted from one observation. Empty sets are valid. */
export const geoCitations = pgTable(
  "geo_citations",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    observationId: uuid("observation_id")
      .notNull()
      .references(() => geoObservations.id, { onDelete: "cascade" }),
    url: text("url"),
    domain: text("domain"),
    title: text("title"),
    snippet: text("snippet"),
    position: integer("position"),
    sourceKind: text("source_kind"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("geo_citations_observation_idx").on(table.observationId),
    index("geo_citations_workspace_domain_idx").on(
      table.workspaceId,
      table.domain,
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/* Metering                                                                    */
/* -------------------------------------------------------------------------- */

export const usageEvents = pgTable(
  "usage_events",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    kind: text("kind").notNull(),
    meta: jsonb("meta").$type<Record<string, unknown>>().default({}),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [index("usage_events_kind_idx").on(table.kind, table.createdAt)],
);

export type User = typeof user.$inferSelect;
export type Workspace = typeof workspaces.$inferSelect;
export type Evidence = typeof evidence.$inferSelect;
export type EvidenceChunk = typeof evidenceChunks.$inferSelect;
export type OAuthClient = typeof oauthClients.$inferSelect;
export type OAuthToken = typeof oauthTokens.$inferSelect;
