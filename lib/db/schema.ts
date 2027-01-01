import { sql } from "drizzle-orm";
import {
  boolean,
  customType,
  date,
  foreignKey,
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
  type PgTableExtraConfigValue,
} from "drizzle-orm/pg-core";
import type {
  ApprovedDraftDiff,
  ExemplarConsent,
  ExemplarJudgment,
  ExemplarSplit,
  ExemplarStatus,
  ExemplarTargetStage,
} from "../exemplars/types";
import type { LedgerEntry } from "../ledger/types";
import type { SkipReason } from "../gate/abstention-gate";
import type { FollowUpWatch } from "../followup/types";
import type {
  BlindLabel,
  EvalArm,
  EvalCandidate,
  FrozenHoldoutThread,
} from "../learning/types";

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
  website: text("website"),
  communities: text("communities").array(),
  market: text("market"),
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
    retrievedAt: timestamp("retrieved_at", { withTimezone: true }),
    expiresAt: timestamp("expires_at", { withTimezone: true }),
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
    startOffset: integer("start_offset"),
    endOffset: integer("end_offset"),
    embedding: vector("embedding", { dimensions: 768 }),
  },
  (table) => [
    uniqueIndex("evidence_chunks_ordinal_uidx").on(
      table.evidenceId,
      table.ordinal,
    ),
    index("evidence_chunks_workspace_idx").on(table.workspaceId),
    index("evidence_chunks_text_search_idx").using(
      "gin",
      sql`to_tsvector('english', ${table.text})`,
    ),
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
    uniqueIndex("scan_runs_workspace_id_uidx").on(table.workspaceId, table.id),
    uniqueIndex("scan_runs_active_unique")
      .on(table.workspaceId)
      .where(sql`${table.status} in ('queued', 'running')`),
  ],
);

/** Threads a scan picked (issue #179, drizzle/0009_threads.sql). One row per thread per workspace. */
export const threads = pgTable(
  "threads",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    threadKey: text("thread_key").notNull(),
    url: text("url").notNull(),
    title: text("title").notNull(),
    source: text("source").notNull(),
    excerpt: text("excerpt").notNull(),
    mocked: boolean("mocked").notNull().default(false),
    postedAt: timestamp("posted_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("threads_workspace_key_uidx").on(table.workspaceId, table.threadKey),
    uniqueIndex("threads_workspace_id_uidx").on(table.workspaceId, table.id),
  ],
);

/** Why one scan run picked a thread, and where it ranked. */
export const scanPicks = pgTable(
  "scan_picks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    runId: uuid("run_id").notNull(),
    threadId: uuid("thread_id").notNull(),
    rank: integer("rank").notNull(),
    score: real("score").notNull(),
    model: text("model").notNull(),
    reason: text("reason").notNull(),
    intent: text("intent").notNull(),
    window: text("window").notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    // Shadow gate verdict (issue #180). Recorded for comparison, never shown or acted on.
    gateDecision: text("gate_decision"),
    gateReason: text("gate_reason"),
    gateRule: text("gate_rule"),
    gateModel: text("gate_model"),
    gateRationale: text("gate_rationale"),
  },
  (table) => [
    foreignKey({
      name: "scan_picks_run_fk",
      columns: [table.workspaceId, table.runId],
      foreignColumns: [scanRuns.workspaceId, scanRuns.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "scan_picks_thread_fk",
      columns: [table.workspaceId, table.threadId],
      foreignColumns: [threads.workspaceId, threads.id],
    }).onDelete("cascade"),
    uniqueIndex("scan_picks_run_thread_uidx").on(table.runId, table.threadId),
    index("scan_picks_workspace_created_idx").on(table.workspaceId, table.createdAt),
  ],
);

