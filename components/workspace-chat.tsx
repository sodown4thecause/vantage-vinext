"use client";

import { useChat } from "@ai-sdk/react";
import { DefaultChatTransport, type UIMessage } from "ai";
import { useId, useState, type FormEvent } from "react";

import { extractUIMessageText } from "@/lib/chat/messages";
import type { ChatLane } from "@/lib/chat/message-store";

const ROLE_LABELS: Record<UIMessage["role"], string> = {
  user: "You",
  assistant: "Assistant",
  system: "System",
};

const TOOL_STATE_LABELS: Record<string, string> = {
  "input-streaming": "preparing",
  "input-available": "running",
  "approval-requested": "pending approval",
  "approval-responded": "approval answered",
  "output-available": "done",
  "output-error": "failed",
  "output-denied": "denied",
};

function toolStatusLines(parts: UIMessage["parts"]): string[] {
  const lines: string[] = [];
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const candidate = part as {
      type?: unknown;
      toolName?: unknown;
      state?: unknown;
      output?: unknown;
    };
    if (typeof candidate.type !== "string") continue;
    let name: string | null = null;
    if (candidate.type === "dynamic-tool") {
      name = typeof candidate.toolName === "string" ? candidate.toolName : "tool";
    } else if (candidate.type.startsWith("tool-")) {
      name = candidate.type.slice("tool-".length);
    }
    if (!name) continue;
    const outputStatus =
      candidate.output && typeof candidate.output === "object"
        ? (candidate.output as { status?: unknown }).status
        : undefined;
    const state = typeof candidate.state === "string" ? candidate.state : "";
    const status =
      outputStatus === "pending_approval"
        ? "pending approval"
        : (TOOL_STATE_LABELS[state] ?? (state || "pending"));
    lines.push(`Tool ${name}: ${status}`);
  }
  return lines;
}

export function WorkspaceChat({
  workspaceId,
  lane,
}: {
  workspaceId: string;
  lane: ChatLane;
}) {
  const inputId = useId();
  const [input, setInput] = useState("");
  const { messages, sendMessage, status, error } = useChat({
    transport: new DefaultChatTransport({
      api: "/api/workspace/chat",
      body: { workspaceId, lane },
    }),
  });
  const isStreaming = status === "submitted" || status === "streaming";

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const text = input.trim();
    if (!text || isStreaming) return;
    setInput("");
    void sendMessage({ text });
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
                  <p key={index} className="mt-1 text-xs text-slate-600">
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
