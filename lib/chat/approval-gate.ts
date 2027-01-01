/** The durable approval rules every paid chat tool shares. */
import {
  approvalKind,
  type ApprovalStore,
  type ChatApproval,
  type ChatApprovalInput,
  type ChatApprovalKind,
} from "./approval-store";

const LABELS: Record<ChatApprovalKind, string> = { seo: "SEO research", ai_check: "AI answer check" };

export const notPendingMessage = (kind: ChatApprovalKind) => `This ${LABELS[kind]} approval is no longer pending.`;

type Row<K extends ChatApprovalKind> = ChatApproval<Extract<ChatApprovalInput, { kind?: K }>>;

/**
 * Before planning. Null means a new row may be created; otherwise the call
 * either reuses its own pending row or is refused.
 */
export async function reuseApproval<K extends ChatApprovalKind>(
  store: ApprovalStore,
  input: { kind: K; workspaceId: string; toolCallId: string; approvalReplay?: boolean },
): Promise<{ status: "reuse"; approval: Row<K> } | { status: "denied"; reason: string } | null> {
  const { kind, workspaceId } = input;
  const noMatch = `No pending ${LABELS[kind]} approval matches this request in this workspace.`;
  // Revalidation replays the same tool call id; reuse the stored row.
  const existing = await store.findByToolCall(workspaceId, input.toolCallId);
  if (existing) {
    if (approvalKind(existing.input) !== kind) return { status: "denied", reason: noMatch };
    if (existing.status !== "pending") return { status: "denied", reason: notPendingMessage(kind) };
    return { status: "reuse", approval: existing as Row<K> };
  }
  if (input.approvalReplay) return { status: "denied", reason: noMatch };
  const pending = await store.findPending(workspaceId);
  if (!pending) return null;
  const waiting = LABELS[approvalKind(pending.input)] ?? "paid request";
  return { status: "denied", reason: `An ${waiting} approval is already pending. Reply approve or deny to the pending request.` };
}

/** At execution. Only one request can move this kind's row out of pending. */
export async function claimApproval<K extends ChatApprovalKind>(
  store: ApprovalStore,
  input: { kind: K; workspaceId: string; toolCallId: string },
): Promise<{ approval: Row<K> } | { rejected: string }> {
  const { kind, workspaceId } = input;
  let row: ChatApproval | null;
  try {
    row = await store.findByToolCall(workspaceId, input.toolCallId);
  } catch {
    return { rejected: `Could not load the ${LABELS[kind]} approval.` };
  }
  if (!row || approvalKind(row.input) !== kind) {
    return { rejected: `No ${LABELS[kind]} approval matches this request.` };
  }
  if (row.status !== "pending") return { rejected: notPendingMessage(kind) };
  try {
    return { approval: (await store.decide(workspaceId, row.id, "approve")) as Row<K> };
  } catch {
    return { rejected: notPendingMessage(kind) };
  }
}
