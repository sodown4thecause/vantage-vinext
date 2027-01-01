import type { NeonQueryFunction } from "@neondatabase/serverless";

import type { Area, Claim, LivePosition, Stance, Status, Tier } from "./types";

export type TopicState = {
  topic: string;
  /** UTC timestamp of the last attempt. */
  checkedAt: string | null;
  reviewBy: string | null;
  /** Page URL to the hash of the text last read for this topic. */
  seen: Record<string, string>;
};
export type NewPage = { url: string; domain: string; title: string; tier: Tier; publishedAt: string | null; hash: string };
export type NewClaim = { stance: Stance; statement: string; quote: string; sampleSize: number | null };
export type NewPosition = {
  topic: string;
  area: Area;
  status: Status;
  stance: Stance;
  guidance: string;
  claimIds: string[];
  bestTier: Tier;
  domains: number;
  newestEvidence: string | null;
  reviewBy: string;
};

export interface AdviceStore {
  states(): Promise<TopicState[]>;
  claims(topic: string): Promise<Claim[]>;
  save(topic: string, page: NewPage, claim: NewClaim): Promise<void>;
  removeClaim(id: string): Promise<void>;
  live(topic: string): Promise<LivePosition | null>;
  /** Supersedes the live position and inserts the new one, atomically. */
  publish(position: NewPosition): Promise<void>;
  extend(id: string, reviewBy: string): Promise<void>;
  expire(id: string): Promise<void>;
  recordCheck(topic: string, seen: Record<string, string>): Promise<void>;
}

export function createNeonAdviceStore(sql: NeonQueryFunction<false, false>): AdviceStore {
  return {
    async states() {
      return (await sql`
        select coalesce(k.topic, p.topic) as topic,
               to_char(k.checked_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS') as "checkedAt",
               p.review_by::text as "reviewBy", coalesce(k.seen, '{}'::jsonb) as seen
          from advice_topic_checks k
          full outer join (select topic, review_by from advice_positions where superseded_at is null) p
            on p.topic = k.topic
      `) as TopicState[];
    },
    async claims(topic) {
      return (await sql`
        select c.id, s.url, s.title, s.domain, s.tier, s.published_at::text as "publishedAt",
               to_char(c.created_at at time zone 'UTC', 'YYYY-MM-DD') as "seenAt",
               c.stance, c.statement, c.quote, c.sample_size as "sampleSize"
          from advice_claims c
          join advice_sources s on s.id = c.source_id
         where c.topic = ${topic}
         order by s.tier, s.url
      `) as Claim[];
    },
    async save(topic, page, claim) {
      await sql.transaction([
        sql`
          insert into advice_sources (url, domain, title, tier, published_at, content_hash)
          values (${page.url}, ${page.domain}, ${page.title}, ${page.tier}, ${page.publishedAt}::date, ${page.hash})
          on conflict (url) do update
            set domain = excluded.domain, title = excluded.title, tier = excluded.tier,
                published_at = excluded.published_at, content_hash = excluded.content_hash, fetched_at = now()
        `,
        // A changed claim gets a new id, so the position that rests on it is rewritten.
        sql`
          insert into advice_claims as prior (source_id, topic, stance, statement, quote, sample_size)
          select id, ${topic}::text, ${claim.stance}::text, ${claim.statement}::text, ${claim.quote}::text, ${claim.sampleSize}::integer
            from advice_sources where url = ${page.url}
          on conflict (source_id, topic) do update
            set id = case when (prior.stance, prior.statement, prior.quote)
                            is distinct from (excluded.stance, excluded.statement, excluded.quote)
                          then excluded.id else prior.id end,
                stance = excluded.stance, statement = excluded.statement, quote = excluded.quote,
                sample_size = excluded.sample_size, created_at = now()
        `,
      ]);
    },
    async removeClaim(id) {
      await sql`delete from advice_claims where id = ${id}::uuid`;
    },
    async live(topic) {
      const [row] = (await sql`
        select id, stance, status, claim_ids as "claimIds", review_by::text as "reviewBy",
               best_tier as "bestTier", newest_evidence::text as "newestEvidence"
          from advice_positions
         where topic = ${topic} and superseded_at is null
      `) as LivePosition[];
      return row ?? null;
    },
    async publish(p) {
      await sql.transaction([
        sql`update advice_positions set superseded_at = now() where topic = ${p.topic} and superseded_at is null`,
        sql`
          insert into advice_positions
            (topic, area, status, stance, guidance, claim_ids, best_tier, domains, newest_evidence, review_by)
          values (${p.topic}, ${p.area}, ${p.status}, ${p.stance}, ${p.guidance}, ${p.claimIds}::uuid[],
                  ${p.bestTier}, ${p.domains}, ${p.newestEvidence}::date, ${p.reviewBy}::date)
        `,
      ]);
    },
    async extend(id, reviewBy) {
      await sql`update advice_positions set review_by = ${reviewBy}::date where id = ${id}::uuid and superseded_at is null`;
    },
    async expire(id) {
      await sql`update advice_positions set superseded_at = now() where id = ${id}::uuid and superseded_at is null`;
    },
    async recordCheck(topic, seen) {
      await sql`
        insert into advice_topic_checks (topic, seen, checked_at)
        values (${topic}, ${JSON.stringify(seen)}::jsonb, now())
        on conflict (topic) do update set seen = excluded.seen, checked_at = excluded.checked_at
      `;
    },
  };
}
