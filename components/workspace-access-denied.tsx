/**
 * The workspace pages' fail-closed state. Shared so every lane renders the same
 * escape hatch; no workspace data is echoed back to an unauthorized caller.
 */
export function WorkspaceAccessDenied() {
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
