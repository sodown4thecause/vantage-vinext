# SEO lane

Console: `/workspace/seo` (lane console is a placeholder today; its owning
agent is `SeoResearchAgent`, planned).

## What lives here

SEO evidence and artifacts: keyword gaps, search volume, SERP snapshots,
backlink and referring-domain profiles, and Search Console reads. Paid
DataForSEO calls go through the tiered router and are **estimated, then durably
approved before execution** — an agent never spends on its own.

## Reaching it from an agent

- `search_evidence` — search the SEO evidence already stored for the workspace
  (lexical + vector, reranked, with citations or a refusal).
- `list_saved_artifacts` — existing SEO artifacts (lane `seo`) before drafting.
- `draft_reply` — for reply-shaped work only; reports and analyses are read from
  artifacts, not re-drafted.

Until `SeoResearchAgent` lands there are no SEO tools beyond the shared four.
Do not claim a keyword volume or backlink figure that did not come back from
`search_evidence`; say the lane is not yet collecting instead.
