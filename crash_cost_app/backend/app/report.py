"""The one-page geography report: a fixed, standard set of measures for one place.

The report ignores the map's filters on purpose, so every report reads the same
way and two reports can be laid side by side. It covers two windows that end on
the release's data_through date:

  * last 12 months  - the headline figures, like the map's default period;
  * last 36 months  - the monthly trend, the factor shares and the roads, where a
                      small place needs more than a year to show a pattern.

Each headline figure is given for the place, the county it sits in and
Maryland, so a reader can tell whether a number is high.
"""

from __future__ import annotations

from datetime import date, timedelta
from typing import Any

import orjson

from . import data as data_module

# Map points: every fatal and injury crash in the last 12 months. The cap only
# guards the response size; Maryland has roughly 20-30 thousand a year.
MAP_POINT_LIMIT = 60000
TOP_ROADS = 5

# Road names that mean "not recorded". Crashes with these are left out of the roads ranking
# (the report says what share of cost that is) rather than ranked as a road.
PLACEHOLDER_ROADS = (
    "NO NAME", "NONAME", "UNKNOWN", "UNK", "N/A", "NA", "NONE", "UNNAMED", "NOT STATED",
    "NOT AVAILABLE", "OTHER", "0", "-", ".",
)
_ROAD_KEY = "upper(trim(regexp_replace(road_name, '\\s+', ' ', 'g')))"
_ROAD_OK = f"(road_name IS NOT NULL AND {_ROAD_KEY} <> '' AND {_ROAD_KEY} NOT IN ({', '.join(repr(p) for p in PLACEHOLDER_ROADS)}))"

_MEASURES = """
    COUNT(*) AS n_crashes,
    SUM(CASE WHEN severity_code IN (1, 2) THEN 1 ELSE 0 END) AS n_fatal_injury,
    COALESCE(SUM(n_fatalities_person), 0) AS deaths,
    COALESCE(SUM(n_injuries_person), 0) AS injuries,
    COALESCE(SUM(cost_total), 0) AS cost,
    SUM(CASE WHEN nonmotorist THEN 1 ELSE 0 END) AS nm_crashes,
    COALESCE(SUM(CASE WHEN nonmotorist THEN n_fatalities_person END), 0) AS nm_deaths,
    COALESCE(SUM(CASE WHEN nonmotorist THEN n_injuries_person END), 0) AS nm_injuries,
    COALESCE(SUM(CASE WHEN nonmotorist THEN cost_total END), 0) AS nm_cost,
    COALESCE(SUM(cost_medical), 0) + COALESCE(SUM(cost_ems), 0) AS c_medical,
    COALESCE(SUM(cost_marketprod), 0) + COALESCE(SUM(cost_householdprod), 0) AS c_productivity,
    COALESCE(SUM(cost_propdamage), 0) AS c_property,
    COALESCE(SUM(cost_congestion), 0) AS c_congestion,
    COALESCE(SUM(cost_insuranceadmin), 0) + COALESCE(SUM(cost_legalcosts), 0)
        + COALESCE(SUM(cost_workplacecosts), 0) AS c_admin_legal,
    COALESCE(SUM(cost_total_economic), 0) AS c_economic,
    COALESCE(SUM(cost_qalys), 0) AS c_quality_of_life
"""

# The report's cost "receipt": NHTSA's comprehensive cost components, grouped into a few lines that add up
# to economic cost, plus quality of life, to the total.
RECEIPT_LINES = [
    ("c_medical", "Medical care and EMS"),
    ("c_productivity", "Lost work and productivity"),
    ("c_property", "Property damage"),
    ("c_congestion", "Traffic delay"),
    ("c_admin_legal", "Insurance, legal, workplace"),
]


def _iso(d: date) -> str:
    return d.isoformat()


