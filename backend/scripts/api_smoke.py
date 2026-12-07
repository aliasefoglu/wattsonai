"""End-to-end API smoke test against a running backend (default http://127.0.0.1:8000).

Usage (from backend/):  python scripts/api_smoke.py [dataset.xlsx] [equipment.xlsx] [--ai]
Uploads the dataset, runs the analysis job, polls progress and checks every read/export endpoint.
With --ai it also calls the local Qwen model through /api/ai/chat and /api/ai/explain-finding."""
import json
import sys
import time
from pathlib import Path

import httpx

BASE = "http://127.0.0.1:8000"
ROOT = Path(__file__).resolve().parents[2]
args = [a for a in sys.argv[1:] if not a.startswith("--")]
DS = Path(args[0]) if args else ROOT / "data/samples/Dataset_2025_ENERGY_AI_HACKATHON_v2.xlsx"
EQ = Path(args[1]) if len(args) > 1 else ROOT / "data/samples/Avadanliqlar_Uzre_Illik_Istehlak_2025_v2.xlsx"
AI = "--ai" in sys.argv
results = []


def check(name, cond, info=""):
    results.append((name, bool(cond)))
    print(("PASS " if cond else "FAIL ") + name + (f"  [{info}]" if info else ""), flush=True)


c = httpx.Client(base_url=BASE, timeout=600)
check("health", c.get("/api/health").json()["status"] == "ok")
r = c.post("/api/datasets/upload", files={"file": (DS.name, DS.read_bytes())}, data={"kind": "energy"}).json()
check("upload energy", r.get("ok"), f"rows={r.get('preview', {}).get('rows')} header_row={r.get('preview', {}).get('header_row')}")
ds = r["id"]
if EQ.exists():
    e = c.post("/api/datasets/upload", files={"file": (EQ.name, EQ.read_bytes())}, data={"kind": "equipment"}).json()
    check("upload equipment", e.get("ok"), f"groups={len(e.get('equipment', []))}")
bad = c.post("/api/datasets/upload", files={"file": ("x.exe", b"MZ")}, data={"kind": "energy"})
check("reject bad extension", bad.status_code == 415)
t0 = time.time()
job = c.post("/api/analysis/run", json={"dataset_id": ds}).json()["job_id"]
check("409 on concurrent run", c.post("/api/analysis/run", json={"dataset_id": ds}).status_code == 409)
seen = set()
while True:
    j = c.get(f"/api/analysis/jobs/{job}").json()
    if j.get("current") not in seen:
        seen.add(j.get("current"))
    if j["status"] != "running":
        break
    time.sleep(1)
check("analysis job done", j["status"] == "done", f"{time.time() - t0:.1f}s stages_seen={len(seen)} err={j.get('error')}")
aid = j["analysis_id"]
s = c.get(f"/api/analysis/{aid}/summary").json()
k = s.get("kpis", s)
check("summary", "total_kwh" in json.dumps(s), f"total={k.get('total_kwh')} excess={k.get('excess_kwh')} sel={k.get('events_selected')}")
ts = c.get(f"/api/analysis/{aid}/timeseries")
check("timeseries", ts.status_code == 200, f"{len(ts.content) // 1024} KB")
f = c.get(f"/api/analysis/{aid}/findings").json()
evs = f.get("events", f if isinstance(f, list) else [])
sel = [x for x in evs if x.get("selected")]
check("findings", len(sel) > 0 and len(sel) <= 25, f"selected={len(sel)}")
check("equipment", c.get(f"/api/analysis/{aid}/equipment").status_code == 200)
eid = sel[0]["eid"]
check("finding detail", c.get(f"/api/findings/{eid}").status_code == 200)
ev = c.get(f"/api/findings/{eid}/evidence")
check("finding evidence", ev.status_code == 200, f"{len(ev.content) // 1024} KB")
off = c.get(f"/api/export/{aid}/official").json()
check("official table valid", not off["errors"] and len(off["rows"]) == len(sel), f"rows={len(off['rows'])} cols={list(off['rows'][0].keys()) if off['rows'] else []}")
for fmt in ("xlsx", "csv", "cleaned", "presentation", "package"):
    x = c.get(f"/api/export/{aid}/{fmt}")
    check(f"export {fmt}", x.status_code == 200 and len(x.content) > 100, f"{len(x.content)} B {x.headers.get('content-type')}")
sv = c.post("/api/savings/compute", json={"analysis_id": aid, "settings": {"tariff_azn_per_kwh": 0.1}})
check("savings compute", sv.status_code == 200, sv.text[:160] if sv.status_code != 200 else "")
check("building config", c.get("/api/building/config").status_code == 200)
sim = c.post("/api/simulation/run", json={"analysis_id": aid, "timestamp": f"{s.get('dataset_period', {}).get('start', '2025-07-15')[:4]}-07-15T11:00:00"})
check("simulation run", sim.status_code == 200, sim.text[:200] if sim.status_code != 200 else "")
pc = c.post("/api/simulation/precondition", json={"analysis_id": aid})
check("simulation precondition", pc.status_code == 200, pc.text[:200] if pc.status_code != 200 else "")
check("validation endpoint", c.get("/api/validation").status_code in (200, 404))
check("ai health", "reachable" in c.get("/api/ai/health").json())
check("invalid evidence id -> 400", c.get("/api/findings/../../etc").status_code in (400, 404))
if AI:
    t = time.time()
    a = c.post("/api/ai/chat", json={"messages": [{"role": "user", "content": "Ən böyük israf harada və niyə baş verib?"}], "page": "/waste"}).json()
    check("ai chat", a["ok"], f"{time.time() - t:.1f}s src={a['source']} ids={a['answer'].get('evidence_ids')} unsupported={a['answer'].get('unsupported_numbers')} corrected={a['answer'].get('corrected_references')} mismatched={a['answer'].get('mismatched_references')}")
    check("ai chat references consistent after guard", not a["answer"].get("mismatched_references"))
    print("   ", a["answer"]["answer_az"][:600])
    t = time.time()
    a = c.post("/api/ai/explain-finding", json={"eid": eid, "refresh": True}).json()
    check("ai explain-finding", a["ok"], f"{time.time() - t:.1f}s unsupported={a['answer'].get('unsupported_numbers')}")
    print("   ", json.dumps(a["answer"], ensure_ascii=False)[:1500])
n_ok = sum(ok for _, ok in results)
print(f"\n{n_ok}/{len(results)} checks passed; analysis_id={aid}")
