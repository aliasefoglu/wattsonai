"""Wattson Alert, central tariff, causal replay and the independent engineering analysis.
E-mail always goes through a mocked transport: no real e-mail is ever sent by the tests."""
import json
import time
from pathlib import Path

import numpy as np
import pandas as pd
import pytest
from fastapi.testclient import TestClient

from conftest import synthetic_hourly
from energenius import alerts, tariff
from energenius.api import app
from energenius.replay import causal_detection

client = TestClient(app)
client.__enter__()
PUBLIC = {"x-forwarded-for": "203.0.113.7"}          # looks like a remote visitor -> never admin


@pytest.fixture
def mail(monkeypatch, tmp_path):
    """Configured SMTP (fake) + mocked transport capturing messages."""
    sent = []
    monkeypatch.setenv("WATTSON_EMAIL_ENABLED", "true")
    monkeypatch.setenv("WATTSON_EMAIL_USERNAME", "sender@example.com")
    monkeypatch.setenv("WATTSON_EMAIL_APP_PASSWORD", "x" * 16)
    monkeypatch.setenv("WATTSON_ALERT_RECIPIENT", "owner@example.com")
    monkeypatch.setattr(alerts, "EMAIL_LOG", tmp_path / "log.jsonl")
    monkeypatch.setattr(alerts, "SETTINGS_FILE", tmp_path / "settings.json")
    monkeypatch.setattr(alerts, "LINKS_FILE", tmp_path / "links.json")
    monkeypatch.setattr(alerts, "transport", lambda m: sent.append(m))
    alerts.put_settings(alerts.AlertSettings(email_enabled=True, min_severity="info", cooldown_minutes=15))
    return sent


def _ev(eid="EV-ABCDEF-01", start="2025-01-25", end="2025-01-29", excess=1234.5, conf=0.9):
    return {"eid": eid, "start": start, "end": end, "daypart": "iş saatları", "excess_kwh": excess, "rel_excess": 0.3, "confidence": conf,
            "context": {"hours_of_day": list(range(8, 18))}, "hypothesis": {"cause": "Səbəb", "prevention": "Tədbir"},
            "evidence_short": "sübut", "selected": True}


def _alert(source="historical_analysis", **kw):
    base = dict(source=source, severity="warning", title="t", description="d", dataset_id="DS1", analysis_id="A1", finding_id="EV-ABCDEF-01",
                event_start="2025-01-25T08:00:00", event_end="2025-01-29", excess_kwh=100.0, savings_kwh=80.0, tariff=0.125)
    base.update(kw)
    return alerts.new_alert(**base)


# ------------------------------------------------------------------ tariff and money
def test_tariff_default_and_money_rounding(tmp_path):
    t = tariff.get(tmp_path)
    assert t["azn_per_kwh"] == 0.125 and t["is_default"]
    assert tariff.round_money(2.675) == 2.68 and tariff.round_money(0.125 * 3) == 0.38
    # totals from unrounded parts, not from per-finding whole-AZN values
    parts = [10.4, 10.4, 10.4]
    assert tariff.round_money(sum(p * 0.125 for p in parts)) == 3.9
    assert sum(round(p * 0.125) for p in parts) == 3   # the old per-finding rounding would lose 0.90 AZN
    tariff.put(tmp_path, tariff.TariffIn(azn_per_kwh=0.2))
    assert tariff.get(tmp_path)["azn_per_kwh"] == 0.2
    assert tariff.reset(tmp_path)["azn_per_kwh"] == 0.125


def test_tariff_endpoint_validates():
    assert client.get("/api/settings/tariff").json()["azn_per_kwh"] > 0
    assert client.put("/api/settings/tariff", json={"azn_per_kwh": -1}).status_code == 422
    assert client.put("/api/settings/tariff", json={"azn_per_kwh": 0.15}).json()["azn_per_kwh"] == 0.15
    assert client.delete("/api/settings/tariff").json()["azn_per_kwh"] == 0.125


# ------------------------------------------------------------------ alert content
def test_alert_dates_ids_money_and_labels():
    a = _alert(detected_at="2025-01-27T18:00:00", detection_method="causal", source="historical_replay")
    assert a["eventStartAt"].startswith("2025-01-25") and a["detectedAt"].startswith("2025-01-27")
    assert a["findingId"] == "EV-ABCDEF-01" and a["datasetId"] == "DS1" and a["analysisId"] == "A1"
    assert a["estimatedFinancialImpactAzn"] == 12.5 and a["estimatedSavingsAzn"] == 10.0
    assert a["sourceLabel"] == "Simulyasiya xəbərdarlığı"
    assert _alert()["sourceLabel"] == "Tarixi analiz nəticəsi"
    assert alerts.SOURCE_LABEL["live_telemetry"] == "Canlı monitorinq xəbərdarlığı"
    h, t = alerts.render(_alert(), "https://x/live?alert=tok", None)
    assert "25 yanvar 2025" in t and "Tarixi analiz nəticəsi" in t and "hazırda baş verən hadisə deyil" in t
    assert alerts.subject(_alert()) == "Wattson AI | Enerji israfı xəbərdarlığı — 25 yanvar 2025"
    h2, t2 = alerts.render(a, "https://x/live", None)
    assert "Simulyasiya xəbərdarlığı" in t2 and "Kauzal aşkarlama anı" in t2 and "2025-01-27 18:00" in t2


