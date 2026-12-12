import { geoLabel } from "../geoSelection";
import { reportUrl } from "../reportLink";
import { formatCompactCurrency, formatCurrency, formatEvery, formatNumber } from "../format";
import { computeMetricValue } from "../metrics";
import type { MetricDef, SelectedGeo, SummaryFeature } from "../types";

interface Props {
  geo: SelectedGeo;
  summary: SummaryFeature | undefined;
  maryland: SummaryFeature | undefined;
  metrics: MetricDef[];
  /** "over the last 12 months", "in 2025", … */
  periodPhrase: string;
  inComparison: boolean;
  /** Filters beyond time are active (crash type, factors): say so. */
  filtered: boolean;
  onAddToComparison: () => void;
  onShowComparison: () => void;
  onShowTrends?: () => void;
  /** The map is focused on this place. */
  focused?: boolean;
  /** Fly the map to this place and focus on it. */
  onFocusMap?: () => void;
  onClose: () => void;
}

/**
 * A plain-language summary of one place for the current filters, shown over
 * the map after a click or a search. The comparison dashboard is unchanged:
 * clicking a place still adds it there.
 */
export function PlaceCard({
  geo,
  summary,
  maryland,
  metrics,
  periodPhrase,
  inComparison,
  filtered,
  onAddToComparison,
  onShowComparison,
  onShowTrends,
  focused = false,
  onFocusMap,
  onClose,
}: Props) {
  const perResidentDef = metrics.find((m) => m.id === "comprehensive_cost_per_capita");
  const perResident =
    summary && perResidentDef ? computeMetricValue(perResidentDef, summary) : null;
  const mdPerResident =
    maryland && perResidentDef ? computeMetricValue(perResidentDef, maryland) : null;
  const years = (summary?.window_years as number | undefined) ?? null;
  const every = years ? formatEvery(summary?.n_crashes, years) : null;
  const isState = geo.level === "state";

  return (
    <aside className="place-card" aria-label={`Summary for ${geo.name}`}>
      <button type="button" className="place-card-close" onClick={onClose} aria-label="Close">
        ×
      </button>
      <div className="place-card-kicker">
        {geoLabel(geo)} · {periodPhrase}
        {filtered && " · filtered"}
      </div>
      <h2 className="place-card-title">{geo.name}</h2>

      {!summary ? (
        <p className="place-card-line">Loading…</p>
      ) : summary.n_crashes === 0 ? (
        <p className="place-card-line">No reported crashes match the current filters.</p>
      ) : (
        <>
          <p className="place-card-line">
            <strong>{formatNumber(summary.n_crashes)}</strong> crashes
            {every && <>, about one {every}</>}
          </p>
          <p className="place-card-line">
            <strong>{formatNumber(summary.sum_fatalities_person)}</strong>{" "}
            {summary.sum_fatalities_person === 1 ? "person" : "people"} killed ·{" "}
            <strong>{formatNumber(summary.sum_injuries_person)}</strong> injured
          </p>
          <p className="place-card-line place-card-cost">
            <strong>{formatCompactCurrency(summary.sum_cost_total)}</strong> in crash costs
            {perResident != null && (
              <>
                , <strong>{formatCurrency(perResident)}</strong> per resident per year
                {!isState && mdPerResident != null && (
                  <span className="place-card-compare"> (Maryland: {formatCurrency(mdPerResident)})</span>
                )}
              </>
            )}
          </p>
        </>
      )}

      <div className="place-card-actions">
        {!isState && !focused && onFocusMap && (
          <button type="button" className="place-card-button" onClick={onFocusMap}>
            Focus map
          </button>
        )}
        {!isState &&
          (inComparison ? (
            <button type="button" className="link-button" onClick={onShowComparison}>
              In comparison ↓
            </button>
          ) : (
            <button type="button" className="place-card-button" onClick={onAddToComparison}>
              + Compare
            </button>
          ))}
        {(isState || inComparison) ? null : (
          <button type="button" className="link-button" onClick={onShowComparison}>
            See comparison ↓
          </button>
        )}
        {onShowTrends && (
          <button type="button" className="link-button" onClick={onShowTrends}>
            Trends →
          </button>
        )}
        <a className="link-button" href={reportUrl(geo)} target="_blank" rel="noopener">
          Print report
        </a>
      </div>
    </aside>
  );
}
