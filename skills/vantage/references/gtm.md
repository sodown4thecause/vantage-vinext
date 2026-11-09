# GTM lane

Console: `/workspace` (the GTM console has its own page; the other three lanes
are placeholders today).

## What lives here

- **First scan** — the workspace's onboarding scan, kicked off once and shown
  until results land.
- **Ranked conversations** — forum/X threads collected by `GtmCollectorAgent`
  and scored by `FiveSignalScorerAgent` on fit, intent, evidence, momentum and
  timing, plus draftability. Scoring is deterministic, free, and idempotent per
  `(thread URL, scorer version)`.
- **Morning digest** — `MorningDigestAgent` renders the top ranked threads as a
  digest spec with expert-first drafts. It never delivers: no email, no push.
- **Approvals** — every ship-step (post a reply, send outreach, pay for a data
  call) queued for a human.
- **Saved items** — artifacts tagged lane `gtm`.

## Reaching it from an agent

1. `get_workspace_context` — the product, audience, competitors and topics the
   scan targets.
2. `search_evidence` — evidence behind a thread or claim, with citations.
3. `list_saved_artifacts` — existing GTM artifacts; check before drafting a
   duplicate.
4. `draft_reply` — a grounded reply as text, with citations. A human posts it.

`UrlOnboardingAgent` (URL → product profile, competitors, proposed sources,
chat starters) is planned; until it lands, context is read, not generated.
