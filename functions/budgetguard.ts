import { neon } from "@neondatabase/serverless";
import { recordExternalSpend } from "@/lib/experiments/external-spend";
import { scheduled } from "./schedule";

/**
 * Hourly: counts live scan and DataForSEO spend against the same daily limits.
 * A stopped provider is refused to experiments; live scans keep their own gate.
 */
export default scheduled("budget-guard", async ({ scheduledAt }) => {
  const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
  const url = process.env.DATABASE_URL;
  if (!url || !workspace || !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)) {
    throw new Error("Missing budget guard configuration");
  }
  const day = scheduledAt.slice(0, 10);
  return { ok: true, day, ...(await recordExternalSpend(neon(url), workspace, day)) };
});