/** What the founder chose for a thread: the latest choice per thread. */
export const threadDecisions = pgTable(
  "thread_decisions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").notNull(),
    threadId: uuid("thread_id").notNull(),
    /** The scan whose pick was on screen, so the choice joins to its verdict. */
    runId: uuid("run_id").notNull(),
    action: text("action").notNull(),
    skipReason: text("skip_reason"),
    replyText: text("reply_text"),
    // Decision provenance (issue #180): what the choice was made against.
    draftHash: text("draft_hash"),
    policyVersion: text("policy_version").notNull().default("abstention-gate/1"),
    exemplarIds: jsonb("exemplar_ids").$type<string[]>().notNull().default([]),
    receiptIds: jsonb("receipt_ids").$type<string[]>().notNull().default([]),
    modelRoute: text("model_route"),
    editDiff: text("edit_diff"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    foreignKey({
      name: "thread_decisions_thread_fk",
      columns: [table.workspaceId, table.threadId],
      foreignColumns: [threads.workspaceId, threads.id],
    }).onDelete("cascade"),
    foreignKey({
      name: "thread_decisions_run_fk",
      columns: [table.workspaceId, table.runId],
      foreignColumns: [scanRuns.workspaceId, scanRuns.id],
    }).onDelete("cascade"),
    uniqueIndex("thread_decisions_thread_uidx").on(table.workspaceId, table.threadId),
  ],
);

