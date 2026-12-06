"""Factor filters and the /api/timeseries endpoint, against the fixture."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.config import CRASHES_PARQUET
from app.main import app

pytestmark = pytest.mark.skipif(
    not CRASHES_PARQUET.exists(), reason="data_cache missing: run make_fixture.py first"
)

client = TestClient(app)
YEAR = {"date_from": "2025-01-01", "date_to": "2025-12-31"}


def _get(path, **params):
    r = client.get(path, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def test_metadata_lists_factors():
    ids = {f["id"] for f in _get("/api/metadata")["factors"]}
    assert {"impaired", "dark", "hit_and_run"} <= ids


def test_factor_filter_narrows_and_unknown_factor_is_ignored():
    all_ = _get("/api/summary/state", **YEAR)["features"][0]["n_crashes"]
    imp = _get("/api/summary/state", factors="impaired", **YEAR)["features"][0]["n_crashes"]
    both = _get("/api/summary/state", factors="impaired,dark", **YEAR)["features"][0]["n_crashes"]
    bogus = _get("/api/summary/state", factors="not_a_factor", **YEAR)["features"][0]["n_crashes"]
    assert 0 < both <= imp < all_
    assert bogus == all_


def test_month_series_sums_to_window_total():
    total = _get("/api/summary/state", **YEAR)["features"][0]
    ts = _get("/api/timeseries", by="month", **YEAR)
    assert [r["month"] for r in ts["rows"]] == [f"2025-{m:02d}" for m in range(1, 13)]
    assert sum(r["n_crashes"] for r in ts["rows"]) == total["n_crashes"]
    assert ts["population"] and ts["window_years"]


def test_geography_and_hour_weekday():
    county = _get("/api/geo/county")["features"][0]["properties"]["GEOID"]
    ts = _get("/api/timeseries", by="hour_weekday", level="county", geoid=county, **YEAR)
    assert ts["rows"]
    assert all(1 <= r["weekday"] <= 7 and 0 <= r["hour"] <= 23 for r in ts["rows"])
    state = _get("/api/timeseries", by="hour_weekday", **YEAR)
    assert sum(r["n_crashes"] for r in ts["rows"]) < sum(r["n_crashes"] for r in state["rows"])


def test_factor_shares():
    out = _get("/api/timeseries", by="factor", **YEAR)["rows"]
    totals = out["totals"]
    for f in out["factors"]:
        assert 0 <= f["n_crashes"] <= totals["n_crashes"]
        assert 0 <= f["cost"] <= totals["cost"] + 1


def test_bad_requests():
    assert client.get("/api/timeseries", params={"by": "nope"}).status_code == 400
    assert client.get("/api/timeseries", params={"level": "county"}).status_code == 400
