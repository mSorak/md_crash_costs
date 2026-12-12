"""Synthetic data_cache for local development, CI and tests.

Writes the same files the app reads from a real release:

    crashes.parquet, meta.json, geo/{county,place,tract}.geojson

Everything here is invented. Geographies are rectangles laid over Maryland's
bounding box with made-up names, and crashes are random draws with roughly
realistic rates and costs. No MDSP rows and no Census shapes are used, so the
output is safe to commit or publish.

Usage (from crash_cost_app/):

    python backend/tests/fixture/make_fixture.py --out data_cache
    python backend/tests/fixture/make_fixture.py --out /tmp/fx --per-day 40 --seed 1

The column set is the data contract the app codes against: today's
prepare_data.py columns plus the factor columns planned for crash.report_map.
Columns marked "new" below are optional in the app until real releases carry
them.
"""

from __future__ import annotations

import argparse
import json
import math
import random
from datetime import date, timedelta
from pathlib import Path

import pandas as pd

MD_BBOX = (-79.45, 38.0, -75.1, 39.7)  # west, south, east, north (rough)

COST_COMPONENTS = [
    "Medical",
    "EMS",
    "MarketProd",
    "HouseholdProd",
    "InsuranceAdmin",
    "WorkplaceCosts",
    "LegalCosts",
    "Congestion",
    "PropDamage",
    "Total_Economic",
    "QALYs",
    "TotalComp",
]

# Share of each severity's comprehensive cost, by component (illustrative only).
_COMPONENT_SHARES = {
    "Medical": 0.035,
    "EMS": 0.001,
    "MarketProd": 0.06,
    "HouseholdProd": 0.025,
    "InsuranceAdmin": 0.014,
    "WorkplaceCosts": 0.002,
    "LegalCosts": 0.015,
    "Congestion": 0.016,
    "PropDamage": 0.043,
}

