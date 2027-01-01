"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";

import { SKIP_LABELS, type Choice } from "@/app/workspace/thread-queue";
import { PlatformGlyph, postedDate } from "@/components/inbox/cards";
import {
  emptyCounts, STATUSES, type InboxItem, type InboxPage, type InboxSort, type InboxStatus,
} from "@/lib/inbox/items";
import { PLATFORM_LABELS, PLATFORMS, type Platform } from "@/lib/inbox/platform";
import { keyAction, saveChoice, stepSelection, withSaved, type InboxList, type SavedChoice } from "@/lib/inbox/state";
import { PostCard } from "@/lib/ui/post-registry";
import { parseSafeHttpUrl } from "@/lib/ui/safe-http-url";

const TAB_LABELS: Record<InboxStatus, string> = { new: "New", answering: "Answering", skipped: "Skipped", all: "All" };
const CHOICE_LABELS: Record<string, string> = { use: "Using", not_for_me: "Good, not for me", edit: "Own reply saved", skip: "Skipped" };
const INTENT_LABELS: Record<string, string> = { help: "Asking for help", comparison: "Comparing options", other: "General discussion" };

const focus = "focus:outline-none focus-visible:ring-2 focus-visible:ring-orange-400";
const button = `${focus} rounded-md border border-white/15 px-3 py-1.5 text-xs font-medium text-neutral-200 hover:bg-white/10 disabled:opacity-50 aria-pressed:bg-white aria-pressed:text-neutral-900`;
const chip = `${button} flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-full`;

export type InboxViewProps = {
  workspaceId: string;
  list: InboxList;
  tab: InboxStatus;
  platform: Platform | null;
  sort: InboxSort;
  state: "loading" | "ready" | "error";
  selectedId: string | null;
  /** Phones show one column: the list, or the open post. */
  open: boolean;
  saving: boolean;
  notice: string;
  draft: string;
  onTab: (tab: InboxStatus) => void;
  onPlatform: (platform: Platform | null) => void;
  onSort: (sort: InboxSort) => void;
  onSelect: (threadId: string) => void;
  onBack: () => void;
  onMore: () => void;
  onRetry: () => void;
  onChoose: (choice: Choice) => void;
  onDraft: (text: string) => void;
  onCopy: () => void;
  /** Single letter keys. Screen reader and voice users may need them off. */
  shortcuts?: boolean;
  onShortcuts?: () => void;
};

const OPEN_POST = "inbox-open-post";
const KEYS_OFF = "vantage-inbox-keys-off";
const glyph = (platform: Platform) => (platform === "stackoverflow" || platform === "other" ? "forum" : platform);

function Row({ item, selected, onSelect }: { item: InboxItem; selected: boolean; onSelect: () => void }) {
  return (
    <li>
      <button
        type="button"
        data-thread={item.threadId}
        aria-current={selected ? "true" : undefined}
        onClick={onSelect}
        className={`${focus} w-full rounded-lg border p-3 text-left ${selected ? "border-orange-400/60 bg-white/10" : "border-white/10 bg-[#0c0d10] hover:bg-white/5"}`}
      >
        <span className="flex items-center gap-1.5 text-xs text-neutral-400">
          <PlatformGlyph name={glyph(item.platform)} className="h-3.5 w-3.5" />
          {PLATFORM_LABELS[item.platform]}
          {item.postedAt ? <span>· {postedDate(item.postedAt)}</span> : null}
          {item.sample ? <span className="text-amber-300">· Sample</span> : null}
        </span>
        <span dir="auto" className="mt-1 line-clamp-2 text-sm text-neutral-100 [overflow-wrap:anywhere]">{item.title || item.excerpt}</span>
        {item.action ? <span className="mt-1 block text-xs text-orange-300">{CHOICE_LABELS[item.action] ?? item.action}</span> : null}
      </button>
    </li>
  );
}

