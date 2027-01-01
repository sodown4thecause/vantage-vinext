import type { NeonQueryFunction } from "@neondatabase/serverless";
import type { BudgetStore } from "./types";

type Sql = NeonQueryFunction<false, false>;

/** Backs the daily budget with provider_budget_days (migration 0019). */
export function createNeonBudgetStore(sql: Sql, workspaceId: string): BudgetStore {
  return {
    async reserve(provider, day, units, limit) {
      // The insert path has no row to check, so a first charge is checked here.
      if (units > limit) return false;
      const rows = await sql`
        insert into provider_budget_days as budget
          (workspace_id, provider, day, limit_units, reserved, updated_at)
        values (${workspaceId}::uuid, ${provider}, ${day}::date, ${limit}::numeric, ${units}::numeric, now())
        on conflict (workspace_id, provider, day) do update
          set reserved = budget.reserved + excluded.reserved,
              limit_units = excluded.limit_units,
              updated_at = now()
          where budget.stopped_at is null
            and budget.reserved + budget.external + excluded.reserved <= excluded.limit_units
        returning reserved
      `;
      return rows.length === 1;
    },
    async adjust(provider, day, delta) {
      await sql`
        update provider_budget_days
           set reserved = greatest(0, reserved + ${delta}::numeric), updated_at = now()
         where workspace_id = ${workspaceId}::uuid
           and provider = ${provider}
           and day = ${day}::date
      `;
    },
  };
}
