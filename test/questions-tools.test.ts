import type { ToolSet, UIMessage } from "ai";
import { describe, expect, it, vi } from "vitest";

import { fitChatPayload, mergeChatMessages, toolStatusLines } from "@/lib/chat/messages";
import { buildChatSystemPrompt } from "@/lib/chat/prompt";
import { createChatToolApproval, createChatTools } from "@/lib/chat/tools";
import { memoryApprovalStore } from "@/lib/chat/approval-store";
import { memoryProfileStore } from "@/lib/chat/profile-store";
import { QUESTION_IDS } from "@/lib/questions/types";

const context = { workspaceId: "11111111-1111-4111-8111-111111111111", userId: "u" };
type Tool = { execute: (input: unknown, options: unknown) => Promise<any>; inputSchema: { safeParse: (v: unknown) => { success: boolean } } };
const run = (tools: ToolSet, name: string, input: unknown) => (tools[name] as unknown as Tool).execute(input, { toolCallId: "c", messages: [], context });
const build = (over: Partial<Parameters<typeof createChatTools>[0]> = {}) =>
  createChatTools({ lane: "gtm", profileStore: memoryProfileStore, approvalStore: memoryApprovalStore, ...over });

describe("business_question and expert_guidance", () => {
  it("accept only the closed question list and never need approval", async () => {
    const tools = await build();
    const schema = (tools.business_question as unknown as Tool).inputSchema;
    for (const question of QUESTION_IDS) expect(schema.safeParse({ question }).success).toBe(true);
    expect(schema.safeParse({ question: "drop_tables" }).success).toBe(false);
    expect(schema.safeParse({ question: "ai_presence", clickLossPercent: 90 }).success).toBe(false);
    const rules = createChatToolApproval({ tools, messageId: "m" });
    expect(rules).toMatchObject({ business_question: "not-applicable", expert_guidance: "not-applicable" });
  });

  it("scopes the report to the tool context and hides failures", async () => {
    const questionReport = vi.fn(async () => ({ question: "ai_presence" }) as never);
    const tools = await build({ questionReport });
    await run(tools, "business_question", { question: "ai_presence", workspaceId: "other" });
    expect(questionReport).toHaveBeenCalledWith({ workspaceId: context.workspaceId, question: "ai_presence" });
    const failing = await build({ questionReport: async () => { throw new Error("secret dsn"); } });
    const out = await run(failing, "business_question", { question: "ai_presence" });
    expect(out.error).toBeTruthy();
    expect(JSON.stringify(out)).not.toContain("secret");
  });

  it("bounds guidance, drops unsafe links and says when there is none", async () => {
    const entry = {
      topic: "t", question: "q", area: "seo", status: "contested" as const, stance: "depends", guidance: "g".repeat(5000), reviewBy: "2027-03-01",
      sources: Array.from({ length: 10 }, (_, i) => ({ url: i ? `https://example.com/${i}` : "javascript:alert(1)", title: "T", domain: "example.com", tier: 1, publishedAt: null, quote: "q".repeat(5000) })),
    };
    const out = await run(await build({ guidance: async () => Array(20).fill(entry) }), "expert_guidance", { query: "x" });
    expect(out.guidance.length).toBeLessThanOrEqual(4);
    expect(out.guidance.length).toBeGreaterThan(0);
    expect(out.guidance[0].sources.length).toBeLessThanOrEqual(8);
    expect(JSON.stringify(out)).not.toContain("javascript:");
    expect(JSON.stringify(out).length).toBeLessThan(8000);
    const none = await run(await build({ guidance: async () => [] }), "expert_guidance", {});
    expect(none.guidance).toEqual([]);
    expect(none.note).toMatch(/not enough evidence/i);
  });

  it("shows friendly status lines", () => {
    expect(toolStatusLines([
      { type: "tool-business_question", state: "input-available" },
      { type: "tool-expert_guidance", state: "output-available", output: {} },
    ] as unknown as UIMessage["parts"])).toEqual(["Reading your data: running", "Checking expert guidance: done"]);
  });
});

describe("chat system prompt", () => {
  it("covers the tools, the answer shape and the honesty rules on every lane", () => {
    for (const lane of ["gtm", "seo", "geo", "content"] as const) {
      const prompt = buildChatSystemPrompt({ lane, profile: null });
      for (const part of ["business_question", "expert_guidance", "contested", "both sides", "not enough evidence", "DataGap", "untrusted", "```openui-lang", ...QUESTION_IDS]) {
        expect(prompt, `${lane} ${part}`).toContain(part);
      }
    }
  });
});

describe("fitChatPayload", () => {
  it("gets the full tool result back from storage", () => {
    const part = { type: "tool-business_question", toolCallId: "c1", state: "output-available", input: {}, output: { value: 7 } };
    const stored = [{ id: "a1", lane: "gtm", role: "assistant", parts: [part] }] as never;
    const posted = [{ id: "a1", role: "assistant", parts: [{ ...part, output: { omitted: true } }, { type: "text", text: "hi" }] }] as never;
    expect(mergeChatMessages(stored, posted)[0]!.parts).toEqual([part, { type: "text", text: "hi" }]);
  });

  const message = (i: number, size: number) => ({ id: `m${i}`, role: "assistant", parts: [{ type: "tool-business_question", state: "output-available", toolCallId: `c${i}`, output: { text: "x".repeat(size) } }] }) as unknown as UIMessage;

  it("keeps what the server accepts: 50 messages, bounded sizes, newest first", () => {
    const small = [message(1, 10)];
    expect(fitChatPayload(small)).toEqual(small);
    expect(fitChatPayload(Array.from({ length: 80 }, (_, i) => message(i, 10))).map((m) => m.id).at(0)).toBe("m30");
    const [big] = fitChatPayload([message(1, 30_000)]);
    expect(JSON.stringify(big.parts).length).toBeLessThan(20_000);
    const many = fitChatPayload(Array.from({ length: 40 }, (_, i) => message(i, 15_000)));
    expect(JSON.stringify(many).length).toBeLessThan(200_000);
    expect(many.at(-1)?.id).toBe("m39");
  });
});
