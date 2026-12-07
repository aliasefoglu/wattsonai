"""Digital-twin simulation (ALL values here are SIMULATED, never measured).

* Procedural room inventory from the configurable building (floors, rooms per floor, areas).
* Room-level allocation of the *measured* building hour (allocation is simulated; the
  building total equals the measurement).
* Occupancy-aware control policy (advisory): delay timers, setbacks, deadband, essential loads.
* Adaptive pre-conditioning comparison (fixed vs adaptive vs too-early start) with a
  first-order thermal (RC) model.
"""
from __future__ import annotations

import hashlib
import math
from typing import Any

import numpy as np
from pydantic import BaseModel, Field

from .config import BuildingConfig

ROOM_TYPES = {
    # type: (label, area weight, m2 per person, lighting W/m2, plug W/m2, essential)
    "open_office": ("Açıq ofis", 3.2, 8.0, 9.0, 12.0, False),
    "office": ("Fərdi kabinet", 1.0, 12.0, 9.0, 10.0, False),
    "meeting": ("İclas otağı", 1.3, 3.0, 10.0, 4.0, False),
    "conference": ("Konfrans zalı", 4.0, 2.5, 11.0, 4.0, False),
    "reception": ("Qəbul / foye", 3.0, 15.0, 10.0, 3.0, False),
    "security": ("Təhlükəsizlik otağı", 0.8, 6.0, 8.0, 15.0, True),
    "technical": ("Texniki otaq", 0.9, 50.0, 5.0, 20.0, True),
    "server": ("Server otağı", 2.0, 50.0, 6.0, 450.0, True),
    "staff": ("Heyət sahəsi / mətbəx", 1.2, 6.0, 8.0, 15.0, False),
    "storage": ("Anbar / arxiv", 0.6, 100.0, 4.0, 1.0, False),
}


def _rng(*keys) -> np.random.Generator:
    """Deterministic across processes (Python's hash() is salted per process)."""
    seed = int(hashlib.sha256(repr(keys).encode()).hexdigest()[:8], 16)
    return np.random.default_rng(seed)


def _floor_type_plan(floor: int, floors: int, n: int) -> list[str]:
    plan: list[str] = []
    if floor == 0:
        plan += ["reception", "security", "conference", "technical"]
    if floor == min(1, floors - 1):
        plan += ["server"]
    if floor == floors - 1 and floors > 1:
        plan += ["technical"]
    remaining = max(n - len(plan), 0)
    mix = [("office", 0.42), ("open_office", 0.22), ("meeting", 0.14), ("staff", 0.06), ("storage", 0.08), ("technical", 0.04),
           ("conference", 0.04)]
    counts = {k: int(math.floor(w * remaining)) for k, w in mix}
    left = remaining - sum(counts.values())
    for k, _ in mix:
        if left <= 0:
            break
        counts[k] += 1
        left -= 1
    for k, c in counts.items():
        plan += [k] * c
    # deterministic interleave so types are spread along the corridor
    r = np.random.default_rng(1000 + floor)
    head, tail = plan[:1], plan[1:]
    r.shuffle(tail)
    return (head + tail)[:n]


def generate_rooms(cfg: BuildingConfig) -> dict[str, Any]:
    floors = []
    rooms = []
    for fi, n in enumerate(cfg.room_counts()):
        area = cfg.floor_area(fi)
        usable = area * (1 - cfg.common_area_share)
        plan = _floor_type_plan(fi, cfg.floors, n)
        r = np.random.default_rng(42 + fi)
        w = np.array([ROOM_TYPES[t][1] for t in plan]) * r.uniform(0.85, 1.15, size=len(plan))
        areas = w / w.sum() * usable
        fl_rooms = []
        for ri, (t, a) in enumerate(zip(plan, areas)):
            lab, _, m2pp, lw, pw, ess = ROOM_TYPES[t]
            room = {"id": f"F{fi + 1:02d}-R{ri + 1:03d}", "floor": fi + 1, "index": ri, "type": t, "type_label": lab,
                    "area_m2": round(float(a), 1), "capacity": max(1, int(a / m2pp)) if t not in ("server", "technical", "storage") else 0,
                    "lighting_w_m2": lw, "plug_w_m2": pw, "essential": ess, "provenance": "Simulyasiya"}
            fl_rooms.append(room)
        rooms += fl_rooms
        floors.append({"floor": fi + 1, "gross_area_m2": round(area, 1), "usable_area_m2": round(usable, 1),
                       "common_area_m2": round(area - usable, 1), "rooms": n,
                       "capacity": sum(x["capacity"] for x in fl_rooms)})
    total_area = sum(x["area_m2"] for x in rooms)
    return {"floors": floors, "rooms": rooms, "total_rooms": len(rooms),
            "check": {"assigned_room_area_m2": round(total_area, 1), "gross_area_m2": cfg.gross_area_m2,
                      "within_gross": total_area <= cfg.gross_area_m2 + 1e-6},
            "provenance": "Simulyasiya — otaq sahələri və tipləri ölçülməyib"}


