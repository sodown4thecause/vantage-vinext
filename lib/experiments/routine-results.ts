import { createHash } from "node:crypto";
import { z } from "zod";
import { ROUTINE_SLUGS, type RoutineSlug } from "./types";

export const ROUTINE_SCHEMA = "vantage-routine-result/1";
const MAX_BYTES = 16 * 1024;

/** The only names a routine may count. They reach eval_results.details, so a free name could carry a handle. */
export const ROUTINE_COUNTS: Record<RoutineSlug, readonly string[]> = {
  "problem-radar": ["shown", "dropped", "under12h", "reddit", "x", "hn", "forums", "github"],
  "blind-reply": ["pairs", "candidateWins", "currentWins", "ties", "unsupportedClaims"],
  "reply-quality-am": ["checked", "passed", "failedSource", "failedNew", "failedDisclosure", "casesWritten"],
  "reply-quality-pm": ["checked", "problems", "posted", "stillUp", "answeredByAuthor", "removed", "locked"],
  "false-positive-hunt": ["checked", "falsePositives", "answered", "noOpening", "nothingNew", "noEvidence", "repeats", "tooOld", "wronglyDropped"],
  "claim-verification": ["checked", "supported", "tooStrong", "contradicted", "noSource"],
  "founder-review": ["shown", "answered", "worthAnswering", "alreadyAnswered", "noOpening", "nothingNew", "noEvidence", "daysSinceAnswer"],
  "offline-regression": ["jobs", "failed", "newFailures", "silentRoutines", "openPullRequests"],
  "evidence-journal": ["day", "entries", "withSource", "worthTotal", "cardsTotal", "answeredTotal", "repliesTotal", "outcomesTotal", "unsupportedTotal"],
  "seo-geo-baseline": ["questions", "cited", "named", "absent", "gscClicks", "gscImpressions", "pagesFailing"],
};
/** The one routine that compares a change with the current version. */
const TESTS_A_CHANGE: RoutineSlug = "blind-reply";

const count = z.number().int().min(0).max(1_000_000_000);
/** Every routine metric is a share. */
const metric = z.number().min(0).max(1).nullable();

export const routineResultSchema = z.strictObject({
  schema: z.literal(ROUTINE_SCHEMA),
  routine: z.enum(ROUTINE_SLUGS),
  runAt: z.iso.datetime({ offset: true }),
  status: z.enum(["done", "no_data", "failed"]),
  n: count,
  baseline: metric,
  variant: metric,
  criticalRegressions: count,
  counts: z.record(z.string(), count),
  /** The day the tested guidance was first used, so each candidate is judged alone. */
  candidate: z.iso.date().optional(),
  evidenceUrls: z.array(z.url({ protocol: /^https$/ }).max(2000)).max(10),
  note: z.string().max(500),
}).superRefine((result, context) => {
  const fail = (message: string) => context.addIssue({ code: "custom", message });
  const names = ROUTINE_COUNTS[result.routine];
  if (Object.keys(result.counts).some((key) => !names.includes(key))) fail("unknown count");
  if (names.some((name) => !(name in result.counts))) fail("missing count");
  if (result.routine !== TESTS_A_CHANGE ? result.candidate : result.status === "done" && !result.candidate) {
    fail("candidate");
  }
});
export type RoutineResult = z.infer<typeof routineResultSchema>;

export type RoutineExtract =
  | { ok: true; value: RoutineResult }
  | { ok: false; reason: "too_large" | "invalid_json" | "invalid_payload" };

function parseBlock(body: string): RoutineExtract {
  if (Buffer.byteLength(body) > MAX_BYTES) return { ok: false, reason: "too_large" };
  let raw: unknown;
  try {
    raw = JSON.parse(body);
  } catch {
    return { ok: false, reason: "invalid_json" };
  }
  const parsed = routineResultSchema.safeParse(raw);
  return parsed.success
    ? { ok: true, value: parsed.data }
    : { ok: false, reason: "invalid_payload" };
}

/** Every fenced json block that carries the schema marker, in file order. */
export function extractRoutineResults(text: string): RoutineExtract[] {
  const found: RoutineExtract[] = [];
  let block: string[] | null = null;
  for (const line of text.split(/\r?\n/)) {
    const fence = line.trim();
    if (fence === "```json") {
      block = [];
    } else if (block && fence === "```") {
      const body = block.join("\n");
      if (body.includes(ROUTINE_SCHEMA)) found.push(parseBlock(body));
      block = null;
    } else {
      block?.push(line);
    }
  }
  return found;
}

export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`;
  if (value && typeof value === "object") {
    const entries = Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : 1))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonicalJson(item)}`);
    return `{${entries.join(",")}}`;
  }
  return JSON.stringify(value);
}

export function payloadSha256(value: unknown): string {
  return createHash("sha256").update(canonicalJson(value)).digest("hex");
}
