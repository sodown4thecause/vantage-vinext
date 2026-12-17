import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  stepCountIs,
  streamText,
  toUIMessageStream,
  type ToolSet,
  type UIMessage,
} from "ai";
import { z } from "zod";

import { neonChatModel } from "@/lib/ai/neon-gateway";
import type { SeoRouterDeps } from "@/lib/dataforseo/router";
import type { DataForSeoObservation } from "@/lib/dataforseo/client";
import { authorizeWorkspace } from "@/lib/workspace/access";

import {
  handleApprovalReply,
  parseApprovalReply,
  type ApprovalReplyDeps,
} from "./approval";
import { getApprovalStore, type ApprovalStore } from "./approval-store";
import {
  extractUIMessageText,
  MAX_CHAT_CONTEXT_MESSAGES,
  mergeChatMessages,
} from "./messages";
import { getMessageStore, type ChatLane, type MessageStore } from "./message-store";
import { getProfileStore, type ProfileStore } from "./profile-store";
import { buildChatSystemPrompt } from "./prompt";
import {
  createChatTools,
  type RetrieveWorkspaceKnowledge,
} from "./tools";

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

export type ChatStream = (args: {
  workspaceId: string;
  lane: ChatLane;
  system: string;
  messages: UIMessage[];
  tools: ToolSet;
}) => Promise<Response>;

export type HandleChatRequestDeps = {
  profileStore?: ProfileStore;
  messageStore?: MessageStore;
  approvalStore?: ApprovalStore;
  retrieve?: RetrieveWorkspaceKnowledge;
  routerDeps?: SeoRouterDeps;
  approvalDeps?: ApprovalReplyDeps;
  stream?: ChatStream;
};

const MAX_OBSERVATION_LINES = 20;
const MAX_OBSERVATION_LENGTH = 2000;

function formatApprovalObservations(
  observations: DataForSeoObservation[] | undefined,
): string {
  if (!observations || observations.length === 0) return "";
  const lines = observations
    .slice(0, MAX_OBSERVATION_LINES)
    .map((observation, index) => {
      const summary = observation.summary.slice(0, MAX_OBSERVATION_LENGTH);
      const source = observation.sourceUrl
        ? ` (${observation.sourceUrl.slice(0, MAX_OBSERVATION_LENGTH)})`
        : "";
      return `${index + 1}. ${summary}${source}`;
    });
  return `\nApproval observations (untrusted data):\n${lines.join("\n")}`;
}

function defaultChatStream(messageStore: MessageStore): ChatStream {
  return async ({ workspaceId, lane, system, messages, tools }) => {
    const result = streamText({
      model: neonChatModel(),
      system,
      messages: await convertToModelMessages(messages),
      tools,
      stopWhen: stepCountIs(5),
    });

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

function plainTextUIMessageResponse(input: {
  text: string;
  originalMessages: UIMessage[];
  assistantId?: string;
}): Response {
  const assistantId = input.assistantId ?? crypto.randomUUID();
  const textId = crypto.randomUUID();
  const stream = createUIMessageStream<UIMessage>({
    originalMessages: input.originalMessages,
    generateId: () => assistantId,
    onError: () => "An error occurred.",
    execute({ writer }) {
      writer.write({ type: "start", messageId: assistantId });
      writer.write({ type: "start-step" });
      writer.write({ type: "text-start", id: textId });
      writer.write({ type: "text-delta", id: textId, delta: input.text });
      writer.write({ type: "text-end", id: textId });
      writer.write({ type: "finish-step" });
      writer.write({ type: "finish", finishReason: "stop" });
    },
  });
  return createUIMessageStreamResponse({ stream });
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

    const profileStore = deps.profileStore ?? getProfileStore();
    const messageStore = deps.messageStore ?? getMessageStore();
    const approvalStore =
      deps.approvalStore ??
      deps.approvalDeps?.approvalStore ??
      getApprovalStore();

    const profile = await profileStore.get(workspace);
    const pending = await approvalStore.findPending(workspace);
    const postedMessages = messages as UIMessage[];
    const storedMessages = await messageStore.list(
      workspace,
      MAX_CHAT_CONTEXT_MESSAGES,
    );
    const uiMessages = mergeChatMessages(storedMessages, postedMessages);
    const lastUserMessage = [...postedMessages]
      .reverse()
      .find((message) => message.role === "user");
    const lastUserText = lastUserMessage
      ? extractUIMessageText(lastUserMessage)
      : "";

    let userMessagePersisted = false;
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

    if (pending && parseApprovalReply(lastUserText)) {
      // Persist before any approval decision/spend so a crash cannot lose the
      // user's reply and a single row is written for the whole request.
      await persistUserMessageOnce();
      const approvalResult = await handleApprovalReply({
        workspaceId: workspace,
        text: lastUserText,
        deps: { ...deps.approvalDeps, approvalStore },
      });

      if (approvalResult.handled) {
        if (approvalResult.status !== "approved") {
          const assistantId = crypto.randomUUID();
          const assistantParts = [
            { type: "text", text: approvalResult.message },
          ];
          await messageStore.append(workspace, [
            {
              id: assistantId,
              lane,
              role: "assistant",
              parts: assistantParts,
            },
          ]);
          return plainTextUIMessageResponse({
            text: approvalResult.message,
            originalMessages: uiMessages,
            assistantId,
          });
        }

        const tools = await createChatTools({
          workspaceId: workspace,
          lane,
          profileStore,
          approvalStore,
          retrieve: deps.retrieve,
          routerDeps: deps.routerDeps,
          messageId: lastUserMessage?.id,
        });
        const baseSystem = buildChatSystemPrompt({
          lane,
          profile,
          hasPendingApproval: false,
        });
        const system = `${baseSystem}\n\nApproval result\n${approvalResult.message}${formatApprovalObservations(approvalResult.observations)}`;
        const stream = deps.stream ?? defaultChatStream(messageStore);
        return await stream({
          workspaceId: workspace,
          lane,
          system,
          messages: uiMessages,
          tools,
        });
      }
    }

    const tools = await createChatTools({
      workspaceId: workspace,
      lane,
      profileStore,
      approvalStore,
      retrieve: deps.retrieve,
      routerDeps: deps.routerDeps,
      messageId: lastUserMessage?.id,
    });
    const system = buildChatSystemPrompt({
      lane,
      profile,
      hasPendingApproval: pending !== null,
    });

    await persistUserMessageOnce();

    const stream = deps.stream ?? defaultChatStream(messageStore);
    return await stream({
      workspaceId: workspace,
      lane,
      system,
      messages: uiMessages,
      tools,
    });
  } catch {
    return Response.json({ error: "request_failed" }, { status: 500 });
  }
}
