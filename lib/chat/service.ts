import {
  convertToModelMessages,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  toUIMessageStream,
  tokenUsage,
  type TokenUsageTotals,
  type ToolSet,
  type UIMessage,
} from "ai";
import { z } from "zod";
import { neonChatModel } from "@/lib/ai/neon-gateway";
import type { SeoRouterDeps } from "@/lib/dataforseo/router";
import { getOnboarding } from "@/lib/onboarding/store";
import { authorizeWorkspace } from "@/lib/workspace/access";
import type { AiCheckDeps } from "./ai-check";
import type { SeoApprovalDeps } from "./approval";
import { approvalKind, getApprovalStore, type ApprovalStore } from "./approval-store";
import { compactModelMessages } from "./compaction";
import {
  collectToolApprovalResponses,
  MAX_CHAT_CONTEXT_MESSAGES,
  mergeChatMessages,
  stripSupersededApprovalParts,
} from "./messages";
import { getMessageStore, type ChatLane, type MessageStore } from "./message-store";
import { getProfileStore, type ProfileStore } from "./profile-store";
import { buildChatSystemPrompt } from "./prompt";
import {
  createChatToolApproval,
  createChatTools,
  type ChatToolApproval,
  type ChatToolContext,
  type RetrieveWorkspaceKnowledge,
} from "./tools";
import {
  buildChatStreamReliabilityOptions,
  logChatRequestError,
  logChatStepError,
  logChatTokenUsage,
  type ChatStepErrorEventLike,
} from "./stream-reliability";
import { resolveToolApprovalSecret } from "./tool-approval-secret";

const MAX_BODY_MESSAGES = 50;
const MAX_MESSAGE_PARTS = 50;
const MAX_MESSAGE_SERIALIZED_CHARS = 20_000;
const MAX_BODY_SERIALIZED_CHARS = 200_000;
const bodyMessageSchema = z
  .object({
    id: z.string().min(1).max(200),
    role: z.enum(["user", "assistant"]),
    parts: z.array(z.unknown()).max(MAX_MESSAGE_PARTS),
  })
  .refine(
    (message) =>
      JSON.stringify(message.parts).length <= MAX_MESSAGE_SERIALIZED_CHARS,
    { message: "message_too_large" },
  );
const bodySchema = z
  .object({
    workspaceId: z.uuid(),
    lane: z.enum(["gtm", "seo", "geo", "content"]),
    messages: z.array(bodyMessageSchema).max(MAX_BODY_MESSAGES),
  })
  .refine(
    (body) =>
      JSON.stringify(body.messages).length <= MAX_BODY_SERIALIZED_CHARS,
    { message: "messages_too_large" },
  );

export type ChatStreamArgs = {
  workspaceId: string;
  lane: ChatLane;
  system: string;
  messages: UIMessage[];
  tools: ToolSet;
  toolsContext: Record<string, ChatToolContext>;
  toolApproval?: ChatToolApproval;
};
export type ChatStream = (args: ChatStreamArgs) => Promise<Response>;
export type HandleChatRequestDeps = {
  profileStore?: ProfileStore;
  messageStore?: MessageStore;
  approvalStore?: ApprovalStore;
  retrieve?: RetrieveWorkspaceKnowledge;
  routerDeps?: SeoRouterDeps;
  approvalDeps?: SeoApprovalDeps;
  aiCheckDeps?: AiCheckDeps;
  getOnboarding?: typeof getOnboarding;
  stream?: ChatStream;
};

export type DefaultChatStreamDeps = {
  model?: () => ReturnType<typeof neonChatModel>;
  streamText?: typeof streamText;
  onTokenUsage?: (totals: TokenUsageTotals) => void;
  logStepError?: (event: ChatStepErrorEventLike) => void;
};

export function defaultChatStream(
  messageStore: MessageStore,
  deps: DefaultChatStreamDeps = {},
): ChatStream {
  return async ({ workspaceId, lane, system, messages, tools, toolsContext, toolApproval }) => {
    const toolApprovalSecret = resolveToolApprovalSecret();
    const usage = tokenUsage();
    const modelMessages = compactModelMessages(
      await convertToModelMessages(stripSupersededApprovalParts(messages), {
        tools,
      }),
    );
    const streamTextFn = deps.streamText ?? streamText;
    // The broad ToolSet return type erases per-tool context inference, so AI
    // SDK's generic context gate narrows to an empty map. Runtime still
    // validates each tool's context against its contextSchema.
    const result = streamTextFn({
      model: (deps.model ?? neonChatModel)(),
      system,
      messages: modelMessages,
      tools,
      toolsContext,
      toolApproval,
      experimental_toolApprovalSecret: toolApprovalSecret,
      stopWhen: stepCountIs(5),
      ...buildChatStreamReliabilityOptions(deps.logStepError ?? logChatStepError),
      onStepEnd: usage.onStepEnd,
      onEnd: () => {
        deps.onTokenUsage?.(usage.totals);
        logChatTokenUsage(usage.totals);
      },
    } as unknown as Parameters<typeof streamText>[0]);
    return createUIMessageStreamResponse({
      stream: toUIMessageStream({
        stream: result.stream,
        tools,
        originalMessages: messages,
        generateMessageId: () => crypto.randomUUID(),
        onEnd: async ({ responseMessage, outcome }) => {
          if (outcome.status !== "completed") return;
          const parts = Array.isArray(responseMessage.parts)
            ? responseMessage.parts
            : [];
          if (parts.length === 0) return;
          try {
            await messageStore.append(workspaceId, [
              {
                id: responseMessage.id,
                lane,
                role: "assistant",
                parts: parts as unknown[],
              },
            ]);
          } catch {
            // Persistence must not break an already-streamed response.
          }
        },
      }),
    });
  };
}

