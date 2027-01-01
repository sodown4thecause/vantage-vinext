import type { NeonQueryFunction } from "@neondatabase/serverless";
import type { EvalStatus, Experiment, Verdict } from "./types";

type Sql = NeonQueryFunction<false, false>;

export type RunRecord = {
  status: Exclude<EvalStatus, "running">;
  n: number;
  baseline: number | null;
  variant: number | null;
  delta: number | null;
  verdict: Verdict | null;
  criticalRegressions: number;
  details: Record<string, unknown>;
  costUsd: number;
};

export interface ExperimentStore {
  next(): Promise<Experiment | null>;
  /** Returns the result row id, or null when the slot is already taken. */
  claim(run: { experimentId: string; runKey: string; runDay: string }): Promise<string | null>;
  finish(resultId: string, record: RunRecord): Promise<void>;
}

export function createNeonExperimentStore(sql: Sql, workspaceId: string): ExperimentStore {
  return {
    async next() {
      const [row] = await sql`
        select e.id, e.slug, e.source, e.kind, e.segment, e.hypothesis, e.metric,
               e.decision_rule as "decisionRule", e.config, e.status, e.priority
          from experiments e
         where e.workspace_id = ${workspaceId}::uuid
           and e.status = 'active' and e.source = 'neon'
           and not exists (
             select 1 from eval_results f
              where f.workspace_id = e.workspace_id and f.experiment_id = e.id
                and f.status = 'running' and f.started_at > now() - interval '1 hour')
         order by (select max(r.started_at) from eval_results r
                    where r.workspace_id = e.workspace_id and r.experiment_id = e.id) asc nulls first,
                  e.priority, e.slug
         limit 1
      `;
      return row ? ({ ...row, segment: row.segment ?? undefined } as Experiment) : null;
    },
    async claim({ experimentId, runKey, runDay }) {
      // "not exists" stops a re-delivered slot from picking the next experiment.
      // A crashed run is closed as failed here, never resumed: its provider may have charged.
      const [row] = await sql`
        with abandoned as (
          update eval_results set status = 'failed', finished_at = now()
           where workspace_id = ${workspaceId}::uuid and status = 'running'
             and started_at < now() - interval '1 hour'
        )
        insert into eval_results (workspace_id, experiment_id, run_key, run_day, status)
        select ${workspaceId}::uuid, ${experimentId}::uuid, ${runKey}, ${runDay}::date, 'running'
         where not exists (
           select 1 from eval_results where workspace_id = ${workspaceId}::uuid and run_key = ${runKey}
         )
        on conflict (experiment_id, run_key) do nothing
        returning id
      `;
      return (row?.id as string | undefined) ?? null;
    },
    async finish(resultId, record) {
      await sql`
        update eval_results
           set status = ${record.status}, n = ${record.n}, baseline = ${record.baseline},
               variant = ${record.variant}, delta = ${record.delta}, verdict = ${record.verdict},
               critical_regressions = ${record.criticalRegressions},
               details = ${JSON.stringify(record.details)}::jsonb,
               cost_usd = ${record.costUsd}, finished_at = now()
         where workspace_id = ${workspaceId}::uuid and id = ${resultId}::uuid
      `;
    },
  };
}
