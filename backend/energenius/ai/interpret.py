"""Shared AI interpretation of a completed analysis.

Generated once per analysis, inside the analysis pipeline (stage "interpret"), from a compact structured summary of the
deterministic results — never from the raw dataset. Every sentence is checked against that summary: sentences with
numbers that are not in it, or with evidence IDs that do not exist, are dropped. The validated artifact is stored with
the run and reused by every page (and by the chat), so pages do not each ask the model again.

Cache key: dataset fingerprint + analysis configuration + model + software version + the facts themselves. Re-analysing
the same file with the same settings reuses the interpretation instead of spending another CPU inference on it.
"""
from __future__ import annotations

import hashlib
import json
import re
from datetime import datetime
from pathlib import Path
from typing import Any

from pydantic import BaseModel, Field

from .gateway import AIUnavailable, gateway, unsupported_numbers

_EID = re.compile(r"EV-[A-F0-9]{6}-\d{2}")


class Interpretation(BaseModel):
    overview: str = ""
    patterns: list[str] = Field(default_factory=list)
    findings: list[str] = Field(default_factory=list)
    recommendations: list[str] = Field(default_factory=list)
    cautions: list[str] = Field(default_factory=list)


_L = {"type": "array", "items": {"type": "string", "maxLength": 240}, "maxItems": 3}
SCHEMA = {"type": "object", "properties": {"overview": {"type": "string"}, "patterns": _L, "findings": _L,
                                           "recommendations": _L, "cautions": {**_L, "maxItems": 2}},
          "required": ["overview", "patterns", "findings", "recommendations", "cautions"]}

INSTRUCTION = (
    "Interpret this completed building energy analysis for the building's facility manager, in Azerbaijani.\n"
    "- overview: 2-3 sentences: what the analysis shows overall.\n"
    "- patterns: meaningful patterns (time of day, workday vs non-working day, season/month, temperature).\n"
    "- findings: the most important findings, each citing its EV-... ID and what it most likely means (hypothesis).\n"
    "- recommendations: concrete, comfort-safe engineering actions tied to the findings; savings are estimates.\n"
    "- cautions: what must be verified on site or what the data cannot show.\n"
    "At most 3 items per list (2 cautions); every item is ONE short sentence. Keep the whole answer compact. "
    "Use only numbers present in VERIFIED_CONTEXT, copied exactly (rounding allowed). Never compute new numbers. "
    "Causes are hypotheses (təsdiqlənməlidir), never confirmed failures. Estimated savings are not guaranteed."
)


def facts(r: dict) -> dict:
    """Compact summary of the deterministic results (a few hundred tokens, not the dataset)."""
    k = r["kpis"]
    sel = sorted((e for e in r["events"] if e["selected"]), key=lambda e: -e["excess_kwh"])[:6]
    s = r["savings"]
    base = s["scenarios"].get("base") or next(iter(s["scenarios"].values()))
    p = r["dataset_period"]
    return {
        "dövr": f"{p['start'][:10]} — {p['end'][:10]}",
        "ümumi_istehlak_kVt_saat": round(k["total_kwh"]),
        "gözlənilən_istehlak_kVt_saat": round(k["expected_kwh"]),
        "aşkarlanan_artıq_kVt_saat": round(k["excess_kwh"]),
        "israf_payı_faiz": round(k["waste_share"] * 100, 1) if k.get("waste_share") is not None else None,
        "seçilmiş_tapıntı_sayı": k["events_selected"],
        "aylar": [{"ay": m["label"], "faktiki_kVt_saat": round(m["actual"]), "gözlənilən_kVt_saat": round(m["expected"])}
                  for m in r["monthly"]],
        "tapıntılar": [{"id": e["eid"], "dövr": f"{e['start'][:10]} — {e['end'][:10]}", "gün_hissəsi": e["daypart"],
                        "növ": e.get("kind"), "artıq_kVt_saat": round(e["excess_kwh"]),
                        "nisbi_artıq_faiz": round(e["rel_excess"] * 100, 1) if e.get("rel_excess") is not None else None,
                        "etibar_evristik": round(e["confidence"], 2), "fərziyyə": e["hypothesis"]["cause"][:160],
                        "yoxlama": e["hypothesis"].get("confirmation", "")[:120]} for e in sel],
        "qənaət_əsas_ssenari": {"illik_kVt_saat": round(base["total_annual_kwh"]),
                                "tədbirlər": [{"ad": i["name"], "illik_kVt_saat": round(i["annual_kwh"])} for i in base["items"] if i["annual_kwh"]][:5],
                                "qeyd": "Model qiymətləndirməsidir (bərpa əmsalları fərziyyədir), zəmanət deyil."},
        "tarif": s.get("tariff_azn_per_kwh") or "daxil edilməyib — pul ifadəsi yoxdur",
        "məhdudiyyətlər": [str(x)[:160] for x in r.get("limitations", [])[:3]],
    }


