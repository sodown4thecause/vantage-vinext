import { hasTregToken, tregPaidCall, type TregOptions } from "@/lib/treg/client";

/**
 * Exa web search through treg. Exa does not return reddit.com pages, so Reddit
 * is searched with Crawl4AI instead.
 *
 * `ask` uses Exa Decisions: yes/no questions answered by Jev from the top
 * results, at no extra charge. An answer describes the result set, not one page.
 */
export const EXA_SEARCH_MAX_USD = 0.01;
/** Results up to this many are covered by the base price. */
const RESULTS = 10;

export type ExaHit = { url: string; title: string; snippet: string; date?: string; position: number };

const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const str = (value: unknown) => (typeof value === "string" ? value : "");

export const hasExa = hasTregToken;

export async function exaSearch(query: string, opts: TregOptions & {
  includeDomains?: string[];
  /** YYYY-MM-DD: only pages published after this. */
  since?: string;
  ask?: Record<string, string>;
} = {}): Promise<{ hits: ExaHit[]; yes: Record<string, number> }> {
  const data = record(await tregPaidCall({
    endpoint: "exa.web.search",
    action: "exa_search",
    maxUsd: EXA_SEARCH_MAX_USD,
    body: {
      query, numResults: RESULTS, type: "auto", contents: { highlights: true },
      ...(opts.includeDomains?.length ? { includeDomains: opts.includeDomains } : {}),
      ...(opts.since ? { startPublishedDate: `${opts.since}T00:00:00.000Z` } : {}),
      ...(opts.ask ? {
        decisions: { questions: Object.fromEntries(Object.entries(opts.ask).map(([name, instructions]) => [name, { type: "noul", instructions }])) },
      } : {}),
    },
    costOf: (body) => {
      const total = record(record(body).costDollars).total;
      return typeof total === "number" ? total : undefined;
    },
  }, opts));
  if (!Array.isArray(data.results)) throw new Error("Invalid Exa response");
  const hits = data.results.map(record).flatMap((row, index): ExaHit[] => {
    if (!str(row.url)) return [];
    const highlights = Array.isArray(row.highlights) ? row.highlights.map(str).filter(Boolean).join(" ") : "";
    return [{
      url: str(row.url), title: str(row.title), snippet: highlights, position: index + 1,
      ...(str(row.publishedDate) ? { date: str(row.publishedDate) } : {}),
    }];
  });
  const answers = record(record(data.decisions).answers);
  const yes = Object.fromEntries(Object.entries(answers).flatMap(([name, answer]) => {
    const { type, noul } = record(answer);
    return type === "noul" && typeof noul === "number" && noul >= 0 && noul <= 1 ? [[name, noul]] : [];
  }));
  return { hits, yes };
}
