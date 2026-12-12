"""DuckDB-backed data access for the crash-cost API.

A single persistent in-memory DuckDB connection registers the prepared
parquet file as a view. Queries compose a WHERE clause from filters and a
GROUP BY on the level's GEOID column.

All numerics aggregated in SQL; per-capita / per-crash metric math happens
in :mod:`metrics` after joining with the per-feature population from the
prepared GeoJSON.
"""

from __future__ import annotations

import json
import threading
from functools import lru_cache
from pathlib import Path
from typing import Any, Iterable

import duckdb

from .config import CRASHES_PARQUET, GEO_CACHE, META_JSON

LEVEL_GEOID = {
    "county": "GEOID_county",
    "place": "GEOID_place",
    "tract": "GEOID_tract",
}

VALID_CRASH_TYPES = {"fatal", "injury", "property_damage"}

# Crash factors usable as filters and in the Trends tab. Each needs a column
# in crashes.parquet; factors whose column is missing or entirely null are
# left out of the API (e.g. speeding_related until its source codes exist).
FACTORS: list[dict[str, str]] = [
    {"id": "impaired", "label": "Impaired driving", "column": "impaired", "sql": "impaired = TRUE"},
    {"id": "speeding", "label": "Speeding-related", "column": "speeding_related", "sql": "speeding_related = TRUE"},
    {"id": "nonmotorist", "label": "Pedestrian or cyclist", "column": "nonmotorist", "sql": "nonmotorist = TRUE"},
    {"id": "motorcycle", "label": "Motorcycle", "column": "motorcycle", "sql": "motorcycle = TRUE"},
    {"id": "large_vehicle", "label": "Large vehicle", "column": "large_vehicle", "sql": "large_vehicle = TRUE"},
    {"id": "hit_and_run", "label": "Hit and run", "column": "hit_and_run", "sql": "hit_and_run = TRUE"},
    {"id": "unrestrained", "label": "Unbelted occupant", "column": "unrestrained", "sql": "unrestrained = TRUE"},
    {"id": "work_zone", "label": "Work zone", "column": "work_zone", "sql": "work_zone = TRUE"},
    {"id": "dark", "label": "In the dark", "column": "light", "sql": "light ILIKE 'dark%'"},
    {
        "id": "bad_surface",
        "label": "Wet, snowy or icy road",
        "column": "surface",
        "sql": "(surface IS NOT NULL AND surface NOT ILIKE 'dry%' AND surface NOT ILIKE 'unknown%' AND surface NOT ILIKE 'other%')",
    },
]
FACTORS_BY_ID = {f["id"]: f for f in FACTORS}

# Optional per-crash columns returned with crash points when present.
OPTIONAL_CRASH_COLUMNS = [
    "road_name",
    "cross_street",
    "collision_type",
    "light",
    "surface",
    "route_type",
    "speed_limit_mph",
    "impaired",
    "speeding_related",
    "motorcycle",
    "nonmotorist",
    "large_vehicle",
    "hit_and_run",
    "unrestrained",
    "work_zone",
    "county_name",
    "place_name",
]


_connection: duckdb.DuckDBPyConnection | None = None

# A single DuckDBPyConnection is NOT safe for concurrent queries from multiple
# threads. FastAPI runs sync endpoints in a threadpool and the frontend fires
# several summary/crashes requests at once, so we serialize the execute+fetch
# pair behind this lock. Queries are tens of ms, so the throughput cost is
# negligible compared to the connection corruption (and worker crashes) that
# unsynchronized concurrent access causes.
_query_lock = threading.Lock()


def _parquet_path_sql_literal(path: Path | str) -> str:
    """Single-quoted SQL literal; forward slashes for Windows paths in DuckDB."""
    p = Path(path).resolve().as_posix().replace("'", "''")
    return f"'{p}'"


def get_connection() -> duckdb.DuckDBPyConnection:
    global _connection
    if _connection is None:
        if not CRASHES_PARQUET.exists():
            raise FileNotFoundError(
                f"{CRASHES_PARQUET} not found. Run `python prepare_data.py` first."
            )
        con = duckdb.connect(database=":memory:")
        # Prepared ? params are not allowed on CREATE VIEW + read_parquet in current DuckDB.
        pq = _parquet_path_sql_literal(CRASHES_PARQUET)
        con.execute(f"CREATE VIEW crashes AS SELECT * FROM read_parquet({pq})")
        _connection = con
    return _connection


