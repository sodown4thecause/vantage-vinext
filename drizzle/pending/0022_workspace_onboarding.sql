-- Onboarding chat progress and AI answer checks (lib/db/onboarding-schema.ts).
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Liam applies it
-- after explicit approval; then move it to drizzle/ and add the journal entry.
CREATE TABLE "workspace_onboarding" (
	"workspace_id" uuid PRIMARY KEY NOT NULL,
	"step" text DEFAULT 'website' NOT NULL,
	"answers" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"research_status" text DEFAULT 'idle' NOT NULL,
	"research" jsonb,
	"research_started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspace_onboarding" ADD CONSTRAINT "workspace_onboarding_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "ai_answer_checks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"engine" text NOT NULL,
	"kind" text NOT NULL,
	"prompt" text NOT NULL,
	"answer" text NOT NULL,
	"brand_mentioned" boolean NOT NULL,
	"brand_position" integer,
	"cited_urls" text[] NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ai_answer_checks_engine_check" CHECK ("engine" in ('chatgpt','perplexity','gemini','copilot')),
	CONSTRAINT "ai_answer_checks_kind_check" CHECK ("kind" in ('category','brand'))
);
--> statement-breakpoint
ALTER TABLE "ai_answer_checks" ADD CONSTRAINT "ai_answer_checks_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "ai_answer_checks_workspace_idx" ON "ai_answer_checks" USING btree ("workspace_id","checked_at");