/* -------------------------------------------------------------------------- */
/* Learning loop #195: decision-model call log. Pending migration at          */
/* drizzle/pending/0014_decision_calls.sql.                                   */
/* -------------------------------------------------------------------------- */
export const decisionCalls = pgTable(
  "decision_calls",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id").references(() => workspaces.id, {
      onDelete: "cascade",
    }),
    threadKey: text("thread_key"),
    runId: uuid("run_id"),
    stage: text("stage").notNull(),
    modelId: text("model_id").notNull(),
    stateSha256: text("state_sha256").notNull(),
    probabilities: jsonb("probabilities")
      .$type<Record<string, number | Record<string, number>>>()
      .notNull()
      .default({}),
    confidence: jsonb("confidence").$type<Record<string, number> | null>(),
    threshold: real("threshold"),
    thresholds: jsonb("thresholds").$type<Record<string, number> | null>(),
    verdict: text("verdict"),
    latencyMs: integer("latency_ms").notNull().default(0),
    inputTokens: integer("input_tokens"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    index("decision_calls_workspace_stage_created_idx").on(
      table.workspaceId,
      table.stage,
      table.createdAt,
    ),
    index("decision_calls_thread_idx").on(
      table.workspaceId,
      table.threadKey,
      table.stage,
      table.createdAt,
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/* Learning loop #196: calibrated gate thresholds. Pending migration at       */
/* drizzle/pending/0015_gate_thresholds.sql.                                  */
/* -------------------------------------------------------------------------- */
export const gateThresholds = pgTable(
  "gate_thresholds",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    modelId: text("model_id").notNull(),
    platform: text("platform").notNull(),
    question: text("question").notNull(),
    threshold: real("threshold").notNull(),
    sampleSize: integer("sample_size").notNull().default(0),
    brier: real("brier"),
    active: boolean("active").notNull().default(true),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("gate_thresholds_active_uidx")
      .on(table.workspaceId, table.modelId, table.platform, table.question)
      .where(sql`${table.active}`),
    index("gate_thresholds_workspace_idx").on(
      table.workspaceId,
      table.modelId,
      table.platform,
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/* Experiment loop. Pending migrations drizzle/pending/0019 and 0020.         */
/* -------------------------------------------------------------------------- */
const tenantId = () =>
  uuid("workspace_id")
    .notNull()
    .references(() => workspaces.id, { onDelete: "cascade" });
const stamp = (name: string) =>
  timestamp(name, { withTimezone: true }).notNull().defaultNow();

export const experiments = pgTable(
  "experiments",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: tenantId(),
    slug: text("slug").notNull(),
    source: text("source").notNull(),
    kind: text("kind").notNull(),
    segment: text("segment"),
    hypothesis: text("hypothesis").notNull(),
    metric: text("metric").notNull(),
    decisionRule: jsonb("decision_rule").notNull(),
    config: jsonb("config").notNull().default({}),
    status: text("status").notNull().default("proposed"),
    priority: integer("priority").notNull().default(100),
    createdAt: stamp("created_at"),
    updatedAt: stamp("updated_at"),
  },
  (table) => [
    uniqueIndex("experiments_workspace_slug_uidx").on(table.workspaceId, table.slug),
    uniqueIndex("experiments_workspace_id_uidx").on(table.workspaceId, table.id),
  ],
);

export const evalResults = pgTable(
  "eval_results",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: tenantId(),
    experimentId: uuid("experiment_id").notNull(),
    runKey: text("run_key").notNull(),
    runDay: date("run_day").notNull(),
    status: text("status").notNull(),
    n: integer("n").notNull().default(0),
    baseline: real("baseline"),
    variant: real("variant"),
    delta: real("delta"),
    verdict: text("verdict"),
    criticalRegressions: integer("critical_regressions").notNull().default(0),
    details: jsonb("details").notNull().default({}),
    costUsd: numeric("cost_usd", { precision: 12, scale: 6 }).notNull().default("0"),
    startedAt: stamp("started_at"),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    foreignKey({
      name: "eval_results_experiment_fk",
      columns: [table.workspaceId, table.experimentId],
      foreignColumns: [experiments.workspaceId, experiments.id],
    }).onDelete("cascade"),
    uniqueIndex("eval_results_experiment_run_uidx").on(table.experimentId, table.runKey),
    index("eval_results_workspace_day_idx").on(table.workspaceId, table.runDay),
  ],
);

export const routineInbox = pgTable(
  "routine_inbox",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: tenantId(),
    routine: text("routine").notNull(),
    runAt: timestamp("run_at", { withTimezone: true }).notNull(),
    payload: jsonb("payload").notNull(),
    payloadSha256: text("payload_sha256").notNull(),
    status: text("status").notNull().default("pending"),
    rejectReason: text("reject_reason"),
    createdAt: stamp("created_at"),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => [
    uniqueIndex("routine_inbox_payload_uidx").on(table.workspaceId, table.payloadSha256),
  ],
);

export const providerBudgetDays = pgTable(
  "provider_budget_days",
  {
    workspaceId: tenantId(),
    provider: text("provider").notNull(),
    day: date("day").notNull(),
    limitUnits: numeric("limit_units").notNull(),
    reserved: numeric("reserved").notNull().default("0"),
    external: numeric("external").notNull().default("0"),
    stoppedAt: timestamp("stopped_at", { withTimezone: true }),
    updatedAt: stamp("updated_at"),
  },
  (table) => [
    primaryKey({ name: "provider_budget_days_pk", columns: [table.workspaceId, table.provider, table.day] }),
  ],
);

export const experimentReports = pgTable(
  "experiment_reports",
  {
    workspaceId: tenantId(),
    day: date("day").notNull(),
    report: jsonb("report").notNull(),
    createdAt: stamp("created_at"),
  },
  (table) => [
    primaryKey({ name: "experiment_reports_pk", columns: [table.workspaceId, table.day] }),
  ],
);

export const competitorSnapshots = pgTable(
  "competitor_snapshots",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: tenantId(),
    url: text("url").notNull(),
    contentSha256: text("content_sha256").notNull(),
    content: text("content").notNull(),
    fetchedAt: stamp("fetched_at"),
  },
  (table) => [
    index("competitor_snapshots_latest_idx").on(table.workspaceId, table.url, table.fetchedAt.desc()),
    uniqueIndex("competitor_snapshots_day_uidx")
      .on(table.workspaceId, table.url, table.contentSha256, sql`((${table.fetchedAt} at time zone 'utc')::date)`),
  ],
);

export const gscQuerySnapshots = pgTable(
  "gsc_query_snapshots",
  {
    workspaceId: tenantId(),
    siteUrl: text("site_url").notNull(),
    query: text("query").notNull(),
    page: text("page").notNull(),
    dayStart: date("day_start").notNull(),
    dayEnd: date("day_end").notNull(),
    clicks: integer("clicks").notNull(),
    impressions: integer("impressions").notNull(),
    position: real("position").notNull(),
    ctr: real("ctr").notNull(),
  },
  (table) => [
    primaryKey({
      name: "gsc_query_snapshots_pk",
      columns: [table.workspaceId, table.siteUrl, table.query, table.page, table.dayStart, table.dayEnd],
    }),
    index("gsc_query_snapshots_window_idx").on(table.workspaceId, table.siteUrl, table.dayEnd, table.dayStart),
  ],
);

export const gscOpportunities = pgTable(
  "gsc_opportunities",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: tenantId(),
    siteUrl: text("site_url").notNull(),
    rule: text("rule").notNull(),
    query: text("query").notNull(),
    page: text("page").notNull(),
    evidence: jsonb("evidence").notNull(),
    score: real("score").notNull(),
    status: text("status").notNull().default("open"),
    createdDay: date("created_day").notNull(),
  },
  (table) => [
    uniqueIndex("gsc_opportunities_uidx").on(
      table.workspaceId, table.siteUrl, table.rule, table.query, table.page, table.createdDay,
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

/* -------------------------------------------------------------------------- */
/* Exemplar feedback (issue #89). Approved migration at                       */
/* drizzle/0004_exemplars.sql.                                                */
/* -------------------------------------------------------------------------- */
export const exemplars = pgTable(
  "exemplars",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    community: text("community").notNull(),
    threadId: text("thread_id").notNull(),
    /** As submitted; canonical_permalink is the dedup identity. */
    permalink: text("permalink").notNull(),
    canonicalPermalink: text("canonical_permalink").notNull(),
    /** Original post date, never the capture time. */
    postedAt: timestamp("posted_at", { withTimezone: true }).notNull(),
    excerpt: text("excerpt").notNull().default(""),
    judgment: text("judgment").$type<ExemplarJudgment>().notNull(),
    why: text("why").notNull(),
    tags: jsonb("tags").$type<string[]>().notNull().default([]),
    consent: jsonb("consent").$type<ExemplarConsent>().notNull(),
    policyVersion: text("policy_version").notNull(),
    weakerExcerpt: text("weaker_excerpt"),
    approvedDraftDiff: jsonb("approved_draft_diff").$type<ApprovedDraftDiff | null>(),
    /**
     * Slice 2: the closed-enum skip reason, shared 1:1 with the gate
     * (SKIP_REASONS in lib/gate/abstention-gate.ts). Nullable — present only
     * on examples routed from a one-tap founder skip. Plain text, no CHECK:
     * the vocabulary is validated in code (isSkipReason) and is expected to
     * be revised after ~50 real founder skips (docs/thewayforward.md).
     */
    skipReason: text("skip_reason").$type<SkipReason>(),
    /** Slice 2: which stage this exemplar trains — the gate or the brief. */
    targetStage: text("target_stage").$type<ExemplarTargetStage>(),
    status: text("status").$type<ExemplarStatus>().notNull().default("saved"),
    split: text("split").$type<ExemplarSplit>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("exemplars_workspace_permalink_uidx").on(
      table.workspaceId,
      table.canonicalPermalink,
    ),
    index("exemplars_workspace_idx").on(table.workspaceId, table.createdAt),
    index("exemplars_thread_idx").on(table.workspaceId, table.community, table.threadId),
  ],
);

/* -------------------------------------------------------------------------- */
/* Reviewed learning (issue #90). Approved migration at                       */
/* drizzle/0005_learning.sql.                                                 */
/* -------------------------------------------------------------------------- */
export const learningSkillVersions = pgTable(
  "learning_skill_versions",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    community: text("community").notNull(),
    version: integer("version").notNull(),
    /** Lineage: null means the fixed baseline is the parent. */
    parentVersionId: uuid("parent_version_id"),
    kind: text("kind").notNull(),
    diff: text("diff").notNull(),
    exemplarIds: jsonb("exemplar_ids").$type<string[]>().notNull().default([]),
    rationale: text("rationale").notNull().default(""),
    status: text("status").notNull().default("proposed"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    actor: text("actor"),
    promotedAt: timestamp("promoted_at", { withTimezone: true }),
    promotedBy: text("promoted_by"),
    evalRunId: uuid("eval_run_id"),
    rolledBackAt: timestamp("rolled_back_at", { withTimezone: true }),
    rolledBackBy: text("rolled_back_by"),
  },
  // Explicit return type: the versions↔runs composite FKs are mutually
  // referential, and unannotated extras would infer a circular `any`.
  (table): PgTableExtraConfigValue[] => [
    uniqueIndex("learning_skill_versions_scope_version_uidx").on(
      table.workspaceId,
      table.community,
      table.version,
    ),
    uniqueIndex("learning_skill_versions_one_promoted_uidx")
      .on(table.workspaceId, table.community)
      .where(sql`${table.status} = 'promoted'`),
    index("learning_skill_versions_workspace_idx").on(table.workspaceId, table.createdAt),
    // Composite-FK target: (workspace_id, id) unique keeps references in-workspace.
    uniqueIndex("learning_skill_versions_workspace_id_uidx").on(table.workspaceId, table.id),
    // Lineage and gating evidence must point at real rows in the same
    // workspace; NO ACTION refuses direct deletes that would orphan them
    // (statement-end check, so the workspace cascade still works).
    foreignKey({
      name: "learning_skill_versions_parent_fk",
      columns: [table.workspaceId, table.parentVersionId],
      foreignColumns: [table.workspaceId, table.id],
    }),
    foreignKey({
      name: "learning_skill_versions_eval_run_fk",
      columns: [table.workspaceId, table.evalRunId],
      foreignColumns: [learningEvalRuns.workspaceId, learningEvalRuns.id],
    }),
  ],
);

export const learningEvalRuns = pgTable(
  "learning_eval_runs",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    proposalId: uuid("proposal_id").notNull(),
    seed: integer("seed").notNull(),
    liftTargetPp: integer("lift_target_pp").notNull().default(10),
    /** Frozen at start: identity only, engagement stripped. */
    threads: jsonb("threads").$type<FrozenHoldoutThread[]>().notNull().default([]),
    /** Keys are threadKey JSON array literals — JSONB-safe, never NUL. */
    candidates: jsonb("candidates")
      .$type<Record<string, EvalCandidate[]>>()
      .notNull()
      .default({}),
    /** Arm→label mapping stays server-side; never sent to scorers. */
    orders: jsonb("orders").$type<Record<string, EvalArm[]>>().notNull().default({}),
    /** Train exemplar IDs cached in candidates; blindCards re-checks the gate. */
    exemplarIds: jsonb("exemplar_ids").$type<string[]>().notNull().default([]),
    status: text("status").notNull().default("open"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    index("learning_eval_runs_workspace_idx").on(table.workspaceId, table.createdAt),
    // Composite-FK target for scores; the proposal link keeps gate evidence
    // attached to the proposal it justifies, in the same workspace.
    uniqueIndex("learning_eval_runs_workspace_id_uidx").on(table.workspaceId, table.id),
    foreignKey({
      name: "learning_eval_runs_proposal_fk",
      columns: [table.workspaceId, table.proposalId],
      foreignColumns: [learningSkillVersions.workspaceId, learningSkillVersions.id],
    }).onDelete("cascade"),
  ],
);

export const learningEvalScores = pgTable(
  "learning_eval_scores",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull(),
    community: text("community").notNull(),
    threadId: text("thread_id").notNull(),
    preferred: text("preferred").notNull(),
    criticalCitation: jsonb("critical_citation").$type<BlindLabel[]>().notNull().default([]),
    criticalPolicy: jsonb("critical_policy").$type<BlindLabel[]>().notNull().default([]),
    actor: text("actor").notNull(),
    scoredAt: timestamp("scored_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    uniqueIndex("learning_eval_scores_run_thread_uidx").on(
      table.runId,
      table.community,
      table.threadId,
    ),
    index("learning_eval_scores_workspace_idx").on(table.workspaceId),
    foreignKey({
      name: "learning_eval_scores_run_fk",
      columns: [table.workspaceId, table.runId],
      foreignColumns: [learningEvalRuns.workspaceId, learningEvalRuns.id],
    }).onDelete("cascade"),
  ],
);

/* -------------------------------------------------------------------------- */
/* Learning loop #198: pairwise model pre-screen. Pending migration at        */
/* drizzle/pending/0016_learning_pairwise.sql.                                */
/* -------------------------------------------------------------------------- */
export const learningPairwise = pgTable(
  "learning_pairwise",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    runId: uuid("run_id").notNull(),
    community: text("community").notNull(),
    threadId: text("thread_id").notNull(),
    threshold: real("threshold").notNull(),
    result: jsonb("result").$type<unknown>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.runId, table.community, table.threadId] }),
    foreignKey({
      name: "learning_pairwise_run_fk",
      columns: [table.workspaceId, table.runId],
      foreignColumns: [learningEvalRuns.workspaceId, learningEvalRuns.id],
    }).onDelete("cascade"),
  ],
);

