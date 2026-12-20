import { SEO_CAPABILITIES } from "@/lib/dataforseo/capabilities";
import {
  runDataForSeoCapability,
  type DataForSeoCapabilityInput,
  type DataForSeoCapabilityResult,
  type DataForSeoObservation,
} from "@/lib/dataforseo/client";
import { persistSeoObservations } from "@/lib/dataforseo/persist";
import {
  planSeoResearch,
  SeoResearchUnsupportedError,
  type SeoRouterDeps,
} from "@/lib/dataforseo/router";
import type { SeoCapabilityId, SeoResearchRequest } from "@/lib/dataforseo/types";
import {
  assertDataForSeoBudget,
  recordDataForSeoUsage,
  type DataForSeoBudgetReservation,
  type RecordDataForSeoUsageInput,
} from "@/lib/dataforseo/usage";
import {
  getApprovalStore,
  type ApprovalStore,
  type ChatApproval,
} from "./approval-store";
import { seoDefaults } from "./profile";
import { getProfileStore, type ProfileStore } from "./profile-store";

const BUDGET_FAILED_MESSAGE =
  "SEO research could not run because the DataForSEO budget check failed. No DataForSEO request was made.";
const BUDGET_STOPPED_MESSAGE =
  "SEO research stopped because the DataForSEO budget check failed before the next capability. No further DataForSEO request was made and completed results were not saved.";
const EXECUTION_FAILED_MESSAGE =
  "SEO research failed while running the approved plan. The approval was marked failed; no results are available.";
const NOT_PENDING_MESSAGE = "This SEO research approval is no longer pending.";
const ALREADY_PENDING_MESSAGE =
  "An SEO research approval is already pending. Reply approve or deny to the pending request.";
const PLANNING_FAILED_MESSAGE = "Could not plan SEO research.";
const NO_MATCHING_APPROVAL_MESSAGE =
  "No pending SEO research approval matches this request in this workspace.";

