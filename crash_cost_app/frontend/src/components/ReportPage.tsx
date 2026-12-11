import { useEffect, useMemo, useState } from "react";

import { reportContent } from "../content/report";
import { formatCompactCurrency, formatCurrency, formatEvery, formatNumber } from "../format";
import { geoLabel, parseSelectionKey } from "../geoSelection";
import type { GeoLevel } from "../types";
import { ReportMap, type ReportPoint } from "./ReportMap";
import { MonthlyChart, isMonthEnd, type MonthRow } from "./TrendsPage";

interface Measures {
  n_crashes: number;
  n_fatal_injury: number;
  deaths: number;
  injuries: number;
  cost: number;
  nm_crashes: number;
  nm_deaths: number;
  nm_injuries: number;
  nm_cost: number;
  cost_per_resident_year: number | null;
  deaths_per_100k_year: number | null;
  injuries_per_100k_year: number | null;
  nm_share_cost: number | null;
  nm_share_deaths: number | null;
  nm_share_crashes: number | null;
}

interface CompareRow {
  role: "self" | "county" | "state";
  level: GeoLevel;
  geoid: string;
  name: string;
  population: number | null;
  last12: Measures;
  trend: Measures;
}

interface FactorShares {
  totals: { n_crashes: number; deaths: number; injuries: number; cost: number };
  factors: Array<{ id: string; label: string; n_crashes: number; deaths: number; injuries: number; cost: number }>;
}

interface RoadRow {
  road: string;
  n_crashes: number;
  n_fatal_injury: number;
  deaths: number;
  injuries: number;
  nm_crashes: number;
  cost: number;
}

export interface ReportData {
  geo: {
    level: GeoLevel;
    geoid: string;
    name: string;
    kind: "state" | "county" | "place" | "tract" | "neighborhood";
    county_geoid: string | null;
    population: number | null;
    population_note?: string | null;
    geometry: GeoJSON.Geometry | null;
  };
  release: {
    release_id: string | null;
    data_through: string;
    provisional_from: string | null;
    usd_year: number;
    is_fixture: boolean;
  };
  windows: { last12: { from: string; to: string }; trend: { from: string; to: string } };
  compare: CompareRow[];
  months: MonthRow[];
  factors: { self: FactorShares; state: FactorShares };
  roads: RoadRow[];
  map: { fatal_only: boolean; points: ReportPoint[] };
}

const dateFmt = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric", timeZone: "UTC" });
const monthYearFmt = new Intl.DateTimeFormat("en-US", { month: "short", year: "numeric", timeZone: "UTC" });
function fmtDate(iso: string): string {
  return dateFmt.format(new Date(`${iso}T00:00:00Z`));
}
function fmtMonthYear(iso: string): string {
  return monthYearFmt.format(new Date(`${iso}T00:00:00Z`));
}
function pct(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v)) return "—";
  const p = 100 * v;
  return `${p < 10 ? p.toFixed(1) : Math.round(p)}%`;
}
function rate(v: number | null | undefined): string {
  if (v == null || Number.isNaN(v)) return "—";
  return v < 10 ? v.toFixed(1) : formatNumber(Math.round(v));
}
function Versus({ a, b, name }: { a: number | null; b: number | null | undefined; name: string }) {
  if (a == null || b == null || b <= 0) return null;
  const r = a / b;
  const who = `${name}${name.endsWith("s") ? "'" : "'s"}`;
  if (r >= 0.9 && r <= 1.1) return <>about the same as {who}</>;
  if (r > 1) return <><strong>{r.toFixed(1)} times</strong> {who}</>;
  return <><strong>{Math.round((1 - r) * 100)}% lower</strong> than {who}</>;
}

function titleCaseRoad(s: string): string {
  return s
    .toLowerCase()
    .replace(/\b([a-z])/g, (m) => m.toUpperCase())
    .replace(/\b(Us|Md|Ii|Iii)\b/g, (m) => m.toUpperCase())
    .replace(/\bI (\d)/g, "I-$1");
}

function kindLabel(d: ReportData): string {
  switch (d.geo.kind) {
    case "neighborhood":
      return "Baltimore neighborhood";
    case "state":
      return "State";
    default:
      return geoLabel({ level: d.geo.level, geoid: d.geo.geoid });
  }
}

