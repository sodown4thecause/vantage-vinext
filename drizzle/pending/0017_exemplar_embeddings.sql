-- Learning loop #200: hybrid exemplar retrieval (embeddings + full text).
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Liam applies it
-- after explicit approval; then move it to drizzle/ and add the journal entry.
ALTER TABLE "exemplars" ADD COLUMN "embedding" halfvec(1024);
--> statement-breakpoint
CREATE INDEX "exemplars_embedding_hnsw" ON "exemplars" USING hnsw ("embedding" halfvec_cosine_ops);
--> statement-breakpoint
CREATE INDEX "exemplars_hybrid_text_idx" ON "exemplars" USING gin ((to_tsvector('english', coalesce("excerpt", '') || ' ' || coalesce("why", '')) || jsonb_to_tsvector('english', "tags", '["string"]')));
