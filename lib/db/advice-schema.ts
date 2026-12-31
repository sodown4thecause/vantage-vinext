import { sql } from "drizzle-orm";
import { check, date, index, integer, jsonb, pgTable, smallint, text, timestamp, uniqueIndex, uuid } from "drizzle-orm/pg-core";

/**
 * Shared expert guidance (drizzle/pending/0021_expert_guidance.sql). This is
 * public research, never workspace data, so there is no workspace_id: nothing a
 * customer types or connects may be written here.
 */
export const adviceSources = pgTable("advice_sources", {
  id: uuid("id").defaultRandom().primaryKey(),
  url: text("url").notNull(),
  domain: text("domain").notNull(),
  title: text("title").notNull(),
  /** 1 platform's own docs, 2 research with data, 3 named case study, 4 respected practitioner. */
  tier: smallint("tier").notNull(),
  publishedAt: date("published_at"),
  fetchedAt: timestamp("fetched_at", { withTimezone: true }).notNull().defaultNow(),
  contentHash: text("content_hash").notNull(),
}, (table) => [
  uniqueIndex("advice_sources_url_uidx").on(table.url),
  check("advice_sources_tier_check", sql`${table.tier} between 1 and 4`),
]);

/** One source's answer to one topic question, with an exact quote found on the page. */
export const adviceClaims = pgTable("advice_claims", {
  id: uuid("id").defaultRandom().primaryKey(),
  sourceId: uuid("source_id").notNull().references(() => adviceSources.id, { onDelete: "cascade" }),
  topic: text("topic").notNull(),
  stance: text("stance").$type<"do" | "avoid" | "no_effect" | "depends">().notNull(),
  statement: text("statement").notNull(),
  quote: text("quote").notNull(),
  sampleSize: integer("sample_size"),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("advice_claims_source_topic_uidx").on(table.sourceId, table.topic),
  index("advice_claims_topic_idx").on(table.topic),
  check("advice_claims_stance_check", sql`${table.stance} in ('do', 'avoid', 'no_effect', 'depends')`),
]);

/** What Vantage advises. At most one live row per topic, enforced by the database. */
export const advicePositions = pgTable("advice_positions", {
  id: uuid("id").defaultRandom().primaryKey(),
  topic: text("topic").notNull(),
  area: text("area").$type<"seo" | "geo" | "listening" | "replying" | "content">().notNull(),
  status: text("status").$type<"settled" | "contested">().notNull(),
  stance: text("stance").$type<"do" | "avoid" | "no_effect" | "depends">().notNull(),
  guidance: text("guidance").notNull(),
  claimIds: uuid("claim_ids").array().notNull(),
  /** The strongest supporting tier and how many separate domains agree. */
  bestTier: smallint("best_tier").notNull(),
  domains: integer("domains").notNull(),
  newestEvidence: date("newest_evidence"),
  reviewBy: date("review_by").notNull(),
  supersededAt: timestamp("superseded_at", { withTimezone: true }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  uniqueIndex("advice_positions_live_topic_uidx").on(table.topic).where(sql`${table.supersededAt} is null`),
  index("advice_positions_search_idx").using("gin", sql`to_tsvector('english', ${table.topic} || ' ' || ${table.guidance})`),
  check("advice_positions_status_check", sql`${table.status} in ('settled', 'contested')`),
]);

/**
 * When each topic was last researched, so a topic that yields no position does
 * not stay first in the queue, and which page text it has already read.
 */
export const adviceTopicChecks = pgTable("advice_topic_checks", {
  topic: text("topic").primaryKey(),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
  /** Page URL to content hash; no page text is stored. */
  seen: jsonb("seen").$type<Record<string, string>>().notNull().default({}),
});
