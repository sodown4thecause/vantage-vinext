import { neon } from "@neondatabase/serverless";
import { createNeonBudgetStore } from "@/lib/experiments/budget-store";
import { evaluate } from "@/lib/experiments/evaluators";
import { createNeonExperimentStore } from "@/lib/experiments/experiment-store";
import { recordExternalSpend } from "@/lib/experiments/external-spend";
import { createNeonPorts } from "@/lib/experiments/ports";
import { runNext } from "@/lib/experiments/runner";
import { scheduled } from "./schedule";

/** One experiment per two-hourly slot. Records a result; changes no behaviour. */
export default scheduled("experiment-runner", async ({ scheduledAt }) => {
  const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
  const url = process.env.DATABASE_URL;
  if (!url || !workspace || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)) {
    throw new Error("Missing experiment runner configuration");
  }
  const sql = neon(url);
  const day = scheduledAt.slice(0, 10);
  // Slots run at 01:40, 03:40 ... 19:40 UTC, numbered 0 to 9.
  const slot = Math.floor(Number(scheduledAt.slice(11, 13)) / 2);
  await recordExternalSpend(sql, workspace, day);
  const run = await runNext({
    day,
    index: slot,
    store: createNeonExperimentStore(sql, workspace),
    budgetStore: createNeonBudgetStore(sql, workspace),
    ports: (experiment, meter) => createNeonPorts({
      sql, workspaceId: workspace, meter, experimentId: experiment.id, day,
      tregToken: process.env.TREG_TOKEN,
    }),
    evaluate,
  });
  return { ok: !run.claimed || run.status !== "failed", day, slot, ...run };
});