class ControlSettings(BaseModel):
    heat_occupied_c: float = Field(20.5, ge=16, le=24)
    cool_occupied_c: float = Field(24.5, ge=22, le=28)
    heat_setback_c: float = Field(16.0, ge=10, le=20)
    cool_setback_c: float = Field(28.0, ge=25, le=32)
    deadband_c: float = Field(3.0, ge=1, le=6)
    vacancy_delay_min: int = Field(15, ge=1, le=120)
    optimized: bool = False


def snapshot(cfg: BuildingConfig, hour_row: dict, ctrl: ControlSettings, scale: float | None = None) -> dict[str, Any]:
    """Allocate one measured building hour to simulated rooms.
    hour_row: {ts, actual, expected, temperature, occupancy, workday}
    scale: calibration factor (measured kWh / simulated kW). The baseline (current operation) snapshot
    calibrates it to the measured hour; the optimized snapshot must reuse the same factor, otherwise both
    would sum to the measured value and the control change would be invisible."""
    inv = generate_rooms(cfg)
    rooms = inv["rooms"]
    hour = int(str(hour_row["ts"])[11:13])
    workday = bool(hour_row.get("workday", 1))
    t_out = float(hour_row.get("temperature") or 15.0)
    occ_total = int(hour_row.get("occupancy") or 0)
    cap = np.array([r["capacity"] for r in rooms], float)
    rr = _rng(str(hour_row["ts"]), cfg.floors, cfg.total_rooms)
    # occupancy distribution: proportional to capacity with noise, meetings bursty
    wts = cap * rr.uniform(0.3, 1.2, size=len(rooms))
    wts = np.where(np.array([r["type"] in ("meeting", "conference") for r in rooms]), wts * rr.uniform(0, 1.6, size=len(rooms)), wts)
    occ = np.zeros(len(rooms), int)
    if occ_total > 0 and wts.sum() > 0:
        p = wts / wts.sum()
        occ = rr.multinomial(min(occ_total, int(cap.sum())), p)
        occ = np.minimum(occ, np.maximum(cap.astype(int), 0))
    heating = t_out < 14
    cooling = t_out > 20
    states = []
    loads = []
    for r, o in zip(rooms, occ):
        occupied = o > 0
        vacant_recent = (not occupied) and workday and 8 <= hour < 18 and rr.random() < 0.25  # within vacancy delay
        light_on = occupied or vacant_recent or (r["essential"]) or (not ctrl.optimized and workday and 8 <= hour < 19)
        if ctrl.optimized and not occupied and not r["essential"]:
            light_on = vacant_recent
        if r["type"] == "server":
            mode, sp = "cool", 22.0
        elif occupied or (not ctrl.optimized and workday and 7 <= hour < 19):
            mode = "heat" if heating else ("cool" if cooling else "vent")
            sp = ctrl.heat_occupied_c if heating else ctrl.cool_occupied_c
        else:
            mode = "setback"
            sp = ctrl.heat_setback_c if heating else ctrl.cool_setback_c
        t_in = sp + rr.normal(0, 0.4) if mode != "setback" else (max(sp, min(t_out + 4, 26)) if heating else min(sp, max(t_out - 1, 21)))
        light_kw = r["lighting_w_m2"] * r["area_m2"] / 1000 * (1 if light_on else 0.05)
        plug_kw = r["plug_w_m2"] * r["area_m2"] / 1000 * (1 if (occupied or r["essential"]) else 0.25)
        dT = abs(t_out - t_in)
        hvac_kw = r["area_m2"] * (0.012 if mode in ("heat", "cool") else 0.004 if mode == "vent" else 0.002) * (1 + dT / 10) \
            + (0.15 * o if mode in ("heat", "cool") else 0)
        if r["type"] == "server":
            hvac_kw = plug_kw * 0.45
        loads.append(light_kw + plug_kw + hvac_kw)
        states.append({"id": r["id"], "occupancy": int(o), "indoor_temp_c": round(float(t_in), 1), "lighting": "on" if light_on else "off",
                       "hvac_mode": mode, "ventilation": "occupied" if occupied else ("min" if mode != "setback" else "off"),
                       "plug": "active" if occupied or r["essential"] else "standby"})
    loads = np.array(loads)
    measured = float(hour_row.get("actual") or 0)
    if scale is None:
        scale = measured / loads.sum() if loads.sum() > 0 and measured > 0 else 1.0
    alloc = loads * scale
    for s, a in zip(states, alloc):
        s["sim_kwh"] = round(float(a), 3)
    floors = {}
    for r, s in zip(rooms, states):
        fdict = floors.setdefault(r["floor"], {"floor": r["floor"], "occupancy": 0, "sim_kwh": 0.0, "rooms_occupied": 0})
        fdict["occupancy"] += s["occupancy"]; fdict["sim_kwh"] += s["sim_kwh"]; fdict["rooms_occupied"] += int(s["occupancy"] > 0)
    return {"ts": hour_row["ts"], "measured_building_kwh": measured, "expected_building_kwh": hour_row.get("expected"),
            "outdoor_temp_c": t_out, "occupancy_total": occ_total, "workday": workday,
            "rooms": states, "floors": list(floors.values()), "scale": scale, "sim_total_kwh": round(float(alloc.sum()), 3),
            "provenance": {"building_total": "Ölçülmüş məlumat", "room_values": "Simulyasiya",
                           "indoor_temp": "Simulyasiya (ölçülməyib)"}}


