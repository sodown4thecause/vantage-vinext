# GEO lane

Console: `/workspace/geo` (placeholder today; owners are `ChatGptGeoAgent`,
`PerplexityGeoAgent` and `AiOverviewsGeoAgent`, all planned).

## What lives here

Generative-engine visibility evidence: which answers ChatGPT, Perplexity and
Google AI Overviews give, which sources they cite, and where the workspace's
product and competitors appear. Every scrape and every Answer-engine call is a
billable operation behind an approval.

## Reaching it from an agent

- `search_evidence` — stored GEO evidence with citations.
- `list_saved_artifacts` — existing GEO artifacts (lane `geo`).
- `draft_reply` — for reply-shaped work; GEO reports are read, not re-drafted.

There is no tool that queries ChatGPT or Perplexity live. If a user asks for
current AI-answer visibility and no evidence exists, say the lane has not
collected it yet rather than guessing an answer engine's output.
