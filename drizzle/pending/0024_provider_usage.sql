-- What each paid provider call cost, per customer (lib/db/usage-schema.ts).
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Liam applies it
-- after explicit approval; then move it to drizzle/ and add the journal entry.
-- Amounts and labels only. What was searched for is never stored here.
CREATE TABLE "provider_usage" (
	"id" text PRIMARY KEY NOT NULL,
	"workspace_id" uuid,
	"via" text NOT NULL,
	"provider" text NOT NULL,
	"feature" text NOT NULL,
	"cost_micro" bigint NOT NULL,
	"charged_micro" bigint,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"billed_at" timestamp with time zone,
	CONSTRAINT "provider_usage_via_check" CHECK ("provider_usage"."via" in ('treg', 'direct')),
	CONSTRAINT "provider_usage_cost_check" CHECK ("provider_usage"."cost_micro" >= 0)
);
--> statement-breakpoint
ALTER TABLE "provider_usage" ADD CONSTRAINT "provider_usage_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "provider_usage_workspace_idx" ON "provider_usage" USING btree ("workspace_id","created_at");
--> statement-breakpoint
CREATE INDEX "provider_usage_unbilled_idx" ON "provider_usage" USING btree ("created_at") WHERE "provider_usage"."billed_at" is null;
