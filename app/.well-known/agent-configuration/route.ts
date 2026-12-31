import { agentAuthApi, agentAuthEnabled } from "@/lib/auth/agent-auth";
import { getAuth } from "@/lib/auth/server";

export const dynamic = "force-dynamic";

/** Agent Auth discovery: where an agent registers, asks and executes. */
export async function GET(): Promise<Response> {
  if (!agentAuthEnabled()) return new Response("Not found", { status: 404 });
  const config = await agentAuthApi(getAuth()).getAgentConfiguration({ headers: new Headers() });
  // Endpoints lib/auth/agent-auth.ts removes.
  const { introspect, rotate_host_key, ...endpoints } = config.endpoints;
  return Response.json({ ...config, endpoints }, { headers: { "cache-control": "public, max-age=300" } });
}
