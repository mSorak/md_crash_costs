"""The /api/report endpoint and Baltimore neighborhoods in the place layer, against the fixture."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.config import CRASHES_PARQUET
from app.main import app

pytestmark = pytest.mark.skipif(
    not CRASHES_PARQUET.exists(), reason="data_cache missing: run make_fixture.py first"
)

client = TestClient(app)


def _get(path, **params):
    r = client.get(path, params=params)
    assert r.status_code == 200, r.text
    return r.json()


def _neighborhood_ids():
    feats = _get("/api/geo/place")["features"]
    return [f["properties"]["GEOID"] for f in feats if f["properties"].get("kind") == "neighborhood"]


def test_neighborhoods_are_places_with_their_own_summaries():
    ids = _neighborhood_ids()
    assert ids and all(i.startswith("nsa-") for i in ids)
    by_id = {f["geoid"]: f for f in _get("/api/summary/place")["features"]}
    assert all(i in by_id for i in ids)
    # Neighborhood crashes add up to the city's (the fixture city has no census places).
    city = _get("/api/summary/county")["features"]
    city_n = next(f["n_crashes"] for f in city if f["geoid"] == "24510")
    assert sum(by_id[i]["n_crashes"] for i in ids) == city_n
    ts = _get("/api/timeseries", by="month", level="place", geoid=ids[0])
    assert ts["population"] and ts["rows"]


def test_neighborhood_report_compares_with_city_and_state():
    gid = _neighborhood_ids()[0]
    rep = _get("/api/report", level="place", geoid=gid)
    assert rep["geo"]["kind"] == "neighborhood"
    assert rep["geo"]["county_geoid"] == "24510"
    assert [c["role"] for c in rep["compare"]] == ["self", "county", "state"]
    assert rep["compare"][1]["name"] == "Baltimore City"
    me = rep["compare"][0]["last12"]
    assert me["n_crashes"] > 0 and me["cost_per_resident_year"] > 0
    assert me["nm_crashes"] <= me["n_crashes"]
    assert rep["geo"]["geometry"]["type"] in ("Polygon", "MultiPolygon")


def test_report_windows_and_totals_are_consistent():
    rep = _get("/api/report", level="state")
    w = rep["windows"]
    assert w["last12"]["to"] == w["trend"]["to"] == rep["release"]["data_through"]
    assert w["trend"]["from"] <= w["last12"]["from"]
    trend = rep["compare"][0]["trend"]
    assert sum(r["n_crashes"] for r in rep["months"]) == trend["n_crashes"]
    assert len(rep["compare"]) == 1  # Maryland compares with nothing


def test_report_place_finds_its_county_and_tract_uses_geoid():
    place = next(f for f in _get("/api/geo/place")["features"] if f["properties"].get("kind") != "neighborhood")
    rep = _get("/api/report", level="place", geoid=place["properties"]["GEOID"])
    assert rep["geo"]["kind"] == "place" and rep["geo"]["county_geoid"]
    tract = _get("/api/geo/tract")["features"][0]["properties"]["GEOID"]
    assert _get("/api/report", level="tract", geoid=tract)["geo"]["county_geoid"] == tract[:5]


def test_report_errors():
    assert client.get("/api/report", params={"level": "place", "geoid": "nope"}).status_code == 404
    assert client.get("/api/report", params={"level": "place"}).status_code == 400
    assert client.get("/api/report", params={"level": "planet"}).status_code == 404


def test_receipt_lines_add_up_to_the_total():
    rep = _get("/api/report", level="place", geoid=_neighborhood_ids()[0])
    m = rep["compare"][0]["last12"]
    items = sum(m[line["key"]] for line in rep["receipt_lines"])
    assert abs(items - m["c_economic"]) <= 1e-4 * m["cost"] + 1
    assert abs(m["c_economic"] + m["c_quality_of_life"] - m["cost"]) <= 1e-4 * m["cost"] + 1
    per = m["c_per_resident_year"]
    assert abs(per["c_economic"] + per["c_quality_of_life"] - m["cost_per_resident_year"]) < 0.01


def test_roads_leave_out_placeholder_names():
    rep = _get("/api/report", level="state")
    names = [r["road"] for r in rep["roads"]["rows"]]
    assert names and "NO NAME" not in names
    assert 0 < rep["roads"]["unnamed_cost_share"] < 1
