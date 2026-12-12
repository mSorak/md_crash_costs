type Ring = [number, number][];
export type Polygon = Ring[];

/** A rectangle well past anything the map can show, so the veil never ends on screen. */
const WORLD: Ring = [
  [-179, -84],
  [179, -84],
  [179, 84],
  [-179, 84],
  [-179, -84],
];

function polygonsOf(geometry: GeoJSON.Geometry | null | undefined): Polygon[] {
  if (!geometry) return [];
  switch (geometry.type) {
    case "Polygon":
      return [geometry.coordinates as Polygon];
    case "MultiPolygon":
      return geometry.coordinates as Polygon[];
    case "GeometryCollection":
      return geometry.geometries.flatMap((g) => polygonsOf(g));
    default:
      return [];
  }
}

/**
 * Polygons that cover everything except one place: the world with a hole for
 * each part of the place, plus any holes in the place itself (Baltimore City
 * inside Baltimore County stays veiled). Drawn over the map in focus mode.
 */
export function focusMaskPolygons(feature: GeoJSON.Feature): Polygon[] {
  const parts = polygonsOf(feature.geometry);
  if (parts.length === 0) return [];
  const outerRings = parts.map((p) => p[0]).filter((r) => r && r.length >= 4);
  const innerRings = parts.flatMap((p) => p.slice(1)).filter((r) => r && r.length >= 4);
  return [[WORLD, ...outerRings], ...innerRings.map((r) => [r])];
}
