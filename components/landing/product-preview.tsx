import { BrandMark } from "@/components/brand-logo";

const PREVIEW_LANES = ["GTM", "SEO", "GEO", "Content"];

/**
 * Static product illustration for the landing page. It is a single described
 * image to assistive tech and uses no interactive controls of its own.
 */
export function ProductPreview() {
  return (
    <div
      role="img"
      aria-label="Product preview"
      className="relative mx-auto w-full max-w-[620px]"
    >
      <div
        aria-hidden="true"
        className="absolute -inset-x-8 -top-8 bottom-8 rounded-[2.5rem] bg-orange-500/10 blur-3xl"
      />
      <div
        aria-hidden="true"
        className="relative overflow-hidden rounded-2xl border border-white/10 bg-[#0c0d10] shadow-2xl shadow-black/60"
      >
        <div className="flex items-center justify-between border-b border-white/10 px-4 py-3">
          <div className="flex gap-1.5">
            <span className="h-2.5 w-2.5 rounded-full bg-white/15" />
            <span className="h-2.5 w-2.5 rounded-full bg-white/10" />
            <span className="h-2.5 w-2.5 rounded-full bg-white/10" />
          </div>
          <span className="rounded-full border border-white/10 bg-white/5 px-2.5 py-1 text-[11px] text-neutral-400">
            Workspace · GTM
          </span>
        </div>

        <div className="grid min-h-[430px] md:grid-cols-[190px_1fr]">
          <div className="hidden border-r border-white/10 bg-[#090a0c] p-4 md:flex md:flex-col">
            <div className="flex items-center gap-2 px-1">
              <BrandMark className="h-5 w-5 shrink-0" />
              <span className="text-xs font-semibold tracking-[-0.02em] text-white">
                ContextForDev
              </span>
            </div>
            <div className="mt-6 flex items-center gap-2 rounded-lg bg-white/10 px-3 py-2 text-xs font-medium text-white">
              <span className="text-sm leading-none">+</span>
              New session
            </div>
            <p className="mt-5 px-2 text-[10px] font-medium uppercase tracking-[0.18em] text-neutral-500">
              Workspace
            </p>
            <div className="mt-2 space-y-1">
              {PREVIEW_LANES.map((lane, index) => (
                <div
                  key={lane}
                  className={[
                    "rounded-lg px-3 py-2 text-xs",
                    index === 0
                      ? "bg-white/10 font-medium text-white"
                      : "text-neutral-500",
                  ].join(" ")}
                >
                  {lane}
                </div>
              ))}
            </div>
            <div className="mt-auto flex items-center gap-2 rounded-lg border border-white/10 bg-white/[0.03] p-2.5">
              <span className="flex h-6 w-6 items-center justify-center rounded-md bg-orange-400/15 text-[10px] font-semibold text-orange-300">
                C
              </span>
              <div>
                <p className="text-[11px] text-neutral-200">Evidence first</p>
                <p className="text-[10px] text-neutral-500">Invite-only pilot</p>
              </div>
            </div>
          </div>

          <div className="flex flex-col gap-4 p-5 sm:p-6">
            <div className="flex items-center justify-between gap-3">
              <span className="rounded-full border border-orange-400/20 bg-orange-400/10 px-2.5 py-1 text-xs text-orange-300">
                GTM lane
              </span>
              <span className="flex items-center gap-1.5 text-[11px] text-neutral-500">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                Evidence attached
              </span>
            </div>

            <div className="ml-auto max-w-[88%] rounded-2xl bg-white/10 px-4 py-2.5 text-sm leading-6 text-neutral-200 ring-1 ring-white/10">
              Which developer conversations are worth joining this week?
            </div>

            <div className="max-w-[94%] space-y-3 text-sm leading-6 text-neutral-300">
              <p>
                <span className="font-medium text-white">Three conversations</span>{" "}
                point to the same onboarding blocker. One already has a
                resolution — I would skip it.
              </p>
              <div className="grid gap-2 sm:grid-cols-2">
                <div className="rounded-xl border border-white/10 bg-white/[0.03] p-3">
                  <p className="text-xs font-medium text-neutral-200">
                    React effect runs twice
                  </p>
                  <p className="mt-1 text-[11px] text-neutral-500">
                    React issue #24502 · closed
                  </p>
                  <span className="mt-3 inline-flex rounded-full bg-white/10 px-2 py-0.5 text-[10px] text-neutral-300">
                    Skip · answered
                  </span>
                </div>
                <div className="rounded-xl border border-orange-400/20 bg-orange-400/[0.06] p-3">
                  <p className="text-xs font-medium text-neutral-200">
                    SDK setup docs are unclear
                  </p>
                  <p className="mt-1 text-[11px] text-neutral-500">
                    Developer forum · open
                  </p>
                  <span className="mt-3 inline-flex rounded-full bg-orange-400/15 px-2 py-0.5 text-[10px] text-orange-300">
                    Draft · human review
                  </span>
                </div>
              </div>
            </div>

            <div className="mt-auto flex items-end justify-between gap-3 rounded-2xl border border-white/10 bg-[#141518] px-4 py-3 text-sm text-neutral-500">
              Ask anything...
              <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-orange-400 text-neutral-950">
                <svg viewBox="0 0 16 16" fill="none" className="h-4 w-4">
                  <path
                    d="M8 13V3M8 3 4 7M8 3l4 4"
                    stroke="currentColor"
                    strokeWidth="1.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  />
                </svg>
              </span>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
