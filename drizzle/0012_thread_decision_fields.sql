-- Issue #180: decision provenance fields on the founder's thread choice.
ALTER TABLE "thread_decisions" ADD COLUMN "draft_hash" text;
--> statement-breakpoint
ALTER TABLE "thread_decisions" ADD COLUMN "policy_version" text DEFAULT 'abstention-gate/1' NOT NULL;
--> statement-breakpoint
ALTER TABLE "thread_decisions" ADD COLUMN "exemplar_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "thread_decisions" ADD COLUMN "receipt_ids" jsonb DEFAULT '[]'::jsonb NOT NULL;
--> statement-breakpoint
ALTER TABLE "thread_decisions" ADD COLUMN "model_route" text;
--> statement-breakpoint
ALTER TABLE "thread_decisions" ADD COLUMN "edit_diff" text;
