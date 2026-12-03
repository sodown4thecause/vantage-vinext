-- Slice B 7-day follow-up watcher: one watch per founder reply permalink,
-- scoped to a workspace. Observed outcomes are cited rows in workspace_ledger.
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Liam applies it
-- after explicit approval; then move it to drizzle/0007_followups.sql and add
-- the journal entry in the same change.
CREATE TABLE "followup_watches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"permalink" text NOT NULL,
	"thread_permalink" text NOT NULL,
	"posted_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"status" text NOT NULL,
	"handled_at" timestamp with time zone,
	"outcomes" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "followup_watches_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces" ("id") ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX "followup_watches_workspace_permalink_uidx" ON "followup_watches" ("workspace_id", "permalink");
--> statement-breakpoint
CREATE INDEX "followup_watches_workspace_status_idx" ON "followup_watches" ("workspace_id", "status", "expires_at");
