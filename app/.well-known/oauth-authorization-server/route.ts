import { agentOrigin, agentRegistrationEnabled } from "@/lib/agent/config";
import { authorizationServerMetadata } from "@/lib/agent/oauth/metadata";

export const dynamic = "force-dynamic";

/** RFC 8414 OAuth 2.0 Authorization Server Metadata for agent registration. */
export async function GET(): Promise<Response> {
  if (!agentRegistrationEnabled()) {
    return new Response("Not found", { status: 404 });
  }
  const origin = agentOrigin();
  if (!origin) {
    return new Response("Not configured", { status: 503 });
  }
  return Response.json(authorizationServerMetadata(origin), {
    headers: {
      "cache-control": "public, max-age=300",
    },
  });
}
