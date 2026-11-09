export default function WorkspaceLoading() {
  return (
    <div className="min-h-screen bg-slate-50 px-6 py-10 text-slate-950">
      <div className="mx-auto max-w-3xl animate-pulse space-y-4">
        <div className="h-8 w-48 rounded bg-slate-200" />
        <div className="h-32 rounded-lg border border-slate-200 bg-white" />
        <div className="h-32 rounded-lg border border-slate-200 bg-white" />
      </div>
    </div>
  );
}
