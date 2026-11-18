# Founder pilot: can Vantage improve a real contribution?

**Private pilot, 18 November 2026.** Liam uses Vantage to market his own developer tool. The deliverable is his launch case study, not a collection of other companies' case studies. No external testers, launch date or second acquisition app is a prerequisite. Publish only after Liam has seen a repeatable benefit and approved exactly what is public. This is a test plan, not a report of results.

## 1. Start with one decision

Pick a question a solo developer with a shipped dev or AI tool and no marketer could credibly answer. Supply Liam's own rough notes and an approved README, demo, release, test or metric. Work to the same brief manually first; keep that version before seeing the assisted one. Record minutes, edits and what was actually done. For subsequent tasks alternate the order or use comparable tasks; disclose learning and selection effects.

The brief is **one question, one piece of evidence, one community where it fits**, or `no fit yet` with a reason. Start with relevance and permission, not audience size or domain authority. No lead capture is necessary. The first public asset, if the pilot works, is the study on the website.

## 2. Find questions without harvesting people

Discovery, storage, drafting and publication have different permissions. A public URL, API key, provider subscription or human pressing Post grants none of the others. Start with Liam's own description of the question. No background capture of tabs, threads, selections, clipboard or keystrokes. Never automatically post, vote, DM or submit a draft. Disclose affiliation or AI assistance where required; decline where it is not allowed.

