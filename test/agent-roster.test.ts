import { describe, expect, it } from "vitest";
import {
  AGENT_ENGINE_PACKAGES,
  AGENT_ROSTER,
  durableObjectBindings,
  implementedRoster,
  plannedRoster,
  rosterByTab,
} from "@/lib/agents/roster";
import pkg from "../package.json";

describe("agent roster (ADR Section 1 + 8)", () => {
  it("names owning agents for all four tabs plus shared infrastructure", () => {
    for (const tab of ["GTM", "SEO", "GEO", "Content"] as const) {
      expect(rosterByTab(tab).length, tab).toBeGreaterThan(0);
    }
    expect(rosterByTab("Shared").map(e => e.className)).toContain("WorkspaceOrchestratorAgent");
    expect(rosterByTab("Shared").map(e => e.className)).toContain("KnowledgeBaseAgent");
    expect(rosterByTab("Shared").map(e => e.className)).toContain("NotificationsAgent");
  });

  it("covers the full ADR Section 1 roster", () => {
    const names = AGENT_ROSTER.map(e => e.className);
    for (const required of [
      "WorkspaceOrchestratorAgent", "UrlOnboardingAgent", "GtmCollectorAgent",
      "FiveSignalScorerAgent", "MorningDigestAgent", "SeoResearchAgent",
      "ChatGptGeoAgent", "PerplexityGeoAgent", "AiOverviewsGeoAgent",
      "BlogDraftAgent", "SocialDraftAgent", "OutreachAgent",
      "KnowledgeBaseAgent", "NotificationsAgent",
    ]) {
      expect(names).toContain(required);
    }
    expect(new Set(names).size).toBe(names.length); // no duplicates
  });

  it("Slice 7 implements the scan pipeline + orchestrator, planned rest is named", () => {
    expect(implementedRoster().map(e => e.className).sort()).toEqual([
      "FiveSignalScorerAgent", "GtmCollectorAgent", "MorningDigestAgent", "WorkspaceOrchestratorAgent",
    ]);
    expect(plannedRoster().length).toBe(AGENT_ROSTER.length - 4);
    // SEO and GEO stay separate owning agents even though both ride the router.
    expect(rosterByTab("SEO").map(e => e.className)).toEqual(["SeoResearchAgent"]);
    expect(rosterByTab("GEO")).toHaveLength(3);
  });

  it("binding names are unique and wrangler-shaped (checkpoint list, not config)", () => {
    const bindings = durableObjectBindings();
    expect(bindings).toHaveLength(4);
    expect(new Set(bindings.map(b => b.name)).size).toBe(bindings.length);
    for (const binding of durableObjectBindings(AGENT_ROSTER)) {
      expect(binding).toEqual({ name: expect.stringMatching(/^[A-Z_]+$/), class_name: expect.any(String) });
    }
  });

  it("engine packages are pinned exactly and match package.json", () => {
    for (const [name, version] of Object.entries(AGENT_ENGINE_PACKAGES)) {
      expect(/^\d+\.\d+\.\d+$/.test(version), name).toBe(true);
      expect(pkg.dependencies[name as keyof typeof pkg.dependencies]).toBe(version);
    }
    // ADR pinning rule: agents >= 0.33 against Pi 1.5.
    expect(AGENT_ENGINE_PACKAGES.agents).toBe("0.33.0");
    expect(AGENT_ENGINE_PACKAGES["@earendil-works/pi-durable"]).toBe("1.5.0");
  });
});
