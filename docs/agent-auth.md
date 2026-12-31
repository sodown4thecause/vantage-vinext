# Agent Auth

AI agents register with their own Ed25519 key, a signed-in human approves each
capability, and the agent then uses the same read and draft tools as MCP
(`lib/agent/mcp/tools.ts`). Plugin: `@better-auth/agent-auth` 0.6.2, set up in
`lib/auth/agent-auth.ts`. The OAuth and MCP flow is unchanged.

## Turning it on

1. Apply `drizzle/pending/0023_agent_auth.sql` (rehearse on a Neon branch first),
   move it to `drizzle/` and add the journal entry.
2. Set `BETTER_AUTH_URL` to the public origin. Token audiences are checked against it.
3. Set `AGENT_AUTH_ENABLED=on`. Anything else leaves the plugin unregistered and
   the new routes return 404.

## Flow

1. Agent reads `/.well-known/agent-configuration`.
2. Agent calls `POST /api/auth/agent/register` with a host token and the capabilities
   it wants. The answer is `pending`, with a user code and a link.
3. The human opens `/device/capabilities`, signs in (again, if the session is older
   than 5 minutes), types the code and approves or cancels.
4. Agent calls `POST /api/auth/capability/execute` with a new agent token each time.
5. The human removes agents on the same page.

## Choices

| Setting | Value |
| --- | --- |
| Mode | Delegated only |
| Keys | Ed25519, sent inline. Key URLs are refused, so the server fetches nothing |
| Capabilities | Tools with the read or draft scope. None is granted without approval |
| Token age | 60 seconds, each token id used once |
| Agent session | 30 minutes idle, 8 hours before grants lapse, revoked after 30 days |
| Agents per user | 10 active |
| Proxy headers | Not trusted |
| Invite gate | Checked at approval and at every execute |

**Replay protection** is stored in the database (`agent_auth_replay`), because the
plugin's default is memory in one Worker instance, which the others cannot see.

**Rate limits** are the plugin's (register 10, approve 5, other agent calls 60 per
minute) but Better Auth keeps the counters in memory and only limits in production.
Each Worker instance counts separately, so treat them as a brake, not a cap. Use a
Cloudflare rate limiting rule if a real cap is needed.

**Removed plugin endpoints** (they answer 404): direct grants without the code,
pre-authorised hosts and host updates, host account switching, host key rotation,
claiming, CIBA, batch execute, introspection, and the raw agent session.

**Added checks** on top of the plugin: a registration must name a capability; a key
id already used by a different host key is refused (the plugin would otherwise join
the caller to that host); the user code is required to approve or cancel; a device
stays with the first account that approved it.

## Known limits

- `draft_reply` calls Workers AI, as it does over MCP, with no separate spend cap.
- The site sends no `X-Frame-Options` or `frame-ancestors` header. Session cookies
  are `SameSite=Lax` and approval needs a typed code, which limits clickjacking.
- The plugin answers `fresh_session_required` with HTTP 200. Nothing is approved.
- Unapproved registrations leave rows behind. There is no cleanup job.
- The plugin updates last-used times after the response. If a Worker drops that
  work, a session ends 30 minutes after approval even while in use.
