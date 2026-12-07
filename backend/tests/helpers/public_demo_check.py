"""Runs in its own process with WATTSON_PUBLIC_DEMO=1 (the mode is fixed at import). Exits non-zero on failure."""
import os
import sys
import tempfile
import time
from pathlib import Path

DATA = tempfile.mkdtemp(prefix="eg-pub-data-")
os.environ["ENERGENIUS_DATA_DIR"] = DATA
os.environ["ENERGENIUS_OUTPUT_DIR"] = tempfile.mkdtemp(prefix="eg-pub-out-")
os.environ["OLLAMA_ENABLED"] = "false"
os.environ["WATTSON_PUBLIC_DEMO"] = "1"
os.environ["ENERGENIUS_MAX_UPLOAD_MB"] = "2"
sys.path.insert(0, str(Path(__file__).resolve().parents[2]))
sys.path.insert(0, str(Path(__file__).resolve().parents[1]))

from fastapi.testclient import TestClient  # noqa: E402

from energenius import api as A, demo  # noqa: E402
from conftest import synthetic_hourly  # noqa: E402

assert demo.ENABLED
a = TestClient(A.app, base_url="https://testserver"); a.__enter__()
b = TestClient(A.app, base_url="https://testserver")

# no login anywhere: the first request works and gets an anonymous workspace cookie
r = a.get("/api/lifecycle")
assert r.status_code == 200 and r.json()["state"] == "no_dataset", r.text
sc = r.headers["set-cookie"].lower()
assert "wattson_ws=" in sc and "httponly" in sc and "secure" in sc and "samesite=lax" in sc, sc
assert a.get("/api/health").status_code == 200 and "set-cookie" not in a.get("/api/health").headers
assert a.get("/api/auth/login").status_code == 404
for p in ("/docs", "/openapi.json", "/"):
    assert a.get(p).status_code == 404, p
assert a.put("/api/ai/config", json={"think": True}).status_code == 403
assert a.get("/api/ai/diagnostics").status_code == 403
assert a.post("/api/ai/chat/stream", content=b"x" * 300_000, headers={"content-type": "application/json"}).status_code == 413
big = b"a,b\n" + b"1,2\n" * 700_000
assert a.post("/api/datasets/upload", files={"file": ("big.csv", big)}).status_code == 413

csv = synthetic_hourly(days=60, seed=3).to_csv(index=False).encode()
da = a.post("/api/datasets/upload", files={"file": ("a.csv", csv)}, data={"kind": "energy"}).json()
db = b.post("/api/datasets/upload", files={"file": ("b.csv", csv)}, data={"kind": "energy"}).json()
assert [d["name"] for d in a.get("/api/datasets").json()["datasets"]] == ["a.csv"]
assert [d["name"] for d in b.get("/api/datasets").json()["datasets"]] == ["b.csv"]
assert b.get(f"/api/datasets/{da['id']}/preview").status_code == 404
assert a.get("/api/lifecycle").json()["dataset"]["id"] == da["id"]
assert b.get("/api/lifecycle").json()["dataset"]["id"] == db["id"]

job = a.post("/api/analysis/run", json={"dataset_id": da["id"]}).json()["job_id"]
r = b.post("/api/analysis/run", json={"dataset_id": db["id"]})
assert r.status_code == 409 and "başqa istifadəçinin" in r.json()["detail"], r.text
assert b.get(f"/api/analysis/jobs/{job}").status_code == 404
assert b.post(f"/api/analysis/jobs/{job}/cancel").status_code == 404
assert b.get("/api/lifecycle").json()["state"] == "ready"           # B does not see A's job
t0 = time.time()
while a.get(f"/api/analysis/jobs/{job}").json()["status"] == "running":
    assert time.time() - t0 < 300
    time.sleep(0.5)
la = a.get("/api/lifecycle").json()
assert la["state"] == "completed", la
aid = la["analysis"]["analysis_id"]
for p in (f"/api/analysis/{aid}/summary", f"/api/analysis/{aid}/timeseries", f"/api/export/{aid}/xlsx",
          f"/api/analysis/{aid}/forecast"):
    assert a.get(p).status_code == 200, p
    assert b.get(p).status_code == 404, p
assert b.post(f"/api/analysis/{aid}/activate").status_code == 404
assert b.get("/api/lifecycle").json()["analysis"] is None
assert b.get("/api/analysis/active").json()["analysis"] is None
# B's own analysis can now run
assert b.post("/api/analysis/run", json={"dataset_id": db["id"]}).status_code == 200
# a visitor may delete their own dataset, never another's
assert b.delete(f"/api/datasets/{da['id']}").status_code == 404
eq = a.post("/api/datasets/upload", files={"file": ("x.csv", csv)}, data={"kind": "energy"}).json()
assert a.delete(f"/api/datasets/{eq['id']}").status_code == 200

# AI concurrency slots cannot leak
demo._ai_slots.clear()
slots = [demo._ai_acquire() for _ in range(demo.MAX_AI_CONCURRENT)]
assert all(s is not None for s in slots) and demo._ai_acquire() is None
for k in list(demo._ai_slots):
    demo._ai_slots[k] -= demo.AI_SLOT_TTL_S + 1
assert demo._ai_acquire() is not None
demo._ai_slots.clear()

# workspaces: one folder per visitor; stale ones are removed
data = Path(DATA) / "sessions"
assert len([d for d in data.iterdir() if d.is_dir()]) >= 2
old = data / ("0" * 32); (old / "uploads").mkdir(parents=True); (old / "x.txt").write_text("x")
os.utime(old / "x.txt", (time.time() - 10**6, time.time() - 10**6)); os.utime(old, (time.time() - 10**6, time.time() - 10**6))
assert demo.cleanup(data.parent, max_age_s=3600) >= 1 and not old.exists()
print("PUBLIC-DEMO-OK")
