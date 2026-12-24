/** Filters for live scans: keep posts a person could answer, drop the rest. */

/** Keep a post only if every query word (3+ characters) appears in it. */
export function mentionsQuery(query: string, text: string): boolean {
  const haystack = text.toLowerCase();
  const words = query.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean);
  const terms = words.filter(word => word.length > 2);
  return (terms.length ? terms : words).every(word => haystack.includes(word));
}

/** Longer than this on X is an essay or a sales thread, not a question. */
export const MAX_X_OPENING_CHARS = 1_000;

const SPAM_WORDS = /\b(crypto(currenc(y|ies))?|airdrops?|giveaways?|presales?|memecoins?|token sales?|web3|nfts?)\b/i;
// Upper-case "$MOON" tickers, but not "$1,000" or the shell variables developers quote.
const TICKER = /\$(?!(PATH|HOME|USER|PWD|SHELL|ENV)\b)[A-Z]{2,6}\b/;

export function isPromoSpam(text: string): boolean {
  return SPAM_WORDS.test(text) || TICKER.test(text);
}

export function hasLink(text: string): boolean {
  return /https?:\/\/|\bwww\./i.test(text);
}

/** The topic plus X advanced-search operators that remove most promotion at the source. */
export function liveXQuery(topic: string): string {
  return `${topic} -filter:links -filter:replies -giveaway -airdrop -crypto lang:en`;
}
