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

### Exa Decisions

Exa can answer yes/no questions about a search's results, with a probability. It runs [Jev](https://exa.ai/docs/search/decisions.md), the model our gate already uses, at no extra charge. Two limits follow:

- It judges a set of search results, not one thread, so it can't replace the reply gate.
- It's the same model, so comparing it with our Jev calls wouldn't test a second opinion.

Expert guidance uses it for one thing. When a position is settled, Exa is asked whether new pages dispute it. A yes of 0.8 or more brings the next check forward to seven days. It never changes the advice; only claims quoted from the pages do that.

In a live test, Exa answered 0.945 that studies dispute "llms.txt improves AI search visibility".

## Keys held in treg

treg uses your own provider key when your team has registered one. Those calls are free in treg and billed by the provider. We count what the provider reports, so the caps still hold.
