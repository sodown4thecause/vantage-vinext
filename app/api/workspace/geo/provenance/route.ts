import { z } from "zod";

import { getGeoProvenanceService } from "@/lib/geo/provenance/service";
import { authorizeWorkspace } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";

/** Unauthorized and unknown workspaces are indistinguishable from missing ones. */
const notFound = () => Response.json({ error: "not found" }, { status: 404 });

export async function GET(req: Request) {
  const url = new URL(req.url);
  const workspace = z.uuid().safeParse(url.searchParams.get("workspaceId"));
  if (!workspace.success) return notFound();
  const workspaceId = workspace.data;
  if (!(await authorizeWorkspace(workspaceId, req)).ok) return notFound();

  const runParam = url.searchParams.get("runId");
  const operationId = url.searchParams.get("operationId") ?? undefined;
  const limitParam = url.searchParams.get("limit");
  const limit = limitParam === null ? undefined : Number(limitParam);

  try {
    const store = getGeoProvenanceService();

    if (runParam !== null) {
      const run = z.uuid().safeParse(runParam);
      if (!run.success) return notFound();
      const record = await store.getRun(workspaceId, run.data);
      if (!record) return notFound();
      return Response.json(
        { run: record },
        { headers: { "cache-control": "no-store" } },
      );
    }

    const runs = await store.listRuns(workspaceId, {
      ...(operationId ? { operationId } : {}),
      ...(limit !== undefined && Number.isFinite(limit) && limit > 0
        ? { limit }
        : {}),
    });
    return Response.json(
      { runs },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error) {
    console.error(
      "[geo-provenance] read unavailable",
      error instanceof Error ? error.name : "UnknownError",
    );
    return Response.json(
      { error: "Provenance is unavailable. Please try again." },
      { status: 503 },
    );
  }
}
