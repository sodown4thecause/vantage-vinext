import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

import {
  billingOrders,
  billingSubscriptions,
  billingWebhookEvents,
  workspaceUsage,
} from "@/lib/db/schema";

describe("billing schema and pinned migration", () => {
  it("defines billing tables in the Drizzle schema", () => {
    expect(billingSubscriptions).toBeDefined();
    expect(billingOrders).toBeDefined();
    expect(billingWebhookEvents).toBeDefined();
    expect(workspaceUsage).toBeDefined();
  });

  it("keeps the billing migration pinned unapplied", () => {
    const journal = JSON.parse(
      readFileSync("drizzle/meta/_journal.json", "utf8"),
    ) as { entries: Array<{ tag: string }> };
    expect(journal.entries.map((entry) => entry.tag)).not.toContain("0009_billing");
  });

  it("ships the pending SQL needed for subscriptions, orders, webhook claims and usage", () => {
    const sql = readFileSync("drizzle/pending/0009_billing.sql", "utf8");
    expect(sql).toContain("PINNED UNAPPLIED");
    for (const table of [
      "billing_subscriptions",
      "billing_orders",
      "billing_webhook_events",
      "workspace_usage",
    ]) {
      expect(sql).toContain(`CREATE TABLE "${table}"`);
    }
    for (const column of [
      "polar_modified_at",
      "cancel_at_period_end",
      "processed_at",
      "scored_leads",
      "deep_searches",
      "seo_credits",
      "seo_questions",
    ]) {
      expect(sql).toContain(`"${column}"`);
    }
    expect(sql).toContain('CREATE INDEX "billing_subscriptions_workspace_idx"');
    expect(sql).toContain('CREATE UNIQUE INDEX "billing_webhook_events_id"');
  });
});