function Detail({ item, props }: { item: InboxItem; props: InboxViewProps }) {
  const { saving, draft, onChoose, workspaceId } = props;
  const link = parseSafeHttpUrl(item.url);
  const [reason, setReason] = useState(item.action === "skip" ? item.skipReason ?? "" : "");
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <PostCard spec={item.spec} />

      <section aria-label="Why this one" className="rounded-lg border border-white/10 p-3">
        <h2 className="text-sm font-semibold text-white">Why this one</h2>
        <p className="mt-1 text-xs text-neutral-400">
          Ranked {item.rank} in its scan · score {item.score.toFixed(2)} · {INTENT_LABELS[item.intent] ?? item.intent}
          {item.window === "archival" ? " · older thread" : ""}
        </p>
        <p className="mt-2 text-sm text-neutral-300 [overflow-wrap:anywhere]">{item.reason}</p>
        <Link
          href={`/workspace?workspaceId=${encodeURIComponent(workspaceId)}&thread=${encodeURIComponent(item.threadId)}`}
          className={`${focus} mt-2 inline-block rounded text-sm text-orange-300 hover:underline`}
        >
          Ask Vantage about this
        </Link>
      </section>

      <section aria-label="Your decision" className="flex flex-col gap-2">
        {item.action ? (
          <p className="text-xs text-orange-300">
            {CHOICE_LABELS[item.action] ?? item.action}
            {item.action === "skip" ? `: ${SKIP_LABELS[item.skipReason as keyof typeof SKIP_LABELS] ?? item.skipReason}` : ""}
          </p>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={button} aria-pressed={item.action === "use"} disabled={saving} onClick={() => onChoose({ action: "use" })}>Use</button>
          <button type="button" className={button} aria-pressed={item.action === "not_for_me"} disabled={saving} onClick={() => onChoose({ action: "not_for_me" })}>Good, not for me</button>
          <select
            aria-label="Reason to skip"
            className={`${focus} rounded-md border border-white/15 bg-[#0c0d10] px-2 py-1.5 text-xs text-neutral-200`}
            disabled={saving}
            value={reason}
            onChange={(event) => setReason(event.target.value)}
          >
            <option value="">Choose a reason</option>
            {Object.entries(SKIP_LABELS).map(([value, label]) => <option key={value} value={value}>{label}</option>)}
          </select>
          <button type="button" className={button} aria-pressed={item.action === "skip"} disabled={saving || !reason} onClick={() => onChoose({ action: "skip", skipReason: reason })}>Skip</button>
        </div>
        <label className="mt-1 text-sm font-semibold text-white" htmlFor="inbox-reply">Your reply</label>
        {item.platform === "hn" ? (
          <p className="text-xs text-amber-300">Hacker News bans generated and AI-edited text. Write this in your own words.</p>
        ) : null}
        <textarea
          id="inbox-reply"
          dir="auto"
          className={`${focus} min-h-28 w-full rounded-md border border-white/15 bg-transparent p-2 text-sm text-neutral-100`}
          maxLength={10_000}
          value={draft}
          onChange={(event) => props.onDraft(event.target.value)}
        />
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" className={button} disabled={saving || !draft.trim()} onClick={() => onChoose({ action: "edit", replyText: draft })}>Save reply</button>
          <button type="button" className={button} disabled={!draft.trim()} onClick={props.onCopy}>Copy reply</button>
          {link ? <a href={link.href} target="_blank" rel="noreferrer noopener" className={button}>Open original</a> : null}
        </div>
        <p className="text-xs text-neutral-500">Vantage never posts. You post from the original page.</p>
      </section>
    </div>
  );
}

export function InboxView(props: InboxViewProps) {
  const { list, tab, platform, state, selectedId, open, shortcuts = true } = props;
  const selected = list.items.find((item) => item.threadId === selectedId) ?? null;
  const total = Object.values(list.counts).reduce((sum, count) => sum + count, 0);
  return (
    <div className="flex w-full flex-col gap-3">
      <div className={`${open ? "hidden lg:flex" : "flex"} flex-col gap-2`}>
        <div role="group" aria-label="Filter by platform" className="flex gap-1.5 overflow-x-auto pb-1">
          <button type="button" className={chip} aria-pressed={platform === null} onClick={() => props.onPlatform(null)}>All platforms <span>{total}</span></button>
          {PLATFORMS.map((name) => (
            <button key={name} type="button" className={chip} aria-pressed={platform === name} onClick={() => props.onPlatform(name)}>
              <PlatformGlyph name={glyph(name)} className="h-3.5 w-3.5" />
              {PLATFORM_LABELS[name]} <span>{list.counts[name]}</span>
            </button>
          ))}
        </div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div role="group" aria-label="Filter by status" className="flex gap-1.5">
            {STATUSES.map((status) => (
              <button key={status} type="button" className={button} aria-pressed={tab === status} onClick={() => props.onTab(status)}>{TAB_LABELS[status]}</button>
            ))}
          </div>
          <select
            aria-label="Sort"
            className={`${focus} rounded-md border border-white/15 bg-[#0c0d10] px-2 py-1.5 text-xs text-neutral-200`}
            value={props.sort}
            onChange={(event) => props.onSort(event.target.value as InboxSort)}
          >
            <option value="newest">Newest first</option>
            <option value="best">Best first</option>
          </select>
        </div>
        <p className="hidden items-center gap-2 text-xs text-neutral-500 lg:flex">
          {shortcuts ? "Keys: j next, k previous, Enter open, u back." : "Keys are off."}
          <button type="button" className={`${focus} rounded underline`} onClick={props.onShortcuts}>{shortcuts ? "Turn keys off" : "Turn keys on"}</button>
        </p>
      </div>

      <p role="status" className="text-sm text-orange-300">{props.notice}</p>

      {state === "error" ? (
        <div role="alert" className="flex items-center gap-3 text-sm text-red-400">
          Could not load your posts.
          <button type="button" className={button} onClick={props.onRetry}>Try again</button>
        </div>
      ) : null}
      {state === "loading" ? (
        <div role="status" className="flex flex-col gap-2">
          <span className="text-sm text-neutral-400">Loading posts</span>
          {[0, 1, 2].map((n) => <div key={n} aria-hidden="true" className="h-20 rounded-lg bg-white/5 motion-safe:animate-pulse" />)}
        </div>
      ) : null}
      {state === "ready" && !list.items.length ? (
        <p className="text-sm text-neutral-400">
          {platform ? `No ${PLATFORM_LABELS[platform]} posts here.`
            : tab === "new" ? "No new posts yet. Run a scan from the GTM page."
              : "Nothing here yet."}
        </p>
      ) : null}

      {state === "ready" && list.items.length ? (
        <div className="grid min-w-0 gap-4 lg:grid-cols-[minmax(17rem,23rem)_minmax(0,1fr)]">
          <div className={`${open ? "hidden lg:flex" : "flex"} min-w-0 flex-col gap-2`}>
            <ul aria-label="Posts" className="flex flex-col gap-2">
              {list.items.map((item) => (
                <Row key={item.threadId} item={item} selected={item.threadId === selectedId} onSelect={() => props.onSelect(item.threadId)} />
              ))}
            </ul>
            {list.nextCursor
              ? <button type="button" className={button} onClick={props.onMore}>Load more</button>
              : <p className="py-2 text-center text-xs text-neutral-500">No more posts.</p>}
          </div>
          <div id={OPEN_POST} role="group" aria-label="Open post" tabIndex={-1} className={`${open ? "flex" : "hidden lg:flex"} min-w-0 max-w-2xl flex-col gap-3 focus:outline-none`}>
            {open ? <button type="button" className={`${button} self-start lg:hidden`} onClick={props.onBack}>Back to list</button> : null}
            {selected ? <Detail key={selected.threadId} item={selected} props={props} /> : <p className="text-sm text-neutral-400">Select a post.</p>}
          </div>
        </div>
      ) : null}
    </div>
  );
}

const EMPTY: InboxList = { items: [], nextCursor: null, counts: emptyCounts() };

export function Inbox({ workspaceId }: { workspaceId: string }) {
  const [list, setList] = useState<InboxList>(EMPTY);
  const savedChoices = useRef<SavedChoice[]>([]);
  const [tab, setTab] = useState<InboxStatus>("new");
  const [platform, setPlatform] = useState<Platform | null>(null);
  const [sort, setSort] = useState<InboxSort>("newest");
  const [state, setState] = useState<InboxViewProps["state"]>("loading");
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState("");
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [reload, setReload] = useState(0);
  const [shortcuts, setShortcuts] = useState(true);
  useEffect(() => {
    try { setShortcuts(localStorage.getItem(KEYS_OFF) !== "1"); } catch { /* storage may be blocked */ }
  }, []);
  // On phones the list disappears, so focus follows the reader into the post.
  useEffect(() => {
    if (open && window.matchMedia("(max-width: 1023px)").matches) document.getElementById(OPEN_POST)?.focus();
  }, [open]);
  // Replies from an older filter are ignored, and only one save or page load runs at a time.
  const version = useRef(0);
  const busy = useRef({ saving: false, more: false });

  const fetchPage = useCallback(async (cursor?: string): Promise<InboxPage> => {
    const params = new URLSearchParams({ workspaceId, status: tab, sort });
    if (platform) params.set("platform", platform);
    if (cursor) params.set("cursor", cursor);
    const res = await fetch(`/api/workspace/inbox?${params}`);
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()) as InboxPage;
  }, [workspaceId, tab, platform, sort]);

  useEffect(() => {
    const mine = ++version.current;
    const before = savedChoices.current.length;
    setState("loading");
    setOpen(false);
    setNotice("");
    fetchPage().then((page) => {
      if (mine !== version.current) return;
      setList(withSaved(page, tab, savedChoices.current.slice(before)));
      setSelectedId(page.items[0]?.threadId ?? null);
      setState("ready");
    }, () => {
      if (mine === version.current) setState("error");
    });
  }, [fetchPage, reload, tab]);

  async function more() {
    if (!list.nextCursor || busy.current.more) return;
    busy.current.more = true;
    const mine = version.current;
    try {
      const page = await fetchPage(list.nextCursor);
      if (mine !== version.current) return;
      setList((current) => {
        const held = new Set(current.items.map((item) => item.threadId));
        return { ...page, items: [...current.items, ...page.items.filter((item) => !held.has(item.threadId))] };
      });
    } catch {
      setNotice("Could not load more. Try again.");
    } finally {
      busy.current.more = false;
    }
  }

  const selected = list.items.find((item) => item.threadId === selectedId) ?? null;
  const draft = selected ? drafts[selected.threadId] ?? selected.replyText ?? "" : "";

  async function choose(choice: Choice) {
    if (!selected || busy.current.saving) return;
    busy.current.saving = true;
    setSaving(true);
    setNotice("");
    const ok = await saveChoice({ workspaceId, tab, item: selected, choice, update: setList, onSaved: (saved) => savedChoices.current.push(saved) });
    if (!ok) setNotice("Could not save your choice, so it was undone. Please try again.");
    busy.current.saving = false;
    setSaving(false);
  }

  const ids = list.items.map((item) => item.threadId);
  const focusRow = (id: string | null) => {
    if (id) setTimeout(() => document.querySelector<HTMLElement>(`[data-thread="${CSS.escape(id)}"]`)?.focus(), 0);
  };
  const keys = useRef<(event: KeyboardEvent) => void>(() => {});
  keys.current = (event) => {
    const target = event.target instanceof Element ? event.target : null;
    const command = keyAction({
      key: event.key, ctrlKey: event.ctrlKey, metaKey: event.metaKey, altKey: event.altKey,
      typing: Boolean(target?.closest("input, textarea, select, [contenteditable]")),
      onControl: Boolean(target?.closest("a, button, summary")),
    });
    if (!shortcuts || !command || !ids.length) return;
    event.preventDefault();
    if (command === "open") setOpen(true);
    else if (command === "back") {
      setOpen(false);
      focusRow(selectedId);
    } else {
      const next = stepSelection(ids, selectedId, command === "next" ? 1 : -1);
      setSelectedId(next);
      if (!open) focusRow(next);
    }
  };
  useEffect(() => {
    const listen = (event: KeyboardEvent) => keys.current(event);
    window.addEventListener("keydown", listen);
    return () => window.removeEventListener("keydown", listen);
  }, []);

  return (
    <InboxView
      workspaceId={workspaceId} list={list} tab={tab} platform={platform} sort={sort} state={state}
      selectedId={selectedId} open={open} saving={saving} notice={notice} draft={draft}
      onTab={setTab} onPlatform={setPlatform} onSort={setSort}
      onSelect={(id) => { setSelectedId(id); setOpen(true); }}
      onBack={() => { setOpen(false); focusRow(selectedId); }}
      onMore={() => void more()}
      shortcuts={shortcuts}
      onShortcuts={() => {
        setShortcuts(!shortcuts);
        try { localStorage.setItem(KEYS_OFF, shortcuts ? "1" : "0"); } catch { /* still applies to this visit */ }
      }}
      onRetry={() => setReload((count) => count + 1)}
      onChoose={(choice) => void choose(choice)}
      onDraft={(text) => selected && setDrafts((all) => ({ ...all, [selected.threadId]: text }))}
      onCopy={() => {
        // Missing on pages that are not served securely.
        (navigator.clipboard?.writeText(draft) ?? Promise.reject()).then(
          () => setNotice("Reply copied."),
          () => setNotice("Could not copy. Select the text and copy it."),
        );
      }}
    />
  );
}
