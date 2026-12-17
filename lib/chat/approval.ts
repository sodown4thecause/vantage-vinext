import { SEO_CAPABILITIES } from "@/lib/dataforseo/capabilities";
import {
  runDataForSeoCapability,
  type DataForSeoCapabilityInput,
  type DataForSeoCapabilityResult,
  type DataForSeoObservation,
} from "@/lib/dataforseo/client";
import { persistSeoObservations } from "@/lib/dataforseo/persist";
import type { SeoCapabilityId } from "@/lib/dataforseo/types";
import {
  assertDataForSeoBudget,
  recordDataForSeoUsage,
  type RecordDataForSeoUsageInput,
} from "@/lib/dataforseo/usage";

import { getApprovalStore, type ApprovalStore } from "./approval-store";

const DENIED_MESSAGE = "Denied. No DataForSEO request was made.";
const BUDGET_FAILED_MESSAGE =
  "SEO research could not run because the DataForSEO budget check failed. No DataForSEO request was made.";
const BUDGET_STOPPED_MESSAGE =
  "SEO research stopped because the DataForSEO budget check failed before the next capability. No further DataForSEO request was made and completed results were not saved.";
const EXECUTION_FAILED_MESSAGE =
  "SEO research failed while running the approved plan. The approval was marked failed; no results are available.";

export type ApprovalReplyDeps = {
  approvalStore?: ApprovalStore;
  assertBudget?: (workspaceId: string, estimateUsd: number) => Promise<void>;
  runCapability?: (
    input: DataForSeoCapabilityInput,
  ) => Promise<DataForSeoCapabilityResult>;
  persistObservations?: (
    workspaceId: string,
    observations: DataForSeoObservation[],
  ) => Promise<void>;
  recordUsage?: (
    workspaceId: string,
    input: RecordDataForSeoUsageInput,
  ) => Promise<void>;
  now?: () => Date;
};

export type HandleApprovalReplyInput = {
  workspaceId: string;
  text: string;
  deps?: ApprovalReplyDeps;
};

export type ApprovalReplyResult =
  | { handled: false }
  | {
      handled: true;
      status: "approved" | "denied" | "failed";
      message: string;
      observations?: DataForSeoObservation[];
    };

export function parseApprovalReply(text: string): "approve" | "deny" | null {
  if (typeof text !== "string") return null;
  const match = /^(approve|deny)\s*[.!?,;:]*$/.exec(text.trim().toLowerCase());
  if (!match) return null;
  return match[1] === "approve" ? "approve" : "deny";
}

function estimateForCapability(
  capability: SeoCapabilityId,
  capabilityCount: number,
  aggregateEstimateUsd: number,
): number {
  if (capabilityCount === 1) return aggregateEstimateUsd;
  const listed = SEO_CAPABILITIES[capability]?.estimateUsd;
  if (typeof listed === "number" && Number.isFinite(listed)) return listed;
  return aggregateEstimateUsd / capabilityCount;
}

export async function handleApprovalReply(
  input: HandleApprovalReplyInput,
): Promise<ApprovalReplyResult> {
  const decision = parseApprovalReply(input.text);
  if (!decision) return { handled: false };

  const deps = input.deps ?? {};
  const approvalStore = deps.approvalStore ?? getApprovalStore();
  const pending = await approvalStore.findPending(input.workspaceId);
  if (!pending) return { handled: false };

  if (decision === "deny") {
    try {
      await approvalStore.decide(input.workspaceId, pending.id, "deny");
    } catch {
      // Another request changed the approval state before this reply claimed it.
      return { handled: false };
    }
    return { handled: true, status: "denied", message: DENIED_MESSAGE };
  }

  let approval;
  try {
    approval = await approvalStore.decide(
      input.workspaceId,
      pending.id,
      "approve",
    );
  } catch {
    // Never execute twice: only one reply can move the row out of pending.
    return { handled: false };
  }

  const nowDeps = deps.now ? { now: deps.now } : undefined;
  const assertBudget =
    deps.assertBudget ??
    ((workspaceId: string, estimateUsd: number) =>
      assertDataForSeoBudget(workspaceId, estimateUsd, nowDeps));
  const runCapability =
    deps.runCapability ??
    ((capabilityInput: DataForSeoCapabilityInput) =>
      runDataForSeoCapability(capabilityInput, nowDeps));
  const persistObservations =
    deps.persistObservations ??
    ((workspaceId: string, observations: DataForSeoObservation[]) =>
      persistSeoObservations(workspaceId, observations));
  const recordUsage =
    deps.recordUsage ??
    ((workspaceId: string, usage: RecordDataForSeoUsageInput) =>
      recordDataForSeoUsage(workspaceId, usage));

  const markFailedSafely = async () => {
    try {
      await approvalStore.markFailed(input.workspaceId, approval.id);
    } catch {
      // Keep the honest failed reply/500 even if the store write also fails.
    }
  };

  const { request, plan: savedPlan } = approval.input;
  const capabilities = [...savedPlan.capabilities];
  const observations: DataForSeoObservation[] = [];

  for (const capability of capabilities) {
    const capabilityEstimateUsd = estimateForCapability(
      capability,
      capabilities.length,
      approval.estimateUsd,
    );
    try {
      await assertBudget(input.workspaceId, capabilityEstimateUsd);
    } catch {
      await markFailedSafely();
      return {
        handled: true,
        status: "failed",
        message:
          observations.length === 0
            ? BUDGET_FAILED_MESSAGE
            : BUDGET_STOPPED_MESSAGE,
      };
    }

    try {
      const result = await runCapability({
        capability,
        site: request.site,
        market: request.market,
        question: request.question,
      });
      observations.push(...result.observations);
      // Record cost as soon as each provider call completes so the next cap
      // check and any later failure both see spend already incurred.
      await recordUsage(input.workspaceId, {
        capability,
        estimateUsd: capabilityEstimateUsd,
        costUsd: result.costUsd,
      });
    } catch {
      await markFailedSafely();
      return { handled: true, status: "failed", message: EXECUTION_FAILED_MESSAGE };
    }
  }

  try {
    await persistObservations(input.workspaceId, observations);
    await approvalStore.markExecuted(
      input.workspaceId,
      approval.id,
      observations,
    );
  } catch {
    await markFailedSafely();
    return { handled: true, status: "failed", message: EXECUTION_FAILED_MESSAGE };
  }

  return {
    handled: true,
    status: "approved",
    message: `Approved. Executed ${capabilities.length} DataForSEO ${
      capabilities.length === 1 ? "capability" : "capabilities"
    } and saved ${observations.length} ${
      observations.length === 1 ? "observation" : "observations"
    }.`,
    observations,
  };
}
