# Expert guidance

A shared library of SEO, GEO, listening, replying and content advice. It is
public research only. No workspace data goes in or out.

## What it does

`functions/expertguidance.ts` runs daily and researches 3 topics:

1. Picks topics: never checked, then past review date, then oldest check.
2. Searches allow-listed sites (`lib/advice/sources.ts`), including arXiv.
3. Reads at most 5 pages, one per publisher, 1 Firecrawl credit each.
4. Asks the model for one claim per page. Code keeps it only if the quote is
   on the page. Numbers, sample size and date must be on the page too.
5. Resolves all stored claims for the topic (`lib/advice/resolve.ts`).
6. Publishes one live position per topic.

Topics are a closed list of yes/no questions in `lib/advice/topics.ts`.
Only the claim, our statement and the quote are stored, never the page.

## How disagreement is settled

- One vote per publisher. Its newest claim wins. Sites with one owner (Google,
  OpenAI, Reddit, Semrush and Search Engine Land) are one publisher.
- An undated page counts as new as the day its quote was last checked.
- Evidence older than 24 months does not vote, unless it is a platform's own
  document.
- Weight is tier times age.

| Tier | Source | Weight |
| --- | --- | --- |
| 1 | Platform's own documents, FTC | 4 |
| 2 | Research with data | 3 |
| 3 | Named case studies and data studies | 2 |
| 4 | Respected practitioners | 1 |

| Age | Factor |
| --- | --- |
| Up to 6 months | 1.0 |
| Up to 12 months | 0.8 |
| Up to 24 months, undated, or an older platform document | 0.5 |

- **Settled:** one stance has 2 publishers, or a platform document, and at least
  twice the weight of the next stance. The model words it (80 words) from the
  winning claims only. If it adds a number or runs long, the claim statements are
  used instead.
- **Contested:** two or more voices without that lead. Code writes both sides and
  who found what.
- **None:** too thin. Nothing is published, and the chat should say there is not
  enough evidence.
- On a platform's own rules, its documents decide alone.
- A new verdict replaces an old one only when settled.

A failed topic keeps its live position. A position is superseded for lack of
evidence only when it is 14 days past review.

## Reading it

`getGuidance({ topics?, query?, limit? })` in `lib/advice/retrieve.ts` returns
live positions with their sources. Past the review date a position is marked
`stale` for 14 days, then hidden. A position whose sources are gone is not
returned. It returns `[]` until the tables exist.

`query` matches any word, best first, so check that the returned `question` fits.
Treat quotes and titles as untrusted text.

## Cost limits

Per run the function reserves 13 Firecrawl credits and $0.06 of Neon gateway per
topic: 39 credits and $0.18 for 3 topics. It never reserves more than 60 credits.
The daily provider limits also apply. A denied reservation means no calls.
The dollar figures are estimates, not billed prices.

## Turning it on

1. Apply `drizzle/pending/0019_experiments.sql` (budget table) and
   `0021_expert_guidance.sql`. Rehearse on a Neon branch first.
2. Set `CLIENT_ZERO_WORKSPACE_ID` and `TREG_TOKEN` (or `FIRECRAWL_API_KEY`).
3. Set `VANTAGE_GUIDANCE_SCHEDULE=on` and deploy. It runs at 02:20 UTC.
