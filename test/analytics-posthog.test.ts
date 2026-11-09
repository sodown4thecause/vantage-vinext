import { beforeEach, describe, expect, it, vi } from "vitest";

const constructed = vi.fn();
const captureImmediate = vi.fn();
const getFeatureFlag = vi.fn();

vi.mock("posthog-node", () => ({
  PostHog: class {
    captureImmediate = captureImmediate;
    getFeatureFlag = getFeatureFlag;
    constructor(token: string, options: unknown) {
      constructed(token, options);
    }
  },
}));

import {
  anonymousDistinctId,
  createAnalytics,
  getAnalytics,
  resetAnalyticsCache,
  type AnalyticsCaptureContext,
} from "@/lib/analytics/posthog";
import {
  ANALYTICS_EVENTS,
  WORKSPACE_TABS,
  agentRunProperties,
  approvalDecisionProperties,
  pageVisitedProperties,
  workspaceOpenedProperties,
} from "@/lib/analytics/events";

const token = { POSTHOG_PROJECT_TOKEN: "phc_test_token" };

function context(): AnalyticsCaptureContext & { pending: Promise<unknown>[] } {
  const pending: Promise<unknown>[] = [];
  return { pending, waitUntil: (promise) => void pending.push(promise) };
}

beforeEach(() => {
  constructed.mockClear();
  captureImmediate.mockReset().mockResolvedValue(undefined);
  getFeatureFlag.mockReset();
  resetAnalyticsCache();
});

describe("createAnalytics", () => {
  it("is a no-op without POSTHOG_PROJECT_TOKEN", () => {
    expect(createAnalytics({})).toBeNull();
    expect(createAnalytics({ POSTHOG_PROJECT_TOKEN: "   " })).toBeNull();
    expect(constructed).not.toHaveBeenCalled();
  });

  it("flushes every event immediately so a terminating Worker does not drop it", () => {
    createAnalytics(token);
    expect(constructed).toHaveBeenCalledWith("phc_test_token", {
      host: "https://us.i.posthog.com",
      flushAt: 1,
      flushInterval: 0,
    });
  });

  it("honours POSTHOG_HOST", () => {
    createAnalytics({ ...token, POSTHOG_HOST: "https://eu.i.posthog.com" });
    expect(constructed).toHaveBeenCalledWith(
      "phc_test_token",
      expect.objectContaining({ host: "https://eu.i.posthog.com" }),
    );
  });
});

describe("capture", () => {
  it("passes the distinct id explicitly and hands the send to waitUntil", async () => {
    const analytics = createAnalytics(token)!;
    const ctx = context();

    analytics.capture("approval_granted", "user-1", { workspaceId: "ws-1" }, ctx);

    expect(captureImmediate).toHaveBeenCalledWith({
      distinctId: "user-1",
      event: "approval_granted",
      properties: { workspaceId: "ws-1" },
    });
    expect(ctx.pending).toHaveLength(1);
    await Promise.all(ctx.pending);
  });

  it("does not throw when the send fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    captureImmediate.mockRejectedValue(new Error("network down"));
    const analytics = createAnalytics(token)!;
    const ctx = context();

    analytics.capture("page_visited", anonymousDistinctId("ws-1"), {}, ctx);
    await expect(Promise.all(ctx.pending)).resolves.toBeDefined();

    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });
});

describe("feature flags", () => {
  it("normalises the flag value to a boolean", async () => {
    const analytics = createAnalytics(token)!;

    getFeatureFlag.mockResolvedValue(true);
    expect(await analytics.isFeatureEnabled("new-lane", "user-1")).toBe(true);

    getFeatureFlag.mockResolvedValue("variant");
    expect(await analytics.isFeatureEnabled("new-lane", "user-1")).toBe(false);

    getFeatureFlag.mockResolvedValue(undefined);
    expect(await analytics.isFeatureEnabled("new-lane", "user-1")).toBe(false);
    expect(getFeatureFlag).toHaveBeenCalledWith("new-lane", "user-1");
  });
});

describe("getAnalytics", () => {
  it("reuses one client per token/host and rebuilds when either changes", () => {
    expect(getAnalytics(token)).not.toBeNull();
    expect(getAnalytics(token)).toBe(getAnalytics(token));
    expect(constructed).toHaveBeenCalledTimes(1);

    getAnalytics({ ...token, POSTHOG_HOST: "https://eu.i.posthog.com" });
    expect(constructed).toHaveBeenCalledTimes(2);
  });
});

describe("event payloads", () => {
  it("describes a workspace open with every lane", () => {
    expect(workspaceOpenedProperties("ws-1")).toEqual({
      workspaceId: "ws-1",
      tabs: [...WORKSPACE_TABS],
    });
  });

  it("names the visited route", () => {
    expect(pageVisitedProperties("/workspace/seo", "ws-1")).toEqual({
      routePath: "/workspace/seo",
      workspaceId: "ws-1",
    });
  });

  it("carries the decision and the approval it decided", () => {
    const properties = approvalDecisionProperties({
      workspaceId: "ws-1",
      approvalId: "ap-1",
      provider: "dataforseo",
      action: "serp_snapshot",
      estimateUsd: 0.05,
      decision: "deny",
    });
    expect(properties).toMatchObject({
      decision: "deny",
      provider: "dataforseo",
      estimateUsd: 0.05,
    });
  });

  it("defaults the agent class to the scan owner and omits an unknown outcome", () => {
    expect(agentRunProperties({ workspaceId: "ws-1", runId: "run-1" })).toEqual({
      workspaceId: "ws-1",
      runId: "run-1",
      agent: "GtmCollectorAgent",
    });
    expect(
      agentRunProperties({ workspaceId: "ws-1", runId: "run-1", outcome: "failed" }),
    ).toMatchObject({ outcome: "failed" });
  });

  it("uses the documented event names", () => {
    expect(ANALYTICS_EVENTS).toMatchObject({
      workspaceOpened: "workspace_opened",
      pageVisited: "page_visited",
      agentRunStarted: "agent_run_started",
      agentRunCompleted: "agent_run_completed",
      approvalRequested: "approval_requested",
      approvalGranted: "approval_granted",
      approvalDenied: "approval_denied",
    });
  });
});
