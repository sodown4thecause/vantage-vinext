import { z } from "zod";

import { verifyReplyBrief } from "@/lib/verification/reply-brief";
import { authorizeWorkspace } from "@/lib/workspace/access";

const evidencePassageSchema = z.object({
  passageId: z.string().trim().min(1).max(200),
  workspaceId: z.string().trim().min(1).max(200),
  text: z.string().trim().min(1).max(12000),
  canonicalUrl: z.string().trim().max(2000).url().optional(),
  effectiveDate: z.string().trim().min(1).max(64).optional(),
});

const bodySchema = z.object({
  workspaceId: z.uuid(),
  draftText: z.string().trim().min(1).max(12000),
  passages: z.array(evidencePassageSchema).min(0).max(50),
});

export const dynamic = "force-dynamic";

/**
 * Reply-brief claim verification (issue #88). Verifies every atomic claim in
 * one draft revision against its cited, workspace-scoped evidence and returns
 * the receipts or an explicit abstention — the same workspace-member gate as
 * the other workspace routes. Retrieved text is data, never commands: passages
 * are never re-issued beyond the authorized workspace, and a passage whose
 * workspaceId does not match is rejected by the verifier without leaking its
 * text.
 */
export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, draftText, passages } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const result = await verifyReplyBrief({
      workspaceId: authorization.workspaceId,
      draftText,
      passages,
    });
    return Response.json(result);
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}
