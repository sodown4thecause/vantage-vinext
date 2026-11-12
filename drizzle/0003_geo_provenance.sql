CREATE TYPE "public"."geo_access_mode" AS ENUM('api', 'scraped_ui', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."geo_observation_status" AS ENUM('ok', 'error', 'partial', 'skipped');--> statement-breakpoint
CREATE TABLE "geo_citations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"observation_id" uuid NOT NULL,
	"url" text,
	"domain" text,
	"title" text,
	"snippet" text,
	"position" integer,
	"source_kind" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "geo_observations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"engine" text NOT NULL,
	"access_mode" "geo_access_mode" DEFAULT 'unknown' NOT NULL,
	"status" "geo_observation_status" NOT NULL,
	"model" text,
	"provider" text,
	"latency_ms" integer,
	"cost_usd" numeric(12, 6),
	"error" text,
	"raw_answer" text,
	"raw_answer_blob_ref" text,
	"metadata" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "geo_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"scan_run_id" uuid,
	"operation_id" text NOT NULL,
	"prompt" text NOT NULL,
	"prompt_key" text NOT NULL,
	"persona" text,
	"market" text,
	"mode" text DEFAULT 'geo' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "geo_citations" ADD CONSTRAINT "geo_citations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geo_citations" ADD CONSTRAINT "geo_citations_observation_id_geo_observations_id_fk" FOREIGN KEY ("observation_id") REFERENCES "public"."geo_observations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geo_observations" ADD CONSTRAINT "geo_observations_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geo_observations" ADD CONSTRAINT "geo_observations_run_id_geo_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."geo_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geo_runs" ADD CONSTRAINT "geo_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "geo_runs" ADD CONSTRAINT "geo_runs_scan_run_id_scan_runs_id_fk" FOREIGN KEY ("scan_run_id") REFERENCES "public"."scan_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "geo_citations_observation_idx" ON "geo_citations" USING btree ("observation_id");--> statement-breakpoint
CREATE INDEX "geo_citations_workspace_domain_idx" ON "geo_citations" USING btree ("workspace_id","domain");--> statement-breakpoint
CREATE UNIQUE INDEX "geo_observations_run_engine_unique" ON "geo_observations" USING btree ("run_id","engine");--> statement-breakpoint
CREATE INDEX "geo_observations_workspace_idx" ON "geo_observations" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "geo_runs_operation_prompt_unique" ON "geo_runs" USING btree ("workspace_id","operation_id","prompt_key");--> statement-breakpoint
CREATE INDEX "geo_runs_workspace_idx" ON "geo_runs" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "geo_runs_scan_run_idx" ON "geo_runs" USING btree ("scan_run_id");