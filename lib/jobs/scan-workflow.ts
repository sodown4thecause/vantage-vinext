import { WorkflowEntrypoint } from "cloudflare:workers";
import type { WorkflowEvent, WorkflowStep } from "cloudflare:workers";

import {
  claimScanRun,
  executeScan,
  finishScanRun,
  failScanRun,
  scanJobSchema,
  type ScanJob,
} from "./scan";

type WorkflowEnv = Record<string, unknown>;

/**
 * Durable form of the same job the queue consumer runs. Steps are the retry
 * boundary: a failed scan step retries, while the claim step is idempotent
 * because it is one conditional UPDATE, so a replayed step cannot scan twice.
 *
 * Config-only in this slice: `exports.ScanWorkspace` in cloudflare.config.ts
 * declares it, and no instance is created without deploying.
 */
export class ScanWorkspace extends WorkflowEntrypoint<WorkflowEnv, ScanJob> {
  async run(event: WorkflowEvent<ScanJob>, step: WorkflowStep) {
    const job = scanJobSchema.parse(event.payload);

    const claimed = await step.do("claim", async () => {
      const row = await claimScanRun(job.runId);
      return row ? { workspaceId: row.workspaceId } : null;
    });
    if (!claimed) return { outcome: "skipped" as const };
    // Same binding rule as the queue consumer: the claim owns the workspace.
    if (claimed.workspaceId !== job.workspaceId) {
      await step.do("mismatch", async () =>
        failScanRun(job.runId, new Error("scan job workspace mismatch")),
      );
      return { outcome: "skipped" as const, reason: "workspace_mismatch" as const };
    }

    try {
      const result = await step.do("scan", async () =>
        executeScan({ runId: job.runId, workspaceId: claimed.workspaceId }),
      );
      await step.do("finish", async () =>
        finishScanRun(job.runId, result),
      );
      return { outcome: result.status };
    } catch (error) {
      await step.do("fail", async () => failScanRun(job.runId, error));
      throw error;
    }
  }
}
