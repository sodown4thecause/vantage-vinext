import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { z } from "zod";

import { LanePlaceholder } from "@/components/lane-placeholder";
import { WorkspaceFrame } from "@/components/workspace-frame";
import { authorizeWorkspace } from "@/lib/workspace/access";

export const metadata: Metadata = {
  title: "Content workspace",
  robots: { index: false },
};
export const dynamic = "force-dynamic";

export default async function ContentWorkspacePage({
  searchParams,
}: {
  searchParams: Promise<{ workspaceId?: string }>;
}) {
  const params = await searchParams;
  const parsed = z.uuid().safeParse(params.workspaceId?.trim());
  if (!parsed.success) redirect("/");
  const workspaceId = parsed.data;

  if (!(await authorizeWorkspace(workspaceId)).ok) {
    return (
      <main className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
        <p role="alert" className="text-red-700">
          Unable to load this workspace.
        </p>
        <p className="mt-4 text-sm">
          <a href="/" className="text-slate-900 underline">
            Return to home
          </a>
        </p>
      </main>
    );
  }

  return (
    <WorkspaceFrame workspaceId={workspaceId} active="content">
      <LanePlaceholder tab="Content" />
    </WorkspaceFrame>
  );
}
