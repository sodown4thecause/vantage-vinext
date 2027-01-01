import type { AdapterEnv } from "@/lib/env";
import { isPaidCallDenied } from "@/lib/providers/paid-call";
import { providerFetch } from "@/lib/treg/client";

import { SEO_CAPABILITIES } from "./capabilities";
import type { SeoCapabilityId } from "./types";

const DATAFORSEO_BASE_URL = "https://api.dataforseo.com";
const DATAFORSEO_TIMEOUT_MS = 15_000;
const MAX_OBSERVATIONS = 8;
const MAX_SUMMARY_CHARS = 400;
const FALLBACK_SOURCE_URL = "https://dataforseo.com/";

const LOCATION_CODES: Record<string, number> = {
  us: 2840,
  gb: 2826,
  uk: 2826,
  ca: 2844,
  au: 2036,
  in: 2356,
  de: 2276,
  fr: 2250,
  es: 2724,
  it: 2380,
  br: 2076,
  mx: 2484,
  jp: 2392,
  sg: 2702,
  ae: 2784,
  za: 2710,
  nl: 2528,
  se: 2752,
  ch: 2756,
  ie: 2372,
  nz: 2554,
};

export type DataForSeoObservation = {
  summary: string;
  sourceUrl: string;
  observedAt: string;
  capability: SeoCapabilityId;
  costUsd: number;
};

export type DataForSeoCapabilityInput = {
  capability: SeoCapabilityId;
  site: string;
  market: string;
  question: string;
};

export type DataForSeoClientDeps = {
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
  env?: AdapterEnv;
  now?: () => Date;
  timeoutMs?: number;
  /** The customer this lookup is for. Required when treg is set up. */
  workspaceId?: string;
};

export type DataForSeoCapabilityResult = {
  observations: DataForSeoObservation[];
  costUsd: number;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function text(value: unknown): string {
  if (typeof value === "string") return value.trim();
  if (typeof value === "number" && Number.isFinite(value)) return String(value);
  return "";
}

function nonNegativeNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) && value >= 0
    ? value
    : undefined;
}

function safeHttpUrl(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.toString();
  } catch {
    return null;
  }
}

function siteFallbackUrl(site: string): string {
  const direct = safeHttpUrl(site);
  if (direct) return direct;
  const trimmed = site.trim();
  if (trimmed) {
    const candidate = safeHttpUrl(`https://${trimmed.replace(/^\/+/, "")}`);
    if (candidate) return candidate;
  }
  return FALLBACK_SOURCE_URL;
}

