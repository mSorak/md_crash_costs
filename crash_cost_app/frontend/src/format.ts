import type { MetricDef } from "./types";

/** Census NAMELSAD uses "Baltimore city"; display as "Baltimore City" like other counties. */
export function formatGeoName(name: string | null | undefined): string {
  if (!name) return "";
  if (name === "Baltimore city") return "Baltimore City";
  return name;
}

const currencyFmt = new Intl.NumberFormat("en-US", {
  style: "currency",
  currency: "USD",
  maximumFractionDigits: 0,
});

const numberFmt = new Intl.NumberFormat("en-US");
const decimalFmt = new Intl.NumberFormat("en-US", { maximumFractionDigits: 1 });

export function formatMetric(value: number | null | undefined, metric: MetricDef | undefined): string {
  if (value === null || value === undefined || Number.isNaN(value)) return "—";
  if (!metric) return numberFmt.format(value);
  switch (metric.format) {
    case "currency":
      return currencyFmt.format(value);
    case "rate":
      if (metric.rate_per === 10_000) return `${decimalFmt.format(value)} per 10,000`;
      if (metric.rate_per === 100_000) return `${decimalFmt.format(value)} per 100k`;
      if (metric.rate_per != null && metric.rate_per !== 1) {
        return `${decimalFmt.format(value)} per ${numberFmt.format(metric.rate_per)}`;
      }
      return decimalFmt.format(value);
    case "percent":
      return `${decimalFmt.format(value)}%`;
    case "number":
    default:
      return numberFmt.format(value);
  }
}

export function formatCurrency(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  if (Math.abs(v) >= 10_000_000) return formatCompactCurrency(v);
  return currencyFmt.format(v);
}

/** $37.3B, $412M, $84K: for headline figures and large totals. */
export function formatCompactCurrency(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  const abs = Math.abs(v);
  const sign = v < 0 ? "-" : "";
  const fmt = (n: number, unit: string) => {
    const digits = n >= 100 ? 0 : 1;
    const text = n.toFixed(digits).replace(/\.0$/, "");
    return `${sign}$${text}${unit}`;
  };
  if (abs >= 1e9) return fmt(abs / 1e9, "B");
  if (abs >= 1e6) return fmt(abs / 1e6, "M");
  if (abs >= 1e4) return fmt(abs / 1e3, "K");
  return currencyFmt.format(v);
}

/**
 * "every 5 minutes", "every 18 hours", "every 3 days": how often something
 * happens, given a count over a window in years.
 */
export function formatEvery(count: number | null | undefined, windowYears: number): string | null {
  if (!count || count <= 0 || !windowYears) return null;
  const minutes = (windowYears * 365.25 * 24 * 60) / count;
  if (minutes < 1) return `every ${Math.max(1, Math.round(minutes * 60))} seconds`;
  if (minutes < 90) {
    const m = Math.round(minutes);
    return m === 1 ? "every minute" : `every ${m} minutes`;
  }
  const hours = minutes / 60;
  if (hours < 36) {
    const h = Math.round(hours);
    return h === 1 ? "every hour" : `every ${h} hours`;
  }
  const d = Math.round(hours / 24);
  return d === 1 ? "every day" : `every ${d} days`;
}

export function formatNumber(v: number | null | undefined): string {
  if (v === null || v === undefined || Number.isNaN(v)) return "—";
  return numberFmt.format(v);
}

export function formatPerCapita(sum: number | null, pop: number | null, per = 1): string {
  if (sum === null || pop === null || !pop) return "—";
  return decimalFmt.format((sum / pop) * per);
}

/** Total divided by population, shown as currency (per person). */
export function formatPerCapitaCurrency(sum: number | null, pop: number | null): string {
  if (sum === null || pop === null || !pop) return "—";
  return currencyFmt.format(sum / pop);
}
