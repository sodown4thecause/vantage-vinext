# Onboarding chat, expert guidance, inbox and visual answers

Requested by Liam on 31 December 2026. This page is the design and the contract
between the parts. Shared types: `lib/onboarding/types.ts`,
`lib/questions/types.ts`, `lib/prompts/types.ts`.

## Decisions

- **Reddit and X stay on.** They are the core of the product.
- **OpenUI draws chat answers; json-render keeps approvals, receipts and post
  cards.** The model writes OpenUI Lang from our own component list only. It gets
  no tool provider and no approval component, so it can never fake an approval.
- **Numbers must be traceable.** A figure in a visual that is not in that answer's
  tool results is marked "Estimate, not from your data".
- **Expert guidance is separate from workspace evidence.** It is public research,
  shared by every workspace. Nothing a customer types or connects is written there.
- **One live position per topic.** The database enforces it, so the chat cannot
  retrieve two answers that disagree. A real disagreement is stored as one
  position that says so.
- **Agent Auth sits beside the existing OAuth and MCP flow** and reuses the same
  read and draft tools. Connected clients keep working.
- **No posting anywhere.** Drafts are text the founder copies.
- **LinkedIn is search-index results only.** No LinkedIn page is fetched and no
  login is used.

## First run

A new workspace opens on a full-screen chat. It asks, in order:

1. Your website. Firecrawl then drafts product, buyer, positioning, competitors,
   topics and communities.
2. Is this right? The founder edits and confirms. Nothing is saved to the profile
   before that.
3. Your main goal: first users, AI citations, search traffic or faster replies.
4. Where your buyers talk.
5. What you can prove first-hand, and what we must never claim.
6. Connect Search Console, or skip.
7. Minutes a day, and roughly what a search visit is worth.

Confirmed answers, the research and Search Console summaries go into the
workspace's own evidence, so chat can cite them.

## The ten questions

| Id | Data used | When it is missing |
| --- | --- | --- |
| ai_presence | `ai_answer_checks` | Run an AI answer check |
| overview_exposure | Search Console, value per visit | Connect Search Console |
| original_data | Proof answer, evidence | Add proof |
| brand_accuracy | `ai_answer_checks` against the confirmed profile | Run an AI answer check |
| pipeline_threads | Thread decisions and recorded outcomes | Record outcomes |
| listening_latency | Posted, picked and decided times; skip reasons | Run a scan |
| reply_quality | Edited and used replies, outcomes | Record outcomes |
| public_or_dm | Expert guidance | None needed |
| content_decay | Search Console pages, two periods | Connect Search Console |
| kill_criteria | Search Console by page, expert guidance | Connect Search Console |

Search Console numbers are copied when a site is connected. After that they are
refreshed when one of the three Search Console questions is asked and the stored
numbers are a week behind.
