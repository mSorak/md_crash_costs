import { useEffect, useState } from "react";

import { fetchCrash } from "../api";
import { CRASH_HEX } from "../crashStyle";
import { crashOutcome, crashRoad, crashWhen, involvesNonmotorist } from "../crashText";
import { formatCompactCurrency, formatCurrency, formatGeoName } from "../format";
import type { CrashDetail, CrashPoint } from "../types";

interface Props {
  crash: CrashPoint;
  /** Dollar year of the costs. */
  usdYear?: number;
  /** Name of the place whose card this replaced, for a way back. */
  backTo?: string | null;
  onBack?: () => void;
  onClose: () => void;
}

const TYPE_LABELS: Record<string, string> = {
  fatal: "Fatal crash",
  injury: "Injury crash",
  property_damage: "Property-damage crash",
};

const FLAG_LABELS: Array<[keyof CrashPoint, string]> = [
  ["impaired", "Impaired driving"],
  ["speeding_related", "Speeding"],
  ["hit_and_run", "Hit and run"],
  ["unrestrained", "Unbelted occupant"],
  ["motorcycle", "Motorcycle"],
  ["large_vehicle", "Large vehicle"],
  ["work_zone", "Work zone"],
];

function joinPresent(parts: Array<string | null | undefined>, sep = " · "): string | null {
  const kept = parts.filter((x): x is string => Boolean(x && String(x).trim()));
  return kept.length ? kept.join(sep) : null;
}

function plural(n: number, one: string, many: string): string {
  return `${n.toLocaleString()} ${n === 1 ? one : many}`;
}

/**
 * One crash, over the map in the summary card's place: what happened, where and
 * when, the conditions, and its estimated cost split the way the printed report
 * splits a place's. The map's dot opens it; the hover card is the short version.
 */
export function CrashDetailCard({ crash, usdYear, backTo, onBack, onClose }: Props) {
  const [detail, setDetail] = useState<CrashDetail | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setDetail(null);
    setFailed(false);
    fetchCrash(crash.report_number)
      .then((d) => !cancelled && setDetail(d))
      .catch(() => !cancelled && setFailed(true));
    return () => {
      cancelled = true;
    };
  }, [crash.report_number]);

  const c: CrashPoint = detail ?? crash;
  const road = crashRoad(c);
  const area = joinPresent([c.place_name, formatGeoName(c.county_name)], ", ") ?? c.tract_name;
  const vehicles = c.n_vehicle_records ?? 0;
  const persons = (c.n_occupant_records ?? 0) + (c.n_nonmotorist_records ?? 0);
  const nm = c.n_nonmotorist_records ?? 0;
  const involved = joinPresent([
    vehicles ? plural(vehicles, "vehicle", "vehicles") : null,
    persons ? plural(persons, "person", "people") + " on the report" : null,
    nm ? `${plural(nm, "pedestrian or cyclist", "pedestrians or cyclists")}` : null,
  ]);
  const conditions = joinPresent([
    c.collision_type,
    c.light,
    c.surface ? `${c.surface.toLowerCase()} road` : null,
    c.speed_limit_mph ? `${Math.round(c.speed_limit_mph)} mph limit` : null,
  ]);
  const flags = FLAG_LABELS.filter(([k]) => c[k] === true).map(([, label]) => label);
  const b = detail?.cost_breakdown;

  return (
    <aside className="place-card crash-card" aria-label="Crash details">
      <button type="button" className="place-card-close" onClick={onClose} aria-label="Close">
        ×
      </button>
      <div className="place-card-kicker crash-card-kicker">
        <span className="crash-dot" style={{ background: CRASH_HEX[c.crash_type] ?? "#999" }} />
        {TYPE_LABELS[c.crash_type] ?? "Crash"}
        {involvesNonmotorist(c) && <span className="crash-card-nm">Pedestrian or cyclist</span>}
      </div>
      <h2 className="place-card-title crash-card-title">{road ?? (area ? `Crash in ${area}` : "Crash")}</h2>
      <p className="crash-card-sub">{joinPresent([crashWhen(c), road ? area : null])}</p>

      <p className="place-card-line">
        <strong>{crashOutcome(c)}</strong>
      </p>
      {involved && <p className="place-card-line">{involved}</p>}
      {conditions && <p className="place-card-line crash-card-muted">{conditions}</p>}
      {flags.length > 0 && (
        <div className="crash-card-flags">
          {flags.map((f) => (
            <span key={f} className="crash-card-flag">
              {f}
            </span>
          ))}
        </div>
      )}

      <p className="place-card-line place-card-cost">
        <strong>{formatCompactCurrency(c.cost_total)}</strong> estimated crash cost
        {usdYear ? ` (${usdYear} dollars)` : ""}
      </p>

      {b && b.groups.length > 0 && (
        <details className="crash-card-costs">
          <summary>What makes up the cost</summary>
          <table>
            <tbody>
              {b.groups.map((g) => (
                <tr key={g.key}>
                  <td>{g.label}</td>
                  <td>{formatCurrency(g.usd)}</td>
                </tr>
              ))}
              <tr className="crash-card-subtotal">
                <td>Economic cost</td>
                <td>{formatCurrency(b.economic)}</td>
              </tr>
              <tr>
                <td>Quality of life</td>
                <td>{formatCurrency(b.quality_of_life)}</td>
              </tr>
              <tr className="crash-card-total">
                <td>Total</td>
                <td>{formatCurrency(b.total)}</td>
              </tr>
            </tbody>
          </table>
        </details>
      )}
      {failed && <p className="crash-card-muted">Cost breakdown couldn't be loaded.</p>}

      <p className="crash-card-foot">
        Costs are national averages for the injuries recorded (NHTSA), not this crash's actual bills.
        Report {c.report_number}.
      </p>

      {backTo && onBack && (
        <div className="place-card-actions">
          <button type="button" className="link-button" onClick={onBack}>
            ← Back to {backTo}
          </button>
        </div>
      )}
    </aside>
  );
}
