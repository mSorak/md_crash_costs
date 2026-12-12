"""FastAPI entry point for the crash-cost web app."""

from __future__ import annotations

import base64
import hashlib
import hmac
import html
import os
from datetime import date
from typing import Any
from urllib.parse import parse_qs

import orjson
from fastapi import FastAPI, HTTPException, Query, Request, Response
from fastapi.middleware.cors import CORSMiddleware
from fastapi.middleware.gzip import GZipMiddleware
from fastapi.responses import HTMLResponse, ORJSONResponse, PlainTextResponse, RedirectResponse
from fastapi.staticfiles import StaticFiles

from . import data as data_module
from . import report as report_module
from .config import DEV_ORIGINS, FRONTEND_DIST
from .metrics import (
    DEFAULT_METRIC_ID,
    METRICS,
    METRICS_BY_ID,
    MetricDef,
    compute_metric_value,
    usd_label,
)

app = FastAPI(title="Crash Cost App", default_response_class=ORJSONResponse)

# Staging: password gate and no indexing, switched on by the STAGING_PASSWORD env var (a Fly secret on the
# staging app only). Production never sets it. /api/health stays open for Fly's health checks.
# Two ways in: HTTP Basic auth (scripts, curl) or a sign-in page that sets a cookie. Page requests get the
# sign-in page rather than a Basic-auth prompt, because some browsers (the Claude app's built-in one) can't
# show that prompt.
_STAGING_PASSWORD = os.environ.get("STAGING_PASSWORD")
_STAGING_COOKIE = "staging_auth"
_STAGING_LOGIN_PATH = "/__staging/login"
_NOINDEX = {"X-Robots-Tag": "noindex, nofollow"}


def _staging_token(password: str) -> str:
    return hmac.new(password.encode(), b"crash-cost-md staging", hashlib.sha256).hexdigest()


def _safe_next(value: str) -> str:
    return value if value.startswith("/") and not value.startswith("//") and "\\" not in value else "/"


def _staging_login_page(next_path: str, failed: bool = False) -> str:
    err = '<p class="err">That password didn\'t work.</p>' if failed else ""
    return f"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow">
