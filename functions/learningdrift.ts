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
 * Learning loop #201: weekly drift report in Client Zero stats.
 * Counts and rates only: skip/use/edit rates with explicit denominators,
 * Jev vs OpenJev agreement, Brier per model, labelled count and active
 * thresholds. No thread text or ids enter the report or logs.
 */
export default scheduled(
  "weekly-learning-drift",
  async ({ start, end }) => {
    const workspace = process.env.CLIENT_ZERO_WORKSPACE_ID;
    const url = process.env.DATABASE_URL;
    if (
      !url ||
      !workspace ||
      !/^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(workspace)
    ) {
      throw new Error("Missing learning drift configuration");
    }
    const sql = neon(url);
    const [decisionRow] = await sql`
      select count(*)::int as total,
             count(*) filter (where action in ('use', 'edit', 'skip'))::int as labelled,
             count(*) filter (where action = 'use')::int as "use",
             count(*) filter (where action = 'edit')::int as edit,
             count(*) filter (where action = 'skip')::int as skip,
             count(*) filter (where action = 'not_for_me')::int as "notForMe"
        from thread_decisions
       where workspace_id = ${workspace}::uuid
         and updated_at >= ${start}::timestamptz
         and updated_at < ${end}::timestamptz
    `;
    const counts = ["total", "labelled", "use", "edit", "skip", "notForMe"];
    if (!decisionRow || !counts.every((key) => Number.isInteger(decisionRow[key]))) {
      throw new Error("Missing decision aggregate");
    }
    const labelRows = (await sql`
      select thread_key as "threadKey",
             platform,
             model_id as "modelId",
             probabilities,
             verdict,
             positive,
             skip_reason as "skipReason",
             called_at as "calledAt"
        from decision_labels
       where workspace_id = ${workspace}::uuid
         and positive is not null
         and called_at >= ${start}::timestamptz
         and called_at < ${end}::timestamptz
       order by called_at desc
       limit 10000
    `) as GateCalibrationRow[];
    const activeThresholds = await sql`
      select model_id as "modelId",
             platform,
             question,
             threshold,
             sample_size as "sampleSize",
             brier
        from gate_thresholds
       where workspace_id = ${workspace}::uuid
         and active
       order by model_id, platform, question
    `;
    const calibration = calibrateDecisionLabels(labelRows, {
      targetPrecision: parseTargetPrecision(process.env.VANTAGE_GATE_TARGET_PRECISION),
      minN: parseMinN(process.env.VANTAGE_GATE_MIN_N),
      primaryModelId: resolveDecisionModelId(undefined, process.env),
      alternateModelId:
        process.env.VANTAGE_GATE_SHADOW_MODEL?.trim() || ALTERNATE_DECISION_MODEL,
    });
    const labelled = decisionRow.labelled as number;
    const rate = (count: number) => (labelled > 0 ? count / labelled : null);
    const skipRate = rate(decisionRow.skip as number);
    const useRate = rate(decisionRow.use as number);
    const editRate = rate(decisionRow.edit as number);
    return {
      ok: true,
      windowStart: start,
      windowEnd: end,
      labelledCount: labelled,
      decisions: {
        total: decisionRow.total as number,
        labelled,
        use: decisionRow.use as number,
        edit: decisionRow.edit as number,
        skip: decisionRow.skip as number,
        notForMe: decisionRow.notForMe as number,
      },
      denominators: {
        labelledDecisions: labelled,
        agreementPairs: calibration.agreement.paired,
      },
      rates: { skip: skipRate, use: useRate, edit: editRate },
      skipRate,
      useRate,
      editRate,
      agreement: calibration.agreement,
      brierByModel: calibration.brierByModel,
      activeThresholds,
    };
  },
  { days: 7 },
);
