import type { GeoLevel } from "./types";

/** URL of the printable one-page report for a geography (opens the app in report mode). */
export function reportUrl(geo: { level: GeoLevel; geoid: string }): string {
  const key = geo.level === "state" ? "state:24" : `${geo.level}:${geo.geoid}`;
  return `${window.location.pathname}?report=${encodeURIComponent(key)}`;
}

/** The report requested by the current URL, if any. */
export function reportKeyFromUrl(): string | null {
  return new URLSearchParams(window.location.search).get("report");
}