export type User = typeof user.$inferSelect;
export type Workspace = typeof workspaces.$inferSelect;
export type Evidence = typeof evidence.$inferSelect;
export type EvidenceChunk = typeof evidenceChunks.$inferSelect;
export type OAuthClient = typeof oauthClients.$inferSelect;
export type OAuthToken = typeof oauthTokens.$inferSelect;
export type Exemplar = typeof exemplars.$inferSelect;
export type LearningSkillVersion = typeof learningSkillVersions.$inferSelect;
export type LearningEvalRun = typeof learningEvalRuns.$inferSelect;
export type LearningEvalScore = typeof learningEvalScores.$inferSelect;
export type DecisionCall = typeof decisionCalls.$inferSelect;

/** Issue #77 workspace ledger (approved migration: drizzle/0006_workspace_ledger.sql). */
export const workspaceLedger = pgTable(
  "workspace_ledger",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    kind: text("kind").$type<LedgerEntry["kind"]>().notNull(),
    topic: text("topic").notNull(),
    summary: text("summary").notNull(),
    sourceUrl: text("source_url").notNull(),
    evidenceRefId: text("evidence_ref_id"),
    supersedesId: uuid("supersedes_id"),
    validUntil: timestamp("valid_until", { withTimezone: true }),
    writtenBy: text("written_by").$type<LedgerEntry["writtenBy"]>().notNull(),
    outcomeSignal: text("outcome_signal").$type<NonNullable<LedgerEntry["outcomeSignal"]>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("workspace_ledger_workspace_entry_uidx").on(table.workspaceId, table.id),
    foreignKey({
      name: "workspace_ledger_supersedes_fk",
      columns: [table.workspaceId, table.supersedesId],
      foreignColumns: [table.workspaceId, table.id],
    }),
    index("workspace_ledger_workspace_created_idx").on(table.workspaceId, table.createdAt),
  ],
);

