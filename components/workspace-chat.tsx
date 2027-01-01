"use client";

import { useChat } from "@ai-sdk/react";
import {
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage,
} from "ai";
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent, type KeyboardEvent } from "react";

import {
  extractUIMessageText,
  fitChatPayload,
  hasOutstandingApprovalResponse,
  planComposerSubmit,
  toolStatusLines,
} from "@/lib/chat/messages";
import type { ChatLane } from "@/lib/chat/message-store";
import { PostCard } from "@/lib/ui/post-registry";
import { BrandMark } from "@/components/brand-logo";
import { GenUiContext } from "@/components/genui/context";
import { Prose } from "@/components/genui/prose";
import { VisualBlock } from "@/components/genui/visual";
import { SuggestedPrompts } from "@/components/suggested-prompts";
import { splitMessage } from "@/lib/genui/segments";
import { collectToolNumbers } from "@/lib/genui/trace";
import { suggestPrompts } from "@/lib/prompts/suggest";
import type { SuggestedPrompt } from "@/lib/prompts/types";

const ROLE_LABELS: Record<UIMessage["role"], string> = {
  user: "You",
  assistant: "Assistant",
  system: "System",
};

/** Shown until the workspace's own suggestions arrive, so the row is never empty. */
const starterPrompts = (lane: ChatLane) =>
  suggestPrompts({
    profile: null,
    answers: {},
    data: { searchConsole: false, aiAnswerChecks: false, threads: false, decisions: false, proof: false, competitors: false },
    lane,
    recentUserTexts: [],
    now: new Date(0),
  });

function CopyButton({ text }: { text: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="mt-1 text-xs text-neutral-500 hover:text-neutral-200"
      onClick={() => {
        void navigator.clipboard?.writeText(text).then(() => setCopied(true), () => undefined);
      }}
    >
      {copied ? "Copied" : "Copy"}
    </button>
  );
}

/** Post cards for the threads a tool read. Anything else in the output is ignored. */
function threadPosts(part: UIMessage["parts"][number] | undefined): unknown[] {
  const { type, state, output } = (part ?? {}) as { type?: unknown; state?: unknown; output?: { threads?: unknown } | null };
  if (type !== "tool-inbox_threads" || state !== "output-available" || !Array.isArray(output?.threads)) return [];
  return output.threads.slice(0, 5).map((thread: { post?: unknown } | null) => thread?.post);
}

/** Prose and visuals in the order they were written, with tool status lines between. */
function AssistantMessage({
  message,
  streaming,
  busy,
  workspaceId,
  onPrompt,
}: {
  message: UIMessage;
  streaming: boolean;
  busy: boolean;
  workspaceId: string;
  onPrompt: (prompt: string) => void;
}) {
  const parts = Array.isArray(message.parts) ? message.parts : [];
  const index = useMemo(() => collectToolNumbers(parts), [parts, streaming]);
  const state = useMemo(
    () => ({ index, streaming, workspaceId, busy, onPrompt }),
    [index, streaming, workspaceId, busy, onPrompt],
  );
  const written: string[] = [];
  const body = parts.map((part, position) => {
    if (part?.type === "text" && typeof part.text === "string") {
      return splitMessage(part.text, streaming).map((segment, i) => {
        if (segment.type === "visual") {
          return <VisualBlock key={`${position}-${i}`} code={segment.code} streaming={streaming} />;
        }
        written.push(segment.text);
        return <Prose key={`${position}-${i}`} text={segment.text} />;
      });
    }
    return [
      ...toolStatusLines([part]).map((line) => (
        <p key={`${position}-${line}`} className="whitespace-pre-line break-words text-xs text-neutral-500">
          {line}
        </p>
      )),
      ...threadPosts(part).map((post, i) => <PostCard key={`${position}-post-${i}`} spec={post} />),
    ];
  });
  return (
    <GenUiContext.Provider value={state}>
      <span className="sr-only">{ROLE_LABELS[message.role] ?? message.role}: </span>
      <div className="flex min-w-0 flex-col gap-3">{body}</div>
      {!streaming && written.length ? <CopyButton text={written.join("\n\n")} /> : null}
    </GenUiContext.Provider>
  );
}