export function ReportPage({ selectionKey }: { selectionKey: string }) {
  const parsed = parseSelectionKey(selectionKey);
  const [data, setData] = useState<ReportData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [mapReady, setMapReady] = useState(false);

  useEffect(() => {
    if (!parsed) {
      setError("This report link is not valid.");
      return;
    }
    const q = new URLSearchParams({ level: parsed.level });
    if (parsed.level !== "state") q.set("geoid", parsed.geoid);
    fetch(`/api/report?${q}`)
      .then(async (r) => {
        if (!r.ok) throw new Error(r.status === 404 ? "No report for this place." : `Report failed (${r.status}).`);
        return (await r.json()) as ReportData;
      })
      .then((d) => {
        setData(d);
        document.title = `${d.geo.name} crash costs report | Maryland Crash Costs`;
      })
      .catch((e) => setError(String(e.message ?? e)));
  }, [selectionKey]); // eslint-disable-line react-hooks/exhaustive-deps

  if (error) {
    return (
      <div className="report-shell">
        <p className="report-error">{error}</p>
        <a href={window.location.pathname}>Back to the map</a>
      </div>
    );
  }
  if (!data) return <div className="report-shell report-loading">Building the report…</div>;
  return <Report data={data} mapReady={mapReady} onMapReady={() => setMapReady(true)} />;
}

