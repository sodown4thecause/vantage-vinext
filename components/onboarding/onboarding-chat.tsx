"use client";

/**
 * The first-run conversation: one question at a time, answers as user bubbles,
 * the input at the bottom. State lives on the server; this only draws it and
 * sends one answer at a time.
 */
import { useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";

import { BrandLogo } from "@/components/brand-logo";
import { GOAL_LABELS, LABELS, NOTES, PLACE_LABELS, progress, QUESTIONS, transcript } from "@/lib/onboarding/copy";
import { currentQuestion, type OnboardingAnswer, type Question } from "@/lib/onboarding/flow";
import { GOALS, PLACES, type OnboardingState, type OnboardingStep, type Place } from "@/lib/onboarding/types";

export type OnboardingGsc = { connected: boolean; selectedSiteUrl: string | null };

const API = "/api/workspace/onboarding";
const GSC_API = "/api/integrations/google-search-console";
const POLL_MS = 5_000;

const ring = "focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400 focus-visible:ring-offset-2 focus-visible:ring-offset-[#08090b]";
const primary = `rounded-full bg-orange-400 px-4 py-2 text-sm font-medium text-neutral-950 motion-safe:transition-colors hover:bg-orange-300 disabled:bg-white/10 disabled:text-neutral-500 ${ring}`;
const quiet = `rounded-full px-3 py-2 text-sm text-neutral-400 hover:bg-white/5 hover:text-white disabled:opacity-50 ${ring}`;
const chip = (on: boolean) =>
  `rounded-full border px-4 py-2 text-sm motion-safe:transition-colors disabled:opacity-50 ${ring} ${
    on ? "border-orange-400 bg-orange-400/15 text-orange-200" : "border-white/10 bg-white/5 text-neutral-200 hover:border-white/25"}`;
const field = `w-full rounded-xl border border-white/10 bg-[#141518] px-3 py-2.5 text-[15px] leading-6 text-neutral-100 placeholder:text-neutral-500 ${ring}`;
const panel = "rounded-2xl border border-white/10 bg-[#141518] p-4 shadow-[0_18px_60px_rgba(0,0,0,0.35)]";
const bubble = "max-w-[90%] whitespace-pre-wrap break-words rounded-2xl px-4 py-2.5 text-[15px] leading-6";

async function call(path: string, body?: unknown) {
  try {
    const response = await fetch(path, body === undefined
      ? { cache: "no-store" }
      : { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    return { ok: response.ok, json: (await response.json().catch(() => null)) as Record<string, any> | null };
  } catch {
    return { ok: false, json: null };
  }
}

const researchOf = (state: OnboardingState) => ({ researchStatus: state.researchStatus, research: state.research });

export function OnboardingChat({ workspaceId, initialState, gsc, gscError = null }: {
  workspaceId: string;
  initialState: OnboardingState;
  gsc: OnboardingGsc;
  gscError?: string | null;
}) {
  const [state, setState] = useState(initialState);
  const [editing, setEditing] = useState<OnboardingStep | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const held = useRef<Question | undefined>(undefined);
  const questionRef = useRef<HTMLDivElement>(null);
  const current: Question = editing ?? currentQuestion(state, held.current);
  const running = state.researchStatus === "running";

  useEffect(() => {
    if (!editing) held.current = current;
  }, [current, editing]);

  useEffect(() => {
    const element = questionRef.current;
    if (!element) return;
    element.focus({ preventScroll: true });
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollIntoView({ block: "nearest", behavior: still ? "auto" : "smooth" });
  }, [current]);

  useEffect(() => {
    if (!running) return;
    const timer = setInterval(async () => {
      const { json } = await call(`${API}?workspaceId=${encodeURIComponent(workspaceId)}`);
      const next = json?.state as OnboardingState | undefined;
      if (next && next.researchStatus !== "running") setState((local) => ({ ...local, ...researchOf(next) }));
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [running, workspaceId]);

  async function lookUp() {
    setNote(null);
    setState((local) => ({ ...local, researchStatus: "running", research: null }));
    const { json } = await call(`${API}/research`, { workspaceId });
    const next = json?.state as OnboardingState | undefined;
    setState((local) => ({ ...local, ...(next ? researchOf(next) : { researchStatus: "failed" }) }));
    setNote(typeof json?.message === "string" ? json.message : null);
  }

  async function send(answer: OnboardingAnswer) {
    setBusy(true);
    setError(null);
    const { ok, json } = await call(API, { workspaceId, answer });
    setBusy(false);
    const next = json?.state as OnboardingState | undefined;
    if (!ok || !next) {
      setError(json?.error === "invalid_request" || json?.error === "invalid"
        ? answer.step === "website" ? NOTES.badWebsite : NOTES.invalid
        : NOTES.sendFailed);
      return;
    }
    // A research run in flight owns the research fields, except after a new website.
    setState((local) => (answer.step === "website" ? next : { ...next, ...researchOf(local) }));
    setEditing(null);
    if (answer.step === "website" && answer.website && !next.completedAt && (next.researchStatus === "idle" || next.researchStatus === "failed")) void lookUp();
  }

  const turns = transcript(state).filter((turn) => turn.step !== current);
  const { answers } = state;

  let composer: ReactNode = null;
  if (current === "website") composer = <WebsiteForm initial={answers.website ?? ""} busy={busy} onSend={send} />;
  else if (current === "confirm") {
    composer = (
      <>
        {state.researchStatus === "idle" && answers.website ? (
          <button type="button" className={`${primary} self-start`} onClick={() => void lookUp()}>{LABELS.lookUp}</button>
        ) : null}
        <ResearchCard key={`${state.researchStatus}-${editing ?? ""}`} state={state} busy={busy} onSend={send} />
      </>
    );
  } else if (current === "goal") {
    composer = (
      <div className="flex flex-wrap gap-2" role="group" aria-label={QUESTIONS.goal.ask}>
        {GOALS.map((goal) => (
          <button key={goal} type="button" disabled={busy} aria-pressed={answers.goal === goal}
            className={chip(answers.goal === goal)} onClick={() => void send({ step: "goal", goal })}>
            {GOAL_LABELS[goal]}
          </button>
        ))}
      </div>
    );
  } else if (current === "places") composer = <PlacesForm initial={answers.places ?? []} busy={busy} onSend={send} />;
  else if (current === "proof") composer = <ProofForm state={state} busy={busy} onSend={send} />;
  else if (current === "search_console") {
    composer = <SearchConsole workspaceId={workspaceId} gsc={gsc} failed={Boolean(gscError)} busy={busy} onSend={send} />;
  } else if (current === "capacity") composer = <CapacityForm state={state} busy={busy} onSend={send} />;
  else if (current === "done") {
    composer = (
      <a href={`/workspace?workspaceId=${encodeURIComponent(workspaceId)}`} className={`${primary} self-start`}>{LABELS.open}</a>
    );
  }

  return (
    <main className="flex min-h-screen flex-col bg-[#08090b] text-neutral-100">
      <header className="flex items-center justify-between gap-3 px-4 py-4 sm:px-6">
        <BrandLogo markClassName="h-6 w-6 shrink-0" wordmarkClassName="text-sm font-semibold tracking-[-0.02em] text-white" />
        <div className="flex items-center gap-3">
          {state.completedAt ? null : (
            <button type="button" className={`${quiet} text-xs`} disabled={busy} onClick={() => void send({ step: "later" })}>{LABELS.later}</button>
          )}
          <p className="text-xs text-neutral-500">{progress(current)}</p>
        </div>
      </header>
      <div className="mx-auto flex w-full max-w-2xl flex-1 flex-col gap-4 px-4 pb-4">
        <div role="log" aria-live="polite" aria-label="Onboarding conversation" className="flex flex-1 flex-col justify-end gap-3">
          {turns.map((turn) => (
            <div key={turn.step} className="flex flex-col gap-3">
              <p className={`${bubble} self-start bg-white/5 text-neutral-300`}>{turn.ask}</p>
              <div className="flex items-center justify-end gap-1">
                {!(state.completedAt && turn.step === "search_console") ? (
                  <button type="button" className={`${quiet} text-xs`} disabled={busy} aria-label={`${LABELS.edit}: ${turn.ask}`}
                    onClick={() => { setError(null); setEditing(turn.step); }}>
                    {LABELS.edit}
                  </button>
                ) : null}
                <p className={`${bubble} bg-white/10 ring-1 ring-white/10`}>
                  <span className="sr-only">You: </span>{turn.answer}
                </p>
              </div>
            </div>
          ))}
          <div ref={questionRef} tabIndex={-1} key={current}
            className={`${bubble} self-start bg-white/5 ${ring}`}>
            <p className="font-medium text-white">{QUESTIONS[current].ask}</p>
            {QUESTIONS[current].hint ? <p className="mt-1 text-sm text-neutral-400">{QUESTIONS[current].hint}</p> : null}
          </div>
        </div>

        {running && current !== "done" ? (
          <p role="status" className="flex items-center gap-2 text-sm text-neutral-400">
            <span aria-hidden="true" className="h-2 w-2 rounded-full bg-orange-400 motion-safe:animate-pulse" />
            {NOTES.researching}
          </p>
        ) : null}
        {state.researchStatus === "failed" && current === "confirm" ? (
          <p role="status" className="text-sm text-amber-300">{note ?? NOTES.researchFailed}</p>
        ) : null}
        {error ? <p role="alert" className="text-sm text-red-400">{error}</p> : null}

        <div className={`flex flex-col gap-2 bg-[#08090b] pt-2 ${current === "confirm" ? "" : "sticky bottom-0 pb-2"}`}>
          {composer}
          {editing ? (
            <button type="button" className={`${quiet} self-start`} onClick={() => setEditing(null)}>{LABELS.cancel}</button>
          ) : null}
        </div>
      </div>
    </main>
  );
}

type FormProps = { busy: boolean; onSend: (answer: OnboardingAnswer) => Promise<void> };
const submit = (work: () => void) => (event: FormEvent) => {
  event.preventDefault();
  work();
};

function WebsiteForm({ initial, busy, onSend }: FormProps & { initial: string }) {
  const [website, setWebsite] = useState(initial);
  return (
    <form onSubmit={submit(() => { if (website.trim()) void onSend({ step: "website", website }); })}
      className={`${panel} flex flex-wrap items-center gap-2`}>
      <label htmlFor="onboarding-website" className="sr-only">{QUESTIONS.website.ask}</label>
      <input id="onboarding-website" value={website} onChange={(event) => setWebsite(event.target.value)}
        inputMode="url" autoComplete="url" autoCapitalize="none" maxLength={300} placeholder={LABELS.websitePlaceholder}
        className={`min-w-0 flex-1 rounded-lg bg-transparent px-2 py-3 text-base text-neutral-100 placeholder:text-neutral-500 ${ring}`} />
      <button type="submit" className={primary} disabled={busy || !website.trim()}>{LABELS.send}</button>
      {initial ? null : (
        <button type="button" className={quiet} disabled={busy} onClick={() => void onSend({ step: "website" })}>{LABELS.noWebsite}</button>
      )}
    </form>
  );
}

function PlacesForm({ initial, busy, onSend }: FormProps & { initial: Place[] }) {
  const [places, setPlaces] = useState<Place[]>(initial);
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2" role="group" aria-label={QUESTIONS.places.ask}>
        {PLACES.map((place) => {
          const on = places.includes(place);
          return (
            <button key={place} type="button" aria-pressed={on} className={chip(on)}
              onClick={() => setPlaces(on ? places.filter((item) => item !== place) : [...places, place])}>
              {PLACE_LABELS[place]}
            </button>
          );
        })}
      </div>
      <button type="button" className={`${primary} self-start`} disabled={busy || places.length === 0}
        onClick={() => void onSend({ step: "places", places })}>
        {LABELS.continue}
      </button>
    </div>
  );
}

function ProofForm({ state, busy, onSend }: FormProps & { state: OnboardingState }) {
  const [proof, setProof] = useState(state.answers.proof ?? "");
  const [offLimits, setOffLimits] = useState(state.answers.offLimits ?? "");
  return (
    <form onSubmit={submit(() => void onSend({ step: "proof", proof, offLimits }))} className={`${panel} flex flex-col gap-3`}>
      <label className="flex flex-col gap-1 text-sm text-neutral-400">
        {LABELS.proof}
        <textarea value={proof} onChange={(event) => setProof(event.target.value)} rows={3} maxLength={2000} className={field} />
      </label>
      <label className="flex flex-col gap-1 text-sm text-neutral-400">
        {LABELS.offLimits}
        <textarea value={offLimits} onChange={(event) => setOffLimits(event.target.value)} rows={2} maxLength={1000} className={field} />
      </label>
      <div className="flex gap-2">
        <button type="submit" className={primary} disabled={busy || !(proof.trim() || offLimits.trim())}>{LABELS.send}</button>
        <button type="button" className={quiet} disabled={busy} onClick={() => void onSend({ step: "proof" })}>{LABELS.skip}</button>
      </div>
    </form>
  );
}

function CapacityForm({ state, busy, onSend }: FormProps & { state: OnboardingState }) {
  const [minutes, setMinutes] = useState(state.answers.minutesPerDay);
  const [value, setValue] = useState(state.answers.valuePerVisitUsd?.toString() ?? "");
  const amount = Number(value);
  const valuePerVisitUsd = value.trim() && amount > 0 && amount <= 10_000 ? amount : undefined;
  return (
    <form onSubmit={submit(() => void onSend({ step: "capacity", minutesPerDay: minutes, valuePerVisitUsd }))}
      className={`${panel} flex flex-col gap-3`}>
      <div className="flex flex-wrap gap-2" role="group" aria-label={QUESTIONS.capacity.ask}>
        {([10, 20, 40] as const).map((option) => (
          <button key={option} type="button" aria-pressed={minutes === option} className={chip(minutes === option)}
            onClick={() => setMinutes(option)}>
            {option} {LABELS.minutes}
          </button>
        ))}
      </div>
      <label className="flex flex-col gap-1 text-sm text-neutral-400">
        {LABELS.valuePerVisit}
        <input type="number" inputMode="decimal" min="0" max="10000" step="any" value={value}
          onChange={(event) => setValue(event.target.value)} className={field} />
      </label>
      <div className="flex gap-2">
        <button type="submit" className={primary} disabled={busy || !(minutes || valuePerVisitUsd)}>{LABELS.send}</button>
        <button type="button" className={quiet} disabled={busy} onClick={() => void onSend({ step: "capacity" })}>{LABELS.skip}</button>
      </div>
    </form>
  );
}

type Property = { siteUrl: string; permissionLevel: string };

function SearchConsole({ workspaceId, gsc, failed, busy, onSend }: FormProps & {
  workspaceId: string;
  gsc: OnboardingGsc;
  failed: boolean;
}) {
  const [properties, setProperties] = useState<Property[] | null>(null);
  const [selected, setSelected] = useState(gsc.selectedSiteUrl ?? "");
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const connectHref = `${GSC_API}/connect?workspaceId=${encodeURIComponent(workspaceId)}&returnTo=onboarding`;

  useEffect(() => {
    if (!gsc.connected) return;
    void call(`${GSC_API}/sites?workspaceId=${encodeURIComponent(workspaceId)}`).then(({ ok, json }) => {
      if (!ok) return setProblem(NOTES.propertiesFailed);
      setProperties((json?.properties as Property[] | undefined)?.filter((site) => site.permissionLevel !== "siteUnverifiedUser") ?? []);
    });
  }, [gsc.connected, workspaceId]);

  async function choose() {
    setSaving(true);
    setProblem(null);
    const { ok } = await call(`${GSC_API}/sites`, { workspaceId, siteUrl: selected });
    setSaving(false);
    if (!ok) return setProblem(NOTES.propertiesFailed);
    await onSend({ step: "search_console", searchConsole: "connected" });
  }

  const skip = (
    <button type="button" className={quiet} disabled={busy || saving}
      onClick={() => void onSend({ step: "search_console", searchConsole: "skipped" })}>
      {LABELS.skip}
    </button>
  );

  return (
    <div className={`${panel} flex flex-col gap-3`}>
      {failed && !gsc.connected ? <p role="alert" className="text-sm text-amber-300">{NOTES.connectFailed}</p> : null}
      {gsc.connected ? (
        <>
          <p className="text-sm text-neutral-400">{NOTES.connected}</p>
          {properties?.length ? (
            <fieldset className="flex flex-col gap-2">
              <legend className="mb-2 text-sm text-neutral-300">{LABELS.chooseProperty}</legend>
              {properties.map((site) => (
                <label key={site.siteUrl} className="flex cursor-pointer items-center gap-2 break-all rounded-xl border border-white/10 px-3 py-2 text-sm hover:border-white/25">
                  <input type="radio" name="onboarding-property" value={site.siteUrl} checked={selected === site.siteUrl}
                    onChange={() => setSelected(site.siteUrl)} className="accent-orange-400" />
                  {site.siteUrl}
                </label>
              ))}
            </fieldset>
          ) : null}
          {properties?.length === 0 ? <p className="text-sm text-neutral-400">{NOTES.noProperties}</p> : null}
        </>
      ) : null}
      {problem ? <p role="alert" className="text-sm text-red-400">{problem}</p> : null}
      <div className="flex flex-wrap gap-2">
        {gsc.connected ? (
          <button type="button" className={primary} disabled={busy || saving || !selected} onClick={() => void choose()}>
            {LABELS.useProperty}
          </button>
        ) : (
          <a href={connectHref} className={primary}>{LABELS.connect}</a>
        )}
        {gsc.connected && problem ? <a href={connectHref} className={quiet}>{LABELS.connect}</a> : null}
        {skip}
      </div>
    </div>
  );
}

const commaList = (value: string) => value.split(",").map((item) => item.trim().slice(0, 60)).filter(Boolean).slice(0, 15);

function ResearchCard({ state, busy, onSend }: FormProps & { state: OnboardingState }) {
  const from = state.answers.confirmed ?? state.research;
  const [text, setText] = useState({
    product: from?.product ?? "",
    category: from?.category ?? "",
    audience: from?.audience ?? "",
    positioning: from?.positioning ?? "",
    topics: from?.topics.join(", ") ?? "",
    communities: from?.communities.join(", ") ?? "",
  });
  const [competitors, setCompetitors] = useState(from?.competitors ?? []);
  const ready = text.product.trim() && text.audience.trim();

  const input = (name: keyof typeof text, label: string, maxLength: number, rows?: number) => (
    <label className="flex flex-col gap-1 text-sm text-neutral-400">
      {label}
      {rows ? (
        <textarea value={text[name]} rows={rows} maxLength={maxLength} className={field}
          onChange={(event) => setText({ ...text, [name]: event.target.value })} />
      ) : (
        <input value={text[name]} maxLength={maxLength} className={field}
          onChange={(event) => setText({ ...text, [name]: event.target.value })} />
      )}
    </label>
  );
  const change = (index: number, patch: Partial<(typeof competitors)[number]>) =>
    setCompetitors(competitors.map((item, i) => (i === index ? { ...item, ...patch } : item)));

  return (
    <form className={`${panel} flex flex-col gap-3`} onSubmit={submit(() => void onSend({
      step: "confirm",
      product: text.product,
      category: text.category,
      audience: text.audience,
      positioning: text.positioning,
      competitors: competitors.filter((item) => item.name.trim()),
      topics: commaList(text.topics),
      communities: commaList(text.communities),
    }))}>
      {input("product", LABELS.product, 600, 3)}
      {input("category", LABELS.category, 100)}
      {input("audience", LABELS.audience, 400, 2)}
      {input("positioning", LABELS.positioning, 600, 2)}
      <fieldset className="flex flex-col gap-3">
        <legend className="mb-1 text-sm text-neutral-400">{LABELS.competitors}</legend>
        {competitors.map((item, index) => (
          <div key={index} className="flex flex-col gap-2 rounded-xl border border-white/10 p-3">
            <div className="flex flex-col gap-2 sm:flex-row">
              <input aria-label={`${LABELS.competitorName} ${index + 1}`} placeholder={LABELS.competitorName} value={item.name}
                maxLength={80} className={field} onChange={(event) => change(index, { name: event.target.value })} />
              <input aria-label={`${LABELS.competitorUrl} ${index + 1}`} placeholder={LABELS.competitorUrl} value={item.url}
                maxLength={300} inputMode="url" className={field} onChange={(event) => change(index, { url: event.target.value })} />
            </div>
            <input aria-label={`${LABELS.competitorDifference} ${index + 1}`} placeholder={LABELS.competitorDifference}
              value={item.difference} maxLength={240} className={field}
              onChange={(event) => change(index, { difference: event.target.value })} />
            <button type="button" className={`${quiet} self-end text-xs`} aria-label={`${LABELS.remove} ${item.name || index + 1}`}
              onClick={() => setCompetitors(competitors.filter((_, i) => i !== index))}>
              {LABELS.remove}
            </button>
          </div>
        ))}
        <button type="button" className={`${quiet} self-start`} disabled={competitors.length >= 10}
          onClick={() => setCompetitors([...competitors, { name: "", url: "", difference: "" }])}>
          {LABELS.addCompetitor}
        </button>
      </fieldset>
      {input("topics", LABELS.topics, 900)}
      {input("communities", LABELS.communities, 900)}
      {state.research?.sources.length ? (
        <details className="text-xs text-neutral-500">
          <summary className={`cursor-pointer rounded ${ring}`}>{LABELS.sources}</summary>
          <ul className="mt-2 flex flex-col gap-1 break-all">
            {state.research.sources.map((source) => <li key={source.url}>{source.url}</li>)}
          </ul>
        </details>
      ) : null}
      {!ready ? <p className="text-xs text-neutral-500">{NOTES.checkConfirm}</p> : null}
      <button type="submit" className={`${primary} self-start`} disabled={busy || !ready}>{LABELS.confirm}</button>
    </form>
  );
}