export type SeoApprovalDeps = {
  approvalStore?: ApprovalStore;
  profileStore?: ProfileStore;
  routerDeps?: SeoRouterDeps;
  assertBudget?: (
    workspaceId: string,
    estimateUsd: number,
  ) => Promise<DataForSeoBudgetReservation | void>;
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

export type PrepareSeoResearchApprovalInput = {
  workspaceId: string;
  messageId: string;
  toolCallId: string;
  args: { question: string; site?: string; market?: string };
  /**
   * True when the SDK is revalidating a client-replayed approval response.
   * Replay may only reuse an existing pending row in this workspace and must
   * never plan or create one.
   */
  approvalReplay?: boolean;
  deps?: Pick<SeoApprovalDeps, "approvalStore" | "profileStore" | "routerDeps">;
};

export type PrepareSeoResearchApprovalResult =
  | { status: "user-approval"; approval: ChatApproval; reason: string }
  | { status: "denied"; reason: string };

export type ExecuteSeoResearchApprovalInput = {
  workspaceId: string;
  toolCallId: string;
  deps?: SeoApprovalDeps;
};

export type ExecuteSeoResearchApprovalResult =
  | {
      status: "approved";
      message: string;
      observations: DataForSeoObservation[];
    }
  | { status: "failed"; message: string }
  | { status: "rejected"; message: string };

function cleanArg(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** Plain-text approval request reason shown to the user before any spend. */
export function seoApprovalReason(
  approval: Pick<ChatApproval, "input" | "estimateUsd">,
): string {
  const plan = approval.input.plan;
  const capabilities = plan.capabilities;
  const endpoints = capabilities
    .map((id) => SEO_CAPABILITIES[id]?.endpoint)
    .filter((endpoint): endpoint is string => typeof endpoint === "string");
  const planReason = cleanArg(plan.reason);
  const planLabel = planReason
    ? `${capabilities.join(", ")} (${planReason})`
    : capabilities.join(", ");
  const endpointLabel = endpoints.length > 0 ? endpoints.join(", ") : "no endpoint";
  return `SEO research ${planLabel} via ${endpointLabel}. Estimated cost $${approval.estimateUsd.toFixed(2)}. Reply approve to run or deny to cancel.`;
}

export async function prepareSeoResearchApproval(
  input: PrepareSeoResearchApprovalInput,
): Promise<PrepareSeoResearchApprovalResult> {
  const deps = input.deps ?? {};
  const approvalStore = deps.approvalStore ?? getApprovalStore();
  const profileStore = deps.profileStore ?? getProfileStore();
  try {
    // Revalidation replays the same tool call id; reuse the stored plan/row.
    const existing = await approvalStore.findByToolCall(
      input.workspaceId,
      input.toolCallId,
    );
    if (existing) {
      if (existing.status !== "pending") {
        return { status: "denied", reason: NOT_PENDING_MESSAGE };
      }
      return {
        status: "user-approval",
        approval: existing,
        reason: seoApprovalReason(existing),
      };
    }
    if (input.approvalReplay) {
      return { status: "denied", reason: NO_MATCHING_APPROVAL_MESSAGE };
    }
    const pending = await approvalStore.findPending(input.workspaceId);
    if (pending) {
      return { status: "denied", reason: ALREADY_PENDING_MESSAGE };
    }
    const explicitSite = cleanArg(input.args.site);
    const explicitMarket = cleanArg(input.args.market);
    let defaults: { site?: string; market?: string } = {};
    if (!explicitSite || !explicitMarket) {
      defaults = seoDefaults(await profileStore.get(input.workspaceId));
    }
    const site = explicitSite ?? defaults.site;
    const market = explicitMarket ?? defaults.market;
    const missing: string[] = [];
    if (!site) missing.push("site");
    if (!market) missing.push("market");
    if (missing.length > 0) {
      const fields = missing.join(" and ");
      return {
        status: "denied",
        reason: `Missing ${fields} for SEO research. Ask the user to provide ${fields} before trying again.`,
      };
    }
    const request: SeoResearchRequest = {
      question: input.args.question.trim(),
      site: site as string,
      market: market as string,
    };
    let plan;
    try {
      plan = await planSeoResearch(request, deps.routerDeps);
    } catch (error) {
      if (error instanceof SeoResearchUnsupportedError) {
        return { status: "denied", reason: error.message };
      }
      return { status: "denied", reason: PLANNING_FAILED_MESSAGE };
    }
    const approval = await approvalStore.create(input.workspaceId, {
      messageId: input.messageId,
      toolCallId: input.toolCallId,
      input: { request, plan },
      estimateUsd: plan.estimateUsd,
    });
    return {
      status: "user-approval",
      approval,
      reason: seoApprovalReason(approval),
    };
  } catch {
    return { status: "denied", reason: PLANNING_FAILED_MESSAGE };
  }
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

export async function executeSeoResearchApproval(
  input: ExecuteSeoResearchApprovalInput,
): Promise<ExecuteSeoResearchApprovalResult> {
  const deps = input.deps ?? {};
  const approvalStore = deps.approvalStore ?? getApprovalStore();
  let row: ChatApproval | null;
  try {
    row = await approvalStore.findByToolCall(
      input.workspaceId,
      input.toolCallId,
    );
  } catch {
    return { status: "rejected", message: "Could not load the SEO research approval." };
  }
  if (!row) {
    return {
      status: "rejected",
      message: "No SEO research approval matches this request.",
    };
  }
  if (row.status !== "pending") {
    return { status: "rejected", message: NOT_PENDING_MESSAGE };
  }
  let approval: ChatApproval;
  try {
    // Only one request can move the durable row out of pending.
    approval = await approvalStore.decide(
      input.workspaceId,
      row.id,
      "approve",
    );
  } catch {
    return { status: "rejected", message: NOT_PENDING_MESSAGE };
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
      // Keep the honest failed reply even if the store write also fails.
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
    let reservation: DataForSeoBudgetReservation | undefined;
    try {
      const reserved = await assertBudget(
        input.workspaceId,
        capabilityEstimateUsd,
      );
      reservation = reserved === undefined ? undefined : reserved;
    } catch {
      await markFailedSafely();
      return {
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
        ...(reservation ? { reservationId: reservation.id } : {}),
      });
    } catch {
      await markFailedSafely();
      return { status: "failed", message: EXECUTION_FAILED_MESSAGE };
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
    return { status: "failed", message: EXECUTION_FAILED_MESSAGE };
  }
  return {
    status: "approved",
    message: `Approved. Executed ${capabilities.length} DataForSEO ${
      capabilities.length === 1 ? "capability" : "capabilities"
    } and saved ${observations.length} ${
      observations.length === 1 ? "observation" : "observations"
    }.`,
    observations,
  };
}
