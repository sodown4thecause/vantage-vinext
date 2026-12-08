/**
 * The Worker entry. vinext resolves `./worker/index.ts` ahead of its own
 * handler, so this file must hand HTTP requests to `vinext/server/fetch-handler`
 * or every page route 404s. Everything below that default export is an event
 * handler: cron ticks enqueue due scans, and the queue consumer runs one.
 *
 * One entry means one bundle: the scan code, Drizzle and the Neon client are
 * present once, with one set of credentials.
 *
 * Every event handler must hang off the default export: Cloudflare's queue
 * consumer registration validates the deployed script and cannot see named
 * exports, so a named-export `queue` fails to register with
 * "Queue handler is missing" (code 11001). The fetch handler itself is an
 * object ({ fetch(request, env, ctx) }), so its `fetch` method is lifted onto
 * the default export — wrapping the object itself would make `fetch` a
 * non-callable and every request would 500.
 */
import handler from "vinext/server/fetch-handler";

import {
  dispatchScanRun,
  enqueueDueScans,
  runScanJob,
  scanJobSchema,
  type JobEnv,
} from "@/lib/jobs/scan";
import {
  ANALYTICS_EVENTS,
  agentRunProperties,
} from "@/lib/analytics/events";
import {
  anonymousDistinctId,
  getAnalytics,
  type AnalyticsEnv,
} from "@/lib/analytics/posthog";

export default { fetch: handler.fetch, queue, scheduled };

// Declared for the `SCAN` workflow binding in cloudflare.config.ts.
export { ScanWorkspace } from "@/lib/jobs/scan-workflow";

type ScheduledController = { scheduledTime: number; cron: string };
type ExecutionContext = { waitUntil(promise: Promise<unknown>): void };
type Message<T> = { body: T; ack(): void; retry(): void };
type MessageBatch<T> = { queue: string; messages: Message<T>[] };

/**
 * Hourly tick. Each due workspace gets one durable run row and is handed to the
 * queue; if the queue binding is absent the run is still recorded, so the state
 * machine never depends on a binding existing.
 */
export async function scheduled(
  controller: ScheduledController,
  env: JobEnv,
  _ctx: ExecutionContext,
): Promise<void> {
  try {
    const result = await enqueueDueScans({
      now: new Date(controller.scheduledTime),
      dispatch: (job) => dispatchScanRun(job, env),
    });
    console.log(
      `[cron] due=${result.due} enqueued=${result.enqueued} queue=${result.dispatched.queue} workflow=${result.dispatched.workflow} none=${result.dispatched.none}`,
    );
  } catch (error) {
    // Throwing would mark the cron invocation failed without retrying it; the
    // next tick re-derives due workspaces from the database anyway.
    console.error(
      "[cron] tick failed",
      error instanceof Error ? error.message : "unknown error",
    );
  }
}

/**
 * Queue consumer. `runScanJob` is idempotent through its claim, so a redelivered
 * message is acknowledged after reporting `skipped`. A malformed message is
 * acknowledged too: retrying it would never succeed.
 */
export async function queue(
  batch: MessageBatch<unknown>,
  env: AnalyticsEnv = {},
  ctx?: ExecutionContext,
): Promise<void> {
  for (const message of batch.messages) {
    try {
      const job = scanJobSchema.safeParse(message.body);
      const analytics = getAnalytics(env);
      if (job.success) {
        analytics?.capture(
          ANALYTICS_EVENTS.agentRunStarted,
          anonymousDistinctId(job.data.workspaceId),
          agentRunProperties(job.data),
          ctx,
        );
      }
      const outcome = await runScanJob(message.body);
      if (job.success) {
        analytics?.capture(
          ANALYTICS_EVENTS.agentRunCompleted,
          anonymousDistinctId(job.data.workspaceId),
          agentRunProperties({ ...job.data, outcome: outcome.outcome }),
          ctx,
        );
      }
      console.log(`[scan] ${outcome.outcome}`);
      message.ack();
    } catch (error) {
      console.error(
        "[scan] message failed",
        error instanceof Error ? error.message : "unknown error",
      );
      message.retry();
    }
  }
}
