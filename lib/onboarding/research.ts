/**
 * Reads the founder's site with Firecrawl and drafts a profile for them to check.
 *
 * Cost per run, hard capped at MAX_RESEARCH_CREDITS: up to 4 scrapes (1 credit
 * each, basic proxy) and 3 searches, plus one model call. Searches use Exa
 * ($0.01 cap each) when treg is set up, else or on failure Firecrawl (2 credits each).
 * Every call passes the daily spend gate first.
 *
 * All page and search text is untrusted. It is fenced for the model, and the
 * result is checked here in code before anyone sees it.
 */
import { neon } from "@neon/ai-sdk-provider";
import { generateText, Output } from "ai";
import { z } from "zod";

import { neonGatewayModel } from "@/lib/ai/neon-gateway";
import type { AdapterEnv } from "@/lib/env";
import { exaSearch, hasExa } from "@/lib/exa/client";
import { dataBlock, DATA_RULE } from "@/lib/experiments/evaluators";
import { firecrawlCost, firecrawlSearch, hasFirecrawlApiKey, type FirecrawlSearchHit } from "@/lib/firecrawl/search";
import { providerFetch } from "@/lib/treg/client";
import { fetchPublicText, isPublicHttpUrl } from "@/lib/http/public-fetch";
import { createDailyCapGate } from "@/lib/jobs/spend-cap";
import { isPaidCallDenied, type PaidCallGate } from "@/lib/providers/paid-call";
import type { ResearchDraft } from "./types";

export const MAX_RESEARCH_CREDITS = 20;
const SCRAPE_URL = "https://api.firecrawl.dev/v2/scrape";
const SEARCH_LIMIT = 10;
const SEARCH_CREDITS = 2;
const MODEL_ESTIMATE_USD = 0.01;
const MODEL_TIMEOUT_MS = 60_000;
const MAX_OUTPUT_TOKENS = 2_000;
const PAGE_CHARS = 8_000;
/** dataBlock keeps 2,000 characters, so long pages go in as several blocks. */
const BLOCK_CHARS = 2_000;
const LIKELY_PAGES = [/pric/i, /about/i, /docs|documentation/i, /product|features/i];

export type SitePage = { url: string; title: string; markdown: string };
type Scraped = SitePage & { links: string[]; description: string; finalUrl: string };
export type ResearchDeps = {
  env?: AdapterEnv;
  gate?: PaidCallGate;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  generate?: (input: { system: string; prompt: string; abortSignal: AbortSignal }) => Promise<unknown>;
};

/** The message is safe to show the founder. */
export class ResearchError extends Error {
  override name = "ResearchError";
}

const modelSchema = z.object({
  product: z.string(),
  category: z.string(),
  audience: z.string(),
  positioning: z.string(),
  competitors: z.array(z.object({ name: z.string(), url: z.string(), difference: z.string() })),
  topics: z.array(z.string()),
  communities: z.array(z.string()),
});

const hostOf = (url: string) => new URL(url).hostname.toLowerCase().replace(/\.$/, "").replace(/^www\./, "");
const onSite = (url: string, base: string) => hostOf(url) === base || hostOf(url).endsWith(`.${base}`);
const pageKey = (url: string) => {
  const parsed = new URL(url);
  return `${hostOf(url)}${parsed.pathname.replace(/\/+$/, "")}${parsed.search}`;
};
const clip = (value: string, max: number) => value.replace(/\s+/g, " ").trim().slice(0, max);
const list = (values: string[], count: number, max: number) =>
  [...new Set(values.map((value) => clip(value, max)).filter(Boolean))].slice(0, count);
const record = (value: unknown): Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
const str = (value: unknown) => (typeof value === "string" ? value : "");

function likelyPages(links: string[], base: string, home: string): string[] {
  const own = links.filter((link) => isPublicHttpUrl(link) && onSite(link, base) && pageKey(link) !== pageKey(home));
  const picked: string[] = [];
  for (const pattern of LIKELY_PAGES) {
    // The shortest match is the section page rather than one article inside it.
    const [match] = own
      .filter((link) => pattern.test(`${hostOf(link).slice(0, -base.length)}${new URL(link).pathname}`) && !picked.includes(link))
      .sort((a, b) => a.length - b.length);
    if (match) picked.push(match);
  }
  return picked.slice(0, 3);
}

