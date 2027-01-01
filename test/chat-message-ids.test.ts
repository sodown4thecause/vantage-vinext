import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod";

const seen = vi.hoisted(() => ({ options: undefined as { generateId?: () => string } | undefined }));
vi.mock("@ai-sdk/react", async (original) => {
  const real = await original<typeof import("@ai-sdk/react")>();
  return { ...real, useChat: (options: never) => { seen.options = options; return real.useChat(options); } };
});

import { WorkspaceChat } from "@/components/workspace-chat";
import { logChatRequestError } from "@/lib/chat/stream-reliability";
import { handleChatRequest } from "@/lib/chat/service";
import { DEV_WORKSPACE_ID } from "@/lib/workspace/access";

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllEnvs(); });

it("gives each message an id the workspace_messages uuid column accepts", () => {
  renderToStaticMarkup(createElement(WorkspaceChat, { workspaceId: DEV_WORKSPACE_ID, lane: "gtm" } as never));
  expect(z.uuid().safeParse(seen.options?.generateId?.()).success).toBe(true);
});

it("logs why a chat request failed without the message or the error text", async () => {
  vi.stubEnv("VANTAGE_BACKEND", "memory");
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  const cause = Object.assign(new Error("SECRET-CAUSE"), { code: "22P02" });
  const response = await handleChatRequest(new Request("http://localhost/api/workspace/chat", {
    method: "POST",
    body: JSON.stringify({ workspaceId: DEV_WORKSPACE_ID, lane: "gtm", messages: [{ id: "m1", role: "user", parts: [{ type: "text", text: "SECRET-TEXT" }] }] }),
  }), { stream: async () => { throw new TypeError("SECRET-ERROR", { cause }); } });
  expect(response.status).toBe(500);
  expect(log).toHaveBeenCalledWith("[chat] request failed", { service: "workspace-chat", errorName: "TypeError", code: "22P02" });
  expect(JSON.stringify(log.mock.calls)).not.toContain("SECRET");
});

it("still logs when the error cannot be read", () => {
  const log = vi.spyOn(console, "error").mockImplementation(() => {});
  logChatRequestError({ name: "Odd", get cause() { throw new Error("SECRET"); } });
  expect(log).toHaveBeenCalledWith("[chat] request failed", { service: "workspace-chat", errorName: "Odd", code: "none" });
});
