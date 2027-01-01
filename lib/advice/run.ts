import { withBudget } from "@/lib/experiments/budget";
import { normalisePage, sha256 } from "@/lib/experiments/page-diff";
import type { BudgetStore, Meter } from "@/lib/experiments/types";
import { extractClaim } from "./extract";
import { EXA_SEARCH_MAX_USD } from "@/lib/exa/client";
import { LABEL, writeGuidance } from "./guidance";
import { addDays, planPublish, resolve } from "./resolve";
import type { ScrapedPage } from "./scrape";
import { ALL_DOMAINS, domainsForTiers, ownerOf, sourceFor, type AllowedUrl } from "./sources";
import type { AdviceStore, TopicState } from "./store";
import { normalise } from "./text";
import { TOPICS } from "./topics";
import type { LivePosition, Topic } from "./types";

export const TOPICS_PER_RUN = 3;
export const RUN_CREDIT_CAP = 60;
const PAGES_PER_TOPIC = 5;
const SEARCHES_PER_TOPIC = 4;
const SEARCH_LIMIT = 10;
/** Firecrawl bills 2 credits per 10 search results and 1 per page. */
const SEARCH_CREDITS = 2;
export const MAX_TOPIC_CREDITS = SEARCHES_PER_TOPIC * SEARCH_CREDITS + PAGES_PER_TOPIC;
/** An estimate reserved per model call, not a billed price. */
export const MODEL_CALL_USD = 0.01;
/** One extraction per page and one guidance text. */
const MODEL_CALLS_PER_TOPIC = PAGES_PER_TOPIC + 1;
const SEEN_LIMIT = 50;
/** How sure Exa must be that new pages dispute a position, and how soon it is then checked again. */
const DISPUTED = 0.8;
const DISPUTED_REVIEW_DAYS = 7;

export type SearchOptions = { includeDomains: string[]; limit: number; tbs?: string };
/** `position` asks whether the results dispute it, from 0 to 1. */
export type ExaGuidanceSearch = (
  query: string, options: { includeDomains: string[]; since?: string }, position?: string,
) => Promise<{ urls: string[]; disputed?: number }>;
export type RunDeps = {
  day: string;
  /** Searched first when set; Firecrawl search is then only the fallback. */
  exa?: ExaGuidanceSearch;
  store: AdviceStore;
  budgetStore: BudgetStore;
  search: (query: string, options: SearchOptions) => Promise<{ url: string }[]>;
  scrape: (url: string) => Promise<ScrapedPage | null>;
  generate: (prompt: string) => Promise<string>;
  topics?: readonly Topic[];
  perRun?: number;
  env?: Record<string, string | undefined>;
};

type Counts = {
  topics: number; kept: number; dropped: number; settled: number; contested: number; unchanged: number; failed: number;
  disputed: number;
};
export type RunReport = Counts & { status: "done" | "skipped_budget"; credits: number };

/** Never covered, then past review and not yet re-checked, then the oldest check. */
export function pickTopics(topics: readonly Topic[], states: readonly TopicState[], day: string, count: number): Topic[] {
  const byTopic = new Map(states.map((state) => [state.topic, state]));
  const rank = (topic: Topic): [number, string] => {
    const state = byTopic.get(topic.key);
    if (!state || (!state.checkedAt && !state.reviewBy)) return [0, ""];
    const checked = state.checkedAt ?? "";
    if (state.reviewBy && state.reviewBy < day && checked.slice(0, 10) <= state.reviewBy) return [1, state.reviewBy];
    return [2, checked];
  };
  return [...topics]
    .sort((a, b) => rank(a)[0] - rank(b)[0] || rank(a)[1].localeCompare(rank(b)[1]))
    .slice(0, count);
}

export async function runGuidance(deps: RunDeps): Promise<RunReport> {
  const all = deps.topics ?? TOPICS;
  const count = Math.min(deps.perRun ?? TOPICS_PER_RUN, Math.floor(RUN_CREDIT_CAP / MAX_TOPIC_CREDITS), all.length);
  const counts: Counts = { topics: 0, kept: 0, dropped: 0, settled: 0, contested: 0, unchanged: 0, failed: 0, disputed: 0 };
  // Read before reserving, so a database fault does not hold budget for the day.
  const states = await deps.store.states();
  const result = await withBudget(deps.budgetStore, deps.day, [
    { provider: "firecrawl", units: count * MAX_TOPIC_CREDITS },
    { provider: "neon_gateway", units: count * MODEL_CALLS_PER_TOPIC * MODEL_CALL_USD },
    ...(deps.exa ? [{ provider: "treg_paid" as const, units: count * SEARCHES_PER_TOPIC * EXA_SEARCH_MAX_USD }] : []),
  ], async (meter) => {
    for (const topic of pickTopics(all, states, deps.day, count)) {
      counts.topics += 1;
      try {
        await checkTopic(deps, meter, topic, states.find((state) => state.topic === topic.key)?.seen ?? {}, counts);
      } catch {
        // A failed topic publishes nothing and keeps whatever is live.
        counts.failed += 1;
      }
    }
  }, deps.env);
  if (result.status === "skipped_budget") return { status: "skipped_budget", ...counts, credits: 0 };
  return { status: "done", ...counts, credits: result.used.firecrawl ?? 0 };
}

