import { PostHog } from "posthog-node";

/**
 * PostHog capture for the Workers runtime (#15). `posthog-node` resolves its
 * `workerd` export to the edge build, which has no Node timers to flush with —
 * so every event uses `captureImmediate` and `flushAt: 1, flushInterval: 0`,
 * and the request's `waitUntil` keeps the send alive after the response.
 *
 * Env-gated: with no `POSTHOG_PROJECT_TOKEN` the module is a no-op and builds
 * no client. The token is a deploy-time secret (rule-2 checkpoint), so previews
 * and tests never reach PostHog Cloud.
 */
export type AnalyticsEnv = {
  POSTHOG_PROJECT_TOKEN?: string;
  POSTHOG_HOST?: string;
};

/** The slice of a Worker `ExecutionContext` analytics needs. */
export type AnalyticsCaptureContext = {
  waitUntil?(promise: Promise<unknown>): void;
};

export type AnalyticsProperties = Record<string, unknown>;

export type Analytics = {
  capture(
    event: string,
    distinctId: string,
    properties: AnalyticsProperties,
    context?: AnalyticsCaptureContext,
  ): void;
  isFeatureEnabled(flag: string, distinctId: string): Promise<boolean>;
};

const DEFAULT_HOST = "https://us.i.posthog.com";

/**
 * Anonymous workspace visitors have no user id, so the workspace is the
 * distinct id; signed-in requests pass the user id instead.
 */
export function anonymousDistinctId(workspaceId: string): string {
  return `workspace:${workspaceId}`;
}

export function createAnalytics(env: AnalyticsEnv): Analytics | null {
  const token = env.POSTHOG_PROJECT_TOKEN?.trim();
  if (!token) return null;

  const client = new PostHog(token, {
    host: env.POSTHOG_HOST?.trim() || DEFAULT_HOST,
    // No background flusher survives in workerd; send each event now.
    flushAt: 1,
    flushInterval: 0,
  });

  return {
    capture(event, distinctId, properties, context) {
      const pending = client
        .captureImmediate({ distinctId, event, properties })
        .catch((error: unknown) => {
          // Analytics must never fail a request.
          console.error(
            "[analytics] capture failed",
            event,
            error instanceof Error ? error.message : error,
          );
        });
      context?.waitUntil?.(pending);
    },
    async isFeatureEnabled(flag, distinctId) {
      const value = await client.getFeatureFlag(flag, distinctId);
      return value === true;
    },
  };
}

let cached: { key: string; analytics: Analytics | null } | null = null;

/** One client per isolate, rebuilt only when the token or host changes. */
export function getAnalytics(env: AnalyticsEnv): Analytics | null {
  const key = `${env.POSTHOG_PROJECT_TOKEN?.trim() ?? ""}|${env.POSTHOG_HOST?.trim() ?? ""}`;
  if (!cached || cached.key !== key) {
    cached = { key, analytics: createAnalytics(env) };
  }
  return cached.analytics;
}

/** Tests only. */
export function resetAnalyticsCache(): void {
  cached = null;
}

/**
 * Analytics for the current request. Reads `cloudflare:workers` lazily so the
 * Node test lane and route tests never load it; outside workerd this is a
 * no-op.
 */
export async function requestAnalytics(): Promise<{
  analytics: Analytics | null;
  context?: AnalyticsCaptureContext;
}> {
  try {
    const { env, ctx } = (await import("cloudflare:workers")) as unknown as {
      env: AnalyticsEnv;
      ctx?: AnalyticsCaptureContext;
    };
    return { analytics: getAnalytics(env), context: ctx };
  } catch {
    return { analytics: null };
  }
}
