import { desc, eq } from "drizzle-orm";

import { AGENT_DRAFT_SCOPE, AGENT_READ_SCOPE, AGENT_SEARCH_CONSOLE_SCOPE } from "@/lib/agent/config";
import type { McpContext, McpTool } from "@/lib/agent/mcp/protocol";
import { getDb } from "@/lib/db/client";
import { savedArtifacts, workspaceContext } from "@/lib/db/schema";
import { GSC_PERFORMANCE_DIMENSIONS } from "@/lib/integrations/google-search-console/api";
import { GscInvalidInputError } from "@/lib/integrations/google-search-console/errors";
import { gscToolError } from "@/lib/integrations/google-search-console/http";
import {
  getGscService,
  type GscService,
} from "@/lib/integrations/google-search-console/service";
import { createDailyCapGate } from "@/lib/jobs/spend-cap";
import { isPaidCallDenied, type PaidCallGate } from "@/lib/providers/paid-call";
import { getAi, type AiBinding } from "@/lib/rag/ai";
import { draftModel } from "@/lib/rag/models";
import { retrieve, type RetrievalResult } from "@/lib/rag/retrieve";

export type AgentToolDeps = {
  retrieve?: (input: { workspaceId: string; query: string; limit?: number }) => Promise<RetrievalResult>;
  /** Injected in tests; omitted means the real Workers AI binding (or none). */
  ai?: AiBinding | null;
  /** Injected in tests; omitted means the Neon-backed Search Console service. */
  gsc?: Pick<GscService, "listProperties" | "performance">;
  /** Injected in tests; omitted means the workspace's daily cap. */
  gate?: PaidCallGate;
};

/** Reserved per draft; Workers AI does not report a price. */
const DRAFT_ESTIMATE_USD = 0.002;

const text = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

const ARTIFACT_LIMIT = 20;

/**
 * The agent-facing workspace surface. Every query is filtered by the token's
 * workspace id; no tool accepts a workspace as an argument, and nothing here
 * sends, posts or emails — drafting returns text for a human to send.
 */