def run_query(sql: str, params: list[Any]) -> tuple[list[str], list[tuple]]:
    """Execute a query and fetch all rows atomically under the shared lock.

    Returns (column_names, rows). Holding the lock across execute + fetchall is
    required: ``con.execute`` stores the active result on the connection, so a
    second thread's execute would clobber it mid-fetch.
    """
    con = get_connection()
    with _query_lock:
        rel = con.execute(sql, params)
        cols = [d[0] for d in rel.description]
        rows = rel.fetchall()
    return cols, rows


@lru_cache(maxsize=1)
def column_names() -> frozenset[str]:
    """Columns present in crashes.parquet (newer releases carry more)."""
    cols, rows = run_query("DESCRIBE crashes", [])
    name_idx = cols.index("column_name")
    return frozenset(str(r[name_idx]) for r in rows)


@lru_cache(maxsize=1)
def available_factors() -> list[dict[str, str]]:
    """Factors whose column exists and has at least one non-null value."""
    present = column_names()
    out = []
    for f in FACTORS:
        if f["column"] not in present:
            continue
        _, rows = run_query(f'SELECT COUNT("{f["column"]}") FROM crashes', [])
        if rows and rows[0][0]:
            out.append(f)
    return out


def _factor_clauses(factors: Iterable[str] | None) -> list[str]:
    ok = {f["id"] for f in available_factors()}
    return [FACTORS_BY_ID[f]["sql"] for f in (factors or []) if f in ok]


@lru_cache(maxsize=1)
def load_meta() -> dict[str, Any]:
    if not META_JSON.exists():
        return {"years": [], "months": [], "crash_types": [], "cost_components": []}
    return json.loads(META_JSON.read_text())


@lru_cache(maxsize=3)
def load_geojson_raw(level: str) -> str:
    path = GEO_CACHE / f"{level}.geojson"
    if not path.exists():
        raise FileNotFoundError(f"{path} not found. Run `python prepare_data.py` first.")
    return path.read_text()


def _build_where(
    years: Iterable[int] | None,
    months: Iterable[int] | None,
    crash_types: Iterable[str] | None,
    date_from: str | None = None,
    date_to: str | None = None,
    nonmotorist_only: bool = False,
    factors: Iterable[str] | None = None,
) -> tuple[str, list[Any]]:
    clauses: list[str] = []
    params: list[Any] = []

    if date_from and date_to:
        clauses.append("CAST(crash_date AS DATE) BETWEEN CAST(? AS DATE) AND CAST(? AS DATE)")
        params.extend([date_from, date_to])
    else:
        years = list(years) if years else []
        if years:
            clauses.append(f"crash_year IN ({','.join(['?'] * len(years))})")
            params.extend(int(y) for y in years)

        months = list(months) if months else []
        if months:
            clauses.append(f"crash_month IN ({','.join(['?'] * len(months))})")
            params.extend(int(m) for m in months)

    crash_types = [c for c in (crash_types or []) if c in VALID_CRASH_TYPES]
    if crash_types:
        clauses.append(f"crash_type IN ({','.join(['?'] * len(crash_types))})")
        params.extend(crash_types)

    if nonmotorist_only:
        clauses.append("nonmotorist = TRUE")

    clauses.extend(_factor_clauses(factors))

    where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
    return where, params


AGG_SELECT = """
    SELECT
        {geo_col} AS geoid,
        COUNT(*) AS n_crashes,
        SUM(CASE WHEN severity_code = 1 THEN 1 ELSE 0 END) AS n_fatal,
        SUM(CASE WHEN severity_code = 2 THEN 1 ELSE 0 END) AS n_injury,
        SUM(CASE WHEN severity_code = 3 THEN 1 ELSE 0 END) AS n_property_damage,
        SUM(cost_total) AS sum_cost_total,
        SUM(cost_medical) AS sum_cost_medical,
        SUM(cost_ems) AS sum_cost_ems,
        SUM(cost_marketprod) AS sum_cost_marketprod,
        SUM(cost_householdprod) AS sum_cost_householdprod,
        SUM(cost_insuranceadmin) AS sum_cost_insuranceadmin,
        SUM(cost_workplacecosts) AS sum_cost_workplacecosts,
        SUM(cost_legalcosts) AS sum_cost_legalcosts,
        SUM(cost_congestion) AS sum_cost_congestion,
        SUM(cost_propdamage) AS sum_cost_propdamage,
        SUM(COALESCE(cost_congestion, 0) + COALESCE(cost_propdamage, 0)) AS sum_cost_cong_propdamage,
        SUM(cost_total_economic) AS sum_cost_total_economic,
        SUM(cost_qalys) AS sum_cost_qalys,
        SUM(cost_totalcomp) AS sum_cost_totalcomp,
        SUM(n_occupant_records) AS sum_occupants,
        SUM(n_nonmotorist_records) AS sum_nonmotorists,
        SUM(n_vehicle_records) AS sum_vehicles,
        SUM(n_fatalities_person) AS sum_fatalities_person,
        SUM(n_injuries_person) AS sum_injuries_person
    FROM crashes
    {where}
    GROUP BY {geo_col}
"""

