"use client";

/** Figures, tables and notes. Every value is drawn as text; nothing here takes a URL. */
import { useContext, type ReactNode } from "react";

import { formatValue } from "@/lib/genui/format";
import type { PropsOf } from "@/lib/genui/spec";
import { claimFromNumber, claimsFromCell, claimsFromText } from "@/lib/genui/trace";
import { Frame } from "./charts";
import { GenUiContext, TraceBadge } from "./context";

const marked = (...texts: unknown[]) => texts.flatMap((text) => claimsFromText(text, "marked"));
const clip = (text: unknown, max = 400) => String(text ?? "").slice(0, max);

/** Only parsed components are drawn inside a layout; loose strings and numbers are dropped. */
export function elements(value: unknown, type?: string): unknown[] {
  if (!Array.isArray(value)) return [];
  return value
    .filter((item) => {
      const node = item as { type?: unknown; typeName?: unknown } | null;
      return node?.type === "element" && (!type || node.typeName === type);
    })
    .slice(0, type ? 6 : 20);
}

export function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-3">
      <h3 className="break-words text-sm font-semibold text-neutral-100">{clip(title, 120)}</h3>
      <TraceBadge claims={marked(title)} />
      {children}
    </section>
  );
}

export function Text({ text }: PropsOf<"Text">) {
  return (
    <div>
      <p className="whitespace-pre-wrap break-words text-sm leading-6 text-neutral-300">{clip(text, 1200)}</p>
      <TraceBadge claims={marked(text)} />
    </div>
  );
}

export function Stat({ label, value, unit, change }: PropsOf<"Stat">) {
  const percent = unit === "percent";
  const changed = typeof change === "number" && Number.isFinite(change);
  return (
    <div className="min-w-0 rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <p className="break-words text-xs text-neutral-400">{clip(label, 120)}</p>
      <p className="mt-1 break-words text-2xl font-semibold tabular-nums text-neutral-100">{formatValue(value, unit)}</p>
      {changed ? (
        <p className="text-xs tabular-nums text-neutral-400">{change > 0 ? "+" : ""}{formatValue(change, unit)} from before</p>
      ) : null}
      <TraceBadge claims={[claimFromNumber(value, percent), ...(changed ? [claimFromNumber(change, percent, true)] : []), ...marked(label)]} />
    </div>
  );
}

