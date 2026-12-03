import { z } from "zod";

import { appendLedgerEntryAsync, InvalidLedgerSupersession, readActiveLedgerAsync } from "@/lib/ledger/store";
import { ledgerEntryInput, ledgerKind, ledgerTimestamp, ledgerTopic } from "@/lib/ledger/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

const appendSchema = ledgerEntryInput.safeExtend({ workspaceId: z.uuid() });
const querySchema = z.strictObject({
  workspaceId: z.uuid(),
  topic: ledgerTopic.optional(),
  kind: ledgerKind.optional(),
  asOf: ledgerTimestamp.optional(),
});

export const dynamic = "force-dynamic";

function invalidRequest() {
  return Response.json({ error: "invalid_request" }, { status: 400 });
}

export async function GET(req: Request): Promise<Response> {
  const params = new URL(req.url).searchParams;
  const fields = Object.fromEntries(params);
  if (params.size !== Object.keys(fields).length) return invalidRequest();
  const parsed = querySchema.safeParse(fields);
  if (!parsed.success) return invalidRequest();
  const { workspaceId, ...filters } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const entries = await readActiveLedgerAsync(authorization.workspaceId, filters);
    console.info("workspace_ledger", { operation: "read", count: entries.length });
    return Response.json({ entries }, { headers: { "cache-control": "no-store" } });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}

export async function POST(req: Request): Promise<Response> {
  const parsed = appendSchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return invalidRequest();
  const { workspaceId, ...input } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const entry = await appendLedgerEntryAsync(authorization.workspaceId, input);
    console.info("workspace_ledger", { operation: "append", count: 1 });
    return Response.json({ entry }, { status: 201 });
  } catch (error) {
    if (error instanceof InvalidLedgerSupersession) {
      return Response.json({ error: "invalid_supersedes_id" }, { status: 400 });
    }
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}
