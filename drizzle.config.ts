import { defineConfig } from "drizzle-kit";

/** Migrations are authored here and applied by `drizzle-orm/neon-http/migrator`. */
export default defineConfig({
  dialect: "postgresql",
  schema: "./lib/db/schema.ts",
  out: "./drizzle",
  dbCredentials: {
    url: process.env.DATABASE_URL ?? "",
  },
  strict: true,
  verbose: true,
});