def config_hash(r: dict) -> str:
    cfg = {"detection": r.get("model_parameters"), "building": r.get("building_configuration"),
           "tariff": r.get("savings", {}).get("tariff_azn_per_kwh")}
    return hashlib.sha256(json.dumps(cfg, sort_keys=True, default=str).encode()).hexdigest()[:16]


def cache_key(r: dict, f: dict, model: str, version: str) -> str:
    raw = json.dumps([r["dataset_fingerprint"], config_hash(r), model, version, f], sort_keys=True, ensure_ascii=False, default=str)
    return hashlib.sha256(raw.encode()).hexdigest()[:24]


def _validated(items: list[str], ctx: dict, known: set[str]) -> tuple[list[str], int]:
    keep, dropped = [], 0
    for t in items:
        t = str(t).strip()
        if not t:
            continue
        if unsupported_numbers({"a": t}, ctx) or any(x not in known for x in _EID.findall(t)):
            dropped += 1
            continue
        keep.append(t)
    return keep, dropped


async def interpret(r: dict, cache_dir: Path, version: str) -> dict:
    """Returns the interpretation artifact. status: "ok" | "unavailable" (model not reachable / invalid output)."""
    f = facts(r)
    key = cache_key(r, f, gateway.model, version)
    base = {"analysis_id": r["analysis_id"], "dataset_fingerprint": r["dataset_fingerprint"], "config_hash": config_hash(r),
            "model": gateway.model, "model_version": version, "cache_key": key}
    hit = cache_dir / f"{key}.json"
    if hit.exists():
        try:
            prev = json.loads(hit.read_text(encoding="utf-8"))
            return {**prev, **base, "reused_from": prev.get("analysis_id"), "status": "ok"}
        except Exception:  # noqa: BLE001
            pass
    try:
        ans, meta = await gateway.ask([{"role": "user", "content": INSTRUCTION}], f, schema=SCHEMA, model_cls=Interpretation,
                                      num_predict=1600)
    except AIUnavailable as e:
        return {**base, "status": "unavailable", "reason": str(e), "generated_at": datetime.now().isoformat(timespec="seconds")}
    known = {e["eid"] for e in r["events"]}
    out: dict[str, Any] = {}
    dropped = 0
    ov, d = _validated([ans.overview], f, known)
    out["overview"], dropped = (ov[0] if ov else ""), dropped + d
    for field in ("patterns", "findings", "recommendations", "cautions"):
        out[field], d = _validated(getattr(ans, field), f, known)
        dropped += d
    if not out["overview"] and not any(out[x] for x in ("patterns", "findings", "recommendations")):
        return {**base, "status": "unavailable", "reason": "no_verifiable_content", "dropped_sentences": dropped,
                "generated_at": datetime.now().isoformat(timespec="seconds")}
    art = {**base, "status": "ok", "content": out, "dropped_sentences": dropped, "facts": f,
           "meta": {k: meta.get(k) for k in ("latency_s", "prompt_eval_count", "eval_count")},
           "generated_at": datetime.now().isoformat(timespec="seconds")}
    cache_dir.mkdir(parents=True, exist_ok=True)
    hit.write_text(json.dumps(art, ensure_ascii=False, default=str), encoding="utf-8")
    return art
