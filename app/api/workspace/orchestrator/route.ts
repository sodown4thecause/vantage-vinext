import { z } from "zod";

import { ledgerTopic } from "@/lib/ledger/types";
import { recommendContentAsync } from "@/lib/workflows/content-ledger";
import { getScanService } from "@/lib/scan";
import { routeWorkflowStart, WORKFLOW_KEYS } from "@/lib/workflows/catalog";
import { authorizeWorkspace } from "@/lib/workspace/access";

const bodySchema = z.object({
  workspaceId: z.uuid(),
  workflow: z.enum(WORKFLOW_KEYS),
  topic: ledgerTopic.optional(),
});

export const dynamic = "force-dynamic";

/**
 * POST /api/workspace/orchestrator — one workflow start from the composer
 * chips (lib/workflows/catalog.ts). The catalog decides which workflows are
 * live, so this route and WorkspaceOrchestratorAgent.startWorkflow share one
 * routing contract and cannot disagree.
 *
 * Production path today: the live GTM workflow starts through the existing
 * scan service (queue-dispatched, Neon run rows) because the orchestrator's
 * DO bindings are still the rule-2 checkpoint — the DO's typed-RPC contract
 * is bound and proven in the workerd lane (test/workers/orchestrator.test.ts)
 * and swaps in here unchanged once Liam approves the bindings.
 */
export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, workflow, topic } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const result = await routeWorkflowStart({ workspaceId: authorization.workspaceId, workflow, topic }, {
      async startFirstScan(id) {
        const scan = await getScanService().startFirstScan(id, true);
        return { ok: true, workflow: "gtm", outcome: "dispatched", action: "first-scan", scan };
      },
      recommendContent: recommendContentAsync,
    });
    if (!result.ok) {
      // Unreachable through the zod gate; kept so the shared router stays
      // the only place that decides.
      return Response.json({ error: result.error }, { status: 400 });
    }
    if (result.outcome === "dispatched" && result.scan.status === "failed") {
      return Response.json(result, { status: 503 });
    }
    return Response.json(result, {
      status: result.outcome === "dispatched" ? 202 : 200,
    });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}
