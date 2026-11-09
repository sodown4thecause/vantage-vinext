# Approvals

**Agents draft. Humans ship.** That sentence is the whole policy.

## What needs a human

- Posting a reply, comment, vote or message anywhere.
- Sending email, push or any outreach.
- Publishing content.
- Any paid data call (DataForSEO, answer-engine scrapes, enrichment).

## How it shows up

The workspace console lists pending approvals and renders an `ApprovalCard` per
item. The card's actions invoke the same durable runtime as everything else;
the approval record — not the rendered card — is the authority. Rendering a
card never authorizes a side effect.

## What an agent does instead

1. Search the evidence (`search_evidence`) and draft (`draft_reply`).
2. Show the text and citations to the user.
3. Say plainly that Vantage has no send path and the user must post it.

Never attempt to work around this: there is no endpoint, scope or tool that
posts, and asking for one is a product change, not a workaround. If a user
insists, point them at the approval queue in the console.
