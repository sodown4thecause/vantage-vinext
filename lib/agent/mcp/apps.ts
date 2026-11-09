import { z } from "zod";

import { AGENT_READ_SCOPE } from "@/lib/agent/config";
import { mcpAppHtml } from "@/lib/agent/mcp/app-html";
import type { McpResource, McpTool } from "@/lib/agent/mcp/protocol";
import { workspaceCatalog } from "@/lib/ui/catalog";

/**
 * MCP Apps surface (Slice 9). The wire shape mirrors `createMcpApp()` from
 * @json-render/mcp: a `render-ui` tool whose `_meta.ui.resourceUri` points at a
 * self-contained HTML document, so Claude, ChatGPT, Cursor and VS Code render
 * tool results with the same catalog the console uses.
 */
export const APP_TOOL_NAME = "render-ui";
export const APP_RESOURCE_URI = `ui://${APP_TOOL_NAME}/view.html`;
export const APP_MIME_TYPE = "text/html;profile=mcp-app";

const DESCRIPTION =
  "Render an interactive UI. The spec argument must be a json-render spec " +
  `conforming to the catalog.\n\n${workspaceCatalog.prompt()}`;

export function appTools(): McpTool[] {
  return [
    {
      name: APP_TOOL_NAME,
      title: "Render UI",
      description: DESCRIPTION,
      inputSchema: z.toJSONSchema(
        z.object({ spec: workspaceCatalog.zodSchema() }),
        { io: "input" },
      ) as Record<string, unknown>,
      requiredScope: AGENT_READ_SCOPE,
      meta: { ui: { resourceUri: APP_RESOURCE_URI } },
      async run(input) {
        const validation = workspaceCatalog.validate(input.spec);
        // Same behaviour as @json-render/mcp: a spec the catalog rejects is
        // passed through unchanged, and the iframe renderer refuses it.
        return validation.success ? validation.data : input.spec;
      },
    },
  ];
}

export function appResources(): McpResource[] {
  return [
    {
      uri: APP_RESOURCE_URI,
      name: "Vantage workspace card",
      description: "Interactive json-render card shared by the four Vantage tools.",
      mimeType: APP_MIME_TYPE,
      async read() {
        return {
          contents: [
            {
              uri: APP_RESOURCE_URI,
              mimeType: APP_MIME_TYPE,
              text: mcpAppHtml,
              // Fully inline document: no fonts, images or fetches leave the frame.
              _meta: {
                ui: { csp: { resourceDomains: [], connectDomains: [] } },
              },
            },
          ],
        };
      },
    },
  ];
}
