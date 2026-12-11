"""FastAPI application: local-only analysis API + AI gateway.

Run:  python -m uvicorn energenius.api:app --host 127.0.0.1 --port 8000   (from backend/)
"""
from __future__ import annotations

import io
import json
import os
import re
import shutil
import threading
import time
import uuid
import zipfile
from concurrent.futures import ThreadPoolExecutor
from dataclasses import asdict
import asyncio
import contextvars
from datetime import datetime
from pathlib import Path
from typing import Any

from fastapi import FastAPI, File, Form, HTTPException, Query, Request, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse, Response, StreamingResponse
from pydantic import BaseModel, Field, ValidationError

from .ai.context import assemble_context, build_context, fallback_answer, has_analytics, merge_plan, plan_retrieval
from .ai.gateway import FINDING_SCHEMA, AIUnavailable, FindingReport, gateway, unsupported_numbers
from .ai import analytics_qa, live_commands, smalltalk
from . import demo
from .ai.prompt import GREETING
from .config import DATA_DIR, MODEL_VERSION, OUTPUT_DIR, BuildingConfig, DetectionConfig
from .export import official_table, validate_official, write_exports
from .ingest import SchemaError, ingest, read_equipment
from .ai.interpret import config_hash, interpret
from .optimize import OptimizeParams, optimize
from .pipeline import MIN_DAYS, STAGES, InsufficientData, run_analysis
from .forecast import forecast_from_cleaned_csv, forecast_summary
from .preprocess import clean
from .presentation import presentation_html, presentation_markdown
from .savings import SavingsSettings, compute_savings
from .simulation import ControlSettings, generate_rooms, precondition, snapshot
from . import alerts as alerts_mod
from . import tariff as tariff_mod
from .replay import causal_detection

MAX_UPLOAD_MB = int(os.environ.get("ENERGENIUS_MAX_UPLOAD_MB", "30"))
ALLOWED_EXT = {".xlsx", ".xls", ".xlsm", ".csv", ".txt", ".tsv"}
UPLOADS = DATA_DIR / "uploads"
RUNS = OUTPUT_DIR / "runs"
STATE_FILE = DATA_DIR / "state.json"
CONFIG_FILE = DATA_DIR / "building_config.json"
AUDIT_FILE = DATA_DIR / "audit_log.jsonl"
STAGING = RUNS / ".staging"            # analyses in progress; moved into RUNS only when complete
if demo.ENABLED:
    # open public demo: every visitor works in an own anonymous workspace (see demo.py)
    UPLOADS = demo.Scoped(DATA_DIR, "uploads", True)
    RUNS = demo.Scoped(OUTPUT_DIR, "runs", True)
    STATE_FILE = demo.Scoped(DATA_DIR, "state.json", False)
    CONFIG_FILE = demo.Scoped(DATA_DIR, "building_config.json", False)
    AUDIT_FILE = demo.Scoped(DATA_DIR, "audit_log.jsonl", False)
    STAGING = demo.Scoped(OUTPUT_DIR, "runs/.staging", True)
INTERP_CACHE = OUTPUT_DIR / "ai_interpretations"
# per-workspace settings and notification history (the visitor's own folder on the public demo)
WS_DIR = demo.Scoped(DATA_DIR, "settings", True) if demo.ENABLED else DATA_DIR
ALERTS_FILE = demo.Scoped(DATA_DIR, "alerts.json", False) if demo.ENABLED else DATA_DIR / "alerts.json"
for d in (UPLOADS, RUNS):
    d.mkdir(parents=True, exist_ok=True)

app = FastAPI(title="Wattson AI API", version=MODEL_VERSION,
              # the public demo exposes no API browser
              **({"docs_url": None, "redoc_url": None, "openapi_url": None} if demo.ENABLED else {}))
if demo.ENABLED:
    app.middleware("http")(demo.middleware)
app.add_middleware(CORSMiddleware,
                   allow_origins=os.environ.get("ENERGENIUS_CORS", "http://localhost:5173,http://127.0.0.1:5173,http://localhost:4173,http://127.0.0.1:4173").split(","),
                   allow_methods=["GET", "POST", "PUT", "DELETE"], allow_headers=["*"])

executor = ThreadPoolExecutor(max_workers=1)
jobs: dict[str, dict] = {}
_cache: dict[str, dict] = {}
_lock = threading.Lock()


# ------------------------------------------------------------------ state helpers
def _read_json(p: Path, default):
    try:
        return json.loads(p.read_text(encoding="utf-8"))
    except Exception:
        return default


REF_TEMPLATE = Path(__file__).resolve().parents[2] / "data" / "reference-demo" / "run"


def _state() -> dict:
    # public demo: a new visitor starts with the labelled static "Referans demo analizi" (if its template was built);
    # uploading a dataset replaces it with the live model's own analysis
    if demo.ENABLED and demo.SESSION.get():
        sf = Path(os.fspath(STATE_FILE))
        st = _read_json(STATE_FILE, {}) if sf.exists() else {}
        busy = (st.get("last_job") or {}).get("status") == "running"
        if st.get("reference_demo_v") != 4 and not busy:     # once per workspace (existing visitors included)
            from . import reference_demo
            try:
                dst = Path(os.fspath(RUNS)) / reference_demo.REF_ID
                shutil.rmtree(dst, ignore_errors=True)             # always the current template
                _cache.pop(str(dst / "result.json"), None)
                if reference_demo.install(REF_TEMPLATE, Path(os.fspath(RUNS))):
                    st.update(active_analysis=reference_demo.REF_ID, active_dataset=None, current_dataset=None, reference_demo_v=4)
                    sf.write_text(json.dumps(st, ensure_ascii=False, indent=1), encoding="utf-8")
            except OSError:
                pass
            return st
    return _read_json(STATE_FILE, {})


def _set_state(**kw):
    s = _state(); s.update(kw)
    STATE_FILE.write_text(json.dumps(s, ensure_ascii=False, indent=1), encoding="utf-8")


def building_config() -> BuildingConfig:
    raw = _read_json(CONFIG_FILE, None)
    try:
        return BuildingConfig(**raw) if raw else BuildingConfig()
    except ValidationError:
        return BuildingConfig()


def _safe_name(name: str) -> str:
    base = Path(name or "dataset").name
    base = re.sub(r"[^\w.\-() ]+", "_", base, flags=re.UNICODE)[:120]
    return base or "dataset"


def _safe_id(x: str) -> str:
    if not re.fullmatch(r"[A-Za-z0-9\-]{6,64}", x or ""):
        raise HTTPException(400, "Yanlış identifikator.")
    return x


def load_result(analysis_id: str) -> dict:
    analysis_id = _safe_id(analysis_id)
    p = RUNS / analysis_id / "result.json"
    key = str(p)                          # keyed by the real path: a run is only found in its own workspace
    if key in _cache:
        return _cache[key]
    if not p.exists():
        raise HTTPException(404, "Analiz tapılmadı.")
    r = json.loads(p.read_text(encoding="utf-8"))
    _cache[key] = r
    return r


def active_result() -> dict | None:
    """The active analysis, only if it is a completed run of the current dataset. Never falls back to another run."""
    st = _state()
    aid = st.get("active_analysis")
    if not aid:
        return None
    try:
        r = load_result(aid)
    except HTTPException:
        return None
    cur = st.get("current_dataset")
    if cur and r.get("dataset_id") and r.get("dataset_id") != cur:
        return None
    return r


def _runs() -> list[Path]:
    """Completed run folders, newest first (in-progress staging folders are never listed)."""
    return [d for d in sorted(RUNS.iterdir(), reverse=True) if d.is_dir() and not d.name.startswith(".") and (d / "result.json").exists()]


@app.on_event("startup")
async def _recover() -> None:
    """After a restart: drop half-written analyses, report an interrupted job honestly, keep explicit selections."""
    shutil.rmtree(STAGING, ignore_errors=True)
    if demo.ENABLED:
        task = asyncio.get_running_loop().create_task(demo.cleanup_loop(DATA_DIR, OUTPUT_DIR))
        _tasks.add(task)
    st = _state()
    lj = st.get("last_job")
    if lj and lj.get("status") == "running":
        lj.update(status="error", phase="failed", error="Analiz yarımçıq qaldı: server yenidən başladıldı. Analizi yenidən işə salın.",
                  finished=time.time())
        _set_state(last_job=lj)
    if st.get("active_analysis") and not st.get("current_dataset"):
        _set_state(current_dataset=st.get("active_dataset"))
    if st.get("active_analysis") and active_result() is None:
        _set_state(active_analysis=None, active_dataset=None)


def _dataset_meta(ds_id: str) -> dict:
    p = UPLOADS / _safe_id(ds_id) / "meta.json"
    if not p.exists():
        raise HTTPException(404, "Dataset tapılmadı.")
    return json.loads(p.read_text(encoding="utf-8"))


# ------------------------------------------------------------------ health
@app.get("/api/health")
async def health():
    s = _state()
    return {"status": "ok", "model_version": MODEL_VERSION, "active_analysis": s.get("active_analysis"),
            "active_dataset": s.get("active_dataset"), "time": datetime.now().isoformat(timespec="seconds")}


# ------------------------------------------------------------------ datasets
async def _read_upload(file: UploadFile) -> tuple[bytes, str]:
    name = _safe_name(file.filename or "")
    ext = Path(name).suffix.lower()
    if ext not in ALLOWED_EXT:
        raise HTTPException(415, f"Dəstəklənməyən fayl növü ({ext}). İcazə verilən: .xlsx, .xls, .csv")
    data = await file.read(MAX_UPLOAD_MB * 1024 * 1024 + 1)
    if len(data) > MAX_UPLOAD_MB * 1024 * 1024:
        raise HTTPException(413, f"Fayl {MAX_UPLOAD_MB} MB limitini keçir.")
    if not data:
        raise HTTPException(400, "Fayl boşdur.")
    if ext in (".xlsx", ".xlsm") and not data[:2] == b"PK":
        raise HTTPException(400, "Fayl məzmunu Excel (xlsx) formatına uyğun deyil.")
    return data, name


def _preview(data: bytes, name: str, mapping: dict | None = None, header_row: int | None = None) -> dict:
    try:
        ing = ingest(data, name, manual_mapping=mapping, header_row=header_row)
    except SchemaError as e:
        return {"ok": False, "error": str(e), "columns": e.columns, "mapping": e.mapping}
    head = ing.raw.head(12).astype(str).replace({"nan": ""}).to_dict(orient="records")
    # Pre-analysis data check: the same cleaning step the analysis runs, so the period, valid record
    # count and quality issues are known before the user starts an analysis. Never blocks the upload.
    quality = None
    try:
        cr = clean(ing, building_config())
        quality = json.loads(json.dumps({"summary": cr.summary, "issues": [asdict(q) for q in cr.issues]}, default=str))
    except Exception as e:  # noqa: BLE001
        quality = {"error": str(e)}
    return {"ok": True, "quality": quality, "mapping": ing.mapping, "mapping_confidence": ing.mapping_confidence, "header_row": ing.header_row,
            "columns": ing.source_columns, "metadata": ing.metadata, "rows": int(len(ing.raw)), "n_columns": len(ing.source_columns),
            "head": head, "fingerprint": ing.fingerprint, "warnings": ing.warnings, "file_kind": ing.file_kind, "sheet": ing.sheet,
            "buildings": ing.buildings}


@app.post("/api/datasets/upload")
async def upload_dataset(file: UploadFile = File(...), kind: str = Form("energy")):
    data, name = await _read_upload(file)
    ds_id = datetime.now().strftime("%Y%m%d%H%M%S") + "-" + uuid.uuid4().hex[:6]
    d = UPLOADS / ds_id
    d.mkdir(parents=True)
    (d / ("source" + Path(name).suffix.lower())).write_bytes(data)
    meta: dict[str, Any] = {"id": ds_id, "name": name, "kind": kind, "bytes": len(data), "uploaded_at": datetime.now().isoformat(timespec="seconds")}
    if kind == "equipment":
        try:
            eq = read_equipment(data, name)
            meta["equipment"] = eq.to_dict(orient="records")
            meta["ok"] = True
        except SchemaError as e:
            shutil.rmtree(d, ignore_errors=True)
            raise HTTPException(422, str(e))
        _set_state(active_equipment=ds_id)
    else:
        meta["preview"] = _preview(data, name)
        meta["ok"] = meta["preview"]["ok"]
    (d / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, default=str), encoding="utf-8")
    if kind != "equipment" and not any(j["status"] == "running" for j in _own_jobs()):
        _set_state(current_dataset=ds_id, active_analysis=None, active_dataset=None)
    return meta


class MappingIn(BaseModel):
    mapping: dict[str, str] = Field(default_factory=dict)
    header_row: int | None = None


@app.post("/api/datasets/{ds_id}/mapping")
async def set_mapping(ds_id: str, body: MappingIn):
    meta = _dataset_meta(ds_id)
    src = next((UPLOADS / ds_id).glob("source.*"))
    pv = _preview(src.read_bytes(), meta["name"], body.mapping or None, body.header_row)
    meta["preview"] = pv; meta["ok"] = pv["ok"]; meta["manual_mapping"] = body.mapping or None; meta["header_row"] = body.header_row
    (UPLOADS / ds_id / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, default=str), encoding="utf-8")
    return meta


