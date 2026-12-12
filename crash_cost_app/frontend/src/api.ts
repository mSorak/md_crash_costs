import type { FilterArgs } from "./filterArgs";
import type {
  CrashDetail,
  CrashesResponse,
  GeoLevel,
  Level,
  Metadata,
  SummaryResponse,
} from "./types";

export type { FilterArgs };

const API_BASE = ""; // Vite dev server proxies /api → FastAPI.

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const parts: string[] = [];
  for (const [k, v] of Object.entries(params)) {
    if (v === undefined || v === "" || v === null || v === false) continue;
    parts.push(`${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`);
  }
  return parts.length ? "?" + parts.join("&") : "";
}

async function getJSON<T>(path: string): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`);
  if (!res.ok) {
    throw new Error(`GET ${path} failed: ${res.status} ${res.statusText}`);
  }
  return (await res.json()) as T;
}

export async function fetchMetadata(): Promise<Metadata> {
  return getJSON<Metadata>("/api/metadata");
}

export async function fetchGeo(level: Level): Promise<GeoJSON.FeatureCollection> {
  return getJSON<GeoJSON.FeatureCollection>(`/api/geo/${level}`);
}

export async function fetchSummary(
  level: GeoLevel,
  metric: string,
  filters: FilterArgs,
): Promise<SummaryResponse> {
  const path =
    level === "state"
      ? `/api/summary/state${qs({
          metric,
          date_from: filters.dateFrom,
          date_to: filters.dateTo,
          crash_types: filters.crashTypes?.join(","),
          nonmotorist: filters.nonmotoristInvolved ? true : undefined,
          factors: filters.factors?.join(","),
        })}`
      : `/api/summary/${level}${qs({
          metric,
          date_from: filters.dateFrom,
          date_to: filters.dateTo,
          crash_types: filters.crashTypes?.join(","),
          nonmotorist: filters.nonmotoristInvolved ? true : undefined,
          factors: filters.factors?.join(","),
        })}`;
  return getJSON<SummaryResponse>(path);
}

export async function fetchCrashes(
  bbox: { west: number; south: number; east: number; north: number },
  filters: FilterArgs,
  limit = 50000,
): Promise<CrashesResponse> {
  const path = `/api/crashes${qs({
    west: bbox.west,
    south: bbox.south,
    east: bbox.east,
    north: bbox.north,
    date_from: filters.dateFrom,
    date_to: filters.dateTo,
    crash_types: filters.crashTypes?.join(","),
    nonmotorist: filters.nonmotoristInvolved ? true : undefined,
    factors: filters.factors?.join(","),
    limit,
  })}`;
  return getJSON<CrashesResponse>(path);
}

export type TrendKind = "month" | "hour_weekday" | "factor" | "factor_month";

export interface TimeseriesResponse<R> {
  by: TrendKind;
  level: GeoLevel;
  geoid: string | null;
  population: number | null;
  window_years: number | null;
  rows: R;
}

export async function fetchTimeseries<R>(
  by: TrendKind,
  geo: { level: GeoLevel; geoid: string },
  filters: FilterArgs,
): Promise<TimeseriesResponse<R>> {
  const path = `/api/timeseries${qs({
    by,
    level: geo.level,
    geoid: geo.level === "state" ? undefined : geo.geoid,
    date_from: filters.dateFrom,
    date_to: filters.dateTo,
    crash_types: filters.crashTypes?.join(","),
    nonmotorist: filters.nonmotoristInvolved ? true : undefined,
    factors: filters.factors?.join(","),
  })}`;
  return getJSON<TimeseriesResponse<R>>(path);
}

/** One crash with its cost breakdown, for the detail card. */
export async function fetchCrash(reportNumber: string): Promise<CrashDetail> {
  return getJSON<CrashDetail>(`/api/crash/${encodeURIComponent(reportNumber)}`);
}
