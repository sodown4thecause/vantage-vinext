import type { ApprovalRecord, ApprovalStatus } from "@/lib/agents/types";

export type ApprovalDecision = "approve" | "deny";

export type ApprovalView = {
  id: string;
  provider: string;
  action: string;
  estimateUsd: number;
  status: ApprovalStatus;
  requestedAt: string;
  decidedAt?: string;
  actor?: string;
  /** From `ApprovalRecord.context.sourceKey`. */
  sourceKey: string;
  workspaceId: string;
};

export type ApprovalServiceErrorCode =
  | "not_found"
  | "conflict"
  | "forbidden"
  | "invalid"
  | "unavailable";

export class ApprovalServiceError extends Error {
  readonly code: ApprovalServiceErrorCode;
  constructor(code: ApprovalServiceErrorCode, message?: string) {
    super(message ?? code);
    this.code = code;
    this.name = "ApprovalServiceError";
  }
}

export function toApprovalView(record: ApprovalRecord): ApprovalView {
  return {
    id: record.id,
    provider: record.provider,
    action: record.action,
    estimateUsd: record.estimateUsd,
    status: record.status,
    requestedAt: record.requestedAt,
    ...(record.decidedAt ? { decidedAt: record.decidedAt } : {}),
    ...(record.actor ? { actor: record.actor } : {}),
    sourceKey: record.context.sourceKey,
    workspaceId: record.context.workspaceId ?? "_",
  };
}

export interface ApprovalsService {
  list(workspaceId: string): Promise<ApprovalView[]>;
  decide(
    workspaceId: string,
    id: string,
    decision: ApprovalDecision,
    actor: string,
  ): Promise<ApprovalView>;
}
