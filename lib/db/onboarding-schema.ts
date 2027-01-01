import { sql } from "drizzle-orm";
import { boolean, check, index, integer, jsonb, pgTable, text, timestamp, uuid } from "drizzle-orm/pg-core";
import type { OnboardingAnswers, OnboardingStep, ResearchDraft, ResearchStatus } from "@/lib/onboarding/types";
import { workspaces } from "./schema";

/** Onboarding chat progress (drizzle/pending/0022_workspace_onboarding.sql). Confirmed facts live in workspace_context. */
export const workspaceOnboarding = pgTable("workspace_onboarding", {
  workspaceId: uuid("workspace_id").primaryKey().references(() => workspaces.id, { onDelete: "cascade" }),
  step: text("step").$type<OnboardingStep>().notNull().default("website"),
  answers: jsonb("answers").$type<OnboardingAnswers>().notNull().default({}),
  researchStatus: text("research_status").$type<ResearchStatus>().notNull().default("idle"),
  research: jsonb("research").$type<ResearchDraft | null>(),
  researchStartedAt: timestamp("research_started_at", { withTimezone: true }),
  completedAt: timestamp("completed_at", { withTimezone: true }),
  updatedAt: timestamp("updated_at", { withTimezone: true }).notNull().defaultNow(),
});

/** What an AI engine answered about this workspace's brand or category, and who it cited. */
export const aiAnswerChecks = pgTable("ai_answer_checks", {
  id: uuid("id").defaultRandom().primaryKey(),
  workspaceId: uuid("workspace_id").notNull().references(() => workspaces.id, { onDelete: "cascade" }),
  engine: text("engine").$type<"chatgpt" | "perplexity" | "gemini" | "copilot">().notNull(),
  kind: text("kind").$type<"category" | "brand">().notNull(),
  prompt: text("prompt").notNull(),
  answer: text("answer").notNull(),
  brandMentioned: boolean("brand_mentioned").notNull(),
  brandPosition: integer("brand_position"),
  citedUrls: text("cited_urls").array().notNull(),
  checkedAt: timestamp("checked_at", { withTimezone: true }).notNull().defaultNow(),
}, (table) => [
  index("ai_answer_checks_workspace_idx").on(table.workspaceId, table.checkedAt),
  check("ai_answer_checks_engine_check", sql`${table.engine} in ('chatgpt', 'perplexity', 'gemini', 'copilot')`),
  check("ai_answer_checks_kind_check", sql`${table.kind} in ('category', 'brand')`),
]);
