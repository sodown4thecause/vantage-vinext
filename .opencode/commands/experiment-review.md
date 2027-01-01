---
description: Review one day of experiments and propose the next 20
agent: experiment-reviewer
---

Day to review (YYYY-MM-DD): $ARGUMENTS

If no day is given above, use yesterday's date. Run exactly:

npx tsx scripts/experiments/report.ts --day <day>

It needs DATABASE_URL and CLIENT_ZERO_WORKSPACE_ID already set in the environment. Do not look for them in files.

If the script fails, write the error into the review file and do not invent results.

1. Write notes/experiment-review-<day>.md: what ran, what won, what is worth promoting and why, spend per provider, and why any result was empty or skipped. State only what the report shows; write "unknown" for anything else.
2. Write notes/experiments-<day>.json: a JSON array of the next 20 experiments. Read lib/experiments/types.ts and the experimentSeedSchema and seeds in lib/experiments/registry.ts first; extra keys are rejected. Every entry has a new unique slug, source, kind, hypothesis, metric, decisionRule (direction, minN, minDelta) and config. The cost goes in config: a "neon" entry needs config.charges, a list like [{ "provider": "firecrawl", "units": 10 }] in the units the existing seeds use; an "aside" entry has kind "routine" and config.routine set to one of ROUTINE_SLUGS.

You never promote anything and you do not load the proposals. A person loads them, as 'proposed', with:
npx tsx scripts/experiments/seed.ts --file notes/experiments-<day>.json