@app.get("/api/datasets")
async def list_datasets():
    out = []
    for d in sorted(UPLOADS.iterdir(), reverse=True):
        m = _read_json(d / "meta.json", None)
        if m:
            m.pop("preview", None) if m.get("kind") == "equipment" else None
            out.append({k: m.get(k) for k in ("id", "name", "kind", "bytes", "uploaded_at", "ok", "last_analysis")})
    runs = []
    for d in _runs():
        try:
            x = load_result(d.name)
            runs.append({"analysis_id": x["analysis_id"], "dataset_id": x.get("dataset_id"), "dataset_name": x["dataset_name"],
                         "created_at": x["created_at"], "fingerprint": x["dataset_fingerprint"],
                         "config_hash": x.get("config_hash") or config_hash(x), "model_version": x.get("model_version"),
                         "period": x["dataset_period"], "kpis": x["kpis"], "building_id": x.get("building_id")})
        except Exception:
            continue
    return {"datasets": out, "analyses": runs, "active": _state()}


@app.get("/api/datasets/{ds_id}/preview")
async def dataset_preview(ds_id: str):
    return _dataset_meta(ds_id)


@app.get("/api/datasets/{ds_id}/quality")
async def dataset_quality(ds_id: str):
    meta = _dataset_meta(ds_id)
    aid = meta.get("last_analysis")
    if not aid:
        raise HTTPException(404, "Bu dataset üçün hələ analiz işə salınmayıb.")
    r = load_result(aid)
    return {"summary": r["preprocessing_summary"], "issues": r["quality_issues"], "transformations": r["transformations"], "schema": r["schema"]}


@app.delete("/api/datasets/{ds_id}")
async def delete_dataset(ds_id: str):
    d = UPLOADS / _safe_id(ds_id)
    if not d.exists():
        raise HTTPException(404, "Dataset tapılmadı.")
    shutil.rmtree(d)
    st = _state()
    if st.get("current_dataset") == ds_id and not st.get("active_analysis"):
        _set_state(current_dataset=None)
    return {"deleted": ds_id}


# ------------------------------------------------------------------ analysis
class RunIn(BaseModel):
    dataset_id: str
    equipment_id: str | None = None
    building: BuildingConfig | None = None
    detection: DetectionConfig | None = None
    tariff_azn_per_kwh: float | None = None
    building_id: str | None = Field(None, max_length=120)


class AnalysisCancelled(Exception):
    pass


_tasks: set[asyncio.Task] = set()


# Lifecycle stages shown to the user: the deterministic pipeline, then the shared AI interpretation and publication.
JOB_STAGES = [*STAGES, ("interpret", "Süni intellekt şərhi"), ("finalize", "Nəticələrin dərc edilməsi")]
_PHASE = {"validate": "validating", "schema": "validating", "clean": "validating", "interpret": "interpreting",
          "finalize": "finalizing"}


def _job_public(job: dict) -> dict:
    return {k: v for k, v in job.items() if not k.startswith("_")}


def _persist_job(job: dict) -> None:
    """The latest job survives a backend restart (as failed/interrupted if it was still running)."""
    keep = ("job_id", "status", "phase", "dataset_id", "dataset_name", "analysis_id", "error", "error_kind", "started", "finished",
            "stages", "stage_labels", "current")
    _set_state(last_job={k: job.get(k) for k in keep})


def _pipeline(job: dict, body: RunIn, staging: Path) -> dict:
    """Runs in the worker thread. Writes only into the staging folder; nothing is visible to the app until publish."""
    meta = _dataset_meta(body.dataset_id)
    src = next((UPLOADS / body.dataset_id).glob("source.*"))
    eq = None
    eq_id = body.equipment_id if body.equipment_id is not None else _state().get("active_equipment")
    if eq_id:
        try:
            em = _dataset_meta(eq_id)
            esrc = next((UPLOADS / eq_id).glob("source.*"))
            eq = (esrc.read_bytes(), em["name"])
        except Exception:
            eq = None

    def prog(stage, status, info=None):
        if job.get("cancel_requested"):
            raise AnalysisCancelled()
        job["stages"][stage] = {"status": status, "info": info, "t": time.time()}
        job["current"] = stage
        job["phase"] = _PHASE.get(stage, "analyzing")

    return run_analysis(src.read_bytes(), meta["name"], body.building or building_config(), body.detection or DetectionConfig(),
                        eq, SavingsSettings(tariff_azn_per_kwh=body.tariff_azn_per_kwh), manual_mapping=meta.get("manual_mapping"),
                        header_row=meta.get("header_row"), progress=prog, out_dir=staging, dataset_id=body.dataset_id,
                        building=body.building_id)


async def _interpret_stage(job: dict, res: dict) -> dict:
    """Shared AI interpretation; cancellable while the model is generating."""
    task = asyncio.ensure_future(interpret(res, INTERP_CACHE, MODEL_VERSION))
    while not task.done():
        if job.get("cancel_requested"):
            task.cancel()
            raise AnalysisCancelled()
        await asyncio.sleep(0.4)
    return task.result()


async def _run_job(job_id: str, body: RunIn) -> None:
    job = jobs[job_id]
    staging = STAGING / job_id
    loop = asyncio.get_running_loop()

    def stage(name, status, info=None):
        job["stages"][name] = {"status": status, "info": info, "t": time.time()}
        job["current"] = name
        job["phase"] = _PHASE[name]

    try:
        # the worker thread runs with this request's context (the visitor's workspace in the public demo)
        res = await loop.run_in_executor(executor, contextvars.copy_context().run, _pipeline, job, body, staging)
        res.pop("_dir", None)
        if job.get("cancel_requested"):
            raise AnalysisCancelled()

        stage("interpret", "running")
        interp = await _interpret_stage(job, res)
        stage("interpret", "done", {"status": interp["status"], "reused": bool(interp.get("reused_from"))})

        stage("finalize", "running")
        aid = res["analysis_id"]
        res["config_hash"] = config_hash(res)
        res["status"] = "completed"
        res["interpretation_status"] = interp["status"]
        (staging / "result.json").write_text(json.dumps(res, ensure_ascii=False), encoding="utf-8")
        (staging / "interpretation.json").write_text(json.dumps(interp, ensure_ascii=False, default=str), encoding="utf-8")
        (staging / "manifest.json").write_text(json.dumps({
            "analysis_id": aid, "dataset_id": body.dataset_id, "dataset_fingerprint": res["dataset_fingerprint"],
            "config_hash": res["config_hash"], "model_version": MODEL_VERSION, "ai_model": interp.get("model"),
            "interpretation": interp["status"], "status": "completed", "completed_at": datetime.now().isoformat(timespec="seconds"),
        }, ensure_ascii=False), encoding="utf-8")
        if job.get("cancel_requested"):
            raise AnalysisCancelled()
        os.replace(staging, RUNS / aid)          # atomic publish: the run appears complete or not at all
        _cache[str(RUNS / aid / "result.json")] = res
        meta = _dataset_meta(body.dataset_id)
        meta["last_analysis"] = aid
        (UPLOADS / body.dataset_id / "meta.json").write_text(json.dumps(meta, ensure_ascii=False, default=str), encoding="utf-8")
        # activate only if the user is still working on this dataset (they may have uploaded or opened another meanwhile)
        if _state().get("current_dataset") == body.dataset_id:
            _set_state(active_analysis=aid, active_dataset=body.dataset_id)
        stage("finalize", "done")
        try:   # trusted server event: never blocks or fails the analysis
            job["notification"] = _notify_completed_analysis(res)
        except Exception as e:  # noqa: BLE001
            job["notification"] = {"email": "error", "note": type(e).__name__}
        job.update(status="done", phase="completed", analysis_id=aid, finished=time.time())
    except AnalysisCancelled:
        job.update(status="cancelled", phase="cancelled", finished=time.time())
        _restore_previous(job, body)
    except (SchemaError, InsufficientData) as e:
        job.update(status="error", phase="failed", error=str(e), finished=time.time(), error_kind="data",
                   columns=getattr(e, "columns", None))
        _restore_previous(job, body)
    except Exception as e:  # noqa: BLE001
        job.update(status="error", phase="failed", error=f"{type(e).__name__}: {e}", finished=time.time(), error_kind="internal")
        _restore_previous(job, body)
    finally:
        shutil.rmtree(staging, ignore_errors=True)
        _persist_job(job)


def _restore_previous(job: dict, body: RunIn) -> None:
    """A failed or cancelled re-analysis of the same dataset leaves that dataset's previous completed analysis active.
    For a different dataset nothing is activated: older results are in history, never shown as the new file's."""
    prev = job.get("_previous_active")
    if prev and _state().get("current_dataset") == body.dataset_id:
        try:
            if load_result(prev).get("dataset_id") == body.dataset_id:
                _set_state(active_analysis=prev, active_dataset=body.dataset_id)
        except HTTPException:
            pass


@app.post("/api/analysis/run")
async def analysis_run(body: RunIn):
    meta = _dataset_meta(body.dataset_id)
    if meta.get("kind") == "equipment":
        raise HTTPException(400, "Avadanlıq faylı enerji dataseti kimi analiz edilə bilməz.")
    if any(j["status"] == "running" for j in _own_jobs()):
        raise HTTPException(409, "Başqa analiz icra olunur. Bitməsini gözləyin və ya dayandırın.")
    if any(j["status"] == "running" for j in jobs.values()):
        # public demo: the computer runs one analysis at a time; another visitor's analysis is in progress
        raise HTTPException(409, "Server hazırda başqa istifadəçinin analizini icra edir. 1–3 dəqiqə sonra yenidən cəhd edin.")
    job_id = uuid.uuid4().hex[:12]
    st = _state()
    jobs[job_id] = {"job_id": job_id, "status": "running", "phase": "validating", "stages": {k: {"status": "pending"} for k, _ in JOB_STAGES},
                    "stage_labels": dict(JOB_STAGES), "started": time.time(), "dataset_id": body.dataset_id,
                    "dataset_name": meta.get("name"), "cancel_requested": False, "_previous_active": st.get("active_analysis"),
                    "_session": demo.SESSION.get()}
    # From now on this dataset is the one being worked on: no earlier result is presented as its result.
    _set_state(current_dataset=body.dataset_id, active_analysis=None, active_dataset=None)
    _persist_job(jobs[job_id])
    task = asyncio.get_running_loop().create_task(_run_job(job_id, body))
    _tasks.add(task)                      # the loop keeps only weak references to tasks
    task.add_done_callback(_tasks.discard)
    return {"job_id": job_id}


@app.get("/api/analysis/jobs/{job_id}")
async def job_status(job_id: str):
    if job_id not in jobs or jobs[job_id].get("_session") != demo.SESSION.get():
        raise HTTPException(404, "İş tapılmadı.")
    return _job_public(jobs[job_id])


@app.post("/api/analysis/jobs/{job_id}/cancel")
async def job_cancel(job_id: str):
    job = jobs.get(job_id)
    if not job or job.get("_session") != demo.SESSION.get():
        raise HTTPException(404, "İş tapılmadı.")
    if job["status"] == "running":
        job["cancel_requested"] = True    # honoured at the next stage boundary / while the AI is generating
    return _job_public(job)


def _own_jobs() -> list[dict]:
    """Jobs of the current workspace (all jobs when the app is not the public demo)."""
    sid = demo.SESSION.get()
    return [j for j in jobs.values() if j.get("_session") == sid]


def _latest_job() -> dict | None:
    own = _own_jobs()
    if own:
        return _job_public(max(own, key=lambda j: j["started"]))
    lj = _state().get("last_job")
    if lj and lj.get("status") == "running" and lj.get("job_id") not in jobs:
        # the server restarted while this job was running: it will never finish
        lj = {**lj, "status": "error", "phase": "failed", "error_kind": "data",
              "error": "Analiz yarımçıq qaldı: server yenidən başladıldı. Analizi yenidən işə salın."}
    return lj


@app.get("/api/lifecycle")
async def lifecycle():
    """The single authoritative application state. Every page derives what it may show from this."""
    st = _state()
    cur = st.get("current_dataset")
    ds = None
    if cur:
        try:
            m = _dataset_meta(cur)
            pv = m.get("preview") or {}
            q = (pv.get("quality") or {}).get("summary") or {}
            ds = {"id": cur, "name": m.get("name"), "ok": m.get("ok"), "error": pv.get("error"), "rows": pv.get("rows"),
                  "fingerprint": pv.get("fingerprint"), "period": {"start": q.get("start"), "end": q.get("end")} if q else None,
                  "uploaded_at": m.get("uploaded_at")}
        except HTTPException:
            ds = None
    r = active_result()
    analysis = None
    if r:
        analysis = {"analysis_id": r["analysis_id"], "dataset_id": r.get("dataset_id"), "dataset_name": r["dataset_name"],
                    "dataset_fingerprint": r["dataset_fingerprint"], "config_hash": r.get("config_hash") or config_hash(r),
                    "model_version": r.get("model_version"), "created_at": r["created_at"],
                    "interpretation": r.get("interpretation_status") or ("ok" if (RUNS / r["analysis_id"] / "interpretation.json").exists() else "none")}
    job = _latest_job()
    job_here = job if job and (cur is None or job.get("dataset_id") == cur) else None
    if job_here and job_here.get("status") == "running":
        state = job_here.get("phase") or "analyzing"
    elif analysis:
        state = "completed"
    elif job_here and job_here.get("status") == "error":
        state = "failed"
    elif job_here and job_here.get("status") == "cancelled":
        state = "cancelled"
    elif ds:
        state = "ready" if ds.get("ok") else "uploaded"
    else:
        state = "no_dataset"
    return {"state": state, "dataset": ds, "analysis": analysis, "job": job_here,
            "busy": bool(job and job.get("status") == "running"), "min_days": MIN_DAYS}


@app.get("/api/analysis/active")
async def analysis_active():
    r = active_result()
    if not r:
        return {"analysis": None}
    return {"analysis": _summary(r)}


