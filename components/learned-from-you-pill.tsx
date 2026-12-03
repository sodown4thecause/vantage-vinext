import type { ProvenanceCitation } from "@/lib/workflows/content-ledger";
import { parseSafeHttpUrl } from "@/lib/ui/safe-http-url";

/**
 * One-line provenance for a Door 3 recommendation
 * (docs/superpowers/plans/2026-12-03-workspace-hero-cards.md).
 *
 * "Learned from you" when a founder correction redirected the recommendation,
 * "Pivoted from ledger" when competitor evidence did. Cites `[ledger id]` and
 * links the source only when it is a safe http(s) URL — a `javascript:` or
 * `data:` sourceUrl never becomes an anchor.
 */
export function LearnedFromYouPill({ citation }: { citation: ProvenanceCitation }) {
  const learned = citation.kind === "correction";
  const source = parseSafeHttpUrl(citation.sourceUrl);
  return (
    <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-slate-600">
      <span className="whitespace-nowrap rounded-full border border-slate-200 bg-slate-50 px-2.5 py-0.5 font-medium text-slate-800">
        {learned ? "Learned from you" : "Pivoted from ledger"}
      </span>
      {/* A correction is already the message above; only a pivot needs its evidence restated. */}
      {learned ? null : <span className="min-w-0 truncate">{citation.summary}</span>}
      <span className="font-mono">[ledger {citation.ledgerEntryId}]</span>
      {source ? (
        <a
          href={source.href}
          target="_blank"
          rel="noopener noreferrer"
          className="underline hover:text-slate-900"
        >
          {source.hostname}
          <span aria-hidden="true"> ↗</span>
          <span className="sr-only"> (opens in a new tab)</span>
        </a>
      ) : (
        <span>No safe source link</span>
      )}
    </p>
  );
}