def test_dedup_store(tmp_path):
    st = alerts.Store(tmp_path / "a.json")
    a1, new1 = st.upsert(_alert())
    a2, new2 = st.upsert(_alert())
    assert new1 and not new2 and a1["id"] == a2["id"] and len(st.all()) == 1
    _, new3 = st.upsert(_alert(source="historical_replay", dedup_extra="replay"))
    assert new3 and len(st.all()) == 2
    assert st.mark_read(a1["id"]) == 1 and st.mark_read(a1["id"]) == 0


# ------------------------------------------------------------------ delivery
def test_missing_configuration(tmp_path, monkeypatch):
    monkeypatch.setenv("WATTSON_EMAIL_ENABLED", "false")
    st = alerts.Store(tmp_path / "a.json")
    a, _ = st.upsert(_alert())
    out = alerts.dispatch(st, a, admin=True, session=None, sync=True)
    assert out["deliveryStatus"] == "not_configured"


def test_send_cooldown_and_public_suppression(mail, tmp_path):
    st = alerts.Store(tmp_path / "a.json")
    a, _ = st.upsert(_alert())
    alerts.dispatch(st, a, admin=False, session=None, sync=True)
    assert st.all()[0]["deliveryStatus"] == "suppressed" and not mail      # public visitor: never e-mails
    alerts.dispatch(st, a, admin=True, session=None, sync=True)
    assert st.all()[0]["deliveryStatus"] == "sent" and len(mail) == 1
    assert mail[0]["To"] == "owner@example.com" and "25 yanvar 2025" in mail[0]["Subject"]
    body = mail[0].get_body(("plain",)).get_content()
    assert "/live?alert=" in body                                          # opaque deep link, no raw ids
    tok = body.split("/live?alert=")[1].split()[0]
    link = alerts.resolve_link(tok)
    assert link["finding_id"] == "EV-ABCDEF-01" and link["analysis_id"] == "A1" and link["at"].startswith("2025-01-25")
    alerts.dispatch(st, a, admin=True, session=None, sync=True)            # same alert again -> cooldown
    assert len(mail) == 1 and "cooldown" in st.all()[0]["deliveryNote"]


def test_delivery_failure_is_bounded(mail, tmp_path, monkeypatch):
    calls = []

    def boom(m):
        calls.append(1)
        raise OSError("smtp down")

    monkeypatch.setattr(alerts, "transport", boom)
    st = alerts.Store(tmp_path / "a.json")
    a, _ = st.upsert(_alert())
    alerts.dispatch(st, a, admin=True, session=None, sync=True)
    got = st.all()[0]
    assert got["deliveryStatus"] == "failed" and len(calls) == alerts.RETRIES and got["attempts"] == alerts.RETRIES


def test_hourly_cap(mail, tmp_path):
    alerts.put_settings(alerts.AlertSettings(email_enabled=True, min_severity="info", max_per_hour=2))
    st = alerts.Store(tmp_path / "a.json")
    for i in range(4):
        a, _ = st.upsert(_alert(finding_id=f"EV-ABCDEF-0{i}"))
        alerts.dispatch(st, a, admin=True, session=None, sync=True)
    assert len(mail) == 2


def test_admin_rules(monkeypatch):
    monkeypatch.setenv("WATTSON_ADMIN_TOKEN", "s3cret-token-value")
    assert alerts.is_admin("s3cret-token-value", local_request=False, public_demo=True)
    assert not alerts.is_admin("wrong", local_request=True, public_demo=True)
    assert not alerts.is_admin(None, local_request=False, public_demo=True)
    assert alerts.is_admin(None, local_request=True, public_demo=False)


def test_protected_endpoints_reject_public_visitors(mail):
    assert client.post("/api/alerts/test-email", headers=PUBLIC).status_code == 403
    assert client.put("/api/alerts/settings", headers=PUBLIC, json={"email_enabled": True}).status_code == 403
    g = client.get("/api/alerts/settings", headers=PUBLIC).json()
    assert g["admin"] is False and "recipient" not in g["email"] and g["email"]["recipient_masked"].startswith("ow")
    assert client.get("/api/alerts/link/not-a-valid-token-xx").status_code == 404


