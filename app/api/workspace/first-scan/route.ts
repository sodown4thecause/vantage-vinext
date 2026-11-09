import { z } from "zod";

import { getScanService } from "@/lib/scan";
import { authorizeWorkspace } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";

/** Unauthorized and unknown workspaces are indistinguishable from missing ones. */
const notFound = () => Response.json({ error: "not found" }, { status: 404 });

export async function GET(req: Request) {
  const parsed = z
    .uuid()
    .safeParse(new URL(req.url).searchParams.get("workspaceId"));
  if (!parsed.success) return notFound();
  if (!(await authorizeWorkspace(parsed.data, req)).ok) return notFound();

  try {
    const status = await getScanService().getFirstScanStatus(parsed.data);
    return Response.json(status, { headers: { "cache-control": "no-store" } });
  } catch (error) {
    console.error(
      "[first-scan] status unavailable",
      error instanceof Error ? error.name : "UnknownError",
    );
    return Response.json(
      { error: "Scan status is unavailable. Please try again." },
      { status: 503 },
    );
  }
}

export async function POST(req: Request) {
  const parsed = z
    .object({ workspaceId: z.uuid() })
    .safeParse(await req.json().catch(() => null));
  if (!parsed.success) return notFound();
  if (!(await authorizeWorkspace(parsed.data.workspaceId, req)).ok) return notFound();

  const result = await getScanService().startFirstScan(parsed.data.workspaceId, true);
  return Response.json(result, {
    status: result.status === "failed" ? 503 : 202,
  });
}
