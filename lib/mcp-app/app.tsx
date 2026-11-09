"use client";

import { useJsonRenderApp } from "@json-render/mcp/app";
import { JSONUIProvider, Renderer } from "@json-render/react";
import { useMemo } from "react";

import { createWorkspaceRegistry } from "@/lib/ui/registry";

/**
 * The iframe side of the MCP App. The host delivers the `render-ui` tool result
 * over the MCP Apps bridge; this renders it with the same catalog and registry
 * as the console. The registry is built with no action handler, so approval
 * buttons are inert here — decisions stay in the console until a decide tool
 * exists.
 */
export function McpApp() {
  const { spec, error } = useJsonRenderApp({
    name: "vantage",
    version: "0.1.0",
  });
  const { registry } = useMemo(() => createWorkspaceRegistry(), []);

  if (error) {
    return (
      <p
        className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        role="alert"
      >
        This card could not load.
      </p>
    );
  }

  if (!spec) return null;

  return (
    <JSONUIProvider registry={registry}>
      <Renderer registry={registry} spec={spec} />
    </JSONUIProvider>
  );
}
