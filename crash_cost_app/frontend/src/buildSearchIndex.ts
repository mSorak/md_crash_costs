import type { GeoLevel, Level } from "./types";
import { formatGeoName } from "./format";
import { isNeighborhood, makeSelection } from "./geoSelection";

export interface SearchEntry {
  key: string;
  level: GeoLevel;
  geoid: string;
  name: string;
  /** Second line in results, e.g. the county a tract is in. */
  detail?: string;
  searchText: string;
}

type GeoByLevel = Partial<Record<Level, GeoJSON.FeatureCollection>>;

function featureName(props: { GEOID?: string; name?: string; NAMELSAD?: string }): string {
  return String(props?.name ?? props?.NAMELSAD ?? props?.GEOID ?? "");
}

/**
 * Index of searchable geographies. Counties and places are always included;
 * tracts only when `levels` asks for them (the map search), labelled with
 * their county so "Census Tract 7021" is findable and unambiguous.
 */
export function buildSearchIndex(
  geoByLevel: GeoByLevel,
  levels: Level[] = ["county", "place"],
): SearchEntry[] {
  const entries: SearchEntry[] = [];
  const countyNames = new Map<string, string>();
  for (const feat of geoByLevel.county?.features ?? []) {
    const props = feat.properties as { GEOID?: string; name?: string };
    if (props?.GEOID) countyNames.set(String(props.GEOID), formatGeoName(featureName(props)));
  }

  for (const level of levels) {
    const geo = geoByLevel[level];
    if (!geo) continue;
    for (const feat of geo.features) {
      const props = feat.properties as {
        GEOID?: string;
        name?: string;
        NAMELSAD?: string;
        COUNTYFP?: string;
        county_geoid?: string;
      };
      const geoid = props?.GEOID;
      if (!geoid) continue;
      const name = featureName(props);
      const sel = makeSelection(level, String(geoid), name);
      let detail: string | undefined;
      if (level === "tract") {
        const countyGeoid = String(geoid).slice(0, 5);
        detail = countyNames.get(countyGeoid);
      } else if (isNeighborhood(level, String(geoid))) {
        detail = countyNames.get(String(props.county_geoid ?? "24510")) ?? "Baltimore City";
      }
      entries.push({
        key: sel.key,
        level,
        geoid: sel.geoid,
        name: sel.name,
        detail,
        searchText: `${name} ${detail ?? ""}${isNeighborhood(level, String(geoid)) ? " neighborhood" : ""}`.toLowerCase(),
      });
    }
  }

  const levelOrder: Record<string, number> = { county: 0, place: 1, tract: 2 };
  entries.sort(
    (a, b) => levelOrder[a.level] - levelOrder[b.level] || a.name.localeCompare(b.name),
  );
  return entries;
}

/**
 * Match every word of the query. Names that start with the query rank first,
 * then counties, places and tracts in that order.
 */
export function searchGeographies(query: string, index: SearchEntry[], limit = 12): SearchEntry[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const words = q.split(/\s+/).filter(Boolean);
  const hits = index.filter((e) => words.every((w) => e.searchText.includes(w)));
  const starts = hits.filter((e) => e.name.toLowerCase().startsWith(q));
  const rest = hits.filter((e) => !e.name.toLowerCase().startsWith(q));
  return [...starts, ...rest].slice(0, limit);
}

export function searchLevelLabel(level: GeoLevel, geoid = ""): string {
  if (isNeighborhood(level, geoid)) return "Baltimore neighborhood";
  switch (level) {
    case "county":
      return "County";
    case "place":
      return "City or town";
    case "tract":
      return "Census tract";
    default:
      return "State";
  }
}

/** [west, south, east, north] of a GeoJSON feature. */
export function featureBounds(feature: GeoJSON.Feature): [number, number, number, number] | null {
  let w = Infinity;
  let s = Infinity;
  let e = -Infinity;
  let n = -Infinity;
  const visit = (coords: unknown): void => {
    if (!Array.isArray(coords)) return;
    if (typeof coords[0] === "number" && typeof coords[1] === "number") {
      const [x, y] = coords as [number, number];
      if (x < w) w = x;
      if (x > e) e = x;
      if (y < s) s = y;
      if (y > n) n = y;
      return;
    }
    for (const c of coords) visit(c);
  };
  const g = feature.geometry;
  if (!g) return null;
  if (g.type === "GeometryCollection") {
    for (const sub of g.geometries) visit((sub as { coordinates?: unknown }).coordinates);
  } else {
    visit((g as { coordinates?: unknown }).coordinates);
  }
  return Number.isFinite(w) ? [w, s, e, n] : null;
}

export function findFeature(
  geoByLevel: GeoByLevel,
  level: GeoLevel,
  geoid: string,
): GeoJSON.Feature | undefined {
  if (level === "state") return undefined;
  return geoByLevel[level]?.features.find(
    (f) => String((f.properties as { GEOID?: string })?.GEOID) === geoid,
  );
}
