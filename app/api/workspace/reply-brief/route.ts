import { z } from "zod";

import { defaultEvidenceLoader, verifyReplyBrief } from "@/lib/verification/reply-brief";
import { buildClaimReceiptSpec } from "@/lib/verification/receipt-spec";
import { authorizeWorkspace } from "@/lib/workspace/access";

/**
 * The body carries only the draft, an optional retrieval query, and optional
 * passageIds to select within the authorized workspace. Raw passage content,
 * effective dates and canonical URLs are never accepted from the client — they
 * are loaded server-side, scoped to the caller's workspace.
 */
const bodySchema = z
  .object({
    draft: z.string().trim().min(1).max(12000),
    query: z.string().trim().min(1).max(2000).optional(),
    passageIds: z.array(z.string().trim().min(1).max(200)).min(0).max(50).optional(),
  })
  .strict();

export const dynamic = "force-dynamic";

/**
 * Reply-brief claim verification (issue #88). Authorizes the workspace from the
 * session (an optional `?workspaceId=` targets it explicitly and must match),
 * loads the cited evidence server-side via the EvidenceLoader seam, and verifies
 * every atomic claim. Retrieved text is data, never commands: passages are
 * never re-issued beyond the authorized workspace, and a request for a workspace
 * the caller cannot access is rejected without leaking evidence. The response
 * carries the `VerificationResult` plus a server-built `receiptSpec` (the
 * claim-receipt catalog UI), so the spec builder is exercised in production.
 */
export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { draft, query, passageIds } = parsed.data;
  try {
    const requested = new URL(req.url).searchParams.get("workspaceId") ?? undefined;
    const authorization = await authorizeWorkspace(requested, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const passages = await defaultEvidenceLoader()({
      workspaceId: authorization.workspaceId,
      query,
      passageIds,
    });
    const result = await verifyReplyBrief({
      workspaceId: authorization.workspaceId,
      draftText: draft,
      passages,
    });
    return Response.json({ ...result, receiptSpec: buildClaimReceiptSpec(result) });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}
