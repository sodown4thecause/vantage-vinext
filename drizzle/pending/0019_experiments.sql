-- Experiment loop: registry, results, routine inbox, budgets and reports.
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Liam applies it
-- after explicit approval; then move it to drizzle/ and add the journal entry.
CREATE TABLE "experiments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"slug" text NOT NULL,
	"source" text NOT NULL,
	"kind" text NOT NULL,
	"segment" text,
	"hypothesis" text NOT NULL,
	"metric" text NOT NULL,
	"decision_rule" jsonb NOT NULL,
	"config" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"status" text DEFAULT 'proposed' NOT NULL,
	"priority" integer DEFAULT 100 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "experiments_workspace_slug_uidx" UNIQUE("workspace_id","slug"),
	CONSTRAINT "experiments_workspace_id_uidx" UNIQUE("workspace_id","id"),
	CONSTRAINT "experiments_source_check" CHECK ("source" in ('neon','aside')),
	CONSTRAINT "experiments_status_check" CHECK ("status" in ('proposed','active','paused','concluded'))
);
--> statement-breakpoint
ALTER TABLE "experiments" ADD CONSTRAINT "experiments_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "eval_results" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"experiment_id" uuid NOT NULL,
	"run_key" text NOT NULL,
	"run_day" date NOT NULL,
	"status" text NOT NULL,
	"n" integer DEFAULT 0 NOT NULL,
	"baseline" real,
	"variant" real,
	"delta" real,
	"verdict" text,
	"critical_regressions" integer DEFAULT 0 NOT NULL,
	"details" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT 0 NOT NULL,
	"started_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finished_at" timestamp with time zone,
	CONSTRAINT "eval_results_experiment_run_uidx" UNIQUE("experiment_id","run_key"),
	CONSTRAINT "eval_results_status_check" CHECK ("status" in ('running','done','no_data','skipped_budget','failed')),
	CONSTRAINT "eval_results_verdict_check" CHECK ("verdict" in ('win','loss','inconclusive'))
);
--> statement-breakpoint
ALTER TABLE "eval_results" ADD CONSTRAINT "eval_results_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
ALTER TABLE "eval_results" ADD CONSTRAINT "eval_results_experiment_fk" FOREIGN KEY ("workspace_id","experiment_id") REFERENCES "public"."experiments"("workspace_id","id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "eval_results_workspace_day_idx" ON "eval_results" USING btree ("workspace_id","run_day");
--> statement-breakpoint
CREATE TABLE "routine_inbox" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"routine" text NOT NULL,
	"run_at" timestamp with time zone NOT NULL,
	"payload" jsonb NOT NULL,
	"payload_sha256" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"reject_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"processed_at" timestamp with time zone,
	CONSTRAINT "routine_inbox_payload_uidx" UNIQUE("workspace_id","payload_sha256"),
	CONSTRAINT "routine_inbox_status_check" CHECK ("status" in ('pending','ingested','rejected'))
);
--> statement-breakpoint
ALTER TABLE "routine_inbox" ADD CONSTRAINT "routine_inbox_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "provider_budget_days" (
	"workspace_id" uuid NOT NULL,
	"provider" text NOT NULL,
	"day" date NOT NULL,
	"limit_units" numeric NOT NULL,
	"reserved" numeric DEFAULT 0 NOT NULL,
	"external" numeric DEFAULT 0 NOT NULL,
	"stopped_at" timestamp with time zone,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "provider_budget_days_pk" PRIMARY KEY("workspace_id","provider","day")
);
--> statement-breakpoint
ALTER TABLE "provider_budget_days" ADD CONSTRAINT "provider_budget_days_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "experiment_reports" (
	"workspace_id" uuid NOT NULL,
	"day" date NOT NULL,
	"report" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "experiment_reports_pk" PRIMARY KEY("workspace_id","day")
);
--> statement-breakpoint
ALTER TABLE "experiment_reports" ADD CONSTRAINT "experiment_reports_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE TABLE "competitor_snapshots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"url" text NOT NULL,
	"content_sha256" text NOT NULL,
	"content" text NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "competitor_snapshots" ADD CONSTRAINT "competitor_snapshots_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE INDEX "competitor_snapshots_latest_idx" ON "competitor_snapshots" USING btree ("workspace_id","url","fetched_at" DESC);
--> statement-breakpoint
CREATE UNIQUE INDEX "competitor_snapshots_day_uidx" ON "competitor_snapshots" USING btree ("workspace_id","url","content_sha256",(("fetched_at" at time zone 'utc')::date));
