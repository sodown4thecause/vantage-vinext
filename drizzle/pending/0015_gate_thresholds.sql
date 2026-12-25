-- Learning loop #196: calibrated per-question gate thresholds.
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Liam applies it
-- after explicit approval; then move it to drizzle/ and add the journal entry.
CREATE TABLE "gate_thresholds" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"model_id" text NOT NULL,
	"platform" text NOT NULL,
	"question" text NOT NULL,
	"threshold" real NOT NULL,
	"sample_size" integer DEFAULT 0 NOT NULL,
	"brier" real,
	"active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "gate_thresholds" ADD CONSTRAINT "gate_thresholds_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "gate_thresholds_active_uidx" ON "gate_thresholds" USING btree ("workspace_id","model_id","platform","question") WHERE "active";
--> statement-breakpoint
CREATE INDEX "gate_thresholds_workspace_idx" ON "gate_thresholds" USING btree ("workspace_id","model_id","platform");