/** Slice B follow-up watches (approved migration: drizzle/0007_followups.sql). */
export const followupWatches = pgTable(
  "followup_watches",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    /** Canonical founder reply permalink; one watch per workspace + permalink. */
    permalink: text("permalink").notNull(),
    threadPermalink: text("thread_permalink").notNull(),
    postedAt: timestamp("posted_at", { withTimezone: true }).notNull(),
    /** posted_at + 7 days; `expired` is derived from it, never stored. */
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    status: text("status").$type<FollowUpWatch["status"]>().notNull(),
    handledAt: timestamp("handled_at", { withTimezone: true }),
    /** Outcome signal → ledger entry id: the record that keeps outcome writes idempotent. */
    outcomes: jsonb("outcomes").$type<FollowUpWatch["outcomes"]>().notNull().default({}),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    uniqueIndex("followup_watches_workspace_permalink_uidx").on(table.workspaceId, table.permalink),
    index("followup_watches_workspace_status_idx").on(table.workspaceId, table.status, table.expiresAt),
  ],
);

/** Chat-first workspace transcript messages (approved migration: drizzle/0008_chat.sql). */
export const workspaceMessages = pgTable(
  "workspace_messages",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    lane: text("lane").notNull(),
    role: text("role").notNull(),
    parts: jsonb("parts").$type<unknown[]>().notNull().default([]),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("workspace_messages_workspace_created_idx").on(table.workspaceId, table.createdAt),
  ],
);

