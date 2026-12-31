import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { GET } from "@/app/api/workspace/prompts/route";
import { memoryMessageStore, resetMemoryMessageStore } from "@/lib/chat/message-store";
import { loadSuggestedPrompts } from "@/lib/prompts/load";
import { DEV_WORKSPACE_ID } from "@/lib/workspace/access";

beforeEach(() => {
  vi.stubEnv("VANTAGE_BACKEND", "memory");
  resetMemoryMessageStore();
});
afterEach(() => vi.unstubAllEnvs());

const get = (query: string) => GET(new Request(`http://localhost/api/workspace/prompts?${query}`));

describe("GET /api/workspace/prompts", () => {
  it("returns prompts for an authorised workspace", async () => {
    const res = await get(`workspaceId=${DEV_WORKSPACE_ID}&lane=seo`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { prompts: unknown[] }).prompts.length).toBeGreaterThanOrEqual(3);
  });

  it("rejects bad input and other workspaces", async () => {
    expect((await get("workspaceId=nope&lane=seo")).status).toBe(400);
    expect((await get(`workspaceId=${DEV_WORKSPACE_ID}&lane=zzz`)).status).toBe(400);
    expect((await get("workspaceId=22222222-2222-4222-8222-222222222222&lane=seo")).status).toBe(403);
  });

  it("drops what the founder just asked and survives failing sources", async () => {
    const [first] = await loadSuggestedPrompts(DEV_WORKSPACE_ID, "gtm");
    await memoryMessageStore.append(DEV_WORKSPACE_ID, [{ lane: "gtm", role: "user", parts: [{ type: "text", text: first.prompt }] }]);
    const next = await loadSuggestedPrompts(DEV_WORKSPACE_ID, "gtm");
    expect(next.map((p) => p.prompt)).not.toContain(first.prompt);
    const broken = async () => { throw new Error("down"); };
    const fallback = await loadSuggestedPrompts(DEV_WORKSPACE_ID, "gtm", { profile: broken, onboarding: broken, availability: broken, recentUserTexts: broken });
    expect(fallback.length).toBeGreaterThanOrEqual(3);
  });
});