/** Keeps only competitors whose address was really seen, never the founder's own. */
function checkDraft(raw: z.infer<typeof modelSchema>, owned: string[], seen: string[]): Omit<ResearchDraft, "sources"> {
  const urls = seen.filter(isPublicHttpUrl);
  const pages = new Set(urls.map(pageKey));
  const hosts = new Set(urls.map(hostOf));
  const found = new Map<string, ResearchDraft["competitors"][number]>();
  for (const { name, url, difference } of raw.competitors) {
    if (!isPublicHttpUrl(url) || owned.some((base) => onSite(url, base)) || !clip(name, 80)) continue;
    const homepage = new URL(url).pathname === "/" && !new URL(url).search;
    if (!pages.has(pageKey(url)) && !(homepage && hosts.has(hostOf(url)))) continue;
    found.set(pageKey(url), { name: clip(name, 80), url, difference: clip(difference, 240) });
  }
  return {
    product: clip(raw.product, 600),
    category: clip(raw.category, 100),
    audience: clip(raw.audience, 400),
    positioning: clip(raw.positioning, 600),
    competitors: [...found.values()].slice(0, 8),
    topics: list(raw.topics, 10, 60),
    communities: list(raw.communities, 10, 60),
  };
}

function buildPrompt(website: string, pages: SitePage[], links: string[], hits: FirecrawlSearchHit[]) {
  const blocks = (value: string) =>
    Array.from({ length: Math.ceil(value.length / BLOCK_CHARS) }, (_, i) => dataBlock(value.slice(i * BLOCK_CHARS, (i + 1) * BLOCK_CHARS)));
  return {
    system: [
      "You draft a short company profile for its founder to check and correct.",
      DATA_RULE,
      "Use only what the data supports, and leave a field empty rather than guess.",
      "Competitors must be other products named in the data, each with a URL copied exactly from it. Never list the company itself.",
      "Communities are places its buyers talk, such as subreddits.",
    ].join("\n"),
    prompt: [
      `Draft the profile for the company at ${website}`,
      ...pages.flatMap((page, i) => [`Page ${i + 1} of the company site:`, ...blocks(`${page.url}\n${page.title}\n${page.markdown}`)]),
      "Links on the homepage:",
      ...blocks(links.slice(0, 80).join("\n")),
      "Web search results:",
      ...hits.map((hit) => dataBlock(`${hit.url}\n${clip(hit.title, 120)}\n${clip(hit.snippet, 300)}`)),
    ].join("\n"),
  };
}

