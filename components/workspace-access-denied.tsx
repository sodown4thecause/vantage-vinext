/**
 * The workspace pages' fail-closed state. Shared so every lane renders the same
 * escape hatch; no workspace data is echoed back to an unauthorized caller.
 */
export function WorkspaceAccessDenied() {
  return (
    <main className="min-h-screen bg-[#08090b] px-6 py-10 text-neutral-100">
      <p role="alert" className="text-red-400">
        Unable to load this workspace.
      </p>
      <p className="mt-4 text-sm">
        <a href="/" className="text-orange-300 underline underline-offset-4">
          Return to home
        </a>
      </p>
    </main>
  );
}
