import { useId } from "react";

import type { SkipReason } from "@/lib/gate/abstention-gate";
import {
  EXPLORATION_CHECK_LABEL,
  SKIP_REASON_LABELS,
  summarizeAbstentions,
  type AbstentionLine,
  type AbstentionRecord,
} from "@/lib/workspace/abstention-summary";

/**
 * "Why I stopped" hero card (docs/superpowers/plans/2026-12-03-workspace-hero-cards.md).
 *
 * Server-renderable, pure JSX over `summarizeAbstentions`: gate errors and
 * exploration-slice items get their own sections so neither can read as a skip.
 * Thread text is untrusted and only ever rendered as a text node.
 *
 * Not mounted yet: the gate has no persisted decision log to feed it. See D3.
 */

const reasonLabel = (reason: SkipReason | null) =>
  reason ? SKIP_REASON_LABELS[reason] : null;

function ThreadHeading({ item }: { item: AbstentionLine }) {
  return (
    <>
      <p className="text-sm font-medium text-slate-900">{item.title}</p>
      <p className="text-xs text-slate-500">
        {item.platform} · {item.community}
      </p>
    </>
  );
}

export function WhyIStoppedCard({ records }: { records: readonly AbstentionRecord[] }) {
  const headingId = useId();
  const summary = summarizeAbstentions(records);
  // Nothing was checked: there is no card to show, not an empty one.
  if (summary.checked === 0) return null;

  const count = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;
  const lead = [
    `${count(summary.checked, "thread")} checked`,
    `${summary.skipTotal} held back`,
    ...(summary.exploration.length ? [`${summary.exploration.length} kept for an exploration check`] : []),
    ...(summary.errors.length ? [`${summary.errors.length} could not be checked`] : []),
  ].join(" · ");
  const reasons = summary.skips.filter((group) => group.items.length > 0);
  const nothingToReview =
    summary.skipTotal === 0 && summary.exploration.length === 0 && summary.errors.length === 0;

  return (
    <section
      aria-labelledby={headingId}
      className="rounded-lg border border-slate-200 bg-white p-6"
    >
      <h2 id={headingId} className="text-lg font-semibold">
        Why I stopped
      </h2>
      <p className="mt-2 text-sm text-slate-700">{lead}</p>

      {nothingToReview ? (
        <p className="mt-3 text-sm text-slate-600">Nothing was held back.</p>
      ) : null}

      {summary.skipTotal > 0 ? (
        <div className="mt-4">
          <h3 className="text-base font-semibold">Held back ({summary.skipTotal})</h3>
          <ul className="mt-2 flex flex-col gap-3">
            {reasons.map((group) => (
              <li key={group.reason}>
                <h4 className="text-sm font-medium text-slate-900">
                  {group.label}{" "}
                  <span className="font-normal text-slate-500">({group.items.length})</span>
                </h4>
                <ul className="mt-1 flex flex-col gap-2 pl-4">
                  {group.items.map((item) => (
                    <li key={item.key}>
                      <ThreadHeading item={item} />
                      <p className="text-sm text-slate-700">{item.rationale}</p>
                    </li>
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {summary.exploration.length > 0 ? (
        <div className="mt-4 border-l-4 border-amber-400 bg-amber-50 p-4">
          <h3 className="text-base font-semibold">{EXPLORATION_CHECK_LABEL}</h3>
          <p className="mt-1 text-sm text-slate-700">
            Part of the exploration slice: a share of threads I would have held back stays
            visible, so a wrong skip stays measurable.
          </p>
          <ul className="mt-2 flex flex-col gap-2">
            {summary.exploration.map((item) => (
              <li key={item.key}>
                <ThreadHeading item={item} />
                <p className="text-sm text-slate-700">
                  Would have been held back:{" "}
                  <span className="font-medium">{reasonLabel(item.reason)}</span>
                  {item.rationale ? ` — ${item.rationale}` : ""}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {summary.errors.length > 0 ? (
        <div className="mt-4">
          <h3 className="text-base font-semibold">Couldn&apos;t check ({summary.errors.length})</h3>
          <p className="mt-1 text-sm text-slate-700">
            These threads were not skipped. The check failed, so they stayed in your queue.
          </p>
          <ul className="mt-2 flex flex-col gap-2">
            {summary.errors.map((item) => (
              <li key={item.key}>
                <ThreadHeading item={item} />
                <p className="text-sm text-red-700">
                  {item.errorReason}
                  {item.rule ? ` (${item.rule})` : ""}
                </p>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
