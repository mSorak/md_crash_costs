import { useEffect, useMemo, useState } from "react";
import {
  Bar,
  BarChart,
  CartesianGrid,
  Cell,
  ComposedChart,
  Legend as ChartLegend,
  Line,
  LineChart,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";

import { fetchTimeseries } from "../api";
import { CHOROPLETH_RAMP } from "../config";
import { trendsContent } from "../content/trends";
import type { FilterArgs } from "../filterArgs";
import { formatCompactCurrency, formatNumber } from "../format";
import { geoLabel } from "../geoSelection";
import { reportUrl } from "../reportLink";
import { dataThrough } from "../periods";
import type { Metadata, SelectedGeo } from "../types";

// Colours: validated with the dataviz palette checker (light surface).
const ACCENT = "#c2410c"; // cost / current year / the measured series
const BLUE = "#257de0"; // share of crashes / earliest year
const AQUA = "#00b894"; // middle year (always direct-labelled)
const INK = "#44403c"; // 12-month average line
const YEAR_COLORS = [BLUE, AQUA, ACCENT];
const NARROW = typeof window !== "undefined" && window.matchMedia("(max-width: 768px)").matches;

export type Measure = "n_crashes" | "deaths" | "injuries" | "cost";

const MEASURES: Array<{ id: Measure; label: string; short: string }> = [
  { id: "cost", label: "Crash costs", short: "cost" },
  { id: "n_crashes", label: "Crashes", short: "crashes" },
  { id: "deaths", label: "People killed", short: "deaths" },
  { id: "injuries", label: "People injured", short: "injuries" },
];

export interface MonthRow {
  month: string;
  n_crashes: number;
  n_fatal_injury: number;
  deaths: number;
  injuries: number;
  cost: number;
}

interface HourRow {
  weekday: number;
  hour: number;
  n_crashes: number;
  n_fatal_injury: number;
  deaths: number;
  cost: number;
}

interface FactorRow {
  id: string;
  label: string;
  n_crashes: number;
  deaths: number;
  injuries: number;
  cost: number;
}

interface FactorShares {
  totals: { n_crashes: number; deaths: number; injuries: number; cost: number };
  factors: FactorRow[];
}

interface FactorMonthRow {
  month: string;
  factor: string;
  n_crashes: number;
  deaths: number;
  cost: number;
}

interface Props {
  metadata: Metadata;
  selections: SelectedGeo[];
  /** Filters for the selected time period (share and when panels). */
  periodFilters: FilterArgs;
  /** Same filters over all dates (panels over time). */
  allTimeFilters: FilterArgs;
  periodLabel: string;
  initialKey?: string | null;
}

function fmtMeasure(v: number | null | undefined, m: Measure): string {
  if (v == null || Number.isNaN(v)) return "—";
  return m === "cost" ? formatCompactCurrency(v) : formatNumber(Math.round(v));
}

const monthFmt = new Intl.DateTimeFormat("en-US", { month: "short", year: "2-digit", timeZone: "UTC" });
const monthShort = new Intl.DateTimeFormat("en-US", { month: "short", timeZone: "UTC" });
function monthLabel(ym: string): string {
  return monthFmt.format(new Date(`${ym}-01T00:00:00Z`));
}

export function TrendsPage({
  metadata,
  selections,
  periodFilters,
  allTimeFilters,
  periodLabel,
  initialKey,
}: Props) {
  const [geoKey, setGeoKey] = useState<string>(initialKey ?? selections[0]?.key ?? "state:24");
  const geo = selections.find((s) => s.key === geoKey) ?? selections[0];
  const [measure, setMeasure] = useState<Measure>("cost");
  const [shareMeasure, setShareMeasure] = useState<"cost" | "deaths">("cost");
  const [whenMeasure, setWhenMeasure] = useState<"n_crashes" | "n_fatal_injury">("n_crashes");

  const [months, setMonths] = useState<MonthRow[] | null>(null);
  const [hours, setHours] = useState<HourRow[] | null>(null);
  const [shares, setShares] = useState<FactorShares | null>(null);
  const [factorMonths, setFactorMonths] = useState<FactorMonthRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (selections.length && !selections.some((s) => s.key === geoKey)) {
      setGeoKey(selections[0].key);
    }
  }, [selections, geoKey]);

  const allKey = JSON.stringify(allTimeFilters);
  const periodKey = JSON.stringify(periodFilters);

  useEffect(() => {
    if (!geo) return;
    let cancelled = false;
    setMonths(null);
    setFactorMonths(null);
    Promise.all([
      fetchTimeseries<MonthRow[]>("month", geo, allTimeFilters),
      fetchTimeseries<FactorMonthRow[]>("factor_month", geo, allTimeFilters),
    ])
      .then(([m, fm]) => {
        if (cancelled) return;
        setMonths(m.rows);
        setFactorMonths(fm.rows);
        setError(null);
      })
      .catch((e) => !cancelled && setError(String(e)));
    return () => {
      cancelled = true;
    };
  }, [geo?.key, allKey]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!geo) return;
    let cancelled = false;
    setHours(null);
    setShares(null);
    Promise.all([
      fetchTimeseries<HourRow[]>("hour_weekday", geo, periodFilters),
      fetchTimeseries<FactorShares>("factor", geo, periodFilters),
    ])
      .then(([h, f]) => {
        if (cancelled) return;
        setHours(h.rows);
        setShares(f.rows);
      })
      .catch((e) => !cancelled && setError(String(e)));
    return () => {
      cancelled = true;
    };
  }, [geo?.key, periodKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const through = dataThrough(metadata) ?? "";
  const provisionalMonth = metadata.provisional_from?.slice(0, 7) ?? null;
  const throughMonth = through.slice(0, 7);
  const lastMonthPartial = Boolean(through) && !isMonthEnd(through);
  const measureDef = MEASURES.find((m) => m.id === measure)!;
  // Line charts leave out the current, partial month: a few days of data would read as a sharp drop.
  // The most recent full months stay, marked provisional.
  const partialMonth = lastMonthPartial ? throughMonth : null;
  const fullMonths = useMemo(
    () => (months && partialMonth ? months.filter((r) => r.month !== partialMonth) : months),
    [months, partialMonth],
  );
  const fullFactorMonths = useMemo(
    () => (factorMonths && partialMonth ? factorMonths.filter((r) => r.month !== partialMonth) : factorMonths),
    [factorMonths, partialMonth],
  );

  return (
    <main className="site-main trends">
      <header className="trends-header">
        <h1>{trendsContent.title}</h1>
        <p>{trendsContent.intro}</p>
        <div className="trends-controls">
          <label className="filter-field">
            <span className="label-text">Place</span>
            <select value={geo?.key} onChange={(e) => setGeoKey(e.target.value)}>
              {selections.map((s) => (
                <option key={s.key} value={s.key}>
                  {s.name} ({geoLabel(s)})
                </option>
              ))}
            </select>
          </label>
          {geo && (
            <a className="place-card-button trends-report-link" href={reportUrl(geo)} target="_blank" rel="noopener">
              Print one-page report
            </a>
          )}
          <p className="trends-note">{trendsContent.filtersNote}</p>
        </div>
        {error && <div className="error-banner trends-error">{error}</div>}
      </header>

      {/* 1. Month by month */}
      <section className="trends-panel">
        <div className="trends-panel-head">
          <h2>{trendsContent.panels.monthly}</h2>
          <Segmented
            value={measure}
            options={MEASURES.map((m) => ({ id: m.id, label: m.label }))}
            onChange={(v) => setMeasure(v as Measure)}
          />
        </div>
        <MonthlyChart
          rows={months}
          measure={measure}
          provisionalMonth={provisionalMonth}
          partialMonth={lastMonthPartial ? throughMonth : null}
        />
        <p className="trends-caption">
          Bars: {measureDef.label.toLowerCase()} each month. Line: the average month over the
          previous 12. {trendsContent.provisionalNote}
        </p>
        <MonthTable rows={months} />
      </section>

      {/* 2. Share of crashes vs share of cost */}
      <section className="trends-panel">
        <div className="trends-panel-head">
          <h2>{trendsContent.panels.share}</h2>
          <Segmented
            value={shareMeasure}
            options={[
              { id: "cost", label: "Share of cost" },
              { id: "deaths", label: "Share of deaths" },
            ]}
            onChange={(v) => setShareMeasure(v as "cost" | "deaths")}
          />
        </div>
        <ShareChart data={shares} measure={shareMeasure} />
        <p className="trends-caption">
          {periodLabel}. Each factor's share of all crashes (blue) next to its share of{" "}
          {shareMeasure === "cost" ? "comprehensive cost" : "people killed"} (orange). A crash can
          involve several factors, so shares don't add up to 100%. {trendsContent.factorCaveat}
        </p>
      </section>

      {/* 3. Cost over time by factor */}
      <section className="trends-panel">
        <div className="trends-panel-head">
          <h2>{trendsContent.panels.factorMonths}</h2>
        </div>
        <FactorSmallMultiples
          rows={fullFactorMonths}
          factors={metadata.factors ?? []}
          provisionalMonth={provisionalMonth}
        />
        <p className="trends-caption">
          Monthly comprehensive cost of crashes involving each factor. Each chart has its own scale,
          so compare shapes, not heights. {trendsContent.provisionalNote}{partialMonth ? ` ${trendsContent.partialNote}` : ""}
        </p>
      </section>

      {/* 4. When crashes happen */}
      <section className="trends-panel">
        <div className="trends-panel-head">
          <h2>{trendsContent.panels.when}</h2>
          <Segmented
            value={whenMeasure}
            options={[
              { id: "n_crashes", label: "All crashes" },
              { id: "n_fatal_injury", label: "Fatal and injury crashes" },
            ]}
            onChange={(v) => setWhenMeasure(v as "n_crashes" | "n_fatal_injury")}
          />
        </div>
        <HourHeatmap rows={hours} measure={whenMeasure} />
        <p className="trends-caption">{periodLabel}. Darker cells: more crashes in that hour.</p>
      </section>

      {/* 5. Year over year */}
      <section className="trends-panel">
        <div className="trends-panel-head">
          <h2>{trendsContent.panels.yoy}</h2>
          <Segmented
            value={measure}
            options={MEASURES.map((m) => ({ id: m.id, label: m.label }))}
            onChange={(v) => setMeasure(v as Measure)}
          />
        </div>
        <YearOverYear rows={fullMonths} measure={measure} provisionalMonth={provisionalMonth} />
        <p className="trends-caption">
          {measureDef.label} each month, one line per year. Dashed: provisional months, which will
          rise as late reports arrive, so a gap against last year there is not yet a real drop.
          {partialMonth ? ` ${trendsContent.partialNote}` : ""}
        </p>
      </section>
    </main>
  );
}

