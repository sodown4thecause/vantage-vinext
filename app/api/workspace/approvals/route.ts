import { z } from "zod";

import { getApprovalsService } from "@/lib/approvals/service";
import { ApprovalServiceError } from "@/lib/approvals/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";

const notFound = () => Response.json({ error: "not found" }, { status: 404 });

export async function GET(req: Request): Promise<Response> {
  const workspaceId = z
    .uuid()
    .safeParse(new URL(req.url).searchParams.get("workspaceId"));
  if (!workspaceId.success) return notFound();

  const authorization = await authorizeWorkspace(workspaceId.data, req);
  if (!authorization.ok) {
    return Response.json({ error: "forbidden" }, { status: authorization.status });
  }

  try {
    const approvals = await getApprovalsService().list(workspaceId.data);
    return Response.json({ approvals }, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof ApprovalServiceError && error.code === "unavailable") {
      return Response.json({ error: "approvals unavailable" }, { status: 503 });
    }
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}

