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
  return <WorkspaceLanePage lane="seo" searchParams={searchParams} />;
}
