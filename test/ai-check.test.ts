import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import type { ToolSet, UIMessage } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ currentModel: null as unknown }));
vi.mock("@/lib/ai/neon-gateway", () => ({ neonChatModel: () => mocks.currentModel }));

import { WorkspaceChat } from "@/components/workspace-chat";
import { createMemoryAiAnswerStore } from "@/lib/ai-checks/store";
import type { AiCheckDeps } from "@/lib/chat/ai-check";
import { memoryApprovalStore, resetMemoryApprovalStore } from "@/lib/chat/approval-store";
import { memoryMessageStore, resetMemoryMessageStore } from "@/lib/chat/message-store";
import { planComposerSubmit, storedMessagesToUIMessages } from "@/lib/chat/messages";
import { memoryProfileStore, resetMemoryProfileStore } from "@/lib/chat/profile-store";
import { buildChatSystemPrompt } from "@/lib/chat/prompt";
import { createChatToolApproval, createChatTools } from "@/lib/chat/tools";

const WS = "00000000-0000-4000-8000-000000000001";
const OTHER = "22222222-2222-4222-8222-222222222222";
const context = (workspaceId = WS) => ({ workspaceId, userId: "user" });

const SECRETS = ["PROOF-SECRET", "OFFLIMITS-SECRET", "POSITIONING-SECRET", "COMPETITOR-SECRET", "NOTES-SECRET"];
const onboarding = async () => ({
  answers: {
    website: "https://acme.io",
    proof: "PROOF-SECRET",
    offLimits: "OFFLIMITS-SECRET",
    confirmed: {
      product: "Acme", category: "uptime monitoring", audience: "solo founders", positioning: "POSITIONING-SECRET",
      competitors: [{ name: "COMPETITOR-SECRET", url: "https://x.example", difference: "NOTES-SECRET" }],
      topics: ["NOTES-SECRET"], communities: ["NOTES-SECRET"],
    },
  },
});

type Call = { url: string; body: Record<string, unknown>[] };
const ok = (text: string, cost = 0.01) =>
  new Response(JSON.stringify({
    status_code: 20000,
    tasks: [{ status_code: 20000, cost, result: [{ items: [{ type: "message", sections: [{ type: "text", text, annotations: [{ title: "a", url: "https://docs.acme.io/x?utm_source=y" }] }] }] }] }],
  }));

function harness(options: {
  respond?: (call: Call, init?: RequestInit) => Response | Promise<Response>;
  cap?: number;
  ready?: boolean;
  env?: Record<string, string>;
  timeoutMs?: number;
} = {}) {
  const calls: Call[] = [];
  const answers = createMemoryAiAnswerStore();
  if (options.ready === false) answers.ready = async () => false;
  let reserved = 0;
  const assertBudget = vi.fn(async (_workspaceId: string, estimate: number) => {
    if (reserved >= (options.cap ?? Infinity)) throw new Error("DataForSEO daily cap exceeded");
    reserved += 1;
    return { id: `r${reserved}`, committedUsd: reserved * estimate };
  });
  const recordUsage = vi.fn(async (_workspaceId: string, _usage: unknown) => {});
  const fetchImpl = vi.fn(async (url: string, init?: RequestInit) => {
    const call = { url, body: JSON.parse(String(init?.body)) };
    calls.push(call);
    return options.respond ? options.respond(call, init) : ok("1. Datadog\n2. Acme");
  });
  const deps: AiCheckDeps = {
    approvalStore: memoryApprovalStore,
    profileStore: memoryProfileStore,
    onboarding,
    answerStore: answers,
    assertBudget,
    recordUsage,
    client: { env: options.env ?? { DATAFORSEO_USERNAME: "u", DATAFORSEO_PASSWORD: "p" }, fetchImpl, timeoutMs: options.timeoutMs },
  };
  return { deps, calls, answers, assertBudget, recordUsage, fetchImpl };
}
type Harness = ReturnType<typeof harness>;

type Rule = (args: unknown, options: { toolCallId: string; toolContext: unknown; messages?: unknown[] }) => Promise<{ type: string; reason: string }>;

