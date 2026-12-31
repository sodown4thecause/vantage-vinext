import type { UsageLine } from "@/lib/billing/provider-usage";

const FEATURES: Record<string, string> = {
  reddit_search: "Reddit searches",
  reddit_thread: "Reddit threads read",
  x_search: "X searches",
  exa_search: "Web searches",
  search: "Web and forum searches",
  scrape: "Website pages read",
  keyword_gap: "Keyword gap reports",
  keyword_volume: "Keyword volume reports",
  serp_snapshot: "Google result checks",
  backlink_profile: "Backlink reports",
  referring_domain_pull: "Referring domain reports",
  ai_answer_chatgpt: "ChatGPT answer checks",
  ai_answer_gemini: "Gemini answer checks",
  ai_answer_perplexity: "Perplexity answer checks",
};

export function featureLabel(feature: string): string {
  const words = feature.replace(/[_.:-]+/g, " ").trim();
  return FEATURES[feature] ?? words.charAt(0).toUpperCase() + words.slice(1);
}

/** Search calls cost fractions of a cent, so a plain two-decimal price would show $0.00. */
export function money(usd: number): string {
  if (usd > 0 && usd < 0.01) return "under $0.01";
  return `$${usd.toFixed(2)}`;
}

/** This month's paid calls for one workspace. `lines` is null when they could not be read. */
export function UsageSummary({ lines, month }: { lines: UsageLine[] | null; month: string }) {
  if (!lines) {
    return <p role="status" className="text-sm text-neutral-300">Usage could not be loaded. Nothing you have done is lost. Try again in a few minutes.</p>;
  }
  if (!lines.length) {
    return <p className="text-sm text-neutral-300">No paid searches yet in {month}. Run a scan and its searches appear here.</p>;
  }
  const calls = lines.reduce((sum, line) => sum + line.calls, 0);
  const total = lines.reduce((sum, line) => sum + line.costUsd, 0);
  return (
    <table className="w-full max-w-2xl text-left text-sm">
      <caption className="pb-4 text-left text-neutral-300">
        Searches and checks run for this workspace in {month}, at what the data providers charge.
      </caption>
      <thead className="border-b border-white/10 text-neutral-400">
        <tr>
          <th scope="col" className="py-2 pr-4 font-medium">Used for</th>
          <th scope="col" className="py-2 pr-4 text-right font-medium">Calls</th>
          <th scope="col" className="py-2 text-right font-medium">Cost</th>
        </tr>
      </thead>
      <tbody>
        {lines.map((line) => (
          <tr key={`${line.provider}:${line.feature}`} className="border-b border-white/5">
            <th scope="row" className="py-2 pr-4 font-normal text-neutral-100">{featureLabel(line.feature)}</th>
            <td className="py-2 pr-4 text-right tabular-nums">{line.calls.toLocaleString("en-US")}</td>
            <td className="py-2 text-right tabular-nums">{money(line.costUsd)}</td>
          </tr>
        ))}
      </tbody>
      <tfoot>
        <tr>
          <th scope="row" className="py-3 pr-4 font-medium text-white">Total</th>
          <td className="py-3 pr-4 text-right font-medium tabular-nums text-white">{calls.toLocaleString("en-US")}</td>
          <td className="py-3 text-right font-medium tabular-nums text-white">{money(total)}</td>
        </tr>
      </tfoot>
    </table>
  );
}
