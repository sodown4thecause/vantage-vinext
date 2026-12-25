-- Learning loop #198: pairwise model pre-screen before blind human eval.
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Liam applies it
-- after explicit approval; then move it to drizzle/ and add the journal entry.
CREATE TABLE "learning_pairwise" (
	"workspace_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"community" text NOT NULL,
	"thread_id" text NOT NULL,
	"threshold" real NOT NULL,
	"result" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	PRIMARY KEY ("workspace_id","run_id","community","thread_id")
);
--> statement-breakpoint
ALTER TABLE "learning_pairwise" ADD CONSTRAINT "learning_pairwise_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "learning_pairwise" ADD CONSTRAINT "learning_pairwise_run_fk" FOREIGN KEY ("workspace_id","run_id") REFERENCES "public"."learning_eval_runs"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "learning_pairwise_workspace_run_idx" ON "learning_pairwise" USING btree ("workspace_id","run_id");