async function setup(h: Harness, lane: "gtm" | "seo" = "gtm") {
  const tools = await createChatTools({ lane, profileStore: memoryProfileStore, approvalStore: memoryApprovalStore, aiCheckDeps: h.deps });
  const rules = createChatToolApproval({ tools, messageId: "m1", profileStore: memoryProfileStore, approvalStore: memoryApprovalStore, aiCheckDeps: h.deps });
  return { tools, rules };
}
async function request(h: Harness, args: unknown = {}, toolCallId = "call-ai", workspaceId = WS, messages: unknown[] = []) {
  const { rules } = await setup(h);
  return (rules.ai_answer_check as unknown as Rule)(args, { toolCallId, toolContext: context(workspaceId), messages });
}
type Result = {
  status: string;
  message: string;
  totalCostUsd?: number;
  results?: { engine: string; question: number; mentioned: boolean; position: number | null; citedDomains: string[]; excerpt: string }[];
  failures?: { engine: string; reason: string }[];
  notCovered?: string;
};
async function run(tools: ToolSet, name: string, input: unknown = {}, toolCallId = "call-ai", workspaceId = WS) {
  const tool = tools[name] as unknown as { execute: (input: unknown, options: unknown) => Promise<Result> };
  return tool.execute(input, { toolCallId, context: context(workspaceId), messages: [] });
}
const statusOf = async (toolCallId = "call-ai") => (await memoryApprovalStore.findByToolCall(WS, toolCallId))?.status;

beforeEach(() => {
  process.env.VANTAGE_BACKEND = "memory";
  resetMemoryApprovalStore();
  resetMemoryMessageStore();
  resetMemoryProfileStore();
  // Guard: nothing here may reach a real network.
  vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("live fetch in test"); }));
  return memoryProfileStore.merge(WS, { product: "Acme", audience: "solo founders", website: "https://acme.io", market: "uk" });
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("ai_answer_check approval", () => {
  it("is in every lane, takes only engines, and says Copilot is not covered", async () => {
    for (const lane of ["gtm", "seo", "geo", "content"] as const) {
      const tools = await createChatTools({ lane, profileStore: memoryProfileStore, approvalStore: memoryApprovalStore });
      const tool = tools.ai_answer_check as unknown as { description: string; inputSchema: { shape: object; safeParse(v: unknown): { success: boolean } } };
      expect(Object.keys(tool.inputSchema.shape)).toEqual(["engines"]);
      expect(tool.inputSchema.safeParse({ engines: ["copilot"] }).success).toBe(false);
      expect(tool.description).toContain("Copilot is not covered");
      const rules = createChatToolApproval({ tools, messageId: "m", profileStore: memoryProfileStore, approvalStore: memoryApprovalStore });
      expect(rules.ai_answer_check, lane).toBeTypeOf("function");
    }
  });

  it("stores a pending row with the exact questions, engines and maximum cost before anything runs", async () => {
    const h = harness();
    const status = await request(h);
    expect(status.type).toBe("user-approval");
    for (const text of ["ChatGPT", "Gemini", "Perplexity", "Copilot is not covered", "What are the best tools for uptime monitoring?", "What is Acme and who is it for?", "$0.45", "approve", "deny"]) {
      expect(status.reason).toContain(text);
    }
    expect(await memoryApprovalStore.findPending(WS)).toMatchObject({
      messageId: "m1",
      toolCallId: "call-ai",
      estimateUsd: 0.45,
      status: "pending",
      input: { kind: "ai_check", engines: ["chatgpt", "gemini", "perplexity"] },
    });
    expect(h.calls).toHaveLength(0);
    expect(h.assertBudget).not.toHaveBeenCalled();
  });

  it("prices only the chosen engines", async () => {
    const h = harness();
    const status = await request(h, { engines: ["gemini", "gemini"] });
    expect(status.reason).toContain("$0.15");
    expect(status.reason).not.toContain("Perplexity");
  });

  it("asks for a product or category instead of guessing", async () => {
    const h = harness();
    h.deps.onboarding = async () => null;
    const status = await request(h);
    expect(status).toMatchObject({ type: "denied", reason: expect.stringMatching(/product name and category/i) });
    expect(await memoryApprovalStore.findPending(WS)).toBeNull();
  });

  it("reuses only an existing row on replay", async () => {
    const h = harness();
    const replay = [
      { role: "assistant", content: [{ type: "tool-approval-request", approvalId: "a", toolCallId: "call-ai" }] },
      { role: "tool", content: [{ type: "tool-approval-response", approvalId: "a", approved: true }] },
    ];
    expect((await request(h, {}, "call-ai", WS, replay)).type).toBe("denied");
    expect(await memoryApprovalStore.findPending(WS)).toBeNull();
    const first = await request(h);
    expect(await request(h, { engines: ["gemini"] }, "call-ai", WS, replay)).toEqual(first);
  });

  it("allows one pending approval at a time, of either kind", async () => {
    const h = harness();
    await request(h);
    expect((await request(h, {}, "call-2")).reason).toMatch(/AI answer check approval is already pending/);
    const { rules } = await setup(h, "seo");
    const seo = await (rules.seo_research as unknown as Rule)({ question: "q", site: "acme.io", market: "us" }, { toolCallId: "call-seo", toolContext: context() });
    expect(seo).toMatchObject({ type: "denied", reason: expect.stringMatching(/AI answer check approval is already pending/) });
  });

  it("refuses before asking when the table is not installed", async () => {
    const h = harness({ ready: false });
    const status = await request(h);
    expect(status).toMatchObject({ type: "denied", reason: expect.stringContaining("ai_answer_checks") });
    expect(await memoryApprovalStore.findPending(WS)).toBeNull();
  });
});

