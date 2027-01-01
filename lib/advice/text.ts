/** Deterministic text checks shared by extraction and guidance writing. */

/** What a reader sees: markdown syntax removed, whitespace collapsed. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s{0,3}(#{1,6}|>)\s+/gm, "")
    .replace(/\*\*|__|~~|`/g, "")
    .replace(/(?<![\p{L}\p{N}*_])([*_])(?=\S)([^*_\n]+)(?<=\S)\1(?![\p{L}\p{N}*_])/gu, "$2")
    .replace(/\s+/g, " ")
    .trim();
}

/** Whitespace and quote marks only: words must otherwise match exactly. */
export function normalise(text: string): string {
  return text
    .replace(/[\u2018\u2019\u201A\u2032]/g, "'")
    .replace(/[\u201C\u201D\u201E\u2033]/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/** A minus counts only where it cannot be a range or a hyphen: "-5%", not "3-5" or "GPT-5". */
export function numbersIn(text: string): string[] {
  return (text.match(/(?:(?<![^\s(])[-\u2212])?\d+(?:[.,]\d+)*/g) ?? []).map((value) => value.replace(/,/g, "").replace("\u2212", "-"));
}

/** True when every number in the text also appears in the evidence. */
export function numbersSupported(text: string, evidence: string): boolean {
  const known = new Set(numbersIn(evidence));
  return numbersIn(text).every((value) => known.has(value));
}

export const hasLink = (text: string) => /https?:\/\/|www\.|<<<|>>>/i.test(text);

const MONTHS = [
  "january", "february", "march", "april", "may", "june",
  "july", "august", "september", "october", "november", "december",
];

/** A real YYYY-MM-DD that is not after today, or null. */
export function pastDate(value: string | null | undefined, today: string): string | null {
  const day = value?.slice(0, 10);
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const parsed = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== day) return null;
  return day <= today ? day : null;
}

/** Whether the page shows this date, written as ISO or with an English month. */
export function showsDate(text: string, day: string): boolean {
  const [year, month, date] = day.split("-").map(Number) as [number, number, number];
  const name = MONTHS[month - 1]!;
  const monthPattern = `(?:${name}|${name.slice(0, 3)}\\.?)`;
  const datePattern = `0?${date}(?:st|nd|rd|th)?`;
  return new RegExp(
    `\\b(?:${day}|${monthPattern} ${datePattern},? ${year}|${datePattern} ${monthPattern},? ${year})\\b`,
    "i",
  ).test(normalise(text));
}
