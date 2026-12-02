ALTER TABLE "evidence" ADD COLUMN "retrieved_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "evidence" ADD COLUMN "expires_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "evidence_chunks" ADD COLUMN "start_offset" integer;--> statement-breakpoint
ALTER TABLE "evidence_chunks" ADD COLUMN "end_offset" integer;--> statement-breakpoint
CREATE INDEX IF NOT EXISTS "evidence_chunks_text_search_idx" ON "evidence_chunks" USING gin (to_tsvector('english', "text"));