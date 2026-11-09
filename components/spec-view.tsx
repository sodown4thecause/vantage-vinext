"use client";

import { JSONUIProvider, Renderer, Spec, defineRegistry } from "@json-render/react";
import { useMemo, useRef } from "react";

import { ApprovalCard } from "@/components/approval-card";
import { workspaceCatalog } from "@/lib/ui/catalog";

export type SpecActionName = "approve" | "deny";
export type SpecViewProps = {
  /** A `workspaceCatalog` spec as the agent emitted it; validated before render. */
  spec: unknown;
  onAction: (name: SpecActionName, params: { actionId: string }) => void;
};

const SURFACE = "rounded-lg border border-slate-200 bg-white p-5";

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
      defineRegistry(workspaceCatalog, {
        components: {
          Card: ({ props, children }) => {
            return (
              <section className={SURFACE} aria-label={props.title}>
                <h3 className="font-semibold text-slate-950">{props.title}</h3>
                <div className="mt-2 flex flex-col gap-3">{children}</div>
              </section>
            );
          },
          Metric: ({ props }) => {
            return (
              <div className="flex items-baseline justify-between gap-3 border-b border-slate-100 pb-2">
                <span className="text-sm text-slate-600">{props.label}</span>
                <span className="text-lg font-semibold text-slate-950">
                  {props.value}
                  {props.delta ? (
                    <span className="ml-2 text-sm font-normal text-slate-600">{props.delta}</span>
                  ) : null}
                </span>
              </div>
            );
          },
          DataTable: ({ props }) => {
            return (
              <div className="overflow-x-auto">
                <table className="w-full border-collapse text-sm">
                  <thead>
                    <tr>
                      {props.columns.map((column) => (
                        <th
                          className="border-b border-slate-200 px-2 py-1 text-left font-medium text-slate-600"
                          key={column}
                          scope="col"
                        >
                          {column}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {props.rows.map((row, rowIndex) => (
                      <tr key={rowIndex}>
                        {row.map((cell, cellIndex) => (
                          <td
                            className="border-b border-slate-100 px-2 py-1 text-slate-800"
                            key={cellIndex}
                          >
                            {cell}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          },
          ArtifactCard: ({ props }) => {
            return (
              <article className="rounded-lg border border-slate-200 bg-white p-4">
                <p className="text-xs font-semibold uppercase tracking-wide text-slate-600">
                  {props.lane}
                </p>
                <h4 className="mt-1 font-semibold text-slate-950">{props.title}</h4>
                <p className="mt-1 text-sm leading-6 text-slate-700">{props.body}</p>
              </article>
            );
          },
          ApprovalCard: ({ props }) => {
            return (
              <ApprovalCard
                actionId={props.actionId}
                onApprove={(actionId) => actionRef.current("approve", { actionId })}
                onDeny={(actionId) => actionRef.current("deny", { actionId })}
                risk={props.risk}
                summary={props.summary}
              />
            );
          },
        },
        actions: {
          approve: async () => {},
          deny: async () => {},
        },
      }),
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
