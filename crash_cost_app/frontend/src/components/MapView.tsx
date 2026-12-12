import { useEffect, useMemo, useRef, useState } from "react";
import maplibregl from "maplibre-gl";
import { GeoJsonLayer, ScatterplotLayer, SolidPolygonLayer } from "@deck.gl/layers";
import { MapboxOverlay } from "@deck.gl/mapbox";
import type { Layer, PickingInfo } from "@deck.gl/core";

import type { CrashPoint, Level, MetricDef, SummaryFeature } from "../types";
import { isNeighborhood, selectionKey } from "../geoSelection";
import { focusMaskPolygons, type Polygon } from "../focusMask";
import { CRASH_COST_FULL_SIZE, MARYLAND_INITIAL_VIEW, ZOOM, levelForZoom } from "../config";
import { CRASH_HEX, CRASH_RGB, NONMOTORIST_RING_RGB, crashRank } from "../crashStyle";
import { crashOutcome, crashRoad, crashWhen, involvesNonmotorist } from "../crashText";
import { buildQuantileScale, colorFor, type Scale } from "../colorScale";
import { formatCompactCurrency, formatGeoName, formatMetric } from "../format";
import { computeMetricValue } from "../metrics";
import { normalizeGeoid } from "../summaryCache";

type GeoByLevel = Partial<Record<Level, GeoJSON.FeatureCollection>>;
type SummaryByLevel = Partial<Record<Level, Map<string, SummaryFeature>>>;

export interface GeoClickPayload {
  level: Level;
  geoid: string;
  name: string;
}

/**
 * Focus mode: one place, shown the way the printed report shows it. The map flies
 * close, everything outside the place is veiled, the colour fill goes away and
 * its fatal and injury crashes are drawn at any zoom. `nonce` re-triggers the
 * flight for the same place.
 */
export interface MapFocus {
  key: string;
  level: Level;
  geoid: string;
  feature: GeoJSON.Feature;
  bounds: [number, number, number, number];
  nonce: number;
}

/** Zoom range where each level is coloured; leaving focus mode lands inside it. */
const LEVEL_MIN_ZOOM: Record<Level, number> = {
  county: 6.5,
  place: ZOOM.placeMin + 0.2,
  tract: ZOOM.tractMin + 0.2,
};
const LEVEL_MAX_ZOOM: Record<Level, number> = {
  county: ZOOM.countyMax - 0.2,
  place: ZOOM.placeMax - 0.2,
  tract: 15,
};

/** Closest the map flies in on a small place; the user can still zoom further. */
const FOCUS_MAX_ZOOM = 15.5;
/** Veil over everything outside the focused place, and the place's outline (as on the report). */
const FOCUS_VEIL: [number, number, number, number] = [250, 250, 249, 185];
const FOCUS_OUTLINE: [number, number, number, number] = [124, 45, 18, 255];

interface Props {
  basemapStyleUrl: string;
  geoByLevel: GeoByLevel;
  summaryByLevel: SummaryByLevel;
  crashes: CrashPoint[];
  metricDef: MetricDef | undefined;
  selectedKeys: Set<string>;
  selectionColors: Map<string, [number, number, number]>;
  onViewStateChange: (state: { zoom: number; bbox: [number, number, number, number] }) => void;
  onScaleChange: (scale: Scale | null) => void;
  onGeoClick: (payload: GeoClickPayload) => void;
  onCrashClick: (crash: CrashPoint) => void;
  focus?: MapFocus | null;
  /** Place whose summary card is open: outlined on the colour map. */
  highlightKey?: string | null;
}

