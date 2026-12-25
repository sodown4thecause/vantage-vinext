import { neon } from "@neondatabase/serverless";
import {
  ALTERNATE_DECISION_MODEL,
  resolveDecisionModelId,
} from "@/lib/ai/decision";
import {
  calibrateDecisionLabels,
  parseMinN,
  parseTargetPrecision,
  type GateCalibrationRow,
} from "@/lib/gate/thresholds";
import { scheduled } from "./schedule";

/**
 * Learning loop #196: nightly calibration of per-question gate thresholds.
 * Reads labelled gate calls from the decision_labels view, picks cutoffs that
 * keep surfaced-then-skipped under the precision target (minimum n required),
 * and stores the active rows in gate_thresholds. Report is counts/rates only.
 */
export default scheduled("nightly-calibrate", async () => {
  const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
  const url = process.env.DATABASE_URL;
  if (
    !url ||
    !workspace ||
    !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)
  ) {
    throw new Error("Missing calibrate configuration");
  }
  const sql = neon(url);
  const rows = (await sql`
    select thread_key as "threadKey",
           platform,
           model_id as "modelId",
           probabilities,
           verdict,
           positive,
           skip_reason as "skipReason",
           called_at as "calledAt"
      from decision_labels
     where workspace_id = ${workspace}
       and positive is not null
       and called_at >= now() - interval '90 days'
     order by called_at desc
     limit 10000
  `) as GateCalibrationRow[];
  const report = calibrateDecisionLabels(rows, {
    targetPrecision: parseTargetPrecision(process.env.VANTAGE_GATE_TARGET_PRECISION),
    minN: parseMinN(process.env.VANTAGE_GATE_MIN_N),
    primaryModelId: resolveDecisionModelId(undefined, process.env),
    alternateModelId:
      process.env.VANTAGE_GATE_SHADOW_MODEL?.trim() || ALTERNATE_DECISION_MODEL,
  });
  for (const threshold of report.thresholds) {
    if (!threshold.stored) {
      // Below min n: clear any old active row so the runtime falls back to 0.5.
      await sql`
        update gate_thresholds
           set active = false
         where workspace_id = ${workspace}
           and model_id = ${threshold.modelId}
           and platform = ${threshold.platform}
           and question = ${threshold.question}
           and active
      `;
      continue;
    }
    await sql`
      with deactivated as (
        update gate_thresholds
           set active = false
         where workspace_id = ${workspace}
           and model_id = ${threshold.modelId}
           and platform = ${threshold.platform}
           and question = ${threshold.question}
           and active
      )
      insert into gate_thresholds
        (workspace_id, model_id, platform, question, threshold, sample_size, brier, active)
      values
        (${workspace}, ${threshold.modelId}, ${threshold.platform}, ${threshold.question},
         ${threshold.threshold}, ${threshold.sampleSize}, ${threshold.brier}, true)
    `;
  }
  return {
    ok: true,
    n: report.n,
    labelled: report.labelled,
    minN: report.minN,
    targetPrecision: report.targetPrecision,
    thresholds: report.thresholds.map((threshold) => ({
      modelId: threshold.modelId,
      platform: threshold.platform,
      question: threshold.question,
      threshold: threshold.threshold,
      sampleSize: threshold.sampleSize,
      brier: threshold.brier,
    })),
    brierByModel: report.brierByModel,
    agreement: report.agreement,
  };
});
