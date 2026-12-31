export type Unit = "count" | "percent" | "usd" | "minutes" | "days" | "position";

export function formatValue(value: number, unit: Unit): string {
  if (!Number.isFinite(value)) return "n/a";
  const huge = Math.abs(value) >= 1e6;
  const number = Math.abs(value) >= 1e15
    ? value.toExponential(2)
    : new Intl.NumberFormat("en-US", huge ? { notation: "compact", maximumFractionDigits: 1 } : { maximumFractionDigits: 2 }).format(value);
  if (unit === "percent") return `${number}%`;
  if (unit === "usd") return value < 0 ? `-$${number.slice(1)}` : `$${number}`;
  if (unit === "minutes") return `${number} min`;
  if (unit === "days") return `${number} days`;
  return number;
}

export const UNIT_NAMES: Record<Unit, string> = {
  count: "count", percent: "percent", usd: "US dollars", minutes: "minutes", days: "days", position: "position",
};
