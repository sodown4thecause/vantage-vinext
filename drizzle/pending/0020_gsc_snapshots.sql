-- Experiment loop: Search Console query snapshots and opportunities.
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Liam applies it
-- after explicit approval; then move it to drizzle/ and add the journal entry.
CREATE TABLE "gsc_query_snapshots" (
	"workspace_id" uuid NOT NULL,
	"site_url" text NOT NULL,
	"query" text NOT NULL,
	"page" text NOT NULL,
	"day_start" date NOT NULL,
	"day_end" date NOT NULL,
	"clicks" integer NOT NULL,
	"impressions" integer NOT NULL,
	"position" real NOT NULL,
	"ctr" real NOT NULL,
	CONSTRAINT "gsc_query_snapshots_pk" PRIMARY KEY("workspace_id","site_url","query","page","day_start","day_end")
);
--> statement-breakpoint
ALTER TABLE "gsc_query_snapshots" ADD CONSTRAINT "gsc_query_snapshots_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "gsc_query_snapshots_window_idx" ON "gsc_query_snapshots" USING btree ("workspace_id","site_url","day_end","day_start");
--> statement-breakpoint
CREATE TABLE "gsc_opportunities" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"site_url" text NOT NULL,
	"rule" text NOT NULL,
	"query" text NOT NULL,
	"page" text NOT NULL,
	"evidence" jsonb NOT NULL,
	"score" real NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_day" date NOT NULL,
	CONSTRAINT "gsc_opportunities_uidx" UNIQUE("workspace_id","site_url","rule","query","page","created_day")
);
--> statement-breakpoint
ALTER TABLE "gsc_opportunities" ADD CONSTRAINT "gsc_opportunities_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