<title>Staging sign-in</title><style>
body{{font-family:system-ui,sans-serif;background:#f5f5f4;color:#1c1917;display:grid;place-items:center;min-height:100vh;margin:0}}
form{{background:#fff;padding:28px 32px;border-radius:8px;box-shadow:0 1px 4px #0002;width:min(320px,90vw)}}
h1{{font-size:18px;margin:0 0 4px}}p{{font-size:14px;color:#57534e;margin:0 0 16px}}.err{{color:#b91c1c}}
input{{width:100%;box-sizing:border-box;padding:8px;font-size:15px;margin-bottom:12px}}
button{{padding:8px 16px;font-size:15px}}</style></head><body>
<form method="post" action="{_STAGING_LOGIN_PATH}"><h1>Maryland crash costs: staging</h1>
<p>Test site. Enter the staging password.</p>{err}
<input type="hidden" name="next" value="{html.escape(next_path, quote=True)}">
<input type="password" name="password" aria-label="Password" autocomplete="current-password" autofocus>
<button type="submit">Sign in</button></form></body></html>"""


if _STAGING_PASSWORD:
    @app.middleware("http")
    async def _staging_gate(request: Request, call_next):
        path = request.url.path
        if path == _STAGING_LOGIN_PATH and request.method == "POST":
            form = parse_qs((await request.body()).decode("utf-8", "replace"))
            pw = form.get("password", [""])[0]
            next_path = _safe_next(form.get("next", ["/"])[0])
            if not hmac.compare_digest(pw.encode(), _STAGING_PASSWORD.encode()):
                return HTMLResponse(_staging_login_page(next_path, failed=True), status_code=401, headers=_NOINDEX)
            resp = RedirectResponse(next_path, status_code=303, headers=_NOINDEX)
            resp.set_cookie(_STAGING_COOKIE, _staging_token(_STAGING_PASSWORD), max_age=30 * 24 * 3600,
                            httponly=True, secure=request.headers.get("x-forwarded-proto", request.url.scheme) == "https", samesite="lax")
            return resp
        if path != "/api/health":
            ok = hmac.compare_digest(request.cookies.get(_STAGING_COOKIE, ""), _staging_token(_STAGING_PASSWORD))
            auth = request.headers.get("authorization", "")
            if not ok and auth.lower().startswith("basic "):
                try:
                    _user, _, pw = base64.b64decode(auth[6:]).decode().partition(":")
                    ok = hmac.compare_digest(pw.encode(), _STAGING_PASSWORD.encode())
                except (ValueError, UnicodeDecodeError):
                    ok = False
            if not ok:
                if request.method == "GET" and "text/html" in request.headers.get("accept", ""):
                    next_path = _safe_next(path + (f"?{request.url.query}" if request.url.query else ""))
                    return HTMLResponse(_staging_login_page(next_path), status_code=401, headers=_NOINDEX)
                return PlainTextResponse("Staging site: password required.", status_code=401,
                                         headers={"WWW-Authenticate": 'Basic realm="crash-cost-md staging"',
                                                  **_NOINDEX})
        response = await call_next(request)
        response.headers["X-Robots-Tag"] = "noindex, nofollow"
        return response

app.add_middleware(
    CORSMiddleware,
    allow_origins=DEV_ORIGINS,
    allow_credentials=False,
    allow_methods=["GET"],
    allow_headers=["*"],
)
app.add_middleware(GZipMiddleware, minimum_size=1024)


def _parse_csv_ints(value: str | None) -> list[int]:
    if not value:
        return []
    return [int(v) for v in value.split(",") if v.strip()]


def _parse_csv_strs(value: str | None) -> list[str]:
    if not value:
        return []
    return [v.strip() for v in value.split(",") if v.strip()]


def _data_through(meta: dict[str, Any]) -> str | None:
    """Last day covered by the release (falls back to the newest crash date)."""
    return meta.get("data_through") or meta.get("max_crash_date")


def _window_years(
    date_from: str | None, date_to: str | None, years: list[int] | None = None
) -> float | None:
    """Length of the selected window in years, clipped to the data's coverage.

    Per-resident metrics are divided by this so they read as annual averages.
    """
    meta = data_module.load_meta()
    lo_s, hi_s = meta.get("min_crash_date"), _data_through(meta)
    if not lo_s or not hi_s:
        return None
    lo, hi = date.fromisoformat(lo_s), date.fromisoformat(hi_s)
    if date_from and date_to:
        start = max(date.fromisoformat(date_from), lo)
        end = min(date.fromisoformat(date_to), hi)
        days = (end - start).days + 1
    elif years:
        days = 0
        for y in set(years):
            start = max(date(y, 1, 1), lo)
            end = min(date(y, 12, 31), hi)
            days += max((end - start).days + 1, 0)
    else:
        days = (hi - lo).days + 1
    if days <= 0:
        return None
    return days / 365.25


# Default aggregate row when a geography has no crashes under the active filters.
_ZERO_AGG: dict[str, Any] = {
    "n_crashes": 0,
    "n_fatal": 0,
    "n_injury": 0,
    "n_property_damage": 0,
    "sum_cost_total": 0.0,
    "sum_cost_medical": 0.0,
    "sum_cost_ems": 0.0,
    "sum_cost_marketprod": 0.0,
    "sum_cost_householdprod": 0.0,
    "sum_cost_insuranceadmin": 0.0,
    "sum_cost_workplacecosts": 0.0,
    "sum_cost_legalcosts": 0.0,
    "sum_cost_congestion": 0.0,
    "sum_cost_propdamage": 0.0,
    "sum_cost_cong_propdamage": 0.0,
    "sum_cost_total_economic": 0.0,
    "sum_cost_qalys": 0.0,
    "sum_cost_totalcomp": 0.0,
    "sum_occupants": 0,
    "sum_nonmotorists": 0,
    "sum_vehicles": 0,
    "sum_fatalities_person": 0,
    "sum_injuries_person": 0,
}


def _summary_features_for_level(
    level: str,
    metric_def: MetricDef,
    rows: list[dict[str, Any]],
    geo_props: dict[str, dict[str, float | None]],
    window_years: float | None = None,
) -> list[dict[str, Any]]:
    """One feature per GeoJSON polygon, with zero-filled rows where filters match no crashes."""
    rows_by_geoid = {str(r["geoid"]): r for r in rows if r.get("geoid") is not None}
    gj = orjson.loads(data_module.load_geojson_raw(level))
    features: list[dict[str, Any]] = []
    for feat in gj.get("features", []):
        props = feat.get("properties", {})
        geoid = props.get("GEOID")
        if geoid is None:
            continue
        gid = str(geoid)
        row = rows_by_geoid.get(gid, {**_ZERO_AGG, "geoid": gid})
        extras = geo_props.get(gid) or {}
        row_merged = {**row, **extras, "window_years": window_years}
        value = compute_metric_value(metric_def, row_merged)
        features.append({"geoid": gid, "value": value, **row_merged})
    return features


@app.get("/api/health")
def health() -> dict[str, Any]:
    try:
        meta = data_module.load_meta()
    except Exception as exc:
        return {"ok": False, "error": str(exc)}
    return {"ok": True, "n_crashes": meta.get("n_crashes"), "years": meta.get("years"),
            "release_id": meta.get("release_id"), "data_through": meta.get("data_through"),
            "is_fixture": bool(meta.get("is_fixture", False))}


@app.get("/api/metadata")
def metadata() -> dict[str, Any]:
    meta = data_module.load_meta()
    return {
        "years": meta.get("years", []),
        "months": meta.get("months", list(range(1, 13))),
        "crash_types": meta.get("crash_types", []),
        "cost_components": meta.get("cost_components", []),
        "min_crash_date": meta.get("min_crash_date"),
        "max_crash_date": meta.get("max_crash_date"),
        "data_through": _data_through(meta),
        "provisional_from": meta.get("provisional_from"),
        "retrieved_at": meta.get("retrieved_at"),
        "release_id": meta.get("release_id"),
        "usd_year": meta.get("usd_year", 2025),
        "is_fixture": bool(meta.get("is_fixture", False)),
        "metrics": [
            {
                "id": m.id,
                "label": usd_label(m.label, meta.get("usd_year", 2025)),
                "format": m.format,
                "denominator": m.denominator,
                "rate_per": m.rate_per,
                "description": m.description,
            }
            for m in METRICS
        ],
        "factors": [
            {"id": f["id"], "label": f["label"]} for f in data_module.available_factors()
        ],
        "default_metric": DEFAULT_METRIC_ID,
        "levels": ["county", "place", "tract"],
    }


@app.get("/api/geo/{level}")
def geo(level: str) -> Response:
    if level not in ("county", "place", "tract"):
        raise HTTPException(404, f"unknown level: {level}")
    try:
        geojson = data_module.load_geojson_raw(level)
    except FileNotFoundError as exc:
        raise HTTPException(503, str(exc))
    return Response(
        content=geojson,
        media_type="application/geo+json",
        headers={"Cache-Control": "public, max-age=3600"},
    )


@app.get("/api/summary/state")
def summary_state(
    metric: str = Query(DEFAULT_METRIC_ID),
    years: str | None = Query(None),
    months: str | None = Query(None),
    crash_types: str | None = Query(None),
    date_from: str | None = Query(None, description="ISO date YYYY-MM-DD; use with date_to"),
    date_to: str | None = Query(None, description="ISO date YYYY-MM-DD"),
    nonmotorist: bool = Query(False, description="If true, only crashes with a non-motorist involved"),
    factors: str | None = Query(None, description="Comma-separated factor ids; all must apply"),
) -> dict[str, Any]:
    metric_def = METRICS_BY_ID.get(metric)
    if metric_def is None:
        raise HTTPException(400, f"unknown metric: {metric}")

    year_list = _parse_csv_ints(years)
    month_list = _parse_csv_ints(months)
    type_list = _parse_csv_strs(crash_types)
    date_from_s = date_from.strip() if date_from else None
    date_to_s = date_to.strip() if date_to else None
    if (date_from_s or date_to_s) and not (date_from_s and date_to_s):
        raise HTTPException(400, "date_from and date_to must both be set, or both omitted")

    row = data_module.aggregate_state(
        year_list,
        month_list,
        type_list,
        date_from=date_from_s,
        date_to=date_to_s,
        nonmotorist_only=nonmotorist,
        factors=_parse_csv_strs(factors),
    )
    if row is None:
        features: list[dict[str, Any]] = []
    else:
        county_props = _load_geo_props("county")
        census = _state_census_from_counties(county_props)
        row_merged = {
            **row,
            **census,
            "geoid": str(row["geoid"]),
            "window_years": _window_years(date_from_s, date_to_s, year_list),
        }
        value = compute_metric_value(metric_def, row_merged)
        features = [{"geoid": row_merged["geoid"], "value": value, **row_merged}]

    return {
        "level": "state",
        "metric": metric_def.id,
        "filters": {
            "years": year_list,
            "months": month_list,
            "crash_types": type_list,
            "date_from": date_from_s,
            "date_to": date_to_s,
            "nonmotorist": nonmotorist,
            "factors": _parse_csv_strs(factors),
        },
        "features": features,
    }


@app.get("/api/summary/{level}")
def summary(
    level: str,
    metric: str = Query(DEFAULT_METRIC_ID),
    years: str | None = Query(None),
    months: str | None = Query(None),
    crash_types: str | None = Query(None),
    date_from: str | None = Query(None, description="ISO date YYYY-MM-DD; use with date_to"),
    date_to: str | None = Query(None, description="ISO date YYYY-MM-DD"),
    nonmotorist: bool = Query(False, description="If true, only crashes with a non-motorist involved"),
    factors: str | None = Query(None, description="Comma-separated factor ids; all must apply"),
) -> dict[str, Any]:
    if level not in ("county", "place", "tract"):
        raise HTTPException(404, f"unknown level: {level}")
    metric_def = METRICS_BY_ID.get(metric)
    if metric_def is None:
        raise HTTPException(400, f"unknown metric: {metric}")

    year_list = _parse_csv_ints(years)
    month_list = _parse_csv_ints(months)
    type_list = _parse_csv_strs(crash_types)
    date_from_s = date_from.strip() if date_from else None
    date_to_s = date_to.strip() if date_to else None
    if (date_from_s or date_to_s) and not (date_from_s and date_to_s):
        raise HTTPException(400, "date_from and date_to must both be set, or both omitted")

    rows = data_module.aggregate_by_geo(
        level,
        year_list,
        month_list,
        type_list,
        date_from=date_from_s,
        date_to=date_to_s,
        nonmotorist_only=nonmotorist,
        factors=_parse_csv_strs(factors),
    )

    geo_props = _load_geo_props(level)
    features = _summary_features_for_level(
        level, metric_def, rows, geo_props, _window_years(date_from_s, date_to_s, year_list)
    )

    return {
        "level": level,
        "metric": metric_def.id,
        "filters": {
            "years": year_list,
            "months": month_list,
            "crash_types": type_list,
            "date_from": date_from_s,
            "date_to": date_to_s,
            "nonmotorist": nonmotorist,
            "factors": _parse_csv_strs(factors),
        },
        "features": features,
    }


@app.get("/api/crashes")
def crashes(
    west: float = Query(...),
    south: float = Query(...),
    east: float = Query(...),
    north: float = Query(...),
    years: str | None = Query(None),
    months: str | None = Query(None),
    crash_types: str | None = Query(None),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    nonmotorist: bool = Query(False),
    limit: int = Query(50_000, ge=1, le=250_000),
    factors: str | None = Query(None),
) -> dict[str, Any]:
    date_from_s = date_from.strip() if date_from else None
    date_to_s = date_to.strip() if date_to else None
    if (date_from_s or date_to_s) and not (date_from_s and date_to_s):
        raise HTTPException(400, "date_from and date_to must both be set, or both omitted")
    points = data_module.fetch_crashes_in_bbox(
        west=west,
        south=south,
        east=east,
        north=north,
        years=_parse_csv_ints(years),
        months=_parse_csv_ints(months),
        crash_types=_parse_csv_strs(crash_types),
        date_from=date_from_s,
        date_to=date_to_s,
        nonmotorist_only=nonmotorist,
        limit=limit,
        factors=_parse_csv_strs(factors),
    )
    return {"count": len(points), "limit": limit, "points": points}


@app.get("/api/crash/{report_number}")
def crash(report_number: str) -> dict[str, Any]:
    """One crash for the detail card, with its cost broken down."""
    row = data_module.fetch_crash(report_number)
    if row is None:
        raise HTTPException(404, f"no crash {report_number}")
    return row


TREND_KINDS = ("month", "hour_weekday", "factor", "factor_month")


@app.get("/api/timeseries")
def timeseries(
    by: str = Query("month", description="month | hour_weekday | factor | factor_month"),
    level: str = Query("state"),
    geoid: str | None = Query(None),
    crash_types: str | None = Query(None),
    date_from: str | None = Query(None),
    date_to: str | None = Query(None),
    nonmotorist: bool = Query(False),
    factors: str | None = Query(None),
) -> dict[str, Any]:
    """Aggregates for the Trends tab, for one geography and the active filters."""
    if by not in TREND_KINDS:
        raise HTTPException(400, f"by must be one of {', '.join(TREND_KINDS)}")
    if level not in ("state", "county", "place", "tract"):
        raise HTTPException(404, f"unknown level: {level}")
    if level != "state" and not geoid:
        raise HTTPException(400, "geoid is required unless level=state")
    date_from_s = date_from.strip() if date_from else None
    date_to_s = date_to.strip() if date_to else None
    if (date_from_s or date_to_s) and not (date_from_s and date_to_s):
        raise HTTPException(400, "date_from and date_to must both be set, or both omitted")

    kw = dict(
        level=level,
        geoid=geoid,
        crash_types=_parse_csv_strs(crash_types),
        date_from=date_from_s,
        date_to=date_to_s,
        nonmotorist_only=nonmotorist,
        factors=_parse_csv_strs(factors),
    )
    if by == "month":
        rows: Any = data_module.trend_by_month(**kw)
    elif by == "hour_weekday":
        rows = data_module.trend_by_hour_weekday(**kw)
    elif by == "factor":
        rows = data_module.trend_by_factor(**kw)
    else:
        rows = data_module.trend_by_factor_month(**kw)

    if level == "state":
        population = _state_census_from_counties(_load_geo_props("county"))["population"]
    else:
        population = (_load_geo_props(level).get(str(geoid)) or {}).get("population")

    return {
        "by": by,
        "level": level,
        "geoid": geoid,
        "population": population,
        "window_years": _window_years(date_from_s, date_to_s),
        "rows": rows,
    }


@app.get("/api/report")
def report(
    level: str = Query("state", description="state | county | place | tract"),
    geoid: str | None = Query(None),
) -> dict[str, Any]:
    """The one-page geography report: fixed measures, not the map's filters."""
    if level not in ("state", "county", "place", "tract"):
        raise HTTPException(404, f"unknown level: {level}")
    if level != "state" and not geoid:
        raise HTTPException(400, "geoid is required unless level=state")
    try:
        return report_module.build_report(level, geoid, _load_geo_props)
    except KeyError:
        raise HTTPException(404, f"no {level} with GEOID {geoid}")


def _state_census_from_counties(
    county_props: dict[str, dict[str, float | None]],
) -> dict[str, float | None]:
    """Population-weighted statewide census fields from county GeoJSON props."""
    pop_total = 0.0
    vpp_weighted = 0.0
    p0_weighted = 0.0
    for props in county_props.values():
        pop = props.get("population")
        if not isinstance(pop, (int, float)) or pop <= 0:
            continue
        pop_total += float(pop)
        vpp = props.get("vehicles_per_person")
        if isinstance(vpp, (int, float)):
            vpp_weighted += float(vpp) * float(pop)
        p0 = props.get("pct_hh_no_vehicle")
        if isinstance(p0, (int, float)):
            p0_weighted += float(p0) * float(pop)
    if pop_total <= 0:
        return {"population": None, "vehicles_per_person": None, "pct_hh_no_vehicle": None}
    return {
        "population": pop_total,
        "vehicles_per_person": vpp_weighted / pop_total,
        "pct_hh_no_vehicle": p0_weighted / pop_total,
    }


def _load_geo_props(level: str) -> dict[str, dict[str, float | None]]:
    """Population + census vehicle fields from prepared GeoJSON properties."""
    cache_key = f"_geo_props_{level}"
    cached = getattr(_load_geo_props, cache_key, None)
    if cached is not None:
        return cached
    raw = data_module.load_geojson_raw(level)
    gj = orjson.loads(raw)
    out: dict[str, dict[str, float | None]] = {}
    for feat in gj.get("features", []):
        props = feat.get("properties", {})
        geoid = props.get("GEOID")
        if geoid is None:
            continue
        gid = str(geoid)

        def num(v: object) -> float | None:
            return v if isinstance(v, (int, float)) else None

        out[gid] = {
            "population": num(props.get("population")),
            "vehicles_per_person": num(props.get("vehicles_per_person")),
            "pct_hh_no_vehicle": num(props.get("pct_hh_no_vehicle")),
        }
    setattr(_load_geo_props, cache_key, out)
    return out


if FRONTEND_DIST.exists():
    app.mount(
        "/",
        StaticFiles(directory=str(FRONTEND_DIST), html=True),
        name="frontend",
    )
