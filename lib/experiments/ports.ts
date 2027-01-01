/**
 * Live ports for the experiment evaluators. Read-only SQL, workspace-scoped;
 * every provider call is metered first; provider and model text is capped.
 */
import type { NeonQueryFunction } from "@neondatabase/serverless";
import { z } from "zod";

import { decideChoiceDetailed, type ModelCallLimits } from "@/lib/ai/decision";
import { generateNeonReply } from "@/lib/ai/neon-gateway";
import { eligibleForLearning, splitForThread } from "@/lib/exemplars/store";
import type { ExemplarView } from "@/lib/exemplars/types";
import type { GateCalibrationRow } from "@/lib/gate/thresholds";
import type { EvaluatorPorts, GscRow, SearchItem, SearchProvider } from "./evaluators";
import { createTregClient, INTERNAL_CUSTOMER } from "@/lib/treg/client";
import type { Meter } from "./types";

/** Estimates, not billed prices: what each call reserves from the daily budget. */
export const PROVIDER_ESTIMATES = {
  decisionUsd: 0.002,
  generationUsd: 0.01,
  tregFreeRequests: 1,
} as const;

/** Hard cap sent to treg with every request. */
const TREG_MAX_COST_USD = 0.01;
const MODEL_TIMEOUT_MS = 60_000;
/** Keeps one generation under its $0.01 reservation on the default model. */
const MAX_OUTPUT_TOKENS = 2_000;
const TEXT_LIMIT = 2_000;
const ITEM_LIMIT = 20;

const SEARCH_ENDPOINTS: Partial<Record<SearchProvider, string>> = {
  reddit: "treg.reddit.search.posts",
  x: "treg.x.search.posts",
};

const record = z.record(z.string(), z.unknown());
const asRecord = (value: unknown): Record<string, unknown> => record.safeParse(value).data ?? {};

/** Live shape on 30 Dec 2026 was output.posts; the other containers guard against a provider switch behind the route. */
function resultList(body: unknown): unknown[] {
  const root = asRecord(body);
  const roots = [root.output, asRecord(root.output).data, root.raw, asRecord(root.raw).data, root, root.data];
  for (const candidate of roots) {
    if (Array.isArray(candidate)) return candidate;
    const container = asRecord(candidate);
    for (const key of ["posts", "results", "items", "tweets", "children", "data"]) {
      if (Array.isArray(container[key])) return container[key] as unknown[];
    }
  }
  throw new Error("Unreadable search response");
}

/** URL and text only: author fields are never read. */
function toItem(raw: unknown, provider: SearchProvider): SearchItem[] {
  const outer = asRecord(raw);
  const entry = typeof outer.data === "object" && outer.data ? asRecord(outer.data) : outer;
  const first = (...keys: string[]) =>
    keys.map((key) => entry[key]).find((value): value is string => typeof value === "string" && value.trim().length > 0) ?? "";
  let url = first("url", "permalink", "link", "tweet_url", "post_url");
  if (provider === "reddit" && url.startsWith("/r/")) url = `https://www.reddit.com${url}`;
  const text = [first("title"), first("text", "selftext", "body", "content", "snippet", "full_text")]
    .filter(Boolean)
    .join("\n")
    .slice(0, TEXT_LIMIT);
  // Many X posts are only a shortened link, which leaves nothing to judge.
  const words = text.replace(/https?:\/\/\S+/g, "").trim();
  return /^https:\/\/\S+$/.test(url) && url.length <= TEXT_LIMIT && words ? [{ url, text }] : [];
}

const answerSchema = z.object({
  text: z.string().optional(),
  sources: z.array(z.unknown()).optional(),
});

function sourceUrls(body: unknown): string[] {
  const root = asRecord(body);
  const output = asRecord(root.output);
  for (const candidate of [root.result, output.result, root.output, root]) {
    const answer = answerSchema.safeParse(candidate).data;
    if (!answer || (answer.text === undefined && !answer.sources)) continue;
    return (answer.sources ?? [])
      .map((source) => asRecord(source).url)
      .filter((url): url is string => typeof url === "string" && url.length <= TEXT_LIMIT)
      .slice(0, ITEM_LIMIT);
  }
  throw new Error("Unreadable answer response");
}

const indexList = z.array(z.string().regex(/^\d{1,4}$/)).max(1_000);
const historySchema = z.object({ asked: indexList, cited: indexList });