LIGHT = ["Daylight", "Dark - Lighted", "Dark - Not Lighted", "Dawn", "Dusk"]
SURFACE = ["Dry", "Wet", "Snow", "Ice"]
COLLISION = [
    "Same Direction Rear End",
    "Angle",
    "Single Vehicle",
    "Head On",
    "Same Direction Sideswipe",
    "Pedestrian",
    "Other",
]
ROUTE_TYPE = ["Interstate", "US Route", "Maryland Route", "County Route", "Municipality Route"]
ROADS = ["Main St", "Oak Ave", "Route 40", "I-95", "Elm Rd", "Harbor Blvd", "Mill Rd", "Ridge Rd"]
WEEKDAYS = ["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]

N_COUNTY_COLS, N_COUNTY_ROWS = 4, 3  # 12 counties
TRACTS_PER_COUNTY_SIDE = 3  # 9 tracts per county
PLACES_PER_COUNTY = 2
# One fixture county stands in for Baltimore City: no smaller census places (the real export drops the
# whole-city place 2404000), and a grid
# of neighborhoods (like the city's Neighborhood Statistical Areas) in the place
# layer instead. Neighborhood GEOIDs are "nsa-<slug>"; they carry kind and county_geoid.
CITY_INDEX = 6
CITY_GEOID = "24510"
NSA_COLS, NSA_ROWS = 4, 3
NSA_NAMES = [
    "Abbott Row", "Birch Hill", "Copper Mill", "Dunmore", "Easton Yards", "Fallsway Park",
    "Greer Square", "Holloway", "Inlet Point", "Jasper Heights", "Kiln Street", "Lindale",
]


def _box(w: float, s: float, e: float, n: float) -> dict:
    ring = [[w, s], [e, s], [e, n], [w, n], [w, s]]
    return {"type": "Polygon", "coordinates": [[[round(x, 5), round(y, 5)] for x, y in ring]]}


def _feature(props: dict, geom: dict) -> dict:
    return {"type": "Feature", "properties": props, "geometry": geom}


def build_geographies(rng: random.Random) -> dict:
    west, south, east, north = MD_BBOX
    cw = (east - west) / N_COUNTY_COLS
    ch = (north - south) / N_COUNTY_ROWS
    counties, places, tracts = [], [], []
    county_names = [
        "Avon", "Bramble", "Cedar", "Dover", "Elk", "Fenwick",
        "Glen", "Harbor", "Ivy", "Juniper", "Kent Hollow", "Laurel Fork",
    ]
    idx = 0
    for r in range(N_COUNTY_ROWS):
        for c in range(N_COUNTY_COLS):
            is_city = idx == CITY_INDEX
            countyfp = CITY_GEOID[2:] if is_city else f"{2 * idx + 1:03d}"
            geoid = f"24{countyfp}"
            w, s = west + c * cw, south + r * ch
            e, n = w + cw, s + ch
            pop_county = 0.0
            tw, th = cw / TRACTS_PER_COUNTY_SIDE, ch / TRACTS_PER_COUNTY_SIDE
            for tr in range(TRACTS_PER_COUNTY_SIDE):
                for tc in range(TRACTS_PER_COUNTY_SIDE):
                    tract_no = f"{(tr * TRACTS_PER_COUNTY_SIDE + tc + 1) * 100:06d}"
                    tgeoid = f"{geoid}{tract_no}"
                    tpop = rng.randint(8000, 16000)
                    pop_county += tpop
                    tw0, ts0 = w + tc * tw, s + tr * th
                    tracts.append(
                        _feature(
                            {
                                "GEOID": tgeoid,
                                "name": f"Census Tract {int(tract_no) / 100:g}",
                                "COUNTYFP": countyfp,
                                "population": tpop,
                                "vehicles_per_person": round(rng.uniform(0.5, 1.0), 3),
                                "pct_hh_no_vehicle": round(rng.uniform(1, 30), 2),
                            },
                            _box(tw0, ts0, tw0 + tw, ts0 + th),
                        )
                    )
            if is_city:
                nw, nh = cw / NSA_COLS, ch / NSA_ROWS
                for k in range(NSA_COLS * NSA_ROWS):
                    nx, ny = w + (k % NSA_COLS) * nw, s + (k // NSA_COLS) * nh
                    nname = NSA_NAMES[k]
                    places.append(
                        _feature(
                            {
                                "GEOID": "nsa-" + nname.lower().replace(" ", "-"),
                                "name": nname,
                                "lsad": "NSA",
                                "kind": "neighborhood",
                                "county_geoid": geoid,
                                "population": rng.randint(2000, 15000),
                                "vehicles_per_person": None,
                                "pct_hh_no_vehicle": None,
                                "population_note": "fixture",
                            },
                            _box(nx, ny, nx + nw, ny + nh),
                        )
                    )
            for p in range(0 if is_city else PLACES_PER_COUNTY):
                pgeoid = f"24{idx:02d}{p}00"
                px = w + cw * (0.15 + 0.45 * p)
                py = s + ch * (0.2 + 0.4 * p)
                pw, ph = cw * 0.3, ch * 0.3
                lsad = "25" if p == 0 else "57"
                suffix = "city" if lsad == "25" else "CDP"
                places.append(
                    _feature(
                        {
                            "GEOID": pgeoid,
                            "name": f"{county_names[idx]} {'Springs' if p == 0 else 'Park'} {suffix}",
                            "lsad": lsad,
                            "population": rng.randint(15000, 120000),
                            "vehicles_per_person": round(rng.uniform(0.5, 1.0), 3),
                            "pct_hh_no_vehicle": round(rng.uniform(1, 30), 2),
                        },
                        _box(px, py, px + pw, py + ph),
                    )
                )
            counties.append(
                _feature(
                    {
                        "GEOID": geoid,
                        "name": "Baltimore City" if is_city else f"{county_names[idx]} County",
                        "population": pop_county,
                        "vehicles_per_person": round(rng.uniform(0.6, 0.95), 3),
                        "pct_hh_no_vehicle": round(rng.uniform(2, 25), 2),
                    },
                    _box(w, s, e, n),
                )
            )
            idx += 1
    return {"county": counties, "place": places, "tract": tracts}


def _point_in(geom: dict, x: float, y: float) -> bool:
    ring = geom["coordinates"][0]
    xs = [p[0] for p in ring]
    ys = [p[1] for p in ring]
    return min(xs) <= x < max(xs) and min(ys) <= y < max(ys)


def build_crashes(
    geos: dict, start: date, end: date, per_day: float, rng: random.Random
) -> pd.DataFrame:
    west, south, east, north = MD_BBOX
    rows = []
    n_days = (end - start).days + 1
    report = 0
    for d_off in range(n_days):
        day = start + timedelta(days=d_off)
        # Mild seasonality: more crashes in late autumn and winter.
        season = 1 + 0.15 * math.cos((day.timetuple().tm_yday - 330) / 365 * 2 * math.pi)
        # Recent days are under-reported, like real ACRS data.
        lag_days = (end - day).days
        completeness = 1 - 0.6 * math.exp(-lag_days / 10)
        n = int(rng.gauss(per_day * season * completeness, math.sqrt(per_day)))
        for _ in range(max(n, 0)):
            report += 1
            x = rng.uniform(west, east)
            y = rng.uniform(south, north)
            county = next(f for f in geos["county"] if _point_in(f["geometry"], x, y))
            tract = next(
                (f for f in geos["tract"] if _point_in(f["geometry"], x, y)), None
            )
            place = next(
                (f for f in geos["place"] if _point_in(f["geometry"], x, y)), None
            )
            hour = int(rng.triangular(0, 23.99, 17))
            light_i = 0 if 7 <= hour <= 17 else rng.choice([1, 1, 2, 3, 4])
            dark = light_i in (1, 2)
            impaired = rng.random() < (0.12 if dark else 0.03)
            nonmotorist = rng.random() < 0.04
            motorcycle = rng.random() < 0.025
            speeding = rng.random() < 0.08
            p_fatal = 0.004 * (1 + 3 * nonmotorist + 3 * motorcycle + 2 * impaired + 1.5 * speeding)
            p_injury = 0.27 * (1 + 0.8 * nonmotorist + 0.6 * motorcycle)
            u = rng.random()
            severity = 1 if u < p_fatal else (2 if u < p_fatal + p_injury else 3)
            occupants = rng.randint(1, 4)
            vehicles = 1 if nonmotorist or rng.random() < 0.2 else rng.randint(2, 3)
            nm = 1 if nonmotorist else 0
            fatalities = (1 if rng.random() < 0.9 else 2) if severity == 1 else 0
            injuries = rng.randint(1, 3) if severity in (1, 2) else 0
            if severity == 1:
                total = rng.uniform(11e6, 14e6) * fatalities + rng.uniform(0.2e6, 0.6e6) * injuries
            elif severity == 2:
                total = rng.lognormvariate(math.log(220_000), 0.9) * injuries
            else:
                total = rng.uniform(9_000, 18_000) * vehicles
            costs = {c: total * share for c, share in _COMPONENT_SHARES.items()}
            costs["Total_Economic"] = sum(costs.values())
            costs["TotalComp"] = total
            costs["QALYs"] = max(total - costs["Total_Economic"], 0.0)
            row = {
                "report_number": f"FX{report:08d}",
                "crash_date": pd.Timestamp(day),
                "crash_year": day.year,
                "crash_month": day.month,
                "crash_hour": hour,
                "severity_code": severity,
                "crash_type": {1: "fatal", 2: "injury", 3: "property_damage"}[severity],
                "lat": round(y, 6),
                "lon": round(x, 6),
                "n_occupant_records": occupants,
                "n_nonmotorist_records": nm,
                "n_vehicle_records": vehicles,
                "n_fatalities_person": float(fatalities),
                "n_injuries_person": float(injuries),
                "impaired": impaired,
                "motorcycle": motorcycle,
                "nonmotorist": nonmotorist,
                "large_vehicle": rng.random() < 0.05,
                # --- new factor columns (crash.report_map) ---
                "work_zone": rng.random() < 0.015,
                "unrestrained": rng.random() < (0.05 if severity == 3 else 0.12),
                "hit_and_run": rng.random() < 0.09,
                "speeding_related": speeding,  # draft upstream: contributing-circumstance codes
                "light": LIGHT[light_i],
                "surface": rng.choices(SURFACE, weights=[80, 16, 2, 2])[0],
                "collision_type": "Pedestrian" if nonmotorist else rng.choices(
                    COLLISION[:5] + COLLISION[6:], weights=[35, 25, 18, 4, 10, 8]
                )[0],
                "route_type": rng.choices(ROUTE_TYPE, weights=[15, 15, 30, 30, 10])[0],
                "speed_limit_mph": float(rng.choice([25, 30, 35, 40, 45, 50, 55, 65])),
                "day_of_week": WEEKDAYS[day.weekday()],
                "road_name": rng.choice(ROADS + ["No Name"]),
                "cross_street": rng.choice(ROADS + [None, None]),
                # --- geography ---
                "GEOID_county": county["properties"]["GEOID"],
                "GEOID_tract": tract["properties"]["GEOID"] if tract else None,
                "GEOID_place": place["properties"]["GEOID"] if place else None,
                "county_name": county["properties"]["name"],
                "tract_name": tract["properties"]["name"] if tract else None,
                "place_name": place["properties"]["name"] if place else None,
                "cost_total": total,
            }
            for c in COST_COMPONENTS:
                row[f"cost_{c.lower()}"] = costs[c]
            rows.append(row)
    df = pd.DataFrame(rows)
    for col in [c for c in df.columns if c.startswith("cost_")]:
        df[col] = df[col].astype("float32")
    for col in ("impaired", "motorcycle", "nonmotorist", "large_vehicle", "work_zone",
                "unrestrained", "hit_and_run", "speeding_related"):
        df[col] = df[col].astype("boolean")
    return df


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__.split("\n\n")[0])
    ap.add_argument("--out", default="data_cache", help="output directory (default: data_cache)")
    ap.add_argument("--start", default="2024-01-01")
    ap.add_argument("--end", default="2026-11-28", help="data_through date")
    ap.add_argument("--provisional-days", type=int, default=90)
    ap.add_argument("--per-day", type=float, default=60.0, help="mean crashes per day")
    ap.add_argument("--seed", type=int, default=20261205)
    args = ap.parse_args()

    rng = random.Random(args.seed)
    out = Path(args.out)
    (out / "geo").mkdir(parents=True, exist_ok=True)

    geos = build_geographies(rng)
    for level, feats in geos.items():
        fc = {"type": "FeatureCollection", "features": feats}
        (out / "geo" / f"{level}.geojson").write_text(json.dumps(fc))

    start, end = date.fromisoformat(args.start), date.fromisoformat(args.end)
    crashes = build_crashes(geos, start, end, args.per_day, rng)
    crashes.to_parquet(out / "crashes.parquet", compression="zstd", index=False)

    provisional_from = (end - timedelta(days=args.provisional_days)).replace(day=1)
    meta = {
        "years": sorted(int(y) for y in crashes["crash_year"].unique()),
        "months": list(range(1, 13)),
        "crash_types": ["fatal", "injury", "property_damage"],
        "n_crashes": int(len(crashes)),
        "cost_components": COST_COMPONENTS,
        "min_crash_date": start.isoformat(),
        "max_crash_date": end.isoformat(),
        # Release fields (W3 contract). Values are fixture placeholders.
        "release_id": f"fixture-{end:%Y-%m}",
        "data_through": end.isoformat(),
        "provisional_from": provisional_from.isoformat(),
        "retrieved_at": f"{end + timedelta(days=1)}T10:00:00Z",
        "usd_year": 2025,
        "method_version": "fixture",
        "is_fixture": True,
    }
    (out / "meta.json").write_text(json.dumps(meta, indent=2))
    print(f"wrote {len(crashes):,} synthetic crashes to {out}/ ({start} to {end})")


if __name__ == "__main__":
    main()