STATE_AGG_SELECT = """
    SELECT
        COUNT(*) AS n_crashes,
        SUM(CASE WHEN severity_code = 1 THEN 1 ELSE 0 END) AS n_fatal,
        SUM(CASE WHEN severity_code = 2 THEN 1 ELSE 0 END) AS n_injury,
        SUM(CASE WHEN severity_code = 3 THEN 1 ELSE 0 END) AS n_property_damage,
        SUM(cost_total) AS sum_cost_total,
        SUM(cost_medical) AS sum_cost_medical,
        SUM(cost_ems) AS sum_cost_ems,
        SUM(cost_marketprod) AS sum_cost_marketprod,
        SUM(cost_householdprod) AS sum_cost_householdprod,
        SUM(cost_insuranceadmin) AS sum_cost_insuranceadmin,
        SUM(cost_workplacecosts) AS sum_cost_workplacecosts,
        SUM(cost_legalcosts) AS sum_cost_legalcosts,
        SUM(cost_congestion) AS sum_cost_congestion,
        SUM(cost_propdamage) AS sum_cost_propdamage,
        SUM(COALESCE(cost_congestion, 0) + COALESCE(cost_propdamage, 0)) AS sum_cost_cong_propdamage,
        SUM(cost_total_economic) AS sum_cost_total_economic,
        SUM(cost_qalys) AS sum_cost_qalys,
        SUM(cost_totalcomp) AS sum_cost_totalcomp,
        SUM(n_occupant_records) AS sum_occupants,
        SUM(n_nonmotorist_records) AS sum_nonmotorists,
        SUM(n_vehicle_records) AS sum_vehicles,
        SUM(n_fatalities_person) AS sum_fatalities_person,
        SUM(n_injuries_person) AS sum_injuries_person
    FROM crashes
    {where}
"""

MARYLAND_STATE_GEOID = "24"


def aggregate_state(
    years: Iterable[int] | None = None,
    months: Iterable[int] | None = None,
    crash_types: Iterable[str] | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    nonmotorist_only: bool = False,
    factors: Iterable[str] | None = None,
) -> dict[str, Any] | None:
    """Single-row aggregate for all of Maryland (no geographic GROUP BY)."""
    where, params = _build_where(
        years, months, crash_types, date_from, date_to, nonmotorist_only, factors
    )
    sql = STATE_AGG_SELECT.format(where=where)
    cols, rows = run_query(sql, params)
    if not rows:
        return None
    rec = dict(zip(cols, rows[0]))
    rec["geoid"] = MARYLAND_STATE_GEOID
    return rec


def aggregate_by_geo(
    level: str,
    years: Iterable[int] | None = None,
    months: Iterable[int] | None = None,
    crash_types: Iterable[str] | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    nonmotorist_only: bool = False,
    factors: Iterable[str] | None = None,
) -> list[dict[str, Any]]:
    if level not in LEVEL_GEOID:
        raise ValueError(f"unknown level: {level}")

    where, params = _build_where(
        years, months, crash_types, date_from, date_to, nonmotorist_only, factors
    )
    sql = AGG_SELECT.format(geo_col=LEVEL_GEOID[level], where=where)
    cols, rows = run_query(sql, params)
    out: list[dict[str, Any]] = []
    for row in rows:
        rec = dict(zip(cols, row))
        if rec["geoid"] is None:
            continue
        out.append(rec)
    return out


