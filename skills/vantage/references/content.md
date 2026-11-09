# Content lane

Console: `/workspace/content` (placeholder today; owners are `BlogDraftAgent`,
`SocialDraftAgent` and `OutreachAgent`, all planned).

## What lives here

KB-grounded drafts: MDX blog posts, X articles and social copy, and outreach
messages. Drafts are only valid when grounded in cited evidence — an ungrounded
draft is dropped, not shipped. **Every external send is an approval**; no agent
posts, emails or messages autonomously.

## Reaching it from an agent

- `search_evidence` — gather the citations a draft must carry.
- `list_saved_artifacts` — existing content artifacts (lane `content`) before
  starting a new draft.
- `draft_reply` — the only drafting tool today; it returns text plus citations
  and saves nothing. Blog/social/outreach drafting tools land with their agents.

Refuse to write a draft with no citations. Hand the user the text; they publish.
