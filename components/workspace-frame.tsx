import Link from "next/link";
import type { ReactNode } from "react";

export type WorkspaceLane = "gtm" | "seo" | "geo" | "content";

const LANES: { key: WorkspaceLane; label: string; path: string }[] = [
  { key: "gtm", label: "GTM", path: "/workspace" },
  { key: "seo", label: "SEO", path: "/workspace/seo" },
  { key: "geo", label: "GEO", path: "/workspace/geo" },
  { key: "content", label: "Content", path: "/workspace/content" },
];

export function WorkspaceFrame({
  children,
  workspaceId,
  active,
  title,
}: {
  children: ReactNode;
  workspaceId: string;
  active: WorkspaceLane;
  title?: string;
}) {
  const q = `?workspaceId=${encodeURIComponent(workspaceId)}`;
  const heading = title ?? LANES.find((l) => l.key === active)?.label ?? "Workspace";
  return (
    <div className="min-h-screen bg-slate-50 text-slate-950 md:flex">
      <a
        href="#main"
        className="sr-only focus:not-sr-only focus:fixed focus:left-4 focus:top-4 focus:z-50 focus:rounded focus:bg-white focus:px-3 focus:py-2 focus:text-sm focus:text-slate-900 focus:shadow"
      >
        Skip to content
      </a>
      <aside
        className="border-b border-slate-200 bg-white px-4 py-4 md:sticky md:top-0 md:flex md:h-screen md:w-56 md:flex-col md:border-b-0 md:border-r"
        aria-label="Workspace navigation"
      >
        <div className="mb-4 px-2 text-sm font-semibold tracking-tight text-slate-900">
          contextfor.dev
        </div>
        <nav aria-label="Workspace lanes">
          <p className="px-2 pb-2 text-xs font-medium uppercase tracking-wide text-slate-500">
            Workspace
          </p>
          <ul className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
            {LANES.map((lane) => {
              const current = lane.key === active;
              return (
                <li key={lane.key}>
                  <Link
                    href={`${lane.path}${q}`}
                    aria-current={current ? "page" : undefined}
                    className={[
                      "block whitespace-nowrap rounded-md px-3 py-2 text-sm focus:outline-none focus-visible:ring-2 focus-visible:ring-slate-400",
                      current
                        ? "bg-slate-900 font-medium text-white"
                        : "text-slate-700 hover:bg-slate-100 hover:text-slate-900",
                    ].join(" ")}
                  >
                    {lane.label}
                  </Link>
                </li>
              );
            })}
          </ul>
        </nav>
      </aside>
      <main id="main" className="min-w-0 flex-1 px-6 py-8">
        <header className="mx-auto mb-6 max-w-3xl">
          <h1 className="text-2xl font-semibold text-slate-950">{heading}</h1>
        </header>
        <div className="mx-auto max-w-3xl">{children}</div>
      </main>
    </div>
  );
}
