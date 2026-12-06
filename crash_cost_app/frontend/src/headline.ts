import { fetchSummary } from "./api";
import { formatCompactCurrency, formatCurrency, formatEvery, formatNumber } from "./format";
import { dataThrough, formatDay, resolvePeriod } from "./periods";
import type { Metadata, SummaryFeature } from "./types";

export interface HeadlineStat {
  label: string;
  value: string;
  note?: string;
}

export interface Headline {
  stats: HeadlineStat[];
  /** "Through Nov 28, 2026 · …" line under the cards. */
  asOf: string;
}

const NO_FILTERS = { crashTypes: [], nonmotoristInvolved: false, factors: [] };

async function stateTotals(from: string, to: string): Promise<SummaryFeature | null> {
  const resp = await fetchSummary("state", "comprehensive_cost_per_capita", {
    ...NO_FILTERS,
    dateFrom: from,
    dateTo: to,
  });
  return resp.features[0] ?? null;
}

/**
 * Live headline numbers: the year so far, with the last 12 months underneath.
 *
 * In January the year so far is a few weeks of provisional data, so until the
 * data runs past January 31 the big numbers show the last full calendar year.
 */
export async function loadHeadline(meta: Metadata): Promise<Headline | null> {
  const through = dataThrough(meta);
  if (!through) return null;
  const year = Number(through.slice(0, 4));
  const earlyInYear = through < `${year}-02-01`;
  const bigYear = earlyInYear ? year - 1 : year;
  const bigRange = earlyInYear
    ? resolvePeriod(String(bigYear), meta)
    : resolvePeriod("ytd", meta);
  const rolling = resolvePeriod("12m", meta);

  const [big, last12] = await Promise.all([
    stateTotals(bigRange.dateFrom, bigRange.dateTo),
    stateTotals(rolling.dateFrom, rolling.dateTo),
  ]);
  if (!big || !last12) return null;

  const when = earlyInYear ? `in ${bigYear}` : `in ${bigYear} so far`;
  const rollYears = (last12.window_years as number | undefined) ?? 1;
  const perResident =
    last12.population && last12.sum_cost_total != null
      ? last12.sum_cost_total / last12.population / rollYears
      : null;
  const deathEvery = formatEvery(last12.sum_fatalities_person, rollYears);
  const crashEvery = formatEvery(last12.n_crashes, rollYears);

  const stats: HeadlineStat[] = [
    {
      label: `Crash costs ${when}`,
      value: formatCompactCurrency(big.sum_cost_total),
      note: [
        `${formatCompactCurrency(last12.sum_cost_total)} over the last 12 months`,
        perResident != null ? `${formatCurrency(perResident)} per resident per year` : null,
      ]
        .filter(Boolean)
        .join(" · "),
    },
    {
      label: `People killed ${when}`,
      value: formatNumber(big.sum_fatalities_person),
      note: deathEvery ? `One death ${deathEvery} over the last 12 months` : undefined,
    },
    {
      label: `Crashes reported ${when}`,
      value: formatNumber(big.n_crashes),
      note: crashEvery ? `One crash ${crashEvery} over the last 12 months` : undefined,
    },
  ];

  const usd = meta.usd_year ? `${meta.usd_year} dollars` : "";
  const parts = [`Maryland, through ${formatDay(through)}`];
  if (meta.provisional_from) parts.push("recent weeks are still being reported");
  if (usd) parts.push(`costs in ${usd}`);
  return { stats, asOf: parts.join(" · ") };
}
