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

  return (
    <section className="flex flex-col gap-4" aria-label="Workspace chat">
      {messages.length === 0 ? (
        <p className="text-sm text-slate-600">
          Ask about this workspace to get started.
        </p>
      ) : (
        <ol className="flex flex-col gap-3" aria-label="Chat messages">
          {messages.map((message) => {
            const text = extractUIMessageText(message);
            const statuses = toolStatusLines(message.parts);
            return (
              <li
                key={message.id}
                className={[
                  "rounded-lg border p-4 text-sm",
                  message.role === "user"
                    ? "border-slate-300 bg-white"
                    : "border-slate-200 bg-slate-100",
                ].join(" ")}
              >
                <p className="mb-1 text-xs font-medium uppercase tracking-wide text-slate-500">
                  {ROLE_LABELS[message.role] ?? message.role}
                </p>
                {text ? (
                  <p className="whitespace-pre-wrap text-slate-900">{text}</p>
                ) : null}
                {statuses.map((line, index) => (
                  <p
                    key={`${message.id}-tool-${index}-${line}`}
                    className="mt-1 text-xs text-slate-600"
                  >
                    {line}
                  </p>
                ))}
              </li>
            );
          })}
        </ol>
      )}

      {status === "submitted" ? (
        <p className="text-xs text-slate-500" aria-live="polite">
          Sending…
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="text-sm text-red-700">
          Message failed to send. Please try again.
        </p>
      ) : null}

      <form onSubmit={handleSubmit} className="flex flex-col gap-2">
        <label htmlFor={inputId} className="text-sm font-medium text-slate-700">
          Message
        </label>
        <textarea
          id={inputId}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          rows={3}
          disabled={isStreaming}
          placeholder={`Ask the ${lane.toUpperCase()} workspace`}
          className="w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 disabled:bg-slate-100"
        />
        <div className="flex justify-end">
          <button
            type="submit"
            disabled={isStreaming || input.trim().length === 0}
            className="rounded-md bg-slate-900 px-4 py-2 text-sm font-medium text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-900 focus-visible:ring-offset-2 disabled:bg-slate-400"
          >
            Send
          </button>
        </div>
      </form>
    </section>
  );
}
