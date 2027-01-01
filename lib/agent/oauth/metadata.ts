import {
  AGENT_DRAFT_SCOPE,
  AGENT_SEARCH_CONSOLE_SCOPE,
  AGENT_READ_SCOPE,
  AGENT_SCOPES,
} from "@/lib/agent/config";

export const AGENT_RESOURCE_NAME = "Vantage";

/** RFC 9728 protected resource metadata. */
export function protectedResourceMetadata(origin: string) {
  return {
    resource: `${origin}/`,
    resource_name: AGENT_RESOURCE_NAME,
    resource_documentation: `${origin}/auth.md`,
    // Must match the authorization server's `issuer` exactly (RFC 8414 §3.3).
    authorization_servers: [origin],
    scopes_supported: [...AGENT_SCOPES],
    bearer_methods_supported: ["header"],
  };
}

/**
 * RFC 8414 authorization server metadata. There is no agent-registration
 * extension: the only path to a token is a human signing in and consenting.
 */
export function authorizationServerMetadata(origin: string) {
  return {
    issuer: origin,
    resource: `${origin}/`,
    authorization_endpoint: `${origin}/auth-agents`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    scopes_supported: [...AGENT_SCOPES],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    bearer_methods_supported: ["header"],
  };
}

/**
 * The agent-facing skill document. Written for a machine reader: what the
 * service is, how a human authorizes it, and what the scopes allow.
 */
export function authMarkdown(origin: string): string {
  return `# auth.md — Vantage

Vantage (${origin}) is an agentic GTM workspace for developer tools. It keeps a
workspace's evidence, context and saved artifacts, and lets an agent search that
evidence and draft replies grounded in it.

**Vantage never posts, replies, comments, votes or sends messages for anyone.**
Every credential below is read-and-draft only. A human copies the text and posts
it themselves.

## Connect

This service speaks the Model Context Protocol over Streamable HTTP at
\`${origin}/api/mcp\`.

1. Read \`${origin}/.well-known/oauth-protected-resource\`.
2. Read \`${origin}/.well-known/oauth-authorization-server\`.
3. Register a public client at \`${origin}/oauth/register\` (no client secret).
4. Send the user to \`${origin}/auth-agents\` with \`response_type=code\`,
   \`code_challenge\` and \`code_challenge_method=S256\`.
5. The user signs in with an **email code** sent to their address (there is no
   password) and approves the scopes you asked for. If they have no workspace
   yet, one is created for them at that point.
6. Exchange the code at \`${origin}/oauth/token\` with the matching
   \`code_verifier\`.
7. Call \`${origin}/api/mcp\` with \`Authorization: Bearer <access_token>\`.

Access tokens last one hour. Refresh tokens rotate on every use; presenting a
rotated-away token revokes the whole grant and the user must approve again.

A 401 always carries a \`WWW-Authenticate\` header pointing at the resource
metadata, which is where discovery starts.

## Scopes

| Scope | Allows |
| --- | --- |
| \`${AGENT_READ_SCOPE}\` | Read the workspace context and saved artifacts, and search its evidence. |
| \`${AGENT_DRAFT_SCOPE}\` | Draft a reply as text, grounded in evidence. Nothing is saved, sent or posted. |
| \`${AGENT_SEARCH_CONSOLE_SCOPE}\` | Read Search Console properties and their search performance. |

## Tools

- \`get_workspace_context\` — the product being tracked, its audience, competitors and topics.
- \`list_saved_artifacts\` — saved drafts and analyses, newest first.
- \`search_evidence\` — hybrid search over the workspace's evidence, with citations or an explicit refusal.
- \`draft_reply\` — a grounded reply as text, with citations. Nothing is saved, sent or posted.
- \`list_gsc_properties\` — Google Search Console properties and the selected property for this workspace (read-only).
- \`gsc_performance\` — Search Console search analytics for a property and date range (read-only).

## Rules

- Do not attempt to post, reply, vote or message on a user's behalf. There is no
  endpoint for it and no scope that permits it.
- Do not store or forward another workspace's data. Every response is scoped to
  the workspace the credential was issued for.
- Respect \`429\` responses and the \`Retry-After\` header.
`;
}
