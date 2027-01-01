import { sql } from "drizzle-orm";
import { bigint, check, index, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import { workspaces } from "./schema";

/** One row per paid provider call (drizzle/pending/0024_provider_usage.sql). No workspace means our own shared research. */
export const providerUsage = pgTable("provider_usage", {
  /** treg's call id, or `event:<usage_events id>` for a direct call. Also Polar's idempotency key. */
  id: text("id").primaryKey(),
  workspaceId: uuid("workspace_id").references(() => workspaces.id, { onDelete: "cascade" }),
  via: text("via").$type<"treg" | "direct">().notNull(),
  provider: text("provider").notNull(),
  feature: text("feature").notNull(),
  /** What the provider's work cost, in millionths of a dollar. */
  costMicro: bigint("cost_micro", { mode: "number" }).notNull(),
  /** What treg took from its own balance; null when it used our key. */
  chargedMicro: bigint("charged_micro", { mode: "number" }),
  createdAt: timestamp("created_at", { withTimezone: true }).notNull().defaultNow(),
  billedAt: timestamp("billed_at", { withTimezone: true }),
}, (table) => [
  index("provider_usage_workspace_idx").on(table.workspaceId, table.createdAt),
  index("provider_usage_unbilled_idx").on(table.createdAt).where(sql`${table.billedAt} is null`),
  check("provider_usage_via_check", sql`${table.via} in ('treg', 'direct')`),
  check("provider_usage_cost_check", sql`${table.costMicro} >= 0`),
]);