export async function handleChatRequest(
  req: Request,
  deps: HandleChatRequestDeps = {},
): Promise<Response> {
  const parsed = bodySchema.safeParse(await req.json().catch(() => null));
  if (!parsed.success) {
    return Response.json({ error: "invalid_request" }, { status: 400 });
  }
  const { workspaceId, lane, messages } = parsed.data;
  try {
    const authorization = await authorizeWorkspace(workspaceId, req);
    if (!authorization.ok) {
      return Response.json(
        { error: "forbidden" },
        { status: authorization.status },
      );
    }
    const workspace = authorization.workspaceId;
    const toolContext: ChatToolContext = {
      workspaceId: workspace,
      userId: authorization.userId,
    };
    const profileStore = deps.profileStore ?? getProfileStore();
    const messageStore = deps.messageStore ?? getMessageStore();
    const approvalStore =
      deps.approvalStore ??
      deps.approvalDeps?.approvalStore ??
      getApprovalStore();
    const [profile, onboarding] = await Promise.all([
      profileStore.get(workspace),
      // Holds the off-limits list, so a failed read must stop the chat.
      (deps.getOnboarding ?? getOnboarding)(workspace),
    ]);
    const postedMessages = messages as UIMessage[];
    const storedMessages = await messageStore.list(
      workspace,
      MAX_CHAT_CONTEXT_MESSAGES,
    );
    const uiMessages = mergeChatMessages(storedMessages, postedMessages);
    const lastUserMessage = [...postedMessages]
      .reverse()
      .find((message) => message.role === "user");
    const lastUserStored = lastUserMessage
      ? storedMessages.some((row) => row.id === lastUserMessage.id)
      : true;
    let userMessagePersisted = lastUserStored;
    const persistUserMessageOnce = async () => {
      if (userMessagePersisted || !lastUserMessage) return;
      userMessagePersisted = true;
      await messageStore.append(workspace, [
        {
          id: lastUserMessage.id,
          lane,
          role: "user",
          parts: [...lastUserMessage.parts],
        },
      ]);
    };

    // A denied approval response clears the durable pending row before the
    // stream runs, so it never blocks a later request and never spends.
    const approvalResponses = collectToolApprovalResponses(uiMessages);
    for (const response of approvalResponses) {
      if (response.approved) continue;
      try {
        const row = await approvalStore.findByToolCall(
          workspace,
          response.toolCallId,
        );
        if (row?.status === "pending") {
          await approvalStore.decide(workspace, row.id, "deny");
        }
      } catch {
        // A concurrent decision already cleared the row; execution still fails closed.
      }
    }
    let pending = await approvalStore.findPending(workspace);
    const pendingAnswered =
      pending !== null &&
      approvalResponses.some(
        (response) => response.toolCallId === pending?.toolCallId,
      );
    // A new normal chat turn supersedes an unanswered approval so it cannot
    // become an unreachable pending row that blocks later SEO research.
    if (pending && !pendingAnswered && lastUserMessage && !lastUserStored) {
      try {
        await approvalStore.decide(workspace, pending.id, "deny");
        pending = null;
      } catch {
        // If another request already resolved the row, re-read below.
        pending = await approvalStore.findPending(workspace);
      }
    }
    const messageId = lastUserMessage?.id ?? crypto.randomUUID();
    const approvalDeps = deps.approvalDeps ?? {};
    const tools = await createChatTools({
      lane,
      profileStore,
      approvalStore,
      retrieve: deps.retrieve,
      profileConfirmed: Boolean(onboarding?.answers.confirmed),
      seoDeps: { ...approvalDeps, approvalStore, profileStore },
      aiCheckDeps: deps.aiCheckDeps,
    });
    const toolApproval = createChatToolApproval({
      tools,
      messageId,
      profileStore,
      approvalStore,
      routerDeps: deps.routerDeps,
      aiCheckDeps: deps.aiCheckDeps,
    });
    const toolsContext: Record<string, ChatToolContext> = Object.fromEntries(
      Object.keys(tools).map((name) => [name, toolContext]),
    );
    const system = buildChatSystemPrompt({
      lane,
      profile,
      offLimits: onboarding?.answers.offLimits,
      hasPendingApproval: pending !== null && !pendingAnswered,
      ...(pending ? { pendingApprovalKind: approvalKind(pending.input) } : {}),
    });
    await persistUserMessageOnce();
    const stream = deps.stream ?? defaultChatStream(messageStore);
    return await stream({
      workspaceId: workspace,
      lane,
      system,
      messages: uiMessages,
      tools,
      toolsContext,
      toolApproval,
    });
  } catch (error) {
    logChatRequestError(error);
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}