def _summary(r: dict) -> dict:
    keys = ("analysis_id", "dataset_id", "dataset_name", "dataset_fingerprint", "config_hash", "status", "created_at", "model_version",
            "dataset_period", "building_configuration", "preprocessing_summary", "quality_issues", "transformations", "schema", "kpis",
            "monthly", "events", "savings", "equipment", "equipment_check", "baselines", "series_info", "validation_metadata",
            "timings_s", "limitations", "model_parameters", "software", "contamination_log", "forecast",
            "intelligence", "engine", "reference_benchmark", "reference_demo")
    out = {k: r.get(k) for k in keys}
    if r.get("v1"):          # fallback/comparison model: headline numbers only
        out["v1"] = {k: r["v1"].get(k) for k in ("model_version", "excess_kwh", "selected", "role")}
    return priced(out)


def current_tariff() -> float:
    return tariff_mod.get(Path(os.fspath(WS_DIR)))["azn_per_kwh"]


def priced(out: dict) -> dict:
    """Money fields of a result re-priced with the ONE selected tariff (kWh values are never touched).
    An analysis that was run with an explicit tariff keeps it only if it equals the selected one."""
    import copy
    t = current_tariff()
    sv = out.get("savings")
    if not sv:
        return out
    sv = copy.deepcopy(sv)
    sv["tariff_azn_per_kwh"] = t
    sv["tariff_status"] = "Vahid tarif (Tənzimləmələr)"
    for sc in sv.get("scenarios", {}).values():
        for it in sc.get("items", []):
            it["annual_azn"] = it["annual_kwh"] * t
            cost = it.get("implementation_cost_azn")
            it["payback_years"] = (cost / it["annual_azn"]) if (cost is not None and it["annual_azn"]) else None
        sc["total_annual_azn"] = sc["total_annual_kwh"] * t
    out = {**out, "savings": sv}
    if (out.get("intelligence") or {}).get("status") == "ok":
        from .intelligence.savings import reprice as reprice_v2
        intel = reprice_v2(copy.deepcopy(out["intelligence"]), t)
        intel["totals"]["official_money_azn"] = intel["totals"]["official_kwh"] * t
        out["intelligence"] = intel
    if out.get("kpis"):
        k = dict(out["kpis"])
        if k.get("annual_savings_kwh_base") is not None:
            k["annual_savings_azn_base"] = k["annual_savings_kwh_base"] * t
        k["tariff_azn_per_kwh"] = t
        out["kpis"] = k
    return out


@app.post("/api/analysis/{analysis_id}/activate")
async def analysis_activate(analysis_id: str):
    """Explicitly reopen a completed analysis from history; its dataset becomes the current dataset."""
    if any(j["status"] == "running" for j in _own_jobs()):
        raise HTTPException(409, "Analiz icra olunur. Bitməsini gözləyin və ya dayandırın.")
    r = load_result(analysis_id)
    _set_state(active_analysis=analysis_id, active_dataset=r.get("dataset_id"), current_dataset=r.get("dataset_id"))
    return {"active": analysis_id}


@app.get("/api/analysis/{analysis_id}/status")
async def analysis_status(analysis_id: str):
    load_result(analysis_id)
    return {"analysis_id": analysis_id, "status": "completed"}


@app.get("/api/analysis/{analysis_id}/interpretation")
async def analysis_interpretation(analysis_id: str):
    r = load_result(analysis_id)
    p = RUNS / r["analysis_id"] / "interpretation.json"
    art = _read_json(p, None) if p.exists() else None
    if not art:
        return {"analysis_id": r["analysis_id"], "status": "none"}
    art.pop("facts", None)
    return art


_interp_running: set[str] = set()


@app.post("/api/analysis/{analysis_id}/interpretation")
async def analysis_interpretation_retry(analysis_id: str):
    """Regenerate the shared interpretation when it could not be produced during the analysis (e.g. model offline)."""
    r = load_result(analysis_id)
    aid = r["analysis_id"]
    if aid in _interp_running:
        raise HTTPException(409, "Şərh artıq hazırlanır.")
    _interp_running.add(aid)
    try:
        art = await interpret(r, INTERP_CACHE, MODEL_VERSION)
    finally:
        _interp_running.discard(aid)
    (RUNS / aid / "interpretation.json").write_text(json.dumps(art, ensure_ascii=False, default=str), encoding="utf-8")
    r["interpretation_status"] = art["status"]
    (RUNS / aid / "result.json").write_text(json.dumps(r, ensure_ascii=False), encoding="utf-8")
    art.pop("facts", None)
    return art


@app.get("/api/analysis/{analysis_id}/summary")
async def analysis_summary(analysis_id: str):
    return _summary(load_result(analysis_id))


@app.get("/api/analysis/{analysis_id}/timeseries")
async def analysis_timeseries(analysis_id: str):
    p = RUNS / _safe_id(analysis_id) / "timeseries.json"
    if not p.exists():
        raise HTTPException(404, "Zaman sırası tapılmadı.")
    return Response(p.read_bytes(), media_type="application/json")


_fc_lock = threading.Lock()


def _forecast_for(r: dict) -> dict:
    """The forecast artifact of a completed analysis. Runs completed before the forecast stage existed are fitted once
    from that run's own cleaned series (never from another dataset) and the artifact is stored with the run."""
    aid = r["analysis_id"]
    p = RUNS / aid / "forecast.json"
    if p.exists():
        return json.loads(p.read_text(encoding="utf-8"))
    with _fc_lock:
        if p.exists():
            return json.loads(p.read_text(encoding="utf-8"))
        src = RUNS / aid / "cleaned_with_baseline.csv"
        if not src.exists():
            return {"status": "insufficient", "reason": "Bu analiz üçün təmizlənmiş zaman sırası saxlanılmayıb."}
        fc = forecast_from_cleaned_csv(src)
        p.write_text(json.dumps(fc, ensure_ascii=False, default=float), encoding="utf-8")
        r["forecast"] = forecast_summary(fc)
        return fc


@app.get("/api/analysis/{analysis_id}/forecast")
async def analysis_forecast(analysis_id: str):
    r = load_result(analysis_id)
    fc = await asyncio.get_running_loop().run_in_executor(None, contextvars.copy_context().run, _forecast_for, r)
    return {"analysis_id": r["analysis_id"], "dataset_fingerprint": r["dataset_fingerprint"], **fc}


@app.get("/api/analysis/{analysis_id}/findings")
async def analysis_findings(analysis_id: str):
    r = load_result(analysis_id)
    return {"events": r["events"], "official": official_table(r).to_dict(orient="records")}


@app.get("/api/analysis/{analysis_id}/equipment")
async def analysis_equipment(analysis_id: str):
    r = load_result(analysis_id)
    return {"equipment": r.get("equipment"), "check": r.get("equipment_check")}


def _find_event(eid: str) -> tuple[dict, dict]:
    if not re.fullmatch(r"EV-[A-F0-9]{6}-\d{2}", eid or ""):
        raise HTTPException(400, "Yanlış sübut identifikatoru.")
    act = active_result()
    if act:
        for e in act["events"]:
            if e["eid"] == eid:
                return act, e
    # no fallback to other analyses: a finding is shown only within the analysis it belongs to
    raise HTTPException(404, "Bu tapıntı aktiv analizə aid deyil.")


@app.get("/api/findings/{eid}")
async def finding(eid: str):
    r, e = _find_event(eid)
    return {"analysis_id": r["analysis_id"], "event": e}


@app.get("/api/findings/{eid}/evidence")
async def finding_evidence(eid: str, pad_days: int = Query(7, ge=0, le=60)):
    r, e = _find_event(eid)
    ts = json.loads((RUNS / r["analysis_id"] / "timeseries.json").read_text())
    rows = json.loads((RUNS / r["analysis_id"] / "event_rows.json").read_text()).get(eid, [])
    import pandas as pd
    t = pd.to_datetime(pd.Series(ts["ts"]))
    a, b = pd.Timestamp(e["start"]) - pd.Timedelta(days=pad_days), pd.Timestamp(e["end"]) + pd.Timedelta(days=pad_days + 1)
    sel = ((t >= a) & (t < b)).values
    idx = [i for i, s in enumerate(sel) if s]
    rowset = set(rows)
    window = [{"ts": ts["ts"][i], "actual": ts["actual"][i], "expected": ts["expected_model"][i], "lower": ts["lower"][i],
               "upper": ts["upper"][i], "temperature": ts["temperature"][i],
               "occupancy": ts["occupancy"][i] if ts.get("occupancy") else None, "workday": ts["workday"][i],
               "daypart": ts["daypart"][i], "in_event": i in rowset, "row": i} for i in idx]
    # hourly profile inside event vs same-hours outside (comparable, clean)
    prof = {}
    for i in rows:
        h = int(ts["ts"][i][11:13])
        p = prof.setdefault(h, {"hour": h, "actual": 0.0, "expected": 0.0, "n": 0})
        p["actual"] += ts["actual"][i] or 0; p["expected"] += ts["expected_model"][i] or 0; p["n"] += 1
    profile = [{"hour": v["hour"], "actual": v["actual"] / v["n"], "expected": v["expected"] / v["n"]} for v in sorted(prof.values(), key=lambda x: x["hour"])]
    sample = [{"row": i, "ts": ts["ts"][i], "actual": ts["actual"][i], "expected": ts["expected_model"][i],
               "temperature": ts["temperature"][i], "occupancy": ts["occupancy"][i] if ts.get("occupancy") else None} for i in rows[:200]]
    return {"event": e, "window": window, "hourly_profile": profile, "rows": sample, "row_count": len(rows),
            "analysis_id": r["analysis_id"], "dataset_fingerprint": r["dataset_fingerprint"]}


# ------------------------------------------------------------------ savings re-computation
class SavingsIn(BaseModel):
    analysis_id: str
    settings: SavingsSettings


@app.post("/api/savings/compute")
async def savings_compute(body: SavingsIn):
    import pandas as pd
    r = load_result(body.analysis_id)
    ts = json.loads((RUNS / r["analysis_id"] / "timeseries.json").read_text())
    rows = json.loads((RUNS / r["analysis_id"] / "event_rows.json").read_text())
    f = pd.DataFrame({"ts": pd.to_datetime(ts["ts"]), "energy_kwh": ts["actual"], "occupancy": ts["occupancy"] or [None] * len(ts["ts"])})
    f["hour"] = f.ts.dt.hour
    wd = pd.Series(ts["workday"]).astype(bool)
    cfg = BuildingConfig(**r["building_configuration"])
    f["is_work_hour"] = wd & (f.hour >= cfg.work_start_hour) & (f.hour < cfg.work_end_hour)
    f["valid_energy"] = f.energy_kwh.notna()
    f["has_occupancy"] = ts["occupancy"] is not None
    f["energy_kwh"] = f.energy_kwh.astype(float)
    f["occupancy"] = f.occupancy.astype(float)
    if body.settings.tariff_azn_per_kwh is None:          # one tariff everywhere
        body.settings.tariff_azn_per_kwh = current_tariff()
    if r.get("engine") == "audit":                         # authoritative engine: official waste x implementation rate
        from .audit import AuditConfig, scenario_savings
        return scenario_savings(r["events"], AuditConfig(), body.settings.tariff_azn_per_kwh, body.settings.recovery_overrides)
    return compute_savings(r["events"], f, pd.Series(ts["expected"], dtype=float), body.settings, rows, r.get("equipment"))


# ------------------------------------------------------------------ smart building optimization
class OptimizeIn(BaseModel):
    analysis_id: str
    params: OptimizeParams = Field(default_factory=OptimizeParams)


@app.post("/api/optimize")
async def optimize_run(body: OptimizeIn):
    """Recommendations + hourly savings simulation for the ACTIVE analysis only (deterministic, ~0.2 s)."""
    r = active_result()
    if r is None or r["analysis_id"] != body.analysis_id:
        raise HTTPException(409, "Bu analiz aktiv deyil. Səhifəni yeniləyin.")
    d = RUNS / r["analysis_id"]
    ts = json.loads((d / "timeseries.json").read_text())
    rows = json.loads((d / "event_rows.json").read_text())
    # staff capacity: what the user configured for this building, otherwise estimated from the data (never a fixed number)
    staff_cfg = building_config().staff_count if CONFIG_FILE.exists() else None
    return optimize(r, ts, rows, body.params, staff_cfg)


# ------------------------------------------------------------------ building / simulation
@app.get("/api/building/config")
async def get_building():
    cfg = building_config()
    return {"config": cfg.model_dump(), "inventory": generate_rooms(cfg)}


@app.put("/api/building/config")
async def put_building(cfg: BuildingConfig):
    CONFIG_FILE.write_text(json.dumps(cfg.model_dump(), ensure_ascii=False, indent=1), encoding="utf-8")
    _audit({"action": "building_config_updated", "floors": cfg.floors, "rooms": cfg.total_rooms})
    return {"config": cfg.model_dump(), "inventory": generate_rooms(cfg),
            "note": "Konfiqurasiya yalnız simulyasiyaya təsir edir; ölçülmüş istehlak dəyişmir."}


@app.exception_handler(ValidationError)
async def _val(_: Request, exc: ValidationError):
    return JSONResponse(status_code=422, content={"detail": [e["msg"] for e in exc.errors()]})


class SimIn(BaseModel):
    analysis_id: str | None = None
    ts: str | None = None
    control: ControlSettings = Field(default_factory=ControlSettings)


