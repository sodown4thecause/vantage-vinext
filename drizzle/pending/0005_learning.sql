-- Issue #90 reviewed-learning store: skill versions, blind eval runs, scores.
-- 0005 because 0004_exemplars.sql (#89) owns the 0004 slot.
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Liam applies it
-- after explicit approval; then move it to drizzle/0005_learning.sql and add
-- the journal entry in the same change.
CREATE TABLE "learning_skill_versions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"community" text NOT NULL,
	"version" integer NOT NULL,
	"parent_version_id" uuid,
	"kind" text NOT NULL,
	"diff" text NOT NULL,
	"exemplar_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"rationale" text DEFAULT '' NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"actor" text,
	"promoted_at" timestamp with time zone,
	"promoted_by" text,
	"eval_run_id" uuid,
	"rolled_back_at" timestamp with time zone,
	"rolled_back_by" text
);
--> statement-breakpoint
CREATE TABLE "learning_eval_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"proposal_id" uuid NOT NULL,
	"seed" integer NOT NULL,
	"lift_target_pp" integer DEFAULT 10 NOT NULL,
	"threads" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"candidates" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"orders" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"exemplar_ids" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"status" text DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "learning_eval_scores" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"community" text NOT NULL,
	"thread_id" text NOT NULL,
	"preferred" text NOT NULL,
	"critical_citation" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"critical_policy" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"actor" text NOT NULL,
	"scored_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "learning_skill_versions" ADD CONSTRAINT "learning_skill_versions_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_eval_runs" ADD CONSTRAINT "learning_eval_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_eval_scores" ADD CONSTRAINT "learning_eval_scores_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
-- Composite-FK targets: (workspace_id, id) unique so references stay in-workspace.
CREATE UNIQUE INDEX "learning_skill_versions_workspace_id_uidx" ON "learning_skill_versions" USING btree ("workspace_id","id");
--> statement-breakpoint
CREATE UNIQUE INDEX "learning_eval_runs_workspace_id_uidx" ON "learning_eval_runs" USING btree ("workspace_id","id");
--> statement-breakpoint
-- Workspace-scoped links: an eval must point at a real proposal in the SAME
-- workspace, a score at a real run, lineage/audit at real rows. CASCADE keeps
-- evidence with its proposal; NO ACTION (statement-end check, unlike RESTRICT)
-- protects lineage/gating evidence from direct deletes while still allowing
-- the workspace cascade to remove every row in one statement.
ALTER TABLE "learning_eval_runs" ADD CONSTRAINT "learning_eval_runs_proposal_fk" FOREIGN KEY ("workspace_id","proposal_id") REFERENCES "public"."learning_skill_versions"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_eval_scores" ADD CONSTRAINT "learning_eval_scores_run_fk" FOREIGN KEY ("workspace_id","run_id") REFERENCES "public"."learning_eval_runs"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_skill_versions" ADD CONSTRAINT "learning_skill_versions_parent_fk" FOREIGN KEY ("workspace_id","parent_version_id") REFERENCES "public"."learning_skill_versions"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_skill_versions" ADD CONSTRAINT "learning_skill_versions_eval_run_fk" FOREIGN KEY ("workspace_id","eval_run_id") REFERENCES "public"."learning_eval_runs"("workspace_id","id") ON DELETE no action ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "learning_skill_versions_scope_version_uidx" ON "learning_skill_versions" USING btree ("workspace_id","community","version");
--> statement-breakpoint
CREATE INDEX "learning_skill_versions_workspace_idx" ON "learning_skill_versions" USING btree ("workspace_id","created_at");
--> statement-breakpoint
CREATE INDEX "learning_eval_runs_workspace_idx" ON "learning_eval_runs" USING btree ("workspace_id","created_at");
--> statement-breakpoint
CREATE UNIQUE INDEX "learning_eval_scores_run_thread_uidx" ON "learning_eval_scores" USING btree ("run_id","community","thread_id");
--> statement-breakpoint
CREATE INDEX "learning_eval_scores_workspace_idx" ON "learning_eval_scores" USING btree ("workspace_id");