export function agentTools(deps: AgentToolDeps = {}): McpTool[] {
  const search = deps.retrieve ?? retrieve;
  const gsc = deps.gsc ?? getGscService();

  return [
    {
      name: "get_workspace_context",
      title: "Workspace context",
      description:
        "Reads the workspace's product, audience, competitors and topics. Empty when the workspace has not been configured yet.",
      requiredScope: AGENT_READ_SCOPE,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async run(_input, ctx) {
        const [row] = await getDb()
          .select({
            product: workspaceContext.product,
            audience: workspaceContext.audience,
            competitors: workspaceContext.competitors,
            topics: workspaceContext.topics,
            updatedAt: workspaceContext.updatedAt,
          })
          .from(workspaceContext)
          .where(eq(workspaceContext.workspaceId, ctx.workspaceId))
          .limit(1);
        if (!row) return { configured: false };
        return {
          configured: true,
          product: row.product,
          audience: row.audience,
          competitors: row.competitors ?? [],
          topics: row.topics ?? [],
          updatedAt: row.updatedAt.toISOString(),
        };
      },
    },

    {
      name: "list_saved_artifacts",
      title: "Saved artifacts",
      description:
        "Lists this workspace's saved drafts and analyses, newest first. Titles and metadata only; open one in the Vantage workspace to read it in full.",
      requiredScope: AGENT_READ_SCOPE,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async run(_input, ctx) {
        const rows = await getDb()
          .select({
            id: savedArtifacts.id,
            workspaceId: savedArtifacts.workspaceId,
            lane: savedArtifacts.lane,
            title: savedArtifacts.title,
            createdAt: savedArtifacts.createdAt,
          })
          .from(savedArtifacts)
          .where(eq(savedArtifacts.workspaceId, ctx.workspaceId))
          .orderBy(desc(savedArtifacts.createdAt))
          .limit(ARTIFACT_LIMIT);
        return {
          artifacts: rows.map((row) => ({
            id: row.id,
            workspaceId: row.workspaceId,
            lane: row.lane,
            title: row.title,
            createdAt: row.createdAt.toISOString(),
          })),
        };
      },
    },

    {
      name: "list_gsc_properties",
      title: "Search Console properties",
      description:
        "Lists Google Search Console properties available to this workspace's connected Google account, plus the selected property. Read-only. Returns connected:false when Search Console is not connected.",
      requiredScope: AGENT_SEARCH_CONSOLE_SCOPE,
      inputSchema: { type: "object", properties: {}, additionalProperties: false },
      async run(_input, ctx) {
        try {
          return await gsc.listProperties(ctx.workspaceId, ctx.userId);
        } catch (error) {
          return gscToolError(error);
        }
      },
    },

    {
      name: "gsc_performance",
      title: "Search Console performance",
      description:
        "Queries Google Search Console search analytics for a property: clicks, impressions, CTR and average position grouped by dimensions. siteUrl defaults to the workspace's selected property; dates are YYYY-MM-DD and inclusive. Read-only.",
      requiredScope: AGENT_SEARCH_CONSOLE_SCOPE,
      inputSchema: {
        type: "object",
        properties: {
          siteUrl: {
            type: "string",
            description:
              "Search Console property URL, for example https://example.com/ or sc-domain:example.com. Defaults to the selected property.",
          },
          startDate: {
            type: "string",
            pattern: "^\\d{4}-\\d{2}-\\d{2}$",
            description: "Start date, YYYY-MM-DD (UTC).",
          },
          endDate: {
            type: "string",
            pattern: "^\\d{4}-\\d{2}-\\d{2}$",
            description: "End date, YYYY-MM-DD (UTC), inclusive.",
          },
          dimensions: {
            type: "array",
            items: { type: "string", enum: [...GSC_PERFORMANCE_DIMENSIONS] },
            minItems: 1,
            maxItems: 4,
            description:
              "Grouping dimensions. Defaults to [\"query\"].",
          },
        },
        required: ["startDate", "endDate"],
        additionalProperties: false,
      },
      async run(input, ctx) {
        try {
          const startDate = text(input.startDate);
          const endDate = text(input.endDate);
          if (!startDate) throw new GscInvalidInputError("startDate is required.");
          if (!endDate) throw new GscInvalidInputError("endDate is required.");
          const result = await gsc.performance(ctx.workspaceId, ctx.userId, {
            siteUrl: text(input.siteUrl) || undefined,
            startDate,
            endDate,
            dimensions: input.dimensions as readonly string[] | undefined,
          });
          return result;
        } catch (error) {
          return gscToolError(error);
        }
      },
    },

    {
      name: "search_evidence",
      title: "Search evidence",
      description:
        "Searches this workspace's evidence with hybrid lexical and vector retrieval, then reranks. Returns cited passages, or a refusal when nothing is relevant.",
      requiredScope: AGENT_READ_SCOPE,
      inputSchema: {
        type: "object",
        properties: {
          query: { type: "string", description: "What to look for." },
          limit: {
            type: "integer",
            minimum: 1,
            maximum: 20,
            description: "Maximum passages to return (default 8).",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      async run(input, ctx) {
        const query = text(input.query);
        if (!query) throw new Error("query is required");
        const rawLimit = typeof input.limit === "number" ? input.limit : undefined;
        const limit = rawLimit ? Math.min(Math.max(Math.trunc(rawLimit), 1), 20) : undefined;
        const result = await search({ workspaceId: ctx.workspaceId, query, limit });
        return {
          passages: result.passages,
          refused: result.refused,
          reason: result.reason,
        };
      },
    },

    {
      name: "draft_reply",
      title: "Draft a reply",
      description:
        "Drafts a reply grounded in this workspace's evidence. Returns text and citations for a human to review and send; Vantage never posts or messages anyone.",
      requiredScope: AGENT_DRAFT_SCOPE,
      inputSchema: {
        type: "object",
        properties: {
          evidenceId: {
            type: "string",
            description: "The evidence item the reply responds to.",
          },
          instruction: {
            type: "string",
            description: "Optional steer for tone or angle.",
          },
        },
        required: ["evidenceId"],
        additionalProperties: false,
      },
      async run(input, ctx) {
        // The transport checks scopes too; this guard keeps the rule with the tool.
        if (!ctx.scopes.includes(AGENT_DRAFT_SCOPE)) {
          throw new Error(`This tool requires the ${AGENT_DRAFT_SCOPE} scope.`);
        }
        const evidenceId = text(input.evidenceId);
        if (!evidenceId) throw new Error("evidenceId is required");
        const instruction = text(input.instruction);

        const retrieved = await search({
          workspaceId: ctx.workspaceId,
          query: instruction || "the conversation this reply answers",
        });
        const passages = retrieved.passages.filter(
          (passage) => passage.evidenceId === evidenceId,
        );
        if (passages.length === 0) {
          return {
            draft: undefined,
            citations: [],
            sent: false,
            message: "No evidence with that id in this workspace.",
          };
        }

        const ai = deps.ai === undefined ? await getAi() : deps.ai;
        if (!ai) {
          return {
            unavailable: true,
            citations: passages.map((passage) => passage.citation),
            sent: false,
            message: "The drafting model is not configured on this deployment.",
          };
        }

        const context = passages
          .map((passage, index) => `[${index + 1}] ${passage.citation}\n${passage.text}`)
          .join("\n\n");
        const gate = deps.gate ?? createDailyCapGate(ctx.workspaceId, process.env).gate;
        const generate = async () => ({ value: (await ai.run(draftModel(), {
          messages: [
            {
              role: "system",
              content:
                "You draft a short, specific reply for a human to send themselves. " +
                "Use only the supplied evidence. If the evidence does not support an " +
                "answer, say so. Never claim to have posted or sent anything.",
            },
            {
              role: "user",
              content: `${instruction ? `Instruction: ${instruction}\n\n` : ""}Evidence:\n${context}`,
            },
          ],
        })) as { response?: unknown } | null });
        let response: { response?: unknown } | null;
        try {
          response = await gate({
            context: { workspaceId: ctx.workspaceId, sourceKey: "agent" },
            provider: "workers_ai", action: "draft_reply", estimateUsd: DRAFT_ESTIMATE_USD,
          }, generate);
        } catch (error) {
          if (!isPaidCallDenied(error)) throw error;
          return {
            unavailable: true,
            citations: passages.map((passage) => passage.citation),
            sent: false,
            message: "Today's limit for this workspace is reached. Try again tomorrow.",
          };
        }

        const draft = typeof response?.response === "string" ? response.response : "";
        return {
          draft,
          citations: passages.map((passage) => passage.citation),
          model: draftModel(),
          sent: false,
        };
      },
    },
  ];
}

/** Convenience for tests and the transport: tools keyed by name. */
export function toolContext(token: {
  workspaceId: string;
  userId: string;
  scopes: readonly string[];
}): McpContext {
  return {
    workspaceId: token.workspaceId,
    userId: token.userId,
    scopes: token.scopes as McpContext["scopes"],
  };
}
