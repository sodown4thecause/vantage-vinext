import { applyImmutable } from "@earendil-works/chord/delta";

/**
 * Client-side session-view helper (Slice 7): applies the chord delta ops
 * streamed by `FeatureAgent.fetch` (`/session/watch`) to the client's copy
 * of the ConversationView. Pure JS — runs in browsers, node tests and MCP
 * transports alike. The view type is structural here so this module stays
 * importable without the Workers-only Pi stack.
 */

export type SessionStreamMessage =
  | { type: "value"; value: unknown }
  | { type: "ops"; ops: readonly unknown[] }
  | { type: "failed"; error: string };

/** Apply one batch of chord ops immutably; returns a new view. */
export function applySessionOps<T>(view: T | undefined, ops: Parameters<typeof applyImmutable>[1]): T {
  return applyImmutable<T>(view, ops);
}

/** Fold a streamed message into the current view (value replaces, ops patch, failed keeps). */
export function reduceSessionMessage<T>(view: T | undefined, message: SessionStreamMessage): T {
  if (message.type === "value") return message.value as T;
  if (message.type === "failed") return view as T;
  return applyImmutable<T>(view, message.ops as Parameters<typeof applyImmutable>[1]);
}
