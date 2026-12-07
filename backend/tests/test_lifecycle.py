"""Dataset-driven lifecycle: nothing analytical is shown without a completed analysis of the current dataset."""
import json
import time

import pytest
from fastapi.testclient import TestClient  # noqa: E402

from energenius import api as A  # noqa: E402
from tests.conftest import synthetic_hourly  # noqa: E402

client = TestClient(A.app)
client.__enter__()


def _reset():
    A.STATE_FILE.write_text("{}", encoding="utf-8")
    A.jobs.clear()


def _upload(days: int, seed: int = 0, name: str = "bina.csv") -> dict:
    csv = synthetic_hourly(days=days, seed=seed).to_csv(index=False).encode()
    r = client.post("/api/datasets/upload", files={"file": (name, csv)}, data={"kind": "energy"})
    assert r.status_code == 200, r.text
    return r.json()


def _run(ds: str, cancel_after: float | None = None) -> dict:
    job = client.post("/api/analysis/run", json={"dataset_id": ds}).json()["job_id"]
    t0 = time.time()
    while True:
        if cancel_after is not None and time.time() - t0 > cancel_after:
            client.post(f"/api/analysis/jobs/{job}/cancel")
            cancel_after = None
        j = client.get(f"/api/analysis/jobs/{job}").json()
        if j["status"] != "running":
            return j
        assert time.time() - t0 < 600
        time.sleep(0.3)


def test_fresh_app_has_no_analytical_results():
    _reset()
    lc = client.get("/api/lifecycle").json()
    assert lc["state"] == "no_dataset" and lc["analysis"] is None and lc["dataset"] is None
    assert client.get("/api/analysis/active").json() == {"analysis": None}
    assert client.post("/api/simulation/run", json={}).status_code == 409       # no invented operating conditions
    assert client.get("/api/findings/EV-ABCDEF-01").status_code == 404
    assert client.get("/api/validation").json()["synthetic"] is None


def test_invalid_upload_is_rejected_and_changes_nothing():
    _reset()
    r = client.post("/api/datasets/upload", files={"file": ("x.exe", b"MZ...")}, data={"kind": "energy"})
    assert r.status_code == 415
    assert client.get("/api/lifecycle").json()["state"] == "no_dataset"


@pytest.mark.slow
def test_full_lifecycle_isolation_and_history():
    _reset()
    a = _upload(60, seed=1, name="birinci.csv")
    assert client.get("/api/lifecycle").json()["state"] == "ready"
    j = _run(a["id"])
    assert j["status"] == "done", j.get("error")
    assert j["stages"]["interpret"]["status"] == "done" and j["stages"]["finalize"]["status"] == "done"
    lc = client.get("/api/lifecycle").json()
    assert lc["state"] == "completed" and lc["analysis"]["analysis_id"] == j["analysis_id"]
    assert lc["analysis"]["dataset_fingerprint"] == a["preview"]["fingerprint"] and lc["analysis"]["config_hash"]
    run_dir = A.RUNS / j["analysis_id"]
    man = json.loads((run_dir / "manifest.json").read_text(encoding="utf-8"))
    assert man["status"] == "completed" and man["dataset_fingerprint"] == a["preview"]["fingerprint"]
    # the model is disabled in tests: the analysis still completes, the interpretation is honestly "unavailable"
    assert client.get(f"/api/analysis/{j['analysis_id']}/interpretation").json()["status"] == "unavailable"
    assert not any(A.STAGING.glob("*")) if A.STAGING.exists() else True
    first = j["analysis_id"]
    # the forecast is fitted on this dataset during the analysis and belongs to it
    assert j["stages"]["forecast"]["status"] == "done"
    fc = client.get(f"/api/analysis/{first}/forecast").json()
    assert fc["status"] == "ok" and fc["analysis_id"] == first and fc["dataset_fingerprint"] == a["preview"]["fingerprint"]
    assert fc["uses_weather"] is False and len(fc["hourly"]["forecast"]) == fc["horizon_days"] * 24
    assert (run_dir / "forecast.json").exists()

    # a second dataset with different values: the first analysis is no longer presented as the current result
    b = _upload(60, seed=2, name="ikinci.csv")
    lc = client.get("/api/lifecycle").json()
    assert lc["state"] == "ready" and lc["analysis"] is None and lc["dataset"]["id"] == b["id"]
    assert client.get("/api/analysis/active").json() == {"analysis": None}
    j2 = _run(b["id"])
    assert j2["status"] == "done"
    act = client.get("/api/analysis/active").json()["analysis"]
    assert act["analysis_id"] == j2["analysis_id"] and act["dataset_id"] == b["id"]
    assert act["dataset_fingerprint"] == b["preview"]["fingerprint"] != a["preview"]["fingerprint"]

    # explicit reopening from history switches dataset and analysis together
    assert client.post(f"/api/analysis/{first}/activate").status_code == 200
    lc = client.get("/api/lifecycle").json()
    assert lc["analysis"]["analysis_id"] == first and lc["dataset"]["id"] == a["id"]
    ids = [x["analysis_id"] for x in client.get("/api/datasets").json()["analyses"]]
    assert first in ids and j2["analysis_id"] in ids


@pytest.mark.slow
def test_insufficient_data_fails_without_results_and_keeps_history():
    _reset()
    ok = _upload(45, seed=3)
    j = _run(ok["id"])
    assert j["status"] == "done"
    before = {d.name for d in A._runs()}
    short = _upload(10, seed=4, name="qisa.csv")
    j2 = _run(short["id"])
    assert j2["status"] == "error" and j2["error_kind"] == "data" and "28" in j2["error"]
    lc = client.get("/api/lifecycle").json()
    assert lc["state"] == "failed" and lc["analysis"] is None          # the older dataset's result is not shown as this one's
    assert {d.name for d in A._runs()} == before                       # nothing partial was published, nothing destroyed


@pytest.mark.slow
def test_cancelled_analysis_publishes_nothing():
    _reset()
    d = _upload(60, seed=5)
    before = {x.name for x in A._runs()}
    j = _run(d["id"], cancel_after=0.2)
    assert j["status"] == "cancelled"
    assert client.get("/api/lifecycle").json()["state"] == "cancelled"
    assert {x.name for x in A._runs()} == before
    assert not (A.STAGING / j["job_id"]).exists()


def test_smalltalk_is_answered_instantly_without_building_data():
    _reset()
    t0 = time.time()
    r = client.post("/api/ai/chat/stream", json={"messages": [{"role": "user", "content": "Salam"}]})
    assert r.status_code == 200 and time.time() - t0 < 2
    events = [json.loads(x) for x in r.text.splitlines() if x.strip()]
    done = events[-1]
    assert done["type"] == "done" and done["source"] == "smalltalk"
    assert done["answer"]["answer_az"] == "Salam! Necəsiniz? Sizə necə kömək edə bilərəm?"


def test_restart_marks_interrupted_job_failed():
    _reset()
    A._set_state(last_job={"job_id": "x", "status": "running", "phase": "analyzing", "dataset_id": None})
    import asyncio
    asyncio.run(A._recover())
    lj = A._state()["last_job"]
    assert lj["status"] == "error" and "yenidən" in lj["error"]
