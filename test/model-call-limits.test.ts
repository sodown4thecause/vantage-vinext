import { beforeEach, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ generateText: vi.fn(), decide: vi.fn() }));
vi.mock("ai", async (original) => ({
  ...(await original<typeof import("ai")>()), generateText: mocks.generateText, experimental_decide: mocks.decide,
}));

import { decideChoiceDetailed } from "@/lib/ai/decision";
import { generateNeonReply } from "@/lib/ai/neon-gateway";

beforeEach(() => {
  mocks.generateText.mockReset().mockResolvedValue({ text: "ok" });
  mocks.decide.mockReset().mockResolvedValue({ answers: { answer: { type: "choice", choice: "a" } } });
});
const question = { instructions: "i", criteria: { a: "a" } };

it("passes call limits through to the SDK", async () => {
  const abortSignal = AbortSignal.timeout(1_000);
  await generateNeonReply("p", "m", { maxRetries: 0, maxOutputTokens: 50, abortSignal });
  expect(mocks.generateText.mock.calls[0]![0]).toMatchObject({ prompt: "p", maxRetries: 0, maxOutputTokens: 50, abortSignal });
  await decideChoiceDetailed({ state: {}, question, call: { suppressLog: true }, limits: { maxRetries: 0, abortSignal } });
  expect(mocks.decide.mock.calls[0]![0]).toMatchObject({ maxRetries: 0, abortSignal });
});

it("leaves the SDK defaults alone for existing callers", async () => {
  await generateNeonReply("p");
  await decideChoiceDetailed({ state: {}, question, call: { suppressLog: true } });
  for (const call of [mocks.generateText.mock.calls[0]![0], mocks.decide.mock.calls[0]![0]]) {
    expect(call).not.toHaveProperty("maxRetries");
    expect(call).not.toHaveProperty("maxOutputTokens");
    expect(call).not.toHaveProperty("abortSignal");
  }
});
