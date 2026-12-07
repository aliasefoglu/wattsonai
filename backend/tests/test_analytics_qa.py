"""Deterministic analytics answers and the Wattson Live command allowlist (no model, no network)."""
from __future__ import annotations

from datetime import datetime, timedelta

import pytest

from energenius.ai import analytics_qa as qa
from energenius.ai import live_commands as lc


def _series(year: int = 2025, peak_month: int = 7, waste_month: int = 3):
    """One synthetic year: July carries the highest consumption, March the largest official excess."""
    ts, act, exp = [], [], []
    t = datetime(year, 1, 1)
    while t.year == year:
        base = 100.0 + (40.0 if t.month == peak_month else 0.0) + (20.0 if 9 <= t.hour < 18 else 0.0)
        ts.append(t.strftime("%Y-%m-%dT%H:%M"))
        act.append(base)
        exp.append(base)
        t += timedelta(hours=1)
    # the absolute peak hour, and a single very large day (not in the peak month)
    i_peak = ts.index(f"{year}-07-18T14:00")
    act[i_peak] = 900.0
    exp[i_peak] = 900.0
    # official excess: 2 findings in March (overlapping hours), 1 smaller one in July
    mar = [ts.index(f"{year}-03-{d:02d}T{h:02d}:00") for d in (8, 9) for h in range(0, 6)]
    jul = [ts.index(f"{year}-07-05T{h:02d}:00") for h in range(0, 3)]
    for i in mar:
        act[i] += 50.0
    for i in jul:
        act[i] += 30.0
    rows = {"EV-AAAAAA-01": mar, "EV-BBBBBB-02": mar[:6], "EV-CCCCCC-03": jul}
    return {"ts": ts, "actual": act, "expected": exp, "rows": rows}


def _result(series, aid="an-test"):
    ev = lambda eid, kwh, s, e, sel=True: {  # noqa: E731
        "eid": eid, "excess_kwh": kwh, "start": s, "end": e, "daypart": "gecə", "selected": sel, "confidence": 0.8,
        "rel_excess": 0.5, "hypothesis": {"cause": "işıqlar sönülmür"},
    }
    events = [
        ev("EV-AAAAAA-01", 600.0, "2025-03-08T00:00", "2025-03-09T05:00"),
        ev("EV-BBBBBB-02", 300.0, "2025-03-08T00:00", "2025-03-08T05:00"),
        ev("EV-CCCCCC-03", 90.0, "2025-07-05T00:00", "2025-07-05T02:00"),
        ev("EV-DDDDDD-04", 5000.0, "2025-01-02T00:00", "2025-01-02T01:00", sel=False),  # weak candidate: never official
    ]
    return {"analysis_id": aid, "events": events, "dataset_period": {"start": series["ts"][0], "end": series["ts"][-1]},
            "kpis": {"total_kwh": sum(series["actual"]), "expected_kwh": sum(series["expected"]), "excess_kwh": 990.0}}


@pytest.fixture(scope="module")
def data():
    s = _series()
    return s, _result(s)


@pytest.mark.parametrize("q,intent", [
    ("Ən çox enerji hansı ayda sərf olunub?", "month"),
    ("En cox enerji hansi ayda serf olunub", "month"),
    ("Ən az istehlak hansı ayda olub?", "month_low"),
    ("Ən çox enerji hansı gündə sərf olunub?", "day"),
    ("Pik yük hansı saatda olub?", "peak_hour"),
    ("Ən çox israf hansı ayda olub?", "waste_month"),
    ("Ən böyük israf hansıdır?", "waste_max"),
    ("Neçə problem tapılıb?", "count"),
    ("Həftəsonu israfı nə qədərdir?", "weekend_waste"),
    ("Ümumi enerji istehlakı nə qədərdir?", "total"),
])
def test_classify(q, intent):
    assert qa.classify(q) == intent


@pytest.mark.parametrize("q", ["Niyə enerji istehlakı iyulda yüksəkdir?", "Salam", "İsrafı necə azaldım?", "Hansı tədbirləri tövsiyə edirsən?"])
def test_reasoning_and_smalltalk_go_to_model(q):
    assert qa.classify(q) is None


