/**
 * Shared contracts for the daily experiment loop. Results here never change
 * product behaviour: a winner is only a candidate for a person to approve.
 */

export const BUDGET_PROVIDERS = [
  "firecrawl",
  "treg_free",
  "treg_paid",
  "dataforseo",
  "anyapi",
  "neon_gateway",
  "cloudflare_gateway",
] as const;
export type BudgetProvider = (typeof BUDGET_PROVIDERS)[number];
export type Charge = { provider: BudgetProvider; units: number };

export interface BudgetStore {
  /** Atomically holds units if the day is not stopped and the limit is not passed. */
  reserve(provider: BudgetProvider, day: string, units: number, limit: number): Promise<boolean>;
  /** Moves the held amount by delta: negative releases, positive records extra use. */
  adjust(provider: BudgetProvider, day: string, delta: number): Promise<void>;
}

/** Every provider call spends from the meter first, so a run cannot pass its reservation. */
export interface Meter {
  spend(provider: BudgetProvider, units: number): void;
  used(): Partial<Record<BudgetProvider, number>>;
}

export type DecisionRule = {
  direction: "higher" | "lower";
  minN: number;
  minDelta: number;
  /** Critical regressions tolerated before the run is a loss. Default 0. */
  maxCritical?: number;
};
export type Verdict = "win" | "loss" | "inconclusive";

export const NEON_KINDS = [
  "gate_threshold",
  "model_comparison",
  "query_basket",
  "provider_ladder",
  "exemplar_retrieval",
  "brief_prompt",
  "seo_brief_gsc",
  "ai_citation",
] as const;
export type NeonExperimentKind = (typeof NEON_KINDS)[number];

/** One slug per Aside routine slot. The routine writes this slug in its result block. */
export const ROUTINE_SLUGS = [
  "problem-radar",
  "blind-reply",
  "reply-quality-am",
  "reply-quality-pm",
  "false-positive-hunt",
  "claim-verification",
  "founder-review",
  "offline-regression",
  "evidence-journal",
  "seo-geo-baseline",
] as const;
export type RoutineSlug = (typeof ROUTINE_SLUGS)[number];

export type ExperimentSource = "neon" | "aside";
export type ExperimentStatus = "proposed" | "active" | "paused" | "concluded";

/** Row shape of the experiments table, minus ids and timestamps. */
export type ExperimentSeed = {
  slug: string;
  source: ExperimentSource;
  kind: NeonExperimentKind | "routine";
  segment?: string;
  hypothesis: string;
  metric: string;
  decisionRule: DecisionRule;
  config: Record<string, unknown>;
  priority?: number;
};
export type Experiment = ExperimentSeed & { id: string; status: ExperimentStatus };

/** Counts, rates and hashes only. Never thread text, titles, URLs, handles or model output. */
export type EvalDetails = Record<string, number | string | boolean | null | string[]>;

export type EvalOutcome =
  | {
      status: "done";
      n: number;
      baseline: number | null;
      variant: number | null;
      criticalRegressions: number;
      details: EvalDetails;
    }
  | { status: "no_data"; reason: string };

export type EvalStatus = "running" | "done" | "no_data" | "skipped_budget" | "failed";
