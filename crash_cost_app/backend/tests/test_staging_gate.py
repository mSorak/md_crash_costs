"""The staging password gate: only on when STAGING_PASSWORD is set; health stays open."""

import base64
import importlib

from fastapi.testclient import TestClient


def _client(monkeypatch, password):
    if password is None:
        monkeypatch.delenv("STAGING_PASSWORD", raising=False)
    else:
        monkeypatch.setenv("STAGING_PASSWORD", password)
    import app.main as m
    return TestClient(importlib.reload(m).app)


def test_production_has_no_gate(monkeypatch):
    c = _client(monkeypatch, None)
    r = c.get("/api/metadata")
    assert r.status_code == 200 and "X-Robots-Tag" not in r.headers


def test_staging_requires_password_but_not_for_health(monkeypatch):
    c = _client(monkeypatch, "s3cret")
    assert c.get("/api/health").status_code == 200
    r = c.get("/api/metadata")
    assert r.status_code == 401 and r.headers["X-Robots-Tag"].startswith("noindex")
    bad = base64.b64encode(b"x:wrong").decode()
    assert c.get("/api/metadata", headers={"Authorization": f"Basic {bad}"}).status_code == 401
    good = base64.b64encode(b"anyone:s3cret").decode()
    r = c.get("/api/metadata", headers={"Authorization": f"Basic {good}"})
    assert r.status_code == 200 and r.headers["X-Robots-Tag"].startswith("noindex")


def test_staging_sign_in_page_sets_cookie(monkeypatch):
    c = _client(monkeypatch, "s3cret")
    page = c.get("/?t=ytd", headers={"Accept": "text/html"})
    assert page.status_code == 401 and "WWW-Authenticate" not in page.headers
    assert 'type="password"' in page.text and 'value="/?t=ytd"' in page.text
    bad = c.post("/__staging/login", data={"password": "wrong", "next": "/"}, follow_redirects=False)
    assert bad.status_code == 401 and "didn" in bad.text and "staging_auth" not in bad.cookies
    ok = c.post("/__staging/login", data={"password": "s3cret", "next": "/?t=ytd"}, follow_redirects=False)
    assert ok.status_code == 303 and ok.headers["location"] == "/?t=ytd"
    assert c.get("/api/metadata").status_code == 200  # cookie now carried by the client


def test_staging_sign_in_rejects_offsite_redirect(monkeypatch):
    c = _client(monkeypatch, "s3cret")
    r = c.post("/__staging/login", data={"password": "s3cret", "next": "//evil.example/"}, follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/"
