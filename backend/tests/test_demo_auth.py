"""Public-demo protection: cookie login, Basic fallback, blocked admin endpoints, body limits, stream keep-alive."""
import asyncio
import base64

from fastapi import FastAPI
from fastapi.testclient import TestClient

PW = "test-pass-Zx81"


def _app(monkeypatch):
    # patch the module (restored after each test) so the real app imported by other tests stays unprotected
    import hashlib
    from energenius import demo
    monkeypatch.setattr(demo, "PASSWORD", PW)
    monkeypatch.setattr(demo, "ENABLED", True)
    monkeypatch.setattr(demo, "_KEY", hashlib.sha256(b"wattson-demo-session|" + PW.encode()).digest())
    monkeypatch.setattr(demo, "_fails", type(demo._fails)(demo._fails.default_factory))
    app = FastAPI()
    app.middleware("http")(demo.middleware)

    @app.get("/api/health")
    def health():
        return {"status": "ok"}

    @app.put("/api/ai/config")
    def cfg():
        return {"changed": True}

    @app.get("/api/ai/diagnostics")
    def diag():
        return {"entries": ["secret prompt"]}

    @app.delete("/api/datasets/{x}")
    def delete(x: str):
        return {"deleted": x}

    @app.post("/api/echo")
    def echo():
        return {"ok": True}

    return TestClient(app, base_url="https://demo.example")


def test_unauthenticated_requests_are_rejected(monkeypatch):
    c = _app(monkeypatch)
    for path in ("/api/health", "/docs", "/openapi.json", "/api/ai/diagnostics"):
        assert c.get(path).status_code == 401, path
    bad = base64.b64encode(b"jury:wrong").decode()
    assert c.get("/api/health", headers={"Authorization": f"Basic {bad}"}).status_code == 401


def test_cookie_login_flow(monkeypatch):
    c = _app(monkeypatch)
    page = c.get("/api/auth/login?next=/forecast")
    assert page.status_code == 200 and "Şifrə" in page.text and 'value="/forecast"' in page.text
    r = c.post("/api/auth/login", data={"password": "nope", "next": "/"}, follow_redirects=False)
    assert r.status_code == 401 and "wattson_demo" not in r.headers.get("set-cookie", "")
    r = c.post("/api/auth/login", data={"password": PW, "next": "//evil.example"}, follow_redirects=False)
    assert r.status_code == 303 and r.headers["location"] == "/"
    sc = r.headers["set-cookie"].lower()
    assert "httponly" in sc and "secure" in sc and "samesite=lax" in sc
    assert c.get("/api/health").json() == {"status": "ok"}
    assert c.get("/api/health").headers["cache-control"] == "no-store"
    assert c.get("/api/auth/status").json() == {"authenticated": True}


def test_basic_auth_and_tampered_cookie(monkeypatch):
    c = _app(monkeypatch)
    ok = base64.b64encode(f"anyone:{PW}".encode()).decode()
    assert c.get("/api/health", headers={"Authorization": f"Basic {ok}"}).status_code == 200
    c.cookies.set("wattson_demo", "9999999999.deadbeef")
    assert c.get("/api/health").status_code == 401


def test_admin_endpoints_blocked_and_body_limit(monkeypatch):
    c = _app(monkeypatch)
    h = {"Authorization": "Basic " + base64.b64encode(f"j:{PW}".encode()).decode()}
    assert c.put("/api/ai/config", headers=h).status_code == 403
    assert c.get("/api/ai/diagnostics", headers=h).status_code == 403
    assert c.delete("/api/datasets/20260101000000-abcdef", headers=h).status_code == 403
    assert c.post("/api/echo", headers=h, content=b"x" * (300 * 1024)).status_code == 413
    assert c.post("/api/echo", headers=h, json={}).status_code == 200


def test_login_rate_limit(monkeypatch):
    c = _app(monkeypatch)
    for _ in range(8):
        c.post("/api/auth/login", data={"password": "x"}, follow_redirects=False)
    r = c.post("/api/auth/login", data={"password": PW}, follow_redirects=False)
    assert r.status_code == 401 and "uğursuz" in r.text


def test_stream_heartbeat_pings_while_model_is_silent():
    from energenius.api import _heartbeat

    async def slow():
        yield "a\n"
        await asyncio.sleep(0.25)
        yield "b\n"

    async def collect():
        return [x async for x in _heartbeat(slow(), every=0.1)]

    out = asyncio.run(collect())
    assert out[0] == "a\n" and out[-1] == "b\n" and any("ping" in x for x in out[1:-1])
