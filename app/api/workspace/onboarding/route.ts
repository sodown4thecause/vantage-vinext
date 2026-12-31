import { z } from "zod";

import { getGscService } from "@/lib/integrations/google-search-console/service";
import { answerSchema, OnboardingError } from "@/lib/onboarding/flow";
import { readOnboarding, submitAnswer } from "@/lib/onboarding/service";
import { isMissingRelation } from "@/lib/onboarding/store";
import { authorizeWorkspace } from "@/lib/workspace/access";

export const dynamic = "force-dynamic";

const bodySchema = z.strictObject({ workspaceId: z.uuid(), answer: answerSchema });
const reply = (body: unknown, status = 200) => Response.json(body, { status, headers: { "cache-control": "no-store" } });

function failure(error: unknown): Response {
  if (error instanceof OnboardingError) return reply({ error: error.code }, error.code === "invalid" ? 400 : 409);
  if (isMissingRelation(error)) return reply({ error: "onboarding_unavailable" }, 503);
  console.error("[onboarding] request failed", error instanceof Error ? error.name : "UnknownError");
  return reply({ error: "request_failed" }, 500);
}

/** Where the founder is, plus the Search Console connection the chat needs. */
export async function GET(req: Request): Promise<Response> {
  const parsed = z.uuid().safeParse(new URL(req.url).searchParams.get("workspaceId"));
  if (!parsed.success) return reply({ error: "invalid_request" }, 400);
  try {
    const authorization = await authorizeWorkspace(parsed.data, req);
    if (!authorization.ok) return reply({ error: "forbidden" }, authorization.status);
    const state = await readOnboarding(parsed.data);
    const gsc = await getGscService().getSummary(parsed.data, authorization.userId).catch(() => null);
    return reply({ state, gsc: { connected: gsc?.connected ?? false, selectedSiteUrl: gsc?.selectedSiteUrl ?? null } });
  } catch (error) {
    return failure(error);
  }
}

/** One answer. */
export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) return reply({ error: "invalid_request" }, 400);
  const { workspaceId, answer } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) return reply({ error: "forbidden" }, authorization.status);
    return reply({ state: await submitAnswer(workspaceId, authorization.userId, answer) });
  } catch (error) {
    return failure(error);
  }
}
