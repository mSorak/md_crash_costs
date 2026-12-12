import type { CrashType } from "./types";

/**
 * One look for crash dots on the interactive map, the printed report and their
 * legends. Severity is a change of colour *and* lightness, so it still reads in
 * greyscale and for colour-blind readers:
 *
 *   fatal            deep red, drawn on top and largest
 *   injury           amber: plainly not red, and light enough to sit under fatal dots
 *   property damage  slate grey, so it recedes (interactive map only, zoomed in)
 *
 * Dots have a thin white edge. A dark blue ring marks a crash that involved a
 * pedestrian or cyclist, the report's colour for walking and biking.
 * Sizes differ on purpose: the interactive map sizes by cost, the print map by
 * severity and by how many dots it has to fit.
 */
export const CRASH_HEX: Record<CrashType, string> = {
  fatal: "#b91c1c",
  injury: "#f59e0b",
  property_damage: "#94a3b8",
};

export const CRASH_LABELS: Record<CrashType, string> = {
  fatal: "Fatal",
  injury: "Injury",
  property_damage: "Property damage",
};

export const NONMOTORIST_RING_HEX = "#1e3a8a";
export const DOT_EDGE_HEX = "#ffffff";

export function hexToRgb(hex: string): [number, number, number] {
  const h = hex.replace("#", "");
  return [parseInt(h.slice(0, 2), 16), parseInt(h.slice(2, 4), 16), parseInt(h.slice(4, 6), 16)];
}

export const CRASH_RGB: Record<CrashType, [number, number, number]> = {
  fatal: hexToRgb(CRASH_HEX.fatal),
  injury: hexToRgb(CRASH_HEX.injury),
  property_damage: hexToRgb(CRASH_HEX.property_damage),
};
export const NONMOTORIST_RING_RGB = hexToRgb(NONMOTORIST_RING_HEX);

/** Order to draw in: property damage first, fatal last (on top). */
export function crashRank(t: string): number {
  return t === "fatal" ? 2 : t === "injury" ? 1 : 0;
}
