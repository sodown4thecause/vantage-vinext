import { describe, expect, it, vi } from "vitest";
import {
  isWorkflowKey,
  routeWorkflowStart,
  WORKFLOWS,
  WORKFLOW_KEYS,
} from "@/lib/workflows/catalog";

/**
 * The three workflow entry points (one workspace, three job questions — Liam,
 * 2 Dec 2026). Pins: exactly three keys; job-phrased questions with no lane
 * jargon (users never need to know what SEO/GEO/GTM mean); honest statuses
 * (GTM and content are live); and the one routing decision the HTTP route and
 * the orchestrator DO share.
 */
describe("the workflow catalog", () => {
  it("pins the three workflows, their questions and their honest statuses", () => {
    expect(WORKFLOW_KEYS).toEqual(["gtm", "visibility", "content"]);
    expect(WORKFLOWS).toEqual([
      expect.objectContaining({
        key: "gtm",
        status: "live",
        question: "Who's asking for what I sell right now?",
      }),
      expect.objectContaining({
        key: "visibility",
        status: "pending_specialist",
        question: "Where do Google and ChatGPT send people instead of you?",
      }),
      expect.objectContaining({
        key: "content",
        status: "live",
        question: "What should I publish this week?",
      }),
    ]);
  });

  it("never shows lane jargon in the questions", () => {
    for (const workflow of WORKFLOWS) {
      expect(workflow.question, workflow.key).not.toMatch(/\b(SEO|GEO|GTM)\b/);
    }
  });

  it("carries a user-facing action note for every workflow", () => {
    for (const workflow of WORKFLOWS) {
      expect(workflow.action.trim().length, workflow.key).toBeGreaterThan(0);
    }
  });
});

describe("isWorkflowKey", () => {
  it("accepts exactly the three keys", () => {
    for (const key of ["gtm", "visibility", "content"] as const) {
      expect(isWorkflowKey(key), key).toBe(true);
    }
  });

  it("rejects lane words, garbage and non-strings", () => {
    for (const value of ["seo", "geo", "vibes", "", null, undefined, 42, {}]) {
      expect(isWorkflowKey(value), String(value)).toBe(false);
    }
  });
});

const queuedScan = {
  ok: true, workflow: "gtm", outcome: "dispatched", action: "first-scan", scan: { status: "queued" },
} as const;

describe("routeWorkflowStart — the one routing decision", () => {
  it("dispatches the live GTM workflow through the scan seam", async () => {
    const startFirstScan = vi.fn(async () => queuedScan);
    const result = await routeWorkflowStart(
      { workspaceId: "ws-1", workflow: "gtm" },
      { startFirstScan, recommendContent: vi.fn() },
    );
    expect(result).toEqual({
      ok: true,
      workflow: "gtm",
      outcome: "dispatched",
      action: "first-scan",
      scan: { status: "queued" },
    });
    expect(startFirstScan).toHaveBeenCalledTimes(1);
    expect(startFirstScan).toHaveBeenCalledWith("ws-1");
  });

  it.each(["visibility"] as const)(
    "answers %s honestly without dispatching anything",
    async (workflow) => {
      const startFirstScan = vi.fn(async () => queuedScan);
      const result = await routeWorkflowStart(
        { workspaceId: "ws-1", workflow },
        { startFirstScan, recommendContent: vi.fn() },
      );
      if (!result.ok || result.outcome !== "pending_specialist") {
        throw new Error(`expected a pending_specialist outcome, got ${JSON.stringify(result)}`);
      }
      expect(result.workflow).toBe(workflow);
      expect(result.note.trim().length).toBeGreaterThan(0);
      expect(startFirstScan).not.toHaveBeenCalled();
    },
  );

  it("rejects unknown workflow keys without dispatching", async () => {
    const startFirstScan = vi.fn(async () => queuedScan);
    const result = await routeWorkflowStart(
      { workspaceId: "ws-1", workflow: "vibes" },
      { startFirstScan, recommendContent: vi.fn() },
    );
    expect(result).toEqual({ ok: false, error: "invalid_workflow" });
    expect(startFirstScan).not.toHaveBeenCalled();
  });
});
