/**
 * Presentational claim-receipt views (issue #88). These render one `ClaimReceipt`
 * verdict and the brief-level `ClaimReceipts` policy banner from the json-render
 * registry. Pure markup, no data access: the verifier and route are the
 * authority; these only display what they are given.
 */

export const VERDICT_LABEL = {
  supported: "Supported",
  needs_narrowing: "Needs narrower wording",
  contradicted: "Contradicted",
  unverified: "Unverified",
} as const;

export const DECISION_LABEL = {
  show_receipts: "Receipts shown",
  needs_narrowing: "Needs narrower wording",
  abstain: "Abstained",
} as const;

export type ClaimVerdictState = keyof typeof VERDICT_LABEL;
export type ClaimReceiptDecision = keyof typeof DECISION_LABEL;

export type ClaimReceiptViewProps = {
  claimId: string;
  claimText: string;
  verdict: ClaimVerdictState;
  passageId: string | null;
  quote: string | null;
  canonicalUrl: string | null;
  reasons: string[];
  narrowedText: string | null;
};

/** Only https source links are rendered; prefer https-only (http:// opt-in later). */
const SAFE_SOURCE_URL_RE = /^https:\/\//;

function isSafeSourceUrl(url: string): boolean {
  return SAFE_SOURCE_URL_RE.test(url);
}

export function ClaimReceiptView({
  claimId,
  claimText,
  verdict,
  passageId,
  quote,
  canonicalUrl,
  reasons,
  narrowedText,
}: ClaimReceiptViewProps) {
  const hasReceipt = passageId !== null && quote !== null;
  return (
    <article aria-labelledby={`claim-${claimId}`} className="rounded-lg border border-slate-200 p-4">
      <p className="text-sm text-slate-800" id={`claim-${claimId}`}>
        {claimText}
      </p>
      <p className="mt-2 text-xs font-semibold uppercase tracking-wide text-slate-500">
        <span data-verdict={verdict}>{VERDICT_LABEL[verdict]}</span>
      </p>

      {hasReceipt ? (
        <blockquote className="mt-2 border-l-2 border-slate-200 pl-3 text-sm text-slate-700">
          Receipt: {quote}
          <cite className="ml-1 not-italic text-slate-500">[{passageId}]</cite>
          {canonicalUrl && isSafeSourceUrl(canonicalUrl) ? (
            <a className="ml-2 text-xs text-slate-500 underline" href={canonicalUrl}>
              source
            </a>
          ) : null}
        </blockquote>
      ) : null}

      {narrowedText ? (
        <p className="mt-2 text-sm text-slate-600">
          Suggested wording: <span className="font-medium">{narrowedText}</span>
        </p>
      ) : null}

      {reasons.length > 0 ? (
        <ul className="mt-2 flex flex-col gap-1">
          {reasons.map((reason) => (
            <li className="text-xs text-slate-500" key={reason}>
              {reason}
            </li>
          ))}
        </ul>
      ) : null}
    </article>
  );
}

export function ClaimReceiptsView({
  decision,
  blocked,
  children,
}: {
  decision: ClaimReceiptDecision;
  blocked: boolean;
  children?: React.ReactNode;
}) {
  return (
    <section aria-label="Claim receipts" className="flex flex-col gap-3">
      <div
        className={
          blocked
            ? "rounded-lg border border-amber-300 bg-amber-50 p-4"
            : "rounded-lg border border-slate-200 bg-white p-4"
        }
        role={blocked ? "alert" : undefined}
      >
        <p className="text-sm font-medium text-slate-900">{DECISION_LABEL[decision]}</p>
        {blocked ? (
          <p className="mt-1 text-sm text-amber-900">
            Blocked: this reply brief must not ship until every claim is supported.
          </p>
        ) : null}
      </div>
      {children}
    </section>
  );
}
