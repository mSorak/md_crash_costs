import { useEffect, useRef, useState } from "react";
import maplibregl from "maplibre-gl";

import { BASEMAPS } from "../config";
import { featureBounds } from "../buildSearchIndex";
import { CRASH_HEX, DOT_EDGE_HEX, NONMOTORIST_RING_HEX } from "../crashStyle";
import type { GeoLevel } from "../types";

/** [lon, lat, severity_code, involved a pedestrian or cyclist] */
export type ReportPoint = [number, number, number, boolean];

const MD_BOUNDS: [number, number, number, number] = [-79.49, 37.89, -75.05, 39.72];
const BLANK_STYLE: maplibregl.StyleSpecification = {
  version: 8,
  sources: {},
  layers: [{ id: "bg", type: "background", paint: { "background-color": "#f5f5f4" } }],
};

/**
 * Dot sizes for the report map, from how many crashes it shows. A neighborhood has tens of dots and
 * gets large, outlined ones; Maryland has tens of thousands and gets fine, translucent ones so dense
 * areas read as darker rather than as one blob. Fatal dots stay larger than injury dots at every size.
 */
function dotStyle(n: number) {
  if (n <= 300) return { fatal: 5.5, injury: 3.8, injuryOpacity: 0.95, stroke: 0.8, nmStroke: 1.8 };
  if (n <= 2000) return { fatal: 4, injury: 2.4, injuryOpacity: 0.85, stroke: 0.4, nmStroke: 1.2 };
  if (n <= 8000) return { fatal: 3, injury: 1.5, injuryOpacity: 0.7, stroke: 0, nmStroke: 0.8 };
  return { fatal: 2.4, injury: 0.9, injuryOpacity: 0.55, stroke: 0, nmStroke: 0.5 };
}

/** Basemap style, or a plain background if the tile host can't be reached in time. */
async function loadStyle(): Promise<maplibregl.StyleSpecification | string> {
  const url = BASEMAPS[0].url;
  try {
    const ctl = new AbortController();
    const t = setTimeout(() => ctl.abort(), 4000);
    const res = await fetch(url, { signal: ctl.signal });
    clearTimeout(t);
    if (!res.ok) throw new Error(String(res.status));
    return (await res.json()) as maplibregl.StyleSpecification;
  } catch {
    return BLANK_STYLE;
  }
}

/**
 * A static map for the printed report: the place's outline and its fatal and
 * injury crashes on the same basemap as the main map. Once drawn it is turned
 * into an image, because browsers don't reliably print WebGL canvases.
 */
export function ReportMap({
  geometry,
  points,
  level,
  onReady,
}: {
  geometry: GeoJSON.Geometry | null;
  points: ReportPoint[];
  level: GeoLevel;
  onReady: () => void;
}) {
  const ref = useRef<HTMLDivElement>(null);
  const [img, setImg] = useState<string | null>(null);

  useEffect(() => {
    let map: maplibregl.Map | null = null;
    let cancelled = false;
    let done = false;
    const finish = () => {
      if (done) return;
      done = true;
      onReady();
    };
    // Never block printing on the map.
    const fallback = setTimeout(finish, 12000);

    loadStyle().then((style) => {
      if (cancelled || !ref.current) return;
      const outline: GeoJSON.Feature | null = geometry ? { type: "Feature", properties: {}, geometry } : null;
      const bounds = (outline && featureBounds(outline)) ?? MD_BOUNDS;
      map = new maplibregl.Map({
        container: ref.current,
        style,
        bounds: bounds as [number, number, number, number],
        fitBoundsOptions: { padding: level === "state" ? 8 : 18 },
        interactive: false,
        attributionControl: false,
        preserveDrawingBuffer: true,
        fadeDuration: 0,
      } as maplibregl.MapOptions);
      map.on("error", () => {
        /* Missing tiles shouldn't stop the report. */
      });
      map.on("load", () => {
        if (!map) return;
        if (outline) {
          map.addSource("outline", { type: "geojson", data: outline });
          map.addLayer({ id: "outline-fill", type: "fill", source: "outline", paint: { "fill-color": "#c2410c", "fill-opacity": 0.06 } });
          map.addLayer({ id: "outline-line", type: "line", source: "outline", paint: { "line-color": "#7c2d12", "line-width": 2 } });
        }
        const fc: GeoJSON.FeatureCollection = {
          type: "FeatureCollection",
          features: points.map(([lon, lat, s, nm]) => ({
            type: "Feature",
            properties: { s, nm: nm ? 1 : 0 },
            geometry: { type: "Point", coordinates: [lon, lat] },
          })),
        };
        map.addSource("pts", { type: "geojson", data: fc });
        const st = dotStyle(points.length);
        map.addLayer({
          id: "pts",
          type: "circle",
          source: "pts",
          // Fatal crashes drawn last, on top.
          layout: { "circle-sort-key": ["-", 3, ["get", "s"]] },
          paint: {
            "circle-radius": ["case", ["==", ["get", "s"], 1], st.fatal, st.injury],
            "circle-color": ["case", ["==", ["get", "s"], 1], CRASH_HEX.fatal, CRASH_HEX.injury],
            "circle-opacity": ["case", ["==", ["get", "s"], 1], 0.95, st.injuryOpacity],
            "circle-stroke-color": ["case", ["==", ["get", "nm"], 1], NONMOTORIST_RING_HEX, DOT_EDGE_HEX],
            "circle-stroke-width": ["case", ["==", ["get", "nm"], 1], st.nmStroke, st.stroke],
            "circle-stroke-opacity": ["case", ["==", ["get", "nm"], 1], 1, 0.8],
          },
        });
        map.once("idle", () => {
          if (cancelled || !map) return;
          try {
            setImg(map.getCanvas().toDataURL("image/png"));
          } catch {
            /* Tainted canvas: keep the live map. */
          }
          clearTimeout(fallback);
          finish();
        });
      });
    });

    return () => {
      cancelled = true;
      clearTimeout(fallback);
      map?.remove();
    };
  }, [geometry, points, level]); // eslint-disable-line react-hooks/exhaustive-deps

  return (
    <div className="report-map">
      <div ref={ref} className="report-map-live" style={{ visibility: img ? "hidden" : "visible" }} />
      {img && <img className="report-map-img" src={img} alt="Map of fatal and injury crashes" />}
      <div className="report-map-attrib">© OpenStreetMap contributors · OpenFreeMap</div>
    </div>
  );
}
