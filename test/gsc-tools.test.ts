import { describe, expect, it } from "vitest";

import { AGENT_SEARCH_CONSOLE_SCOPE } from "@/lib/agent/config";
import type { McpContext } from "@/lib/agent/mcp/protocol";
import { agentTools } from "@/lib/agent/mcp/tools";
import {
  GscInvalidInputError,
  GscReauthRequiredError,
} from "@/lib/integrations/google-search-console/errors";
import type { GscService } from "@/lib/integrations/google-search-console/service";

const CONTEXT: McpContext = {
  workspaceId: "workspace-1",
  userId: "user-1",
  scopes: [AGENT_SEARCH_CONSOLE_SCOPE],
};

function tool(
  name: string,
  gsc: Pick<GscService, "listProperties" | "performance">,
) {
  const found = agentTools({ gsc }).find((candidate) => candidate.name === name);
  if (!found) throw new Error(`no tool named ${name}`);
  return found;
}

describe("Search Console agent tools", () => {
  it("scopes list_gsc_properties to the token workspace and ignores input", async () => {
    const calls: Array<[string, string]> = [];
    const value = await tool("list_gsc_properties", {
      listProperties: async (workspaceId, userId) => {
        calls.push([workspaceId, userId]);
        return {
          connected: true,
          selectedSiteUrl: "https://example.com/",
          properties: [
            { siteUrl: "https://example.com/", permissionLevel: "siteOwner" },
          ],
        };
      },
      performance: async () => {
        throw new Error("not called");
      },
    }).run({ workspaceId: "someone-elses-workspace" }, CONTEXT);

    expect(calls).toEqual([["workspace-1", "user-1"]]);
    expect(value).toEqual({
      connected: true,
      selectedSiteUrl: "https://example.com/",
      properties: [
        { siteUrl: "https://example.com/", permissionLevel: "siteOwner" },
      ],
    });
  });

  it("passes a disconnected result through instead of inventing properties", async () => {
    const value = await tool("list_gsc_properties", {
      listProperties: async () => ({
        connected: false,
        selectedSiteUrl: null,
        properties: [],
      }),
      performance: async () => {
        throw new Error("not called");
      },
    }).run({}, CONTEXT);
    expect(value).toEqual({
      connected: false,
      selectedSiteUrl: null,
      properties: [],
    });
  });

  it("returns structured errors for expired or missing access", async () => {
    const reauth = await tool("list_gsc_properties", {
      listProperties: async () => {
        throw new GscReauthRequiredError();
      },
      performance: async () => {
        throw new Error("not called");
      },
    }).run({}, CONTEXT);
    expect(reauth).toMatchObject({ error: "reauth_required" });
    expect(JSON.stringify(reauth)).toContain("Reconnect");

    const invalid = await tool("gsc_performance", {
      listProperties: async () => {
        throw new Error("not called");
      },
      performance: async () => {
        throw new GscInvalidInputError("bad date");
      },
    }).run({ startDate: "2026-12-01", endDate: "2026-12-07" }, CONTEXT);
    expect(invalid).toEqual({ error: "invalid_request", message: "bad date" });
  });

  it("forwards gsc_performance arguments scoped to the token workspace", async () => {
    const calls: Array<{
      workspaceId: string;
      userId: string;
      input: Parameters<GscService["performance"]>[2];
    }> = [];
    const result = {
      siteUrl: "https://example.com/",
      startDate: "2026-12-01",
      endDate: "2026-12-07",
      dimensions: ["query", "page"],
      rowCount: 1,
      rows: [
        { keys: ["vantage", "/"], clicks: 3, impressions: 50, ctr: 0.06, position: 2.5 },
      ],
    };
    const value = await tool("gsc_performance", {
      listProperties: async () => {
        throw new Error("not called");
      },
      performance: async (workspaceId, userId, input) => {
        calls.push({ workspaceId, userId, input });
        return result as Awaited<ReturnType<GscService["performance"]>>;
      },
    }).run(
      {
        siteUrl: "https://example.com/",
        startDate: "2026-12-01",
        endDate: "2026-12-07",
        dimensions: ["query", "page"],
        workspaceId: "other-workspace",
      },
      CONTEXT,
    );

    expect(calls).toEqual([
      {
        workspaceId: "workspace-1",
        userId: "user-1",
        input: {
          siteUrl: "https://example.com/",
          startDate: "2026-12-01",
          endDate: "2026-12-07",
          dimensions: ["query", "page"],
        },
      },
    ]);
    expect(value).toEqual(result);
  });

  it("requires startDate and endDate and defaults siteUrl when omitted", async () => {
    const calls: Array<{ siteUrl?: string }> = [];
    const gsc = {
      listProperties: async () => {
        throw new Error("not called");
      },
      performance: async (_workspaceId: string, _userId: string, input: { siteUrl?: string }) => {
        calls.push({ siteUrl: input.siteUrl });
        return {
          siteUrl: "https://selected.example/",
          startDate: "2026-12-01",
          endDate: "2026-12-07",
          dimensions: ["query" as const],
          rowCount: 0,
          rows: [],
        };
      },
    } satisfies Pick<GscService, "listProperties" | "performance">;

    const missingStart = await tool("gsc_performance", gsc).run(
      { endDate: "2026-12-07" },
      CONTEXT,
    );
    expect(missingStart).toEqual({
      error: "invalid_request",
      message: "startDate is required.",
    });
    const missingEnd = await tool("gsc_performance", gsc).run(
      { startDate: "2026-12-01" },
      CONTEXT,
    );
    expect(missingEnd).toEqual({
      error: "invalid_request",
      message: "endDate is required.",
    });

    await tool("gsc_performance", gsc).run(
      { startDate: "2026-12-01", endDate: "2026-12-07" },
      CONTEXT,
    );
    expect(calls).toEqual([{ siteUrl: undefined }]);
  });

  it("advertises read-only scopes and the allowed dimensions", () => {
    const gsc = {
      listProperties: async () => {
        throw new Error("not called");
      },
      performance: async () => {
        throw new Error("not called");
      },
    } satisfies Pick<GscService, "listProperties" | "performance">;
    const list = tool("list_gsc_properties", gsc);
    const performance = tool("gsc_performance", gsc);
    expect(list.requiredScope).toBe(AGENT_SEARCH_CONSOLE_SCOPE);
    expect(performance.requiredScope).toBe(AGENT_SEARCH_CONSOLE_SCOPE);
    expect(list.inputSchema).toEqual({
      type: "object",
      properties: {},
      additionalProperties: false,
    });
    const schema = performance.inputSchema as {
      required: string[];
      properties: {
        dimensions: { items: { enum: string[] } };
        startDate: { pattern: string };
      };
    };
    expect(schema.required).toEqual(["startDate", "endDate"]);
    expect(schema.properties.startDate.pattern).toBe("^\\d{4}-\\d{2}-\\d{2}$");
    expect(schema.properties.dimensions.items.enum).toEqual([
      "query",
      "page",
      "country",
      "device",
      "date",
      "searchAppearance",
    ]);
  });
});
