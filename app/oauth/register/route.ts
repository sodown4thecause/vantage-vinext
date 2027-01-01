import { z } from "zod";

import {
  AGENT_MAX_REDIRECT_URIS,
  DEFAULT_AGENT_SCOPES,
  agentRegistrationEnabled,
  parseScopes,
} from "@/lib/agent/config";
import { normalizeRedirectUris } from "@/lib/agent/oauth/redirect";
import { drizzleAgentStore } from "@/lib/agent/oauth/store";
import { agentIpHash, agentRateLimit } from "@/lib/agent/request";

export const dynamic = "force-dynamic";

const json = (body: unknown, status: number) =>
  Response.json(body, { status, headers: { "cache-control": "no-store" } });

const error = (code: string, description: string, status: number) =>
  json({ error: code, error_description: description }, status);

const registrationSchema = z.object({
  client_name: z.string().trim().min(1).max(100).optional(),
  redirect_uris: z.array(z.string()).min(1).max(AGENT_MAX_REDIRECT_URIS),
  // Public clients only: the client authenticates with PKCE, never a secret.
  token_endpoint_auth_method: z.literal("none").optional(),
  // Advisory: unknown scopes are dropped, never registered as granted.
  scope: z.string().max(200).optional(),
});

/**
 * RFC 7591 dynamic client registration. Public clients only: no secret is
 * issued, so every code exchange must present a PKCE verifier. This is what
 * Claude Code calls before it opens the consent page.
 */
export async function POST(req: Request) {
  if (!agentRegistrationEnabled()) return new Response("Not found", { status: 404 });

  const ipHash = await agentIpHash(req);
  if (!(await agentRateLimit("oauth.register", ipHash, 3, 60))) {
    return Response.json(
      {
        error: "rate_limited",
        error_description: "Too many registrations. Try again shortly.",
      },
      {
        status: 429,
        headers: { "retry-after": "60", "cache-control": "no-store" },
      },
    );
  }

  const body = await req.json().catch(() => null);
  const parsed = registrationSchema.safeParse(body);
  if (!parsed.success) {
    return error(
      "invalid_client_metadata",
      "client_name, redirect_uris and token_endpoint_auth_method must match RFC 7591.",
      400,
    );
  }

  const redirectUris = normalizeRedirectUris(parsed.data.redirect_uris);
  if (!redirectUris) {
    return error(
      "invalid_redirect_uri",
      `redirect_uris must be 1-${AGENT_MAX_REDIRECT_URIS} absolute https URLs (http is allowed on localhost only), without fragments.`,
      400,
    );
  }

  const name = parsed.data.client_name ?? "MCP client";
  const requested = parseScopes(parsed.data.scope);
  const scopes = requested.length > 0 ? requested : [...DEFAULT_AGENT_SCOPES];
  const clientId = crypto.randomUUID();
  const store = drizzleAgentStore();

  await store.createClient({ id: clientId, name, redirectUris });
  await store.audit({
    event: "client_registered",
    clientId,
    ipHash,
    detail: { name, redirectUris },
  });

  return json(
    {
      client_id: clientId,
      client_name: name,
      redirect_uris: redirectUris,
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      scope: scopes.join(" "),
    },
    201,
  );
}