def windows(meta: dict[str, Any]) -> dict[str, dict[str, str]]:
    """The report's two fixed windows, clipped to the data's coverage."""
    through_s = meta.get("data_through") or meta.get("max_crash_date")
    min_s = meta.get("min_crash_date")
    if not through_s:
        raise ValueError("release has no data_through date")
    through = date.fromisoformat(through_s)
    lo = date.fromisoformat(min_s) if min_s else through - timedelta(days=3 * 365)
    last12_from = max(through - timedelta(days=364), lo)
    # 36 whole calendar months ending with the data_through month.
    m = through.year * 12 + (through.month - 1) - 35
    trend_from = max(date(m // 12, m % 12 + 1, 1), lo)
    return {
        "last12": {"from": _iso(last12_from), "to": _iso(through)},
        "trend": {"from": _iso(trend_from), "to": _iso(through)},
    }


def _years(w: dict[str, str]) -> float:
    return ((date.fromisoformat(w["to"]) - date.fromisoformat(w["from"])).days + 1) / 365.25


def _geo_where(level: str, geoid: str | None) -> tuple[str, list[Any]]:
    if level == "state" or not geoid:
        return "TRUE", []
    return f"{data_module.LEVEL_GEOID[level]} = ?", [geoid]


def _window_where(w: dict[str, str]) -> tuple[str, list[Any]]:
    return "CAST(crash_date AS DATE) BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)", [w["from"], w["to"]]


def _has(col: str) -> bool:
    return col in data_module.column_names()


def _measures(level: str, geoid: str | None, w: dict[str, str]) -> dict[str, Any]:
    gsql, gp = _geo_where(level, geoid)
    wsql, wp = _window_where(w)
    measures = _MEASURES if _has("nonmotorist") else _MEASURES.replace("nonmotorist", "FALSE")
    cols, rows = data_module.run_query(
        f"SELECT {measures} FROM crashes WHERE {gsql} AND {wsql}", [*gp, *wp]
    )
    rec = dict(zip(cols, rows[0])) if rows else {}
    return {k: (v or 0) for k, v in rec.items()}


def _with_rates(m: dict[str, Any], population: float | None, years: float) -> dict[str, Any]:
    out = dict(m)
    ok = bool(population) and years > 0
    out["cost_per_resident_year"] = m["cost"] / population / years if ok else None
    out["deaths_per_100k_year"] = 1e5 * m["deaths"] / population / years if ok else None
    out["injuries_per_100k_year"] = 1e5 * m["injuries"] / population / years if ok else None
    out["nm_share_cost"] = m["nm_cost"] / m["cost"] if m["cost"] else None
    out["nm_share_deaths"] = m["nm_deaths"] / m["deaths"] if m["deaths"] else None
    out["nm_share_crashes"] = m["nm_crashes"] / m["n_crashes"] if m["n_crashes"] else None
    out["c_per_resident_year"] = (
        {k: m[k] / population / years for k in m if k.startswith("c_")} if ok else None
    )
    return out


def _feature(level: str, geoid: str) -> dict[str, Any] | None:
    gj = orjson.loads(data_module.load_geojson_raw(level))
    for f in gj.get("features", []):
        if str((f.get("properties") or {}).get("GEOID")) == geoid:
            return f
    return None


def _county_of(level: str, geoid: str, props: dict[str, Any]) -> str | None:
    """County a place sits in: from its properties, its GEOID, or where most of its crashes are."""
    if level == "county":
        return None
    if props.get("county_geoid"):
        return str(props["county_geoid"])
    if level == "tract":
        return geoid[:5]
    _, rows = data_module.run_query(
        "SELECT GEOID_county, COUNT(*) n FROM crashes WHERE GEOID_place = ? AND GEOID_county IS NOT NULL "
        "GROUP BY 1 ORDER BY 2 DESC LIMIT 1",
        [geoid],
    )
    return str(rows[0][0]) if rows else None


def kind_of(level: str, geoid: str, props: dict[str, Any] | None = None) -> str:
    """'neighborhood' for Baltimore City NSAs (in the place layer), else the level."""
    props = props or {}
    if level == "place" and (props.get("kind") == "neighborhood" or geoid.startswith("nsa-")):
        return "neighborhood"
    return level


def _months(level: str, geoid: str | None, w: dict[str, str]) -> list[dict[str, Any]]:
    return data_module.trend_by_month(
        level=level, geoid=geoid, crash_types=None, date_from=w["from"], date_to=w["to"],
        nonmotorist_only=False, factors=None,
    )


def _factors(level: str, geoid: str | None, w: dict[str, str]) -> dict[str, Any]:
    return data_module.trend_by_factor(
        level=level, geoid=geoid, crash_types=None, date_from=w["from"], date_to=w["to"],
        nonmotorist_only=False, factors=None,
    )


def _roads(level: str, geoid: str | None, w: dict[str, str]) -> dict[str, Any]:
    """The costliest named roads, and the share of cost on crashes with no usable road name."""
    if not _has("road_name"):
        return {"rows": [], "unnamed_cost_share": None}
    gsql, gp = _geo_where(level, geoid)
    wsql, wp = _window_where(w)
    nm = "SUM(CASE WHEN nonmotorist THEN 1 ELSE 0 END)" if _has("nonmotorist") else "0"
    cols, rows = data_module.run_query(
        f"""
        SELECT {_ROAD_KEY} AS road,
               COUNT(*) AS n_crashes,
               SUM(CASE WHEN severity_code IN (1, 2) THEN 1 ELSE 0 END) AS n_fatal_injury,
               COALESCE(SUM(n_fatalities_person), 0) AS deaths,
               COALESCE(SUM(n_injuries_person), 0) AS injuries,
               {nm} AS nm_crashes,
               COALESCE(SUM(cost_total), 0) AS cost
        FROM crashes
        WHERE {gsql} AND {wsql} AND {_ROAD_OK}
        GROUP BY 1 ORDER BY cost DESC LIMIT ?
        """,
        [*gp, *wp, TOP_ROADS],
    )
    _, share = data_module.run_query(
        f"""SELECT SUM(CASE WHEN {_ROAD_OK} THEN 0 ELSE cost_total END) / NULLIF(SUM(cost_total), 0)
            FROM crashes WHERE {gsql} AND {wsql}""",
        [*gp, *wp],
    )
    return {"rows": [dict(zip(cols, r)) for r in rows], "unnamed_cost_share": share[0][0] if share else None}


def _points(level: str, geoid: str | None, w: dict[str, str]) -> dict[str, Any]:
    gsql, gp = _geo_where(level, geoid)
    wsql, wp = _window_where(w)
    nm = "nonmotorist" if _has("nonmotorist") else "FALSE"
    _, cnt = data_module.run_query(
        f"SELECT COUNT(*) FROM crashes WHERE {gsql} AND {wsql} AND severity_code IN (1, 2)", [*gp, *wp]
    )
    fatal_only = bool(cnt and cnt[0][0] > MAP_POINT_LIMIT)
    sev = "severity_code = 1" if fatal_only else "severity_code IN (1, 2)"
    cols, rows = data_module.run_query(
        f"""SELECT round(lon, 5) AS lon, round(lat, 5) AS lat, severity_code AS s, COALESCE({nm}, FALSE) AS nm
            FROM crashes WHERE {gsql} AND {wsql} AND {sev} AND lat IS NOT NULL AND lon IS NOT NULL
            ORDER BY severity_code DESC LIMIT ?""",
        [*gp, *wp, MAP_POINT_LIMIT],
    )
    return {"fatal_only": fatal_only, "points": [list(r) for r in rows]}


def _population(level: str, geoid: str | None, county_props: dict[str, dict[str, Any]],
                level_props: dict[str, dict[str, Any]]) -> float | None:
    if level == "state":
        pops = [p.get("population") for p in county_props.values()]
        total = sum(float(p) for p in pops if isinstance(p, (int, float)) and p > 0)
        return total or None
    pop = (level_props.get(str(geoid)) or {}).get("population")
    return float(pop) if isinstance(pop, (int, float)) and pop > 0 else None


def build_report(level: str, geoid: str | None, load_geo_props) -> dict[str, Any]:
    """Everything the report page draws, in one response."""
    meta = data_module.load_meta()
    w = windows(meta)
    county_props = load_geo_props("county")

    if level == "state":
        geoid = data_module.MARYLAND_STATE_GEOID
        feature = None
        props: dict[str, Any] = {}
        name = "Maryland"
    else:
        feature = _feature(level, str(geoid))
        if feature is None:
            raise KeyError(geoid)
        props = feature.get("properties") or {}
        name = str(props.get("name") or geoid)

    kind = kind_of(level, str(geoid), props)
    county_geoid = _county_of(level, str(geoid), props) if level != "state" else None

    # The areas the headline is compared with: the county (if any) and Maryland.
    areas: list[tuple[str, str, str | None, str]] = [("self", level, geoid, name)]
    if county_geoid:
        cname = None
        cf = _feature("county", county_geoid)
        if cf:
            cname = (cf.get("properties") or {}).get("name")
        areas.append(("county", "county", county_geoid, str(cname or county_geoid)))
    if level != "state":
        areas.append(("state", "state", None, "Maryland"))

    y12, y36 = _years(w["last12"]), _years(w["trend"])
    compare = []
    for role, lvl, gid, nm_ in areas:
        pop = _population(lvl, gid, county_props, load_geo_props(lvl) if lvl != "state" else {})
        compare.append({
            "role": role,
            "level": lvl,
            "geoid": gid if lvl != "state" else data_module.MARYLAND_STATE_GEOID,
            "name": nm_,
            "population": pop,
            "last12": _with_rates(_measures(lvl, gid, w["last12"]), pop, y12),
            "trend": _with_rates(_measures(lvl, gid, w["trend"]), pop, y36),
        })

    factors_self = _factors(level, geoid if level != "state" else None, w["trend"])
    factors_state = _factors("state", None, w["trend"]) if level != "state" else factors_self

    return {
        "geo": {
            "level": level,
            "geoid": geoid,
            "name": name,
            "kind": kind,
            "county_geoid": county_geoid,
            "population": compare[0]["population"],
            "population_note": props.get("population_note"),
            "geometry": feature.get("geometry") if feature else None,
        },
        "release": {
            "release_id": meta.get("release_id"),
            "data_through": meta.get("data_through") or meta.get("max_crash_date"),
            "provisional_from": meta.get("provisional_from"),
            "usd_year": meta.get("usd_year", 2025),
            "is_fixture": bool(meta.get("is_fixture", False)),
        },
        "windows": w,
        "receipt_lines": [{"key": k, "label": lbl} for k, lbl in RECEIPT_LINES],
        "compare": compare,
        "months": _months(level, geoid if level != "state" else None, w["trend"]),
        "factors": {"self": factors_self, "state": factors_state},
        "roads": _roads(level, geoid if level != "state" else None, w["trend"]),
        "map": _points(level, geoid if level != "state" else None, w["last12"]),
    }
