import type { UIMessage } from "ai";

import type { StoredChatMessage } from "./message-store";

export const MAX_CHAT_CONTEXT_MESSAGES = 50;

/**
 * Joins the text parts of a UIMessage in order. Non-text parts and malformed
 * entries are ignored so the client and server can share one safe extractor.
 */
export function extractUIMessageText(message: UIMessage): string {
  const parts = Array.isArray(message?.parts) ? message.parts : [];
  let text = "";
  for (const part of parts) {
    if (!part || typeof part !== "object") continue;
    const candidate = part as { type?: unknown; text?: unknown };
    if (candidate.type !== "text" || typeof candidate.text !== "string") {
      continue;
    }
    text += candidate.text;
  }
  return text;
}

/** Converts stored rows to text-chat UI messages, dropping stored system roles. */
export function storedMessagesToUIMessages(
  stored: StoredChatMessage[],
): UIMessage[] {
  const out: UIMessage[] = [];
  for (const message of stored) {
    if (message.role !== "user" && message.role !== "assistant") continue;
    out.push({
      id: message.id,
      role: message.role,
      parts: [...message.parts],
    } as UIMessage);
  }
  return out;
}

const isOmitted = (part: unknown) =>
  isToolPart(part) && (part as { output?: { omitted?: unknown } | null }).output?.omitted === true;

/** The browser leaves large tool results out to save space (fitChatPayload). Ours are still whole. */
function restoreOmitted(message: UIMessage, stored: UIMessage | undefined): UIMessage {
  if (!stored || !message.parts.some(isOmitted)) return message;
  const held = new Map(stored.parts.filter(isToolPart).map((part) => [(part as ToolPartLike).toolCallId, part]));
  return {
    ...message,
    parts: message.parts.map((part) => (isOmitted(part) ? held.get((part as ToolPartLike).toolCallId) ?? part : part)),
  } as UIMessage;
}

/**
 * Merges server history with the client's posted messages by id. Later
 * versions win, order stays stable, and only the most recent context is sent.
 */
export function mergeChatMessages(
  stored: StoredChatMessage[],
  posted: UIMessage[],
): UIMessage[] {
  const byId = new Map<string, UIMessage>();
  const order: string[] = [];
  const add = (message: UIMessage) => {
    if (!byId.has(message.id)) order.push(message.id);
    byId.set(message.id, message);
  };
  for (const message of storedMessagesToUIMessages(stored)) add(message);
  for (const message of posted) add(restoreOmitted(message, byId.get(message.id)));
  return order
    .map((id) => byId.get(id))
    .filter((message): message is UIMessage => message !== undefined)
    .slice(-MAX_CHAT_CONTEXT_MESSAGES);
}

export function parseApprovalCommand(text: string): "approve" | "deny" | null {
  if (typeof text !== "string") return null;
  const match = /^(approve|deny)\s*[.!?,;:]*$/.exec(text.trim().toLowerCase());
  if (!match) return null;
  return match[1] === "approve" ? "approve" : "deny";
}

export type PendingApprovalRequest = {
  id: string;
  toolCallId: string;
  requestReason?: string;
};

type ToolPartLike = {
  type?: unknown;
  toolName?: unknown;
  toolCallId?: unknown;
  state?: unknown;
  approval?: unknown;
};

function isToolPart(part: unknown): part is ToolPartLike {
  if (!part || typeof part !== "object") return false;
  const candidate = part as ToolPartLike;
  return (
    typeof candidate.type === "string" &&
    (candidate.type === "dynamic-tool" || candidate.type.startsWith("tool-"))
  );
}

/**
 * A later normal user message supersedes any approval request or response
 * before it, matching server-side pending-row supersession and the AI SDK's
 * "collect approvals from the last message only" rule.
 */
function lastUserMessageIndex(messages: UIMessage[]): number {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    if (messages[index]?.role === "user") return index;
  }
  return -1;
}

/**
 * Finds the newest manual, unanswered approval request after the latest user
 * message, so a superseded request cannot offer an unexecutable action.
 */
export function findPendingApprovalRequest(
  messages: UIMessage[],
): PendingApprovalRequest | null {
  const list = Array.isArray(messages) ? messages : [];
  const lastUserIndex = lastUserMessageIndex(list);
  for (let index = list.length - 1; index > lastUserIndex; index -= 1) {
    const message = list[index];
    if (message?.role !== "assistant" || !Array.isArray(message.parts)) continue;
    for (let partIndex = message.parts.length - 1; partIndex >= 0; partIndex -= 1) {
      const part = message.parts[partIndex];
      if (!isToolPart(part)) continue;
      if (part.state !== "approval-requested") continue;
      if (typeof part.toolCallId !== "string") continue;
      const approval = part.approval as
        | { id?: unknown; approved?: unknown; isAutomatic?: unknown; requestReason?: unknown }
        | undefined;
      if (!approval || typeof approval !== "object") continue;
      if (typeof approval.id !== "string" || approval.id.length === 0) continue;
      if (approval.approved != null || approval.isAutomatic === true) continue;
      return {
        id: approval.id,
        toolCallId: part.toolCallId,
        ...(typeof approval.requestReason === "string" &&
        approval.requestReason.trim().length > 0
          ? { requestReason: approval.requestReason }
          : {}),
      };
    }
  }
  return null;
}

/**
 * True while an approval response has no tool result yet. Used as the
 * auto-send predicate when the answered approval part lives in an older
 * assistant message than the latest message. Responses before a later user
 * message are superseded and must not trigger an auto-send loop.
 */
