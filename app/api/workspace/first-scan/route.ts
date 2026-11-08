import { z } from "zod";

import { getScanService } from "@/lib/scan";

export const dynamic = "force-dynamic";

/** Unauthorized and unknown workspaces are indistinguishable from missing ones. */
const notFound = () => Response.json({ error: "not found" }, { status: 404 });

export async function GET(req: Request) {
  const parsed = z
    .uuid()
    .safeParse(new URL(req.url).searchParams.get("workspaceId"));
  if (!parsed.success) return notFound();

  const service = getScanService();
  if (!(await service.authorize(parsed.data)).ok) return notFound();

  try {
    const status = await service.getFirstScanStatus(parsed.data);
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

  const service = getScanService();
  if (!(await service.authorize(parsed.data.workspaceId)).ok) return notFound();

  const result = await service.startFirstScan(parsed.data.workspaceId, true);
  return Response.json(result, {
    status: result.status === "failed" ? 503 : 202,
  });
}