def test_simulation_alert_is_labelled_and_deduplicated(mail):
    body = {"scenario": "holiday", "sim_time": "2025-03-20T10:00"}
    r1 = client.post("/api/alerts/simulation", json=body, headers=PUBLIC).json()
    r2 = client.post("/api/alerts/simulation", json=body, headers=PUBLIC).json()
    assert r1["created"] and not r2["created"]
    a = r1["alert"]
    assert a["source"] == "synthetic_simulation" and a["sourceLabel"] == "Simulyasiya xəbərdarlığı"
    assert a["deliveryStatus"] == "suppressed" and not mail                # public visitor
    assert client.post("/api/alerts/simulation", json={"scenario": "rm -rf", "sim_time": "x"}).status_code == 400
    lst = client.get("/api/alerts").json()
    assert lst["unread"] >= 1
    assert client.post(f"/api/alerts/{a['id']}/read").json()["updated"] == 1


# ------------------------------------------------------------------ causal replay
def _ts(days=120, bump_from=80, bump_to=85, extra=60.0):
    df = synthetic_hourly(days=days)
    t = pd.to_datetime(df["datetime"])
    work = (df["hour_type"] == "İş saatı").values
    act = df["energy_kwh"].values.copy()
    d = (t - t.iloc[0]).dt.days.values
    act[(d >= bump_from) & (d <= bump_to) & work] += extra
    return {"ts": t.dt.strftime("%Y-%m-%dT%H:%M").tolist(), "actual": act.tolist(), "temperature": df["temperature"].tolist(),
            "occupancy": df["occupancy"].tolist(), "workday": (df["day_type"] == "İş günü").tolist()}, t.iloc[0]


def test_causal_detection_has_no_future_leakage():
    ts, t0 = _ts()
    start = (t0 + pd.Timedelta(days=80)).strftime("%Y-%m-%d")
    end = (t0 + pd.Timedelta(days=85)).strftime("%Y-%m-%d")
    ev = {"start": start, "end": end, "context": {"hours_of_day": list(range(8, 18))}}
    a = causal_detection(ts, ev)
    assert a["detected"] and a["detected_on"] >= start and a["detected_on"] <= end
    # changing everything AFTER the detection day must not change the detection
    cut = a["detected_on"]
    ts2 = json.loads(json.dumps(ts))
    for i, s in enumerate(ts2["ts"]):
        if s[:10] > cut:
            ts2["actual"][i] = ts2["actual"][i] * 3 + 500
    b = causal_detection(ts2, ev)
    assert b["detected_on"] == a["detected_on"] and b["detected_at"] == a["detected_at"]


def test_detection_differs_from_start_for_gradual_anomaly():
    ts, t0 = _ts(extra=0)
    # gradual: +2 % on day 1 growing to +40 % -> the first days are not separable from noise
    t = pd.to_datetime(pd.Series(ts["ts"]))
    d = (t - t.iloc[0]).dt.days.values
    for i in range(len(ts["ts"])):
        if 80 <= d[i] <= 90 and 8 <= t.iloc[i].hour < 18 and ts["workday"][i]:
            ts["actual"][i] *= 1 + 0.04 * (d[i] - 79)
    ev = {"start": (t0 + pd.Timedelta(days=80)).strftime("%Y-%m-%d"), "end": (t0 + pd.Timedelta(days=90)).strftime("%Y-%m-%d"),
          "context": {"hours_of_day": list(range(8, 18))}}
    a = causal_detection(ts, ev)
    assert a["detected"] and a["lag_days"] >= 1


# ------------------------------------------------------------------ engineering analysis
@pytest.mark.slow
def test_engineering_analysis_is_independent_and_capped():
    from energenius.engineering import service as eng
    ts, t0 = _ts(days=200, bump_from=120, bump_to=126, extra=80)
    res, _ = eng.analyse(ts, {"gross_area_m2": 18600}, 0.125, [])
    assert len(res["findings"]) <= 25
    tot = res["totals"]
    assert abs(tot["waste_kwh"] - sum(f["waste_kwh"] for f in res["findings"])) < 1e-6
    assert tot["savings_azn"] == tariff.round_money(sum(f["savings_kwh"] for f in res["findings"]) * 0.125)
    hit = [f for f in res["findings"] if f["band"] == "iş saatları"]
    assert hit, "the injected working-hours waste must be found"
    rp = eng.reprice(res, 0.2)
    assert rp["totals"]["waste_kwh"] == res["totals"]["waste_kwh"]          # tariff never changes energy
    assert rp["totals"]["savings_azn"] == tariff.round_money(res["totals"]["savings_kwh"] * 0.2)
    assert res["indicators"]["benchmark_elec_kwh_m2"] == 95.0                 # electricity benchmark only


def test_engineering_frame_excludes_missing_occupancy():
    from energenius.engineering import service as eng
    ts, _ = _ts(days=90)
    for i in range(0, 200):
        ts["occupancy"][i] = None
    df, gaps = eng.frame_from_timeseries(ts)
    assert gaps["missing_occupancy"] == 200 and gaps["hours_used"] == len(ts["ts"]) - 200 and len(df) == gaps["hours_used"]
