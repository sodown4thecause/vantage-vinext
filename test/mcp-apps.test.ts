import { describe, expect, it } from "vitest";

import { AGENT_READ_SCOPE } from "@/lib/agent/config";
import {
  APP_MIME_TYPE,
  APP_RESOURCE_URI,
  APP_TOOL_NAME,
  appResources,
  appTools,
} from "@/lib/agent/mcp/apps";
import {
  handleMcpMessage,
  type McpContext,
  type McpTool,
} from "@/lib/agent/mcp/protocol";

/**
 * Slice 9 remainder — MCP Apps cards. The wire contract mirrors
 * `createMcpApp()` from @json-render/mcp so Claude, ChatGPT, Cursor and VS Code
 * fetch the `ui://` resource and render tool results as cards.
 */

const ctx: McpContext = {
  workspaceId: "ws-1",
  userId: "user-1",
  scopes: [AGENT_READ_SCOPE],
};

const message = (body: Record<string, unknown>) => ({
  jsonrpc: "2.0",
  id: 1,
  ...body,
});

const spec = {
  root: "card",
  elements: {
    card: {
      type: "Card",
      props: { title: "Morning digest", tone: null },
      children: [],
    },
  },
};

const renderTool = () =>
  appTools().find((tool) => tool.name === APP_TOOL_NAME);

describe("render-ui tool", () => {
  it("declares the MCP Apps resource and a spec input", () => {
    const tool = renderTool();
    expect(tool).toBeDefined();
    expect(tool?.requiredScope).toBe(AGENT_READ_SCOPE);
    expect(tool?.meta).toEqual({ ui: { resourceUri: APP_RESOURCE_URI } });
    expect(tool?.description).toContain("conforming to the catalog");

    const schema = tool?.inputSchema as {
      type?: string;
      required?: string[];
      properties?: Record<string, { type?: string }>;
    };
    expect(schema.type).toBe("object");
    expect(schema.required).toContain("spec");
    expect(schema.properties?.spec?.type).toBe("object");
  });

  it("returns the spec for the app to render", async () => {
    const value = await renderTool()?.run({ spec }, ctx);
    expect(value).toEqual(spec);
  });
});

describe("app resource", () => {
  it("serves a self-contained MCP Apps document", async () => {
    const [resource] = appResources();
    expect(resource.uri).toBe(APP_RESOURCE_URI);
    expect(resource.mimeType).toBe(APP_MIME_TYPE);

    const contents = await resource.read();
    const [content] = contents.contents;
    expect(content.uri).toBe(APP_RESOURCE_URI);
    expect(content.mimeType).toBe(APP_MIME_TYPE);

    const html = content.text as string;
    expect(html).toContain("<!DOCTYPE html>");
    expect(html).toContain('<div id="root"></div>');
    expect(html).toContain('name="vantage-mcp-app"');
    expect(content._meta).toEqual({
      ui: { csp: { resourceDomains: [], connectDomains: [] } },
    });
  });

  it("is the same catalog the console renders", () => {
    expect(APP_RESOURCE_URI).toBe(`ui://${APP_TOOL_NAME}/view.html`);
  });
});

describe("resources over JSON-RPC", () => {
  it("advertises the resources capability only when a resource exists", async () => {
    const withResource = await handleMcpMessage(
      message({
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
      ctx,
      appTools(),
      appResources(),
    );
    const capabilities = (
      withResource.body as {
        result: { capabilities: Record<string, unknown> };
      }
    ).result.capabilities;
    expect(capabilities.resources).toEqual({ listChanged: false });
    expect(capabilities.tools).toEqual({ listChanged: false });

    const without = await handleMcpMessage(
      message({
        method: "initialize",
        params: { protocolVersion: "2025-11-25" },
      }),
      ctx,
      appTools(),
    );
    expect(
      (without.body as { result: { capabilities: Record<string, unknown> } })
        .result.capabilities.resources,
    ).toBeUndefined();
  });

  it("lists the UI resource without leaking its reader", async () => {
    const { body } = await handleMcpMessage(
      message({ method: "resources/list" }),
      ctx,
      appTools(),
      appResources(),
    );
    const resources = (
      body as {
        result: {
          resources: Array<Record<string, unknown>>;
        };
      }
    ).result.resources;
    expect(resources).toHaveLength(1);
    expect(resources[0]).toEqual({
      uri: APP_RESOURCE_URI,
      name: "Vantage workspace card",
      description:
        "Interactive json-render card shared by the four Vantage tools.",
      mimeType: APP_MIME_TYPE,
    });
  });

  it("reads the resource and rejects an unknown uri", async () => {
    const read = await handleMcpMessage(
      message({ method: "resources/read", params: { uri: APP_RESOURCE_URI } }),
      ctx,
      appTools(),
      appResources(),
    );
    const contents = (
      read.body as { result: { contents: Array<{ mimeType: string }> } }
    ).result.contents;
    expect(contents[0].mimeType).toBe(APP_MIME_TYPE);

    const missing = await handleMcpMessage(
      message({ method: "resources/read", params: { uri: "ui://nope/x.html" } }),
      ctx,
      appTools(),
      appResources(),
    );
    expect(
      (missing.body as { error: { code: number } }).error.code,
    ).toBe(-32602);
  });

  it("answers resources/templates/list with no templates", async () => {
    const { body } = await handleMcpMessage(
      message({ method: "resources/templates/list" }),
      ctx,
      appTools(),
      appResources(),
    );
    expect((body as { result: { resourceTemplates: unknown[] } }).result)
      .toEqual({ resourceTemplates: [] });
  });
});

describe("tool metadata", () => {
  it("carries _meta in tools/list only for tools that declare it", async () => {
    const plain: McpTool = {
      name: "plain",
      title: "Plain",
      description: "No card.",
      inputSchema: { type: "object" },
      requiredScope: AGENT_READ_SCOPE,
      async run() {
        return {};
      },
    };

    const { body } = await handleMcpMessage(
      message({ method: "tools/list" }),
      ctx,
      [...appTools(), plain],
      appResources(),
    );
    const tools = (
      body as {
        result: {
          tools: Array<{ name: string; _meta?: unknown }>;
        };
      }
    ).result.tools;
    expect(tools.find((tool) => tool.name === APP_TOOL_NAME)?._meta).toEqual({
      ui: { resourceUri: APP_RESOURCE_URI },
    });
    expect(tools.find((tool) => tool.name === "plain")).not.toHaveProperty(
      "_meta",
    );
  });

  it("runs render-ui through tools/call and returns the spec as text", async () => {
    const { body } = await handleMcpMessage(
      message({
        method: "tools/call",
        params: { name: APP_TOOL_NAME, arguments: { spec } },
      }),
      ctx,
      appTools(),
      appResources(),
    );
    const result = (
      body as {
        result: {
          content: Array<{ type: string; text: string }>;
          structuredContent: unknown;
          isError: boolean;
        };
      }
    ).result;
    expect(result.isError).toBe(false);
    expect(JSON.parse(result.content[0].text)).toEqual(spec);
    expect(result.structuredContent).toEqual(spec);
  });
});
