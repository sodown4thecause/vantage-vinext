/** The questions an AI answer check asks, and how an answer is read. Pure. */
import { safeName } from "@/lib/prompts/suggest";
import { parseSafeHttpUrl } from "@/lib/ui/safe-http-url";

export type AiCheckQuestion = { kind: "category" | "brand"; prompt: string };

const MAX_PROMPT_CHARS = 500;
const MAX_URLS = 20;
const MAX_URL_CHARS = 2_000;
export const MAX_ANSWER_CHARS = 8_000;

/* -------------------------------- questions ------------------------------- */

/** A stored phrase that is safe to send as written, or null. Punctuation is allowed. */
function phrase(value: unknown, maxChars: number, maxWords: number): string | null {
  if (typeof value !== "string") return null;
  const text = value.replace(/\s+/g, " ").trim().replace(/[.!?;,]+$/, "");
  return safeName(text.replace(/[,()’']/g, ""), maxChars, maxWords) ? text : null;
}

type ProfileFields = {
  product?: string | null;
  category?: string | null;
  audience?: string | null;
  topics?: string[] | null;
};

/**
 * Two category questions that do not name the brand, and one that does. Only
 * the product name, category and audience are ever read.
 */
export function buildAiCheckQuestions(input: {
  confirmed: ProfileFields | undefined;
  profile: ProfileFields | null;
}): { product: string; questions: AiCheckQuestion[] } | null {
  const { confirmed, profile } = input;
  const product = safeName(confirmed?.product) ?? safeName(profile?.product);
  // The workspace profile has no category, so its first topic stands in.
  const category = phrase(confirmed?.category, 100, 12) ?? phrase(profile?.topics?.[0], 100, 12);
  if (!product || !category || namesBrand(category, product)) return null;
  const audience = phrase(confirmed?.audience, 200, 30) ?? phrase(profile?.audience, 200, 30);
  const best = /\b(tools?|software|platforms?|apps?|services?)$/i.test(category)
    ? `What are the best ${category}?`
    : `What are the best tools for ${category}?`;
  const second = audience && !namesBrand(audience, product)
    ? `Which ${category} options would you recommend for ${audience}?`
    : `How should I choose a tool for ${category}?`;
  const ask = (kind: AiCheckQuestion["kind"], prompt: string) => ({ kind, prompt: prompt.slice(0, MAX_PROMPT_CHARS) });
  return {
    product,
    questions: [ask("category", best), ask("category", second), ask("brand", `What is ${product} and who is it for?`)],
  };
}

/* --------------------------------- matching ------------------------------- */

/** Hosts many people publish on: citing one says nothing about the founder. */
const SHARED_HOSTS = new Set(["github.com", "gitlab.com", "x.com", "twitter.com", "linkedin.com", "reddit.com", "youtube.com", "medium.com", "dev.to", "producthunt.com", "npmjs.com", "facebook.com", "instagram.com"]);

export function ownDomainOf(website: string | null | undefined): string | null {
  const value = (website ?? "").trim();
  const url = parseSafeHttpUrl(/^[a-z][a-z0-9+.-]*:/i.test(value) ? value : `https://${value}`);
  const host = url?.hostname.toLowerCase().replace(/^www\./, "");
  return host && host.includes(".") && !SHARED_HOSTS.has(host) ? host : null;
}

const fold = (text: string) => text.normalize("NFC").replace(/’/g, "'");
const escape = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
const WORD = "\\p{L}\\p{N}\\p{M}_";

/** Whole words only: "Go" is not in "Google" or "go.dev", and "C" is not "C++". */
function namesBrand(text: string, product: string): boolean {
  const name = fold(product).trim().split(/\s+/).map(escape).join("\\s+");
  if (!name) return false;
  return new RegExp(`(?<![${WORD}]\\.?)${name}(?![${WORD}+#]|\\.[${WORD}])`, "iu").test(fold(text));
}

function namesDomain(text: string, domain: string): boolean {
  return new RegExp(`(?<![${WORD}-])${escape(domain)}(?![${WORD}-]|\\.[${WORD}])`, "iu").test(text);
}

const NUMBERED = /^([ \t]*)(?:#{1,6}[ \t]+)?(?:\*\*)?\d{1,3}[.)][ \t]+(.+)$/;
const BULLET = /^([ \t]*)[-*+•][ \t]+(.+)$/;

/** The top-level list items of one marker type, in order. */
function listItems(answer: string, marker: RegExp): string[] {
  const found = answer.split(/\r?\n/).flatMap((line) => {
    const match = marker.exec(line);
    return match ? [{ indent: match[1].length, text: match[2] }] : [];
  });
  const top = Math.min(...found.map((item) => item.indent));
  return found.filter((item) => item.indent === top).map((item) => item.text);
}

/** Safe http(s) links without tracking parameters, de-duplicated and capped. */
export function cleanCitedUrls(urls: string[]): string[] {
  const out = new Set<string>();
  for (const raw of urls) {
    const url = parseSafeHttpUrl(raw);
    if (!url) continue;
    for (const key of [...url.searchParams.keys()]) {
      if (/^(utm_.*|gclid|fbclid|msclkid|dclid|mc_cid|mc_eid|ref|ref_src)$/i.test(key)) url.searchParams.delete(key);
    }
    if (url.hash.startsWith("#:~:")) url.hash = "";
    if (url.href.length <= MAX_URL_CHARS) out.add(url.href);
    if (out.size === MAX_URLS) break;
  }
  return [...out];
}

export function analyseAnswer(input: {
  answer: string;
  citations: string[];
  product: string;
  ownDomain: string | null;
}): { brandMentioned: boolean; brandPosition: number | null; citedUrls: string[] } {
  const { product, ownDomain } = input;
  const named = (text: string) => namesBrand(text, product) || (ownDomain !== null && namesDomain(text, ownDomain));
  const citedUrls = cleanCitedUrls(input.citations);
  const ownCited = ownDomain !== null && citedUrls.some((url) => {
    const host = new URL(url).hostname.toLowerCase();
    return host === ownDomain || host.endsWith(`.${ownDomain}`);
  });
  let brandPosition: number | null = null;
  for (const marker of [NUMBERED, BULLET]) {
    const index = listItems(input.answer, marker).findIndex(named);
    if (index >= 0) {
      brandPosition = index + 1;
      break;
    }
  }
  return { brandMentioned: named(input.answer) || ownCited, brandPosition, citedUrls };
}