export function MapView({
  basemapStyleUrl,
  geoByLevel,
  summaryByLevel,
  crashes,
  metricDef,
  selectedKeys,
  selectionColors,
  onViewStateChange,
  onScaleChange,
  onGeoClick,
  onCrashClick,
  focus = null,
  highlightKey = null,
}: Props) {
  const containerRef = useRef<HTMLDivElement>(null);
  const mapRef = useRef<maplibregl.Map | null>(null);
  const overlayRef = useRef<MapboxOverlay | null>(null);
  const popupRef = useRef<maplibregl.Popup | null>(null);
  const [zoom, setZoom] = useState(MARYLAND_INITIAL_VIEW.zoom);

  useEffect(() => {
    if (!containerRef.current) return;
    const map = new maplibregl.Map({
      container: containerRef.current,
      style: basemapStyleUrl,
      center: [MARYLAND_INITIAL_VIEW.longitude, MARYLAND_INITIAL_VIEW.latitude],
      zoom: MARYLAND_INITIAL_VIEW.zoom,
      minZoom: 5,
      maxZoom: 18,
      attributionControl: { compact: true },
      // One finger / plain scroll moves the page; two fingers / Ctrl+scroll
      // move the map. Stops the map from trapping page scrolling.
      cooperativeGestures: true,
    });
    map.addControl(new maplibregl.NavigationControl({ showCompass: false }), "top-right");

    const overlay = new MapboxOverlay({ interleaved: false, layers: [] });
    map.addControl(overlay);

    const popup = new maplibregl.Popup({
      closeButton: false,
      closeOnClick: false,
      maxWidth: "320px",
    });

    mapRef.current = map;
    overlayRef.current = overlay;
    if (new URLSearchParams(window.location.search).get("debug") === "1") {
      (window as unknown as { __map?: maplibregl.Map }).__map = map;
    }
    popupRef.current = popup;

    const report = () => {
      const b = map.getBounds();
      onViewStateChange({
        zoom: map.getZoom(),
        bbox: [b.getWest(), b.getSouth(), b.getEast(), b.getNorth()],
      });
      setZoom(map.getZoom());
    };
    map.on("load", report);
    map.on("moveend", report);

    return () => {
      popup.remove();
      map.remove();
      mapRef.current = null;
      overlayRef.current = null;
      popupRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;
    map.setStyle(basemapStyleUrl);
  }, [basemapStyleUrl]);

  // Fly in to the focused place, leaving room for the summary card beside (or, on
  // phones, below) it.
  useEffect(() => {
    const map = mapRef.current;
    if (!map || !focus) return;
    const [w, s, e, n] = focus.bounds;
    const box: [[number, number], [number, number]] = [
      [w, s],
      [e, n],
    ];
    // The map grows on phones in focus mode (CSS); catch up before measuring.
    map.resize();
    const el = map.getContainer();
    const wide = el.clientWidth >= 720;
    const padding = wide
      ? { top: 70, bottom: 40, left: 390, right: 70 }
      : {
          top: 64,
          // On phones the card sits at the bottom of the map: keep the place above it.
          bottom: Math.min(
            ((el.parentElement?.querySelector(".place-card") as HTMLElement | null)?.offsetHeight ?? 200) + 20,
            el.clientHeight - 200,
          ),
          left: 24,
          right: 24,
        };
    const cam =
      map.cameraForBounds(box, { padding, maxZoom: FOCUS_MAX_ZOOM }) ??
      map.cameraForBounds(box, { padding: 20, maxZoom: FOCUS_MAX_ZOOM });
    if (!cam) return;
    map.flyTo({ ...cam, duration: 1400, essential: true });
  }, [focus?.nonce]); // eslint-disable-line react-hooks/exhaustive-deps

  // Leaving focus mode pulls back to the zoom where the place's level is
  // coloured, so the place is seen among its neighbours again.
  const lastFocus = useRef<MapFocus | null>(null);
  useEffect(() => {
    const map = mapRef.current;
    const prev = lastFocus.current;
    lastFocus.current = focus;
    if (!map || focus || !prev) return;
    const [w, s, e, n] = prev.bounds;
    const cam = map.cameraForBounds(
      [
        [w, s],
        [e, n],
      ],
      { padding: 60 },
    );
    if (!cam) return;
    const z = Math.min(
      LEVEL_MAX_ZOOM[prev.level],
      Math.max(LEVEL_MIN_ZOOM[prev.level], cam.zoom ?? LEVEL_MIN_ZOOM[prev.level]),
    );
    map.flyTo({ center: cam.center, zoom: Math.min(z, map.getZoom()), duration: 900, essential: true });
  }, [focus]);

  const activeLevel: Level = levelForZoom(zoom);
  const activeSummary = summaryByLevel[activeLevel];

  const scale: Scale | null = useMemo(() => {
    if (!activeSummary || !metricDef) return null;
    const values: number[] = [];
    activeSummary.forEach((row) => {
      const v = computeMetricValue(metricDef, row);
      if (v !== null && v !== undefined && !Number.isNaN(v)) values.push(v);
    });
    return buildQuantileScale(values);
  }, [activeSummary, metricDef]);

  useEffect(() => {
    onScaleChange(scale);
  }, [scale, onScaleChange]);

  // Fatal crashes drawn last, on top.
  const crashesByRank = useMemo(() => {
    return [...crashes].sort((a, b) => crashRank(a.crash_type) - crashRank(b.crash_type));
  }, [crashes]);

  const layers = useMemo(() => {
    const result: Layer[] = [];
    const showingCrashes = zoom >= ZOOM.crashesMin && crashes.length > 0;

    const zoomVisibility: Record<Level, [number, number]> = {
      county: [ZOOM.countyMin, ZOOM.countyMax],
      place: [ZOOM.placeMin, ZOOM.placeMax],
      tract: [ZOOM.tractMin, 22],
    };

    if (focus) {
      result.push(...focusGeoLayers(focus));
    } else (["county", "place", "tract"] as Level[]).forEach((level) => {
      const geo = geoByLevel[level];
      const summary = summaryByLevel[level];
      if (!geo) return;
      const [minZ, maxZ] = zoomVisibility[level];
      if (zoom < minZ || zoom > maxZ) return;

      const levelScale = level === activeLevel ? scale : null;

      result.push(
        new GeoJsonLayer({
          id: `geo-${level}`,
          data: geo,
          pickable: true,
          autoHighlight: true,
          highlightColor: [255, 255, 255, 80],
          stroked: true,
          filled: true,
          getFillColor: (feature) => {
            const geoid = normalizeGeoid(
              (feature.properties as { GEOID?: string })?.GEOID,
            );
            const row = geoid ? summary?.get(geoid) : undefined;
            const value =
              row && metricDef ? computeMetricValue(metricDef, row) : (row?.value ?? null);
            // Paler once crashes show, so the dots carry the picture.
            return colorFor(value, levelScale, showingCrashes ? 70 : 180);
          },
          getLineColor: (feature) => {
            const geoid = normalizeGeoid(
              (feature.properties as { GEOID?: string })?.GEOID,
            );
            const key = geoid ? selectionKey(level, geoid) : "";
            if (key && key === highlightKey) return [28, 25, 23, 255];
            if (key && selectedKeys.has(key)) {
              const c = selectionColors.get(key);
              if (c) return [c[0], c[1], c[2], 255];
            }
            return level === "tract" ? [80, 80, 80, 90] : [50, 50, 50, 200];
          },
          getLineWidth: (feature) => {
            const geoid = normalizeGeoid(
              (feature.properties as { GEOID?: string })?.GEOID,
            );
            const key = geoid ? selectionKey(level, geoid) : "";
            if (key && key === highlightKey) return 3.5;
            if (key && selectedKeys.has(key)) return 3;
            return level === "county" ? 1.5 : 0.5;
          },
          lineWidthUnits: "pixels",
          updateTriggers: {
            getFillColor: [summary, levelScale, metricDef?.id, showingCrashes],
            getLineColor: [selectedKeys, selectionColors, highlightKey],
            getLineWidth: [selectedKeys, highlightKey],
          },
          onHover: (info) => handleHover(info, level),
          onClick: (info) => handleGeoClick(info, level),
        }),
      );
    });

    if ((focus || zoom >= ZOOM.crashesMin) && crashes.length > 0) {
      // Dot area follows crash cost on a fixed scale (a death is about $13M), so a crash keeps its
      // size as you pan. Dots grow as you zoom in, from small at the first crash zoom to full size.
      const zoomFactor = Math.min(1.3, Math.max(0.6, 0.6 + (zoom - ZOOM.crashesMin) * 0.25));
      // Focused and zoomed out, a big county can draw thousands of dots: shrink
      // them with the count (as the report map does) so dense streets read darker
      // rather than as one blob.
      const n = crashes.length;
      const dense = focus !== null && zoom < ZOOM.crashesMin;
      const density = dense ? (n <= 300 ? 1 : n <= 1500 ? 0.8 : n <= 5000 ? 0.6 : 0.45) : 1;
      const injuryAlpha = dense && n > 1500 ? 170 : 235;
      result.push(
        new ScatterplotLayer<CrashPoint>({
          id: "crashes",
          data: crashesByRank,
          pickable: true,
          stroked: true,
          filled: true,
          radiusUnits: "pixels",
          lineWidthUnits: "pixels",
          // Thin white edge; a dark blue ring when a pedestrian or cyclist was involved.
          getLineWidth: (d) =>
            involvesNonmotorist(d) ? (dense && n > 1500 ? 1.2 : zoom < 13 ? 1.6 : 2.2) : dense && n > 1500 ? 0 : zoom < 13 ? 0.6 : 1,
          getLineColor: (d) =>
            involvesNonmotorist(d)
              ? [NONMOTORIST_RING_RGB[0], NONMOTORIST_RING_RGB[1], NONMOTORIST_RING_RGB[2], 255]
              : [255, 255, 255, 220],
          getPosition: (d) => [d.lon, d.lat],
          getRadius: (d) => {
            const c = Math.min(d.cost_total ?? 0, CRASH_COST_FULL_SIZE);
            // Deaths stay easy to spot however many injuries surround them.
            const f = d.crash_type === "fatal" ? Math.max(density, 0.8) : density;
            return zoomFactor * f * (3 + 11 * Math.sqrt(c / CRASH_COST_FULL_SIZE));
          },
          getFillColor: (d) => {
            const rgb = CRASH_RGB[d.crash_type] ?? [110, 110, 110];
            if (d.crash_type === "fatal") return [rgb[0], rgb[1], rgb[2], 245];
            return [rgb[0], rgb[1], rgb[2], d.crash_type === "property_damage" ? 200 : injuryAlpha];
          },
          updateTriggers: {
            getRadius: [zoomFactor, density],
            getFillColor: [injuryAlpha],
            getLineWidth: [dense, n > 1500, zoom < 13],
          },
          onHover: (info) => handleHoverCrash(info),
          onClick: (info) => {
            if (info.object) onCrashClick(info.object as CrashPoint);
          },
        }),
      );
    }

    if (focus) {
      const mask = focusMaskPolygons(focus.feature);
      result.push(
        new SolidPolygonLayer<Polygon>({
          id: "focus-veil",
          data: mask,
          getPolygon: (d) => d,
          getFillColor: FOCUS_VEIL,
          pickable: false,
        }),
        new GeoJsonLayer({
          id: "focus-outline-halo",
          data: focus.feature,
          stroked: true,
          filled: false,
          getLineColor: [255, 255, 255, 230],
          getLineWidth: 6,
          lineWidthUnits: "pixels",
          lineJointRounded: true,
          pickable: false,
        }),
        new GeoJsonLayer({
          id: "focus-outline",
          data: focus.feature,
          stroked: true,
          filled: false,
          getLineColor: FOCUS_OUTLINE,
          getLineWidth: 2.5,
          lineWidthUnits: "pixels",
          lineJointRounded: true,
          pickable: false,
        }),
      );
    }

    return result;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    geoByLevel,
    summaryByLevel,
    crashesByRank,
    zoom,
    scale,
    activeLevel,
    selectedKeys,
    selectionColors,
    metricDef,
    focus,
    highlightKey,
  ]);

  /**
   * In focus mode the colour fill goes away. Only places like the focused one are
   * drawn (counties, towns, neighborhoods or tracts), as faint outlines under the
   * veil, so a click on a neighbour moves the focus there.
   */
  function focusGeoLayers(f: MapFocus): GeoJsonLayer[] {
    const geo = geoByLevel[f.level];
    if (!geo) return [];
    const nsa = isNeighborhood(f.level, f.geoid);
    const peers: GeoJSON.FeatureCollection =
      f.level === "place"
        ? {
            type: "FeatureCollection",
            features: geo.features.filter(
              (ft) =>
                isNeighborhood("place", String((ft.properties as { GEOID?: string })?.GEOID ?? "")) === nsa,
            ),
          }
        : geo;
    return [
      new GeoJsonLayer({
        id: `focus-peers-${f.level}-${nsa ? "nsa" : "all"}`,
        data: peers,
        pickable: true,
        stroked: true,
        filled: true,
        // Invisible, but still catches hover and clicks.
        getFillColor: [255, 255, 255, 1],
        getLineColor: (feature) => {
          const geoid = normalizeGeoid((feature.properties as { GEOID?: string })?.GEOID);
          const key = geoid ? selectionKey(f.level, geoid) : "";
          const c = key ? selectionColors.get(key) : undefined;
          if (c && key !== f.key) return [c[0], c[1], c[2], 255];
          return [87, 83, 78, 150];
        },
        getLineWidth: (feature) => {
          const geoid = normalizeGeoid((feature.properties as { GEOID?: string })?.GEOID);
          const key = geoid ? selectionKey(f.level, geoid) : "";
          return key && key !== f.key && selectedKeys.has(key) ? 2.5 : 1;
        },
        lineWidthUnits: "pixels",
        updateTriggers: {
          getLineColor: [selectionColors, f.key],
          getLineWidth: [selectedKeys, f.key],
        },
        onHover: (info) => {
          const geoid = info.object
            ? normalizeGeoid(((info.object as GeoJSON.Feature).properties as { GEOID?: string })?.GEOID)
            : null;
          // The card already describes the focused place; don't cover its crashes.
          if (geoid && selectionKey(f.level, geoid) === f.key) {
            popupRef.current?.remove();
            return;
          }
          handleHover(info, f.level);
        },
        onClick: (info) => handleGeoClick(info, f.level),
      }),
    ];
  }

  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay) return;
    overlay.setProps({ layers });
  }, [layers]);

  function handleGeoClick(info: PickingInfo, level: Level) {
    if (!info.object) return;
    const props = (info.object as GeoJSON.Feature).properties as {
      GEOID?: string;
      name?: string;
    };
    const geoid = props?.GEOID;
    if (!geoid) return;
    onGeoClick({
      level,
      geoid: String(geoid),
      name: formatGeoName(props?.name ?? String(geoid)),
    });
  }

  function handleHover(info: PickingInfo, level: Level) {
    const popup = popupRef.current;
    const map = mapRef.current;
    if (!popup || !map) return;
    if (!info.object || !info.coordinate) {
      popup.remove();
      return;
    }
    const props = (info.object as GeoJSON.Feature).properties as {
      GEOID?: string;
      name?: string;
    };
    const geoid = normalizeGeoid(props?.GEOID);
    const summary = geoid ? summaryByLevel[level]?.get(geoid) : undefined;
    const html = renderGeoPopup({
      level,
      name: formatGeoName(props?.name ?? geoid ?? "Unknown"),
      summary,
      metric: metricDef,
    });
    popup.setLngLat([info.coordinate[0], info.coordinate[1]]).setHTML(html).addTo(map);
  }

  function handleHoverCrash(info: PickingInfo) {
    const popup = popupRef.current;
    const map = mapRef.current;
    if (!popup || !map) return;
    if (!info.object) {
      popup.remove();
      return;
    }
    const p = info.object as CrashPoint;
    popup.setLngLat([p.lon, p.lat]).setHTML(renderCrashPopup(p)).addTo(map);
  }

  return <div ref={containerRef} className="map-container" />;
}

