import { z } from "zod";

/*
 * Typed visual blocks an answer can carry. Ported from the OpenNext baseline
 * (lib/workspace/blocks.ts @71c667a) so saved artifacts validate identically:
 * block content is untrusted, so every field is bounded here.
 */

const text = (max: number) => z.string().trim().min(1).max(max);

const httpUrl = z
  .string()
  .trim()
  .max(2000)
  .refine((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" || url.protocol === "http:";
    } catch {
      return false;
    }
  }, { message: "Must be an http(s) URL" });

export const redditThreadBlockSchema = z.object({
  type: z.literal("reddit_thread"),
  subreddit: z.string().trim().max(100).nullable(),
  title: text(500),
  url: httpUrl,
  score: z.number().int().nullable(),
  excerpt: z.string().max(2000).default(""),
  comments: z
    .array(
      z.object({
        body: text(2000),
        score: z.number().int().nullable().default(null),
      }),
    )
    .max(5)
    .default([]),
});

const cell = z.union([z.string().max(500), z.number(), z.null()]);

export const tableBlockSchema = z
  .object({
    type: z.literal("table"),
    title: text(200),
    columns: z.array(text(80)).min(1).max(8),
    rows: z.array(z.array(cell)).max(100),
  })
  .refine(
    (table) => table.rows.every((row) => row.length === table.columns.length),
    { message: "Every row must have one cell per column" },
  );

export const chartBlockSchema = z.object({
  type: z.literal("chart"),
  kind: z.enum(["bar", "line"]),
  title: text(200),
  xLabel: z.string().max(80).default(""),
  yLabel: z.string().max(80).default(""),
  points: z
    .array(z.object({ label: text(40), value: z.number().finite() }))
    .min(1)
    .max(60),
});

export const textBlockSchema = z.object({
  type: z.literal("text"),
  text: text(12000),
});

export const researchCardBlockSchema = z.object({
  type: z.literal("research_card"),
  title: text(200),
  value: z.union([text(2000), z.number().finite()]),
  sourceUrl: httpUrl,
  sourceLabel: z.string().trim().max(120).optional(),
});

export const blockSchema = z.union([
  redditThreadBlockSchema,
  tableBlockSchema,
  chartBlockSchema,
  textBlockSchema,
  researchCardBlockSchema,
]);

export type Block = z.infer<typeof blockSchema>;

export const MAX_BLOCKS = 12;

/** Strict form for writes: every block must validate. */
export const blockListSchema = z.array(blockSchema).min(1).max(MAX_BLOCKS);

/** A short plain-text stand-in for a block that failed validation, so the item still reads. */
export function fallbackText(raw: unknown): string {
  if (raw && typeof raw === "object") {
    const record = raw as Record<string, unknown>;
    const title =
      typeof record.title === "string" ? record.title.trim().slice(0, 200) : "";
    if (typeof record.text === "string" && record.text.trim()) {
      return record.text.trim().slice(0, 12000);
    }
    if (title) return `${title} (this visual couldn't be displayed)`;
  }
  return "This visual couldn't be displayed.";
}

/** Validates each block on its own; a bad block becomes text rather than hiding the rest. */
export function parseBlocks(raw: unknown): Block[] {
  if (!Array.isArray(raw)) return [];
  return raw.slice(0, MAX_BLOCKS).map((item) => {
    const parsed = blockSchema.safeParse(item);
    return parsed.success
      ? parsed.data
      : ({ type: "text", text: fallbackText(item) } as Block);
  });
}
