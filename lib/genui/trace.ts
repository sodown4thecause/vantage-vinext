/**
 * Number tracing: which figures in a visual appear in the same message's tool
 * results. Pure and total: bad input gives fewer source numbers, never a throw.
 */
export type SourceNumber = { value: number; estimate: boolean; percentOnly?: boolean };
export type TraceIndex = SourceNumber[];
/** A figure shown to the reader. step is the size of its last written digit. */
export type Claim = { value: number; step: number; percent: boolean; anySign?: boolean };
export type TraceStatus = "traced" | "estimate" | "untraced";

const MAX_SOURCES = 5000;
const MAX_DEPTH = 12;
const SKIP_KEY = /(^id$|Id$|^urls?$|At$|^asOf$|[Dd]ate$|^reviewBy$|Hash$|Offset$|^ordinal$|^score$|^tier$)/;
const NOISE = /\b[a-z][a-z0-9+.-]*:\/\/\S+|\b\d{4}-\d{2}-\d{2}(?:T[\d:.+Z-]*)?|\b[0-9a-f]{8}-[0-9a-f-]{27}\b|(?<=^|\s)\/\S+/gi;
const NUMBER = /(?<![\p{L}\p{N}_.])(?<!\p{L}-)([-\u2212])?([$\u20ac\u00a3])?(\d{1,3}(?:,\d{3})+|\d+)(\.\d+)?(%| percent\b|[kKmMbB](?![\p{L}]))?/gu;
const SCALE: Record<string, number> = { k: 1e3, m: 1e6, b: 1e9 };

const decimalsOf = (value: number) => {
  const text = String(value);
  return text.includes("e") ? 0 : (text.split(".")[1]?.length ?? 0);
};

export function claimFromNumber(value: number, percent: boolean, anySign = false): Claim {
  return { value, step: 10 ** -Math.min(decimalsOf(value), 9), percent, ...(anySign ? { anySign } : {}) };
}

/**
 * "all" reads every number. "marked" is for prose and labels: only percentages,
 * money, abbreviated figures and values of 100 or more that are not years.
 */
export function claimsFromText(text: unknown, mode: "all" | "marked"): Claim[] {
  if (typeof text !== "string") return [];
  const claims: Claim[] = [];
  for (const match of text.slice(0, 4000).replace(NOISE, " ").matchAll(NUMBER)) {
    const [, , money, whole, fraction = "", suffix = ""] = match;
    const scale = SCALE[suffix.toLowerCase()] ?? 1;
    const value = Number(whole.replace(/,/g, "") + fraction) * scale;
    const percent = /%|percent/.test(suffix);
    const year = !whole.includes(",") && !fraction && value >= 1900 && value <= 2100;
    if (mode === "marked" && !money && !percent && scale === 1 && (value < 100 || year)) continue;
    claims.push({ value, step: scale * 10 ** -Math.max(0, fraction.length - 1), percent, anySign: true });
  }
  return claims;
}

/** A table cell: a figure is read whole, a label only for data-like numbers. */
export function claimsFromCell(cell: unknown): Claim[] {
  if (typeof cell === "number") return Number.isFinite(cell) ? [claimFromNumber(cell, false)] : [];
  if (typeof cell !== "string") return [];
  return claimsFromText(cell, /^\s*[-\u2212]?[$\u20ac\u00a3]?\d/.test(cell) ? "all" : "marked");
}

export function collectToolNumbers(parts: unknown): TraceIndex {
  const found: TraceIndex = [];
  const seen = new Set<object>();
  const push = (value: number, estimate: boolean, percentOnly = false) => {
    if (found.length < MAX_SOURCES && Number.isFinite(value)) found.push({ value, estimate, ...(percentOnly ? { percentOnly } : {}) });
  };
  /** The sum of a listed series or column, and each value's share of it. */
  const derive = (values: unknown[], estimate: boolean) => {
    if (values.length < 2 || values.length > 50 || !values.every((v) => typeof v === "number" && Number.isFinite(v))) return;
    const list = values as number[];
    const total = list.reduce((sum, v) => sum + v, 0);
    push(Math.round(total * 1e6) / 1e6, estimate);
    if (total > 0) for (const v of list) push((v / total) * 100, estimate, true);
  };
  const walk = (node: unknown, estimate: boolean, depth: number) => {
    if (depth > MAX_DEPTH || found.length >= MAX_SOURCES) return;
    if (typeof node === "number") return push(node, estimate);
    if (typeof node === "string") {
      for (const claim of claimsFromText(node, "all")) push(claim.value, estimate);
      return;
    }
    if (!node || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) {
      derive(node, estimate);
      for (const item of node.slice(0, MAX_SOURCES)) walk(item, estimate, depth + 1);
      return;
    }
    const record = node as Record<string, unknown>;
    const guessed = estimate || record.basis === "estimate" || (typeof record.title === "string" && /estimat/i.test(record.title) && Array.isArray(record.points));
    if (Array.isArray(record.points)) derive(record.points.map((p) => (p as { value?: unknown } | null)?.value), guessed);
    if (Array.isArray(record.columns) && Array.isArray(record.rows)) {
      const rows = record.rows.filter(Array.isArray).slice(0, 100) as unknown[][];
      record.columns.slice(0, 20).forEach((column, i) => {
        const cells = rows.map((row) => row[i]);
        const columnGuess = guessed || /estimat/i.test(String(column));
        derive(cells, columnGuess);
        for (const cell of cells) walk(cell, columnGuess, depth + 1);
      });
      return;
    }
    for (const [key, value] of Object.entries(record)) if (!SKIP_KEY.test(key)) walk(value, guessed, depth + 1);
  };
  try {
    for (const part of Array.isArray(parts) ? parts : []) {
      const p = part as { type?: unknown; state?: unknown; output?: unknown } | null;
      if (typeof p?.type !== "string" || p.state !== "output-available") continue;
      if (p.type === "dynamic-tool" || p.type.startsWith("tool-")) walk(p.output, false, 0);
    }
  } catch {
    // A hostile output only means fewer traced numbers.
  }
  return found;
}

function matches(claim: Claim, source: SourceNumber): boolean {
  if (source.percentOnly && !claim.percent) return false;
  const shown = claim.anySign ? Math.abs(claim.value) : claim.value;
  const actual = claim.anySign ? Math.abs(source.value) : source.value;
  if (shown === 0) return actual === 0;
  const candidates = [actual];
  if (claim.percent && Math.abs(actual) <= 1) candidates.push(actual * 100);
  if (!claim.percent && Math.abs(shown) < 1) candidates.push(actual / 100);
  return candidates.some((candidate) => {
    const off = Math.abs(shown - candidate);
    if (off <= claim.step / 2 + 1e-9) return true;
    // 12,300 for 12,345: trailing zeros, at least two significant digits, within 1%.
    if (!Number.isInteger(shown) || Math.abs(shown) < 1000) return false;
    const digits = String(Math.abs(shown));
    const zeros = digits.length - digits.replace(/0+$/, "").length;
    return zeros > 0 && digits.length - zeros >= 2 && off <= 10 ** zeros / 2 && off <= Math.abs(candidate) / 100;
  });
}

export function traceClaims(index: TraceIndex, claims: Claim[]): TraceStatus {
  let estimated = false;
  for (const claim of claims.slice(0, 500)) {
    let found = false;
    let measured = false;
    for (const source of index) {
      if (!matches(claim, source)) continue;
      found = true;
      if (!source.estimate) {
        measured = true;
        break;
      }
    }
    if (!found) return "untraced";
    estimated ||= !measured;
  }
  return estimated ? "estimate" : "traced";
}
