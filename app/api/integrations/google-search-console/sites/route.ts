import { z } from "zod";

import { gscRouteError } from "@/lib/integrations/google-search-console/http";
import { getGscService } from "@/lib/integrations/google-search-console/service";
import { syncSearchConsole } from "@/lib/integrations/google-search-console/sync";
import { authorizeWorkspace } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  workspaceId: z.uuid(),
  siteUrl: z.string().trim().min(1).max(2048),
});

const NO_STORE = { "cache-control": "no-store" };

/**
 * GET lists the Google Search Console properties for this workspace's
 * connection by calling GET https://www.googleapis.com/webmasters/v3/sites.
 * POST stores the property the user picked on the connection after checking
 * that Google still returns it for the connected account.
 */
export async function GET(req: Request): Promise<Response> {
  const parsed = z
    .uuid()
    .safeParse(new URL(req.url).searchParams.get("workspaceId"));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const authorization = await authorizeWorkspace(parsed.data, req);
  if (!authorization.ok) {
    return Response.json(
      { error: "forbidden" },
      { status: authorization.status, headers: NO_STORE },
    );
  }
  try {
    const result = await getGscService().listProperties(
      parsed.data,
      authorization.userId,
    );
    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    const mapped = gscRouteError(error);
    return Response.json(mapped.body, {
      status: mapped.status,
      headers: NO_STORE,
    });
  }
}

export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, siteUrl } = parsed.data;
  const authorization = await authorizeWorkspace(workspaceId, req);
  if (!authorization.ok) {
    return Response.json(
      { error: "forbidden" },
      { status: authorization.status, headers: NO_STORE },
    );
  }
  try {
    const result = await getGscService().selectSite(
      workspaceId,
      authorization.userId,
      siteUrl,
    );
    // Never throws, so a failed first sync leaves the selection in place.
    await syncSearchConsole(workspaceId, authorization.userId);
    return Response.json(result, { headers: NO_STORE });
  } catch (error) {
    const mapped = gscRouteError(error);
    return Response.json(mapped.body, {
      status: mapped.status,
      headers: NO_STORE,
    });
  }
}
