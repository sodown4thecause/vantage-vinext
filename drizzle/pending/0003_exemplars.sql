-- Issue #89 exemplar feedback store.
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Liam applies it
-- after explicit approval; then move it to drizzle/0003_exemplars.sql and add
-- the journal entry in the same change.
CREATE TABLE "exemplars" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"community" text NOT NULL,
	"thread_id" text NOT NULL,
	"permalink" text NOT NULL,
	"canonical_permalink" text NOT NULL,
	"posted_at" timestamp with time zone NOT NULL,
	"excerpt" text DEFAULT '' NOT NULL,
	"judgment" text NOT NULL,
	"why" text NOT NULL,
	"tags" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"consent" jsonb NOT NULL,
	"policy_version" text NOT NULL,
	"weaker_excerpt" text,
	"approved_draft_diff" jsonb,
	"status" text DEFAULT 'saved' NOT NULL,
	"split" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "exemplars" ADD CONSTRAINT "exemplars_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "exemplars_workspace_permalink_uidx" ON "exemplars" USING btree ("workspace_id","canonical_permalink");
--> statement-breakpoint
CREATE INDEX "exemplars_workspace_idx" ON "exemplars" USING btree ("workspace_id","created_at");
--> statement-breakpoint
CREATE INDEX "exemplars_thread_idx" ON "exemplars" USING btree ("workspace_id","community","thread_id");
