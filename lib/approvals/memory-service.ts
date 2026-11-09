import { InMemoryApprovalStore } from "@/lib/agents/store";
import { decideApproval } from "@/lib/agents/approvals";
import type { ApprovalRecord } from "@/lib/agents/types";

import {
  ApprovalServiceError,
  toApprovalView,
  type ApprovalDecision,
  type ApprovalView,
  type ApprovalsService,
} from "./types";

let backingStore: InMemoryApprovalStore | null = null;

export function getMemoryApprovalStore(): InMemoryApprovalStore {
  if (!backingStore) backingStore = new InMemoryApprovalStore();
  return backingStore;
}

export function resetMemoryApprovalsStore(): void {
  backingStore = new InMemoryApprovalStore();
}

export class MemoryApprovalsService implements ApprovalsService {
  constructor(private readonly store: InMemoryApprovalStore) {}

  async list(workspaceId: string): Promise<ApprovalView[]> {
    return this.store
      .listApprovals()
      .filter((record) => (record.context.workspaceId ?? "_") === workspaceId)
      .sort((a, b) => b.requestedAt.localeCompare(a.requestedAt))
      .map(toApprovalView);
  }

  async decide(
    workspaceId: string,
    id: string,
    decision: ApprovalDecision,
    actor: string,
  ): Promise<ApprovalView> {
    const record = this.store.getApproval(id);
    if (!record || (record.context.workspaceId ?? "_") !== workspaceId) {
      throw new ApprovalServiceError("not_found");
    }
    let next: ApprovalRecord;
    try {
      next = decideApproval(this.store, id, {
        approved: decision === "approve",
        actor,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/already consumed/i.test(message)) {
        throw new ApprovalServiceError("conflict", message);
      }
      throw new ApprovalServiceError("invalid", message);
    }
    return toApprovalView(next);
  }
}

const unavailable: ApprovalsService = {
  async list() {
    throw new ApprovalServiceError("unavailable");
  },
  async decide() {
    throw new ApprovalServiceError("unavailable");
  },
};

export function createMemoryApprovalsService(): MemoryApprovalsService {
  return new MemoryApprovalsService(getMemoryApprovalStore());
}

export function unavailableApprovalsService(): ApprovalsService {
  return unavailable;
}