describe("ai_answer_check execution", () => {
  it("runs the approved questions once, saves each answer and reports them", async () => {
    const h = harness();
    await request(h);
    const { tools } = await setup(h);
    const result = await run(tools, "ai_answer_check");
    expect(result).toMatchObject({ status: "approved", totalCostUsd: 0.09, failures: [], notCovered: "Copilot is not covered." });
    expect(result.results).toHaveLength(9);
    expect(result.results![0]).toMatchObject({ mentioned: true, position: 2, citedDomains: ["docs.acme.io"] });
    expect(h.calls).toHaveLength(9);
    expect(h.answers.rows).toHaveLength(9);
    expect(h.answers.rows[0]).toMatchObject({ workspaceId: WS, brandMentioned: true, brandPosition: 2, citedUrls: ["https://docs.acme.io/x"] });
    expect(h.answers.rows.filter((row) => row.kind === "brand")).toHaveLength(3);
    expect(h.recordUsage).toHaveBeenCalledTimes(9);
    expect(await statusOf()).toBe("executed");

    expect((await run(tools, "ai_answer_check")).status).toBe("rejected");
    expect(h.calls).toHaveLength(9);
  });

  it("sends no private text in any request", async () => {
    const h = harness();
    await request(h);
    await run((await setup(h)).tools, "ai_answer_check");
    const sent = JSON.stringify(h.calls);
    for (const secret of SECRETS) expect(sent).not.toContain(secret);
    expect(h.calls.map((call) => call.body[0].web_search_country_iso_code).filter(Boolean)).toEqual(Array(6).fill("GB"));
  });

  it("runs questions in order within an engine and engines in parallel", async () => {
    let active = 0;
    let most = 0;
    const perEngine = new Map<string, number>();
    const h = harness({
      respond: async (call) => {
        expect(perEngine.get(call.url) ?? 0).toBe(0);
        perEngine.set(call.url, 1);
        most = Math.max(most, ++active);
        await new Promise((resolve) => setTimeout(resolve, 5));
        active -= 1;
        perEngine.set(call.url, 0);
        return ok("Answer");
      },
    });
    await request(h);
    await run((await setup(h)).tools, "ai_answer_check");
    expect(most).toBe(3);
    expect(h.calls.filter((c) => c.url.includes("gemini")).map((c) => c.body[0].user_prompt)).toEqual([
      "What are the best tools for uptime monitoring?",
      "Which uptime monitoring options would you recommend for solo founders?",
      "What is Acme and who is it for?",
    ]);
  });

  it("never runs a denied, unrequested or other workspace's approval", async () => {
    const h = harness();
    const { tools } = await setup(h);
    expect((await run(tools, "ai_answer_check")).status).toBe("rejected");
    await request(h);
    expect((await run(tools, "ai_answer_check", {}, "call-ai", OTHER)).status).toBe("rejected");
    expect(await statusOf()).toBe("pending");
    const pending = await memoryApprovalStore.findPending(WS);
    await memoryApprovalStore.decide(WS, pending!.id, "deny");
    expect((await run(tools, "ai_answer_check")).status).toBe("rejected");
    expect(h.calls).toHaveLength(0);
    expect(h.assertBudget).not.toHaveBeenCalled();
  });

  it("never executes one kind of approval as the other", async () => {
    const h = harness();
    await request(h);
    const { tools } = await setup(h, "seo");
    expect((await run(tools, "seo_research", { question: "q" })).status).toBe("rejected");
    expect(await statusOf()).toBe("pending");

    await memoryApprovalStore.create(WS, {
      messageId: "m", toolCallId: "call-seo", estimateUsd: 0.05,
      input: { request: { question: "q", site: "acme.io", market: "us" }, plan: { capabilities: ["keyword_volume"], estimateUsd: 0.05, tier: 1, reason: "r" } },
    });
    expect((await run(tools, "ai_answer_check", {}, "call-seo")).status).toBe("rejected");
    expect(await statusOf("call-seo")).toBe("pending");
    expect((await request(h, {}, "call-seo")).type).toBe("denied");
    expect(h.calls).toHaveLength(0);
    expect(h.assertBudget).not.toHaveBeenCalled();
  });

  it("spends nothing when the table disappears after approval", async () => {
    const h = harness();
    await request(h);
    h.answers.ready = async () => false;
    const result = await run((await setup(h)).tools, "ai_answer_check");
    expect(result).toMatchObject({ status: "failed", message: expect.stringContaining("ai_answer_checks") });
    expect(h.calls).toHaveLength(0);
    expect(h.assertBudget).not.toHaveBeenCalled();
    expect(await statusOf()).toBe("failed");
  });

  it("stops at the daily cap, keeps what ran and says so", async () => {
    const h = harness({ cap: 2 });
    await request(h);
    const result = await run((await setup(h)).tools, "ai_answer_check");
    expect(h.calls).toHaveLength(2);
    expect(h.answers.rows).toHaveLength(2);
    expect(result.status).toBe("approved");
    expect(result.message).toMatch(/daily DataForSEO cap/);
    expect(result.failures).toHaveLength(3);
  });

  it("calls nothing when the cap is already reached", async () => {
    const h = harness({ cap: 0 });
    await request(h);
    const result = await run((await setup(h)).tools, "ai_answer_check");
    expect(result).toMatchObject({ status: "failed", totalCostUsd: 0, message: expect.stringMatching(/daily DataForSEO cap/) });
    expect(h.calls).toHaveLength(0);
    expect(await statusOf()).toBe("failed");
  });

  it("keeps the estimate as spent after a timeout", async () => {
    const h = harness({
      timeoutMs: 5,
      respond: (_call, init) => new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")));
      }),
    });
    await request(h, { engines: ["chatgpt"] });
    const result = await run((await setup(h)).tools, "ai_answer_check");
    expect(h.recordUsage.mock.calls).toEqual([[WS, { capability: "ai_answer_chatgpt", estimateUsd: 0.05, costUsd: 0.05, estimated: true, reservationId: "r1" }]]);
    expect(result).toMatchObject({ status: "failed", totalCostUsd: 0.05 });
    expect(result.failures![0].reason).toMatch(/timed out/);
    expect(h.answers.rows).toHaveLength(0);
  });

  it("releases the reservation when nothing was sent", async () => {
    const h = harness({ env: {} });
    await request(h, { engines: ["chatgpt"] });
    const result = await run((await setup(h)).tools, "ai_answer_check");
    expect(h.calls).toHaveLength(0);
    expect(result.totalCostUsd).toBe(0);
    expect(h.recordUsage.mock.calls[0][1]).toMatchObject({ costUsd: 0 });
  });

  it("keeps the other engines when one fails and never saves a failed answer", async () => {
    const h = harness({
      respond: (call) => (call.url.includes("gemini") ? new Response("no", { status: 500 }) : ok("Answer")),
    });
    await request(h);
    const result = await run((await setup(h)).tools, "ai_answer_check");
    expect(result.status).toBe("approved");
    expect(result.failures).toEqual([expect.objectContaining({ engine: "gemini", reason: expect.stringContaining("500") })]);
    expect(h.answers.rows).toHaveLength(6);
    expect(h.answers.rows.some((row) => row.engine === "gemini")).toBe(false);
    expect(result.totalCostUsd).toBe(0.11);
  });

  it("still reports an answer it could not save", async () => {
    const h = harness();
    h.answers.insert = async () => { throw new Error("db down"); };
    await request(h, { engines: ["chatgpt"] });
    const result = await run((await setup(h)).tools, "ai_answer_check");
    expect(result.results).toHaveLength(3);
    expect(result.message).toMatch(/could not be saved/);
  });

  it("keeps the result bounded", async () => {
    const h = harness({ respond: () => ok(`Acme "quoted" word\n`.repeat(2_000)) });
    await request(h);
    const result = await run((await setup(h)).tools, "ai_answer_check");
    expect(h.answers.rows[0].answer.length).toBe(8_000);
    expect(JSON.stringify(result).length).toBeLessThan(7_500);
  });
});

