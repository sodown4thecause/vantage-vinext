CREATE TABLE "google_search_console_connections" (
	"workspace_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"encrypted_refresh_token" text NOT NULL,
	"selected_site_url" text,
	"scopes" text[] NOT NULL,
	"connected_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "google_search_console_connections_workspace_id_user_id_pk" PRIMARY KEY("workspace_id","user_id")
);
--> statement-breakpoint
ALTER TABLE "google_search_console_connections" ADD CONSTRAINT "google_search_console_connections_workspace_id_workspaces_id_fk" FOREIGN KEY ("workspace_id") REFERENCES "public"."workspaces"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "gsc_connections_workspace_idx" ON "google_search_console_connections" USING btree ("workspace_id");
