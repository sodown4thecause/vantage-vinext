import type { UIMessage } from "ai";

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
