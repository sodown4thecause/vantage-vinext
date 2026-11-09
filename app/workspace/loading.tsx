/**
 * Route-level loading skeleton. It deliberately mirrors WorkspaceFrame's
 * sidebar/main box: a segment-level loading.tsx replaces the whole page, so a
 * different geometry would collapse the sidebar and shift content on every
 * lane navigation.
 */
export default function WorkspaceLoading() {
  return (
    <div className="min-h-screen bg-slate-50 text-slate-950 md:flex">
      <span role="status" className="sr-only">
        Loading workspace
      </span>
      <aside
        aria-hidden="true"
        className="border-b border-slate-200 bg-white px-4 py-4 md:sticky md:top-0 md:flex md:h-screen md:w-56 md:flex-col md:border-b-0 md:border-r"
      >
        <div className="mb-4 px-2">
          <div className="h-4 w-28 rounded bg-slate-200 motion-safe:animate-pulse" />
        </div>
        <div className="flex gap-1 md:flex-col">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-9 w-16 rounded-md bg-slate-200 motion-safe:animate-pulse md:w-full"
            />
          ))}
        </div>
      </aside>
      <main className="min-w-0 flex-1 px-6 py-8">
        <div aria-hidden="true" className="mx-auto max-w-3xl">
          <div className="mb-6 h-8 w-48 rounded bg-slate-200 motion-safe:animate-pulse" />
          <div className="space-y-4">
            <div className="h-32 rounded-lg border border-slate-200 bg-white motion-safe:animate-pulse" />
            <div className="h-32 rounded-lg border border-slate-200 bg-white motion-safe:animate-pulse" />
            <div className="h-32 rounded-lg border border-slate-200 bg-white motion-safe:animate-pulse" />
          </div>
        </div>
      </main>
    </div>
  );
}