@app.post("/api/simulation/run")
async def simulation_run(body: SimIn):
    cfg = building_config()
    r = load_result(body.analysis_id) if body.analysis_id else active_result()
    if r is None:
        # no invented operating conditions: the simulation is driven by a measured hour of a completed analysis
        raise HTTPException(409, "Aktiv analiz yoxdur. Simulyasiya üçün əvvəlcə dataset analiz edilməlidir.")
    ts = json.loads((RUNS / r["analysis_id"] / "timeseries.json").read_text())
    i = ts["ts"].index(body.ts[:16]) if body.ts and body.ts[:16] in ts["ts"] else len(ts["ts"]) // 2
    row = {"ts": ts["ts"][i], "actual": ts["actual"][i], "expected": ts["expected"][i], "temperature": ts["temperature"][i],
           "occupancy": ts["occupancy"][i] if ts.get("occupancy") else 0, "workday": ts["workday"][i]}
    base = snapshot(cfg, row, body.control.model_copy(update={"optimized": False}))
    opt = snapshot(cfg, row, body.control.model_copy(update={"optimized": True}), scale=base["scale"])
    sb = sum(x["sim_kwh"] for x in base["rooms"]); so_raw = sum(x["sim_kwh"] for x in opt["rooms"])
    return {"baseline": base, "optimized": opt, "note": "Otaq səviyyəli dəyərlər simulyasiyadır.",
            "optimized_ratio": so_raw / sb if sb else None}


class PreIn(BaseModel):
    outdoor_c: list[float] = Field(..., min_length=1, max_length=48)   # measured temperatures supplied by the caller
    control: ControlSettings = Field(default_factory=ControlSettings)


@app.post("/api/simulation/precondition")
async def simulation_pre(body: PreIn):
    return precondition(body.outdoor_c, body.control)


class AuditIn(BaseModel):
    action: str = Field(..., max_length=200)
    target: str | None = Field(None, max_length=120)
    detail: dict[str, Any] = Field(default_factory=dict)
    approved_by: str | None = Field(None, max_length=80)


def _audit(entry: dict):
    entry = {"time": datetime.now().isoformat(timespec="seconds"), "mode": "simulation", **entry}
    with AUDIT_FILE.open("a", encoding="utf-8") as fh:
        fh.write(json.dumps(entry, ensure_ascii=False) + "\n")


@app.post("/api/audit")
async def audit_add(body: AuditIn):
    _audit(body.model_dump())
    return {"ok": True}


@app.get("/api/audit")
async def audit_list():
    if not AUDIT_FILE.exists():
        return {"entries": []}
    lines = AUDIT_FILE.read_text(encoding="utf-8").splitlines()[-200:]
    return {"entries": [json.loads(x) for x in reversed(lines) if x.strip()]}


# ------------------------------------------------------------------ AI
@app.get("/api/ai/health")
async def ai_health():
    return await gateway.health()


@app.post("/api/ai/warmup")
async def ai_warmup():
    await gateway.warmup()
    return await gateway.health(force=True)


class ChatIn(BaseModel):
    messages: list[dict] = Field(..., min_length=1, max_length=40)
    page: str | None = None
    page_state: dict | None = None


def _synthetic_for(r: dict | None) -> dict | None:
    if not r:
        return None
    p = RUNS / r["analysis_id"] / "synthetic_validation.json"
    if p.exists():
        return _read_json(p, None)
    held = _held_out()
    if held:
        return held
    p = OUTPUT_DIR / "synthetic_validation.json"
    return _read_json(p, None) if p.exists() else None


def _held_out() -> dict | None:
    """Held-out seeds (scripts/validate.py, seed != 7) are preferred over the development seed:
    the first held-out run is returned with the per-seed aggregates attached."""
    files = sorted(p for p in (OUTPUT_DIR / "validation").glob("seed_*.json") if p.stem != "seed_7") if (OUTPUT_DIR / "validation").exists() else []
    runs = [x for x in (_read_json(p, None) for p in files) if x and x.get("aggregate")]
    if not runs:
        return None
    out = dict(runs[0])
    out["label"] = "SİNTETİK yoxlama, gizli saxlanılmış toxumlar (seed " + ", ".join(str(x.get("seed")) for x in runs) + ") — real hakaton cavablarına qarşı dəqiqlik deyil"
    out["held_out_seeds"] = [{"seed": x.get("seed"), "aggregate": x["aggregate"], "recall_by_type": x.get("recall_by_type")} for x in runs]
    keys = runs[0]["aggregate"].keys()
    out["aggregate"] = {k: sum(x["aggregate"][k] for x in runs) / len(runs) for k in keys}
    return out


def _verify_answer(ans: dict, r: dict | None, ctx: dict | None = None, question: str = "", units_only: bool = False) -> dict:
    """Post-generation guard: drop unknown evidence IDs and flag numbers not traceable to VERIFIED_CONTEXT."""
    known = {e["eid"] for e in r["events"]} if r else set()
    ans["evidence_ids"] = [x for x in ans.get("evidence_ids", []) if x in known]
    if r:
        fixed = _correct_references(ans, r)
        if fixed:
            ans["corrected_references"] = fixed
            ans.setdefault("limitations", []).append(
                "Avtomatik düzəliş: cavabda tapıntı identifikatoru tarixlərə uyğun gəlmirdi, tarixləri əhatə edən tapıntı ilə əvəz olundu: "
                + "; ".join(fixed[:4]))
        mism = _reference_mismatches(ans, r)
        ans["mismatched_references"] = mism
        if mism:
            ans.setdefault("limitations", []).append(
                "Diqqət: cavabda tapıntı identifikatoru ilə tarixlər uyğun gəlmir, rəsmi cədvələ baxın: " + "; ".join(mism[:4]))
    if ctx is not None:
        bad = unsupported_numbers({k: v for k, v in ans.items() if k not in ("evidence_ids", "mismatched_references")}, ctx, question,
                                  units_only=units_only)
        ans["unsupported_numbers"] = bad
        if bad:
            ans.setdefault("limitations", []).append(
                "Diqqət: cavabdakı bu rəqəmlər təsdiqlənmiş analiz kontekstində yoxdur və yoxlanılmalıdır: " + ", ".join(bad[:8]))
    return ans


_SENT = re.compile(r"(?<=[.!?;])\s+|\n+")
_EID = re.compile(r"EV-[A-F0-9]{6}-\d{2}")
_DATE = re.compile(r"\b(20\d\d-\d\d-\d\d)\b")


def _correct_references(ans: dict, r: dict) -> list[str]:
    """Deterministic repair of the most common model mistake: a sentence names finding A but quotes the dates
    of finding B. The ID is replaced only when ALL dates of the sentence lie outside A and inside exactly one
    other finding B; anything ambiguous is left for _reference_mismatches to flag."""
    evs = r["events"]
    by_id = {e["eid"]: e for e in evs}
    fixes: list[str] = []

    def fix_text(t: str) -> str:
        parts = re.split(r"((?<=[.!?;])\s+|\n+)", t)
        for i, sent in enumerate(parts):
            ids = set(_EID.findall(sent))
            dates = _DATE.findall(sent)
            if len(ids) != 1 or not dates:
                continue
            a = by_id.get(next(iter(ids)))
            if not a or any(a["start"] <= d <= a["end"] for d in dates):
                continue
            cands = [e for e in evs if e["eid"] != a["eid"] and all(e["start"] <= d <= e["end"] for d in dates)]
            # only repair when the sentence quotes B's exact start or end date (also disambiguates from the
            # all-year recurring finding); a single arbitrary date is only flagged, never rewritten
            cands = [e for e in cands if e["start"] in dates or e["end"] in dates]
            if len(cands) != 1:
                continue
            b = cands[0]
            parts[i] = sent.replace(a["eid"], b["eid"])
            fixes.append(f"{a['eid']} → {b['eid']} ({b['start']} — {b['end']})")
        return "".join(parts)

    for k, v in list(ans.items()):
        if k in ("evidence_ids", "limitations"):
            continue
        if isinstance(v, str):
            ans[k] = fix_text(v)
        elif isinstance(v, list):
            ans[k] = [fix_text(x) if isinstance(x, str) else x for x in v]
    if fixes:
        cited = set(_EID.findall(json.dumps({k: v for k, v in ans.items() if k != "evidence_ids"}, ensure_ascii=False)))
        ans["evidence_ids"] = [x for x in dict.fromkeys(list(ans.get("evidence_ids", [])) + sorted(cited)) if x in by_id and x in cited]
    return list(dict.fromkeys(fixes))


def _reference_mismatches(ans: dict, r: dict) -> list[str]:
    """Sentence-level check: when a sentence names exactly one finding ID and also contains ISO dates,
    every date must lie within that finding's period. Catches the model mixing up two findings."""
    evs = {e["eid"]: e for e in r["events"]}
    texts = [v for v in ans.values() if isinstance(v, str)]
    for v in ans.values():
        if isinstance(v, list):
            texts += [x for x in v if isinstance(x, str)]
    out = []
    for t in texts:
        for sent in _SENT.split(t):
            ids = set(_EID.findall(sent))
            if len(ids) != 1:
                continue
            e = evs.get(next(iter(ids)))
            if not e:
                continue
            for d in _DATE.findall(sent):
                if not (e["start"] <= d <= e["end"]):
                    out.append(f"{e['eid']} ({e['start']} — {e['end']}) ilə {d}")
    return list(dict.fromkeys(out))


class AIConfigIn(BaseModel):
    model: str | None = Field(None, max_length=80, pattern=r"^[A-Za-z0-9._:/-]+$")
    think: bool | None = None


@app.put("/api/ai/config")
async def ai_config(body: AIConfigIn):
    gateway.configure(body.model, body.think)
    return await gateway.health(force=True)


@app.post("/api/ai/chat")
async def ai_chat(body: ChatIn):
    r = active_result()
    r = priced(r) if r else r
    q = str(body.messages[-1].get("content", ""))[:2000]
    direct = _direct_answer(q, r)
    if direct:
        return {"ok": True, "source": direct["source"], "answer": direct["answer"], "action": direct.get("action"), "meta": {},
                "analysis_id": r["analysis_id"] if r else None}
    ctx = build_context(q, r, body.page, body.page_state, _synthetic_for(r), _series_for(r))
    try:
        ans, meta = await gateway.ask(body.messages, ctx)
        return {"ok": True, "source": "qwen", "answer": _verify_answer(ans.model_dump(), r, ctx, q), "meta": meta,
                "analysis_id": r["analysis_id"] if r else None}
    except AIUnavailable as e:
        return {"ok": False, "source": "deterministic", "reason": str(e), "answer": fallback_answer(q, ctx),
                "health": await gateway.health(force=True), "analysis_id": r["analysis_id"] if r else None}


_Q_ALERT = re.compile(r"(xəbərdarlıq|bildiriş|e-?poçt|email|e-mail|məktub)", re.I)
_Q_TARIFF = re.compile(r"\btarif", re.I)
_Q_ENG = re.compile(r"mühəndislik (analiz|model)", re.I)
_Q_VENT = re.compile(r"ventilyasiya (göstərici|tələb|hesab)|hava sərfi", re.I)


def _system_answer(q: str, r: dict | None) -> str | None:
    """Deterministic answers about the app's own state (alerts, tariff, engineering model) — never from the LLM."""
    ql = q.lower()
    if _Q_ALERT.search(ql) and any(w in ql for w in ("son", "nə vaxt", "neçə", "göndər", "hansı")):
        last = alerts_mod.last_delivery()
        items = _alert_store().all()
        unread = sum(1 for a in items if not a.get("read"))
        sent_txt = (f"Son e-poçt bildirişi {last['at'].replace('T', ' ')[:16]} (UTC) tarixində göndərilib ({last.get('source')})."
                    if last else "Hələ heç bir e-poçt bildirişi göndərilməyib.")
        cfg = "konfiqurasiya edilib" if alerts_mod.configured() else "konfiqurasiya edilməyib (SMTP məlumatları yoxdur)"
        latest = max(items, key=lambda a: a.get("createdAt", ""), default=None)
        lt = (f" Ən son bildiriş: «{latest['title']}» — {latest['sourceLabel']}, hadisə tarixi {latest['eventStartAt'][:10]}."
              if latest else "")
        return f"{sent_txt} E-poçt kanalı {cfg}. Bildiriş mərkəzində {len(items)} bildiriş var, {unread} oxunmayıb.{lt}"
    if _Q_TARIFF.search(ql) and not any(w in ql for w in ("israf", "qənaət")):
        t = tariff_mod.get(Path(os.fspath(WS_DIR)))
        return (f"Seçilmiş elektrik tarifi {t['azn_per_kwh']:.3f} AZN/kVt·saat ({t['qepik_per_kwh']:g} qəpik). Kateqoriya: {t['category']}. "
                f"Status: {t['status']}. Bütün maliyyə göstəriciləri bu tariflə hesablanır; tarifi Tənzimləmələrdən dəyişmək olar.")
    if _Q_VENT.search(ql) and r:
        p = RUNS / r["analysis_id"] / "engineering" / "result.json"
        v = (json.loads(p.read_text(encoding="utf-8")).get("indicators") or {}).get("ventilation") if p.exists() else None
        if not v or v.get("required_l_s") is None:
            return ("Ventilyasiya göstəricisi mühəndislik analizində hesablanır: 2,5 L/s × iş saatlarında orta insan sayı + 0,3 L/s·m² × ümumi sahə. "
                    "Bu dataset üçün mühəndislik analizi hələ icra olunmayıb (Analitika → Mühəndislik analizi).")
        def az(x: float, nd: int = 0) -> str:
            return f"{x:,.{nd}f}".replace(",", " ").replace(".", ",")
        area = v.get("area_m2") or 0.0
        return (f"Sadələşdirilmiş istinad xarici hava sərfi: 2,5 L/s × {az(v['design_people'], 1)} nəfər + 0,3 L/s·m² × {az(area)} m² = "
                f"{az(v['required_l_s'])} L/s. İnsan sayı iş günlərində 08:00–17:59 arası etibarlı müşahidələrin orta qiymətidir"
                f"{' (' + az(v['people_hours']) + ' saat)' if v.get('people_hours') else ''}. Bu, bütün bina üçün ASHRAE 62.1 ofis dəyərləri ilə "
                "istinad hesabıdır, standarta tam uyğunluğun sübutu deyil.")
    if _Q_ENG.search(ql) and r:
        p = RUNS / r["analysis_id"] / "engineering" / "result.json"
        if not p.exists():
            return ("Mühəndislik analizi (müstəqil change-point modeli) bu dataset üçün hələ icra olunmayıb. "
                    "Analitika → Mühəndislik analizi səhifəsindən başladın.")
        e = eng.reprice(json.loads(p.read_text(encoding="utf-8")), current_tariff())
        t = e["totals"]
        c = e.get("comparison") or {}
        def az2(x: float, nd: int = 0) -> str:
            return f"{x:,.{nd}f}".replace(",", " ").replace(".", ",")
        return (f"Müstəqil mühəndislik modeli: {t['official']} rəsmi tapıntı, israf {az2(t['waste_kwh'])} kVt·saat ({az2(t['waste_pct'], 2)}%), "
                f"qənaət {az2(t['savings_kwh'])} kVt·saat ≈ {az2(t['savings_azn'], 2)} AZN. Wattson AI əsas modeli isə {c.get('wattson_findings', '—')} tapıntı, "
                f"{az2(c.get('wattson_excess_kwh', 0))} kVt·saat artıq istehlak göstərir. Bunlar iki ayrı metodologiyadır və bir-birinə uyğunlaşdırılmır.")
    return None


