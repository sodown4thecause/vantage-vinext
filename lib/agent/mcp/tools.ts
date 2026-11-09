import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";

import { AGENT_DRAFT_SCOPE, AGENT_READ_SCOPE } from "@/lib/agent/config";
import type { McpContext, McpTool } from "@/lib/agent/mcp/protocol";
import { getDb } from "@/lib/db/client";
import { evidenceChunks, savedArtifacts, workspaceContext } from "@/lib/db/schema";
import { getAi, type AiBinding } from "@/lib/rag/ai";
import { draftModel } from "@/lib/rag/models";
import { retrieve, type RetrievalResult } from "@/lib/rag/retrieve";

const OBJECT = { type: "object", additionalProperties: false } as const;

const searchSchema = z.object({
  query: z.string().trim().min(2).max(400),
  limit: z.number().int().min(1).max(20).optional(),
});

const listSchema = z.object({
  limit: z.number().int().min(1).max(50).optional(),
});

const draftSchema = z
  .object({
    evidenceId: z.uuid().optional(),
    query: z.string().trim().min(2).max(400).optional(),
    instruction: z.string().trim().max(300).optional(),
  })
  .refine((value) => Boolean(value.evidenceId || value.query), {
    message: "Pass evidenceId or query.",
  });

export type ToolDeps = {
  retriever?: typeof retrieve;
  ai?: AiBinding | null;
};

/**
 * The four read/draft tools. Every query filters by `ctx.workspaceId`, never by
 * a caller-supplied id: a token is bound to one workspace, and a tool argument
 * must never be able to widen that.
 *
 * `draft_reply` is the only tool behind `vantage.draft`, and it still manages no
 * side effect: it returns text for a human to read, edit and send themselves.
 */
export function agentTools(deps: ToolDeps = {}): McpTool[] {
  const retriever = deps.retriever ?? retrieve;

  return [
    {
      name: "get_workspace_context",
      title: "Workspace context",
      description:
        "Read the workspace's product, audience, competitors and topics. Returns configured:false when the human has not filled it in yet.",
      inputSchema: OBJECT,
      requiredScope: AGENT_READ_SCOPE,
      async run(_input, ctx) {
        const [row] = await getDb()
          .select()
          .from(workspaceContext)
          .where(eq(workspaceContext.workspaceId, ctx.workspaceId))
          .limit(1);
        if (!row) return { configured: false, workspaceId: ctx.workspaceId };
        return {
          configured: true,
          workspaceId: ctx.workspaceId,
          product: row.product,
          audience: row.audience,
          competitors: row.competitors ?? [],
          topics: row.topics ?? [],
          updatedAt: row.updatedAt,
        };
      },
    },

    {
      name: "list_saved_artifacts",
      title: "Saved artifacts",
      description:
        "List artifacts the human saved in this workspace, newest first. Summaries only; blocks are not returned.",
      inputSchema: {
        ...OBJECT,
        properties: { limit: { type: "integer", minimum: 1, maximum: 50 } },
      },
      requiredScope: AGENT_READ_SCOPE,
      async run(input, ctx) {
        const parsed = listSchema.parse(input);
        const rows = await getDb()
          .select({
            id: savedArtifacts.id,
            lane: savedArtifacts.lane,
            title: savedArtifacts.title,
            createdAt: savedArtifacts.createdAt,
          })
          .from(savedArtifacts)
          .where(eq(savedArtifacts.workspaceId, ctx.workspaceId))
          .orderBy(desc(savedArtifacts.createdAt))
          .limit(parsed.limit ?? 20);
        return {
          artifacts: rows.map((row) => ({
            id: row.id,
            lane: row.lane,
            title: row.title,
            createdAt: row.createdAt,
          })),
        };
      },
    },

    {
      name: "search_evidence",
      title: "Search evidence",
      description:
        "Hybrid search over this workspace's evidence. Returns passages with citations, or refuses when the workspace has nothing relevant rather than guessing.",
      inputSchema: {
        ...OBJECT,
        properties: {
          query: { type: "string", minLength: 2, maxLength: 400 },
          limit: { type: "integer", minimum: 1, maximum: 20 },
        },
        required: ["query"],
      },
      requiredScope: AGENT_READ_SCOPE,
      async run(input, ctx) {
        const parsed = searchSchema.parse(input);
        const result = await retriever({
          workspaceId: ctx.workspaceId,
          query: parsed.query,
          limit: parsed.limit,
        });
        return {
          refused: result.refused,
          ...(result.reason ? { reason: result.reason } : {}),
          passages: result.passages,
          degraded: {
            dense: result.dense === "skipped",
            rerank: result.rerank === "skipped",
          },
        };
      },
    },

    {
      name: "draft_reply",
      title: "Draft a reply",
      description:
        "Draft a reply as plain text from this workspace's evidence. Nothing is saved, sent or posted; the human sends it themselves.",
      inputSchema: {
        ...OBJECT,
        properties: {
          evidenceId: { type: "string", format: "uuid" },
          query: { type: "string", minLength: 2, maxLength: 400 },
          instruction: { type: "string", maxLength: 300 },
        },
      },
      requiredScope: AGENT_DRAFT_SCOPE,
      async run(input, ctx) {
        const parsed = draftSchema.parse(input);
        const context = await gatherContext(parsed, ctx, retriever);
        const ai = deps.ai === undefined ? await getAi() : deps.ai;
        if (!ai) {
          return {
            drafted: false,
            reason: "model_unavailable",
            passages: context.passages,
          };
        }

        const model = draftModel();
        const response = (await ai.run(model, {
          messages: [
            {
              role: "system",
              content:
                "You draft replies for a human to review. Use only the passages provided. " +
                "If they do not answer the question, say so plainly. Never claim the message " +
                "was sent, and never invent facts, prices or quotes.",
            },
            {
              role: "user",
              content: [
                parsed.instruction
                  ? `Instruction: ${parsed.instruction}`
                  : "Instruction: write a concise, useful reply.",
                "Passages:",
                ...context.passages.map(
                  (passage, index) =>
                    `[${index + 1}] ${passage.citation || "(untitled)"}\n${passage.text}`,
                ),
              ].join("\n\n"),
            },
          ],
        })) as { response?: string };

        return {
          drafted: true,
          model,
          draft: typeof response?.response === "string" ? response.response : "",
          citations: context.passages.map((passage) => passage.citation),
        };
      },
    },
  ];
}

async function gatherContext(
  parsed: { evidenceId?: string; query?: string },
  ctx: McpContext,
  retriever: typeof retrieve,
): Promise<Pick<RetrievalResult, "passages">> {
  if (parsed.evidenceId) {
    const rows = await getDb()
      .select({
        text: evidenceChunks.text,
        headingPath: evidenceChunks.headingPath,
      })
      .from(evidenceChunks)
      .where(
        and(
          eq(evidenceChunks.workspaceId, ctx.workspaceId),
          eq(evidenceChunks.evidenceId, parsed.evidenceId),
        ),
      )
      .orderBy(evidenceChunks.ordinal)
      .limit(3);
    if (rows.length > 0) {
      return {
        passages: rows.map((row, index) => ({
          evidenceId: parsed.evidenceId!,
          ordinal: index,
          headingPath: row.headingPath,
          text: row.text,
          score: 1,
          citation: row.headingPath,
        })),
      };
    }
  }

  const result = await retriever({
    workspaceId: ctx.workspaceId,
    query: parsed.query ?? "",
    limit: 5,
  });
  return { passages: result.passages };
}
