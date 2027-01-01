import { beforeEach, describe, expect, it, vi } from "vitest";

import { memoryMessageStore, resetMemoryMessageStore } from "@/lib/chat/message-store";
import { memoryProfileStore, resetMemoryProfileStore } from "@/lib/chat/profile-store";
import { ResearchError } from "@/lib/onboarding/research";
import { readOnboarding, runResearch, submitAnswer } from "@/lib/onboarding/service";
import { dataAvailability, memoryOnboardingStore, onboardingGate, resetMemoryOnboarding } from "@/lib/onboarding/store";
import { listMemoryEvidence, resetMemoryEvidence } from "@/lib/rag/ingest";
import type { ResearchDraft } from "@/lib/onboarding/types";

const DEV = "00000000-0000-4000-8000-000000000001";
const WS = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const draft: ResearchDraft = {
  product: "DRAFT-ONLY product", category: "c", audience: "a", positioning: "p",
  competitors: [], topics: [], communities: [], sources: [{ url: "https://acme.dev/", title: "Acme" }],
};
const confirm = {
  step: "confirm", product: "Acme finds threads", category: "GTM", audience: "Founders", positioning: "Evidence first",
  competitors: [{ name: "Rival", url: "https://rival.com/", difference: "Manual" }], topics: ["launch"], communities: ["r/SaaS"],
};
const live = (ws: string) => listMemoryEvidence(ws).filter((row) => !row.expiresAt || row.expiresAt > new Date().toISOString());
const research = vi.fn(async () => ({ draft, pages: [{ url: "https://acme.dev/", title: "Acme", markdown: "Acme home page" }] }));
const site = { step: "website", website: "acme.dev" };

beforeEach(() => {
  vi.stubEnv("VANTAGE_BACKEND", "memory");
  vi.stubEnv("VANTAGE_ONBOARDING", "");
  resetMemoryOnboarding();
  resetMemoryProfileStore();
  resetMemoryEvidence();
  resetMemoryMessageStore();
  research.mockClear();
});

