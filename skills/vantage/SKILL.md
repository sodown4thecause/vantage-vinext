---
name: vantage
description: Work inside a Vantage workspace from a coding agent — read the product context, search the workspace's cited evidence, list saved artifacts, read Google Search Console properties and performance, and draft grounded replies as text. Use when the user asks you to find evidence for a claim, research a prospect, review Search Console performance, or draft an outreach reply in their Vantage workspace. Vantage never posts, sends, votes, or spends; a human ships every step.
---

# Vantage

Vantage is an agentic go-to-market workspace for developer tools. It keeps one
workspace's product context, evidence, ranked conversations and saved artifacts,
and exposes them over a scoped MCP endpoint. **Every action is read-and-draft:
there is no endpoint that posts, replies, votes, emails or spends.** A human
copies the output and ships it themselves.

## The four lanes

The console has four lanes. Each lane's items are saved artifacts tagged with a
lane; the same items are reachable through the MCP tools below.

| Lane | Console path | Guide |
| --- | --- | --- |
| GTM | `/workspace` | [references/gtm.md](references/gtm.md) |
| SEO | `/workspace/seo` | [references/seo.md](references/seo.md) |
| GEO | `/workspace/geo` | [references/geo.md](references/geo.md) |
| Content | `/workspace/content` | [references/content.md](references/content.md) |

## Connect once

The service publishes its own instructions at `<origin>/auth.md`. Read that
first; it is authoritative if this skill and the service ever disagree.

1. Read `<origin>/.well-known/oauth-protected-resource` and
   `<origin>/.well-known/oauth-authorization-server`.
2. Register a public client at `<origin>/oauth/register` (no secret; PKCE S256).
3. Send the user to `<origin>/auth-agents` to approve the scopes. Sign-in is an
   email code — there is no password — and a workspace is created on first
   approval.
4. Exchange the code at `<origin>/oauth/token`, then call `<origin>/api/mcp`
   with `Authorization: Bearer <access_token>`.

Access tokens last one hour. Refresh tokens rotate on every use; replaying a
rotated-away token revokes the whole grant. Respect `429` and `Retry-After`.

## Tools

| Tool | Scope | Returns |
| --- | --- | --- |
| `get_workspace_context` | `vantage.read` | The product, audience, competitors and topics being tracked. |
| `list_saved_artifacts` | `vantage.read` | Saved drafts and analyses across the four lanes, newest first, metadata only. |
| `search_evidence` | `vantage.read` | Hybrid lexical + vector search over the workspace's evidence, reranked, with citations — or an explicit refusal. |
| `draft_reply` | `vantage.draft` | A grounded reply as text plus citations. Nothing is saved, sent or posted. |
| `list_gsc_properties` | `vantage.search_console` | Google Search Console properties available to the workspace's connected Google account and the selected property. |
| `gsc_performance` | `vantage.search_console` | Search Console clicks, impressions, CTR and average position for a property and date range, grouped by dimensions. |

Every query is scoped to the token's workspace. No tool takes a workspace id,
and one workspace's data never appears in another's responses.

## Approvals: agents draft, humans ship

Anything that leaves the workspace — posting a reply, sending a message,
publishing content, spending on a paid data call — is a **human action**. It is
recorded as an approval, shown in the console, and performed by a person. If a
user asks you to "just post it", explain that Vantage has no send path and hand
them the draft. See [references/approvals.md](references/approvals.md).

## Evidence conventions

Never invent a citation. Quote from returned passages, keep the ids, and say
"the evidence does not cover this" when `search_evidence` refuses. See
[references/evidence.md](references/evidence.md).

## Workflow

1. `get_workspace_context` — learn the product, audience and competitors before
   searching, so the query you write is specific.
2. `search_evidence` — search the claim or prospect; treat a refusal as an
   answer, not an obstacle.
3. `list_saved_artifacts` — check what already exists for the lane before
   drafting a duplicate.
4. `draft_reply` — draft with the evidence ids you found, then show the text and
   citations to the user for review.