def precondition(t_out_morning: list[float], ctrl: ControlSettings, start_hour: int = 8, tau_h: float = 6.0,
                 heat_rate_c_per_h: float = 2.5, t_in_initial: float | None = None) -> dict:
    """Compare fixed (05:00), too-early (03:00) and adaptive start with a first-order RC model.
    Returns energy proxies (kWh-equivalent per 1 kW of plant) and the comfort reached at opening."""
    t_out = float(np.mean(t_out_morning)) if t_out_morning else 5.0
    heating = t_out < 16
    target = ctrl.heat_occupied_c if heating else ctrl.cool_occupied_c
    t0 = t_in_initial if t_in_initial is not None else (max(ctrl.heat_setback_c, t_out + 3) if heating else min(ctrl.cool_setback_c, t_out - 1))

    def run(start: float) -> dict:
        dt = 0.1
        t = t0
        energy = 0.0
        h = 0.0
        reached = None
        while h < start_hour:
            on = h >= start and ((t < target) if heating else (t > target))
            drift = (t_out - t) / tau_h
            t += (drift + (heat_rate_c_per_h if heating else -heat_rate_c_per_h) * on) * dt
            energy += on * dt * (1 + abs(t_out - t) / 15)
            if reached is None and ((t >= target - 0.3) if heating else (t <= target + 0.3)):
                reached = h
            h += dt
        return {"start_hour": round(start, 2), "plant_hours": round(energy, 2), "temp_at_open_c": round(t, 2),
                "comfort_ok": abs(t - target) <= 0.6}
    need = abs(target - t0) / max(heat_rate_c_per_h - abs(t_out - t0) / tau_h * 0.5, 0.5)
    adaptive_start = max(0.0, start_hour - need - 0.25)
    return {"mode": "heating" if heating else "cooling", "outdoor_c": round(t_out, 1), "target_c": target, "initial_c": round(t0, 1),
            "fixed": run(5.0), "too_early": run(3.0), "adaptive": run(adaptive_start),
            "provenance": "Simulyasiya (RC modeli, illüstrativ parametrlər; tarixi temperatur, proqnoz deyil)"}
