import type { CrashPoint } from "./types";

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

type CrashLike = Pick<CrashPoint, "crash_date" | "crash_year" | "crash_month" | "crash_hour">;

/** "Sat, Mar 14, 2026 · 11 PM" (hour only: ACRS times are rounded to the hour here). */
export function crashWhen(p: CrashLike): string {
  const raw = p.crash_date ? String(p.crash_date).trim() : "";
  const iso = raw.slice(0, 10);
  const datePart = /^\d{4}-\d{2}-\d{2}$/.test(iso)
    ? dateFmt.format(new Date(`${iso}T00:00:00Z`))
    : `${p.crash_year}-${String(p.crash_month).padStart(2, "0")}`;
  if (p.crash_hour != null && p.crash_hour >= 0) return `${datePart} · ${hourLabel(p.crash_hour)}`;
  return datePart;
}

/** "Main St at Oak Ave", or null when the report names no road. */
export function crashRoad(p: Pick<CrashPoint, "road_name" | "cross_street">): string | null {
  const road = p.road_name?.trim();
  const cross = p.cross_street?.trim();
  if (road && cross) return `${titleCase(road)} at ${titleCase(cross)}`;
  return road ? titleCase(road) : null;
}

/** ACRS road names are often upper case: "MD 355" stays, "ROCKVILLE PIKE" becomes "Rockville Pike". */
function titleCase(s: string): string {
  if (s !== s.toUpperCase()) return s;
  return s
    .toLowerCase()
    .replace(/\b([a-z])/g, (c) => c.toUpperCase())
    .replace(/\b(Md|Us|Ne|Nw|Se|Sw|I)\b/g, (w) => w.toUpperCase());
}

/** A pedestrian, cyclist or other non-motorist was on the report. */
export function involvesNonmotorist(p: Pick<CrashPoint, "nonmotorist" | "n_nonmotorist_records">): boolean {
  return p.nonmotorist === true || (p.n_nonmotorist_records ?? 0) > 0;
}

function people(n: number): string {
  return n === 1 ? "1 person" : `${n.toLocaleString()} people`;
}

/** "1 person killed, 2 injured" / "3 people injured" / "No one hurt". */
export function crashOutcome(p: Pick<CrashPoint, "crash_type" | "n_fatalities_person" | "n_injuries_person">): string {
  const k = Math.round(p.n_fatalities_person ?? 0);
  const i = Math.round(p.n_injuries_person ?? 0);
  if (k > 0) return i > 0 ? `${people(k)} killed, ${i.toLocaleString()} injured` : `${people(k)} killed`;
  if (i > 0) return `${people(i)} injured`;
  if (p.crash_type === "property_damage") return "No one hurt";
  return p.crash_type === "fatal" ? "Fatal crash" : "Injury crash";
}
