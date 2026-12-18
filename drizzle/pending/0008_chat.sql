-- Chat-first workspace: transcript messages, chat-originated paid-call approvals,
-- and extra workspace context columns. PINNED UNAPPLIED: deliberately NOT listed
-- in drizzle/meta/_journal.json, so no migrator (including test/global-setup.ts)
-- will apply it. Liam applies it after explicit approval; then move it to
-- drizzle/0008_chat.sql and add the journal entry in the same change.
CREATE TABLE "workspace_messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"lane" text NOT NULL,
	"role" text NOT NULL,
	"parts" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "workspace_messages" ADD CONSTRAINT "workspace_messages_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces" ("id") ON DELETE cascade;
--> statement-breakpoint
CREATE INDEX "workspace_messages_workspace_created_idx" ON "workspace_messages" ("workspace_id", "created_at");
--> statement-breakpoint
CREATE TABLE "workspace_chat_approvals" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"workspace_id" uuid NOT NULL,
	"message_id" text NOT NULL,
	"tool_call_id" text NOT NULL,
	"input" jsonb NOT NULL,
	"estimate_usd" real NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	"result" jsonb
);
--> statement-breakpoint
ALTER TABLE "workspace_chat_approvals" ADD CONSTRAINT "workspace_chat_approvals_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces" ("id") ON DELETE cascade;
--> statement-breakpoint
CREATE INDEX "workspace_chat_approvals_workspace_status_idx" ON "workspace_chat_approvals" ("workspace_id", "status", "created_at");
--> statement-breakpoint
ALTER TABLE "workspace_context" ADD COLUMN "website" text;
--> statement-breakpoint
ALTER TABLE "workspace_context" ADD COLUMN "communities" text[];
--> statement-breakpoint
ALTER TABLE "workspace_context" ADD COLUMN "market" text;
