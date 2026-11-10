import type { Metadata } from "next";

import { WorkspaceLanePage } from "@/components/workspace-lane-page";

export const metadata: Metadata = {
  title: "GEO workspace",
  robots: { index: false },
};
export const dynamic = "force-dynamic";

export default async function GeoWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string | string[] }>;
}) {
  return <WorkspaceLanePage lane="geo" searchParams={searchParams} />;
}
