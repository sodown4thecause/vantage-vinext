import type { Metadata } from "next";

import { WorkspaceLanePage } from "@/components/workspace-lane-page";

export const metadata: Metadata = {
  title: "SEO workspace",
  robots: { index: false },
};
export const dynamic = "force-dynamic";

export default async function SeoWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string | string[] }>;
}) {
  return WorkspaceLanePage({
    lane: "seo",
    searchParams,
    renderBefore: (workspaceId) => (
      <section className="rounded-lg border border-slate-200 bg-white p-6">
        <h2 className="text-lg font-semibold text-slate-950">
          Google Search Console
        </h2>
        <p className="mt-2 text-sm text-slate-600">
          Connect Search Console and choose the property your SEO agents read.
        </p>
        <p className="mt-4 text-sm">
          <a
            href={`/workspace/seo/google-search-console?workspaceId=${encodeURIComponent(workspaceId)}`}
            className="font-medium text-slate-900 underline"
          >
            Open Google Search Console connection
          </a>
        </p>
      </section>
    ),
  });
}