export function isMonthEnd(iso: string): boolean {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + 1);
  return d.getUTCDate() === 1;
}

function Segmented({
  value,
  options,
  onChange,
}: {
  value: string;
  options: Array<{ id: string; label: string }>;
  onChange: (v: string) => void;
}) {
  return (
    <div className="segmented" role="radiogroup">
      {options.map((o) => (
        <button
          key={o.id}
          type="button"
          role="radio"
          aria-checked={value === o.id}
          className={`segmented-option${value === o.id ? " is-on" : ""}`}
          onClick={() => onChange(o.id)}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}

function Loading() {
  return <div className="trends-loading">Loading…</div>;
}

const HATCH_ID = "trend-hatch";

function Hatch() {
  return (
    <defs>
      <pattern id={HATCH_ID} width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
        <rect width="6" height="6" fill={ACCENT} fillOpacity={0.18} />
        <line x1="0" y1="0" x2="0" y2="6" stroke={ACCENT} strokeWidth="2.5" />
      </pattern>
    </defs>
  );
}

export function MonthlyChart({
  rows,
  measure,
  provisionalMonth,
  partialMonth,
  height = 300,
}: {
  rows: MonthRow[] | null;
  measure: Measure;
  provisionalMonth: string | null;
  partialMonth: string | null;
  height?: number;
}) {
  const data = useMemo(() => {
    if (!rows) return [];
    return rows.map((r, i) => {
      const window = rows.slice(Math.max(0, i - 11), i + 1);
      return {
        month: r.month,
        value: r[measure],
        // The current, partial month would drag the average down, so the line stops at the last full month.
        avg12: i >= 11 && r.month !== partialMonth ? window.reduce((s, x) => s + x[measure], 0) / 12 : null,
        provisional: Boolean(provisionalMonth && r.month >= provisionalMonth),
        partial: r.month === partialMonth,
      };
    });
  }, [rows, measure, provisionalMonth, partialMonth]);
  if (!rows) return <Loading />;

  return (
    <>
    <div className="trends-legend">
      <span>
        <svg width="12" height="12" aria-hidden><rect width="12" height="12" rx="2" fill={ACCENT} /></svg> Each month
      </span>
      <span>
        <svg width="12" height="12" aria-hidden>
          <rect width="12" height="12" rx="2" fill="none" stroke={ACCENT} />
          <line x1="0" y1="12" x2="12" y2="0" stroke={ACCENT} strokeWidth="2" />
        </svg>{" "}
        Provisional or partial month
      </span>
      <span>
        <svg width="18" height="10" aria-hidden><line x1="0" y1="5" x2="18" y2="5" stroke={INK} strokeWidth="2" /></svg> 12-month average
      </span>
    </div>
    <ResponsiveContainer width="100%" height={height}>
      <ComposedChart data={data} margin={{ top: 8, right: 12, left: 8, bottom: 4 }} barCategoryGap={2}>
        <Hatch />
        <CartesianGrid vertical={false} stroke="#e7e5e4" />
        <XAxis
          dataKey="month"
          tickFormatter={monthLabel}
          tick={{ fontSize: 11, fill: "#78716c" }}
          interval="preserveStartEnd"
          minTickGap={24}
        />
        <YAxis
          tickFormatter={(v) => fmtMeasure(v, measure)}
          tick={{ fontSize: 11, fill: "#78716c" }}
          width={64}
        />
        <Tooltip
          labelFormatter={(m) => {
            const row = data.find((d) => d.month === m);
            const tag = row?.partial ? " (partial month)" : row?.provisional ? " (provisional)" : "";
            return `${monthLabel(String(m))}${tag}`;
          }}
          formatter={(v, name) => [fmtMeasure(Number(v), measure), name]}
        />
        <Bar dataKey="value" name="This month" radius={[3, 3, 0, 0]} isAnimationActive={false}>
          {data.map((d) => (
            <Cell
              key={d.month}
              fill={d.provisional || d.partial ? `url(#${HATCH_ID})` : ACCENT}
              stroke={d.provisional || d.partial ? ACCENT : undefined}
            />
          ))}
        </Bar>
        <Line
          dataKey="avg12"
          name="12-month average"
          stroke={INK}
          strokeWidth={2}
          dot={false}
          connectNulls={false}
          isAnimationActive={false}
        />
      </ComposedChart>
    </ResponsiveContainer>
    </>
  );
}

function MonthTable({ rows }: { rows: MonthRow[] | null }) {
  if (!rows) return null;
  return (
    <details className="trends-table">
      <summary>Show as a table</summary>
      <table>
        <thead>
          <tr>
            <th>Month</th>
            <th>Crashes</th>
            <th>People killed</th>
            <th>People injured</th>
            <th>Cost</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((r) => (
            <tr key={r.month}>
              <td>{monthLabel(r.month)}</td>
              <td>{formatNumber(r.n_crashes)}</td>
              <td>{formatNumber(r.deaths)}</td>
              <td>{formatNumber(r.injuries)}</td>
              <td>{formatCompactCurrency(r.cost)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </details>
  );
}

function ShareChart({ data, measure }: { data: FactorShares | null; measure: "cost" | "deaths" }) {
  const rows = useMemo(() => {
    if (!data) return [];
    const t = data.totals;
    return data.factors
      .map((f) => ({
        label: f.label,
        crashes: t.n_crashes ? (100 * f.n_crashes) / t.n_crashes : 0,
        other: t[measure] ? (100 * f[measure]) / t[measure] : 0,
      }))
      .sort((a, b) => b.other - a.other);
  }, [data, measure]);
  if (!data) return <Loading />;
  if (!rows.length) return <p className="trends-empty">No factor data in this release yet.</p>;
  const otherName = measure === "cost" ? "Share of cost" : "Share of deaths";
  const pct = (v: number) => `${v < 10 ? v.toFixed(1) : Math.round(v)}%`;
  return (
    <ResponsiveContainer width="100%" height={Math.max(220, rows.length * 44 + 60)}>
      <BarChart layout="vertical" data={rows} margin={{ top: 4, right: 48, left: 8, bottom: 4 }} barGap={2}>
        <CartesianGrid horizontal={false} stroke="#e7e5e4" />
        <XAxis type="number" tickFormatter={(v) => `${v}%`} tick={{ fontSize: 11, fill: "#78716c" }} />
        <YAxis type="category" dataKey="label" width={NARROW ? 112 : 170} tick={{ fontSize: 12, fill: "#44403c" }} />
        <Tooltip formatter={(v, name) => [pct(Number(v)), name]} />
        <ChartLegend wrapperStyle={{ fontSize: 12 }} />
        <Bar
          dataKey="crashes"
          name="Share of crashes"
          fill={BLUE}
          radius={[0, 3, 3, 0]}
          maxBarSize={14}
          isAnimationActive={false}
          label={{ position: "right", fontSize: 11, fill: "#57534e", formatter: (v: unknown) => pct(Number(v)) }}
        />
        <Bar
          dataKey="other"
          name={otherName}
          fill={ACCENT}
          radius={[0, 3, 3, 0]}
          maxBarSize={14}
          isAnimationActive={false}
          label={{ position: "right", fontSize: 11, fill: "#57534e", formatter: (v: unknown) => pct(Number(v)) }}
        />
      </BarChart>
    </ResponsiveContainer>
  );
}

function FactorSmallMultiples({
  rows,
  factors,
  provisionalMonth,
}: {
  rows: FactorMonthRow[] | null;
  factors: Array<{ id: string; label: string }>;
  provisionalMonth: string | null;
}) {
  const byFactor = useMemo(() => {
    type Pt = { month: string; cost: number; settled: number | null; prov: number | null };
    const map = new Map<string, Pt[]>();
    for (const r of rows ?? []) {
      const list = map.get(r.factor) ?? [];
      const prov = Boolean(provisionalMonth && r.month >= provisionalMonth);
      list.push({ month: r.month, cost: r.cost, settled: prov ? null : r.cost, prov: prov ? r.cost : null });
      map.set(r.factor, list);
    }
    // Draw the provisional segment from the last settled month so the line is continuous.
    for (const list of map.values()) {
      const first = list.findIndex((x) => x.prov !== null);
      if (first > 0) list[first - 1].prov = list[first - 1].cost;
    }
    return map;
  }, [rows, provisionalMonth]);
  if (!rows) return <Loading />;
  if (!factors.length) return <p className="trends-empty">No factor data in this release yet.</p>;
  return (
    <div className="trends-multiples">
      {factors.map((f) => {
        const data = byFactor.get(f.id) ?? [];
        const total12 = data.slice(-12).reduce((s, x) => s + x.cost, 0);
        return (
          <div key={f.id} className="trends-multiple">
            <h3>{f.label}</h3>
            <div className="trends-multiple-sub">{formatCompactCurrency(total12)} in the last 12 months</div>
            <ResponsiveContainer width="100%" height={110}>
              <LineChart data={data} margin={{ top: 6, right: 6, left: 0, bottom: 0 }}>
                <XAxis dataKey="month" hide />
                <YAxis hide domain={[0, "auto"]} />
                <Tooltip
                  labelFormatter={(m) => monthLabel(String(m))}
                  formatter={(v, name) => [formatCompactCurrency(Number(v)), name === "prov" ? "Provisional" : "Cost"]}
                />
                <Line dataKey="settled" name="cost" stroke={ACCENT} strokeWidth={2} dot={false} isAnimationActive={false} />
                <Line dataKey="prov" stroke={ACCENT} strokeWidth={2} strokeDasharray="3 3" dot={false} isAnimationActive={false} />
              </LineChart>
            </ResponsiveContainer>
          </div>
        );
      })}
    </div>
  );
}

const WEEKDAYS = ["Mon", "Tue", "Wed", "Thu", "Fri", "Sat", "Sun"];

function hourShort(h: number): string {
  if (h === 0) return "12a";
  if (h === 12) return "12p";
  return h < 12 ? `${h}a` : `${h - 12}p`;
}

function HourHeatmap({
  rows,
  measure,
}: {
  rows: HourRow[] | null;
  measure: "n_crashes" | "n_fatal_injury";
}) {
  const grid = useMemo(() => {
    const g: number[][] = Array.from({ length: 7 }, () => Array(24).fill(0));
    for (const r of rows ?? []) g[r.weekday - 1][r.hour] = r[measure];
    return g;
  }, [rows, measure]);
  if (!rows) return <Loading />;
  const max = Math.max(1, ...grid.flat());
  const ramp = CHOROPLETH_RAMP;
  const color = (v: number) => {
    const idx = Math.min(ramp.length - 1, Math.floor((v / max) * ramp.length));
    const [r, g, b] = ramp[idx];
    return `rgb(${r},${g},${b})`;
  };
  const label = measure === "n_crashes" ? "crashes" : "fatal and injury crashes";
  return (
    <div className="heatmap" role="table" aria-label={`Number of ${label} by weekday and hour`}>
      <div className="heatmap-row heatmap-hours" role="row">
        <span className="heatmap-day" />
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} className="heatmap-hour" role="columnheader">
            {h % 3 === 0 ? hourShort(h) : ""}
          </span>
        ))}
      </div>
      {grid.map((row, d) => (
        <div key={d} className="heatmap-row" role="row">
          <span className="heatmap-day" role="rowheader">
            {WEEKDAYS[d]}
          </span>
          {row.map((v, h) => (
            <span
              key={h}
              role="cell"
              className="heatmap-cell"
              style={{ background: color(v) }}
              title={`${WEEKDAYS[d]} ${hourShort(h)}–${hourShort((h + 1) % 24)}: ${formatNumber(v)} ${label}`}
            />
          ))}
        </div>
      ))}
      <div className="heatmap-legend">
        <span>Fewer</span>
        {ramp.map(([r, g, b], i) => (
          <span key={i} className="heatmap-swatch" style={{ background: `rgb(${r},${g},${b})` }} />
        ))}
        <span>More (busiest hour: {formatNumber(max)})</span>
      </div>
    </div>
  );
}

function YearOverYear({
  rows,
  measure,
  provisionalMonth,
}: {
  rows: MonthRow[] | null;
  measure: Measure;
  provisionalMonth: string | null;
}) {
  const { data, years } = useMemo(() => {
    const yrs = Array.from(new Set((rows ?? []).map((r) => r.month.slice(0, 4)))).sort();
    const out = Array.from({ length: 12 }, (_, i) => {
      const mm = String(i + 1).padStart(2, "0");
      const rec: Record<string, number | string | null> = {
        m: monthShort.format(new Date(`2000-${mm}-01T00:00:00Z`)),
      };
      for (const y of yrs) {
        const r = rows?.find((x) => x.month === `${y}-${mm}`);
        const ym = `${y}-${mm}`;
        const prov = Boolean(provisionalMonth && ym >= provisionalMonth);
        rec[y] = r && !prov ? r[measure] : null;
        rec[`${y}p`] = r && prov ? r[measure] : null;
      }
      return rec;
    });
    // Join each provisional segment to the last settled month.
    for (const y of yrs) {
      const first = out.findIndex((o) => o[`${y}p`] !== null);
      if (first > 0 && out[first - 1][y] !== null) out[first - 1][`${y}p`] = out[first - 1][y];
    }
    return { data: out, years: yrs.slice(-3) };
  }, [rows, measure, provisionalMonth]);
  if (!rows) return <Loading />;
  const colorFor = (i: number) => YEAR_COLORS[YEAR_COLORS.length - years.length + i];
  return (
    <>
    <div className="trends-legend">
      {years.map((y, i) => (
        <span key={y}>
          <svg width="18" height="10" aria-hidden>
            <line x1="0" y1="5" x2="18" y2="5" stroke={colorFor(i)} strokeWidth="2" />
          </svg>{" "}
          {y}
        </span>
      ))}
      <span>
        <svg width="18" height="10" aria-hidden>
          <line x1="0" y1="5" x2="18" y2="5" stroke="#78716c" strokeWidth="2" strokeDasharray="4 3" />
        </svg>{" "}
        provisional
      </span>
    </div>
    <ResponsiveContainer width="100%" height={300}>
      <LineChart data={data} margin={{ top: 8, right: 40, left: 8, bottom: 4 }}>
        <CartesianGrid vertical={false} stroke="#e7e5e4" />
        <XAxis dataKey="m" tick={{ fontSize: 11, fill: "#78716c" }} />
        <YAxis tickFormatter={(v) => fmtMeasure(v, measure)} tick={{ fontSize: 11, fill: "#78716c" }} width={64} />
        <Tooltip
          formatter={(v, name) => [fmtMeasure(Number(v), measure), String(name).replace("p", " (provisional)")]}
        />
        {years.map((y, i) => (
          <Line
            key={y}
            dataKey={y}
            name={y}
            stroke={colorFor(i)}
            strokeWidth={2}
            dot={{ r: 3 }}
            isAnimationActive={false}
            connectNulls={false}
          />
        ))}
        {years.map((y, i) => (
          <Line
            key={`${y}p`}
            dataKey={`${y}p`}
            name={`${y}p`}
            stroke={colorFor(i)}
            strokeWidth={2}
            strokeDasharray="4 3"
            dot={false}
            legendType="none"
            isAnimationActive={false}
            connectNulls={false}
          />
        ))}
      </LineChart>
    </ResponsiveContainer>
    </>
  );
}


