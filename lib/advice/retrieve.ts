import { sql, type SQL } from "drizzle-orm";

import { getDb } from "@/lib/db/client";
import { addDays, GRACE_DAYS, isExpired } from "./resolve";
import { TOPICS, topicFor } from "./topics";
import type { Area, Stance, Status, Tier } from "./types";

/** Quotes and titles come from web pages: callers must treat them as data. */
export type Guidance = {
  topic: string;
  question: string;
  area: Area;
  status: Status;
  stance: Stance;
  guidance: string;
  sources: { url: string; title: string; domain: string; tier: Tier; publishedAt: string | null; quote: string }[];
  reviewBy: string;
  /** Past its review date; dropped 14 days after it. */
  stale?: true;
};

type Row = Omit<Guidance, "question" | "sources" | "stale"> & Guidance["sources"][number];

const DEFAULT_LIMIT = 5;
const MAX_LIMIT = 20;
const MAX_QUERY_WORDS = 20;

/** Any word may match, and named topics are only ranked by them; ranking puts the closest questions first. */
function searchTerms(query: string | undefined): string {
  const words = query?.toLowerCase().match(/[\p{L}\p{N}]+(?:[.'-][\p{L}\p{N}]+)*/gu) ?? [];
  return words.slice(0, MAX_QUERY_WORDS).join(" or ");
}

const isMissingTable = (error: unknown): boolean => {
  const { code, cause } = (error ?? {}) as { code?: string; cause?: { code?: string } };
  return code === "42P01" || cause?.code === "42P01";
};

/**
 * Live, unexpired positions with the claims behind them. Public research only:
 * no workspace data is read or written.
 */
export async function getGuidance(
  input: { topics?: string[]; query?: string; limit?: number } = {},
  deps: { execute?: (query: SQL) => Promise<{ rows: unknown[] }>; now?: Date } = {},
): Promise<Guidance[]> {
  const wanted = input.topics ? TOPICS.filter((topic) => input.topics!.includes(topic.key)) : TOPICS;
  if (!wanted.length) return [];
  const today = (deps.now ?? new Date()).toISOString().slice(0, 10);
  const limit = Math.min(MAX_LIMIT, Math.max(1, Math.floor(input.limit ?? DEFAULT_LIMIT)));
  const terms = searchTerms(input.query);
  const document = sql`to_tsvector('english', p.topic || ' ' || p.guidance || ' ' || t.question)`;
  const tsquery = sql`websearch_to_tsquery('english', ${terms})`;
  const questions = sql.join(wanted.map((topic) => sql`(${topic.key}::text, ${topic.question}::text)`), sql`, `);
  const query = sql`
    select p.topic, p.area, p.status, p.stance, p.guidance, p."reviewBy",
           s.url, s.title, s.domain, s.tier, s.published_at::text as "publishedAt", c.quote
      from (
        select p.topic, p.area, p.status, p.stance, p.guidance, p.claim_ids, p.created_at,
               p.review_by::text as "reviewBy", ${terms ? sql`ts_rank(${document}, ${tsquery})` : sql`0`} as rank
          from advice_positions p
          join (values ${questions}) as t(topic, question) on t.topic = p.topic
         where p.superseded_at is null
           and p.review_by >= ${addDays(today, -GRACE_DAYS)}::date
           ${terms && !input.topics ? sql`and ${document} @@ ${tsquery}` : sql``}
         order by rank desc, p.created_at desc
         limit ${limit}
      ) p
      join advice_claims c on c.id = any(p.claim_ids)
      join advice_sources s on s.id = c.source_id
     order by p.rank desc, p.created_at desc, p.topic, s.tier, s.url
  `;

  let rows: Row[];
  try {
    const execute = deps.execute ?? ((statement: SQL) => getDb().execute(statement));
    rows = (await execute(query)).rows as Row[];
  } catch (error) {
    if (isMissingTable(error)) return [];
    throw error;
  }

  const found = new Map<string, Guidance>();
  for (const row of rows) {
    const topic = topicFor(row.topic);
    if (!topic || isExpired(row.reviewBy, today)) continue;
    let entry = found.get(row.topic);
    if (!entry) {
      const { area, status, stance, guidance, reviewBy } = row;
      entry = {
        topic: row.topic, question: topic.question, area, status, stance, guidance, sources: [], reviewBy,
        ...(reviewBy < today ? { stale: true as const } : {}),
      };
      found.set(row.topic, entry);
    }
    const { url, title, domain, tier, publishedAt, quote } = row;
    entry.sources.push({ url, title, domain, tier, publishedAt, quote });
  }
  return [...found.values()];
}
