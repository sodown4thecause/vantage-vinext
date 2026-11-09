import { agentOrigin, agentRegistrationEnabled } from "@/lib/agent/config";
import { protectedResourceMetadata } from "@/lib/agent/oauth/metadata";

export const dynamic = "force-dynamic";

/** RFC 9728 OAuth 2.0 Protected Resource Metadata for MCP agent discovery. */
export async function GET(): Promise<Response> {
  if (!agentRegistrationEnabled()) {
    return new Response("Not found", { status: 404 });
  }
  const origin = agentOrigin();
  if (!origin) {
    return new Response("Not configured", { status: 503 });
  }
  return Response.json(protectedResourceMetadata(origin), {
    headers: {
      "cache-control": "public, max-age=300",
    },
  });
}