describe("onboarding service", () => {
  it("saves only confirmed facts to the profile and evidence, per workspace", async () => {
    await submitAnswer(WS, "u1", site);
    await runResearch(WS, { research });
    expect((await readOnboarding(WS)).research?.product).toBe("DRAFT-ONLY product");
    expect(await memoryProfileStore.get(WS)).toBeNull();
    expect(JSON.stringify(listMemoryEvidence(WS))).not.toContain("DRAFT-ONLY");
    expect(live(WS).map((row) => row.source)).toEqual(["website"]);

    await submitAnswer(WS, "u1", confirm);
    expect(await memoryProfileStore.get(WS)).toMatchObject({
      product: "Acme finds threads", audience: "Founders", competitors: ["Rival"], topics: ["launch"], communities: ["r/SaaS"], website: "https://acme.dev/",
    });
    await submitAnswer(WS, "u1", { step: "goal", goal: "first_users" });
    await submitAnswer(WS, "u1", { step: "places", places: ["reddit"] });
    await submitAnswer(WS, "u1", { step: "proof", proof: "40 interviews", offLimits: "revenue" });
    expect(live(WS).filter((row) => row.source === "onboarding").map((row) => row.externalId).sort())
      .toEqual(["competitors", "off-limits", "positioning", "profile", "proof"]);
    await submitAnswer(WS, "u1", { step: "proof" });
    expect(live(WS).map((row) => row.externalId)).not.toContain("proof");
    expect(await dataAvailability(WS)).toMatchObject({ competitors: true, proof: false });

    expect(listMemoryEvidence(OTHER)).toEqual([]);
    expect((await readOnboarding(OTHER)).answers).toEqual({});
    expect(await dataAvailability(OTHER)).toMatchObject({ competitors: false });
  });

  it("completes and leaves the frame in charge afterwards", async () => {
    for (const answer of [site, confirm, { step: "goal", goal: "first_users" }, { step: "places", places: ["x"] }, { step: "proof" }]) {
      await submitAnswer(WS, "u1", answer);
    }
    const gsc = { getSummary: vi.fn(async () => ({ connected: false, selectedSiteUrl: null, scopes: [], connectedAt: null })) };
    await expect(submitAnswer(WS, "u1", { step: "search_console", searchConsole: "connected" }, { gsc })).rejects.toMatchObject({ code: "not_connected" });
    expect(gsc.getSummary).toHaveBeenCalledWith(WS, "u1");
    await submitAnswer(WS, "u1", { step: "search_console", searchConsole: "skipped" });
    expect(await onboardingGate(WS)).not.toBeNull();
    const done = await submitAnswer(WS, "u1", { step: "capacity" });
    expect(done.completedAt).toBeTruthy();
    expect(await onboardingGate(WS)).toBeNull();
  });

  it("claims research once, limits it to three runs a day and recovers a stale run", async () => {
    await submitAnswer(WS, "u1", site);
    let release = () => {};
    const slow = vi.fn(() => new Promise<Awaited<ReturnType<typeof research>>>((resolve) => {
      release = () => resolve({ draft, pages: [] });
    }));
    const first = runResearch(WS, { research: slow });
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    expect((await runResearch(WS, { research })).status).toBe(409);
    expect((await readOnboarding(WS, { now: () => new Date(Date.now() + 6 * 60_000) })).researchStatus).toBe("failed");
    expect(await memoryOnboardingStore.claimResearch(WS, new Date(Date.now() + 6 * 60_000))).toBe(true);
    release();
    await first;
    // The older run lost its claim, so it cannot overwrite the newer one.
    expect((await memoryOnboardingStore.get(WS))?.researchStatus).toBe("running");

    await submitAnswer(OTHER, "u2", site);
    const fail = vi.fn(async () => { throw new ResearchError("nope"); });
    for (let run = 0; run < 3; run += 1) {
      expect(await runResearch(OTHER, { research: fail })).toMatchObject({ status: 200, message: "nope", state: { researchStatus: "failed" } });
    }
    expect((await runResearch(OTHER, { research: fail })).status).toBe(429);
    expect(fail).toHaveBeenCalledTimes(3);
  });

  it("drops a run whose website changed underneath it", async () => {
    await submitAnswer(WS, "u1", site);
    let release = () => {};
    const slow = vi.fn(() => new Promise<Awaited<ReturnType<typeof research>>>((resolve) => {
      release = () => resolve({ draft, pages: [{ url: "https://acme.dev/", title: "Acme", markdown: "old site" }] });
    }));
    const first = runResearch(WS, { research: slow });
    await vi.waitFor(() => expect(slow).toHaveBeenCalled());
    await submitAnswer(WS, "u1", { step: "website", website: "other.dev" });
    release();
    await first;
    expect(await readOnboarding(WS)).toMatchObject({ researchStatus: "idle", research: null });
    expect(live(WS)).toEqual([]);
  });

  it("retires pages of the old site when the website changes while they are saved", async () => {
    await submitAnswer(WS, "u1", site);
    const retireDocuments = vi.fn(async () => {});
    await runResearch(WS, {
      research, retireDocuments,
      ingest: (async () => { await submitAnswer(WS, "u1", { step: "website", website: "other.dev" }); }) as never,
    });
    expect(retireDocuments).toHaveBeenCalledWith(WS, "website", ["https://acme.dev/"]);
  });

  it("will not research without a website", async () => {
    expect((await runResearch(WS, { research })).status).toBe(409);
    expect(research).not.toHaveBeenCalled();
  });

  it("treats a finished profile or existing chat as onboarded", async () => {
    // The dev backend keeps today's workspace unless onboarding is switched on.
    expect(await onboardingGate(WS)).toBeNull();
    vi.stubEnv("VANTAGE_ONBOARDING", "on");
    expect(await onboardingGate(WS)).toMatchObject({ step: "website" });
    await memoryProfileStore.merge(WS, { product: "p", audience: "a" });
    expect(await onboardingGate(WS)).toBeNull();
    await memoryMessageStore.append(OTHER, [{ lane: "gtm", role: "user", parts: [] }]);
    expect(await onboardingGate(OTHER)).toBeNull();
  });
});