const GEO_LEVEL_LABELS: Record<Level, string> = {
  county: "County",
  place: "Census designated place",
  tract: "Census tract",
};

function renderGeoPopup({
  level,
  name,
  summary,
  metric,
}: {
  level: Level;
  name: string;
  summary: SummaryFeature | undefined;
  metric: MetricDef | undefined;
}): string {
  const metricLabel = metric?.label ?? "Primary metric";
  const metricValue = formatMetric(
    summary && metric ? computeMetricValue(metric, summary) : (summary?.value ?? null),
    metric,
  );

  return `
    <h3>${escapeHtml(name)}</h3>
    <div class="popup-level">${GEO_LEVEL_LABELS[level]}</div>
    <div class="popup-metric">
      <div class="popup-metric-label">${escapeHtml(metricLabel)}</div>
      <div class="popup-metric-value">${metricValue}</div>
    </div>
    ${popupMoreHint(name)}
  `;
}

/** Hover card for one crash: what happened, when, where and what it cost. Same for every metric. */
function renderCrashPopup(p: CrashPoint): string {
  const label = p.crash_type === "property_damage" ? "Property-damage crash" : `${p.crash_type === "fatal" ? "Fatal" : "Injury"} crash`;
  const road = crashRoad(p);
  const outcome = crashOutcome(p);
  const nm = involvesNonmotorist(p) ? " · pedestrian or cyclist" : "";
  return `
    <div class="crash-pop-kicker"><span class="crash-dot" style="background:${CRASH_HEX[p.crash_type] ?? "#999"}"></span>${escapeHtml(label)}</div>
    <div class="crash-pop-when">${escapeHtml(crashWhen(p))}</div>
    ${road ? `<div class="crash-pop-where">${escapeHtml(road)}</div>` : ""}
    <div class="crash-pop-outcome">${escapeHtml(outcome + nm)}</div>
    <div class="crash-pop-cost"><strong>${formatCompactCurrency(p.cost_total)}</strong> estimated cost</div>
    <div class="popup-more-hint">Click for details</div>
  `;
}

function popupMoreHint(locationName: string): string {
  return `<div class="popup-more-hint">Click for a summary of ${escapeHtml(locationName)} and to add it to the comparison</div>`;
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => {
    switch (c) {
      case "&":
        return "&amp;";
      case "<":
        return "&lt;";
      case ">":
        return "&gt;";
      case '"':
        return "&quot;";
      default:
        return "&#39;";
    }
  });
}
