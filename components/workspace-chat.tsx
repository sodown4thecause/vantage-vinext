"use client";

import { useChat } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage,
} from "ai";
import { useId, useState, type FormEvent } from "react";

import {
  extractUIMessageText,
  hasOutstandingApprovalResponse,
  planComposerSubmit,
  toolStatusLines,
} from "@/lib/chat/messages";
import type { ChatLane } from "@/lib/chat/message-store";
import { WorkspaceMark } from "@/components/workspace-mark";

const ROLE_LABELS: Record<UIMessage["role"], string> = {
  user: "You",
  assistant: "Assistant",
  system: "System",
};

export function WorkspaceChat({
  workspaceId,
  lane,
  initialMessages = [],
}: {
  workspaceId: string;
  lane: ChatLane;
  initialMessages?: UIMessage[];
}) {
  const inputId = useId();
  const [input, setInput] = useState("");
  const { messages, sendMessage, addToolApprovalResponse, status, error } =
    useChat({
      messages: initialMessages,
      transport: new DefaultChatTransport({
        api: "/api/workspace/chat",
        body: { workspaceId, lane },
      }),
      sendAutomaticallyWhen: (options) =>
        lastAssistantMessageIsCompleteWithApprovalResponses(options) ||
        hasOutstandingApprovalResponse(options.messages),
    });
  const isStreaming = status === "submitted" || status === "streaming";

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input.trim();
    if (!text || isStreaming) return;
    const action = planComposerSubmit(text, messages);
    // Keep the draft until the send settles so a failed send can be retried.
    const request =
      action.type === "approval"
        ? addToolApprovalResponse({
            id: action.id,
            approved: action.approved,
          })
        : sendMessage({ text: action.text });
    void Promise.resolve(request).then(
      () => setInput(""),
      () => undefined,
    );
  }

  const composer = (
    <div className="flex w-full flex-col gap-2">
      {status === "submitted" ? (
        <p className="px-1 text-xs text-neutral-500" aria-live="polite">
          Sending…
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="px-1 text-sm text-red-600">
          Message failed to send. Please try again.
        </p>
      ) : null}

      <form
        onSubmit={handleSubmit}
        className="relative rounded-2xl border border-neutral-200 bg-white shadow-[0_2px_16px_rgba(0,0,0,0.05)] transition-colors focus-within:border-neutral-300"
      >
        <label htmlFor={inputId} className="sr-only">
          Message the {lane.toUpperCase()} workspace
        </label>
        <textarea
          id={inputId}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          rows={3}
          disabled={isStreaming}
          placeholder="Ask anything..."
          className="min-h-[96px] w-full resize-none rounded-2xl bg-transparent px-4 py-3.5 pr-14 text-[15px] leading-6 text-neutral-950 placeholder:text-neutral-400 focus:outline-none disabled:text-neutral-400 sm:px-5"
        />
        <button
          type="submit"
          disabled={isStreaming || input.trim().length === 0}
          className="absolute bottom-3 right-3 flex h-9 w-9 items-center justify-center rounded-full bg-neutral-900 text-white transition-colors hover:bg-neutral-800 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900 focus-visible:ring-offset-2 disabled:bg-neutral-200 disabled:text-neutral-400"
        >
          <span className="sr-only">Send</span>
          <svg
            viewBox="0 0 16 16"
            fill="none"
            aria-hidden="true"
            className="h-4 w-4"
          >
            <path
              d="M8 13V3M8 3 4 7M8 3l4 4"
              stroke="currentColor"
              strokeWidth="1.5"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </form>
    </div>
  );

  return (
    <section className="flex flex-1 flex-col" aria-label="Workspace chat">
      {messages.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-8 py-8">
          <WorkspaceMark className="h-12 w-12 text-neutral-950" />
          <div className="w-full max-w-2xl">{composer}</div>
        </div>
      ) : (
        <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4">
          <ol className="flex flex-col gap-4" aria-label="Chat messages">
            {messages.map((message) => {
              const text = extractUIMessageText(message);
              const statuses = toolStatusLines(message.parts);
              const isUser = message.role === "user";
              return (
                <li
                  key={message.id}
                  className={
                    isUser
                      ? "ml-auto max-w-[85%] rounded-2xl bg-white px-4 py-2.5 text-sm leading-6 text-neutral-950 shadow-sm ring-1 ring-neutral-200/70"
                      : "max-w-full text-sm leading-7 text-neutral-800"
                  }
                >
                  {text ? (
                    <p className="whitespace-pre-wrap">
                      <span className="sr-only">
                        {ROLE_LABELS[message.role] ?? message.role}:{" "}
                      </span>
                      {text}
                    </p>
                  ) : null}
                  {statuses.map((line, index) => (
                    <p
                      key={`${message.id}-tool-${index}-${line}`}
                      className="mt-1 text-xs text-neutral-500"
                    >
                      {line}
                    </p>
                  ))}
                </li>
              );
            })}
          </ol>
          <div className="sticky bottom-0 mt-auto bg-[#f7f7f8] pt-2">{composer}</div>
        </div>
      )}
    </section>
  );
}
