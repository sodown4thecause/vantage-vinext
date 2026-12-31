export type WorkspaceProfile = {
  product: string | null;
  audience: string | null;
  competitors: string[];
  communities: string[];
  topics: string[];
  website: string | null;
  market: string | null;
  updatedAt: string | null;
};

export type WorkspaceProfilePatch = Partial<
  Pick<
    WorkspaceProfile,
    | "product"
    | "audience"
    | "competitors"
    | "communities"
    | "topics"
    | "website"
    | "market"
  >
>;

function cleanString(value: string | null | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

function cleanList(values: string[] | undefined): string[] | undefined {
  if (!Array.isArray(values)) return undefined;
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of values) {
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out.length > 0 ? out : undefined;
}

/** Splits a patch into fields that are still empty and names of fields that would be replaced. */
export function fillGaps(
  current: WorkspaceProfile | null,
  patch: WorkspaceProfilePatch,
): { fill: WorkspaceProfilePatch; kept: string[] } {
  const fill: WorkspaceProfilePatch = {};
  const kept: string[] = [];
  for (const key of Object.keys(patch) as (keyof WorkspaceProfilePatch)[]) {
    const held = current?.[key];
    if (!held?.length) Object.assign(fill, { [key]: patch[key] });
    else if (JSON.stringify(held) !== JSON.stringify(patch[key])) kept.push(key);
  }
  return { fill, kept };
}

/** Blank values are dropped, so they keep what is stored. With `clearLists` an empty list is a choice. */
export function cleanProfilePatch(
  patch: WorkspaceProfilePatch,
  options: { clearLists?: boolean } = {},
): WorkspaceProfilePatch {
  const lists = (values: string[] | undefined) => cleanList(values) ?? (options.clearLists && values ? [] : undefined);
  const cleaned: WorkspaceProfilePatch = {};

  const product = cleanString(patch.product);
  if (product !== undefined) cleaned.product = product;
  const audience = cleanString(patch.audience);
  if (audience !== undefined) cleaned.audience = audience;
  const website = cleanString(patch.website);
  if (website !== undefined) cleaned.website = website;
  const market = cleanString(patch.market);
  if (market !== undefined) cleaned.market = market;

  const competitors = lists(patch.competitors);
  if (competitors !== undefined) cleaned.competitors = competitors;
  const communities = lists(patch.communities);
  if (communities !== undefined) cleaned.communities = communities;
  const topics = lists(patch.topics);
  if (topics !== undefined) cleaned.topics = topics;

  return cleaned;
}

export function isProfileComplete(profile: WorkspaceProfile | null): boolean {
  if (!profile) return false;
  return (
    typeof profile.product === "string" &&
    profile.product.trim().length > 0 &&
    typeof profile.audience === "string" &&
    profile.audience.trim().length > 0
  );
}

function formatField(value: string | string[] | null | undefined): string {
  if (Array.isArray(value)) {
    const items = value.filter((item) => item && item.trim().length > 0);
    return items.length > 0 ? items.join(", ") : "not set";
  }
  if (typeof value === "string" && value.trim().length > 0) return value.trim();
  return "not set";
}

export function profilePromptBlock(profile: WorkspaceProfile | null): string {
  const lines = [
    `Product: ${formatField(profile?.product)}`,
    `Audience: ${formatField(profile?.audience)}`,
    `Competitors: ${formatField(profile?.competitors)}`,
    `Communities: ${formatField(profile?.communities)}`,
    `Topics: ${formatField(profile?.topics)}`,
    `Website: ${formatField(profile?.website)}`,
    `Market: ${formatField(profile?.market)}`,
    `Updated at: ${formatField(profile?.updatedAt)}`,
  ];
  const block = lines.join("\n");
  if (!profile) {
    return `${block}\nProfile incomplete: ask the user to complete onboarding to set their workspace profile.`;
  }
  return block;
}

export function seoDefaults(
  profile: WorkspaceProfile | null,
): { site?: string; market?: string } {
  const defaults: { site?: string; market?: string } = {};
  if (!profile) return defaults;
  const site = cleanString(profile.website);
  if (site !== undefined) defaults.site = site;
  const market = cleanString(profile.market);
  if (market !== undefined) defaults.market = market;
  return defaults;
}
