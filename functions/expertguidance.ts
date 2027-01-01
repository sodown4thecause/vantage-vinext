import { neon } from "@neondatabase/serverless";

import { runGuidance } from "@/lib/advice/run";
import { scrapePage } from "@/lib/advice/scrape";
import { createNeonAdviceStore } from "@/lib/advice/store";
import { generateNeonReply } from "@/lib/ai/neon-gateway";
import { exaSearch, hasExa } from "@/lib/exa/client";
import { createNeonBudgetStore } from "@/lib/experiments/budget-store";
import { firecrawlCreditUsd } from "@/lib/firecrawl/alexandria";
import { firecrawlSearch, hasFirecrawlApiKey } from "@/lib/firecrawl/search";
import { scheduled } from "./schedule";

const MODEL_TIMEOUT_MS = 60_000;
/** Keeps one call under its $0.01 reservation on the default model. */
const MAX_OUTPUT_TOKENS = 2_000;

/**
 * Daily research for a few topics of shared expert guidance. Stores public
 * sources only and returns counts.
 */
export default scheduled("expert-guidance", async ({ scheduledAt }) => {
  // The workspace only owns the provider budget; no workspace data is read.
  const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
  const url = process.env.DATABASE_URL;
  if (!url || !workspace || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)) {
    throw new Error("Missing expert guidance configuration");
  }
  const apiKey = process.env.FIRECRAWL_API_KEY?.trim();
  if (!hasFirecrawlApiKey()) {
    return { ok: true, status: "no_data", topics: 0, kept: 0, dropped: 0, settled: 0, contested: 0, unchanged: 0, failed: 0, disputed: 0, credits: 0 };
  }

  const sql = neon(url);
  // Only feeds the search client's USD figures; this run is budgeted in credits.
  const creditUsd = firecrawlCreditUsd();
  const report = await runGuidance({
    day: scheduledAt.slice(0, 10),
    store: createNeonAdviceStore(sql),
    budgetStore: createNeonBudgetStore(sql, workspace),
    ...(hasExa() ? {
      exa: async (query, options, position) => {
        const { hits, yes } = await exaSearch(query, {
          ...options,
          internal: true,
          ...(position ? { ask: { disputes: `Does at least one result report evidence against this answer? ${position}` } } : {}),
        });
        return { urls: hits.map((hit) => hit.url), disputed: yes.disputes };
      },
    } : {}),
    search: async (query, options) => (await firecrawlSearch(query, { ...options, apiKey, creditUsd, internal: true })).hits,
    scrape: (page) => scrapePage(page, { apiKey }),
    generate: (prompt) => generateNeonReply(prompt, undefined, {
      maxRetries: 0, maxOutputTokens: MAX_OUTPUT_TOKENS, abortSignal: AbortSignal.timeout(MODEL_TIMEOUT_MS),
    }),
  });
  return { ok: report.topics === 0 || report.failed < report.topics, ...report };
});
