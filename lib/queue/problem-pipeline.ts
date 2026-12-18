import type { DecideFn } from "@/lib/ai/decision";
import type { NeonGatewayEnv } from "@/lib/ai/neon-gateway";
import {
  assessClusterCoherence,
  synthesizeProblemCluster,
  CLUSTER_COHERENCE_ERROR,
  CLUSTER_SYNTHESIS_ERROR,
  type ClusterCoherence,
  type SynthesizedProblemCluster,
  type SynthesizeClusterFn,
} from "@/lib/queue/cluster-synthesis";
import {
  assessClusterOpportunity,
  CLUSTER_OPPORTUNITY_ERROR,
  type ClusterOpportunityResult,
} from "@/lib/queue/cluster-opportunity";
import {
  formatProblemFinding,
  formatProblemFindings,
  type FormatProblemFindingOptions,
  type FormatProblemFindingsOptions,
} from "@/lib/queue/problem-finding";
import {
  groupProblemThreads,
  type ProblemGroup,
  type ProblemGroupOptions,
  type ProblemGroupPlan,
  type ProblemThreadInput,
} from "@/lib/queue/problem-groups";
import {
  filterProblemInputs,
  type ProblemInputFilterOptions,
  type RejectedProblemInput,
} from "@/lib/queue/post-filter";
import {
  groupProblemThreadsSemantically,
  type SemanticClusterStatus,
  type SemanticEmbedFn,
} from "@/lib/queue/semantic-clusters";

/**
 * Problem-clustering pipeline orchestrator.
 *
 * Composes the pure modules in order: optional post filter -> deterministic
 * grouping (or semantic grouping when an embedder is injected) -> optional
 * per-group synthesis, coherence and opportunity checks -> bounded text
 * findings. With no injected dependencies this makes no model or network
 * calls; every model/embed seam is injectable for tests, scans and eval
 * runners. State passed to models stays inside the bounded projections owned
 * by the individual modules.
 */

export type ProblemPipelineFilterOptions = Omit<
  ProblemInputFilterOptions,
  "workspaceId"
>;

export type ProblemPipelineOptions = ProblemGroupOptions & {
  /** Optional post-filter rules; workspaceId is supplied from the group options. */
  filter?: ProblemPipelineFilterOptions;
  /** Per-group formatter overrides (summary is supplied by synthesis). */
  finding?: Omit<FormatProblemFindingOptions, "summary">;
  /** Overall formatter overrides (summaries are supplied per group). */
  findings?: Omit<FormatProblemFindingsOptions, "summaries">;
};

export type ProblemPipelineDeps = {
  /** Injected embedding function enables semantic clustering over deterministic groups. */
  embed?: SemanticEmbedFn;
  /** Optional semantic merge threshold (defaults to the module default). */
  semanticThreshold?: number;
  /** Injected synthesizer; omitted means no synthesis call. */
  synthesize?: SynthesizeClusterFn;
  /** Injected decision callable used for coherence and opportunity checks. */
  decide?: DecideFn;
  /** Legacy shared model override; prefer the specific ids below. */
  modelId?: string;
  /** Optional chat model id for cluster synthesis (defaults to env/env gateway model). */
  synthesisModelId?: string;
  /** Optional decision model id for coherence/opportunity (defaults to decision env/default). */
  decisionModelId?: string;
  coherenceThreshold?: number;
  opportunityThreshold?: number;
  env?: NeonGatewayEnv;
};

export type ProblemPipelinePlan = ProblemGroupPlan & {
  /** Present when semantic clustering was requested, including degraded fallbacks. */
  semanticStatus?: SemanticClusterStatus;
};

export type ProblemPipelineGroupResult = {
  group: ProblemGroup;
  synthesis?: SynthesizedProblemCluster;
  synthesisError?: string;
  coherence?: ClusterCoherence;
  coherenceError?: string;
  opportunity?: ClusterOpportunityResult;
  opportunityError?: string;
  finding: string;
};

export type ProblemPipelineResult = {
  plan: ProblemPipelinePlan;
  groups: ProblemPipelineGroupResult[];
  findings: string;
  filtered?: {
    rejected: RejectedProblemInput[];
    foreignWorkspace: number;
  };
};

