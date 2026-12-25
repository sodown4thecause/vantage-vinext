import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { FAKE_FOUNDERS } from "@/lib/workspaces/fake-founders";
import {
  buildFakeWorkspacePlans,
  deterministicUuid,
} from "@/lib/workspaces/fake-seed";
import { splitForThread } from "@/lib/exemplars/store";
import { parseGateProbabilities, isGateUncertain } from "@/lib/gate/active-learning";

const UUID = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/;

describe("fake founder workspaces", () => {
  it("covers the top 10 tool categories with unique fictional founders", () => {
    expect(FAKE_FOUNDERS).toHaveLength(10);
    expect(new Set(FAKE_FOUNDERS.map((f) => f.slug)).size).toBe(10);
    const categories = FAKE_FOUNDERS.map((f) => f.category.toLowerCase()).join(" ");
    for (const keyword of [
      "gtm", "marketing", "observability", "task management",
      "security", "code review", "incident", "api testing",
      "documentation", "database",
    ]) {
      expect(categories).toContain(keyword);
    }
    for (const founder of FAKE_FOUNDERS) {
      expect(founder.founderName).toMatch(/^[A-Z][a-z]+ [A-Z][a-z]+$/);
      expect(founder.topics.length).toBeGreaterThanOrEqual(3);
      expect(founder.competitors.length).toBeGreaterThanOrEqual(3);
      expect(founder.website).toMatch(/^https:\/\/[a-z]+\.example\.test$/);
      expect(founder.product.length).toBeGreaterThan(10);
    }
  });

  it("builds deterministic, idempotent plans with no engagement metrics", () => {
    const a = buildFakeWorkspacePlans();
    const b = buildFakeWorkspacePlans();
    expect(a).toEqual(b);
    expect(new Set(a.map((plan) => plan.workspace.slug)).size).toBe(10);
    expect(new Set(a.map((plan) => plan.workspace.id)).size).toBe(10);
    expect(new Set(a.map((plan) => plan.user.email)).size).toBe(10);
    expect(a.every((plan) => UUID.test(plan.workspace.id))).toBe(true);
    expect(deterministicUuid("same")).toBe(deterministicUuid("same"));
    expect(deterministicUuid("same")).not.toBe(deterministicUuid("other"));
    for (const plan of a) {
      expect(plan.workspace.slug).toBe(`fake-${plan.founder.slug}`);
      expect(plan.context.topics).toEqual(plan.founder.topics);
      expect(plan.threads).toHaveLength(2);
      expect(plan.threads.every((thread) => thread.mocked === true)).toBe(true);
      expect(plan.threads.every((thread) => thread.url.startsWith("https://example.test/"))).toBe(true);
      expect(plan.picks).toHaveLength(2);
      expect(plan.decisions).toHaveLength(1);
      expect(JSON.stringify(plan)).not.toMatch(/"(upvotes|likes|views|followers)"/);
    }
  });

  it("seeds one uncertain pick for Help the gate and train-split, consented exemplars", () => {
    for (const plan of buildFakeWorkspacePlans()) {
      const first = plan.picks[0]!;
      const second = plan.picks[1]!;
      expect(isGateUncertain(parseGateProbabilities(first.gateRationale))).toBe(true);
      expect(isGateUncertain(parseGateProbabilities(second.gateRationale))).toBe(false);
      expect(plan.exemplars).toHaveLength(2);
      for (const exemplar of plan.exemplars) {
        expect(exemplar.split).toBe("train");
        expect(splitForThread(exemplar.community, exemplar.threadId)).toBe("train");
        expect(exemplar.consent).toEqual({ consentToStore: true, useForLearning: true });
        expect(exemplar.status).toBe("saved");
      }
      expect(plan.exemplars.map((exemplar) => exemplar.targetStage).sort()).toEqual(["brief", "gate"]);
      expect(plan.exemplars.find((exemplar) => exemplar.targetStage === "gate")?.judgment).toBe("no_reply");
    }
  });

  it("documents the Firecrawl research and a seed script", () => {
    const doc = readFileSync(
      "docs/research/2026-12-25-dev-tool-launch-landscape.md",
      "utf8",
    );
    expect(doc).toContain("Firecrawl");
    expect(doc).toContain("https://www.reo.dev/blog/ai-powered-devgtm-for-developer-first-companies");
    expect(doc).toContain("https://blog.logrocket.com/ai-code-review-tools-2026/");
    expect(doc).toContain("fake-signalloom");
    expect(readFileSync("scripts/seed-fake-workspaces.ts", "utf8")).toContain("seed-fake-workspaces");
  });
});
