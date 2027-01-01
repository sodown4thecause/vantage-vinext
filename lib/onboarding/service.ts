/** What an answer or a research run does. Routes authorize, then call these. */
import { isProfileComplete, type WorkspaceProfile } from "@/lib/chat/profile";
import { getProfileStore, type ProfileStore } from "@/lib/chat/profile-store";
import { getGscService, type GscService } from "@/lib/integrations/google-search-console/service";
import { ingestEvidence, retireDocuments, retireEvidence, type IngestDoc } from "@/lib/rag/ingest";
import { applyAnswer, initialState, OnboardingError } from "./flow";
import { researchCompany, ResearchError } from "./research";
import { getOnboardingStore, toState, type OnboardingStore } from "./store";
import type { ConfirmedProfile, OnboardingState } from "./types";

export type OnboardingDeps = {
  store?: OnboardingStore;
  profiles?: ProfileStore;
  ingest?: typeof ingestEvidence;
  retire?: typeof retireEvidence;
  retireDocuments?: typeof retireDocuments;
  gsc?: Pick<GscService, "getSummary">;
  research?: typeof researchCompany;
  now?: () => Date;
};

/** The saved profile as the chat edits it. The profile wins; only onboarding holds the extra detail. */
function confirmedFrom(profile: WorkspaceProfile, saved?: ConfirmedProfile): ConfirmedProfile {
  return {
    product: profile.product!, audience: profile.audience!,
    category: saved?.category ?? "", positioning: saved?.positioning ?? "",
    competitors: profile.competitors.map((name) => saved?.competitors.find((item) => item.name === name) ?? { name, url: "", difference: "" }),
    topics: profile.topics, communities: profile.communities,
  };
}

export async function readOnboarding(workspaceId: string, deps: OnboardingDeps = {}): Promise<OnboardingState> {
  const record = await (deps.store ?? getOnboardingStore()).get(workspaceId);
  if (record && !record.completedAt) return toState(record, deps.now?.());
  const state = record ? toState(record, deps.now?.()) : initialState();
  const profile = await (deps.profiles ?? getProfileStore()).get(workspaceId);
  if (!profile || !isProfileComplete(profile)) return state;
  // A profile from before onboarding existed is finished, and can be edited like any other.
  return {
    ...state,
    step: "done",
    completedAt: state.completedAt ?? profile.updatedAt ?? (deps.now?.() ?? new Date()).toISOString(),
    answers: {
      ...state.answers,
      ...(profile.website ? { website: profile.website } : {}),
      confirmed: confirmedFrom(profile, state.answers.confirmed),
    },
  };
}

/** Evidence is a copy for retrieval: losing it must not lose the founder's answer. */
async function quietly(work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    console.error("[onboarding] evidence not saved", error instanceof Error ? error.name : "UnknownError");
  }
}

function confirmedDocs(state: OnboardingState): IngestDoc[] {
  const { website, confirmed } = state.answers;
  if (!confirmed) return [];
  const doc = (externalId: string, title: string, body: string): IngestDoc =>
    ({ source: "onboarding", externalId, title, body, url: website ?? null });
  const lines = (entries: [string, string | undefined][]) =>
    entries.filter(([, value]) => value).map(([label, value]) => `${label}: ${value}`).join("\n");
  return [
    doc("profile", "Product profile (confirmed by the founder)", lines([
      ["Product", confirmed.product], ["Category", confirmed.category], ["Buyer", confirmed.audience],
      ["Website", website], ["Topics", confirmed.topics.join(", ")], ["Communities", confirmed.communities.join(", ")],
    ])),
    doc("positioning", "Positioning (confirmed by the founder)", confirmed.positioning),
    doc("competitors", "Competitors (confirmed by the founder)", confirmed.competitors
      .map(({ name, url, difference }) => [name, url && `(${url})`, difference && `: ${difference}`].filter(Boolean).join(" "))
      .join("\n")),
  ];
}

function proofDocs({ answers }: OnboardingState): IngestDoc[] {
  return [
    { source: "onboarding", externalId: "proof", title: "What the founder can prove first-hand", body: answers.proof ?? "" },
    {
      source: "onboarding", externalId: "off-limits", title: "Never claim or mention",
      body: answers.offLimits ? `Replies and articles must never claim or mention this: ${answers.offLimits}` : "",
    },
  ];
}