def _direct_answer(q: str, r: dict | None) -> dict | None:
    """Deterministic chat answers: allowlisted Wattson Live commands and numerical questions about the active
    analysis (computed from the full hourly series). None when the question needs the language model."""
    try:
        floors = building_config().floors
    except Exception:  # noqa: BLE001 - a broken config must not break the chat
        floors = None
    sys_ans = _system_answer(q, r)
    if sys_ans:
        return {"source": "analytics", "intent": "system", "answer": analytics_qa.ai_answer_dict(sys_ans, []), "action": None}
    cmd = live_commands.parse(q, floors)
    qa = analytics_qa.answer(q, r, _series_for(r)) if (cmd is None or cmd.get("finding")) else None
    if cmd is None and qa is None:
        return None
    parts, facts, action = [], [], None
    if qa:
        parts.append(qa["text"])
        facts = qa["facts"]
    if cmd:
        if cmd.get("type") == "live":
            if cmd.get("finding") == "top":
                top = next((f for f in facts if f.get("evidence")), None)
                if top:
                    cmd["finding"] = top["evidence"][0]
                else:
                    cmd.pop("finding")
            action = cmd
        parts.insert(0, live_commands.describe(cmd))
    return {"source": "analytics" if qa else "command", "intent": qa["intent"] if qa else "live",
            "answer": analytics_qa.ai_answer_dict("\n\n".join(parts), facts), "action": action}


_EID_ANY = re.compile(r"EV-[A-F0-9]{6}-\d{2}")


_series_cache: dict[str, dict] = {}


def _series_for(r: dict | None) -> dict | None:
    """Hourly series + each finding's hour indices, for exact-day and per-month chat facts (read-only, cached)."""
    if not r:
        return None
    aid = r["analysis_id"]
    if aid not in _series_cache:
        try:
            ts = json.loads((RUNS / aid / "timeseries.json").read_text())
            rows = json.loads((RUNS / aid / "event_rows.json").read_text())
        except (OSError, ValueError):
            return None
        _series_cache.clear()
        _series_cache[aid] = {k: ts[k] for k in ("ts", "actual", "expected", "temperature", "occupancy", "workday", "daypart")} | {"rows": rows}
    return _series_cache[aid]


def _chat_context(q: str, r: dict | None, body: "ChatIn", plan: dict | None = None) -> dict:
    """DATA for the streaming chat, built from a retrieval plan (allowlisted topics + periods) by the deterministic
    query functions. Without a plan, only what the message itself clearly asks for is attached."""
    plan = plan if plan is not None else plan_retrieval(q, body.page, body.page_state)
    ctx = assemble_context(plan, r, body.page, body.page_state, _synthetic_for(r), _series_for(r))
    # prompt evaluation is the CPU bottleneck (~35 tok/s): the findings list is sorted by excess, keep the largest
    tops = ctx.get("bütün_seçilmiş_tapıntılar")
    if isinstance(tops, list) and not plan.get("list_all"):
        ctx["bütün_seçilmiş_tapıntılar"] = tops[:6]
    card = ctx.get("mövcud_məlumat")
    if r is None and isinstance(card, dict):
        job = _latest_job()
        if job and job.get("status") == "running":
            card["qeyd"] = "Binanın dataseti hazırda analiz olunur; nəticələr hələ hazır deyil. Bina rəqəmi vermə."
        else:
            card["qeyd"] = ("Binanın enerji məlumatları hələ analiz edilməyib: bina haqqında heç bir rəqəm və ya tapıntı yoxdur. "
                            "Bina barədə soruşulsa, təbii şəkildə de ki, hələ analiz etməmişik və dataset yükləsə (/data) birlikdə araşdıra bilərik.")
    # the shared, already validated interpretation of this analysis (generated once in the pipeline)
    if r is not None and isinstance(ctx.get("ümumi"), dict):
        art = _read_json(RUNS / r["analysis_id"] / "interpretation.json", None)
        if art and art.get("status") == "ok" and art.get("content", {}).get("overview"):
            ctx["ümumi"]["ai_xülasə"] = art["content"]["overview"][:500]
    return ctx


# end of a sentence followed by whitespace (a decimal point inside a number is not followed by a space)
_SENT_END = re.compile(r"[.!?:;]\s+|\n+")


CHAT_LOG = OUTPUT_DIR / "ai_chat_log.jsonl"


def _chat_log(entry: dict) -> None:
    """Developer-side diagnostics for each chat request (not shown in the interface): routing decision, data
    attached, model, token counts, timings and outcome. Last 500 entries kept."""
    try:
        lines = CHAT_LOG.read_text(encoding="utf-8").splitlines()[-499:] if CHAT_LOG.exists() else []
        lines.append(json.dumps(entry, ensure_ascii=False, default=str))
        CHAT_LOG.write_text("\n".join(lines) + "\n", encoding="utf-8")
    except OSError:
        pass


@app.get("/api/ai/diagnostics")
async def ai_diagnostics(n: int = Query(20, ge=1, le=200)):
    """Developer diagnostics: the most recent chat requests as logged by _chat_log."""
    if not CHAT_LOG.exists():
        return {"entries": []}
    lines = CHAT_LOG.read_text(encoding="utf-8").splitlines()[-n:]
    return {"entries": [json.loads(x) for x in reversed(lines) if x.strip()]}


async def _heartbeat(agen, every: float = 10.0):
    """Re-yield a stream, adding a {"type":"ping"} line whenever the model is silent for `every` seconds,
    so proxies between the browser and this API (Vercel rewrite, Cloudflare tunnel) never see an idle connection."""
    it = agen.__aiter__()
    nxt = asyncio.ensure_future(it.__anext__())
    try:
        while True:
            done, _ = await asyncio.wait({nxt}, timeout=every)
            if not done:
                yield '{"type": "ping"}' + chr(10)
                continue
            try:
                item = nxt.result()
            except StopAsyncIteration:
                return
            yield item
            nxt = asyncio.ensure_future(it.__anext__())
    finally:
        if not nxt.done():
            nxt.cancel()
            try:
                await nxt
            except BaseException:  # noqa: BLE001
                pass
        await agen.aclose()


@app.post("/api/ai/chat/stream")
async def ai_chat_stream(body: ChatIn):
    """Streams the assistant's answer as NDJSON. The model first states its own routing decision (intent + which
    allowlisted data topics/periods it needs); if that needs data that was not attached, the request is cancelled
    before any text is shown and re-run once with the extra data. Then {"type":"delta"} pieces, then one
    {"type":"done"} event carrying the fact-checked answer (unknown evidence IDs dropped, ID/date mix-ups corrected
    or flagged, numbers not traceable to the analysis flagged)."""
    r = active_result()
    r = priced(r) if r else r
    q = str(body.messages[-1].get("content", ""))[:2000]
    aid = r["analysis_id"] if r else None
    acts = smalltalk.classify(q)
    if acts:
        # purely social message: answered instantly, without building data and without the 30-60 s model latency
        text = smalltalk.reply(acts, turn=max(0, sum(1 for m in body.messages if m.get("role") == "user") - 1))

        NL = chr(10)

        async def quick():
            _chat_log({"t": datetime.now().isoformat(timespec="seconds"), "q": q[:200], "source": "smalltalk", "acts": sorted(acts)})
            yield json.dumps({"type": "plan", "intent": "chat", "analytic": False}) + NL
            yield json.dumps({"type": "delta", "text": text}, ensure_ascii=False) + NL
            ans = {"answer_az": text, "summary": "", "evidence_ids": [], "possible_causes": [], "recommendations": [],
                   "verification_actions": [], "limitations": [], "data_provenance": [], "suggested_followups": []}
            yield json.dumps({"type": "done", "ok": True, "source": "smalltalk", "intent": "chat", "answer": ans, "meta": {},
                              "analysis_id": aid}, ensure_ascii=False) + NL
        return StreamingResponse(quick(), media_type="application/x-ndjson")
    direct = _direct_answer(q, r)
    if direct:
        # numerical questions and allowlisted Wattson Live commands: computed, never guessed by the model
        NL = chr(10)

        async def instant():
            _chat_log({"t": datetime.now().isoformat(timespec="seconds"), "q": q[:200], "source": direct["source"], "intent": direct.get("intent")})
            yield json.dumps({"type": "plan", "intent": direct.get("intent"), "analytic": True}) + NL
            yield json.dumps({"type": "delta", "text": direct["answer"]["answer_az"]}, ensure_ascii=False) + NL
            yield json.dumps({"type": "done", "ok": True, "source": direct["source"], "intent": direct.get("intent"), "answer": direct["answer"],
                              "action": direct.get("action"), "meta": {}, "analysis_id": aid}, ensure_ascii=False, default=str) + NL
        return StreamingResponse(instant(), media_type="application/x-ndjson")
    plan = plan_retrieval(q, body.page, body.page_state)
    ctx = _chat_context(q, r, body, plan)

    async def events():
        nonlocal ctx
        meta: dict = {}
        text = ""
        route: dict = {}
        t_start = time.perf_counter()
        log = {"t": datetime.now().isoformat(timespec="seconds"), "q": q[:200], "turns": len(body.messages),
               "attached_first": sorted(k for k in ctx if k not in ("mövcud_məlumat", "cari_səhifə")), "passes": 1}
        yield json.dumps({"type": "plan", "analytic": has_analytics(ctx)}) + "\n"
        try:
            for attempt in range(2):
                agen = gateway.stream(body.messages, ctx, meta)
                rerun = False
                gated = False   # building answers: release only sentences whose figures pass the number check
                held = False    # a sentence failed the check: hold the rest until the final, annotated answer
                pending = ""
                try:
                    async for kind, val in agen:
                        if kind == "plan":
                            route = val
                            periods_before = (set(plan["months"]), set(plan["dates"]))
                            changed = attempt == 0 and r is not None and merge_plan(plan, val.get("data", []), val.get("periods", []))
                            new_periods = periods_before != (plan["months"], plan["dates"])
                            # a second full pass costs a whole prompt evaluation: only when the first pass had no
                            # building data at all, or the user means a period that was not attached
                            if changed and (not has_analytics(ctx) or new_periods):
                                rerun = True
                                break
                            gated = has_analytics(ctx) or val.get("intent") == "building"
                            yield json.dumps({"type": "plan", "intent": val.get("intent"),
                                              "analytic": has_analytics(ctx)}, ensure_ascii=False) + "\n"
                            continue
                        text += val
                        if not gated:
                            out = val
                        else:
                            pending += val
                            out = ""
                            while not held:
                                m = _SENT_END.search(pending)
                                if not m:
                                    break
                                sent, pending = pending[:m.end()], pending[m.end():]
                                if unsupported_numbers({"a": sent}, ctx, q):
                                    held = True
                                    pending = sent + pending
                                    break
                                out += sent
                        if out:
                            if "first_visible_s" not in log:
                                log["first_visible_s"] = round(time.perf_counter() - t_start, 2)
                            yield json.dumps({"type": "delta", "text": out}, ensure_ascii=False) + "\n"
                finally:
                    await agen.aclose()
                if not rerun:
                    break
                # the model needs building data that was not attached: fetch it and answer again (only once)
                yield json.dumps({"type": "plan", "intent": route.get("intent"), "analytic": True, "fetching": True}) + "\n"
                ctx = _chat_context(q, r, body, plan)
                log["rerun_for"] = {"data": route.get("data"), "periods": route.get("periods")}
                log["passes"] = 2
            if not text.strip():
                raise AIUnavailable("empty_response")
            intent = route.get("intent")
            ans = {"answer_az": text.strip(), "summary": "", "evidence_ids": list(dict.fromkeys(_EID_ANY.findall(text))),
                   "possible_causes": [], "recommendations": [], "verification_actions": [], "limitations": [],
                   "data_provenance": [], "suggested_followups": []}
            # every answer is checked; small talk and general knowledge only for building-specific figures
            # (energy/money units), so general statements need no numerical evidence
            # figures repeated from earlier turns (already checked when they were given) are also traceable
            convo = " ".join(str(m.get("content", ""))[:1500] for m in body.messages[-12:])
            ans = _verify_answer(ans, r, ctx, convo, units_only=intent not in (None, "building"))
            log.update({"source": "qwen", "intent": intent, "route": route, "attached": sorted(k for k in ctx if k not in ("mövcud_məlumat", "cari_səhifə")),
                        "unsupported": ans.get("unsupported_numbers"), "total_s": round(time.perf_counter() - t_start, 2),
                        "answer": text[:300], "meta": meta})
            _chat_log(log)
            yield json.dumps({"type": "done", "ok": True, "source": "qwen", "intent": intent, "answer": ans, "meta": meta, "analysis_id": aid},
                             ensure_ascii=False, default=str) + "\n"
        except AIUnavailable as e:
            log.update({"source": "deterministic", "reason": str(e), "meta": meta, "total_s": round(time.perf_counter() - t_start, 2)})
            _chat_log(log)
            yield json.dumps({"type": "done", "ok": False, "source": "deterministic", "reason": str(e), "answer": fallback_answer(q, ctx),
                              "health": await gateway.health(force=True), "analysis_id": aid}, ensure_ascii=False, default=str) + "\n"
        except asyncio.CancelledError:
            log.update({"source": "cancelled_by_client", "meta": meta, "total_s": round(time.perf_counter() - t_start, 2)})
            _chat_log(log)
            raise

    return StreamingResponse(_heartbeat(events()), media_type="application/x-ndjson",
                             headers={"Cache-Control": "no-cache", "X-Accel-Buffering": "no"})


