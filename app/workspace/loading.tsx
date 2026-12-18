/**
 * Route-level loading skeleton. It deliberately mirrors WorkspaceFrame's
 * sidebar/main box: a segment-level loading.tsx replaces the whole page, so a
 * different geometry would collapse the sidebar and shift content on every
 * lane navigation.
 */
export default function WorkspaceLoading() {
  return (
    <div className="flex min-h-screen flex-col bg-[#f7f7f8] text-neutral-950 md:flex-row">
      <span role="status" className="sr-only">
        Loading workspace
      </span>
      <aside
        aria-hidden="true"
        className="border-b border-neutral-200/80 bg-[#fafafa] px-3 py-3 md:sticky md:top-0 md:flex md:h-screen md:w-[230px] md:shrink-0 md:flex-col md:border-b-0 md:border-r"
      >
        <div className="mb-3 flex items-center gap-2 px-2 py-1">
          <div className="h-4 w-4 shrink-0 rounded bg-neutral-200 motion-safe:animate-pulse" />
          <div className="h-4 w-28 rounded bg-neutral-200 motion-safe:animate-pulse" />
        </div>
        <div className="mb-4 h-9 w-full rounded-lg bg-neutral-200/70 motion-safe:animate-pulse" />
        <div className="flex gap-1 overflow-x-auto md:flex-col md:overflow-visible">
          {[0, 1, 2, 3].map((i) => (
            <div
              key={i}
              className="h-9 w-16 shrink-0 rounded-lg bg-neutral-200 motion-safe:animate-pulse md:w-full"
            />
          ))}
        </div>
        <div className="mt-4 border-t border-neutral-200/80 pt-3 md:mt-auto">
          <div className="h-9 w-full rounded-lg bg-neutral-200/70 motion-safe:animate-pulse" />
        </div>
      </aside>
      <main className="flex min-h-screen min-w-0 flex-1 flex-col">
        <div aria-hidden="true" className="flex items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <div className="h-6 w-16 rounded-full border border-neutral-200 bg-white motion-safe:animate-pulse" />
          <div className="h-4 w-10 rounded bg-neutral-200 motion-safe:animate-pulse" />
        </div>
        <div aria-hidden="true" className="flex w-full flex-1 flex-col px-4 pb-6 sm:px-6">
          <div className="mx-auto flex w-full max-w-3xl flex-1 flex-col gap-4">
            <div className="h-32 rounded-2xl border border-neutral-200 bg-white motion-safe:animate-pulse" />
            <div className="h-32 rounded-2xl border border-neutral-200 bg-white motion-safe:animate-pulse" />
            <div className="h-32 rounded-2xl border border-neutral-200 bg-white motion-safe:animate-pulse" />
          </div>
        </div>
      </main>
    </div>
  );
}