| Candidate source | What to look for | Pilot boundary |
| --- | --- | --- |
| Reddit developer communities (e.g. r/webdev) | A builder asking how to demonstrate or explain a shipped tool | Human reads and checks subreddit rules. No ingestion of Reddit text via browser or provider. Require documented approval for any later commercial data use; [builder policy](https://support.reddithelp.com/hc/en-us/articles/42728983564564-Responsible-Builder-Policy). |
| X | Firsthand launch updates that link to an author's own technical write-up | Human discovers the topic; use the author's permitted original, not a copied thread. No non-API site automation or unapproved third-party collection; [automation rules](https://help.x.com/en/rules-and-policies/x-automation). |
| Hacker News (Ask HN / Show HN) | Questions, release links and first-project retrospectives | Reading and finding independent source links only. No generated or AI-edited submission or comment; [HN guidelines](https://news.ycombinator.com/newsguidelines.html). |
| GitHub Discussions | Repo-specific Q&A or a maintainer's design decision | Prefer the relevant project's own Discussions and rules. An [official GraphQL API](https://docs.github.com/en/graphql/guides/using-the-graphql-api-for-discussions) is an access mechanism, not blanket reuse rights. Don't use issues for unsolicited promotion. |
| Hugging Face [forums](https://discuss.huggingface.co/) / Stack Overflow | Technical questions with a verifiable answer | Check the forum/category terms and AI rules first. Stack Overflow is research-only in this pilot: [no AI-drafted content](https://stackoverflow.com/help/ai-policy); don't index the site. |

Record the community, topic, canonical link where permitted, rule URL and review date, permitted access/use, and unresolved questions. No author profiles or stored thread dumps. Unknown rules mean manual research only; unknown right to reuse means exclude the material. Rank eligible candidates by fit, intent, evidence, momentum and timing, not their potential for upvotes.

Use the [Firecrawl Agent](https://docs.firecrawl.dev/features/agent) or web search to locate author-owned launch notes on approved domains, including failures and inconclusive outcomes. Use the [Developer Index](https://docs.firecrawl.dev/features/developer) for technical claims in public READMEs, issues, merged PRs and docs, not as an index of social conversations. Reopen the primary source, check date/version and deduplicate before using a result. Author reports are not causal proof. Executor MCP exposes tools quickly after connection; it doesn't expand the user's rights. Before a metered run, set and approve a limit; log credits used and useful verified sources. Start offline with existing material.

## 3. Use the backups as a private audit trail

A backed-up conversation or OpenCode session can establish **what was proposed, when Liam decided, and what he corrected**. Even a confident assistant saying “shipped” is not proof of a merge, deployment or customer. Corroborate separately: pinned commit for code, CI run for a test, deployment record for a deployment, measured data for an outcome. Distinguish all four.

Keep originals access-controlled, outside Git, the public index, analytics and the voice corpus. Select a small excerpt locally; note the date, speaker, a private reference and why it matters. Remove tokens, private URLs, identifying details, customer text and unreleased code. Get permission for other people's words; paraphrase or omit if unavailable. A reviewer sees only what is authorized for that workspace. Export a separately approved, redacted excerpt; never publish a backup or session link. Track withdrawal/deletion through passages, embeddings, drafts and exports. Default to no excerpt if it adds nothing.

## 4. Check the sentence the reader will actually see

Use the existing voice workflow with writing Liam owns or can reuse. Style is not evidence. Split factual sentences into claims. For each keep an authorized source ID, exact passage or metric, locator, date/version, scope and limitation. Check number, unit, denominator and comparison window directly. The verdicts are **supported**, **needs narrower wording**, **contradicted**, or **unverified**. A citation list, high retrieval score, or agreement between agents is not a verdict. Treat first-person experience as Liam's only when he supplied it.

Run this check again on the final voice edit. Narrow and recheck, or remove unsupported claims. Keep material objections visible. For example, two developer replies would support “two developers replied,” not “I acquired two customers.” That is an illustration, not pilot data.

## 5. Make the four agents review the same decision

One chat workspace and a scoped Vantage MCP endpoint for developer environments; the installable skill is already part of the plan. Share authorized evidence and approved decisions in Neon (lexical search + pgvector); use Durable Object state for per-run progress and idempotency. An evidence reference is not an access grant. Keep grant checks at each retrieval and every agent handoff. A lead agent asks only affected specialists to review a proposal: `operation ID / workspace / proposed action / evidence IDs / trade-off / next measure`. Log disagreement and Liam's decision. No recursive swarm.

- **GTM** identifies a question and why this audience would benefit. Record useful replies or qualified enquiries, not popularity as a proxy for customers.
- **SEO** means search engine optimization. For the eventual case-study page, use a clear title, crawlable text, canonical URL and links to permitted sources. Use [Search Console](https://developers.google.com/webmaster-tools/v1/searchanalytics/query) for property-scoped clicks and impressions with dates and filters. Google Cloud Console configures the API/OAuth client; Google access is separate from Vantage sign-in. Tokens stay server-side with read-only access. No data means “not measured.”
- **GEO** means generative engine optimization: can an AI answer find and accurately cite the work? Record the prompt, engine, date and observed citation (or absence) for a small fixed set. A sampled citation is not general AI visibility; Search Console is not a cross-engine citation tracker.
- **Content** writes the accurate first-person account, including mistakes and what changed. Return the same text and validated evidence cards through chat and MCP. A defensible objection (e.g. that gating a useful guide trades access for signups) goes to Liam, not a majority vote.

## 6. Private run record and publication gate

Copy this template into the **private workspace**, not this repository. Complete it for rejected or no-fit runs too.

```text
Run ID / date / tool and skill version:
Question / audience / why it matters / baseline method and minutes:
Allowed sources / permission and rule-check date / private evidence refs:
Original claim -> source passage or metric + date -> limitation -> verdict:
Change after voice edit / final check / human edit or rejection:
Agent objections / decision / action Liam actually took:
Assisted minutes / research credits / observation window:
Outcome (count + denominator or not measured) / alternate explanations:
Approved public excerpt, if any / redactions / reviewer / date:
```

Suggested gate, not results: run three separate real tasks on which Liam acts; retain the misses; label 20 claims including wrong numbers, stale facts and causal overclaims, with a held-out subset. Count false approvals and false flags separately. Require zero unsupported factual claims in the **selected public story**, source and community permissions, and Liam's final approval. If only editing time improved, say that. If nothing improved, keep the retrospective private and change the workflow before launch. One founder cannot establish demand or willingness to pay.

The case study should read in this order: the question, what Liam used to do, one before/after with evidence, what he chose, the measured outcome, and what remains unknown. One canonical web article; channel-specific contributions only where welcome. No assumed rankings, AI citations, signups or revenue.

## Technical handoff

Already in the repo: [`auth.md`](../app/auth.md/route.ts), [MCP tools](../lib/agent/mcp/tools.ts), [installable skill](../skills/vantage/SKILL.md) and [hybrid retrieval](../lib/rag/retrieve.ts). `draft_reply` takes one evidence ID and returns selected source citations; it does **not** attest that every sentence follows from them. Skill guidance can enforce a manual review workflow; it cannot enforce access policy or verify entailment on the server.

Next implementation slice: one versioned verifier behind the existing workspace skill and chat/MCP. Test a supported claim, a wrong unit, conflicting or stale material, a voice edit that changes scope, missing source permission, a cross-workspace reference, and a destination that disallows AI drafting. Fail closed without posting or paid fallback. Before real-data extension use, verify server-bound identity, allowed origins and source gates, and erasure of server-side copies against [the extension audit](https://github.com/sodown4thecause/vantage-vinext/issues/78#issuecomment-6966942938). No new app or database per lane. [Pilot issue #77](https://github.com/sodown4thecause/vantage-vinext/issues/77) holds the broader design; this document changes launch sequencing, not runtime configuration.
