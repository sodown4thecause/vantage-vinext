import { z } from "zod";

import { ANALYTICS_EVENTS, exemplarEventProperties } from "@/lib/analytics/events";
import { requestAnalytics } from "@/lib/analytics/posthog";
import { DuplicatePermalinkError, getExemplarStore } from "@/lib/exemplars/store";
import { EXEMPLAR_JUDGMENTS } from "@/lib/exemplars/types";
import { authorizeWorkspace } from "@/lib/workspace/access";

const sourceSchema = z.object({
  community: z.string().trim().min(1).max(60),
  threadId: z.string().trim().min(1).max(200),
  permalink: z.url({ protocol: /^https?$/ }),
  postedAt: z.iso.datetime(),
});

const bodySchema = z.object({
  workspaceId: z.uuid(),
  source: sourceSchema,
  excerpt: z.string().max(2000).default(""),
  judgment: z.enum(EXEMPLAR_JUDGMENTS),
  why: z.string().trim().min(1).max(1000),
  tags: z.array(z.string().trim().min(1).max(40)).max(8).default([]),
  consent: z.object({
    consentToStore: z.literal(true),
    useForLearning: z.boolean(),
  }),
  policyVersion: z.string().trim().min(1).max(80),
  weakerExcerpt: z.string().max(2000).nullish(),
  approvedDraftDiff: z
    .object({ draftId: z.string().min(1).max(120), diff: z.string().max(8000) })
    .nullish(),
});

export const dynamic = "force-dynamic";

export async function GET(req: Request): Promise<Response> {
  const workspaceId = z
    .uuid()
    .safeParse(new URL(req.url).searchParams.get("workspaceId"));
  if (!workspaceId.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  try {
    const authorization = await authorizeWorkspace(workspaceId.data, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    return Response.json({
      exemplars: await getExemplarStore().list(workspaceId.data),
    });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}

export async function POST(req: Request): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, ...input } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json({ error: "forbidden" }, { status: authorization.status });
    }
    const exemplar = await getExemplarStore().save(workspaceId, input);
    const { analytics, context } = await requestAnalytics();
    analytics?.capture(
      ANALYTICS_EVENTS.exemplarSaved,
      authorization.userId,
      exemplarEventProperties({
        workspaceId,
        exemplarId: exemplar.id,
        community: exemplar.source.community,
        split: exemplar.split,
        judgment: exemplar.judgment,
      }),
      context,
    );
    return Response.json({ exemplar }, { status: 201 });
  } catch (error) {
    if (error instanceof DuplicatePermalinkError) {
      return Response.json({ error: "duplicate_permalink" }, { status: 409 });
    }
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}
