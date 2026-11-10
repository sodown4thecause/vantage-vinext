import type { Metadata } from "next";

import { WorkspaceLanePage } from "@/components/workspace-lane-page";

export const metadata: Metadata = {
  title: "Content workspace",
  robots: { index: false },
};
export const dynamic = "force-dynamic";

export default async function ContentWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string | string[] }>;
}) {
  return <WorkspaceLanePage lane="content" searchParams={searchParams} />;
}