export function Table({ title, columns, rows }: PropsOf<"Table">) {
  const heads = columns.slice(0, 6);
  const shown = rows.slice(0, 20).map((row) => row.slice(0, heads.length));
  return (
    <Frame title={clip(title, 120)}>
      {shown.length === 0 ? <p className="text-xs text-neutral-500">No rows to show.</p> : (
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left text-xs">
            <thead>
              <tr>{heads.map((head, i) => <th key={i} scope="col" className="border-b border-white/15 py-1.5 pr-3 font-medium text-neutral-400">{clip(head, 60)}</th>)}</tr>
            </thead>
            <tbody>
              {shown.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j} className="max-w-[16rem] break-words border-b border-white/5 py-1.5 pr-3 align-top text-neutral-200">
                      {typeof cell === "number" ? formatValue(cell, "count") : clip(cell, 500)}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {rows.length > shown.length ? <p className="mt-2 text-xs text-neutral-500">{rows.length - shown.length} more rows not shown.</p> : null}
      <TraceBadge claims={[...marked(title, ...heads), ...shown.flat().flatMap(claimsFromCell)]} />
    </Frame>
  );
}

const CONTROL = { ours: "Yours", influence: "You can take part", none: "No direct control" } as const;

export function SourceList({ sources }: PropsOf<"SourceList">) {
  const shown = sources.slice(0, 12);
  return (
    <Frame title="Cited sources">
      {shown.length === 0 ? <p className="text-xs text-neutral-500">No sources to show.</p> : (
        <ul className="space-y-1.5 text-xs">
          {shown.map((source, i) => (
            <li key={i} className="flex flex-wrap items-center gap-2">
              <span className="min-w-0 flex-1 break-all text-neutral-200">{clip(source.domain, 120)}</span>
              <span className="tabular-nums text-neutral-100">{formatValue(source.count, "count")}</span>
              <span className={`rounded-full border px-2 py-0.5 ${source.control === "none" ? "border-white/10 text-neutral-500" : "border-orange-400/40 text-orange-300"}`}>{CONTROL[source.control]}</span>
            </li>
          ))}
        </ul>
      )}
      {sources.length > shown.length ? <p className="mt-2 text-xs text-neutral-500">{sources.length - shown.length} more not shown.</p> : null}
      <TraceBadge claims={shown.flatMap((source) => [claimFromNumber(source.count, false), ...marked(source.domain)])} />
    </Frame>
  );
}

export function CompareCards({ title, cards }: PropsOf<"CompareCards">) {
  const shown = cards.slice(0, 4);
  return (
    <Frame title={clip(title, 120)}>
      <div className="grid gap-2 sm:grid-cols-2">
        {shown.map((card, i) => (
          <div key={i} className="min-w-0 rounded-lg border border-white/10 p-3">
            <p className="break-words text-xs font-medium text-neutral-400">{clip(card.title, 80)}</p>
            {card.value ? <p className="break-words text-lg font-semibold text-neutral-100">{clip(card.value, 60)}</p> : null}
            <ul className="mt-1 list-disc space-y-1 pl-4 text-xs text-neutral-300">
              {card.points.slice(0, 6).map((point, j) => <li key={j} className="break-words">{clip(point)}</li>)}
            </ul>
          </div>
        ))}
      </div>
      <TraceBadge claims={[...marked(title), ...shown.flatMap((c) => [...claimsFromCell(c.value), ...marked(c.title, ...c.points.slice(0, 6))])]} />
    </Frame>
  );
}

export function Steps({ title, steps }: PropsOf<"Steps">) {
  const shown = steps.slice(0, 10);
  return (
    <Frame title={clip(title, 120)}>
      <ol className="list-decimal space-y-1.5 pl-5 text-sm text-neutral-300">
        {shown.map((step, i) => <li key={i} className="break-words">{clip(step)}</li>)}
      </ol>
      <TraceBadge claims={marked(title, ...shown)} />
    </Frame>
  );
}

const TONES = { info: "border-white/15", warning: "border-amber-400/50", success: "border-emerald-400/50" } as const;

export function Callout({ tone, title, text }: PropsOf<"Callout">) {
  return (
    <div className={`min-w-0 rounded-xl border-l-4 bg-white/[0.03] p-3 ${TONES[tone]}`}>
      <p className="break-words text-sm font-medium text-neutral-100">{clip(title, 120)}</p>
      <p className="break-words text-sm text-neutral-300">{clip(text, 800)}</p>
      <TraceBadge claims={marked(title, text)} />
    </div>
  );
}

type Action = PropsOf<"DataGap">["action"];
/** Fixed destinations and fixed prompts: nothing the model writes is used. */
const GAP_BUTTONS: Record<Exclude<Action, "none">, { label: string; path?: string; query?: string; prompt?: string }> = {
  connect_search_console: { label: "Connect Search Console", path: "/workspace/seo/google-search-console" },
  run_scan: { label: "Go to scans", path: "/workspace" },
  record_outcomes: { label: "Go to my threads", path: "/workspace" },
  run_ai_check: { label: "Check what AI says", prompt: "Run an AI answer check." },
  add_proof: { label: "Add my proof", path: "/workspace", query: "&profile=1" },
  edit_profile: { label: "Edit my profile", path: "/workspace", query: "&profile=1" },
};
const BUTTON = "mt-2 inline-block rounded-full bg-orange-400 px-3 py-1.5 text-xs font-medium text-neutral-950 hover:bg-orange-300 disabled:opacity-50";

export function DataGap({ missing, fix, action }: PropsOf<"DataGap">) {
  const { workspaceId, onPrompt, busy } = useContext(GenUiContext);
  const button = action === "none" ? null : GAP_BUTTONS[action];
  return (
    <div className="min-w-0 rounded-xl border border-dashed border-white/20 p-3">
      <p className="break-words text-sm font-medium text-neutral-100">Missing: {clip(missing, 200)}</p>
      <p className="break-words text-sm text-neutral-400">{clip(fix)}</p>
      <TraceBadge claims={marked(missing, fix)} />
      {button?.path ? <a className={BUTTON} href={`${button.path}?workspaceId=${encodeURIComponent(workspaceId)}${button.query ?? ""}`}>{button.label}</a> : null}
      {button?.prompt ? (
        <button type="button" className={BUTTON} disabled={busy} onClick={() => onPrompt?.(button.prompt!)}>{button.label}</button>
      ) : null}
    </div>
  );
}
