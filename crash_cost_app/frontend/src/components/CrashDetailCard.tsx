import type { CrashPoint, MetricDef } from "../types";
import { formatCurrency, formatMetric, formatNumber } from "../format";

interface Props {
  crash: CrashPoint;
  metric: MetricDef | undefined;
  onClose: () => void;
}

const TYPE_LABELS: Record<string, string> = {
  fatal: "Fatal",
  injury: "Injury",
  property_damage: "Property damage",
};

const dateFmt = new Intl.DateTimeFormat("en-US", {
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  timeZone: "UTC",
});

function hourLabel(h: number): string {
  if (h === 0) return "midnight";
  if (h === 12) return "noon";
  return h < 12 ? `${h} AM` : `${h - 12} PM`;
}

/** "Sat, Mar 14, 2026, 11 PM" */
function crashDateTimeLabel(p: CrashPoint): string {
  const raw = p.crash_date ? String(p.crash_date).trim() : "";
  const iso = raw ? raw.slice(0, 10) : "";
  const datePart = /^\d{4}-\d{2}-\d{2}$/.test(iso)
    ? dateFmt.format(new Date(`${iso}T00:00:00Z`))
    : `${p.crash_year}-${String(p.crash_month).padStart(2, "0")}`;
  if (p.crash_hour != null && p.crash_hour >= 0) return `${datePart}, ${hourLabel(p.crash_hour)}`;
  return datePart;
}

const FLAG_LABELS: Array<[keyof CrashPoint, string]> = [
  ["impaired", "Impaired driving"],
  ["speeding_related", "Speeding-related"],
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

function crashMetricValue(p: CrashPoint, metric: MetricDef | undefined): number | null {
  if (!metric || metric.denominator) return null;
  switch (metric.id) {
    case "comprehensive_cost_total":
      return p.cost_total;
    case "crashes_total":
      return 1;
    case "fatalities_total":
      return p.n_fatalities_person;
    case "injuries_total":
      return p.n_injuries_person;
    case "medical_cost_total":
      return p.cost_medical;
    case "congestion_cost_total":
      return p.cost_congestion;
    case "property_damage_cost_total":
      return p.cost_propdamage;
    case "total_economic_cost_total":
      return p.cost_total_economic;
    case "qalys_cost_total":
      return p.cost_qalys;
    default:
      return null;
  }
}

export function CrashDetailCard({ crash, metric, onClose }: Props) {
  const occ = crash.n_occupant_records ?? 0;
  const nm = crash.n_nonmotorist_records ?? 0;
  const veh = crash.n_vehicle_records ?? 0;
  const involved = occ + nm;
  const congProp =
    crash.cost_congestion != null || crash.cost_propdamage != null
      ? (crash.cost_congestion ?? 0) + (crash.cost_propdamage ?? 0)
      : null;

  const where = joinPresent([
    crash.road_name && crash.cross_street
      ? `${crash.road_name} at ${crash.cross_street}`
      : crash.road_name,
    joinPresent([crash.place_name, crash.county_name], ", "),
  ]);
  const conditions = joinPresent([
    crash.collision_type,
    crash.light,
    crash.surface ? `${crash.surface} road` : null,
    crash.speed_limit_mph ? `${Math.round(crash.speed_limit_mph)} mph limit` : null,
  ]);
  const flags = FLAG_LABELS.filter(([k]) => crash[k] === true).map(([, label]) => label);

  return (
    <aside className="crash-detail-card" aria-label="Crash detail">
      <div className="crash-detail-header">
        <h2>Crash {crash.report_number}</h2>
        <button type="button" className="crash-detail-close" onClick={onClose} aria-label="Close">
          ×
        </button>
      </div>
      <dl className="crash-detail-grid">
        <div>
          <dt>Date & time</dt>
          <dd>{crashDateTimeLabel(crash)}</dd>
        </div>
        <div>
          <dt>Type</dt>
          <dd>{TYPE_LABELS[crash.crash_type] ?? crash.crash_type}</dd>
        </div>
        {where && (
          <div className="crash-detail-wide">
            <dt>Where</dt>
            <dd>{where}</dd>
          </div>
        )}
        {conditions && (
          <div className="crash-detail-wide">
            <dt>Conditions</dt>
            <dd>{conditions}</dd>
          </div>
        )}
        {flags.length > 0 && (
          <div className="crash-detail-wide">
            <dt>Recorded factors</dt>
            <dd>{flags.join(" · ")}</dd>
          </div>
        )}
        <div className="crash-detail-wide">
          <dt>Involvement</dt>
          <dd>
            {involved} people directly affected ({occ} occupants, {nm} pedestrians/cyclists),{" "}
            {veh} vehicles
          </dd>
        </div>
        <div>
          <dt>Fatalities | Injuries</dt>
          <dd>
            {formatNumber(crash.n_fatalities_person)} | {formatNumber(crash.n_injuries_person)}
          </dd>
        </div>
        {metric && !metric.denominator && (
          <div>
            <dt>{metric.label}</dt>
            <dd>{formatMetric(crashMetricValue(crash, metric), metric)}</dd>
          </div>
        )}
        <div>
          <dt>Medical cost</dt>
          <dd>{formatCurrency(crash.cost_medical)}</dd>
        </div>
        <div>
          <dt>Congestion + property</dt>
          <dd>{congProp === null ? "—" : formatCurrency(congProp)}</dd>
        </div>
        <div>
          <dt>Total economic</dt>
          <dd>{formatCurrency(crash.cost_total_economic)}</dd>
        </div>
        <div>
          <dt>QALYs cost</dt>
          <dd>{formatCurrency(crash.cost_qalys)}</dd>
        </div>
        <div>
          <dt>Comprehensive</dt>
          <dd>{formatCurrency(crash.cost_total)}</dd>
        </div>
        <div>
          <dt>Tract</dt>
          <dd>{crash.tract_name ?? crash.GEOID_tract ?? "—"}</dd>
        </div>
      </dl>
    </aside>
  );
}