def finding_facts(r: dict, e: dict) -> dict:
    """Deterministic facts for one finding: the intervention it is assigned to (no double counting)
    and scenario savings = excess x recovery factor, money only when a tariff was supplied."""
    from .ai.context import _event_brief
    s = r["savings"]
    iv = next((i for i in s.get("interventions", []) if e["eid"] in i.get("events", [])), None)
    tariff = current_tariff()
    out: dict[str, Any] = {"tapıntı": _event_brief(e), "metodlar": e.get("methods"),
                           "etibar_qeydi": "Etibar 0–1 evristik göstəricidir (statistik güc, metod razılığı, miqyas, müddət), ehtimal deyil."}
    if e["selected"] and iv:
        scen = {}
        for key, sc in s["scenarios"].items():
            it = next((x for x in sc["items"] if x["key"] == iv["key"]), None)
            if it is None:
                continue
            kwh = round(max(e["excess_kwh"], 0) * it["recovery"], 0)
            scen[sc["label"]] = {"bərpa_əmsalı": round(it["recovery"], 3), "potensial_qənaət_kVt_saat": kwh,
                                 "potensial_qənaət_AZN": tariff_mod.round_money(kwh * tariff) if tariff else None}
        out["təyin_olunmuş_tədbir"] = {"ad": iv["name"], "çətinlik": iv["difficulty"], "komfort": iv["comfort"],
                                      "ssenarilər": scen, "mənbə": "Model tərəfindən hesablanıb (fərziyyə əmsalları)"}
    out["tarif"] = tariff if tariff else "Məlumat daxil edilməyib — maliyyə təsiri hesablanmır"
    return out


class ExplainOpts(BaseModel):
    eid: str
    refresh: bool = False


def _report_path(r: dict, eid: str) -> Path:
    return RUNS / r["analysis_id"] / "ai" / f"{eid}.json"


async def _explain(r: dict, e: dict, refresh: bool = False) -> dict:
    p = _report_path(r, e["eid"])
    if p.exists() and not refresh:
        out = _read_json(p, None)
        if out:
            out.setdefault("meta", {})["disk_cached"] = True
            return out
    ctx = {"cari_səhifə": "İsraf aşkarlama", "dataset_dövrü": r["dataset_period"],
           "ümumi_istehlak_kVt_saat": round(r["kpis"]["total_kwh"]), "tapıntı_faktları": finding_facts(r, e),
           "məhdudiyyətlər": r["limitations"][:4]}
    msg = [{"role": "user", "content": f"{e['eid']} tapıntısı üçün mühəndis hesabatı hazırla: problem, sübut, təsdiqlənmiş faktlar "
                                       f"(yalnız ölçülmüş/hesablanmış), fərziyyələr (Təsdiqlənməlidir), etibarın izahı, mühəndis tədbirləri, "
                                       f"təcili / qısa müddətli / uzun müddətli addımlar, qənaət imkanı və maliyyə təsiri (yalnız verilmiş "
                                       f"rəqəmlərlə; tarif yoxdursa bunu bildir), prioritet və yoxlama addımları."}]
    extra = ("Bu sorğu üçün cavab sxemi FindingReport-dur. 'confirmed_facts' yalnız VERIFIED_CONTEXT-dəki rəqəm və faktları ehtiva etsin; "
             "səbəb ehtimallarını yalnız 'hypotheses'-ə yaz. Heç bir rəqəmi özün hesablama.")
    try:
        ans, meta = await gateway.ask(msg, ctx, schema=FINDING_SCHEMA, model_cls=FindingReport, extra_system=extra, num_predict=1100)
        out = {"ok": True, "source": "qwen", "kind": "finding_report", "eid": e["eid"], "facts": ctx["tapıntı_faktları"],
               "answer": _verify_answer(ans.model_dump(), r, ctx, msg[0]["content"]), "meta": meta,
               "generated_at": datetime.now().isoformat(timespec="seconds")}
        p.parent.mkdir(parents=True, exist_ok=True)
        p.write_text(json.dumps(out, ensure_ascii=False, default=str), encoding="utf-8")
        return out
    except AIUnavailable as ex:
        return {"ok": False, "source": "deterministic", "kind": "finding_report", "eid": e["eid"], "reason": str(ex),
                "facts": ctx["tapıntı_faktları"], "answer": _fallback_report(e, ctx["tapıntı_faktları"])}


@app.post("/api/ai/explain-finding")
async def ai_explain(body: ExplainOpts):
    r, e = _find_event(body.eid)
    return await _explain(r, e, body.refresh)


@app.get("/api/ai/reports/{analysis_id}")
async def ai_reports(analysis_id: str):
    r = load_result(analysis_id)
    d = RUNS / r["analysis_id"] / "ai"
    ready = {p.stem: _read_json(p, None) for p in d.glob("EV-*.json")} if d.exists() else {}
    return {"analysis_id": r["analysis_id"], "ready": ready, "prefetch": _prefetch.get(r["analysis_id"])}


_prefetch: dict[str, dict] = {}


@app.post("/api/ai/prefetch/{analysis_id}")
async def ai_prefetch(analysis_id: str, top: int = Query(3, ge=1, le=25)):
    """Pre-generate AI engineering reports for the largest selected findings in the background,
    one at a time, so the website can show them instantly. Stops early if Ollama is unavailable."""
    import asyncio
    r = load_result(analysis_id)
    st = _prefetch.get(r["analysis_id"])
    if st and st.get("status") == "running":
        return st
    sel = sorted([e for e in r["events"] if e["selected"]], key=lambda e: -e["excess_kwh"])[:top]
    st = {"status": "running", "total": len(sel), "done": 0, "current": None, "errors": []}
    _prefetch[r["analysis_id"]] = st

    async def worker():
        for e in sel:
            # background work yields to interactive requests (chat / explain) waiting for the model
            while gateway.queue_depth > 0 or any(j["status"] == "running" for j in jobs.values()):
                await asyncio.sleep(2)
            st["current"] = e["eid"]
            out = await _explain(r, e)
            st["done"] += 1
            if not out.get("ok"):
                st["errors"].append(f"{e['eid']}: {out.get('reason')}")
                break
        st.update(status="done", current=None)

    asyncio.get_running_loop().create_task(worker())
    return st


def _fallback_report(e: dict, facts: dict) -> dict:
    h = e["hypothesis"]
    iv = facts.get("təyin_olunmuş_tədbir")
    return {"problem_az": f"{e['start']} — {e['end']} ({e['daypart']}) dövründə {e['excess_kwh']:,.0f} kVt·saat artıq enerji istehlakı.",
            "evidence": [e["evidence_short"]], "confirmed_facts": [e["evidence_short"]], "hypotheses": [h["cause"]],
            "confidence_explanation": f"Evristik etibar {e['confidence']} (ehtimal deyil); hər alternativ baza xəttinin nəticəsi sübutda ayrıca göstərilib.",
            "engineering_interventions": [iv["ad"]] if iv else [], "immediate_actions": [h["confirmation"]],
            "short_term_actions": [], "long_term_actions": [h["prevention"]],
            "saving_opportunity": "", "financial_impact": str(facts.get("tarif")), "priority": "",
            "verification_steps": [h["confirmation"]], "evidence_ids": [e["eid"]],
            "limitations": ["Lokal AI əlçatan deyil — deterministik xülasə göstərilir."], "unsupported_numbers": []}


@app.get("/api/ai/greeting")
async def ai_greeting():
    return {"greeting": GREETING}


# ------------------------------------------------------------------ exports
def _ids(s: str | None) -> list[str] | None:
    if not s:
        return None
    ids = [x for x in s.split(",") if re.fullmatch(r"(EV|WA)-[A-F0-9]{6}-\d{2}|REF-\d{2}", x)]
    return ids or None          # nothing valid: fall back to the official selection, never an empty table


@app.get("/api/export/{analysis_id}/official")
async def export_official(analysis_id: str, include: str | None = None, exclude: str | None = None):
    r = load_result(analysis_id)
    df = official_table(r, _ids(include), _ids(exclude))
    return {"rows": df.to_dict(orient="records"), "errors": validate_official(df), "analysis_id": analysis_id,
            "fingerprint": r["dataset_fingerprint"]}