type ExemplarRow = Omit<ExemplarView, "source" | "createdAt" | "skipReason" | "targetStage"> & {
  community: string;
  threadId: string;
  permalink: string;
  postedAt: Date | string;
  createdAt: Date | string;
  skipReason: ExemplarView["skipReason"] | null;
  targetStage: ExemplarView["targetStage"] | null;
};

function toView({ community, threadId, permalink, postedAt, createdAt, skipReason, targetStage, ...row }: ExemplarRow): ExemplarView {
  return {
    ...row,
    source: { community, threadId, permalink, postedAt: new Date(postedAt).toISOString() },
    createdAt: new Date(createdAt).toISOString(),
    ...(skipReason ? { skipReason } : {}),
    ...(targetStage ? { targetStage } : {}),
  };
}

/** The Reddit collector stores /comments/<id>/ with no community; "reddit" is what the gate uses for those. */
function isTrainThread(source: string, url: string): boolean {
  const reddit = /reddit\.com\/(?:r\/([^/]+)\/)?comments\/([a-z0-9]+)/i.exec(url);
  return (reddit ? splitForThread(reddit[1] ?? "reddit", reddit[2]!) : splitForThread(source, url)) === "train";
}

export function createNeonPorts(options: {
  sql: NeonQueryFunction<false, false>;
  workspaceId: string;
  meter: Meter;
  experimentId: string;
  day: string;
  tregToken?: string;
  decide?: typeof decideChoiceDetailed;
  generate?: (prompt: string, limits: ModelCallLimits & { maxOutputTokens: number }) => Promise<string>;
  fetcher?: typeof fetch;
}): EvaluatorPorts {
  const { sql, workspaceId, meter, experimentId, day } = options;
  const decide = options.decide ?? decideChoiceDetailed;
  const generate = options.generate ?? ((prompt, limits) => generateNeonReply(prompt, undefined, limits));
  // One attempt per charge: the SDK would otherwise retry twice on one reservation.
  const limits = (): ModelCallLimits => ({ maxRetries: 0, abortSignal: AbortSignal.timeout(MODEL_TIMEOUT_MS) });

  const ports: EvaluatorPorts = {
    async labels(modelIds) {
      // Holdout threads belong to the blind gate, so no experiment may score them.
      return (await sql`
        select l.thread_key as "threadKey", l.platform, l.model_id as "modelId", l.probabilities, l.verdict,
               l.positive, l.skip_reason as "skipReason", l.called_at as "calledAt"
          from decision_labels l
          join threads t on t.workspace_id = l.workspace_id and t.thread_key = l.thread_key
         where l.workspace_id = ${workspaceId}::uuid
           and l.model_id = any(${modelIds})
           and l.positive is not null
           and l.called_at >= now() - interval '90 days'
           and not exists (
             select 1 from exemplars e
              where e.workspace_id = t.workspace_id
                and e.split = 'holdout'
                and (e.canonical_permalink = t.url or position(lower(e.thread_id) in lower(t.url)) > 0)
           )
         order by l.called_at desc
         limit 10000
      `) as GateCalibrationRow[];
    },

    async trainExemplars() {
      const rows = (await sql`
        select id, community, thread_id as "threadId", canonical_permalink as permalink,
               posted_at as "postedAt", excerpt, judgment, why, tags, consent,
               policy_version as "policyVersion", weaker_excerpt as "weakerExcerpt",
               approved_draft_diff as "approvedDraftDiff", skip_reason as "skipReason",
               target_stage as "targetStage", status, split, created_at as "createdAt"
          from exemplars
         where workspace_id = ${workspaceId}::uuid
           and split = 'train'
           and status = 'saved'
         order by created_at, id
         limit 500
      `) as ExemplarRow[];
      // The same opt-in gate the product applies before learning from an example.
      const views = rows.map(toView).filter(eligibleForLearning);
      const allowed = new Set(views.map((view) => view.id));
      const embeddings: Record<string, number[]> = {};
      try {
        const vectors = (await sql`
          select id, embedding::text as embedding
            from exemplars
           where workspace_id = ${workspaceId}::uuid
             and split = 'train'
             and status = 'saved'
             and embedding is not null
           limit 500
        `) as { id: string; embedding: string }[];
        for (const row of vectors) if (allowed.has(row.id)) embeddings[row.id] = z.array(z.number()).parse(JSON.parse(row.embedding));
      } catch (error) {
        // The embedding column is a pending migration (0017).
        if ((error as { code?: string }).code !== "42703") throw error;
      }
      return { views, embeddings };
    },

    async trainThreads(limit) {
      // Holdout exemplars are only used to leave their threads out.
      const rows = (await sql`
        select t.source, t.url, t.title, t.excerpt
          from threads t
         where t.workspace_id = ${workspaceId}::uuid
           and not t.mocked
           and t.source <> 'hn'
           and t.url !~* '//(www[.])?news[.]ycombinator[.]com'
           and not exists (
             select 1 from exemplars e
              where e.workspace_id = t.workspace_id
                and e.split = 'holdout'
                and (e.canonical_permalink = t.url or position(lower(e.thread_id) in lower(t.url)) > 0)
           )
         order by t.created_at, t.id
         limit 200
      `) as { source: string; url: string; title: string; excerpt: string }[];
      return rows
        .filter((row) => row.source !== "hn" && !/news\.ycombinator\.com/i.test(row.url))
        .filter((row) => isTrainThread(row.source, row.url))
        .slice(0, limit)
        .map(({ source, url, title, excerpt }) => ({ source, url, text: `${title}\n${excerpt}`.slice(0, TEXT_LIMIT) }));
    },

    async gscRows() {
      return (await sql`
        select query, page, clicks, impressions, position, ctr
          from gsc_query_snapshots
         where workspace_id = ${workspaceId}::uuid
           and (site_url, day_start, day_end) = (
             select site_url, day_start, day_end
               from gsc_query_snapshots
              where workspace_id = ${workspaceId}::uuid
              order by day_end desc, day_start desc, site_url
              limit 1
           )
         order by impressions desc
         limit 500
      `) as GscRow[];
    },

    async citationHistory() {
      const rows = (await sql`
        select details
          from eval_results
         where workspace_id = ${workspaceId}::uuid
           and experiment_id = ${experimentId}::uuid
           and status = 'done'
           and run_day >= ${day}::date - 13
         order by started_at desc
         limit 200
      `) as { details: unknown }[];
      return rows.flatMap((row) => historySchema.safeParse(row.details).data ?? []);
    },

    async judge({ state, instructions, criteria }) {
      meter.spend("neon_gateway", PROVIDER_ESTIMATES.decisionUsd);
      const result = await decide({ state, question: { instructions, criteria }, call: { suppressLog: true }, limits: limits() });
      return result.choice;
    },

    async generate(prompt) {
      meter.spend("neon_gateway", PROVIDER_ESTIMATES.generationUsd);
      const brief = (await generate(prompt, { ...limits(), maxOutputTokens: MAX_OUTPUT_TOKENS })).trim();
      if (!brief) throw new Error("Empty generation");
      return brief.slice(0, TEXT_LIMIT);
    },
  };

  if (!options.tregToken) return ports;
  const treg = createTregClient({ token: options.tregToken, fetcher: options.fetcher });
  const call = async (endpoint: string, body: Record<string, unknown>, callId: string) => {
    meter.spend("treg_free", PROVIDER_ESTIMATES.tregFreeRequests);
    return treg({
      endpoint,
      body,
      maxCostUsd: TREG_MAX_COST_USD,
      customer: INTERNAL_CUSTOMER,
      feature: "experiment",
      idempotencyKey: `${experimentId}:${day}:${callId}`,
    });
  };

  return {
    ...ports,
    async search(provider, query, limit, callId) {
      const endpoint = SEARCH_ENDPOINTS[provider];
      if (!endpoint) throw new Error("Unsupported search provider");
      const { data, costUsd } = await call(endpoint, { q: query }, callId);
      const list = resultList(data);
      const items = list.flatMap((entry) => toItem(entry, provider));
      if (list.length && !items.length) throw new Error("Unreadable search results");
      return { items: items.slice(0, Math.min(limit, ITEM_LIMIT)), costUsd };
    },
    async citations(question, callId) {
      const { data, costUsd } = await call(
        "cloro.ai-search.chatgpt.scrape",
        { prompt: question, country: "US", include: { markdown: true } },
        callId,
      );
      return { urls: sourceUrls(data), costUsd };
    },
  };
}
