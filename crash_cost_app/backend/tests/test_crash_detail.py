"""/api/crash/{report_number}: the crash detail card's data, against the fixture."""

from __future__ import annotations

import pytest
from fastapi.testclient import TestClient

from app.config import CRASHES_PARQUET
from app.main import app

pytestmark = pytest.mark.skipif(
    not CRASHES_PARQUET.exists(), reason="data_cache missing: run make_fixture.py first"
)

client = TestClient(app)


def _one_crash(crash_type: str) -> dict:
    r = client.get(
        "/api/crashes",
        params={"west": -80, "south": 37, "east": -74, "north": 40, "crash_types": crash_type, "limit": 1},
    )
    assert r.status_code == 200, r.text
    return r.json()["points"][0]


@pytest.mark.parametrize("crash_type", ["fatal", "injury", "property_damage"])
def test_cost_breakdown_adds_up(crash_type):
    point = _one_crash(crash_type)
    r = client.get(f"/api/crash/{point['report_number']}")
    assert r.status_code == 200, r.text
    c = r.json()
    assert c["report_number"] == point["report_number"]
    assert c["crash_type"] == crash_type
    b = c["cost_breakdown"]
    # Same total as the map's dot.
    assert b["total"] == pytest.approx(point["cost_total"], rel=1e-6)
    # Economic + quality of life = comprehensive; the groups make up the economic cost.
    assert b["economic"] + b["quality_of_life"] == pytest.approx(b["total"], rel=0.01)
    assert sum(g["usd"] for g in b["groups"]) == pytest.approx(b["economic"], rel=0.01)
    assert [g["key"] for g in b["groups"]] == ["medical", "productivity", "property", "congestion", "admin_legal"]


def test_unknown_crash_is_404():
    assert client.get("/api/crash/NOPE-0").status_code == 404
