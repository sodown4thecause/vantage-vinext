import { and, desc, eq } from "drizzle-orm";

import type { AiCheckQuestion } from "@/lib/ai-checks/answers";
import type {
  AiEngine,
  SeoResearchPlan,
  SeoResearchRequest,
} from "@/lib/dataforseo/types";
import { getDb, hasDatabaseUrl } from "@/lib/db/client";
import { workspaceChatApprovals } from "@/lib/db/schema";
import { memoryBackend } from "@/lib/workspace/access";

export type ChatApprovalStatus =
  | "pending"
  | "approved"
  | "denied"
  | "executed"
  | "failed";
export type ChatApprovalDecision = "approve" | "deny";

/** Rows with no `kind` predate the union and are SEO research. */
export type SeoApprovalInput = {
  kind?: "seo";
  request: SeoResearchRequest;
  plan: SeoResearchPlan;
};
export type AiCheckApprovalInput = {
  kind: "ai_check";
  engines: AiEngine[];
  questions: AiCheckQuestion[];
  product: string;
  ownDomain: string | null;
  country: string | null;
};
export type ChatApprovalInput = SeoApprovalInput | AiCheckApprovalInput;
export type ChatApprovalKind = "seo" | "ai_check";

export const approvalKind = (input: ChatApprovalInput): ChatApprovalKind =>
  input.kind ?? "seo";

export type ChatApproval<I extends ChatApprovalInput = ChatApprovalInput> = {
  id: string;
  workspaceId: string;
  messageId: string;
  toolCallId: string;
  input: I;
  estimateUsd: number;
  status: ChatApprovalStatus;
  createdAt: string;
  decidedAt?: string;
  result?: unknown;
};

export type ChatApprovalCreateInput = {
  messageId: string;
  toolCallId: string;
  input: ChatApprovalInput;
  estimateUsd: number;
};

export interface ApprovalStore {
  create(
    workspaceId: string,
    input: ChatApprovalCreateInput,
  ): Promise<ChatApproval>;
  findPending(workspaceId: string): Promise<ChatApproval | null>;
  findByToolCall(
    workspaceId: string,
    toolCallId: string,
  ): Promise<ChatApproval | null>;
  decide(
    workspaceId: string,
    id: string,
    decision: ChatApprovalDecision,
  ): Promise<ChatApproval>;
  markExecuted(
    workspaceId: string,
    id: string,
    result: unknown,
  ): Promise<ChatApproval>;
  markFailed(workspaceId: string, id: string): Promise<void>;
  reset?(): void;
}

function copyApproval(approval: ChatApproval): ChatApproval {
  return { ...approval, input: structuredClone(approval.input) };
}

const memoryApprovals = new Map<string, ChatApproval[]>();

export function resetMemoryApprovalStore(): void {
  memoryApprovals.clear();
}

function findMemoryApproval(
  workspaceId: string,
  id: string,
): ChatApproval | undefined {
  return (memoryApprovals.get(workspaceId) ?? []).find(
    (approval) => approval.id === id,
  );
}

export const memoryApprovalStore: ApprovalStore = {
  async create(
    workspaceId: string,
    input: ChatApprovalCreateInput,
  ): Promise<ChatApproval> {
    const approval: ChatApproval = {
      id: crypto.randomUUID(),
      workspaceId,
      messageId: input.messageId,
      toolCallId: input.toolCallId,
      input: structuredClone(input.input),
      estimateUsd: input.estimateUsd,
      status: "pending",
      createdAt: new Date().toISOString(),
    };
    const rows = memoryApprovals.get(workspaceId) ?? [];
    rows.push(approval);
    memoryApprovals.set(workspaceId, rows);
    return copyApproval(approval);
  },

  async findPending(workspaceId: string): Promise<ChatApproval | null> {
    const rows = (memoryApprovals.get(workspaceId) ?? []).filter(
      (approval) => approval.status === "pending",
    );
    rows.sort((left, right) => {
      if (left.createdAt !== right.createdAt) {
        return left.createdAt < right.createdAt ? 1 : -1;
      }
      if (left.id !== right.id) return left.id < right.id ? 1 : -1;
      return 0;
    });
    return rows[0] ? copyApproval(rows[0]) : null;
  },

  async findByToolCall(
    workspaceId: string,
    toolCallId: string,
  ): Promise<ChatApproval | null> {
    const rows = (memoryApprovals.get(workspaceId) ?? []).filter(
      (approval) => approval.toolCallId === toolCallId,
    );
    rows.sort((left, right) => {
      if (left.createdAt !== right.createdAt) {
        return left.createdAt < right.createdAt ? 1 : -1;
      }
      if (left.id !== right.id) return left.id < right.id ? 1 : -1;
      return 0;
    });
    return rows[0] ? copyApproval(rows[0]) : null;
  },

  async decide(
    workspaceId: string,
    id: string,
    decision: ChatApprovalDecision,
  ): Promise<ChatApproval> {
    const approval = findMemoryApproval(workspaceId, id);
    if (!approval) throw new Error("Approval not found");
    if (approval.status !== "pending") {
      throw new Error("Approval is not pending");
    }
    approval.status = decision === "approve" ? "approved" : "denied";
    approval.decidedAt = new Date().toISOString();
    return copyApproval(approval);
  },

  async markExecuted(
    workspaceId: string,
    id: string,
    result: unknown,
  ): Promise<ChatApproval> {
    const approval = findMemoryApproval(workspaceId, id);
    if (!approval) throw new Error("Approval not found");
    if (approval.status !== "approved") {
      throw new Error("Approval is not approved");
    }
    approval.status = "executed";
    approval.result = result;
    return copyApproval(approval);
  },

  async markFailed(workspaceId: string, id: string): Promise<void> {
    const approval = findMemoryApproval(workspaceId, id);
    if (!approval) throw new Error("Approval not found");
    if (approval.status !== "approved") {
      throw new Error("Approval is not approved");
    }
    approval.status = "failed";
  },

  reset() {
    resetMemoryApprovalStore();
  },
};

