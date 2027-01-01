import type { Choice } from "@/app/workspace/thread-queue";
import { statusOfAction, type Decision, type InboxItem, type InboxPage, type InboxStatus } from "@/lib/inbox/items";

/** The inbox's browser logic, kept pure so it can be tested without a DOM. */

export type InboxList = InboxPage;

const shownIn = (tab: InboxStatus, action: string | null) => tab === "all" || statusOfAction(action) === tab;

/** Set one item's decision. It stays on screen; only its chip count follows the tab. */
export function setDecision(list: InboxList, tab: InboxStatus, threadId: string, decision: Decision): InboxList {
  const current = list.items.find((item) => item.threadId === threadId);
  if (!current) return list;
  const delta = Number(shownIn(tab, decision.action)) - Number(shownIn(tab, current.action));
  return {
    ...list,
    items: list.items.map((item) => (item === current ? { ...item, ...decision } : item)),
    counts: { ...list.counts, [current.platform]: Math.max(0, list.counts[current.platform] + delta) },
  };
}

/** A choice that was saved, kept to correct a page that was read before it. */
export type SavedChoice = { threadId: string; decision: Decision };

/** Puts choices saved after a page was requested back onto that page. */
export const withSaved = (list: InboxList, tab: InboxStatus, saved: SavedChoice[]): InboxList =>
  saved.reduce((page, { threadId, decision }) => setDecision(page, tab, threadId, decision), list);

/** Show the choice at once, post it to the existing decision API, and undo it if that fails. */
export async function saveChoice({ workspaceId, tab, item, choice, fetchImpl = fetch, update, onSaved }: {
  workspaceId: string;
  tab: InboxStatus;
  item: InboxItem;
  choice: Choice;
  fetchImpl?: typeof fetch;
  update: (change: (list: InboxList) => InboxList) => void;
  onSaved?: (saved: SavedChoice) => void;
}): Promise<boolean> {
  const before: Decision = { action: item.action, skipReason: item.skipReason, replyText: item.replyText };
  // Mirrors what saveDecision stores (lib/threads/decisions.ts).
  const after: Decision = {
    action: choice.action,
    skipReason: choice.action === "skip" ? choice.skipReason : null,
    replyText: choice.action === "edit" ? choice.replyText.trim() : item.replyText,
  };
  const apply = (decision: Decision) => update((list) => setDecision(list, tab, item.threadId, decision));
  apply(after);
  try {
    const res = await fetchImpl("/api/workspace/threads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ workspaceId, threadId: item.threadId, runId: item.runId, ...choice }),
    });
    if (!res.ok) throw new Error(String(res.status));
    onSaved?.({ threadId: item.threadId, decision: after });
    // A list reload that raced this save may hold the old value.
    apply(after);
    return true;
  } catch {
    apply(before);
    return false;
  }
}

export type KeyCommand = "next" | "previous" | "open" | "back";
const KEYS: Record<string, KeyCommand> = { j: "next", k: "previous", Enter: "open", u: "back" };

export function keyAction(event: {
  key: string; ctrlKey?: boolean; metaKey?: boolean; altKey?: boolean;
  /** Focus is in a text field or select. */
  typing?: boolean;
  /** Focus is on a link or button, which owns Enter. */
  onControl?: boolean;
}): KeyCommand | null {
  if (event.typing || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === "Enter" && event.onControl) return null;
  return KEYS[event.key] ?? null;
}

export function stepSelection(ids: string[], selected: string | null, delta: 1 | -1): string | null {
  const at = selected === null ? -1 : ids.indexOf(selected);
  return ids[Math.min(ids.length - 1, Math.max(0, at + delta))] ?? null;
}
