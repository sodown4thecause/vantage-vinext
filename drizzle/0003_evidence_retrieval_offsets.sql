ALTER TABLE "evidence" ADD COLUMN "retrieved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "evidence" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "evidence_chunks" ADD COLUMN "start_offset" integer;--> statement-breakpoint
ALTER TABLE "evidence_chunks" ADD COLUMN "end_offset" integer;