function groupOptionsFrom(options: ProblemPipelineOptions): ProblemGroupOptions {
  return {
    workspaceId: options.workspaceId,
    profile: options.profile,
    now: options.now,
    ...(options.maxAgeHours !== undefined
      ? { maxAgeHours: options.maxAgeHours }
      : {}),
    ...(options.similarityThreshold !== undefined
      ? { similarityThreshold: options.similarityThreshold }
      : {}),
    ...(options.maxGroups !== undefined ? { maxGroups: options.maxGroups } : {}),
  };
}

export async function analyzeProblemThreads(
  inputs: ProblemThreadInput[],
  options: ProblemPipelineOptions,
  deps: ProblemPipelineDeps = {},
): Promise<ProblemPipelineResult> {
  let workingInputs = inputs;
  let filtered: ProblemPipelineResult["filtered"];
  if (options.filter) {
    const result = filterProblemInputs(inputs, {
      ...options.filter,
      workspaceId: options.workspaceId,
    });
    workingInputs = result.accepted;
    filtered = {
      rejected: result.rejected,
      foreignWorkspace: result.foreignWorkspace,
    };
  }

  const groupOptions = groupOptionsFrom(options);
  let plan: ProblemPipelinePlan;
  if (deps.embed) {
    const semanticPlan = await groupProblemThreadsSemantically(
      workingInputs,
      groupOptions,
      {
        embed: deps.embed,
        ...(deps.semanticThreshold !== undefined
          ? { threshold: deps.semanticThreshold }
          : {}),
      },
    );
    plan = {
      workspaceId: semanticPlan.workspaceId,
      groups: semanticPlan.groups,
      omitted: semanticPlan.omitted,
      stats: semanticPlan.stats,
      semanticStatus: semanticPlan.semantic,
    };
  } else {
    plan = groupProblemThreads(workingInputs, groupOptions);
  }

  const groups: ProblemPipelineGroupResult[] = [];
  const summaries: Record<string, string> = {};
  for (const group of plan.groups) {
    let synthesis: SynthesizedProblemCluster | undefined;
    let synthesisError: string | undefined;
    if (deps.synthesize) {
      try {
        synthesis = await synthesizeProblemCluster(group, {
          synthesize: deps.synthesize,
          modelId: deps.synthesisModelId ?? deps.modelId,
          env: deps.env,
        });
      } catch {
        synthesisError = CLUSTER_SYNTHESIS_ERROR;
      }
    }

    let coherence: ClusterCoherence | undefined;
    let coherenceError: string | undefined;
    if (deps.decide) {
      try {
        coherence = await assessClusterCoherence(group, {
          decide: deps.decide,
          modelId: deps.decisionModelId ?? deps.modelId,
          threshold: deps.coherenceThreshold,
        });
      } catch {
        coherenceError = CLUSTER_COHERENCE_ERROR;
      }
    }

    let opportunity: ClusterOpportunityResult | undefined;
    let opportunityError: string | undefined;
    if (deps.decide) {
      try {
        opportunity = await assessClusterOpportunity(group, {
          decide: deps.decide,
          modelId: deps.decisionModelId ?? deps.modelId,
          threshold: deps.opportunityThreshold,
        });
      } catch {
        opportunityError = CLUSTER_OPPORTUNITY_ERROR;
      }
    }

    if (synthesis) summaries[group.id] = synthesis.summary;

    const sharedMaxLinks =
      options.finding?.maxLinks ?? options.findings?.maxLinks;
    const finding = formatProblemFinding(group, {
      ...options.finding,
      ...(sharedMaxLinks !== undefined ? { maxLinks: sharedMaxLinks } : {}),
      ...(synthesis ? { summary: synthesis.summary } : {}),
    });

    groups.push({
      group,
      ...(synthesis ? { synthesis } : {}),
      ...(synthesisError ? { synthesisError } : {}),
      ...(coherence ? { coherence } : {}),
      ...(coherenceError ? { coherenceError } : {}),
      ...(opportunity ? { opportunity } : {}),
      ...(opportunityError ? { opportunityError } : {}),
      finding,
    });
  }

  const findings = formatProblemFindings(plan, {
    ...options.findings,
    summaries,
    ...(options.findings?.maxGroups === undefined && options.maxGroups !== undefined
      ? { maxGroups: options.maxGroups }
      : {}),
  });

  return {
    plan,
    groups,
    findings,
    ...(filtered ? { filtered } : {}),
  };
}