describe("ai_answer_check in the chat", () => {
  const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } };
  const streamOf = (parts: unknown[]) => ({
    stream: new ReadableStream({ start(controller) { for (const part of parts) controller.enqueue(part); controller.close(); } }),
  });
  const model = (...streams: unknown[]) => {
    mocks.currentModel = new MockLanguageModelV4({ doStream: vi.fn(async () => streams.shift() as never) });
  };
  const post = async (messages: unknown[], h: Harness, approvalStore = memoryApprovalStore) => {
    const { handleChatRequest } = await import("@/lib/chat/service");
    const res = await handleChatRequest(
      new Request("https://vantage.test/api/workspace/chat", { method: "POST", body: JSON.stringify({ workspaceId: WS, lane: "geo", messages }) }),
      { profileStore: memoryProfileStore, messageStore: memoryMessageStore, approvalStore, aiCheckDeps: h.deps },
    );
    return res.text();
  };

  it("asks, renders the cost and questions, then runs once after approve", async () => {
    const h = harness();
    model(streamOf([
      { type: "stream-start", warnings: [] },
      { type: "tool-call", toolCallId: "call-ai", toolName: "ai_answer_check", input: "{}" },
      { type: "finish", finishReason: { unified: "tool-calls", raw: "tool_calls" }, usage },
    ]));
    await post([{ id: "u1", role: "user", parts: [{ type: "text", text: "Run an AI answer check for Acme." }] }], h);
    expect(h.calls).toHaveLength(0);
    const stored = storedMessagesToUIMessages(await memoryMessageStore.list(WS));

    const html = renderToStaticMarkup(createElement(WorkspaceChat, { workspaceId: WS, lane: "geo", initialMessages: stored }));
    for (const text of ["AI answer check: pending approval", "What is Acme and who is it for?", "Perplexity", "$0.45", "whitespace-pre-line"]) {
      expect(html).toContain(text);
    }
    expect(planComposerSubmit("approve", stored)).toMatchObject({ type: "approval", approved: true });

    model(streamOf([
      { type: "stream-start", warnings: [] },
      { type: "text-start", id: "t" },
      { type: "text-delta", id: "t", delta: "Checked." },
      { type: "text-end", id: "t" },
      { type: "finish", finishReason: { unified: "stop", raw: "stop" }, usage },
    ]));
    const approved = stored.map((message) => ({
      ...message,
      parts: message.parts.map((part) =>
        "approval" in part && part.approval
          ? { ...part, state: "approval-responded", approval: { ...part.approval, approved: true } }
          : part),
    })) as UIMessage[];
    expect(await post(approved, h)).toContain("Checked.");
    expect(h.calls).toHaveLength(9);
    expect(await statusOf()).toBe("executed");
  });

  it("tells the model about the tool and about a pending check in every lane", () => {
    for (const lane of ["gtm", "seo", "geo", "content"] as const) {
      const idle = buildChatSystemPrompt({ lane, profile: null });
      expect(idle).toContain("ai_answer_check");
      expect(idle).toMatch(/nothing has run until/i);
      const waiting = buildChatSystemPrompt({ lane, profile: null, hasPendingApproval: true, pendingApprovalKind: "ai_check" });
      expect(waiting).toMatch(/Approval pending: An AI answer check/);
      expect(waiting).not.toMatch(/SEO research request is awaiting/);
    }
  });
});
