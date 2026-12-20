-- Issue #77 workspace ledger (approved and registered in drizzle/meta/_journal.json).
CREATE TABLE "workspace_ledger" (
    "id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
    "workspace_id" uuid NOT NULL,
    "kind" text NOT NULL,
    "topic" text NOT NULL,
    "summary" text NOT NULL,
    "source_url" text NOT NULL,
    "evidence_ref_id" text,
    "supersedes_id" uuid,
    "valid_until" timestamp with time zone,
    "written_by" text NOT NULL,
    "outcome_signal" text,
    "created_at" timestamp with time zone DEFAULT now() NOT NULL,
    CONSTRAINT "workspace_ledger_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces" ("id") ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX "workspace_ledger_workspace_entry_uidx" ON "workspace_ledger" ("workspace_id", "id");
--> statement-breakpoint
ALTER TABLE "workspace_ledger" ADD CONSTRAINT "workspace_ledger_supersedes_fk" FOREIGN KEY ("workspace_id", "supersedes_id") REFERENCES "workspace_ledger" ("workspace_id", "id");
--> statement-breakpoint
CREATE INDEX "workspace_ledger_workspace_created_idx" ON "workspace_ledger" ("workspace_id", "created_at");