export async function researchCompany(
  input: { workspaceId: string; website: string },
  deps: ResearchDeps = {},
): Promise<{ draft: ResearchDraft; pages: SitePage[] }> {
  const { website } = input;
  const env = deps.env ?? process.env;
  if (!isPublicHttpUrl(website)) throw new ResearchError("That is not a public web address. Please check it.");
  const key = env.FIRECRAWL_API_KEY?.trim();
  const creditUsd = Number(env.FIRECRAWL_CREDIT_USD);
  if (!hasFirecrawlApiKey(env) || !(creditUsd > 0)) throw new ResearchError("Site research is not set up here yet. Please fill this in yourself.");
  const gate = deps.gate ?? createDailyCapGate(input.workspaceId, env).gate;
  const fetchImpl = deps.fetchImpl ?? fetch;

  let credits = 0;
  const afford = (cost: number) => (credits + cost <= MAX_RESEARCH_CREDITS ? ((credits += cost), true) : false);

  async function scrape(url: string, homepage: boolean): Promise<Scraped> {
    return gate({ context: { sourceKey: "firecrawl" }, provider: "firecrawl", action: "scrape", estimateUsd: creditUsd }, async () => {
      const send = providerFetch({
        provider: "firecrawl", feature: "scrape", workspaceId: input.workspaceId, costOf: firecrawlCost(creditUsd), env, fetchImpl,
      });
      const { response, text } = await fetchPublicText(SCRAPE_URL, {
        method: "POST",
        headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
        // The homepage keeps navigation and footer so their links are found.
        body: JSON.stringify({ url, formats: homepage ? ["markdown", "links"] : ["markdown"], onlyMainContent: !homepage, proxy: "basic" }),
        cache: "no-store",
      }, 2_000_000, send.fetch, 30_000);
      if (!response.ok) throw new Error(`Firecrawl scrape failed (${response.status})`);
      const payload = record(JSON.parse(text));
      const data = record(payload.data);
      const metadata = record(data.metadata);
      if (payload.success !== true || !str(data.markdown)) throw new Error("Invalid Firecrawl scrape response");
      return {
        costUsd: firecrawlCost(creditUsd)(payload) ?? creditUsd,
        recorded: send.viaTreg,
        value: {
          url,
          title: clip(str(metadata.title), 200),
          markdown: str(data.markdown).slice(0, PAGE_CHARS),
          links: (Array.isArray(data.links) ? data.links.map(str) : []).filter(Boolean),
          description: str(metadata.description),
          finalUrl: str(metadata.url),
        },
      };
    });
  }

  try {
    afford(1);
    const home = await scrape(website, true);
    // A site that redirects to another domain is still the founder's own.
    const landed = isPublicHttpUrl(home.finalUrl) ? home.finalUrl : website;
    const base = hostOf(landed);
    const owned = [base, hostOf(website)];
    const pages: SitePage[] = [{ url: home.url, title: home.title, markdown: home.markdown }];
    for (const url of likelyPages(home.links, base, landed)) {
      if (!afford(1)) break;
      try {
        const { title, markdown } = await scrape(url, false);
        pages.push({ url, title, markdown });
      } catch (error) {
        if (isPaidCallDenied(error)) throw error;
      }
    }

    const brand = base.split(".")[0]!;
    const about = clip(home.description || home.title, 300).split(" ").slice(0, 10).join(" ");
    const hits: FirecrawlSearchHit[] = [];
    for (const query of [`${brand} alternatives`, `${brand} competitors`, ...(about ? [`${about} tools`] : [])]) {
      if (hasExa(env)) {
        try {
          hits.push(...(await exaSearch(query, { env, gate, fetchImpl, context: { workspaceId: input.workspaceId, sourceKey: "exa" } })).hits);
          continue;
        } catch (error) {
          if (isPaidCallDenied(error)) throw error;
        }
      }
      if (!afford(SEARCH_CREDITS)) break;
      try {
        hits.push(...(await firecrawlSearch(query, {
          limit: SEARCH_LIMIT, apiKey: key, creditUsd, env, gate, fetchImpl, context: { workspaceId: input.workspaceId, sourceKey: "firecrawl" },
        })).hits);
      } catch (error) {
        if (isPaidCallDenied(error)) throw error;
      }
    }

    const request = buildPrompt(website, pages, home.links, hits.filter((hit) => isPublicHttpUrl(hit.url)));
    const generate = deps.generate ?? (async (call) => (await generateText({
      model: neon(neonGatewayModel(env)),
      output: Output.object({ schema: modelSchema }),
      ...call,
      maxRetries: 0,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
    })).output);
    const raw = await gate(
      { context: { sourceKey: "onboarding" }, provider: "neon_gateway", action: "onboarding_research", estimateUsd: MODEL_ESTIMATE_USD },
      async () => ({ value: await generate({ ...request, abortSignal: AbortSignal.timeout(MODEL_TIMEOUT_MS) }) }),
    );
    const checked = checkDraft(modelSchema.parse(raw), owned, [...home.links, ...hits.map((hit) => hit.url)]);
    return { draft: { ...checked, sources: pages.map(({ url, title }) => ({ url, title })) }, pages };
  } catch (error) {
    if (isPaidCallDenied(error)) {
      throw new ResearchError("Today's research limit is reached. Please fill this in yourself.");
    }
    // Never pass provider bodies or credentials on to the founder.
    console.error("[onboarding] research failed", error instanceof Error ? error.name : "UnknownError");
    throw new ResearchError("I could not research your site. Please fill this in yourself.");
  }
}