function normalizeTarget(site: string): string {
  const trimmed = site.trim();
  if (!trimmed) return "";
  const candidate = /^[a-z][a-z0-9+.-]*:\/\//i.test(trimmed)
    ? trimmed
    : `https://${trimmed}`;
  try {
    const url = new URL(candidate);
    const host = url.hostname.replace(/^www\./i, "");
    if (host) return host;
  } catch {
    // Fall through to the string cleanup below.
  }
  return (
    trimmed
      .replace(/^https?:\/\//i, "")
      .replace(/^www\./i, "")
      .split("/")[0] ?? ""
  );
}

function competitorFromQuestion(question: string, target: string): string | null {
  const matches =
    question.match(
      /\b(?:https?:\/\/)?(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\b/gi,
    ) ?? [];
  for (const match of matches) {
    const host = normalizeTarget(match);
    if (host && host !== target) return host;
  }
  return null;
}

function locationCodeForMarket(market: string): number {
  const value = market.trim().toLowerCase();
  if (/^\d+$/.test(value)) return Number(value);
  return LOCATION_CODES[value] ?? LOCATION_CODES.us!;
}

function buildRequestBody(
  input: DataForSeoCapabilityInput,
): Record<string, unknown>[] {
  const target = normalizeTarget(input.site);
  const question = input.question.trim();
  const keyword = question || target;
  const locationCode = locationCodeForMarket(input.market);
  const languageCode = "en";

  switch (input.capability) {
    case "keyword_gap": {
      const competitor = competitorFromQuestion(question, target);
      if (!competitor) {
        throw new Error(
          "DataForSEO keyword_gap requires a distinct competitor domain in the question",
        );
      }
      return [
        {
          target1: target,
          target2: competitor,
          location_code: locationCode,
          language_code: languageCode,
          limit: MAX_OBSERVATIONS,
          include_serp_info: true,
        },
      ];
    }
    case "keyword_volume":
      return [
        {
          keywords: [keyword],
          location_code: locationCode,
          language_code: languageCode,
        },
      ];
    case "serp_snapshot":
      return [
        {
          keyword,
          location_code: locationCode,
          language_code: languageCode,
          depth: 10,
        },
      ];
    case "backlink_profile":
      return [
        {
          target,
          mode: "as_is",
          limit: MAX_OBSERVATIONS,
        },
      ];
    case "referring_domain_pull":
      return [
        {
          target,
          limit: MAX_OBSERVATIONS,
          order_by: ["rank,desc"],
        },
      ];
    default:
      throw new Error(`Unsupported SEO capability: ${String(input.capability)}`);
  }
}

function joinParts(parts: string[]): string {
  return parts.filter((part) => part.length > 0).join(" ");
}

function boundSummary(
  raw: string,
  capability: SeoCapabilityId,
  index: number,
): string {
  const collapsed = raw.replace(/\s+/g, " ").trim();
  const base =
    collapsed || `DataForSEO ${capability} observation ${index + 1}`;
  if (base.length <= MAX_SUMMARY_CHARS) return base;
  return `${base.slice(0, MAX_SUMMARY_CHARS - 3)}...`;
}

function rowToObservation(args: {
  capability: SeoCapabilityId;
  row: unknown;
  index: number;
  fallbackUrl: string;
  observedAt: string;
  costUsd: number;
}): DataForSeoObservation {
  const { capability, row, index, fallbackUrl, observedAt, costUsd } = args;
  const record = isRecord(row) ? row : {};
  let summary = "";
  let sourceUrl: string | null = null;

  switch (capability) {
    case "serp_snapshot": {
      const title = text(record.title);
      const description = text(record.description);
      const rank = text(record.rank_group ?? record.rank_absolute);
      summary = joinParts([
        rank ? `#${rank}` : "",
        title,
        description ? `— ${description}` : "",
      ]);
      sourceUrl = safeHttpUrl(record.url);
      break;
    }
    case "keyword_gap": {
      const keyword = text(record.keyword);
      const volume = text(record.search_volume);
      const first = isRecord(record.first_domain_serp_element)
        ? record.first_domain_serp_element
        : null;
      const second = isRecord(record.second_domain_serp_element)
        ? record.second_domain_serp_element
        : null;
      const firstTitle = first ? text(first.title) : "";
      const firstDescription = first ? text(first.description) : "";
      const firstRank = first
        ? text(first.rank_group ?? first.rank_absolute)
        : "";
      const secondRank = second
        ? text(second.rank_group ?? second.rank_absolute)
        : "";
      summary = joinParts([
        keyword ? `Keyword "${keyword}"` : "",
        volume ? `search volume ${volume}` : "",
        firstRank ? `site rank ${firstRank}` : "",
        secondRank ? `competitor rank ${secondRank}` : "",
        firstTitle ? `— ${firstTitle}` : "",
        firstDescription,
      ]);
      sourceUrl =
        safeHttpUrl(first?.url) ?? safeHttpUrl(second?.url);
      break;
    }
    case "keyword_volume": {
      const keyword = text(record.keyword);
      const volume = text(record.search_volume);
      const competition = text(record.competition);
      const cpc = text(record.cpc);
      summary = joinParts([
        keyword ? `Keyword "${keyword}"` : "",
        volume ? `search volume ${volume}` : "",
        competition ? `competition ${competition}` : "",
        cpc ? `CPC $${cpc}` : "",
      ]);
      sourceUrl = safeHttpUrl(record.url);
      break;
    }
    case "backlink_profile": {
      const domainFrom = text(record.domain_from);
      const urlFrom = safeHttpUrl(record.url_from);
      const urlTo = safeHttpUrl(record.url_to);
      const anchor = text(record.anchor);
      const rank = text(record.rank);
      summary = joinParts([
        `Backlink from ${domainFrom || "unknown source"}`,
        anchor ? `anchor "${anchor}"` : "",
        urlTo ? `to ${urlTo}` : "",
        rank ? `rank ${rank}` : "",
      ]);
      sourceUrl = urlFrom ?? safeHttpUrl(record.url);
      break;
    }
    case "referring_domain_pull": {
      const domain = text(record.domain);
      const backlinks = text(record.backlinks);
      const referringDomains = text(record.referring_domains);
      const rank = text(record.rank);
      summary = joinParts([
        domain ? `Referring domain ${domain}` : "",
        backlinks ? `${backlinks} backlinks` : "",
        referringDomains ? `${referringDomains} referring domains` : "",
        rank ? `rank ${rank}` : "",
      ]);
      sourceUrl =
        safeHttpUrl(record.url) ??
        (domain ? safeHttpUrl(`https://${domain}`) : null);
      break;
    }
    default:
      break;
  }

  return {
    summary: boundSummary(summary, capability, index),
    sourceUrl: sourceUrl ?? fallbackUrl,
    observedAt,
    capability,
    costUsd,
  };
}

/** The ISO country for a stored market such as "uk" or "us", else null. */
export function countryIsoForMarket(market: string | null | undefined): string | null {
  const value = (market ?? "").trim().toLowerCase();
  if (!Object.hasOwn(LOCATION_CODES, value)) return null;
  return value === "uk" ? "GB" : value.toUpperCase();
}

/**
 * A failed request. `sent` is false only when nothing left this process, so
 * nothing can have been billed. `costUsd` is set when DataForSEO reported one.
 */
export class DataForSeoRequestError extends Error {
  constructor(
    message: string,
    readonly sent = true,
    readonly costUsd?: number,
  ) {
    super(message);
  }
}

/** What DataForSEO says it charged: the request total, or its tasks added up. */
function reportedCost(payload: unknown): number | undefined {
  if (!isRecord(payload)) return undefined;
  const costs = (Array.isArray(payload.tasks) ? payload.tasks : [])
    .flatMap((task) => (isRecord(task) ? nonNegativeNumber(task.cost) ?? [] : []));
  return nonNegativeNumber(payload.cost) ?? (costs.length ? costs.reduce((sum, cost) => sum + cost, 0) : undefined);
}

/** One authenticated live POST, with the shared credential, timeout and status checks. */
export async function postDataForSeo(
  endpoint: string,
  requestBody: Record<string, unknown>[],
  /** What the lookup is for, as shown on the usage page. */
  feature: string,
  deps: DataForSeoClientDeps = {},
): Promise<{ payload: Record<string, unknown>; tasks: unknown[] }> {
  const env = deps.env ?? process.env;
  // The official DataForSEO MCP/CLI uses DATAFORSEO_LOGIN; accept it as an
  // alias for the app's original DATAFORSEO_USERNAME name.
  const username = env.DATAFORSEO_USERNAME || env.DATAFORSEO_LOGIN;
  const password = env.DATAFORSEO_PASSWORD;
  const send = providerFetch({
    provider: "dataforseo", feature, workspaceId: deps.workspaceId, env, fetchImpl: deps.fetchImpl,
    costOf: reportedCost,
  });
  if (!send.viaTreg && (!username?.trim() || !password?.trim())) {
    throw new DataForSeoRequestError(
      "DataForSEO credentials are missing; set DATAFORSEO_USERNAME and DATAFORSEO_PASSWORD.",
      false,
    );
  }

  const authorization = send.viaTreg ? undefined : `Basic ${btoa(`${username}:${password}`)}`;
  const url = `${DATAFORSEO_BASE_URL}${endpoint}`;

  const timeoutMs =
    typeof deps.timeoutMs === "number" &&
    Number.isFinite(deps.timeoutMs) &&
    deps.timeoutMs > 0
      ? deps.timeoutMs
      : DATAFORSEO_TIMEOUT_MS;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  let payload: unknown;
  // The timeout covers reading the body too.
  try {
    let response: Response;
    try {
      response = await send.fetch(url, {
        method: "POST",
        headers: {
          ...(authorization ? { Authorization: authorization } : {}),
          "Content-Type": "application/json",
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        throw new DataForSeoRequestError("DataForSEO request timed out");
      }
      // treg refused before calling DataForSEO, so nothing was billed.
      if (isPaidCallDenied(error)) {
        throw new DataForSeoRequestError("DataForSEO spending cap reached", false);
      }
      const detail =
        error instanceof Error && error.message ? `: ${error.message}` : "";
      throw new DataForSeoRequestError(`DataForSEO request failed${detail}`);
    }

    if (!response.ok) {
      throw new DataForSeoRequestError(
        `DataForSEO request failed with status ${response.status}`,
      );
    }

    try {
      payload = await response.json();
    } catch {
      throw new DataForSeoRequestError(
        controller.signal.aborted
          ? "DataForSEO request timed out"
          : "DataForSEO response could not be parsed",
      );
    }
  } finally {
    clearTimeout(timeout);
  }
  if (!isRecord(payload)) {
    throw new DataForSeoRequestError("DataForSEO response could not be parsed");
  }
  if (
    typeof payload.status_code === "number" &&
    payload.status_code !== 20000
  ) {
    throw new DataForSeoRequestError(
      `DataForSEO request failed with status ${payload.status_code}`,
      true,
      reportedCost(payload),
    );
  }
  const tasks = payload.tasks;
  if (!Array.isArray(tasks) || tasks.length === 0) {
    throw new DataForSeoRequestError(
      "DataForSEO response could not be parsed: missing tasks",
      true,
      reportedCost(payload),
    );
  }
  return { payload, tasks };
}

export async function runDataForSeoCapability(
  input: DataForSeoCapabilityInput,
  deps: DataForSeoClientDeps = {},
): Promise<DataForSeoCapabilityResult> {
  const capability = SEO_CAPABILITIES[input.capability];
  if (!capability) {
    throw new Error(`Unsupported SEO capability: ${String(input.capability)}`);
  }

  const { payload, tasks } = await postDataForSeo(
    capability.endpoint,
    buildRequestBody(input),
    input.capability,
    deps,
  );

  let responseCost = nonNegativeNumber(payload.cost);
  const rows: unknown[] = [];
  for (const task of tasks) {
    if (!isRecord(task)) {
      throw new Error("DataForSEO response could not be parsed: invalid task");
    }
    if (
      typeof task.status_code === "number" &&
      task.status_code !== 20000
    ) {
      throw new Error(`DataForSEO task failed with status ${task.status_code}`);
    }
    responseCost ??= nonNegativeNumber(task.cost);
    if (!Array.isArray(task.result)) {
      throw new Error(
        "DataForSEO response could not be parsed: missing task result",
      );
    }
    for (const entry of task.result) {
      if (isRecord(entry) && Object.prototype.hasOwnProperty.call(entry, "items")) {
        // DataForSEO's zero-results shape carries metadata plus items: null.
        // Never promote that wrapper into a fabricated observation.
        if (Array.isArray(entry.items)) rows.push(...entry.items);
        continue;
      }
      rows.push(entry);
    }
  }

  const observedAt = (deps.now?.() ?? new Date()).toISOString();
  const fallbackUrl = siteFallbackUrl(input.site);
  const costUsd = responseCost ?? capability.estimateUsd;
  const observations = rows
    .slice(0, MAX_OBSERVATIONS)
    .map((row, index) =>
      rowToObservation({
        capability: input.capability,
        row,
        index,
        fallbackUrl,
        observedAt,
        costUsd,
      }),
    );

  return { observations, costUsd };
}
