import type { Metadata } from "./types";

/**
 * Time presets. The URL stores the token (`?t=12m`), not dates, so a shared
 * link always shows the newest data. Only "custom" stores explicit dates.
 */
export interface PeriodOption {
  id: string;
  label: string;
}

export const DEFAULT_PERIOD = "12m";

export function dataThrough(meta: Metadata): string | null {
  return meta.data_through ?? meta.max_crash_date ?? null;
}

function isoAddDays(iso: string, days: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function clampStart(iso: string, meta: Metadata): string {
  const min = meta.min_crash_date;
  return min && iso < min ? min : iso;
}

/** Whether a calendar year is only partly covered by the data. */
export function isPartialYear(year: number, meta: Metadata): boolean {
  const through = dataThrough(meta);
  return Boolean(through && through < `${year}-12-31`);
}

export function periodOptions(meta: Metadata): PeriodOption[] {
  const through = dataThrough(meta);
  const opts: PeriodOption[] = [
    { id: "12m", label: "Last 12 months" },
    { id: "ytd", label: through ? `${through.slice(0, 4)} so far` : "Year to date" },
  ];
  const years = [...meta.years].sort((a, b) => b - a);
  for (const y of years) {
    if (through && String(y) === through.slice(0, 4)) continue; // same as "so far"
    opts.push({ id: String(y), label: isPartialYear(y, meta) ? `${y} (partial)` : String(y) });
  }
  opts.push({ id: "all", label: "All data" });
  opts.push({ id: "custom", label: "Custom dates…" });
  return opts;
}

/** Resolve a preset to an inclusive [from, to] date range. */
export function resolvePeriod(
  period: string,
  meta: Metadata,
  custom?: { dateFrom: string; dateTo: string },
): { dateFrom: string; dateTo: string } {
  const through = dataThrough(meta) ?? "";
  const min = meta.min_crash_date ?? "";
  if (!through) return { dateFrom: min, dateTo: through };
  switch (period) {
    case "12m":
      return { dateFrom: clampStart(isoAddDays(through, -364), meta), dateTo: through };
    case "ytd":
      return { dateFrom: clampStart(`${through.slice(0, 4)}-01-01`, meta), dateTo: through };
    case "all":
      return { dateFrom: min, dateTo: through };
    case "custom":
      return {
        dateFrom: custom?.dateFrom || min,
        dateTo: custom?.dateTo || through,
      };
    default:
      if (/^\d{4}$/.test(period)) {
        const end = `${period}-12-31`;
        return {
          dateFrom: clampStart(`${period}-01-01`, meta),
          dateTo: end > through ? through : end,
        };
      }
      return { dateFrom: clampStart(isoAddDays(through, -364), meta), dateTo: through };
  }
}

/** "over the last 12 months", "in 2026 so far", "in 2025", "Mar 1 – Jun 30, 2025". */
export function periodPhrase(period: string, meta: Metadata, range: { dateFrom: string; dateTo: string }): string {
  const through = dataThrough(meta) ?? "";
  if (period === "12m") return "last 12 months";
  if (period === "ytd") return `${through.slice(0, 4)} so far`;
  if (period === "all") return `all data (${formatRange(range.dateFrom, range.dateTo)})`;
  if (/^\d{4}$/.test(period)) return isPartialYear(Number(period), meta) ? `${period} so far` : period;
  return formatRange(range.dateFrom, range.dateTo);
}

/** True when the range reaches into the provisional window. */
export function touchesProvisional(dateTo: string, meta: Metadata): boolean {
  return Boolean(meta.provisional_from && dateTo >= meta.provisional_from);
}

const dayFmt = new Intl.DateTimeFormat("en-US", {
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

export function formatDay(iso: string | null | undefined): string {
  if (!iso) return "—";
  return dayFmt.format(new Date(`${iso.slice(0, 10)}T00:00:00Z`));
}

/** "Jan 1 – Nov 28, 2026" style label for a range. */
export function formatRange(from: string, to: string): string {
  if (!from || !to) return "";
  const sameYear = from.slice(0, 4) === to.slice(0, 4);
  const a = new Intl.DateTimeFormat("en-US", {
    month: "short",
    day: "numeric",
    ...(sameYear ? {} : { year: "numeric" }),
    timeZone: "UTC",
  }).format(new Date(`${from}T00:00:00Z`));
  return `${a} – ${formatDay(to)}`;
}
