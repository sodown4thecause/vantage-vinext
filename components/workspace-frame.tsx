import Link from "next/link";
import type { ReactNode } from "react";

import { BrandLogo } from "@/components/brand-logo";
import { LANE_LABELS, WORKSPACE_LANES, type WorkspaceLane } from "@/lib/workspace/lanes";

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
    <div className="flex min-h-screen flex-col bg-[#08090b] text-neutral-100 md:flex-row">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-[#141518] focus:px-3 focus:py-2 focus:text-sm focus:text-white focus:shadow-xl"
      >
        Skip to content
      </a>
      <aside className="border-b border-white/10 bg-[#0c0d10] px-3 py-3 md:sticky md:top-0 md:flex md:h-screen md:w-[230px] md:shrink-0 md:flex-col md:border-b-0 md:border-r">
        <div className="mb-4 px-2 py-1">
          <BrandLogo
            markClassName="h-6 w-6 shrink-0"
            wordmarkClassName="text-sm font-semibold tracking-[-0.02em] text-white"
          />
        </div>
        <Link
          href={`${activePath}${q}`}
          className="mb-4 flex items-center gap-2 rounded-lg bg-white/10 px-3 py-2 text-sm font-medium text-white transition-colors hover:bg-white/15 focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0c0d10]"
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
                      "block whitespace-nowrap rounded-lg px-3 py-2 text-sm transition-colors focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0c0d10]",
                      current
                        ? "bg-white/10 font-medium text-white"
                        : "text-neutral-400 hover:bg-white/5 hover:text-white",
                    ].join(" ")}
                  >
                    {lane.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
        <div className="mt-4 border-t border-white/10 pt-3 md:mt-auto">
          <Link
            href="/"
            className="flex items-center justify-between rounded-lg px-3 py-2 text-sm text-neutral-400 transition-colors hover:bg-white/5 hover:text-white focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#0c0d10]"
          >
            Home
            <span aria-hidden="true">→</span>
          </Link>
        </div>
      </aside>
      <main
        id="main"
        tabIndex={-1}
        className="flex min-w-0 flex-1 flex-col focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-orange-400 md:min-h-screen"
      >
        <header className="flex items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <h1 className="rounded-full border border-white/10 bg-white/5 px-3 py-1 text-xs font-medium text-neutral-300">
            {heading}
          </h1>
        </header>
        <div className="flex w-full flex-1 flex-col px-4 pb-6 sm:px-6">{children}</div>
      </main>
    </div>
  );
}
