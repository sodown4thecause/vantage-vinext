import type { ToolSet } from "ai";
import { describe, expect, it, vi } from "vitest";

import { memoryApprovalStore } from "@/lib/chat/approval-store";
import { memoryProfileStore } from "@/lib/chat/profile-store";
import { createChatTools } from "@/lib/chat/tools";
import { refreshSearchConsole } from "@/lib/integrations/google-search-console/sync";

const WS = "11111111-1111-4111-8111-111111111111";
const now = () => new Date("2026-12-31T12:00:00Z");

describe("refreshSearchConsole", () => {
  const refresh = async (newest: string | null, site: string | null = "sc-domain:acme.dev") => {
    const sync = vi.fn(async () => ({ ok: true as const, rows: 1, snapshotsSaved: true }));
    await refreshSearchConsole(WS, "u", { selected: async () => site, newest: async () => newest, sync, now });
    return sync;
  };

  it("copies new numbers when the stored ones are a week behind what Google has", async () => {
    expect(await refresh("2026-12-21")).toHaveBeenCalledWith(WS, "u");
  });

  it("copies them when a property is chosen and nothing is stored for it", async () => {
    expect(await refresh(null)).toHaveBeenCalledWith(WS, "u");
  });

  it("does nothing while they are recent, or when no property is chosen", async () => {
    expect(await refresh("2026-12-22")).not.toHaveBeenCalled();
    expect(await refresh(null, null)).not.toHaveBeenCalled();
  });

  it("never throws", async () => {
    await expect(refreshSearchConsole(WS, "u", { selected: async () => "s", newest: async () => { throw new Error("down"); }, now })).resolves.toBeUndefined();
  });
});

describe("business_question", () => {
  it("refreshes only for questions that read Search Console, before the report", async () => {
    const order: string[] = [];
    const tools: ToolSet = await createChatTools({
      lane: "gtm", profileStore: memoryProfileStore, approvalStore: memoryApprovalStore,
      refreshSearchConsole: async (workspaceId, userId) => { order.push(`refresh ${workspaceId} ${userId}`); },
      questionReport: async ({ question }) => { order.push(question); return {} as never; },
    });
    const ask = (question: string) =>
      (tools.business_question as unknown as { execute: (i: unknown, o: unknown) => Promise<unknown> })
        .execute({ question }, { toolCallId: "c", messages: [], context: { workspaceId: WS, userId: "u" } });
    for (const question of ["content_decay", "ai_presence", "overview_exposure", "kill_criteria"]) await ask(question);
    const did = `refresh ${WS} u`;
    expect(order).toEqual([did, "content_decay", "ai_presence", did, "overview_exposure", did, "kill_criteria"]);
  });
});
