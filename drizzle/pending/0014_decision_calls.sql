-- Learning loop #195: log every decision-model call and join it to thread_decisions.
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Liam applies it
-- after explicit approval; then move it to drizzle/ and add the journal entry.
CREATE TABLE "decision_calls" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid,
	"thread_key" text,
	"run_id" uuid,
	"stage" text NOT NULL,
	"model_id" text NOT NULL,
	"state_sha256" text NOT NULL,
	"probabilities" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"confidence" jsonb,
	"threshold" real,
	"thresholds" jsonb,
	"verdict" text,
	"latency_ms" integer DEFAULT 0 NOT NULL,
	"input_tokens" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "decision_calls" ADD CONSTRAINT "decision_calls_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "decision_calls_workspace_stage_created_idx" ON "decision_calls" USING btree ("workspace_id","stage","created_at");
--> statement-breakpoint
CREATE INDEX "decision_calls_thread_idx" ON "decision_calls" USING btree ("workspace_id","thread_key","stage","created_at");
--> statement-breakpoint
CREATE VIEW "decision_labels" AS
SELECT dc."workspace_id",
       dc."thread_key",
       dc."run_id",
       dc."model_id",
       CASE
         WHEN t."url" ~* '^https?://(www\.)?news\.ycombinator\.com([/:?#]|$)' THEN 'hn'
         WHEN t."url" ~* '^https?://([a-z0-9-]+\.)?reddit\.com([/:?#]|$)' THEN 'reddit'
         ELSE 'x'
       END AS "platform",
       dc."verdict",
       dc."threshold",
       dc."probabilities",
       dc."confidence",
       dc."created_at" AS "called_at",
       td."action",
       td."skip_reason",
       CASE
         WHEN td."action" IN ('use', 'edit') THEN true
         WHEN td."action" = 'skip' THEN false
         ELSE NULL
       END AS "positive"
FROM "decision_calls" dc
JOIN "threads" t
  ON t."workspace_id" = dc."workspace_id"
 AND t."thread_key" = dc."thread_key"
JOIN "thread_decisions" td
  ON td."workspace_id" = t."workspace_id"
 AND td."thread_id" = t."id"
 AND td."run_id" = dc."run_id"
WHERE dc."stage" = 'gate';