export async function submitAnswer(
  workspaceId: string,
  userId: string,
  answer: unknown,
  deps: OnboardingDeps = {},
): Promise<OnboardingState> {
  const store = deps.store ?? getOnboardingStore();
  const state = await readOnboarding(workspaceId, deps);
  const next = applyAnswer(state, answer, deps.now?.());
  const step = (answer as { step: string }).step;

  if (step === "search_console" && next.answers.searchConsole === "connected") {
    const summary = await (deps.gsc ?? getGscService()).getSummary(workspaceId, userId);
    if (!summary.connected) throw new OnboardingError("not_connected");
  }
  if (step === "confirm") {
    const confirmed = next.answers.confirmed!;
    // The profile is where confirmed facts live, so a failure here fails the answer.
    await (deps.profiles ?? getProfileStore()).merge(workspaceId, {
      product: confirmed.product,
      audience: confirmed.audience,
      competitors: confirmed.competitors.map((competitor) => competitor.name),
      communities: confirmed.communities,
      topics: confirmed.topics,
      website: next.answers.website,
    }, { clearLists: true });
  }
  // Before the end, a new website is saved with the profile it leads to.
  if (step === "website" && next.completedAt && next.answers.website) {
    await (deps.profiles ?? getProfileStore()).merge(workspaceId, { website: next.answers.website });
  }

  const websiteChanged = Boolean(state.answers.website) && state.answers.website !== next.answers.website;
  await store.save(workspaceId, { step: next.step, answers: next.answers, completedAt: next.completedAt }, websiteChanged);

  const ingest = deps.ingest ?? ingestEvidence;
  const retire = deps.retire ?? retireEvidence;
  if (websiteChanged) await quietly(() => retire(workspaceId, "website"));
  if (step === "confirm" || step === "proof") {
    const docs = step === "confirm" ? confirmedDocs(next) : proofDocs(next);
    // Anything the founder cleared is retired; ingest replaces the rest.
    const cleared = docs.filter((doc) => !doc.body).map((doc) => doc.externalId);
    await quietly(async () => {
      if (cleared.length) {
        const all = ["profile", "positioning", "competitors", "proof", "off-limits"];
        await retire(workspaceId, "onboarding", all.filter((id) => !cleared.includes(id)));
      }
      await ingest(workspaceId, docs);
    });
  }
  return next;
}

export type ResearchOutcome = { status: 200 | 409 | 429; state: OnboardingState; message?: string };

export async function runResearch(workspaceId: string, deps: OnboardingDeps = {}): Promise<ResearchOutcome> {
  const store = deps.store ?? getOnboardingStore();
  const now = deps.now?.() ?? new Date();
  const outcome = async (status: ResearchOutcome["status"], message?: string): Promise<ResearchOutcome> =>
    ({ status, state: await readOnboarding(workspaceId, deps), ...(message ? { message } : {}) });

  const record = await store.get(workspaceId);
  const website = record?.answers.website;
  if (!website || record.completedAt || !(await store.claimResearch(workspaceId, now))) return outcome(409);
  if (!(await store.reserveRun(workspaceId))) {
    await store.finishResearch(workspaceId, now, "failed", null);
    return outcome(429, "I have already looked three times today. Please fill this in yourself.");
  }
  try {
    const { draft, pages } = await (deps.research ?? researchCompany)({ workspaceId, website });
    const current = await store.get(workspaceId);
    // The founder may have changed the website while this ran.
    if (current?.researchStartedAt?.getTime() === now.getTime()) {
      await quietly(() => (deps.ingest ?? ingestEvidence)(workspaceId, pages.map((page) => ({
        source: "website", externalId: page.url, url: page.url, title: page.title || page.url, body: page.markdown,
      }))));
      // Changed while those pages were being saved: these belong to the old site. Another run may have saved the new one's.
      if ((await store.get(workspaceId))?.answers.website !== website) {
        await quietly(() => (deps.retireDocuments ?? retireDocuments)(workspaceId, "website", pages.map((page) => page.url)));
      }
    }
    await store.finishResearch(workspaceId, now, "ready", draft);
    return outcome(200);
  } catch (error) {
    await store.finishResearch(workspaceId, now, "failed", null);
    return outcome(200, error instanceof ResearchError ? error.message : "I could not research your site. Please fill this in yourself.");
  }
}
