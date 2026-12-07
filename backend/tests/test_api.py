import pytest
from fastapi.testclient import TestClient  # noqa: E402

from conftest import synthetic_hourly  # noqa: E402
from energenius.api import app  # noqa: E402

# entered once for the whole module: like the real server, one event loop stays alive, so analysis jobs (asyncio
# tasks on the server loop) keep running between requests, and the startup recovery hook runs
client = TestClient(app)
client.__enter__()


def test_health():
    assert client.get("/api/health").json()["status"] == "ok"


def test_upload_validation():
    assert client.post("/api/datasets/upload", files={"file": ("x.exe", b"MZ")}, data={"kind": "energy"}).status_code == 415
    assert client.post("/api/datasets/upload", files={"file": ("x.xlsx", b"not a zip")}, data={"kind": "energy"}).status_code == 400
    assert client.post("/api/datasets/upload", files={"file": ("x.csv", b"")}, data={"kind": "energy"}).status_code == 400


def test_bad_ids_rejected():
    assert client.get("/api/findings/not-an-id").status_code == 400


def test_ai_disabled_returns_deterministic_fallback():
    r = client.post("/api/ai/chat", json={"messages": [{"role": "user", "content": "Salam"}]}).json()
    assert r["ok"] is False and r["source"] == "deterministic"
    assert r["answer"]["answer_az"]


def test_fallback_with_real_result_shape():
    import glob
    import json
    from pathlib import Path

    from energenius.ai.context import build_context, fallback_answer
    runs = sorted(glob.glob(str(Path(__file__).resolve().parents[2] / "outputs" / "*" / "result.json")))
    if not runs:
        pytest.skip("no stored analysis")
    res = json.loads(Path(runs[-1]).read_text(encoding="utf-8"))
    for q in ("Ən böyük israf harada?", "İyul ayında nə qədər?", "salam", "7-ci mərtəbənin temperaturu"):
        assert fallback_answer(q, build_context(q, res, "/dashboard", None))["answer_az"]


@pytest.mark.slow
def test_full_analysis_through_api():
    import time
    csv = synthetic_hourly(days=150).to_csv(index=False).encode()
    up = client.post("/api/datasets/upload", files={"file": ("syn.csv", csv)}, data={"kind": "energy"}).json()
    assert up["ok"]
    job = client.post("/api/analysis/run", json={"dataset_id": up["id"]}).json()["job_id"]
    for _ in range(600):
        j = client.get(f"/api/analysis/jobs/{job}").json()
        if j["status"] != "running":
            break
        time.sleep(0.5)
    assert j["status"] == "done", j.get("error")
    aid = j["analysis_id"]
    off = client.get(f"/api/export/{aid}/official").json()
    assert off["errors"] == [] and len(off["rows"]) <= 25
    assert client.get(f"/api/export/{aid}/xlsx").status_code == 200
    assert client.get(f"/api/export/{aid}/csv").status_code == 200
