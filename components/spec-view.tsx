"use client";

import { JSONUIProvider, Renderer, Spec } from "@json-render/react";
import { useMemo, useRef } from "react";

import { workspaceCatalog } from "@/lib/ui/catalog";
import { createWorkspaceRegistry } from "@/lib/ui/registry";

export type SpecActionName = "approve" | "deny";
export type SpecViewProps = {
  /** A `workspaceCatalog` spec as the agent emitted it; validated before render. */
  spec: unknown;
  onAction: (name: SpecActionName, params: { actionId: string }) => void;
};

/**
 * Renders agent output, but only through the catalog. Anything else — an
 * unknown component, an action the catalog does not declare — is refused
 * before it reaches the DOM, so a bad spec degrades to a visible error
 * rather than executing content.
 */
export function SpecView({ spec, onAction }: SpecViewProps) {
  // The registry is built once; the handler is read through a ref so a new
  // callback on each render does not rebuild every renderer.
  const actionRef = useRef(onAction);
  actionRef.current = onAction;

  const { registry } = useMemo(
    () =>
      createWorkspaceRegistry(({ name, actionId }) =>
        actionRef.current(name, { actionId }),
      ),
    [],
  );

  if (!spec) return null;

  const parsed = workspaceCatalog.validate(spec);
  if (!parsed.success) {
    return (
      <p
        className="rounded-md border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        role="alert"
      >
        This answer used something Vantage does not allow, so it was not shown.
      </p>
    );
  }

  return (
    <JSONUIProvider registry={registry}>
      <Renderer registry={registry} spec={parsed.data as Spec} />
    </JSONUIProvider>
  );
}
