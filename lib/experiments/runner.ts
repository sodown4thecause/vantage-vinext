import { withBudget } from "./budget";
import { z } from "zod";
import { decideVerdict } from "./decision";
import type { ExperimentStore, RunRecord } from "./experiment-store";
import { chargesSchema } from "./registry";
import type { BudgetProvider, BudgetStore, EvalOutcome, Experiment, Meter, Verdict } from "./types";

export type RunnerDeps<Ports = unknown> = {
  day: string;
  index: number;
  store: ExperimentStore;
  budgetStore: BudgetStore;
  ports: (experiment: Experiment, meter: Meter) => Ports;
  evaluate: (experiment: Experiment, ports: Ports, slot: { day: string; index: number }) => Promise<EvalOutcome>;
  env?: Record<string, string | undefined>;
};

export type RunSummary =
  | { claimed: false }
  | { claimed: true; slug: string; status: RunRecord["status"]; verdict: Verdict | null; n: number; costUsd: number };

const USD_PROVIDERS: readonly BudgetProvider[] = ["treg_paid", "dataforseo", "anyapi", "neon_gateway", "cloudflare_gateway"];
const EMPTY = { n: 0, baseline: null, variant: null, delta: null, verdict: null, criticalRegressions: 0 };

/** Stored as is, so text is refused here: only numbers, flags, and lists of hashes or indexes. */
const detailsSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9]{0,39}$/i),
  z.union([z.number(), z.boolean(), z.null(), z.array(z.string().regex(/^(?:[a-f0-9]{12}|\d{1,4})$/))]),
);

/** Runs at most one experiment for a slot. Writes only the result row. */
export async function runNext<Ports>(deps: RunnerDeps<Ports>): Promise<RunSummary> {
  const { day, index, store } = deps;
  const experiment = await store.next();
  if (!experiment) return { claimed: false };
  const resultId = await store.claim({ experimentId: experiment.id, runKey: `${day}:${index}`, runDay: day });
  if (!resultId) return { claimed: false };

  let meter: Meter | undefined;
  const used = () => meter?.used() ?? {};
  const costUsd = () => Number(USD_PROVIDERS.reduce((sum, provider) => sum + (used()[provider] ?? 0), 0).toFixed(6));
  let record: RunRecord;
  try {
    const budgeted = await withBudget(deps.budgetStore, day, chargesSchema.parse(experiment.config.charges), async (held) => {
      meter = held;
      return deps.evaluate(experiment, deps.ports(experiment, held), { day, index });
    }, deps.env);
    if (budgeted.status === "skipped_budget") {
      record = { ...EMPTY, status: "skipped_budget", details: { provider: budgeted.provider }, costUsd: 0 };
    } else if (budgeted.value.status === "no_data") {
      record = {
        ...EMPTY, status: "no_data", costUsd: costUsd(),
        details: { reason: budgeted.value.reason.slice(0, 80), units: used() },
      };
    } else {
      const { n, baseline, variant, criticalRegressions } = budgeted.value;
      const details = detailsSchema.parse(budgeted.value.details);
      record = {
        status: "done", n, baseline, variant, criticalRegressions, costUsd: costUsd(),
        delta: baseline === null || variant === null ? null : variant - baseline,
        verdict: decideVerdict(experiment.decisionRule, { n, baseline, variant, criticalRegressions }),
        details: { ...details, units: used() },
      };
    }
  } catch {
    // The message can carry provider or driver text, so only the fact is kept.
    record = { ...EMPTY, status: "failed", details: { units: used() }, costUsd: costUsd() };
  }
  await store.finish(resultId, record);
  return {
    claimed: true, slug: experiment.slug, status: record.status,
    verdict: record.verdict, n: record.n, costUsd: record.costUsd,
  };
}
