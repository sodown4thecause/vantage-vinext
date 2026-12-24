-- Issue #180: the founder's choice on each thread, and the shadow gate verdict beside each pick.
ALTER TABLE "scan_picks" ADD COLUMN "gate_decision" text;
--> statement-breakpoint
ALTER TABLE "scan_picks" ADD COLUMN "gate_reason" text;
--> statement-breakpoint
ALTER TABLE "scan_picks" ADD COLUMN "gate_rule" text;
--> statement-breakpoint
ALTER TABLE "scan_picks" ADD COLUMN "gate_model" text;
--> statement-breakpoint
ALTER TABLE "scan_picks" ADD COLUMN "gate_rationale" text;
--> statement-breakpoint
CREATE TABLE "thread_decisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"thread_id" uuid NOT NULL,
	"run_id" uuid NOT NULL,
	"action" text NOT NULL,
	"skip_reason" text,
	"reply_text" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "thread_decisions_thread_fk" FOREIGN KEY ("workspace_id", "thread_id") REFERENCES "public"."threads" ("workspace_id", "id") ON DELETE cascade,
	CONSTRAINT "thread_decisions_run_fk" FOREIGN KEY ("workspace_id", "run_id") REFERENCES "public"."scan_runs" ("workspace_id", "id") ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX "thread_decisions_thread_uidx" ON "thread_decisions" ("workspace_id", "thread_id");
