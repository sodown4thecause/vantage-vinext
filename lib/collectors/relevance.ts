/** Filters for live scans: keep posts a person could answer, drop the rest. */

/*
 * A topic is either plain words or X-style groups, e.g.
 * ("how do I get" OR "how did you get") ("first users" OR "first customers").
 * Every group must match; inside a group any one alternative will do.
 */
function groups(query: string): string[][] {
  const found: string[][] = [];
  const short: string[][] = [];
  for (const [, group, phrase, word] of query.matchAll(/\(([^)]*)\)|"([^"]*)"|([^\s()"]+)/g)) {
    if (group !== undefined) {
      const any = group.split(/\s+OR\s+/).map(part => part.replace(/"/g, "").trim()).filter(Boolean);
      if (any.length) found.push(any);
    } else if (phrase !== undefined) {
      if (phrase.trim()) found.push([phrase.trim()]);
    } else if (word && word !== "OR" && !word.startsWith("-") && !word.includes(":")) {
      // Plain words match one by one; very short ones are too common to mean anything.
      for (const part of word.split(/[^\p{L}\p{N}]+/u).filter(Boolean)) (part.length > 2 ? found : short).push([part]);
    }
  }
  // A topic made only of short words ("AI UX") is matched on those.
  return found.length ? found : short;
}

const normalize = (text: string): string => text.toLowerCase().replace(/’/g, "'").replace(/\s+/g, " ");

export function mentionsQuery(query: string, text: string): boolean {
  const haystack = normalize(text);
  const wanted = groups(query);
  if (!wanted.length) return haystack.includes(normalize(query));
  return wanted.every(any => any.some(term => haystack.includes(normalize(term))));
}

/** Every word and phrase in a topic, for ranking against a post. */
export function queryTerms(query: string): string[] {
  // A plain topic stays one phrase, as it was ranked before.
  return /[("]/.test(query) ? groups(query).flat() : [query];
}

const FILLER = new Set(["how", "did", "does", "you", "get", "where", "can", "the", "for"]);

/** The same topic in Reddit's boolean syntax, for providers that support it. */
export function redditQuery(query: string): string {
  if (!/[("]/.test(query)) return query;
  return groups(query).map(any => {
    const terms = any.map(term => `"${term}"`).join(" OR ");
    return any.length > 1 ? `(${terms})` : terms;
  }).join(" AND ");
}

/** For searches without OR, ask for the first alternative of each group, without filler. */
export function plainQuery(query: string): string {
  if (!/[("]/.test(query)) return query;
  return groups(query).flatMap(([first]) => first!.split(/\s+/))
    .filter(word => word.length > 2 && !FILLER.has(word.toLowerCase()))
    .join(" ");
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
  // An attached picture shows up as a trailing t.co link; real link posts are
  // already excluded by `-filter:links`, so only links within the text count.
  return /https?:\/\/|\bwww\./i.test(text.replace(/(\s*https:\/\/t\.co\/\w+)+\s*$/i, ""));
}

/** The topic plus X advanced-search operators that remove most promotion at the source. */
export function liveXQuery(topic: string): string {
  return `${topic} -filter:links -filter:replies -giveaway -airdrop -crypto lang:en`;
}