def fetch_crashes_in_bbox(
    west: float,
    south: float,
    east: float,
    north: float,
    years: Iterable[int] | None = None,
    months: Iterable[int] | None = None,
    crash_types: Iterable[str] | None = None,
    date_from: str | None = None,
    date_to: str | None = None,
    nonmotorist_only: bool = False,
    limit: int = 50_000,
    factors: Iterable[str] | None = None,
) -> list[dict[str, Any]]:
    where, params = _build_where(
        years, months, crash_types, date_from, date_to, nonmotorist_only, factors
    )
    extra = "lon BETWEEN ? AND ? AND lat BETWEEN ? AND ?"
    where_full = (where + " AND " + extra) if where else ("WHERE " + extra)
    params = [*params, west, east, south, north]

    present = column_names()
    optional = "".join(f",\n            {c}" for c in OPTIONAL_CRASH_COLUMNS if c in present)
    sql = f"""
        SELECT
            report_number,
            lat, lon,
            crash_type, severity_code,
            crash_year, crash_month, crash_hour,
            CAST(crash_date AS VARCHAR) AS crash_date,
            n_occupant_records,
            n_nonmotorist_records,
            n_vehicle_records,
            n_fatalities_person,
            n_injuries_person,
            cost_total,
            cost_medical,
            cost_congestion,
            cost_propdamage,
            cost_total_economic,
            cost_qalys,
            GEOID_tract,
            tract_name{optional}
        FROM crashes
        {where_full}
        LIMIT ?
    """
    params.append(int(limit))
    cols, rows = run_query(sql, params)
    return [dict(zip(cols, row)) for row in rows]


_COST_GROUPS = [
    # (key, label, columns) in the order the printed report's cost table uses.
    ("medical", "Medical care and EMS", ("cost_medical", "cost_ems")),
    ("productivity", "Lost work and productivity", ("cost_marketprod", "cost_householdprod")),
    ("property", "Property damage", ("cost_propdamage",)),
    ("congestion", "Traffic delay", ("cost_congestion",)),
    ("admin_legal", "Insurance, legal, workplace", ("cost_insuranceadmin", "cost_legalcosts", "cost_workplacecosts")),
]


def fetch_crash(report_number: str) -> dict[str, Any] | None:
    """Everything about one crash, with its cost split the way the report splits a place's."""
    present = column_names()
    cols, rows = run_query(
        "SELECT * EXCLUDE (crash_date), CAST(crash_date AS VARCHAR) AS crash_date "
        "FROM crashes WHERE report_number = ? LIMIT 1",
        [report_number],
    )
    if not rows:
        return None
    row = dict(zip(cols, rows[0]))

    def num(c: str) -> float | None:
        v = row.get(c) if c in present else None
        return float(v) if v is not None else None

    groups = []
    for key, label, parts in _COST_GROUPS:
        vals = [num(c) for c in parts]
        if all(v is None for v in vals):
            continue
        groups.append({"key": key, "label": label, "usd": sum(v or 0.0 for v in vals)})
    row["cost_breakdown"] = {
        "groups": groups,
        "economic": num("cost_total_economic"),
        "quality_of_life": num("cost_qalys"),
        "total": num("cost_total"),
    }
    return row


# ── Trends ────────────────────────────────────────────────────────────

_TREND_MEASURES = """
        COUNT(*) AS n_crashes,
        SUM(CASE WHEN severity_code IN (1, 2) THEN 1 ELSE 0 END) AS n_fatal_injury,
        SUM(n_fatalities_person) AS deaths,
        SUM(n_injuries_person) AS injuries,
        SUM(cost_total) AS cost
"""


def _geo_clause(level: str | None, geoid: str | None) -> tuple[str, list[Any]]:
    if not level or level == "state" or not geoid:
        return "", []
    if level not in LEVEL_GEOID:
        raise ValueError(f"unknown level: {level}")
    return f"{LEVEL_GEOID[level]} = ?", [geoid]


def _trend_where(
    level: str | None,
    geoid: str | None,
    crash_types: Iterable[str] | None,
    date_from: str | None,
    date_to: str | None,
    nonmotorist_only: bool,
    factors: Iterable[str] | None,
) -> tuple[str, list[Any]]:
    where, params = _build_where(
        None, None, crash_types, date_from, date_to, nonmotorist_only, factors
    )
    geo_sql, geo_params = _geo_clause(level, geoid)
    if geo_sql:
        where = f"{where} AND {geo_sql}" if where else f"WHERE {geo_sql}"
        params = [*params, *geo_params]
    return where, params