export function hasOutstandingApprovalResponse(
  messages: UIMessage[],
): boolean {
  const list = Array.isArray(messages) ? messages : [];
  const responded = new Set<string>();
  const completed = new Set<string>();
  for (
    let index = lastUserMessageIndex(list) + 1;
    index < list.length;
    index += 1
  ) {
    const message = list[index];
    if (message?.role !== "assistant" || !Array.isArray(message.parts)) continue;
    for (const part of message.parts) {
      if (!isToolPart(part)) continue;
      if (typeof part.toolCallId !== "string") continue;
      if (part.state === "approval-responded") {
        responded.add(part.toolCallId);
      } else if (
        part.state === "output-available" ||
        part.state === "output-error" ||
        part.state === "output-denied"
      ) {
        completed.add(part.toolCallId);
      }
    }
  }
  for (const toolCallId of responded) {
    if (!completed.has(toolCallId)) return true;
  }
  return false;
}

/**
 * Removes unresolved approval tool parts that precede a later user message
 * before converting to model messages. The AI SDK only executes approvals from
 * the last message, so leaving superseded approval exchanges in history would
 * send a dangling tool call/approval response to the model provider.
 */
export function stripSupersededApprovalParts(
  messages: UIMessage[],
): UIMessage[] {
  const list = Array.isArray(messages) ? messages : [];
  const lastUserIndex = lastUserMessageIndex(list);
  if (lastUserIndex <= 0) return list;
  let changed = false;
  const normalized = list.map((message, index) => {
    if (
      index >= lastUserIndex ||
      message?.role !== "assistant" ||
      !Array.isArray(message.parts)
    ) {
      return message;
    }
    const parts = message.parts.filter((part) => {
      if (!isToolPart(part)) return true;
      return (
        part.state !== "approval-requested" && part.state !== "approval-responded"
      );
    });
    if (parts.length === message.parts.length) return message;
    changed = true;
    return { ...message, parts } as UIMessage;
  });
  return changed ? normalized : list;
}

export type ComposerAction =
  | { type: "approval"; id: string; approved: boolean }
  | { type: "message"; text: string };

export function planComposerSubmit(
  text: string,
  messages: UIMessage[],
): ComposerAction {
  const trimmed = text.trim();
  const pending = findPendingApprovalRequest(messages);
  const command = pending ? parseApprovalCommand(trimmed) : null;
  if (pending && command) {
    return { type: "approval", id: pending.id, approved: command === "approve" };
  }
  return { type: "message", text: trimmed };
}

export type ToolApprovalResponseDecision = {
  toolCallId: string;
  approved: boolean;
};

/**
 * Latest approval response per tool call id from UI message history. Responses
 * before a later user message are superseded and ignored.
 */
export function collectToolApprovalResponses(
  messages: UIMessage[],
): ToolApprovalResponseDecision[] {
  const list = Array.isArray(messages) ? messages : [];
  const byToolCall = new Map<string, boolean>();
  for (
    let index = lastUserMessageIndex(list) + 1;
    index < list.length;
    index += 1
  ) {
    const message = list[index];
    if (message?.role !== "assistant" || !Array.isArray(message.parts)) continue;
    for (const part of message.parts) {
      if (!isToolPart(part)) continue;
      if (part.state !== "approval-responded") continue;
      if (typeof part.toolCallId !== "string") continue;
      const approval = part.approval as { approved?: unknown } | undefined;
      if (!approval || typeof approval.approved !== "boolean") continue;
      byToolCall.set(part.toolCallId, approval.approved);
    }
  }
  return [...byToolCall.entries()].map(([toolCallId, approved]) => ({
    toolCallId,
    approved,
  }));
}

const TOOL_STATE_LABELS: Record<string, string> = {
  "input-streaming": "preparing",
  "input-available": "running",
  "approval-requested": "pending approval",
  "approval-responded": "approval answered",
  "output-available": "done",
  "output-error": "failed",
  "output-denied": "denied",
};

const TOOL_TITLES: Record<string, string> = {
  ai_answer_check: "AI answer check",
  business_question: "Reading your data",
  expert_guidance: "Checking expert guidance",
  inbox_threads: "Reading your threads",
};

/** Limits the chat route enforces on a posted body (lib/chat/service.ts). */
const MAX_POSTED_MESSAGES = 50;
const MAX_POSTED_MESSAGE_CHARS = 19_000;
const MAX_POSTED_CHARS = 180_000;

/**
 * Trims what the browser posts so a long chat with tool results is still
 * accepted: oversized tool outputs are replaced, then the oldest messages are
 * left out. The server still has its stored history.
 */
export function fitChatPayload(messages: UIMessage[]): UIMessage[] {
  const fitted = messages.slice(-MAX_POSTED_MESSAGES).map((message) => {
    if (JSON.stringify(message.parts).length <= MAX_POSTED_MESSAGE_CHARS) return message;
    return {
      ...message,
      parts: message.parts.map((part) =>
        isToolPart(part) && part.state === "output-available" ? { ...part, output: { omitted: true } } : part),
    } as UIMessage;
  });
  let size = JSON.stringify(fitted).length;
  while (fitted.length > 1 && size > MAX_POSTED_CHARS) {
    size -= JSON.stringify(fitted.shift()).length;
  }
  return fitted;
}

/** Renders tool and approval parts as plain-text status lines for the chat UI. */
export function toolStatusLines(parts: UIMessage["parts"]): string[] {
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
    const approval = (
      candidate as { approval?: { requestReason?: unknown } }
    ).approval;
    const reason =
      approval && typeof approval.requestReason === "string"
        ? approval.requestReason.trim()
        : "";
    lines.push(`${TOOL_TITLES[name] ?? `Tool ${name}`}: ${status}${reason ? ` — ${reason}` : ""}`);
  }
  return lines;
}
