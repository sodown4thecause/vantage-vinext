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
 * Finds the newest manual, unanswered approval request anywhere in the
 * conversation so an intervening normal chat cannot orphan a pending row.
 */
export function findPendingApprovalRequest(
  messages: UIMessage[],
): PendingApprovalRequest | null {
  const list = Array.isArray(messages) ? messages : [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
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
 * assistant message than the latest message.
 */
export function hasOutstandingApprovalResponse(
  messages: UIMessage[],
): boolean {
  const responded = new Set<string>();
  const completed = new Set<string>();
  for (const message of Array.isArray(messages) ? messages : []) {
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

/** Latest approval response per tool call id from UI message history. */
export function collectToolApprovalResponses(
  messages: UIMessage[],
): ToolApprovalResponseDecision[] {
  const byToolCall = new Map<string, boolean>();
  for (const message of Array.isArray(messages) ? messages : []) {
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
    lines.push(`Tool ${name}: ${status}${reason ? ` — ${reason}` : ""}`);
  }
  return lines;
}
