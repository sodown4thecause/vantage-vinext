CREATE TYPE "public"."scan_run_kind" AS ENUM('first', 'scheduled');--> statement-breakpoint
CREATE TYPE "public"."scan_run_status" AS ENUM('queued', 'running', 'done', 'partial', 'failed');--> statement-breakpoint
CREATE TABLE "scan_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"kind" "scan_run_kind" NOT NULL,
	"status" "scan_run_status" DEFAULT 'queued' NOT NULL,
	"read" integer DEFAULT 0 NOT NULL,
	"relevant" integer DEFAULT 0 NOT NULL,
	"picked" integer DEFAULT 0 NOT NULL,
	"cost_usd" numeric(12, 6) DEFAULT '0' NOT NULL,
	"capped" boolean DEFAULT false NOT NULL,
	"attempts" integer DEFAULT 0 NOT NULL,
	"error" text,
	"started_at" timestamp with time zone,
	"finished_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "scan_runs" ADD CONSTRAINT "scan_runs_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "scan_runs_workspace_idx" ON "scan_runs" USING btree ("workspace_id","created_at");--> statement-breakpoint
CREATE INDEX "scan_runs_status_idx" ON "scan_runs" USING btree ("status","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "scan_runs_active_unique" ON "scan_runs" USING btree ("workspace_id") WHERE "scan_runs"."status" in ('queued', 'running');