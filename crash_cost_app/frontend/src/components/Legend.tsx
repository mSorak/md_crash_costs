import type { MetricDef } from "../types";
import type { Scale } from "../colorScale";
import { formatMetric } from "../format";
import { CRASH_HEX, DOT_EDGE_HEX, NONMOTORIST_RING_HEX } from "../crashStyle";

interface Props {
  metric: MetricDef | undefined;
  scale: Scale | null;
  showCrashLegend: boolean;
  /** Focus mode: the colour fill is off, so the legend is about crashes only. */
  focusName?: string | null;
  /** Focus mode below crash zoom: only fatal and injury crashes are drawn. */
  severeOnly?: boolean;
}

export function Legend({ metric, scale, showCrashLegend, focusName = null, severeOnly = false }: Props) {
  if (focusName) {
    return (
      <div className="panel legend-panel legend-panel--focus">
        <h2>Crashes in {focusName}</h2>
        <CrashKey showProperty={!severeOnly} />
        <p className="legend-note">
          Size shows the crash's estimated cost.
          {severeOnly && " Zoom in to add property-damage crashes."}
        </p>
      </div>
    );
  }
  return (
    <div className="panel legend-panel">
      <h2>{metric?.label ?? "Primary metric"}</h2>
      {scale ? (
        <>
          <div className="legend-ramp">
            {scale.colors.map((c, i) => (
              <div
                key={i}
                style={{ flex: 1, background: `rgb(${c[0]},${c[1]},${c[2]})` }}
              />
            ))}
          </div>
          <div className="legend-scale">
            <span>{formatMetric(scale.min, metric)}</span>
            <span>{formatMetric(scale.max, metric)}</span>
          </div>
        </>
      ) : (
        <div style={{ color: "var(--text-muted)" }}>No data to scale.</div>
      )}

      {metric?.description && !showCrashLegend && (
        <p className="legend-note">{metric.description}</p>
      )}

      {showCrashLegend && (
        <div className="legend-crashes">
          <CrashKey showProperty />
          <p className="legend-note">Size shows the crash's estimated cost.</p>
        </div>
      )}
    </div>
  );
}

/** Dot key shared by both legend states; same colours as the printed report. */
function CrashKey({ showProperty }: { showProperty: boolean }) {
  return (
    <div className="legend-dots">
      <span>
        <Dot fill={CRASH_HEX.fatal} /> Fatal
      </span>
      <span>
        <Dot fill={CRASH_HEX.injury} /> Injury
      </span>
      {showProperty && (
        <span>
          <Dot fill={CRASH_HEX.property_damage} /> Property damage
        </span>
      )}
      <span>
        <Dot fill="#ffffff" ring /> Pedestrian or cyclist
      </span>
    </div>
  );
}

function Dot({ fill, ring = false }: { fill: string; ring?: boolean }) {
  return (
    <svg width={12} height={12} viewBox="0 0 24 24" style={{ verticalAlign: "-1px", marginRight: 3 }}>
      <circle
        cx="12"
        cy="12"
        r={ring ? 8 : 9}
        fill={fill}
        stroke={ring ? NONMOTORIST_RING_HEX : DOT_EDGE_HEX}
        strokeWidth={ring ? 4 : 1.5}
      />
    </svg>
  );
}