function Report({ data, mapReady, onMapReady }: { data: ReportData; mapReady: boolean; onMapReady: () => void }) {
  const self = data.compare[0];
  const county = data.compare.find((c) => c.role === "county");
  const state = data.compare.find((c) => c.role === "state");
  const others = data.compare.slice(1);
  const L = self.last12;
  const T = self.trend;
  const years12 =
    (Date.parse(data.windows.last12.to) - Date.parse(data.windows.last12.from)) / 864e5 / 365.25 + 1 / 365.25;
  const every = formatEvery(L.n_crashes, years12);
  const [fy, fm] = data.windows.trend.from.split("-").map(Number);
  const [ty, tm] = data.windows.trend.to.split("-").map(Number);
  const nMonths = (ty - fy) * 12 + (tm - fm) + 1;
  const span = `${nMonths} months`;
  const isNeighborhood = data.geo.kind === "neighborhood";
  const through = data.release.data_through;
  const provisionalMonth = data.release.provisional_from?.slice(0, 7) ?? null;
  const partialMonth = !isMonthEnd(through) ? through.slice(0, 7) : null;
  const usd = data.release.usd_year;
  const appLink = `${window.location.origin}${window.location.pathname}?geos=${encodeURIComponent(
    data.geo.level === "state" ? "state:24" : `${data.geo.level}:${data.geo.geoid}`,
  )}&focus=${encodeURIComponent(data.geo.level === "state" ? "state:24" : `${data.geo.level}:${data.geo.geoid}`)}`;


  const factorRows = useMemo(() => {
    const f = data.factors.self;
    const s = data.factors.state;
    return f.factors
      .map((x) => {
        const st = s.factors.find((y) => y.id === x.id);
        return {
          id: x.id,
          label: x.label,
          share: f.totals.cost ? x.cost / f.totals.cost : 0,
          crashShare: f.totals.n_crashes ? x.n_crashes / f.totals.n_crashes : 0,
          stateShare: st && s.totals.cost ? st.cost / s.totals.cost : null,
        };
      })
      .filter((x) => x.id !== "nonmotorist")
      .sort((a, b) => b.share - a.share)
      .slice(0, 6);
  }, [data]);
  const maxShare = Math.max(0.01, ...factorRows.map((r) => Math.max(r.share, r.stateShare ?? 0)));

  return (
    <div className="report-shell">
      <div className="report-toolbar no-print">
        <a href={appLink}>← Back to the map</a>
        <span className="report-toolbar-hint">{reportContent.printHint}</span>
        <button type="button" className="place-card-button" onClick={() => window.print()} disabled={!mapReady}>
          {mapReady ? "Print or save as PDF" : "Preparing map…"}
        </button>
      </div>

      <article className="report-sheet" aria-label={`Crash costs report for ${data.geo.name}`}>
        {data.release.is_fixture && <div className="report-fixture">{reportContent.fixtureBanner}</div>}
        <header className="report-head">
          <div>
            <div className="report-kicker">
              {reportContent.kicker} · {kindLabel(data)}
            </div>
            <h1 className="report-title">{data.geo.name}</h1>
            <div className="report-sub">
              {county && <>{county.name} · </>}
              {self.population != null && (
                <>
                  {formatNumber(Math.round(self.population))} residents
                  {isNeighborhood ? "*" : ""} ·{" "}
                </>
              )}
              Data through {fmtDate(through)} · Costs in {usd} dollars
            </div>
          </div>
          <div className="report-brand">
            <strong>Maryland Crash Costs</strong>
            <span>Perfect Numbers</span>
          </div>
        </header>

        {/* Headline: last 12 months */}
        <section className="report-kpis" aria-label="Last 12 months">
          <div className="report-kpi report-kpi--accent">
            <div className="report-kpi-label">Crash costs, last 12 months</div>
            <div className="report-kpi-value">{formatCompactCurrency(L.cost)}</div>
            <div className="report-kpi-note">
              {L.cost_per_resident_year != null ? (
                <>
                  <strong>{formatCurrency(L.cost_per_resident_year)}</strong> per resident
                </>
              ) : (
                "No resident population"
              )}
            </div>
          </div>
          <div className="report-kpi">
            <div className="report-kpi-label">People killed</div>
            <div className="report-kpi-value">{formatNumber(L.deaths)}</div>
            <div className="report-kpi-note">{formatNumber(T.deaths)} over {span}</div>
          </div>
          <div className="report-kpi">
            <div className="report-kpi-label">People injured</div>
            <div className="report-kpi-value">{formatNumber(L.injuries)}</div>
            <div className="report-kpi-note">{formatNumber(L.n_fatal_injury)} fatal or injury crashes</div>
          </div>
          <div className="report-kpi">
            <div className="report-kpi-label">Reported crashes</div>
            <div className="report-kpi-value">{formatNumber(L.n_crashes)}</div>
            <div className="report-kpi-note">{every ? `About one ${every}` : " "}</div>
          </div>
        </section>
        <p className="report-window">
          Last 12 months: {fmtDate(data.windows.last12.from)} to {fmtDate(through)}. {reportContent.provisional}
        </p>

        <div className="report-grid">
          {/* Comparison table */}
          <section className="report-block report-compare">
            <h2>How it compares</h2>
            {L.cost_per_resident_year != null && (county || state) && (
              <p className="report-lede">
                Crash costs per resident over the last 12 months are{" "}
                {county && <Versus a={L.cost_per_resident_year} b={county.last12.cost_per_resident_year} name={county.name} />}
                {county && state && " and "}
                {state && <Versus a={L.cost_per_resident_year} b={state.last12.cost_per_resident_year} name="Maryland" />}.
              </p>
            )}
            <table className="report-table">
              <thead>
                <tr>
                  <th />
                  <th className="report-col-self">{shortName(self.name)}</th>
                  {others.map((o) => (
                    <th key={o.role}>{shortName(o.name)}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                <Row label="Cost per resident, last 12 months" rows={data.compare} get={(c) => formatCurrency(c.last12.cost_per_resident_year)} />
                <Row label="Cost per resident a year*" rows={data.compare} get={(c) => formatCurrency(c.trend.cost_per_resident_year)} />
                <Row label="Deaths per 100,000 residents a year*" rows={data.compare} get={(c) => rate(c.trend.deaths_per_100k_year)} />
                <Row label="Injuries per 100,000 a year*" rows={data.compare} get={(c) => rate(c.trend.injuries_per_100k_year)} />
                <Row label="Crashes that kill or injure*" rows={data.compare} get={(c) => pct(c.trend.n_crashes ? c.trend.n_fatal_injury / c.trend.n_crashes : null)} />
              </tbody>
            </table>
            <p className="report-foot">* Average over {span}, {fmtMonthYear(data.windows.trend.from)} to {fmtMonthYear(through)}.</p>
          </section>

          {/* Map */}
          <section className="report-block report-mapblock">
            <h2>Where people were hurt</h2>
            <ReportMap
              geometry={data.geo.geometry}
              points={data.map.points}
              level={data.geo.level}
              onReady={onMapReady}
            />
            <div className="report-map-legend">
              <span><i className="dot dot--fatal" /> Fatal crash</span>
              {!data.map.fatal_only && <span><i className="dot dot--injury" /> Injury crash</span>}
              <span><i className="dot dot--nm" /> Involved a pedestrian or cyclist</span>
            </div>
            <p className="report-foot">
              Last 12 months{data.map.fatal_only ? "; fatal crashes only, as there are too many injury crashes to show" : ""}.
            </p>
          </section>
        </div>

        {/* Pedestrian and cyclist highlight */}
        <section className="report-ped">
          <div className="report-ped-head">
            <h2>People walking and biking</h2>
            <p>
              Over {span}, crashes involving a pedestrian or cyclist were <strong>{pct(T.nm_share_crashes)}</strong> of
              crashes here, but <strong>{pct(T.nm_share_cost)}</strong> of crash costs
              {T.deaths > 0 ? (
                <>
                  {" "}and <strong>{pct(T.nm_share_deaths)}</strong> of the people killed
                </>
              ) : null}
              .
            </p>
          </div>
          <div className="report-ped-stats">
            <Stat value={formatNumber(T.nm_crashes)} label="crashes with a pedestrian or cyclist" />
            <Stat value={formatNumber(T.nm_deaths)} label="people killed in them" />
            <Stat value={formatNumber(T.nm_injuries)} label="people injured in them" />
            <Stat value={formatCompactCurrency(T.nm_cost)} label="in crash costs" />
          </div>
          <div className="report-ped-bars" aria-label="Pedestrian and cyclist share of crash costs">
            <div className="report-ped-bars-title">Their share of crash costs</div>
            {data.compare.map((c) => (
              <div key={c.role} className="report-bar-row">
                <span className="report-bar-name">{shortName(c.name)}</span>
                <span className="report-bar-track">
                  <span
                    className={`report-bar-fill${c.role === "self" ? " is-self" : ""}`}
                    style={{ width: `${Math.min(100, 100 * (c.trend.nm_share_cost ?? 0))}%` }}
                  />
                </span>
                <span className="report-bar-val">{pct(c.trend.nm_share_cost)}</span>
              </div>
            ))}
          </div>
        </section>

        <div className="report-grid report-grid--bottom">
          <section className="report-block">
            <h2>Crash costs month by month</h2>
            <div className="report-chart">
              <MonthlyChart
                rows={data.months}
                measure="cost"
                provisionalMonth={provisionalMonth}
                partialMonth={partialMonth}
                height={150}
              />
            </div>
          </section>
          <section className="report-block">
            <h2>Which crashes carry the cost</h2>
            <div className="report-factors">
              {factorRows.map((r) => (
                <div key={r.id} className="report-factor">
                  <span className="report-factor-label">{r.label}</span>
                  <span className="report-factor-track">
                    <span className="report-factor-fill" style={{ width: `${(100 * r.share) / maxShare}%` }} />
                    {r.stateShare != null && data.geo.level !== "state" && (
                      <span className="report-factor-md" style={{ left: `${(100 * r.stateShare) / maxShare}%` }} />
                    )}
                  </span>
                  <span className="report-factor-val">{pct(r.share)}</span>
                </div>
              ))}
              {!factorRows.length && <p className="report-foot">No factor data in this release yet.</p>}
            </div>
            <p className="report-foot">
              Share of crash costs, {span}.
              {data.geo.level !== "state" && " Tick: Maryland's share."} A crash can have several factors.
            </p>
          </section>
        </div>

        {data.roads.length > 0 && (
          <section className="report-block report-roads">
            <h2>Costliest roads, {span}</h2>
            <table className="report-table report-table--roads">
              <thead>
                <tr>
                  <th>Road</th>
                  <th>Crashes</th>
                  <th>Killed</th>
                  <th>Injured</th>
                  <th>With a pedestrian or cyclist</th>
                  <th>Crash costs</th>
                </tr>
              </thead>
              <tbody>
                {data.roads.map((r) => (
                  <tr key={r.road}>
                    <td>{titleCaseRoad(r.road)}</td>
                    <td>{formatNumber(r.n_crashes)}</td>
                    <td>{formatNumber(r.deaths)}</td>
                    <td>{formatNumber(r.injuries)}</td>
                    <td>{formatNumber(r.nm_crashes)}</td>
                    <td>{formatCompactCurrency(r.cost)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </section>
        )}

        <footer className="report-footer">
          <p>
            {reportContent.methods(usd)}
            {isNeighborhood && <> {reportContent.neighborhoodNote}</>}
          </p>
          <p>
            Explore and compare: <span className="report-url">{appLink}</span>
            {data.release.release_id && <> · Data release {data.release.release_id}</>} · Printed{" "}
            {dateFmt.format(new Date())}
          </p>
        </footer>
      </article>
    </div>
  );
}

function shortName(name: string): string {
  return name.replace(/^Census Tract /, "Tract ");
}

function Row({ label, rows, get }: { label: string; rows: CompareRow[]; get: (c: CompareRow) => string }) {
  return (
    <tr>
      <th scope="row">{label}</th>
      {rows.map((c) => (
        <td key={c.role} className={c.role === "self" ? "report-col-self" : undefined}>
          {get(c)}
        </td>
      ))}
    </tr>
  );
}

function Stat({ value, label }: { value: string; label: string }) {
  return (
    <div className="report-stat">
      <div className="report-stat-value">{value}</div>
      <div className="report-stat-label">{label}</div>
    </div>
  );
}
