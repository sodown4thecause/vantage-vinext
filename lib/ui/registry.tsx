"use client";

import { defineRegistry } from "@json-render/react";

import { ApprovalCard } from "@/components/approval-card";
import { ClaimReceiptView, ClaimReceiptsView } from "@/components/claim-receipt";
import { workspaceCatalog } from "@/lib/ui/catalog";

export type WorkspaceActionName = "approve" | "deny";
export type WorkspaceAction = { name: WorkspaceActionName; actionId: string };

const SURFACE = "rounded-lg border border-slate-200 bg-white p-5";

/**
 * The one component registry for every surface that renders a workspaceCatalog
 * spec: the console (components/spec-view.tsx) and the MCP App iframe
 * (lib/mcp-app). Callers build it once and read their callback through a ref, so
 * a new function each render does not rebuild the tree.
 *
 * The MCP App passes no handler: its ApprovalCard buttons are inert until a
 * decide tool exists, because decisions stay in the console today.
 */
export function createWorkspaceRegistry(
  onAction: (action: WorkspaceAction) => void = () => {},
) {
  return defineRegistry(workspaceCatalog, {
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
            onApprove={(actionId) => onAction({ name: "approve", actionId })}
            onDeny={(actionId) => onAction({ name: "deny", actionId })}
            risk={props.risk}
            summary={props.summary}
          />
        );
      },
      ClaimReceipts: ({ props, children }) => {
        return (
          <ClaimReceiptsView decision={props.decision} blocked={props.blocked}>
            {children}
          </ClaimReceiptsView>
        );
      },
      ClaimReceipt: ({ props }) => {
        return (
          <ClaimReceiptView
            claimId={props.claimId}
            claimText={props.claimText}
            verdict={props.verdict}
            passageId={props.passageId}
            quote={props.quote}
            canonicalUrl={props.canonicalUrl}
            reasons={props.reasons}
            narrowedText={props.narrowedText}
          />
        );
      },
    },
    actions: {
      approve: async () => {},
      deny: async () => {},
    },
  });
}
