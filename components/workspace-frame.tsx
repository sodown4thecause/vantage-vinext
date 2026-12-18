import Link from "next/link";
import type { ReactNode } from "react";

import { LANE_LABELS, WORKSPACE_LANES, type WorkspaceLane } from "@/lib/workspace/lanes";
import { WorkspaceMark } from "@/components/workspace-mark";

export type { WorkspaceLane };

export function WorkspaceFrame({
  children,
  workspaceId,
  active,
}: {
  children: ReactNode;
  workspaceId: string;
  active: WorkspaceLane;
}) {
  const q = `?workspaceId=${encodeURIComponent(workspaceId)}`;
  const heading = LANE_LABELS[active];
  const activePath =
    WORKSPACE_LANES.find((lane) => lane.key === active)?.path ?? `/workspace/${active}`;
  return (
    <div className="flex min-h-screen flex-col bg-[#f7f7f8] text-neutral-950 md:flex-row">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:text-neutral-950 focus:shadow"
      >
        Skip to content
      </a>
      <aside className="border-b border-neutral-200/80 bg-[#fafafa] px-3 py-3 md:sticky md:top-0 md:flex md:h-screen md:w-[230px] md:shrink-0 md:flex-col md:border-b-0 md:border-r">
        <div className="mb-3 flex items-center gap-2 px-2 py-1 text-sm font-semibold tracking-tight text-neutral-950">
          <WorkspaceMark className="h-4 w-4 shrink-0" />
          <span>contextfor.dev</span>
        </div>
        <Link
          href={`${activePath}${q}`}
          className="mb-4 flex items-center gap-2 rounded-lg bg-neutral-200/70 px-3 py-2 text-sm font-medium text-neutral-900 transition-colors hover:bg-neutral-200 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900 focus-visible:ring-offset-2"
        >
          <span aria-hidden="true" className="text-base leading-none">
            +
          </span>
          New session
        </Link>
        <nav aria-label="Workspace lanes">
          <p className="px-3 pb-2 text-xs font-medium text-neutral-500">Workspace</p>
          <ul className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
            {WORKSPACE_LANES.map((lane) => {
              const current = lane.key === active;
              return (
                <li key={lane.key}>
                  <Link
                    href={`${lane.path}${q}`}
                    aria-current={current ? "page" : undefined}
                    className={[
                      "block whitespace-nowrap rounded-lg px-3 py-2 text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900 focus-visible:ring-offset-2",
                      current
                        ? "bg-neutral-200/80 font-medium text-neutral-950"
                        : "text-neutral-600 hover:bg-neutral-100 hover:text-neutral-950",
                    ].join(" ")}
                  >
                    {lane.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="mt-4 border-t border-neutral-200/80 pt-3 md:mt-auto">
          <Link
            href="/"
            className="flex items-center justify-between rounded-lg px-3 py-2 text-sm text-neutral-600 transition-colors hover:bg-neutral-100 hover:text-neutral-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900 focus-visible:ring-offset-2"
          >
            Home
            <span aria-hidden="true">→</span>
          </Link>
        </div>
      </aside>
      <main
        id="main"
        tabIndex={-1}
        className="flex min-h-screen min-w-0 flex-1 flex-col focus:outline-none"
      >
        <header className="flex items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <h1 className="rounded-full border border-neutral-200 bg-white px-3 py-1 text-xs font-medium text-neutral-600">
            {heading}
          </h1>
          <Link
            href="/"
            className="rounded-md px-2 py-1 text-xs text-neutral-500 transition-colors hover:text-neutral-950 focus:outline-none focus-visible:ring-2 focus-visible:ring-neutral-900 focus-visible:ring-offset-2"
          >
            Home
          </Link>
        </header>
        <div className="flex w-full flex-1 flex-col px-4 pb-6 sm:px-6">{children}</div>
      </main>
    </div>
  );
}
