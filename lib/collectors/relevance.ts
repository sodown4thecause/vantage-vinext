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

// "$MOON" style tickers need a letter first, so "$1,000" is not one.
const SPAM = /\b(crypto|airdrop|giveaway|presale|memecoin|token sale|web3|nft)\b|\$[A-Za-z]{2,6}\b/i;

export function isPromoSpam(text: string): boolean {
  return SPAM.test(text);
}

export function hasLink(text: string): boolean {
  return /https?:\/\//i.test(text);
}

/** The topic plus X advanced-search operators that remove most promotion at the source. */
export function liveXQuery(topic: string): string {
  return `${topic} -filter:links -filter:replies -giveaway -airdrop -crypto lang:en`;
}
