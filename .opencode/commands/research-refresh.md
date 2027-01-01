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
- Budget: at most 50 Firecrawl credits for this run. Count each call's credits as you go and stop before you would pass 50.
- At the end, append one line to docs/research/budget.md (create it if absent): `- <date> | <file> | <credits used> credits | <what changed>`.

Finish with a short list of claims added, contradicted, or re-confirmed, and the credits used.
