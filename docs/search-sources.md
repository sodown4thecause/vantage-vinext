# Search sources

Which provider does which job, checked with live calls on 31 December 2026.

| Job | First | Backup | Key |
|---|---|---|---|
| Reddit threads | Crawl4AI through treg | Firecrawl Alexandria | `TREG_TOKEN` |
| X posts | AnyAPI | Firecrawl Alexandria | `TREG_TOKEN`, or `ANYAPI_API_KEY` and `FIRECRAWL_API_KEY` |
| HN, GitHub, dev.to, Stack Overflow, LinkedIn results | Firecrawl search | none | `TREG_TOKEN` or `FIRECRAWL_API_KEY`, and `FIRECRAWL_CREDIT_USD` |
| Pages for expert guidance, and competitors at onboarding | Exa | Firecrawl search | `TREG_TOKEN` |
| AI answer checks | DataForSEO | none | `TREG_TOKEN`, or the DataForSEO login |

With `TREG_TOKEN` set, every row goes through treg on our own provider keys. AnyAPI is never used for Reddit. A workspace with only an AnyAPI key scans X. Every call is saved per customer: [usage-billing.md](usage-billing.md).

## Reddit

Crawl4AI opens Reddit's own search page, then up to five threads a search, with titles that name the topic first. It reads the post, its author and its age. Replies load separately, so they aren't read. A page costs about $0.0004, reserved at $0.004.

A scan of five topics makes up to 30 of these calls. The daily cap is 100 calls a workspace, so more than two or three full scans a day needs a higher `SCAN_DAILY_CALL_CAP`.

**Risk:** Reddit sometimes shows a browser check, which Crawl4AI got past in one of our tests. This isn't access Reddit has approved. It's for the personal test. Get Reddit's commercial approval before charging anyone ([platform rules](research/platform-rules.md)). Removing `TREG_TOKEN` stops it, along with everything else that goes through treg.

## Exa

- Exa returned nothing for reddit.com in two searches, so it can't find Reddit threads.
- A search costs $0.007 for ten results.

### Exa against Firecrawl

12 of our own searches on each, ten results a search, on 31 December 2026. Claude rated all 217 pages from 0 to 2 before seeing which provider found them.

| Job | Exa, strong results | Firecrawl, strong results |
|---|---|---|
| Finding competitors (3 searches) | 28 of 30 | 19 of 30 |
| Research papers (2) | 16 of 20 | 12 of 20 |
| News from the last month (2) | 10 of 20 | 5 of 20 |
| Pages for guidance (3) | 14 of 30 | 9 of 30 |
| Forum threads (2) | 2 of 20 | 1 of 20 |
| **All** | **70 of 120** | **46 of 120** |

Exa also gave a publish date for most results; Firecrawl search gives none. They took the same time. This is one rater and 12 searches, so treat it as a direction, not a measurement.

- **Exa searches first** wherever we look for pages or companies. It already did for guidance and onboarding.
- **Firecrawl keeps** reading pages, the backup, and Alexandria.
- **They found different pages.** Only 23 of 217 came from both, so research that matters should ask both.
- **Neither finds forum threads well.** Four sites share one list of ten, and dev.to articles fill it. Search each site on its own before judging either provider for threads.

At $0.007 a search, the Exa balance covers about 10,000 searches. The `treg_paid` limit of $1 a day allows about 140 a day.

### Exa Decisions

Exa can answer yes/no questions about a search's results, with a probability. It runs [Jev](https://exa.ai/docs/search/decisions.md), the model our gate already uses, at no extra charge. Two limits follow:

- It judges a set of search results, not one thread, so it can't replace the reply gate.
- It's the same model, so comparing it with our Jev calls wouldn't test a second opinion.

Expert guidance uses it for one thing. When a position is settled, Exa is asked whether new pages dispute it. A yes of 0.8 or more brings the next check forward to seven days. It never changes the advice; only claims quoted from the pages do that.

In a live test, Exa answered 0.945 that studies dispute "llms.txt improves AI search visibility".

## Keys held in treg

treg uses your own provider key when your team has registered one. Those calls are free in treg and billed by the provider. We count what the provider reports, so the caps still hold.
