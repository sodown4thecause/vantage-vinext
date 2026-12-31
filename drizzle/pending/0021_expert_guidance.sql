-- Expert guidance: allow-listed sources, their claims, one live position per
-- topic and the research queue. Public research only: no workspace column.
-- PINNED UNAPPLIED: deliberately NOT listed in drizzle/meta/_journal.json, so
-- no migrator (including test/global-setup.ts) will apply it. Rehearse it on a
-- Neon branch before a long-lived one; then move it to drizzle/ and add the
-- journal entry.
CREATE TABLE "advice_sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"url" text NOT NULL,
	"domain" text NOT NULL,
	"title" text NOT NULL,
	"tier" smallint NOT NULL,
	"published_at" date,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	"content_hash" text NOT NULL,
	CONSTRAINT "advice_sources_tier_check" CHECK ("tier" between 1 and 4)
);
--> statement-breakpoint
CREATE UNIQUE INDEX "advice_sources_url_uidx" ON "advice_sources" USING btree ("url");
--> statement-breakpoint
CREATE TABLE "advice_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"source_id" uuid NOT NULL,
	"topic" text NOT NULL,
	"stance" text NOT NULL,
	"statement" text NOT NULL,
	"quote" text NOT NULL,
	"sample_size" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "advice_claims_stance_check" CHECK ("stance" in ('do', 'avoid', 'no_effect', 'depends'))
);
--> statement-breakpoint
ALTER TABLE "advice_claims" ADD CONSTRAINT "advice_claims_source_id_advice_sources_id_fk" FOREIGN KEY ("source_id") REFERENCES "public"."advice_sources"("id") ON DELETE cascade ON UPDATE no action;
--> statement-breakpoint
CREATE UNIQUE INDEX "advice_claims_source_topic_uidx" ON "advice_claims" USING btree ("source_id","topic");
--> statement-breakpoint
CREATE INDEX "advice_claims_topic_idx" ON "advice_claims" USING btree ("topic");
--> statement-breakpoint
CREATE TABLE "advice_positions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"topic" text NOT NULL,
	"area" text NOT NULL,
	"status" text NOT NULL,
	"stance" text NOT NULL,
	"guidance" text NOT NULL,
	"claim_ids" uuid[] NOT NULL,
	"best_tier" smallint NOT NULL,
	"domains" integer NOT NULL,
	"newest_evidence" date,
	"review_by" date NOT NULL,
	"superseded_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "advice_positions_status_check" CHECK ("status" in ('settled', 'contested'))
);
--> statement-breakpoint
CREATE UNIQUE INDEX "advice_positions_live_topic_uidx" ON "advice_positions" USING btree ("topic") WHERE "superseded_at" is null;
--> statement-breakpoint
CREATE INDEX "advice_positions_search_idx" ON "advice_positions" USING gin (to_tsvector('english', "topic" || ' ' || "guidance"));
--> statement-breakpoint
CREATE TABLE "advice_topic_checks" (
	"topic" text PRIMARY KEY NOT NULL,
	"checked_at" timestamp with time zone DEFAULT now() NOT NULL,
	"seen" jsonb DEFAULT '{}'::jsonb NOT NULL
);
