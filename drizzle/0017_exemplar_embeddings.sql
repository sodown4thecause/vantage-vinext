-- Learning loop #200: hybrid exemplar retrieval (embeddings + full text).
ALTER TABLE "exemplars" ADD COLUMN "embedding" halfvec(1024);
--> statement-breakpoint
CREATE INDEX "exemplars_embedding_hnsw" ON "exemplars" USING hnsw ("embedding" halfvec_cosine_ops);
--> statement-breakpoint
CREATE INDEX "exemplars_hybrid_text_idx" ON "exemplars" USING gin ((to_tsvector('english', coalesce("excerpt", '') || ' ' || coalesce("why", '')) || jsonb_to_tsvector('english', "tags", '["string"]')));