/** Paid-call approvals requested from chat (approved migration: drizzle/0008_chat.sql). */
export const workspaceChatApprovals = pgTable(
  "workspace_chat_approvals",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    messageId: text("message_id").notNull(),
    toolCallId: text("tool_call_id").notNull(),
    input: jsonb("input").notNull(),
    estimateUsd: real("estimate_usd").notNull(),
    status: text("status").notNull().default("pending"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    decidedAt: timestamp("decided_at", { withTimezone: true }),
    result: jsonb("result"),
  },
  (table) => [
    index("workspace_chat_approvals_workspace_status_idx").on(
      table.workspaceId,
      table.status,
      table.createdAt,
    ),
  ],
);

/* -------------------------------------------------------------------------- */
/* Billing and plan metering (issue #83). Migration pinned UNAPPLIED at       */
/* drizzle/pending/0009_billing.sql until Liam approves it.                   */
/* -------------------------------------------------------------------------- */

export const billingSubscriptions = pgTable(
  "billing_subscriptions",
  {
    id: text("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    polarCustomerId: text("polar_customer_id").notNull(),
    productId: text("product_id").notNull(),
    /** Null when the product id is not mapped to a configured plan. */
    plan: text("plan"),
    status: text("status").notNull(),
    cancelAtPeriodEnd: boolean("cancel_at_period_end").notNull().default(false),
    currentPeriodEnd: timestamp("current_period_end", { withTimezone: true }),
    endedAt: timestamp("ended_at", { withTimezone: true }),
    /** Usage before this was part of the free trial and is never billed. */
    trialEnd: timestamp("trial_end", { withTimezone: true }),
    polarModifiedAt: timestamp("polar_modified_at", { withTimezone: true }),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [
    index("billing_subscriptions_workspace_idx").on(table.workspaceId),
    index("billing_subscriptions_user_idx").on(table.userId),
  ],
);

export const billingOrders = pgTable(
  "billing_orders",
  {
    id: text("id").primaryKey(),
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id"),
    polarCustomerId: text("polar_customer_id"),
    productId: text("product_id"),
    subscriptionId: text("subscription_id"),
    status: text("status").notNull(),
    totalAmount: integer("total_amount"),
    currency: text("currency"),
    createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [index("billing_orders_workspace_idx").on(table.workspaceId)],
);

export const billingWebhookEvents = pgTable(
  "billing_webhook_events",
  {
    id: text("id").primaryKey(),
    type: text("type").notNull(),
    receivedAt: timestamp("received_at", { withTimezone: true }).notNull().defaultNow(),
    processedAt: timestamp("processed_at", { withTimezone: true }),
  },
  (table) => [uniqueIndex("billing_webhook_events_id").on(table.id)],
);

export const workspaceUsage = pgTable(
  "workspace_usage",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    period: text("period").notNull(),
    scoredLeads: integer("scored_leads").notNull().default(0),
    deepSearches: integer("deep_searches").notNull().default(0),
    seoCredits: integer("seo_credits").notNull().default(0),
    seoQuestions: integer("seo_questions").notNull().default(0),
    updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
  },
  (table) => [primaryKey({ columns: [table.workspaceId, table.period] })],
);

/* -------------------------------------------------------------------------- */
/* Integrations                                                                */
/* -------------------------------------------------------------------------- */

/**
 * One Google Search Console connection per workspace member. The refresh token
 * is encrypted at rest with GSC_TOKEN_ENCRYPTION_KEY; `selected_site_url` is the
 * property the user picked after Google's /webmasters/v3/sites listing.
 */
export const googleSearchConsoleConnections = pgTable(
  "google_search_console_connections",
  {
    workspaceId: uuid("workspace_id")
      .notNull()
      .references(() => workspaces.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    encryptedRefreshToken: text("encrypted_refresh_token").notNull(),
    selectedSiteUrl: text("selected_site_url"),
    scopes: text("scopes").array().notNull(),
    connectedAt: timestamp("connected_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.userId] }),
    index("gsc_connections_workspace_idx").on(table.workspaceId),
  ],
);

export type GoogleSearchConsoleConnection =
  typeof googleSearchConsoleConnections.$inferSelect;

export * from "./advice-schema";
export * from "./onboarding-schema";
export * from "./agent-auth-schema";
export * from "./usage-schema";