async function findPages(
  deps: RunDeps, meter: Meter, topic: Topic, seen: Record<string, string>, live: LivePosition | null,
): Promise<{ pages: AllowedUrl[]; disputed: boolean }> {
  const [main, second] = topic.queries as [string, string?];
  // Platform documents are living pages, so they are not filtered by date.
  const searches: [string, Omit<SearchOptions, "limit">][] = [
    [main, { includeDomains: domainsForTiers([1]) }],
    [main, { includeDomains: domainsForTiers([2, 3, 4]).filter((host) => host !== "arxiv.org"), tbs: "qdr:y" }],
    // Research papers: the repo documents no paper search endpoint, so arXiv is searched.
    [main, { includeDomains: ["arxiv.org"], tbs: "qdr:y" }],
    ...(second ? [[second, { includeDomains: ALL_DOMAINS, tbs: "qdr:y" }] as [string, Omit<SearchOptions, "limit">]] : []),
  ];
  // Asked once, of the independent sources: a yes only brings the next check forward.
  const position = live?.status === "settled" ? `${topic.question} ${sentenceCase(LABEL[live.stance])}.` : undefined;
  let disputed = false;
  const results = await Promise.allSettled(searches.map(async ([query, options], index) => {
    if (deps.exa) {
      try {
        meter.spend("treg_paid", EXA_SEARCH_MAX_USD);
        const found = await deps.exa(query, {
          includeDomains: options.includeDomains, ...(options.tbs ? { since: addDays(deps.day, -365) } : {}),
        }, index === 1 ? position : undefined);
        disputed ||= (found.disputed ?? 0) >= DISPUTED;
        return found.urls.map((url) => ({ url }));
      } catch {
        // Firecrawl answers instead.
      }
    }
    meter.spend("firecrawl", SEARCH_CREDITS);
    return deps.search(query, { ...options, limit: SEARCH_LIMIT });
  }));
  if (results.every((result) => result.status === "rejected")) throw new Error("Search failed");

  const found = results
    .flatMap((result) => (result.status === "fulfilled" ? result.value : []))
    .flatMap((hit) => sourceFor(hit.url) ?? []);
  // Pages not yet read for this topic come first, then the most authoritative.
  found.sort((a, b) => Number(a.url in seen) - Number(b.url in seen) || a.tier - b.tier);
  const owners = new Set<string>();
  const pages = found.filter((page) => {
    const owner = ownerOf(page.domain);
    return !owners.has(owner) && Boolean(owners.add(owner));
  }).slice(0, PAGES_PER_TOPIC);
  return { pages, disputed };
}

const sentenceCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

async function checkTopic(
  deps: RunDeps, meter: Meter, topic: Topic, before: Record<string, string>, counts: Counts,
): Promise<void> {
  const seen = { ...before };
  const model = async (prompt: string) => {
    meter.spend("neon_gateway", MODEL_CALL_USD);
    return deps.generate(prompt);
  };
  try {
    const live = await deps.store.live(topic.key);
    const { pages, disputed } = await findPages(deps, meter, topic, seen, live);
    if (disputed) counts.disputed += 1;
    const stored = await deps.store.claims(topic.key);
    const gone = new Set<string>();
    /** Pages that lost a claim count as read only once the claim is removed, so a failure is retried. */
    const cleared: Record<string, string> = {};
    const reads = await Promise.allSettled(pages.map(async ({ url }) => {
      meter.spend("firecrawl", 1);
      const page = await deps.scrape(url);
      const source = page && sourceFor(page.url);
      if (!page || !source) return;
      const hash = sha256(normalisePage(page.text));
      if (seen[url] === hash) return;
      const result = await extractClaim({ topic, page, today: deps.day, generate: model });
      if (result.kind === "claim") {
        const { publishedAt, ...claim } = result.claim;
        await deps.store.save(topic.key, { ...source, title: page.title || source.url, publishedAt, hash }, claim);
        counts.kept += 1;
      } else {
        if (result.kind === "dropped") counts.dropped += 1;
        // A stored claim stands only while its quote is still on the page.
        const text = normalise(page.text);
        for (const claim of stored) {
          if (claim.url === source.url && !text.includes(claim.quote)) {
            gone.add(claim.id);
            cleared[url] = hash;
          }
        }
      }
      if (!(url in cleared)) seen[url] = hash;
    }));
    if (pages.length && reads.every((read) => read.status === "rejected")) throw new Error("No page could be read");

    const claims = (await deps.store.claims(topic.key)).filter((claim) => sourceFor(claim.url) && !gone.has(claim.id));
    const next = resolve(claims, deps.day, topic);
    const plan = planPublish(next, live, deps.day, new Set(claims.map((claim) => claim.id)));
    // New evidence that was read has already been weighed; an unchanged position is looked at again soon.
    const reviewBy = addDays(deps.day, disputed && plan === "extend" ? DISPUTED_REVIEW_DAYS : topic.reviewDays);
    if (plan === "expire") await deps.store.expire(live!.id);
    if (plan === "extend") {
      await deps.store.extend(live!.id, reviewBy);
      counts.unchanged += 1;
    }
    if (plan === "publish" && next.outcome !== "none") {
      await deps.store.publish({
        topic: topic.key,
        area: topic.area,
        status: next.outcome,
        stance: next.stance,
        guidance: await writeGuidance({ question: topic.question, resolution: next, generate: model }),
        claimIds: next.claims.map((claim) => claim.id),
        bestTier: next.bestTier,
        domains: next.domains,
        newestEvidence: next.newestEvidence,
        reviewBy,
      });
      counts[next.outcome] += 1;
    }
    // Last, so a failed run never leaves a live position citing a deleted claim.
    for (const id of gone) await deps.store.removeClaim(id);
    Object.assign(seen, cleared);
  } finally {
    await deps.store.recordCheck(topic.key, Object.fromEntries(Object.entries(seen).slice(-SEEN_LIMIT)));
  }
}
