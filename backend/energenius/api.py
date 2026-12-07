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


def _state() -> dict:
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
            "timings_s", "limitations", "model_parameters", "software", "contamination_log", "forecast")
    return {k: r.get(k) for k in keys}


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


def _direct_answer(q: str, r: dict | None) -> dict | None:
    """Deterministic chat answers: allowlisted Wattson Live commands and numerical questions about the active
    analysis (computed from the full hourly series). None when the question needs the language model."""
    try:
        floors = building_config().floors
    except Exception:  # noqa: BLE001 - a broken config must not break the chat
        floors = None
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
    tariff = s.get("tariff_azn_per_kwh")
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
                                 "potensial_qənaət_AZN": round(kwh * tariff, 0) if tariff else None}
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
            "confidence_explanation": f"Evristik etibar {e['confidence']}; {e['methods']['agreeing_methods']}/{e['methods']['total_methods']} metod razıdır.",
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
    return [x for x in s.split(",") if re.fullmatch(r"EV-[A-F0-9]{6}-\d{2}", x)]


@app.get("/api/export/{analysis_id}/official")
async def export_official(analysis_id: str, include: str | None = None, exclude: str | None = None):
    r = load_result(analysis_id)
    df = official_table(r, _ids(include), _ids(exclude))
    return {"rows": df.to_dict(orient="records"), "errors": validate_official(df), "analysis_id": analysis_id,
            "fingerprint": r["dataset_fingerprint"]}


@app.get("/api/export/{analysis_id}/{fmt}")
async def export_file(analysis_id: str, fmt: str, include: str | None = None, exclude: str | None = None):
    r = load_result(analysis_id)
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
