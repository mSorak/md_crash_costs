import type { CrashType, Filters, SelectedGeo } from "./types";
import { MARYLAND_BASELINE, parseSelectionKey } from "./geoSelection";

const GEO_PARAM = "geos";

export function encodeGeosInUrl(selections: SelectedGeo[]): string {
  if (selections.length === 0) return "";
  return selections.map((s) => s.key).join("|");
}

export function decodeGeosFromUrl(
  raw: string | null,
  nameResolver: (level: string, geoid: string) => string | null,
): SelectedGeo[] {
  if (!raw?.trim()) return [MARYLAND_BASELINE];
  const parts = raw.split("|").filter(Boolean);
  const out: SelectedGeo[] = [];
  for (const part of parts) {
    const parsed = parseSelectionKey(part);
    if (!parsed) continue;
    const name = nameResolver(parsed.level, parsed.geoid) ?? parsed.geoid;
    out.push({
      key: part,
      level: parsed.level,
      geoid: parsed.geoid,
      name,
    });
  }
  return out.length > 0 ? out : [MARYLAND_BASELINE];
}

export function readFiltersFromUrl(search: URLSearchParams): Partial<Filters> {
  const partial: Partial<Filters> = {};
  const metric = search.get("metric");
  if (metric) partial.metric = metric;
  const period = search.get("t");
  const from = search.get("from");
  const to = search.get("to");
  if (period) partial.period = period;
  // Links from before presets carried only dates: treat them as custom.
  else if (from || to) partial.period = "custom";
  if (from) partial.dateFrom = from;
  if (to) partial.dateTo = to;
  const types = search.get("types");
  if (types) partial.crashTypes = types.split(",").filter(Boolean) as CrashType[];
  if (search.get("nm") === "1") partial.nonmotoristInvolved = true;
  const factors = search.get("f");
  if (factors) partial.factors = factors.split(",").filter(Boolean);
  return partial;
}

export function writeUrlState(
  selections: SelectedGeo[],
  filters: Filters,
  focusKey: string | null = null,
): void {
  const params = new URLSearchParams(window.location.search);
  if (focusKey) params.set("focus", focusKey);
  else params.delete("focus");
  const geos = encodeGeosInUrl(selections);
  if (geos) params.set(GEO_PARAM, geos);
  else params.delete(GEO_PARAM);
  params.set("metric", filters.metric);
  params.set("t", filters.period);
  const custom = filters.period === "custom";
  if (custom && filters.dateFrom) params.set("from", filters.dateFrom);
  else params.delete("from");
  if (custom && filters.dateTo) params.set("to", filters.dateTo);
  else params.delete("to");
  if (filters.crashTypes.length) params.set("types", filters.crashTypes.join(","));
  else params.delete("types");
  if (filters.nonmotoristInvolved) params.set("nm", "1");
  else params.delete("nm");
  if (filters.factors.length) params.set("f", filters.factors.join(","));
  else params.delete("f");
  const qs = params.toString();
  const url = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
  window.history.replaceState(null, "", url);
}

export function getGeosParam(): string | null {
  return new URLSearchParams(window.location.search).get(GEO_PARAM);
}