export function WorkspaceChat({
  workspaceId,
  lane,
  initialMessages = [],
  initialPrompts,
  initialInput = "",
}: {
  workspaceId: string;
  lane: ChatLane;
  initialMessages?: UIMessage[];
  initialPrompts?: SuggestedPrompt[];
  /** Text waiting in the composer. The user sends it. */
  initialInput?: string;
}) {
  const inputId = useId();
  const [input, setInput] = useState(initialInput);
  const [prompts, setPrompts] = useState<SuggestedPrompt[]>(() =>
    initialPrompts?.length ? initialPrompts : starterPrompts(lane),
  );
  const textarea = useRef<HTMLTextAreaElement>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const lastSent = useRef("");

  const refreshPrompts = useCallback(async () => {
    try {
      const response = await fetch(`/api/workspace/prompts?workspaceId=${encodeURIComponent(workspaceId)}&lane=${lane}`);
      if (!response.ok) return;
      const next = ((await response.json()) as { prompts?: SuggestedPrompt[] }).prompts;
      if (Array.isArray(next) && next.length) setPrompts(next);
    } catch {
      // Keep the chips already shown.
    }
  }, [workspaceId, lane]);

  const { messages, sendMessage, addToolApprovalResponse, status, error, stop } =
    useChat({
      messages: initialMessages,
      // Stored as the row id, which is a uuid column. The default id is not one.
      generateId: () => crypto.randomUUID(),
      transport: new DefaultChatTransport({
        api: "/api/workspace/chat",
        body: { workspaceId, lane },
        prepareSendMessagesRequest: ({ id, messages: history, body, trigger, messageId }) => ({
          body: { ...body, id, trigger, messageId, messages: fitChatPayload(history) },
        }),
      }),
      sendAutomaticallyWhen: (options) =>
        lastAssistantMessageIsCompleteWithApprovalResponses(options) ||
        hasOutstandingApprovalResponse(options.messages),
      // Put a failed message back so it can be retried.
      onError: () => setInput((current) => current || lastSent.current),
      onFinish: () => void refreshPrompts(),
    });
  const isStreaming = status === "submitted" || status === "streaming";

  useEffect(() => {
    if (!initialPrompts?.length) void refreshPrompts();
  }, [initialPrompts, refreshPrompts]);

  useEffect(() => {
    const onScroll = () => {
      stick.current = window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 120;
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    return () => window.removeEventListener("scroll", onScroll);
  }, []);

  useEffect(() => {
    if (stick.current && messages.length) bottom.current?.scrollIntoView({ block: "end" });
  }, [messages]);

  useEffect(() => {
    const box = textarea.current;
    if (!box) return;
    box.style.height = "auto";
    box.style.height = `${Math.min(box.scrollHeight, 200)}px`;
  }, [input]);

  // Stable for message rows, which would otherwise redraw on every keystroke.
  const send = useRef(sendMessage);
  send.current = sendMessage;
  const sendPrompt = useCallback((text: string) => {
    lastSent.current = text;
    stick.current = true;
    void send.current({ text });
  }, []);

  function submit() {
    const text = input.trim();
    if (!text || isStreaming) return;
    const action = planComposerSubmit(text, messages);
    lastSent.current = text;
    stick.current = true;
    setInput("");
    const request =
      action.type === "approval"
        ? addToolApprovalResponse({
            id: action.id,
            approved: action.approved,
          })
        : sendMessage({ text: action.text });
    void Promise.resolve(request).then(undefined, () => setInput(text));
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    submit();
  }

  function handleKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    submit();
  }

  const composer = (
    <div className="flex w-full min-w-0 flex-col gap-2">
      {status === "submitted" ? (
        <p className="px-1 text-xs text-neutral-500" aria-live="polite">
          Sending…
        </p>
      ) : null}

      {error ? (
        <p role="alert" className="px-1 text-sm text-red-400">
          Message failed to send. Please try again.
        </p>
      ) : null}

      <SuggestedPrompts prompts={prompts} disabled={isStreaming} onSelect={sendPrompt} />

      <form
        onSubmit={handleSubmit}
        className="relative rounded-2xl border border-white/10 bg-[#141518] shadow-[0_18px_60px_rgba(0,0,0,0.35)] transition-colors focus-within:border-white/20"
      >
        <label htmlFor={inputId} className="sr-only">
          Message the {lane.toUpperCase()} workspace
        </label>
        <textarea
          ref={textarea}
          id={inputId}
          maxLength={9_000}
          value={input}
          onChange={(event) => setInput(event.target.value)}
          onKeyDown={handleKeyDown}
          rows={2}
          placeholder="Ask anything..."
          className="max-h-[200px] w-full resize-none rounded-2xl bg-transparent px-4 py-3.5 pr-14 text-[15px] leading-6 text-neutral-100 placeholder:text-neutral-500 focus:outline-none sm:px-5"
        />
        {isStreaming ? (
          <button
            type="button"
            onClick={() => void stop()}
            className="absolute bottom-3 right-3 flex h-9 w-9 items-center justify-center rounded-full bg-white/10 text-neutral-100 hover:bg-white/20 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400"
          >
            <span className="sr-only">Stop</span>
            <span aria-hidden="true" className="h-3 w-3 rounded-sm bg-current" />
          </button>
        ) : (
          <button
            type="submit"
            disabled={input.trim().length === 0}
            className="absolute bottom-3 right-3 flex h-9 w-9 items-center justify-center rounded-full bg-orange-400 text-neutral-950 transition-colors hover:bg-orange-300 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#141518] disabled:bg-white/10 disabled:text-neutral-600"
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
        )}
      </form>
    </div>
  );

  return (
    <section className="flex min-w-0 flex-1 flex-col" aria-label="Workspace chat">
      {messages.length === 0 ? (
        <div className="flex flex-1 flex-col items-center justify-center gap-8 py-8">
          <BrandMark className="h-12 w-12 shadow-[0_0_50px_rgba(251,146,60,0.22)]" />
          <div className="w-full min-w-0 max-w-3xl">{composer}</div>
        </div>
      ) : (
        <div className="mx-auto flex w-full min-w-0 max-w-3xl flex-1 flex-col gap-4">
          <ol className="flex flex-col gap-4" aria-label="Chat messages">
            {messages.map((message, position) => {
              const isUser = message.role === "user";
              return (
                <li
                  key={message.id}
                  className={
                    isUser
                      ? "ml-auto max-w-[85%] rounded-2xl bg-white/10 px-4 py-2.5 text-sm leading-6 text-neutral-100 shadow-sm ring-1 ring-white/10"
                      : "min-w-0 max-w-full text-sm leading-7 text-neutral-300"
                  }
                >
                  {isUser ? (
                    <p className="whitespace-pre-wrap break-words">
                      <span className="sr-only">{ROLE_LABELS.user}: </span>
                      {extractUIMessageText(message)}
                    </p>
                  ) : (
                    <AssistantMessage
                      message={message}
                      streaming={isStreaming && position === messages.length - 1}
                      busy={isStreaming}
                      workspaceId={workspaceId}
                      onPrompt={sendPrompt}
                    />
                  )}
                </li>
              );
            })}
          </ol>
          <div className="sticky bottom-0 mt-auto bg-[#08090b] pt-2">{composer}</div>
          <div ref={bottom} aria-hidden="true" />
        </div>
      )}
    </section>
  );
}