def test_max_month_uses_full_series(data):
    s, r = data
    a = qa.answer("Ən çox enerji hansı ayda sərf olunub?", r, s)
    assert "İyul 2025" in a["text"]
    f = a["facts"][0]
    assert f["period"] == "2025-07" and f["analysisId"] == "an-test" and f["unit"] == "kWh"
    expect = sum(v for t, v in zip(s["ts"], s["actual"]) if t.startswith("2025-07"))
    assert f["value"] == pytest.approx(expect, rel=1e-9)
    assert a["text"].endswith(qa.SOURCE)


def test_first_rows_are_counted(data):
    """January's first hours are included (a truncated context would drop or keep only them)."""
    s, r = data
    ag = qa.aggregates(s)
    assert ag["hours"] == len(s["ts"])
    jan = sum(v for t, v in zip(s["ts"], s["actual"]) if t.startswith("2025-01"))
    assert ag["month"]["2025-01"] == pytest.approx(jan)
    low = qa.answer("Ən az istehlak hansı ayda olub?", r, s)
    assert low["facts"][0]["period"] == "2025-02"  # shortest month, no extra load


def test_exact_day_and_hour(data):
    s, r = data
    d = qa.answer("Ən çox enerji hansı gündə sərf olunub?", r, s)
    assert d["facts"][0]["period"] == "2025-07-18" and "18 iyul 2025" in d["text"]
    h = qa.answer("Pik yük hansı saatda olub?", r, s)
    assert h["facts"][0]["timestamp"] == "2025-07-18T14:00" and "14:00–15:00" in h["text"]
    assert h["facts"][0]["unit"] == "kW"


def test_waste_month_differs_from_consumption_month(data):
    s, r = data
    a = qa.answer("Ən çox israf hansı ayda olub?", r, s)
    f = a["facts"][0]
    assert f["period"] == "2025-03"
    # union of the official findings' hours: overlapping EV-B hours are not counted twice
    assert f["value"] == pytest.approx(12 * 50.0)


def test_largest_waste_ignores_weak_candidates(data):
    s, r = data
    a = qa.answer("Ən böyük israf hansıdır?", r, s)
    assert a["facts"][0]["evidence"] == ["EV-AAAAAA-01"]
    assert "EV-DDDDDD-04" not in a["text"]


def test_count_is_official_only(data):
    s, r = data
    a = qa.answer("Neçə problem tapılıb?", r, s)
    assert a["facts"][0]["value"] == 3 and "3 tapıntı" in a["text"]


def test_number_format_is_azerbaijani():
    assert qa._fmt(82594.9) == "82 594,9"
    assert qa._fmt(1000.0) == "1 000"
    assert qa._fmt(-3.25, 2) == "−3,25"


def test_dataset_switch_changes_answer():
    """Answers are computed per call from the given analysis — never from a previous dataset."""
    a1 = _series(peak_month=7)
    a2 = _series(peak_month=11)
    r1, r2 = _result(a1, "an-1"), _result(a2, "an-2")
    x1 = qa.answer("Ən çox enerji hansı ayda sərf olunub?", r1, a1)
    x2 = qa.answer("Ən çox enerji hansı ayda sərf olunub?", r2, a2)
    assert x1["facts"][0]["period"] == "2025-07" and x1["facts"][0]["analysisId"] == "an-1"
    assert x2["facts"][0]["period"] == "2025-11" and x2["facts"][0]["analysisId"] == "an-2"


def test_no_analysis_is_honest():
    a = qa.answer("Ən çox enerji hansı ayda sərf olunub?", None, None)
    assert a["facts"] == [] and "aktiv analiz yoxdur" in a["text"]


# ---------------------------------------------------------------- Wattson Live commands
@pytest.mark.parametrize("q,expect", [
    ("8-ci mərtəbəni göstər", {"type": "live", "floor": 8}),
    ("Bayram ssenarisini aç", {"type": "live", "scenario": "holiday"}),
    ("Ən böyük enerji problemini göstər", {"type": "live", "finding": "top"}),
    ("İclas otağını seç", {"type": "live", "select": "meeting_room"}),
])
def test_live_commands(q, expect):
    cmd = lc.parse(q, floors=12)
    assert cmd is not None
    for k, v in expect.items():
        assert cmd.get(k) == v


def test_live_command_rejects_missing_floor():
    cmd = lc.parse("40-cı mərtəbəni göstər", floors=12)
    assert cmd is not None and cmd["type"] == "error"


def test_ordinary_questions_are_not_commands():
    assert lc.parse("Ən çox enerji hansı ayda sərf olunub?", floors=12) is None
    assert lc.parse("Salam", floors=12) is None