describe("onboarding routes", () => {
  const url = "https://vantage.test/api/workspace/onboarding";
  const post = (body: unknown, path = url) => new Request(path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });

  it("answers for the caller's workspace only, with strict bodies", async () => {
    const { GET, POST } = await import("@/app/api/workspace/onboarding/route");
    const researchRoute = await import("@/app/api/workspace/onboarding/research/route");
    expect((await GET(new Request(`${url}?workspaceId=nope`))).status).toBe(400);
    expect((await GET(new Request(`${url}?workspaceId=${OTHER}`))).status).toBe(403);
    expect((await POST(post({ workspaceId: OTHER, answer: site }))).status).toBe(403);
    expect((await researchRoute.POST(post({ workspaceId: OTHER }, `${url}/research`))).status).toBe(403);
    expect((await POST(post({ workspaceId: DEV, answer: site, extra: 1 }))).status).toBe(400);
    expect((await POST(post({ workspaceId: DEV, answer: { step: "website", website: "localhost" } }))).status).toBe(400);
    expect((await POST(post({ workspaceId: DEV, answer: confirm }))).status).toBe(409);
    expect((await researchRoute.POST(post({ workspaceId: DEV, website: "https://acme.dev" }, `${url}/research`))).status).toBe(400);
    expect((await researchRoute.POST(post({ workspaceId: DEV }, `${url}/research`))).status).toBe(409);

    const saved = await POST(post({ workspaceId: DEV, answer: site }));
    expect(saved.status).toBe(200);
    const read = await GET(new Request(`${url}?workspaceId=${DEV}`));
    expect(await read.json()).toMatchObject({ state: { step: "confirm", answers: { website: "https://acme.dev/" } }, gsc: { connected: false } });
    expect(read.headers.get("cache-control")).toBe("no-store");
  });
});

describe("editing a profile", () => {
  it("clears lists the founder emptied", async () => {
    await submitAnswer(WS, "u1", site);
    await submitAnswer(WS, "u1", confirm);
    await submitAnswer(WS, "u1", { ...confirm, competitors: [], topics: [], communities: [] });
    expect(await memoryProfileStore.get(WS)).toMatchObject({ product: "Acme finds threads", competitors: [], topics: [], communities: [] });
  });

  it("opens an older profile that never went through onboarding, ready to edit", async () => {
    await memoryProfileStore.merge(WS, { product: "Old product", audience: "Old buyer", competitors: ["Rival"], website: "https://old.dev/" });
    const state = await readOnboarding(WS);
    expect(state).toMatchObject({ step: "done", answers: { website: "https://old.dev/", confirmed: { product: "Old product", competitors: [{ name: "Rival" }] } } });
    await submitAnswer(WS, "u1", { step: "proof", proof: "40 interviews" });
    vi.stubEnv("VANTAGE_ONBOARDING", "on");
    expect(await onboardingGate(WS)).toBeNull();
    expect((await readOnboarding(WS)).answers.proof).toBe("40 interviews");
  });

  it("shows what the chat filled in later, so saving does not wipe it", async () => {
    await submitAnswer(WS, "u1", site);
    await submitAnswer(WS, "u1", { step: "later" });
    expect(await onboardingGate(WS)).toBeNull();
    await memoryProfileStore.merge(WS, { product: "p", audience: "a", competitors: ["Filled"] });
    expect((await readOnboarding(WS)).answers.confirmed?.competitors).toEqual([{ name: "Filled", url: "", difference: "" }]);
  });

  it("saves a website changed after the end to the profile", async () => {
    await memoryProfileStore.merge(WS, { product: "p", audience: "a", website: "https://old.dev/" });
    await submitAnswer(WS, "u1", { step: "website", website: "new.dev" });
    expect((await memoryProfileStore.get(WS))?.website).toBe("https://new.dev/");
  });
});
