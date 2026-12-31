# Budget log

One line per session. Amounts are what a provider reported unless marked "estimate". Daily limits are enforced in `lib/experiments/budget.ts`; environment variables can lower them but not raise them.

## Limits

| Provider | Limit |
|---|---|
| Firecrawl | 8,000 credits for Phase 1, then 500 a day |
| treg free requests | 10,500 a month (338 a day) |
| treg paid calls (Exa, Crawl4AI) | $1 a day (a starting value, not set by Liam) |
| DataForSEO | $2 a day |
| AnyAPI | $0.60 a day |
| Neon AI Gateway | $7 a day |
| Cloudflare AI Gateway | $0.30 a day |

## Phase 1 and build, 30 December 2026

| Provider | Used | Left of the limit |
|---|---|---|
| Firecrawl | 597 credits (account balance before and after) | 7,403 of 8,000 |
| treg free requests | 5 | 10,495 of 10,500 |
| DataForSEO | $0 | all |
| AnyAPI | $0 | all |
| Neon AI Gateway | $0 | all |
| Cloudflare AI Gateway | $0 | all |

Firecrawl by topic, from each researcher's own count: ICP 124, competitors 222, community growth 93, GEO and Search Console about 86, pricing and platform rules 118. These add up to 643. The 46-credit gap is unexplained; the account balance is the figure to trust.

OpenCode was tested twice on a small model, about $0.005 (estimate).

## Planned daily spend once the loop is on

| Provider | Planned | Limit |
|---|---|---|
| Neon AI Gateway | about $0.80 (estimate) | $7 |
| treg free requests | under 40 | 338 |
| Everything else | $0 | as above |

The loop uses a small part of the budget on purpose. Founder labels are what's scarce, and more model calls don't replace them ([CZ-02](client-zero-baseline.md)).

## Gaps in the accounting

- Neon gateway amounts are reserved from fixed estimates ($0.002 a decision, $0.01 a generation). Each charge covers one attempt: retries are off, output is limited to 2,000 tokens and a call stops after a minute. Compare them with the Neon bill in the first week.
- The hourly guard counts spend recorded by scans. That covers live scans and DataForSEO lookups. X scoring through the Vercel AI Gateway has no limit in the table above, so the guard logs it as `unknownProviderUsd` and doesn't cap it.
- "Stopped" refuses more experiment calls. Live scans keep their own spend gate and don't read these limits.
- Aside, OpenCode and Claude sessions bill their own subscriptions and aren't tracked here. `/research-refresh` may use up to 50 Firecrawl credits a run, limited by its instructions and not by code.

## Log

- 2026-12-30 | all of docs/research | 597 credits | first evidence pass
- 2026-12-31 | OpenUI and Agent Auth pages | 2 credits | read before choosing them; the new features made no paid calls
- 2026-12-31 | choosing Reddit and search sources | $0.007 on Exa through treg, 6 free Crawl4AI pages, 2 Firecrawl credits | see [search-sources.md](../search-sources.md)
- 2026-12-31 | treg and Polar guides for usage billing | about 3 Firecrawl credits | read before building [usage-billing.md](../usage-billing.md)
- 2026-12-31 | checking every provider through treg, setup and our own code | $0.0525 DataForSEO (one ChatGPT and one Gemini answer), $0.007 Exa, $0.0004 AnyAPI, 4 Firecrawl credits, 1 Crawl4AI page | on our own keys; see [usage-billing.md](../usage-billing.md)
- 2026-12-31 | Exa against Firecrawl, 12 searches each | $0.084 Exa, 24 Firecrawl credits | results in [search-sources.md](../search-sources.md)
