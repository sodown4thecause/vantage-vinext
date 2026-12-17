import { tool, type ToolSet } from "ai";
import { z } from "zod";

import {
  planSeoResearch,
  SeoResearchUnsupportedError,
  type SeoRouterDeps,
} from "@/lib/dataforseo/router";
import { SEO_CAPABILITIES } from "@/lib/dataforseo/capabilities";
import type { SeoResearchRequest } from "@/lib/dataforseo/types";
import {
  retrieve as defaultRetrieve,
  type RetrievalResult,
} from "@/lib/rag/retrieve";

import {
  getApprovalStore,
  type ApprovalStore,
  type ChatApproval,
} from "./approval-store";
import type { ChatLane } from "./message-store";
import { cleanProfilePatch, seoDefaults } from "./profile";
import { getProfileStore, type ProfileStore } from "./profile-store";

export type RetrieveWorkspaceKnowledge = (input: {
  workspaceId: string;
  query: string;
  limit?: number;
}) => Promise<RetrievalResult>;

export type CreateChatToolsInput = {
  workspaceId: string;
  lane: ChatLane;
  profileStore?: ProfileStore;
  approvalStore?: ApprovalStore;
  retrieve?: RetrieveWorkspaceKnowledge;
  routerDeps?: SeoRouterDeps;
  messageId?: string;
};

function cleanArg(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function pendingApprovalResult(approval: ChatApproval, message: string) {
  const plan = approval.input.plan;
  return {
    status: "pending_approval" as const,
    approvalId: approval.id,
    estimateUsd: approval.estimateUsd,
    capabilities: plan.capabilities,
    endpoints: plan.capabilities
      .map((id) => SEO_CAPABILITIES[id]?.endpoint)
      .filter((endpoint): endpoint is string => typeof endpoint === "string"),
    reason: plan.reason,
    message,
  };
}

export async function createChatTools(
  input: CreateChatToolsInput,
): Promise<ToolSet> {
  const profileStore = input.profileStore ?? getProfileStore();
  const retrieve = input.retrieve ?? defaultRetrieve;
  const messageId = cleanArg(input.messageId) ?? crypto.randomUUID();

  const tools: ToolSet = {
    save_workspace_profile: tool({
      description:
        "Save confirmed workspace profile details (product, audience, competitors, communities, topics, website, market). Only non-empty fields are merged; omitted or empty fields keep existing values.",
      inputSchema: z.object({
        product: z.string().optional(),
        audience: z.string().optional(),
        competitors: z.array(z.string()).optional(),
        communities: z.array(z.string()).optional(),
        topics: z.array(z.string()).optional(),
        website: z.string().optional(),
        market: z.string().optional(),
      }),
      execute: async (patch) => {
        try {
          return await profileStore.merge(
            input.workspaceId,
            cleanProfilePatch(patch),
          );
        } catch {
          return {
            error: "Could not save the workspace profile.",
          };
        }
      },
    }),

    retrieve_workspace_knowledge: tool({
      description:
        "Retrieve cited passages from this workspace's knowledge base. Returns passages with citations or an explicit refusal when there is not enough evidence.",
      inputSchema: z.object({
        query: z.string().trim().min(1).max(2000),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      execute: async (args) => {
        try {
          const result = await retrieve({
            workspaceId: input.workspaceId,
            query: args.query,
            limit: args.limit,
          });
          return {
            passages: result.passages,
            refused: result.refused,
            reason: result.reason,
          };
        } catch {
          return {
            passages: [],
            refused: true,
            reason: "retrieval_error",
            error: "Could not retrieve workspace knowledge.",
          };
        }
      },
    }),
  };

  if (input.lane === "seo") {
    tools.seo_research = tool({
      description:
        "Request SEO research (keyword gap, keyword volume, SERP snapshot, backlink profile, referring domains). Creates a pending approval with an estimated cost; it does not run research until the user approves.",
      inputSchema: z.object({
        question: z.string().trim().min(1),
        site: z.string().optional(),
        market: z.string().optional(),
      }),
      execute: async (args, options) => {
        try {
          const approvalStore = input.approvalStore ?? getApprovalStore();
          const existing = await approvalStore.findPending(input.workspaceId);
          if (existing) {
            return pendingApprovalResult(
              existing,
              "An SEO research approval is already pending. Reply approve or deny to the pending request.",
            );
          }
          const explicitSite = cleanArg(args.site);
          const explicitMarket = cleanArg(args.market);
          let defaults: { site?: string; market?: string } = {};
          if (!explicitSite || !explicitMarket) {
            defaults = seoDefaults(await profileStore.get(input.workspaceId));
          }
          const site = explicitSite ?? defaults.site;
          const market = explicitMarket ?? defaults.market;
          const missing: string[] = [];
          if (!site) missing.push("site");
          if (!market) missing.push("market");
          if (missing.length > 0) {
            return {
              error: `Missing ${missing.join(" and ")} for SEO research. Ask the user to provide ${missing.join(" and ")} before trying again.`,
            };
          }

          const request: SeoResearchRequest = {
            question: args.question.trim(),
            site: site as string,
            market: market as string,
          };
          const plan = await planSeoResearch(request, input.routerDeps);
          const toolCallId = cleanArg(options?.toolCallId) ?? crypto.randomUUID();
          const approval = await approvalStore.create(input.workspaceId, {
            messageId,
            toolCallId,
            input: { request, plan },
            estimateUsd: plan.estimateUsd,
          });

          return pendingApprovalResult(
            approval,
            "Reply approve or deny to run this SEO research.",
          );
        } catch (error) {
          if (error instanceof SeoResearchUnsupportedError) {
            return { error: error.message };
          }
          return { error: "Could not plan SEO research." };
        }
      },
    });
  }

  return tools;
}