function rowToApproval(
  row: typeof workspaceChatApprovals.$inferSelect,
): ChatApproval {
  const approval: ChatApproval = {
    id: row.id,
    workspaceId: row.workspaceId,
    messageId: row.messageId,
    toolCallId: row.toolCallId,
    input: row.input as ChatApproval["input"],
    estimateUsd: row.estimateUsd,
    status: row.status as ChatApprovalStatus,
    createdAt: row.createdAt.toISOString(),
  };
  if (row.decidedAt) approval.decidedAt = row.decidedAt.toISOString();
  if (row.result !== null && row.result !== undefined) {
    approval.result = row.result;
  }
  return approval;
}

/**
 * Runs only after a conditional update matched nothing, to tell a missing row
 * (or another workspace's row) apart from a row in the wrong state.
 */
async function rejectionFor(
  workspaceId: string,
  id: string,
  stateMessage: string,
): Promise<Error> {
  const [existing] = await getDb()
    .select({ id: workspaceChatApprovals.id })
    .from(workspaceChatApprovals)
    .where(
      and(
        eq(workspaceChatApprovals.id, id),
        eq(workspaceChatApprovals.workspaceId, workspaceId),
      ),
    );
  return new Error(existing ? stateMessage : "Approval not found");
}

const neonApprovalStore: ApprovalStore = {
  async create(
    workspaceId: string,
    input: ChatApprovalCreateInput,
  ): Promise<ChatApproval> {
    const [row] = await getDb()
      .insert(workspaceChatApprovals)
      .values({
        workspaceId,
        messageId: input.messageId,
        toolCallId: input.toolCallId,
        input: input.input,
        estimateUsd: input.estimateUsd,
      })
      .returning();
    if (!row) throw new Error("Approval create returned no row");
    return rowToApproval(row);
  },

  async findPending(workspaceId: string): Promise<ChatApproval | null> {
    const [row] = await getDb()
      .select()
      .from(workspaceChatApprovals)
      .where(
        and(
          eq(workspaceChatApprovals.workspaceId, workspaceId),
          eq(workspaceChatApprovals.status, "pending"),
        ),
      )
      .orderBy(
        desc(workspaceChatApprovals.createdAt),
        desc(workspaceChatApprovals.id),
      )
      .limit(1);
    return row ? rowToApproval(row) : null;
  },

  async findByToolCall(
    workspaceId: string,
    toolCallId: string,
  ): Promise<ChatApproval | null> {
    const [row] = await getDb()
      .select()
      .from(workspaceChatApprovals)
      .where(
        and(
          eq(workspaceChatApprovals.workspaceId, workspaceId),
          eq(workspaceChatApprovals.toolCallId, toolCallId),
        ),
      )
      .orderBy(
        desc(workspaceChatApprovals.createdAt),
        desc(workspaceChatApprovals.id),
      )
      .limit(1);
    return row ? rowToApproval(row) : null;
  },

  async decide(
    workspaceId: string,
    id: string,
    decision: ChatApprovalDecision,
  ): Promise<ChatApproval> {
    const [row] = await getDb()
      .update(workspaceChatApprovals)
      .set({
        status: decision === "approve" ? "approved" : "denied",
        decidedAt: new Date(),
      })
      .where(
        and(
          eq(workspaceChatApprovals.id, id),
          eq(workspaceChatApprovals.workspaceId, workspaceId),
          eq(workspaceChatApprovals.status, "pending"),
        ),
      )
      .returning();
    if (row) return rowToApproval(row);
    throw await rejectionFor(workspaceId, id, "Approval is not pending");
  },

  async markExecuted(
    workspaceId: string,
    id: string,
    result: unknown,
  ): Promise<ChatApproval> {
    const [row] = await getDb()
      .update(workspaceChatApprovals)
      .set({ status: "executed", result })
      .where(
        and(
          eq(workspaceChatApprovals.id, id),
          eq(workspaceChatApprovals.workspaceId, workspaceId),
          eq(workspaceChatApprovals.status, "approved"),
        ),
      )
      .returning();
    if (row) return rowToApproval(row);
    throw await rejectionFor(workspaceId, id, "Approval is not approved");
  },

  async markFailed(workspaceId: string, id: string): Promise<void> {
    const [row] = await getDb()
      .update(workspaceChatApprovals)
      .set({ status: "failed" })
      .where(
        and(
          eq(workspaceChatApprovals.id, id),
          eq(workspaceChatApprovals.workspaceId, workspaceId),
          eq(workspaceChatApprovals.status, "approved"),
        ),
      )
      .returning({ id: workspaceChatApprovals.id });
    if (!row) {
      throw await rejectionFor(workspaceId, id, "Approval is not approved");
    }
  },
};

export function getApprovalStore(): ApprovalStore {
  if (memoryBackend()) return memoryApprovalStore;
  if (hasDatabaseUrl()) {
    return neonApprovalStore;
  }
  throw new Error("Approval store is not configured");
}
