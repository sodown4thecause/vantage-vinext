import { createHash } from "node:crypto";
import { z } from "zod";

/** Scraped vendor pages are untrusted: they are only cleaned, stored and compared. */

export const MAX_CONTENT_BYTES = 100 * 1024;
const MIN_CONTENT_CHARS = 200;
/** Block and login markers only count on short pages; real pages can mention them in passing. */
const BLOCK_PAGE_MAX_CHARS = 2000;
const BLOCK_PAGE =
  /just a moment|checking your browser|verify(ing)? (that )?you('re| are) (a )?human|are you a robot|enable javascript and cookies|attention required|access denied|captcha|(sign|log) in to (continue|your account)|forgot (your )?password/i;

const COUNT = String.raw`\d[\d.,]*[kKmM]?\+?`;
const NOISE: [RegExp, string][] = [
  [/!\[[^\]]*\]\([^)]*\)/g, ""],
  [/(\]\([^)\s?]*)\?[^)\s]*\)/g, "$1)"],
  [/\b(\d+|an?) (second|minute|hour|day|week|month|year)s? ago\b|\bjust now\b|\byesterday\b/gi, ""],
  [new RegExp(String.raw`${COUNT}\s*(?=(stars?|forks?|watchers?|watching|views?|followers?|downloads?|likes?|comments?|reactions?)\b)`, "gi"), ""],
  [new RegExp(String.raw`\b(stars?|forks?|watch)[ \t]+${COUNT}`, "gi"), "$1"],
  [new RegExp(String.raw`\b(trusted by|join) ${COUNT}`, "gi"), "$1"],
];

export function normalisePage(text: string): string {
  return NOISE.reduce((out, [pattern, replacement]) => out.replace(pattern, replacement), text)
    .split(/\r?\n/)
    .map((line) => line.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n");
}

const text = z.union([z.string(), z.object({ raw_markdown: z.string() }).transform((value) => value.raw_markdown)]);
const pageShape = z.object({
  success: z.boolean().optional(),
  markdown: text.optional(),
  text: z.string().optional(),
  metadata: z.object({ statusCode: z.number().optional() }).optional(),
  status_code: z.number().optional(),
});
const wrapper = z.record(z.string(), z.unknown());

function findText(data: unknown, depth = 0): string | null {
  const record = wrapper.safeParse(data);
  if (!record.success) return null;
  const page = pageShape.safeParse(data);
  if (page.success) {
    const { success, markdown, text: plain, metadata, status_code } = page.data;
    if (success === false || (metadata?.statusCode ?? status_code ?? 200) >= 400) return null;
    const found = markdown ?? plain;
    if (found !== undefined) return found;
  }
  if (depth >= 2) return null;
  const { data: inner, output, result, results } = record.data;
  for (const next of [inner, output, result, Array.isArray(results) ? results[0] : undefined]) {
    const found = findText(next, depth + 1);
    if (found !== null) return found;
  }
  return null;
}

/** Normalised, capped page text, or null when the response is not a usable page. */
export function readPage(data: unknown): string | null {
  const found = findText(data);
  if (found === null) return null;
  const page = normalisePage(found);
  if (page.length < MIN_CONTENT_CHARS) return null;
  if (page.length < BLOCK_PAGE_MAX_CHARS && BLOCK_PAGE.test(page)) return null;
  // A cut through a multi-byte character decodes as U+FFFD, which is dropped.
  return Buffer.from(page).subarray(0, MAX_CONTENT_BYTES).toString("utf8").replace(/\uFFFD+$/, "");
}

export const sha256 = (value: string) => createHash("sha256").update(value).digest("hex");

/** Line counts that differ between two snapshots; moved lines do not count. */
export function diffLines(previous: string, next: string): { added: number; removed: number } {
  const left = new Map<string, number>();
  for (const line of previous.split("\n")) left.set(line, (left.get(line) ?? 0) + 1);
  let added = 0;
  for (const line of next.split("\n")) {
    const count = left.get(line) ?? 0;
    if (count > 0) left.set(line, count - 1);
    else added += 1;
  }
  return { added, removed: [...left.values()].reduce((sum, count) => sum + count, 0) };
}