def trend_by_month(**kw: Any) -> list[dict[str, Any]]:
    """One row per calendar month: counts, deaths, injuries and cost."""
    where, params = _trend_where(**kw)
    sql = f"""
        SELECT
            strftime(CAST(crash_date AS DATE), '%Y-%m') AS month,
            {_TREND_MEASURES}
        FROM crashes
        {where}
        GROUP BY 1
        ORDER BY 1
    """
    cols, rows = run_query(sql, params)
    return [dict(zip(cols, r)) for r in rows]


_WEEKDAY_SQL = "isodow(CAST(crash_date AS DATE))"  # 1 = Monday … 7 = Sunday


def trend_by_hour_weekday(**kw: Any) -> list[dict[str, Any]]:
    """Crashes by weekday (1 = Monday) and hour of day (0–23)."""
    where, params = _trend_where(**kw)
    hour_ok = "crash_hour IS NOT NULL AND crash_hour BETWEEN 0 AND 23"
    where = f"{where} AND {hour_ok}" if where else f"WHERE {hour_ok}"
    sql = f"""
        SELECT
            {_WEEKDAY_SQL} AS weekday,
            CAST(crash_hour AS INTEGER) AS hour,
            {_TREND_MEASURES}
        FROM crashes
        {where}
        GROUP BY 1, 2
        ORDER BY 1, 2
    """
    cols, rows = run_query(sql, params)
    return [dict(zip(cols, r)) for r in rows]


def trend_by_factor(**kw: Any) -> dict[str, Any]:
    """For each available factor: crashes, deaths and cost with that factor,
    plus the totals they are shares of."""
    where, params = _trend_where(**kw)
    factors = available_factors()
    parts = [_TREND_MEASURES]
    for f in factors:
        cond = f["sql"]
        fid = f["id"]
        parts.append(
            f"""
        SUM(CASE WHEN {cond} THEN 1 ELSE 0 END) AS "{fid}__n_crashes",
        SUM(CASE WHEN {cond} THEN n_fatalities_person ELSE 0 END) AS "{fid}__deaths",
        SUM(CASE WHEN {cond} THEN n_injuries_person ELSE 0 END) AS "{fid}__injuries",
        SUM(CASE WHEN {cond} THEN cost_total ELSE 0 END) AS "{fid}__cost"
"""
        )
    sql = f"SELECT {','.join(parts)} FROM crashes {where}"
    cols, rows = run_query(sql, params)
    row = dict(zip(cols, rows[0])) if rows else {}
    totals = {k: row.get(k) or 0 for k in ("n_crashes", "deaths", "injuries", "cost")}
    out = []
    for f in factors:
        fid = f["id"]
        out.append(
            {
                "id": fid,
                "label": f["label"],
                **{k: row.get(f"{fid}__{k}") or 0 for k in ("n_crashes", "deaths", "injuries", "cost")},
            }
        )
    return {"totals": totals, "factors": out}


def trend_by_factor_month(**kw: Any) -> list[dict[str, Any]]:
    """Monthly cost, crashes and deaths for each available factor."""
    where, params = _trend_where(**kw)
    factors = available_factors()
    if not factors:
        return []
    selects = []
    for f in factors:
        cond = f["sql"]
        fid = f["id"]
        selects.append(
            f"""
        SUM(CASE WHEN {cond} THEN 1 ELSE 0 END) AS "{fid}__n_crashes",
        SUM(CASE WHEN {cond} THEN n_fatalities_person ELSE 0 END) AS "{fid}__deaths",
        SUM(CASE WHEN {cond} THEN cost_total ELSE 0 END) AS "{fid}__cost"
"""
        )
    sql = f"""
        SELECT strftime(CAST(crash_date AS DATE), '%Y-%m') AS month, {','.join(selects)}
        FROM crashes {where}
        GROUP BY 1 ORDER BY 1
    """
    cols, rows = run_query(sql, params)
    out = []
    for r in rows:
        rec = dict(zip(cols, r))
        for f in factors:
            fid = f["id"]
            out.append(
                {
                    "month": rec["month"],
                    "factor": fid,
                    "n_crashes": rec.get(f"{fid}__n_crashes") or 0,
                    "deaths": rec.get(f"{fid}__deaths") or 0,
                    "cost": rec.get(f"{fid}__cost") or 0,
                }
            )
    return out
