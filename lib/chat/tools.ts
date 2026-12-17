import { tool, type ToolApprovalStatus, type ToolSet } from "ai";
import { z } from "zod";
import type { SeoRouterDeps } from "@/lib/dataforseo/router";
import {
  retrieve as defaultRetrieve,
  type RetrievalResult,
} from "@/lib/rag/retrieve";
import {
  executeSeoResearchApproval,
  prepareSeoResearchApproval,
  type SeoApprovalDeps,
} from "./approval";
import {
  getApprovalStore,
  type ApprovalStore,
} from "./approval-store";
import type { ChatLane } from "./message-store";
import { cleanProfilePatch } from "./profile";
import { getProfileStore, type ProfileStore } from "./profile-store";

export const chatToolContextSchema = z.object({
  workspaceId: z.uuid(),
  userId: z.string().min(1),
});
export type ChatToolContext = z.infer<typeof chatToolContextSchema>;

export type RetrieveWorkspaceKnowledge = (input: {
  workspaceId: string;
  query: string;
  limit?: number;
}) => Promise<RetrievalResult>;

export type CreateChatToolsInput = {
  lane: ChatLane;
  profileStore?: ProfileStore;
  approvalStore?: ApprovalStore;
  retrieve?: RetrieveWorkspaceKnowledge;
  seoDeps?: SeoApprovalDeps;
};

export type SeoResearchApprovalFunction = (
  input: { question: string; site?: string; market?: string },
  options: { toolCallId: string; toolContext: ChatToolContext },
) => Promise<ToolApprovalStatus>;

export type ChatToolApproval = {
  save_workspace_profile?: ToolApprovalStatus;
  retrieve_workspace_knowledge?: ToolApprovalStatus;
  seo_research?: SeoResearchApprovalFunction;
};

export type CreateChatToolApprovalInput = {
  tools: ToolSet;
  messageId: string;
  profileStore?: ProfileStore;
  approvalStore?: ApprovalStore;
  routerDeps?: SeoRouterDeps;
};

export function createChatToolApproval(
  input: CreateChatToolApprovalInput,
): ChatToolApproval {
  const rules: ChatToolApproval = {};
  if (input.tools.save_workspace_profile) {
    rules.save_workspace_profile = "not-applicable";
  }
  if (input.tools.retrieve_workspace_knowledge) {
    rules.retrieve_workspace_knowledge = "not-applicable";
  }
  if (!input.tools.seo_research) return rules;
  const approvalStore = input.approvalStore ?? getApprovalStore();
  const profileStore = input.profileStore ?? getProfileStore();
  rules.seo_research = async (args, options) => {
    const result = await prepareSeoResearchApproval({
      workspaceId: options.toolContext.workspaceId,
      messageId: input.messageId,
      toolCallId: options.toolCallId,
      args,
      deps: {
        approvalStore,
        profileStore,
        routerDeps: input.routerDeps,
      },
    });
    if (result.status === "user-approval") {
      return { type: "user-approval", reason: result.reason };
    }
    return { type: "denied", reason: result.reason };
  };
  return rules;
}

export async function createChatTools(
  input: CreateChatToolsInput,
): Promise<ToolSet> {
  const profileStore = input.profileStore ?? getProfileStore();
  const retrieve = input.retrieve ?? defaultRetrieve;
  const tools: ToolSet = {
    save_workspace_profile: tool({
      description:
        "Save confirmed workspace profile details (product, audience, competitors, communities, topics, website, market). Only non-empty fields are merged; omitted or empty fields keep existing values.",
      contextSchema: chatToolContextSchema,
      inputSchema: z.object({
        product: z.string().optional(),
        audience: z.string().optional(),
        competitors: z.array(z.string()).optional(),
        communities: z.array(z.string()).optional(),
        topics: z.array(z.string()).optional(),
        website: z.string().optional(),
        market: z.string().optional(),
      }),
      execute: async (patch, options) => {
        try {
          return await profileStore.merge(
            options.context.workspaceId,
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
      contextSchema: chatToolContextSchema,
      inputSchema: z.object({
        query: z.string().trim().min(1).max(2000),
        limit: z.number().int().min(1).max(20).optional(),
      }),
      execute: async (args, options) => {
        try {
          const result = await retrieve({
            workspaceId: options.context.workspaceId,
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
        "Request SEO research (keyword gap, keyword volume, SERP snapshot, backlink profile, referring domains). The user must approve the estimated route and cost before any DataForSEO request runs.",
      contextSchema: chatToolContextSchema,
      inputSchema: z.object({
        question: z.string().trim().min(1),
        site: z.string().optional(),
        market: z.string().optional(),
      }),
      execute: async (_args, options) => {
        try {
          return await executeSeoResearchApproval({
            workspaceId: options.context.workspaceId,
            toolCallId: options.toolCallId,
            deps: {
              ...input.seoDeps,
              approvalStore:
                input.seoDeps?.approvalStore ??
                input.approvalStore ??
                getApprovalStore(),
              profileStore:
                input.seoDeps?.profileStore ?? input.profileStore ?? profileStore,
            },
          });
        } catch {
          return {
            status: "rejected",
            message: "Could not execute the approved SEO research.",
          };
        }
      },
    });
  }
  return tools;
}
