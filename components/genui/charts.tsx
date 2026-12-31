"use client";

/** Hand-written charts: HTML for text so it stays readable on a phone, SVG only for the line. */
import type { ReactNode } from "react";

import { formatValue, UNIT_NAMES, type Unit } from "@/lib/genui/format";
import { claimFromNumber, claimsFromText } from "@/lib/genui/trace";
import { TraceBadge } from "./context";

export type ChartProps = { title: string; labels: string[]; values: number[]; unit: Unit };
type Point = { label: string; value: number };

const points = ({ labels, values }: ChartProps): Point[] =>
  (values ?? []).flatMap((value, i) => (Number.isFinite(value) ? [{ label: String(labels?.[i] ?? i + 1).slice(0, 80), value }] : []));
const claims = (title: string, shown: Point[], unit: Unit) => [
  ...claimsFromText(title, "marked"),
  ...shown.flatMap((p) => [claimFromNumber(p.value, unit === "percent"), ...claimsFromText(p.label, "marked")]),
];
const summary = (title: string, shown: Point[], unit: Unit) =>
  `${title}. ${shown.length ? shown.slice(0, 12).map((p) => `${p.label}: ${formatValue(p.value, unit)}`).join("; ") : "No values"}`;
/** 0 to 100, safe for very large values. */
const share = (value: number, max: number) => (max > 0 && Number.isFinite(value / max) ? Math.min(100, Math.abs(value / max) * 100) : 0);

export function Frame({ title, children }: { title: string; children: ReactNode }) {
  return (
    <figure className="min-w-0 rounded-xl border border-white/10 bg-white/[0.03] p-3 sm:p-4">
      <figcaption className="mb-2 break-words text-sm font-medium text-neutral-100">{title}</figcaption>
      {children}
    </figure>
  );
}
const Empty = () => <p className="text-xs text-neutral-500">No values to show.</p>;
const More = ({ count }: { count: number }) => (count > 0 ? <p className="mt-2 text-xs text-neutral-500">{count} more not shown.</p> : null);

export function BarChart(props: ChartProps) {
  const all = points(props);
  const shown = all.slice(0, 12);
  const max = Math.max(0, ...shown.map((p) => Math.abs(p.value)));
  const signed = shown.some((p) => p.value < 0);
  return (
    <Frame title={props.title}>
      {shown.length === 0 ? <Empty /> : (
        <div role="img" aria-label={summary(props.title, shown, props.unit)}>
          {shown.map((p, i) => (
            <div key={i} className="mb-2">
              <div className="flex items-baseline justify-between gap-3 text-xs">
                <span className="min-w-0 break-words text-neutral-300">{p.label}</span>
                <span className="shrink-0 tabular-nums text-neutral-100">{formatValue(p.value, props.unit)}</span>
              </div>
              <div className="relative mt-1 h-2 rounded bg-white/5">
                <div
                  className={`absolute inset-y-0 rounded ${p.value < 0 ? "bg-neutral-400" : "bg-orange-400"}`}
                  style={signed
                    ? { width: `${share(p.value, max) / 2}%`, ...(p.value < 0 ? { right: "50%" } : { left: "50%" }) }
                    : { width: `${share(p.value, max)}%`, left: 0 }}
                />
              </div>
            </div>
          ))}
          <p className="text-[11px] text-neutral-500">Axis: {UNIT_NAMES[props.unit]}, {formatValue(signed ? -max : 0, props.unit)} to {formatValue(max, props.unit)}</p>
        </div>
      )}
      <More count={all.length - shown.length} />
      <TraceBadge claims={claims(props.title, shown, props.unit)} />
    </Frame>
  );
}

export function LineChart(props: ChartProps) {
  const all = points(props);
  const shown = all.slice(-60);
  const low = Math.min(0, ...shown.map((p) => p.value));
  const high = Math.max(0, ...shown.map((p) => p.value));
  const scale = Math.max(Math.abs(low), Math.abs(high)) || 1;
  const span = high / scale - low / scale || 1;
  const xy = shown.map((p, i) => ({
    x: shown.length === 1 ? 50 : (i / (shown.length - 1)) * 100,
    y: 100 - ((p.value / scale - low / scale) / span) * 100,
  }));
  const listed = shown.length <= 12 ? shown : [shown[0], shown[shown.length - 1]];
  return (
    <Frame title={props.title}>
      {shown.length === 0 ? <Empty /> : (
        <div role="img" aria-label={summary(props.title, shown, props.unit)}>
          <div className="flex gap-2">
            <div className="flex shrink-0 flex-col justify-between text-[11px] tabular-nums text-neutral-500">
              <span>{formatValue(high, props.unit)}</span>
              <span>{formatValue(low, props.unit)}</span>
            </div>
            <div className="relative h-28 min-w-0 flex-1 border-b border-l border-white/15">
              <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full overflow-visible" aria-hidden="true">
                <polyline points={xy.map((p) => `${p.x},${p.y}`).join(" ")} fill="none" stroke="#fb923c" strokeWidth="2" vectorEffect="non-scaling-stroke" />
              </svg>
              {shown.length <= 24 ? xy.map((p, i) => (
                <span key={i} className="absolute h-1.5 w-1.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-orange-400" style={{ left: `${p.x}%`, top: `${p.y}%` }} />
              )) : null}
            </div>
          </div>
          <ul className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-xs text-neutral-400">
            {listed.map((p, i) => (
              <li key={i} className="break-words">{p.label}: <span className="tabular-nums text-neutral-100">{formatValue(p.value, props.unit)}</span></li>
            ))}
          </ul>
        </div>
      )}
      <More count={all.length - shown.length} />
      <TraceBadge claims={claims(props.title, shown, props.unit)} />
    </Frame>
  );
}

const SHADES = ["bg-orange-400", "bg-orange-200", "bg-orange-600", "bg-neutral-300", "bg-neutral-500", "bg-neutral-700"];

export function ShareBar(props: ChartProps) {
  const all = points(props);
  const usable = all.filter((p) => p.value >= 0);
  const shown = usable.length > 6
    ? [...usable.slice(0, 5), { label: "Other", value: usable.slice(5).reduce((sum, p) => sum + p.value, 0) }]
    : usable;
  const max = Math.max(0, ...shown.map((p) => p.value));
  const total = shown.reduce((sum, p) => sum + (max > 0 ? p.value / max : 0), 0);
  const part = (value: number) => (total > 0 ? share(value / max, total) : 0);
  return (
    <Frame title={props.title}>
      {total === 0 ? <Empty /> : (
        <div role="img" aria-label={summary(props.title, shown, props.unit)}>
          <div className="flex h-3 overflow-hidden rounded bg-white/5">
            {shown.map((p, i) => <div key={i} className={SHADES[i]} style={{ width: `${part(p.value)}%` }} />)}
          </div>
          <ul className="mt-2 space-y-1 text-xs">
            {shown.map((p, i) => (
              <li key={i} className="flex items-center gap-2">
                <span className={`h-2 w-2 shrink-0 rounded-sm ${SHADES[i]}`} />
                <span className="min-w-0 flex-1 break-words text-neutral-300">{p.label}</span>
                <span className="shrink-0 tabular-nums text-neutral-100">{formatValue(p.value, props.unit)} ({Math.round(part(p.value))}%)</span>
              </li>
            ))}
          </ul>
        </div>
      )}
      {usable.length < all.length ? <p className="mt-2 text-xs text-neutral-500">Negative values are not shown.</p> : null}
      <TraceBadge claims={claims(props.title, usable.slice(0, 20), props.unit)} />
    </Frame>
  );
}
