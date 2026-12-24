-- Issue #179: the threads each scan picks, and why (approval steps removed 24 Dec 2026).
CREATE TABLE "threads" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"thread_key" text NOT NULL,
	"url" text NOT NULL,
	"title" text NOT NULL,
	"source" text NOT NULL,
	"excerpt" text NOT NULL,
	"mocked" boolean DEFAULT false NOT NULL,
	"posted_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "threads_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces" ("id") ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX "threads_workspace_key_uidx" ON "threads" ("workspace_id", "thread_key");
--> statement-breakpoint
CREATE UNIQUE INDEX "threads_workspace_id_uidx" ON "threads" ("workspace_id", "id");
--> statement-breakpoint
CREATE UNIQUE INDEX "scan_runs_workspace_id_uidx" ON "scan_runs" ("workspace_id", "id");
--> statement-breakpoint
CREATE TABLE "scan_picks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"rank" integer NOT NULL,
	"score" real NOT NULL,
	"model" text NOT NULL,
	"reason" text NOT NULL,
	"intent" text NOT NULL,
	"window" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "scan_picks_run_fk" FOREIGN KEY ("workspace_id", "run_id") REFERENCES "public"."scan_runs" ("workspace_id", "id") ON DELETE cascade,
	CONSTRAINT "scan_picks_thread_fk" FOREIGN KEY ("workspace_id", "thread_id") REFERENCES "public"."threads" ("workspace_id", "id") ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX "scan_picks_run_thread_uidx" ON "scan_picks" ("run_id", "thread_id");
--> statement-breakpoint
CREATE INDEX "scan_picks_workspace_created_idx" ON "scan_picks" ("workspace_id", "created_at");
