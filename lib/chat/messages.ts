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
  for (const message of posted) add(message);
  return order
    .map((id) => byId.get(id))
    .filter((message): message is UIMessage => message !== undefined)
    .slice(-MAX_CHAT_CONTEXT_MESSAGES);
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
    lines.push(`Tool ${name}: ${status}`);
  }
  return lines;
}
