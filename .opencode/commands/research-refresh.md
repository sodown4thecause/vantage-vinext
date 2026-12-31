---
description: Update one docs/research file with new sources
agent: researcher
---

Update this one research file with new sources: $ARGUMENTS

It must be a single existing file in docs/research/ (not budget.md). If it is missing or is not such a file, say so and stop.

Rules:

- Edit only that file, plus one line in docs/research/budget.md.
- Each claim keeps its ID, evidence, source URL, source date and confidence. Follow the file's existing format. New claims get the next free ID; never reuse or renumber an ID.
- Evidence that contradicts a claim goes next to that claim, labelled "Contradicting evidence", with its own URL and date. Never silently replace or delete the old text. You may lower the confidence and say why.
- Quotes must be real words copied from a page you fetched. No usernames or handles. If you saw only a search excerpt, mark it "snippet only". If you cannot find a source date, write "date unknown".
- Search with Exa first (`web_search_exa`), at most 20 searches ($0.14). Search with Firecrawl too when a claim matters: the two rarely find the same pages. Read pages with Firecrawl. If Exa is not connected, search with Firecrawl and say so.
- Budget: at most 50 Firecrawl credits for this run. Count each call's cost as you go and stop before you would pass either limit.
- At the end, append one line to docs/research/budget.md (create it if absent): `- <date> | <file> | <credits used> credits, $<Exa spend> Exa | <what changed>`.

Finish with a short list of claims added, contradicted, or re-confirmed, and the credits used.
