import { beforeEach, describe, expect, it } from "vitest";

import {
  cleanProfilePatch,
  isProfileComplete,
  profilePromptBlock,
  seoDefaults,
  type WorkspaceProfile,
} from "@/lib/chat/profile";
import {
  getProfileStore,
  memoryProfileStore,
  resetMemoryProfileStore,
} from "@/lib/chat/profile-store";

const fullProfile: WorkspaceProfile = {
  product: "Tracker",
  audience: "Ops leads",
  competitors: ["Acme", "Globex"],
  communities: ["r/ops"],
  topics: ["monitoring"],
  website: "https://example.com",
  market: "us",
  updatedAt: "2026-12-17T00:00:00.000Z",
};

describe("profile helpers", () => {
  it("cleans a profile patch", () => {
    expect(
      cleanProfilePatch({
        product: "  Tracker ",
        audience: "",
        competitors: [" Acme ", "", "Acme"],
        website: " https://example.com ",
      }),
    ).toEqual({
      product: "Tracker",
      competitors: ["Acme"],
      website: "https://example.com",
    });
  });

  it("decides profile completeness from product and audience", () => {
    expect(isProfileComplete(null)).toBe(false);
    expect(
      isProfileComplete({ ...fullProfile, product: "", audience: "Ops leads" }),
    ).toBe(false);
    expect(
      isProfileComplete({ ...fullProfile, product: "Tracker", audience: "  " }),
    ).toBe(false);
    expect(
      isProfileComplete({
        ...fullProfile,
        product: "Tracker",
        audience: "Ops leads",
      }),
    ).toBe(true);
  });

  it("renders a prompt block from a profile", () => {
    const block = profilePromptBlock(fullProfile);
    for (const value of [
      "Tracker",
      "Ops leads",
      "Acme",
      "r/ops",
      "monitoring",
      "https://example.com",
      "us",
      "2026-12-17T00:00:00.000Z",
    ]) {
      expect(block).toContain(value);
    }
    expect(block).toContain("Updated at");
  });

  it("renders a not-set prompt block with onboarding instruction for null", () => {
    const block = profilePromptBlock(null);
    expect(block).toContain("not set");
    expect(block.toLowerCase()).toContain("onboarding");
  });

  it("derives SEO defaults from website and market", () => {
    expect(
      seoDefaults({ ...fullProfile, website: "https://example.com", market: "us" }),
    ).toEqual({ site: "https://example.com", market: "us" });
    expect(seoDefaults(null)).toEqual({});
    expect(
      seoDefaults({
        ...fullProfile,
        website: "",
        market: null,
      }),
    ).toEqual({});
  });
});

describe("memory profile store", () => {
  beforeEach(() => {
    resetMemoryProfileStore();
  });

  it("merges patches per workspace and keeps existing fields", async () => {
    const wsA = "ws-a";
    const wsB = "ws-b";

    await memoryProfileStore.merge(wsA, { product: "X" });
    const merged = await memoryProfileStore.merge(wsA, { audience: "Y" });
    expect(merged.product).toBe("X");
    expect(merged.audience).toBe("Y");
    expect(merged.competitors).toEqual([]);
    expect(merged.updatedAt).not.toBeNull();

    const kept = await memoryProfileStore.merge(wsA, { product: "" });
    expect(kept.product).toBe("X");

    expect(await memoryProfileStore.get(wsB)).toBeNull();
    expect((await memoryProfileStore.get(wsA))?.product).toBe("X");
  });

  it("clears state on reset", async () => {
    await memoryProfileStore.merge("ws-a", { product: "X" });
    resetMemoryProfileStore();
    expect(await memoryProfileStore.get("ws-a")).toBeNull();
  });

  it("returns the memory store when memory backend is selected", () => {
    const previous = process.env.VANTAGE_INTERVIEW_BACKEND;
    process.env.VANTAGE_INTERVIEW_BACKEND = "memory";
    try {
      expect(getProfileStore()).toBe(memoryProfileStore);
    } finally {
      if (previous === undefined) delete process.env.VANTAGE_INTERVIEW_BACKEND;
      else process.env.VANTAGE_INTERVIEW_BACKEND = previous;
    }
  });
});