@app.get("/api/export/{analysis_id}/{fmt}")
async def export_file(analysis_id: str, fmt: str, include: str | None = None, exclude: str | None = None):
    r = priced(load_result(analysis_id))   # exports use the selected tariff, like every page
    out = RUNS / r["analysis_id"] / "export"
    paths = write_exports(r, out, include_ids=_ids(include), exclude_ids=_ids(exclude))
    stem = f"WattsonAI_tapintilar_{r['analysis_id']}"
    if fmt == "xlsx":
        return FileResponse(paths["xlsx"], filename=stem + ".xlsx",
                            media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")
    if fmt == "csv":
        return FileResponse(paths["csv"], filename=stem + ".csv", media_type="text/csv")
    if fmt == "cleaned":
        return FileResponse(RUNS / r["analysis_id"] / "cleaned_with_baseline.csv", filename=f"WattsonAI_cleaned_{r['analysis_id']}.csv",
                            media_type="text/csv")
    if fmt == "presentation":
        return Response(presentation_markdown(r), media_type="text/markdown; charset=utf-8",
                        headers={"Content-Disposition": f'attachment; filename="WattsonAI_teqdimat_{r["analysis_id"]}.md"'})
    if fmt == "slides":
        return Response(presentation_html(r, _synthetic_for(r)), media_type="text/html; charset=utf-8")
    if fmt == "package":
        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", zipfile.ZIP_DEFLATED) as z:
            z.write(paths["xlsx"], "tapintilar.xlsx")
            z.write(paths["csv"], "tapintilar.csv")
            z.write(RUNS / r["analysis_id"] / "cleaned_with_baseline.csv", "cleaned_with_baseline.csv")
            z.writestr("teqdimat_7_slayd.md", presentation_markdown(r))
            z.writestr("teqdimat_7_slayd.html", presentation_html(r, _synthetic_for(r)))
            z.writestr("analysis_metadata.json", json.dumps({k: r[k] for k in ("analysis_id", "dataset_name", "dataset_fingerprint",
                                                                                 "created_at", "model_version", "model_parameters",
                                                                                 "software", "timings_s", "kpis")},
                                                            ensure_ascii=False, indent=1))
            syn = _synthetic_for(r)
            if syn:
                z.writestr("synthetic_validation.json", json.dumps(syn, ensure_ascii=False, indent=1, default=str))
        return Response(buf.getvalue(), media_type="application/zip",
                        headers={"Content-Disposition": f'attachment; filename="WattsonAI_paket_{r["analysis_id"]}.zip"'})
    raise HTTPException(404, "Naməlum format.")


# ------------------------------------------------------------------ validation results
@app.get("/api/validation")
async def validation():
    r = active_result()
    return {"synthetic": _synthetic_for(r), "baseline_cv": (r or {}).get("validation_metadata", {}).get("baseline_cv")}


# ------------------------------------------------------------------ central tariff
def _is_admin(request: Request) -> bool:
    host = request.client.host if request.client else ""
    forwarded = any(request.headers.get(h) for h in ("x-forwarded-for", "x-real-ip", "cf-connecting-ip"))
    local = host in ("127.0.0.1", "::1", "localhost", "testclient") and not forwarded
    return alerts_mod.is_admin(request.headers.get("x-wattson-admin"), local_request=local, public_demo=demo.ENABLED)


def _require_admin(request: Request) -> None:
    if not _is_admin(request):
        raise HTTPException(403, "Bu əməliyyat yalnız administrator üçündür.")


@app.get("/api/settings/tariff")
async def get_tariff():
    return tariff_mod.get(Path(os.fspath(WS_DIR)))


@app.put("/api/settings/tariff")
async def put_tariff(body: tariff_mod.TariffIn):
    return tariff_mod.put(Path(os.fspath(WS_DIR)), body)


@app.delete("/api/settings/tariff")
async def reset_tariff():
    return tariff_mod.reset(Path(os.fspath(WS_DIR)))


# ------------------------------------------------------------------ Wattson Alert
def _alert_store() -> alerts_mod.Store:
    return alerts_mod.Store(ALERTS_FILE)


def _event_hours(e: dict) -> str | None:
    hs = e.get("context", {}).get("hours_of_day") or []
    if not hs:
        return None
    return f"{min(hs):02d}:00–{max(hs) + 1 if max(hs) < 23 else 23:02d}:{'00' if max(hs) < 23 else '59'}"


def _event_savings_kwh(r: dict, e: dict) -> float | None:
    s = r.get("savings") or {}
    iv = next((i for i in s.get("interventions", []) if e["eid"] in i.get("events", [])), None)
    if not iv:
        return None
    base = s.get("scenarios", {}).get("base", {})
    it = next((x for x in base.get("items", []) if x["key"] == iv["key"]), None)
    return max(e["excess_kwh"], 0) * it["recovery"] if it else None


def _alert_from_event(r: dict, e: dict, source: str, detection: dict | None = None) -> dict:
    t = current_tariff()
    hyp = e.get("hypothesis") or {}
    name = (r.get("building_configuration") or {}).get("name")
    period = e["start"][:10] + ("" if e["end"][:10] == e["start"][:10] else f" — {e['end'][:10]}")
    title = f"{e['daypart'].capitalize()}: {period} dövründə gözləniləndən {round((e.get('rel_excess') or 0) * 100)}% çox istehlak"
    desc = e.get("evidence_short") or ""
    det_at = detection.get("detected_at") if detection else None
    return alerts_mod.new_alert(
        source=source, severity=alerts_mod.severity_of(e["excess_kwh"], e.get("confidence"), e.get("rel_excess")),
        title=title, description=desc, dataset_id=r.get("dataset_id"), analysis_id=r["analysis_id"], finding_id=e["eid"],
        event_start=e["start"][:10] + "T" + (_event_hours(e) or "00:00")[:5] + ":00", event_end=e["end"][:10],
        detected_at=det_at, detection_method=(detection or {}).get("method") or "retrospective",
        excess_kwh=float(e["excess_kwh"]), savings_kwh=_event_savings_kwh(r, e), tariff=t,
        cause=hyp.get("cause"), recommendation=hyp.get("prevention") or hyp.get("confirmation"),
        confidence=e.get("confidence"), hours=_event_hours(e), building=name, evidence_ids=[e["eid"]],
        dedup_extra="" if source == "historical_analysis" else "replay")


@app.get("/api/alerts")
async def alerts_list(request: Request):
    items = sorted(_alert_store().all(), key=lambda a: a.get("createdAt", ""), reverse=True)
    s = alerts_mod.get_settings()
    last = alerts_mod.last_delivery()
    return {"alerts": items[:200], "unread": sum(1 for a in items if not a.get("read")),
            "email": {"configured": alerts_mod.configured(), "enabled": s.email_enabled, "last_sent_at": last.get("at") if last else None},
            "admin": _is_admin(request)}


@app.post("/api/alerts/{alert_id}/read")
async def alerts_read(alert_id: str):
    if not re.fullmatch(r"AL-[A-F0-9]{12}", alert_id):
        raise HTTPException(400, "Yanlış identifikator.")
    return {"updated": _alert_store().mark_read(alert_id)}


@app.post("/api/alerts/read-all")
async def alerts_read_all():
    return {"updated": _alert_store().mark_read(None)}


def _notify_completed_analysis(r: dict) -> dict:
    """Trusted server-side event after an analysis completed successfully (also for anonymous public visitors).
    The server alone decides: alerts are built from the validated official findings, the recipient is the fixed
    configured operator address, and the e-mail is rate limited (per workspace, global, per dataset fingerprint, once
    per analysis). The browser cannot trigger, address or word this e-mail."""
    st = _alert_store()
    created = []
    for e in sorted([e for e in r.get("events", []) if e.get("selected")], key=lambda e: e["start"]):
        a, new = st.upsert(_alert_from_event(r, e, "historical_analysis"))
        if new:
            created.append(a)
    s = alerts_mod.get_settings()
    meaningful = [a for a in created if alerts_mod.SEV_RANK[a["severity"]] >= alerts_mod.SEV_RANK[s.min_severity]]
    for a in created:
        if a not in meaningful:
            st.update(a["id"], deliveryStatus="suppressed", deliveryNote="Xəbərdarlıq səviyyəsi minimum həddən aşağıdır.")
    if not meaningful:
        return {"email": None, "created": len(created), "note": "no_meaningful_findings"}
    sid = demo.SESSION.get() if demo.ENABLED else None
    summ = alerts_mod.new_alert(
        source="historical_analysis", severity=max((a["severity"] for a in meaningful), key=lambda x: alerts_mod.SEV_RANK[x]),
        title=f"Analiz xülasəsi: {len(meaningful)} rəsmi tapıntı", description=f"Dataset: {r.get('dataset_name')}",
        dataset_id=r.get("dataset_id"), analysis_id=r["analysis_id"], finding_id=None,
        event_start=r["dataset_period"]["start"][:10] + "T00:00:00", event_end=r["dataset_period"]["end"][:10],
        excess_kwh=sum(a["excessEnergyKwh"] or 0 for a in meaningful), tariff=current_tariff(),
        building=(r.get("building_configuration") or {}).get("name"), dedup_extra="summary")
    summ["read"] = True
    summ, new = st.upsert(summ)
    if not new:
        return {"email": None, "created": len(created), "note": "already_notified"}

    def mark(status: str, note: str) -> dict:
        st.update(summ["id"], deliveryStatus=status, deliveryNote=note)
        for a in meaningful:
            st.update(a["id"], deliveryStatus=status if status != "pending" else "suppressed",
                      deliveryNote=note if status != "pending" else "Xülasə e-poçtuna daxil edilib.")
        return {"email": status, "created": len(created), "note": note}

    why = alerts_mod.gate(summ, s, admin=False, trusted=True)
    if why == "not_configured":
        return mark("not_configured", "E-poçt konfiqurasiya edilməyib (SMTP məlumatları yoxdur).")
    if why:
        return mark("suppressed", why)
    why = alerts_mod.reserve_completed_analysis(fingerprint=r.get("dataset_fingerprint"), analysis_id=r["analysis_id"], session=sid, settings=s)
    if why:
        return mark("suppressed", why)
    base = alerts_mod.email_config()["public_url"]
    if s.historical_mode == "individual":           # administrator option: one e-mail per meaningful finding (bounded)
        for a in sorted(meaningful, key=lambda a: -(a["excessEnergyKwh"] or 0))[: s.individual_max_per_analysis]:
            alerts_mod.dispatch(st, a, admin=False, session=sid, trusted=True)
        st.update(summ["id"], deliveryStatus="suppressed", deliveryNote="Fərdi e-poçt rejimi: tapıntılar ayrıca göndərilir.")
        return {"email": "individual", "created": len(created)}
    items = sorted(meaningful, key=lambda a: -(a["excessEnergyKwh"] or 0))[:10]
    links = {a["id"]: f"{base}/live?alert={alerts_mod.make_link(sid, r['analysis_id'], a['findingId'], a['eventStartAt'], a['id'])}" for a in items}
    subj, h, t = alerts_mod.render_summary(meaningful, r, current_tariff(), links[items[0]["id"]], links=links)
    mark("pending", "Göndərilir…")
    alerts_mod.deliver_async(st, summ, subj, h, t)
    return {"email": "summary", "created": len(created)}


class HistoricalAlertsIn(BaseModel):
    analysis_id: str
    notify: bool = True


@app.post("/api/alerts/historical")
async def alerts_historical(body: HistoricalAlertsIn, request: Request):
    """One alert per OFFICIAL finding of the active analysis (deduplicated: running it again creates nothing new).
    E-mail: one consolidated summary (default) or individual e-mails, only for the administrator."""
    r = active_result()
    if not r or r["analysis_id"] != _safe_id(body.analysis_id):
        raise HTTPException(409, "Bu analiz aktiv deyil.")
    st = _alert_store()
    created = []
    for e in sorted([e for e in r["events"] if e.get("selected")], key=lambda e: e["start"]):
        a, new = st.upsert(_alert_from_event(r, e, "historical_analysis"))
        if new:
            created.append(a)
    admin = _is_admin(request)
    sid = demo.SESSION.get() if demo.ENABLED else None
    s = alerts_mod.get_settings()
    meaningful = [a for a in created if alerts_mod.SEV_RANK[a["severity"]] >= alerts_mod.SEV_RANK[s.min_severity]]
    email = None
    if body.notify and created:
        if s.historical_mode == "individual":
            for a in meaningful[: s.max_per_hour]:
                alerts_mod.dispatch(st, a, admin=admin, session=sid)
            email = "individual"
        else:
            # summary: one record carries the delivery status of the consolidated e-mail
            summ = alerts_mod.new_alert(
                source="historical_analysis", severity=max((a["severity"] for a in created), key=lambda x: alerts_mod.SEV_RANK[x]),
                title=f"Analiz xülasəsi: {len(created)} rəsmi tapıntı", description=f"Dataset: {r.get('dataset_name')}",
                dataset_id=r.get("dataset_id"), analysis_id=r["analysis_id"], finding_id=None,
                event_start=r["dataset_period"]["start"][:10] + "T00:00:00", event_end=r["dataset_period"]["end"][:10],
                excess_kwh=sum(a["excessEnergyKwh"] or 0 for a in created), tariff=current_tariff(),
                building=(r.get("building_configuration") or {}).get("name"), dedup_extra="summary")
            summ["read"] = True
            summ, new = st.upsert(summ)
            if new:
                why = alerts_mod.gate(summ, s, admin=admin)
                if why == "not_configured":
                    st.update(summ["id"], deliveryStatus="not_configured", deliveryNote="E-poçt konfiqurasiya edilməyib.")
                elif why:
                    st.update(summ["id"], deliveryStatus="suppressed", deliveryNote=why)
                else:
                    top = max(created, key=lambda a: a["excessEnergyKwh"] or 0)
                    tok = alerts_mod.make_link(sid, r["analysis_id"], top["findingId"], top["eventStartAt"], summ["id"])
                    subj, h, t = alerts_mod.render_summary(created, r, current_tariff(), f"{alerts_mod.email_config()['public_url']}/live?alert={tok}")
                    alerts_mod.deliver_async(st, summ, subj, h, t)
            email = "summary"
        for a in created:
            if a["deliveryStatus"] == "pending" and email == "summary":
                st.update(a["id"], deliveryStatus="suppressed", deliveryNote="Xülasə e-poçtuna daxil edilib.")
    return {"created": len(created), "total_official": sum(1 for e in r["events"] if e.get("selected")), "email_mode": email}


class ReplayAlertIn(BaseModel):
    analysis_id: str
    finding_id: str
    sim_time: str | None = Field(None, max_length=25)


def _causal_for(r: dict, e: dict) -> dict:
    p = RUNS / r["analysis_id"] / "causal.json"
    cache = _read_json(p, {})
    if e["eid"] in cache:
        return cache[e["eid"]]
    ts = json.loads((RUNS / r["analysis_id"] / "timeseries.json").read_text())
    det = causal_detection(ts, e)
    cache[e["eid"]] = det
    try:
        p.write_text(json.dumps(cache, ensure_ascii=False), encoding="utf-8")
    except OSError:
        pass
    return det


@app.get("/api/replay/{analysis_id}/detections")
async def replay_detections(analysis_id: str):
    """Causal (no look-ahead) detection moment of every official finding, for the historical replay."""
    r = load_result(analysis_id)
    out = {}
    for e in r["events"]:
        if e.get("selected"):
            d = await asyncio.get_running_loop().run_in_executor(None, contextvars.copy_context().run, _causal_for, r, e)
            out[e["eid"]] = {k: v for k, v in d.items() if k != "trace"} | {"start": e["start"], "end": e["end"]}
    return {"analysis_id": r["analysis_id"], "detections": out,
            "method": "Kauzal detektor: hər gün yalnız əvvəlki 56 gündəki oxşar (eyni gün tipi, yaxın temperatur) günlərlə müqayisə olunur."}


@app.post("/api/alerts/replay")
async def alerts_replay(body: ReplayAlertIn, request: Request):
    """Historical replay reached a finding: a SIMULATION notification. Values come from the server-side finding, never
    from the client; the detection moment is the causal one (or labelled retrospective)."""
    r = active_result()
    if not r or r["analysis_id"] != _safe_id(body.analysis_id):
        raise HTTPException(409, "Bu analiz aktiv deyil.")
    e = next((x for x in r["events"] if x["eid"] == body.finding_id and x.get("selected")), None)
    if e is None:
        raise HTTPException(404, "Rəsmi tapıntı tapılmadı.")
    det = await asyncio.get_running_loop().run_in_executor(None, contextvars.copy_context().run, _causal_for, r, e)
    a = _alert_from_event(r, e, "historical_replay", det)
    if not det.get("detected"):
        a["detectionMethod"] = "retrospective"
        a["detectedAt"] = None
        a["description"] = (a["description"] + " Qeyd: kauzal detektor bu tapıntını dövr ərzində aşkarlaya bilmədi — retrospektiv analiz nəticəsidir.").strip()
    st = _alert_store()
    a, new = st.upsert(a)
    if new:
        a = alerts_mod.dispatch(st, a, admin=_is_admin(request), session=demo.SESSION.get() if demo.ENABLED else None) or a
    return {"alert": a, "created": new, "detection": {k: v for k, v in det.items() if k != "trace"}}


SYN_SCENARIOS = {
    "holiday": ("Bayram günü boş binada avadanlıq iş rejimində qalıb", "Təqvimə bağlı 'boş bina' rejimini tətbiq edin."),
    "chiller": ("Çillerin səmərəliliyi azalıb (modelləşdirilmiş COP düşüşü)", "Çillerin texniki xidmətini planlaşdırın, COP-u izləyin."),
    "afterhours": ("İş saatlarından sonra lazımsız istehlak", "İnsan sayına əsaslanan söndürmə qaydasını tətbiq edin."),
    "conflict": ("İsitmə və soyutma eyni vaxtda işləyir", "Deadband və keçid kilidini (interlock) aktivləşdirin."),
    "meeting": ("Boş iclas otağı kondisioner edilir", "Rezervasiyaya əsaslanan hazırlıq və boş otaq rejimi tətbiq edin."),
    "policy": ("Simulyasiyada qayda pozuntusu aşkarlandı", "Təklif olunan qorunma siyasətini simulyasiyada tətbiq edin."),
}


class SimAlertIn(BaseModel):
    scenario: str = Field(..., max_length=20)
    sim_time: str = Field(..., max_length=25)
    excess_kwh: float | None = Field(None, ge=0, le=100000)
    room_ids: list[str] = Field(default_factory=list, max_length=20)
    equipment_ids: list[str] = Field(default_factory=list, max_length=20)
    detail: str | None = Field(None, max_length=300)


@app.post("/api/alerts/simulation")
async def alerts_simulation(body: SimAlertIn, request: Request):
    """A clearly labelled SYNTHETIC simulation alert (demo scenario or policy violation in Wattson Live)."""
    if body.scenario not in SYN_SCENARIOS:
        raise HTTPException(400, "Naməlum ssenari.")
    if not re.fullmatch(r"\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?", body.sim_time):
        raise HTTPException(400, "Yanlış simulyasiya vaxtı.")
    ok_id = re.compile(r"[A-Za-z0-9_\-:.]{1,40}")
    if not all(ok_id.fullmatch(x) for x in body.room_ids + body.equipment_ids):
        raise HTTPException(400, "Yanlış otaq və ya avadanlıq identifikatoru.")
    title, rec = SYN_SCENARIOS[body.scenario]
    a = alerts_mod.new_alert(
        source="synthetic_simulation", severity="warning", title=title,
        description=(body.detail or "Nümunə simulyasiya ssenarisi — real ölçmə deyil."),
        dataset_id=None, analysis_id=None, finding_id=None, event_start=body.sim_time[:16] + ":00", detected_at=body.sim_time[:16] + ":00",
        detection_method="simulation", excess_kwh=body.excess_kwh, tariff=current_tariff(), recommendation=rec,
        room_ids=body.room_ids, equipment_ids=body.equipment_ids, scenario=body.scenario,
        location_note="Təmsili (modelləşdirilmiş) yer — virtual binada nümunə otaq/avadanlıq.",
        building=building_config().name, dedup_extra=f"{body.scenario}|{body.sim_time[:13]}")
    st = _alert_store()
    a, new = st.upsert(a)
    if new:
        a = alerts_mod.dispatch(st, a, admin=_is_admin(request), session=demo.SESSION.get() if demo.ENABLED else None) or a
    return {"alert": a, "created": new}


@app.get("/api/alerts/settings")
async def alerts_settings_get(request: Request):
    admin = _is_admin(request)
    c = alerts_mod.email_config()
    last = alerts_mod.last_delivery()
    h, d = alerts_mod.recent_counts()
    out = {"settings": alerts_mod.get_settings().model_dump(), "admin": admin, "admin_configured": bool(alerts_mod.admin_token()) or not demo.ENABLED,
           "email": {"configured": alerts_mod.configured(), "recipient_masked": alerts_mod.mask_email(c["recipient"]),
                     "last_sent_at": last.get("at") if last else None, "sent_last_hour": h, "sent_last_day": d,
                     "transport": "SMTP (pulsuz, öz hesabınız)"},
           "live_telemetry_available": False}
    if admin:
        out["email"].update({"recipient": c["recipient"], "host": c["host"], "port": c["port"], "username_set": bool(c["username"]),
                             "password_set": c["password_set"], "enabled_env": c["enabled_env"]})
    return out


@app.put("/api/alerts/settings")
async def alerts_settings_put(body: alerts_mod.AlertSettings, request: Request):
    _require_admin(request)
    return alerts_mod.put_settings(body).model_dump()


@app.post("/api/alerts/test-email")
async def alerts_test_email(request: Request):
    """Administrator only: sends ONE test e-mail to the configured recipient (never to an address from the request)."""
    _require_admin(request)
    if not alerts_mod.configured():
        raise HTTPException(409, "E-poçt konfiqurasiya edilməyib: WATTSON_EMAIL_* dəyişənlərini təyin edin.")
    h, d = alerts_mod.recent_counts()
    s = alerts_mod.get_settings()
    if h >= s.max_per_hour or d >= s.max_per_day:
        raise HTTPException(429, "E-poçt limiti dolub.")
    a = alerts_mod.new_alert(source="synthetic_simulation", severity="info", title="Test bildirişi: e-poçt kanalı işləyir",
                             description="Bu, Wattson AI bildiriş sisteminin test məktubudur.", dataset_id=None, analysis_id=None,
                             finding_id=None, event_start=datetime.now().strftime("%Y-%m-%dT%H:%M:00"), tariff=current_tariff(),
                             recommendation="Heç bir tədbir tələb olunmur.", location_note="Test", dedup_extra=uuid.uuid4().hex)
    st = _alert_store()
    st.upsert(a)
    h_, t_ = alerts_mod.render(a, f"{alerts_mod.email_config()['public_url']}/live", None)
    result: dict = {}
    await asyncio.get_running_loop().run_in_executor(None, lambda: alerts_mod.deliver_async(st, a, "Wattson AI | Test bildirişi", h_, t_, on_done=result.update, sync=True))
    if result.get("status") != "sent":
        raise HTTPException(502, f"Göndərilmədi: {result.get('error')}")
    return {"status": "sent", "to": alerts_mod.mask_email(alerts_mod.email_config()["recipient"])}


@app.get("/api/alerts/link/{token}")
async def alerts_link(token: str, request: Request):
    """Opens an e-mail deep link: returns the finding/date it points to. On the public demo a link into a visitor's
    private workspace opens only for the administrator (token header) or for that same workspace; the link token is
    random, single-purpose and expires after 14 days."""
    v = alerts_mod.resolve_link(token)
    if not v:
        raise HTTPException(404, "Keçid etibarsızdır və ya vaxtı bitib.")
    if demo.ENABLED and v.get("session") and v["session"] != demo.SESSION.get() and not _is_admin(request):
        raise HTTPException(403, "Bu keçid ziyarətçinin şəxsi analizinə aparır və yalnız administrator üçün açılır. "
                                 "Tənzimləmələr → Bildirişlər bölməsində administrator açarını daxil edin və keçidi yenidən açın.")
    resp = JSONResponse({"analysis_id": v.get("analysis_id"), "finding_id": v.get("finding_id"), "at": v.get("at"), "alert_id": v.get("alert")})
    if demo.ENABLED and v.get("session"):
        resp.set_cookie(demo.COOKIE, v["session"], max_age=demo.WORKSPACE_S, httponly=True, samesite="lax", path="/", secure=True)
    return resp


# ------------------------------------------------------------------ independent engineering analysis
from .engineering import service as eng   # noqa: E402
from .engineering.references import REFERENCES as ENG_REFS, DEFAULT_ASSUMPTIONS as ENG_ASSUMPTIONS   # noqa: E402

_eng_jobs: dict[str, dict] = {}       # real result path -> status
_eng_lock = threading.Lock()


def _eng_dir(aid: str) -> Path:
    return RUNS / _safe_id(aid) / "engineering"


def _eng_work(aid: str, res_dir: Path, ts_path: Path, building: dict, tariff: float, events: list[dict], key: str) -> None:
    try:
        ts = json.loads(ts_path.read_text())
        res, _ = eng.analyse(ts, building, tariff, events)
        res["analysis_id"] = aid
        res_dir.mkdir(parents=True, exist_ok=True)
        tmp = res_dir / "result.tmp"
        tmp.write_text(json.dumps(res, ensure_ascii=False, default=float), encoding="utf-8")
        os.replace(tmp, res_dir / "result.json")
        _eng_jobs[key] = {"status": "done"}
    except Exception as e:  # noqa: BLE001
        _eng_jobs[key] = {"status": "error", "error": str(e)[:300]}


class EngRunIn(BaseModel):
    analysis_id: str


@app.post("/api/engineering/run")
async def engineering_run(body: EngRunIn):
    r = active_result()
    if not r or r["analysis_id"] != _safe_id(body.analysis_id):
        raise HTTPException(409, "Bu analiz aktiv deyil.")
    if r["analysis_id"] == reference_demo.REF_ID:
        raise HTTPException(409, "Referans analizi statikdir; yenidən hesablanmır.")
    res_dir = _eng_dir(r["analysis_id"])
    key = str(Path(os.fspath(res_dir)))
    with _eng_lock:
        if _eng_jobs.get(key, {}).get("status") == "running":
            return {"status": "running"}
        if any(j.get("status") == "running" for j in _eng_jobs.values()):
            raise HTTPException(429, "Başqa mühəndislik analizi icra olunur. Bir az sonra yenidən cəhd edin.")
        _eng_jobs[key] = {"status": "running", "started": time.time()}
    ts_path = RUNS / r["analysis_id"] / "timeseries.json"
    threading.Thread(target=_eng_work, args=(r["analysis_id"], Path(os.fspath(res_dir)), Path(os.fspath(ts_path)), r["building_configuration"],
                                            current_tariff(), r["events"], key), daemon=True).start()
    return {"status": "running"}


@app.get("/api/engineering/references")
async def engineering_references():
    return {"references": ENG_REFS, "assumptions": ENG_ASSUMPTIONS}


@app.get("/api/engineering/{analysis_id}")
async def engineering_result(analysis_id: str):
    r = load_result(analysis_id)
    res_dir = _eng_dir(r["analysis_id"])
    key = str(Path(os.fspath(res_dir)))
    job = _eng_jobs.get(key)
    p = res_dir / "result.json"
    if job and job["status"] == "running":
        return {"status": "running", "elapsed_s": round(time.time() - job.get("started", time.time()))}
    if p.exists():
        return {"status": "done", "result": eng.reprice(json.loads(p.read_text(encoding="utf-8")), current_tariff())}
    if job and job["status"] == "error":
        return {"status": "error", "error": job["error"]}
    return {"status": "none"}


@app.get("/api/engineering/{analysis_id}/export.xlsx")
async def engineering_export(analysis_id: str):
    r = load_result(analysis_id)
    p = _eng_dir(r["analysis_id"]) / "result.json"
    if not p.exists():
        raise HTTPException(404, "Mühəndislik analizi hələ icra olunmayıb.")
    res = eng.reprice(json.loads(p.read_text(encoding="utf-8")), current_tariff())
    out = _eng_dir(r["analysis_id"]) / "WattsonAI_muhendislik_analizi.xlsx"
    await asyncio.get_running_loop().run_in_executor(None, eng.write_excel, Path(os.fspath(out)), res)
    return FileResponse(out, filename=f"WattsonAI_muhendislik_{r['analysis_id']}.xlsx",
                        media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet")


# ------------------------------------------------------------------ official energy-efficiency report (CM decision No. 258)
from . import energy_report   # noqa: E402

REPORT_TEMPLATE = Path(os.environ.get("WATTSON_REPORT_TEMPLATE", str(Path(__file__).resolve().parents[2] / "data" / "reports" / "form_258.docx")))
REPORT_INPUTS = demo.Scoped(DATA_DIR, "energy_report_inputs.json", False) if demo.ENABLED else DATA_DIR / "energy_report_inputs.json"


def _report_inputs() -> dict:
    return _read_json(REPORT_INPUTS, {}) if Path(os.fspath(REPORT_INPUTS)).exists() else {}


def _report_result() -> dict:
    r = active_result()
    if not r:
        raise HTTPException(409, "Dataset yüklənməyib və ya aktiv analiz yoxdur: əvvəlcə dataset yükləyib analiz edin.")
    return r


class ReportInputsIn(BaseModel):
    inputs: dict = {}
    mode: str = "actual"          # "actual" (facts only) | "demo" (sample organisation, marked "NÜMUNƏ")


def _mode(m: str | None) -> str:
    return "demo" if m == "demo" else "actual"


@app.get("/api/reports/energy-efficiency")
async def energy_report_get(mode: str = "actual"):
    r = _report_result()
    m = energy_report.build_model(r, _report_inputs(), _mode(mode))
    m["template_available"] = Path(os.fspath(REPORT_TEMPLATE)).exists()
    return m


@app.put("/api/reports/energy-efficiency/inputs")
async def energy_report_save(body: ReportInputsIn):
    if len(json.dumps(body.inputs, ensure_ascii=False)) > 20000:
        raise HTTPException(413, "Məlumat həddən artıq böyükdür.")
    clean_in = energy_report.clean_inputs(body.inputs)
    p = Path(os.fspath(REPORT_INPUTS))
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(json.dumps(clean_in, ensure_ascii=False, indent=1), encoding="utf-8")
    m = energy_report.build_model(_report_result(), clean_in, _mode(body.mode))
    m["template_available"] = Path(os.fspath(REPORT_TEMPLATE)).exists()
    return m


@app.post("/api/reports/energy-efficiency/docx")
async def energy_report_docx(body: ReportInputsIn | None = None):
    r = _report_result()
    if not Path(os.fspath(REPORT_TEMPLATE)).exists():
        raise HTTPException(503, "Rəsmi hesabat şablonu serverdə tapılmadı.")
    inputs = energy_report.clean_inputs(body.inputs) if body and body.inputs else _report_inputs()
    m = energy_report.build_model(r, inputs, _mode(body.mode if body else None))
    out = RUNS / r["analysis_id"] / "report" / m["filename"]
    await asyncio.get_running_loop().run_in_executor(None, energy_report.write_docx, Path(os.fspath(REPORT_TEMPLATE)), m, Path(os.fspath(out)))
    return FileResponse(out, filename=m["filename"], media_type="application/vnd.openxmlformats-officedocument.wordprocessingml.document")
