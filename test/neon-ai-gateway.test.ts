import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const providerMocks = vi.hoisted(() => ({
  generateText: vi.fn(),
  neon: vi.fn(),
}));

vi.mock("ai", () => ({ generateText: providerMocks.generateText }));
vi.mock("@neon/ai-sdk-provider", () => ({ neon: providerMocks.neon }));

import {
  DEFAULT_NEON_GATEWAY_MODEL,
  chatModelId,
  generateNeonReply,
  listNeonGatewayModels,
  neonChatModel,
  neonGatewayModel,
} from "@/lib/ai/neon-gateway";

const env = {
  NEON_AI_GATEWAY_BASE_URL: "https://branch-api.ai.example.test/",
  NEON_AI_GATEWAY_TOKEN: "nt_test_token",
};

beforeEach(() => {
  providerMocks.generateText.mockReset();
  providerMocks.neon.mockReset();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("neonGatewayModel", () => {
  it("defaults to the DeepSeek model and honors an override", () => {
    expect(DEFAULT_NEON_GATEWAY_MODEL).toBe("deepseek-v4-1-flash-1017");
    expect(neonGatewayModel({})).toBe(DEFAULT_NEON_GATEWAY_MODEL);
    expect(neonGatewayModel({ NEON_AI_GATEWAY_MODEL: " deepseek-v4-1-flash-1017-fast " })).toBe(
      "deepseek-v4-1-flash-1017-fast",
    );
  });
});

describe("chatModelId", () => {
  it("prefers VANTAGE_CHAT_MODEL, then the gateway override, then the default", () => {
    expect(
      chatModelId({
        VANTAGE_CHAT_MODEL: " deepseek-chat-custom ",
        NEON_AI_GATEWAY_MODEL: "gateway-override",
      }),
    ).toBe("deepseek-chat-custom");
    expect(chatModelId({ NEON_AI_GATEWAY_MODEL: "gateway-override" })).toBe(
      "gateway-override",
    );
    expect(chatModelId({})).toBe(DEFAULT_NEON_GATEWAY_MODEL);
  });

  it("creates a neon model for the resolved chat model id", () => {
    providerMocks.neon.mockReturnValue("model-instance");

    expect(neonChatModel({ VANTAGE_CHAT_MODEL: "deepseek-chat-custom" })).toBe(
      "model-instance",
    );
    expect(providerMocks.neon).toHaveBeenCalledWith("deepseek-chat-custom");
  });
});

describe("listNeonGatewayModels", () => {
  it("lists the branch's models from /v1/models with bearer auth", async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          data: [{ id: "deepseek-v4-1-flash-1017", owned_by: "deepseek", enabled: true }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    vi.stubGlobal("fetch", fetchMock);

    const models = await listNeonGatewayModels(env);

    expect(models.map((model) => model.id)).toEqual(["deepseek-v4-1-flash-1017"]);
    expect(fetchMock).toHaveBeenCalledWith(
      "https://branch-api.ai.example.test/v1/models",
      expect.objectContaining({ headers: { Authorization: "Bearer nt_test_token" } }),
    );
  });

  it("fails clearly when credentials are missing", async () => {
    await expect(listNeonGatewayModels({})).rejects.toThrow(/NEON_AI_GATEWAY/);
  });
});

describe("generateNeonReply", () => {
  it("sends the prompt to the selected Neon model and returns its text", async () => {
    providerMocks.neon.mockReturnValue("model-instance");
    providerMocks.generateText.mockResolvedValue({ text: "Short reply" });

    const text = await generateNeonReply("Say hi", "deepseek-v4-1-flash-1017");

    expect(providerMocks.neon).toHaveBeenCalledWith("deepseek-v4-1-flash-1017");
    expect(providerMocks.generateText).toHaveBeenCalledWith({
      model: "model-instance",
      prompt: "Say hi",
    });
    expect(text).toBe("Short reply");
  });
});
