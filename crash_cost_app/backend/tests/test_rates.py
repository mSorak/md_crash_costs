"""API checks against the synthetic fixture.

Run from crash_cost_app/:

    python backend/tests/fixture/make_fixture.py --out data_cache
    cd backend && python -m pytest tests
"""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.config import CRASHES_PARQUET
from app.main import app

pytestmark = pytest.mark.skipif(
    not CRASHES_PARQUET.exists(), reason="data_cache missing: run make_fixture.py first"
)

client = TestClient(app)
METRIC = "comprehensive_cost_per_capita"


def _state(**params):
    r = client.get("/api/summary/state", params={"metric": METRIC, **params})
    assert r.status_code == 200, r.text
    return r.json()["features"][0]


def test_metadata_has_release_fields():
    meta = client.get("/api/metadata").json()
    assert meta["data_through"]
    assert "provisional_from" in meta
    labels = {m["id"]: m["label"] for m in meta["metrics"]}
    assert "{usd}" not in "".join(labels.values())
    assert "per resident per year" in labels[METRIC]


def test_per_resident_rates_are_annualized():
    """A two-year window and a one-year window give similar per-year rates,
    while totals roughly double."""
    one = _state(date_from="2025-01-01", date_to="2025-12-31")
    two = _state(date_from="2024-01-01", date_to="2025-12-31")
    assert two["sum_cost_total"] > 1.7 * one["sum_cost_total"]
    assert two["value"] == pytest.approx(one["value"], rel=0.15)
    assert one["window_years"] == pytest.approx(365 / 365.25, rel=1e-3)


def test_window_is_clipped_to_data_coverage():
    meta = client.get("/api/metadata").json()
    far = _state(date_from="2020-01-01", date_to="2030-12-31")
    full = _state()
    assert far["window_years"] == pytest.approx(full["window_years"])
    assert meta["min_crash_date"] <= meta["data_through"]


def test_county_rates_use_the_same_window():
    r = client.get(
        "/api/summary/county",
        params={"metric": METRIC, "date_from": "2025-01-01", "date_to": "2025-12-31"},
    ).json()
    feat = next(f for f in r["features"] if f["population"])
    expected = feat["sum_cost_total"] / feat["population"] / feat["window_years"]
    assert feat["value"] == pytest.approx(expected)
