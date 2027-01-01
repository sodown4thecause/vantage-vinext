import type { Area, Topic } from "./types";

type Row = [key: string, question: string, queries: string[], platformRule?: true];

const list = (area: Area, reviewDays: Topic["reviewDays"], rows: Row[]): Topic[] =>
  rows.map(([key, question, queries, platformRule]) => ({
    key, area, question, queries, reviewDays, ...(platformRule ? { platformRule } : {}),
  }));

/** Closed list: the function only researches these, and the chat only retrieves these. */
export const TOPICS: readonly Topic[] = [
  ...list("geo", 30, [
    ["llms-txt-citations", "Does publishing llms.txt increase AI citations?", ["llms.txt AI citations study", "llms.txt effect on AI search"], true],
    ["ai-citation-drivers", "Do brand mentions on other sites predict AI citations better than backlinks?", ["AI citation factors study brand mentions backlinks"]],
    ["ai-citation-rankings", "Does ranking high in organic search increase the chance of an AI citation?", ["AI Overview citations organic ranking overlap study"]],
    ["ai-answer-structure", "Does leading with a direct answer increase AI citations?", ["answer first content structure AI citations study"]],
    ["ai-crawler-access", "Do you need to allow AI search crawlers to be cited by AI answers?", ["AI search crawler robots.txt citations", "OAI-SearchBot PerplexityBot robots.txt"], true],
    ["ai-overview-click-loss", "Do AI Overviews reduce clicks to organic results?", ["AI Overviews click-through rate study"]],
    ["ai-overview-optimisation", "Does appearing in AI Overviews require special optimisation beyond normal SEO?", ["Google AI features optimisation guidance"], true],
    ["brand-facts-correction", "Can you correct wrong facts about your brand in AI answers by updating public sources?", ["correct inaccurate brand information AI answers", "LLM wrong facts about brand fix"]],
    ["reddit-ai-answers", "Do Reddit discussions influence what AI answers say?", ["Reddit citations in AI answers study"]],
    ["pr-mentions-ai", "Do digital PR mentions increase visibility in AI answers?", ["digital PR mentions AI visibility study"]],
    ["freshness-ai-citations", "Are recently updated pages cited more often by AI answers?", ["content freshness AI citations study"]],
    ["schema-markup-ai", "Does schema markup increase AI citations?", ["schema markup AI citations experiment"]],
  ]),
  ...list("seo", 60, [
    ["original-data-citations", "Does publishing original data earn more links and AI citations?", ["original research earns backlinks citations study"]],
    ["datemodified-freshness", "Does updating dateModified without real changes improve rankings?", ["dateModified freshness byline dates rankings"], true],
    ["schema-markup-rankings", "Does schema markup improve search rankings?", ["structured data ranking effect study", "structured data ranking factor Google"], true],
    ["content-decay-refresh", "Does refreshing decaying pages recover search traffic?", ["content refresh traffic recovery case study"]],
    ["content-pruning", "Does removing low-traffic pages improve traffic to the rest of a site?", ["content pruning experiment results"]],
    ["kill-criteria", "Should a page with no clicks after six months be removed or merged?", ["when to delete or consolidate pages with no traffic"]],
    ["topical-clusters", "Do topic clusters improve search rankings?", ["topic cluster rankings study"]],
    ["internal-links", "Does adding relevant internal links improve rankings?", ["internal linking experiment rankings results"]],
    ["programmatic-pages", "Can programmatic pages be published at scale without harming search performance?", ["programmatic SEO scaled content abuse policy"], true],
    ["ai-written-content", "Can AI-written content rank in search without being penalised?", ["Google AI-generated content guidance rankings"], true],
    ["title-rewrites", "Does rewriting titles improve click-through from search?", ["title tag test click-through rate results"]],
  ]),
  ...list("content", 90, [
    ["first-hand-experience", "Does showing first-hand experience improve search performance?", ["first-hand experience E-E-A-T rankings"]],
    ["comparison-pages", "Do comparison and alternatives pages bring qualified search traffic?", ["comparison alternatives pages conversion case study"]],
    ["publishing-frequency", "Does publishing more often increase search traffic?", ["publishing frequency organic traffic study"]],
    ["content-length", "Does longer content rank better?", ["content length ranking study"]],
  ]),
  ...list("listening", 90, [
    ["listening-signal-noise", "Does filtering by buying intent reduce noise in social listening?", ["social listening signal to noise buying intent"]],
    ["intent-classification", "Can automated classification reliably spot buying intent in posts?", ["purchase intent detection social media posts accuracy"]],
    ["response-time", "Does replying within a few hours get better results than replying later?", ["response time social media reply engagement study"]],
    ["thread-attribution", "Can deals be reliably attributed to community threads?", ["dark social attribution community deals"]],
    ["keyword-alerts", "Are keyword alerts enough to find buying conversations?", ["keyword monitoring alerts miss buying conversations"]],
  ]),
  ...list("replying", 90, [
    ["reply-usefulness", "Do replies that fully answer the question do better than short promotional replies?", ["helpful replies versus promotional comments study"]],
    ["reply-disclosure", "Must you disclose your affiliation when recommending your own product in a reply?", ["disclose material connection endorsement social media comment"], true],
    ["self-promotion-limits", "Do community platforms limit how much you can promote your own product?", ["self-promotion rules spam policy community"], true],
    ["public-vs-dm", "Should you answer publicly before sending a direct message?", ["public reply versus direct message outreach community"]],
    ["unsolicited-dm", "Is sending unsolicited direct messages to people from threads allowed?", ["unsolicited direct messages spam policy"], true],
    ["escalation", "Should complaints, legal threats and safety reports go to a person instead of a templated reply?", ["social media escalation complaint legal safety guidance"]],
    ["hn-etiquette", "Is using Hacker News mainly to promote your own product acceptable?", ["Hacker News guidelines self-promotion Show HN"], true],
    ["ai-drafted-replies", "Do community platforms allow AI-generated replies?", ["AI generated comments policy community platforms"], true],
    ["vote-requests", "Is asking others to upvote your posts allowed?", ["vote manipulation policy asking for upvotes"], true],
    ["linkedin-replies", "Does commenting on others' LinkedIn posts reach more buyers than posting alone?", ["LinkedIn commenting reach study"]],
    ["x-replies", "Do replies on X grow reach for small accounts?", ["X replies reach small accounts data"]],
  ]),
];

const byKey = new Map(TOPICS.map((topic) => [topic.key, topic]));
export const topicFor = (key: string): Topic | undefined => byKey.get(key);
