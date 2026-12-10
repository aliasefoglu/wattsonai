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
    alerts.dispatch(st, a, admin=True, session=None, sync=True)            # same alert again -> no second mail
    assert len(mail) == 1 and st.all()[0]["deliveryStatus"] == "sent"
    st2 = alerts.Store(tmp_path / "b.json")                                 # same event re-created elsewhere -> cooldown
    b, _ = st2.upsert(_alert())
    alerts.dispatch(st2, b, admin=True, session=None, sync=True)
    assert len(mail) == 1 and "cooldown" in st2.all()[0]["deliveryNote"]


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


def test_one_email_per_unique_alert_through_the_serial_queue(mail, tmp_path):
    st = alerts.Store(tmp_path / "a.json")
    for i in range(3):
        a, _ = st.upsert(_alert(finding_id=f"EV-ABCDEF-1{i}"))
        alerts.dispatch(st, a, admin=True, session=None)          # asynchronous path (real backend)
        alerts.dispatch(st, a, admin=True, session=None)          # same alert again: never a second mail
    for _ in range(100):
        if len(mail) >= 3 and all(x["deliveryStatus"] != "pending" for x in st.all()):
            break
        time.sleep(0.1)
    time.sleep(1.5)
    assert len(mail) == 3 and sorted(m["To"] for m in mail) == ["owner@example.com"] * 3
    assert {x["deliveryStatus"] for x in st.all()} == {"sent"}


def test_default_recipient_and_per_alert_mode(monkeypatch):
    monkeypatch.delenv("WATTSON_ALERT_RECIPIENT", raising=False)
    assert alerts.email_config()["recipient"] == "" and not alerts.configured()   # no built-in address: private config only
    s = alerts.AlertSettings()
    assert s.historical_mode == "summary" and s.email_enabled and s.public_auto_enabled


# ------------------------------------------------------------------ trusted "analysis completed" e-mail (public visitors)
def _result(aid="20251201-000000-aaaaaa", fp="FP1", events=None):
    return {"analysis_id": aid, "dataset_id": "DS-" + aid[-6:], "dataset_fingerprint": fp, "dataset_name": "bina.xlsx",
            "dataset_period": {"start": "2025-01-01T00:00", "end": "2025-12-31T23:00"},
            "building_configuration": {"name": "A binası"}, "events": events if events is not None else [_ev(), _ev("EV-ABCDEF-02", "2025-03-03", "2025-03-05", 800)]}


@pytest.fixture
def api_mail(mail, tmp_path, monkeypatch):
    import energenius.api as api
    monkeypatch.setattr(api, "ALERTS_FILE", tmp_path / "alerts.json")
    return api


def _wait(pred, n=100):
    for _ in range(n):
        if pred():
            return True
        time.sleep(0.05)
    return False


def test_completed_analysis_sends_one_summary_to_the_fixed_recipient(api_mail, mail):
    api = api_mail
    out = api._notify_completed_analysis(_result())
    assert out["email"] == "summary" and out["created"] == 2
    assert _wait(lambda: len(mail) == 1)
    m = mail[0]
    assert m["To"] == "owner@example.com" and "Tarixi analiz" in m["Subject"]
    body = m.get_body(preferencelist=("plain",)).get_content()
    assert "25 yanvar 2025" in body and "1 234 kVt·saat" in body and "Səbəb" in body and "Tədbir" in body
    assert body.count("/live?alert=") >= 2                                          # one Live link per finding
    assert "A binası" in body and "bina.xlsx" in body and "hazırda baş verən hadisələr deyil" in body
    # the same analysis completing again (or a reload) never e-mails twice
    again = api._notify_completed_analysis(_result())
    assert again["email"] is None and len(mail) == 1
    # the browser endpoint for the same analysis creates nothing new either
    st = api._alert_store()
    assert {a["deliveryStatus"] for a in st.all() if a["findingId"]} == {"suppressed"}   # included in the summary


def test_completed_analysis_limits(api_mail, mail):
    api = api_mail
    s = alerts.get_settings()
    alerts.put_settings(s.model_copy(update={"public_max_per_session_day": 2, "public_max_per_day": 3}))
    assert api._notify_completed_analysis(_result("20251201-000000-aaaaa1", fp="F1"))["email"] == "summary"
    # same dataset fingerprint uploaded again -> suppressed, analysis still fine
    r = api._notify_completed_analysis(_result("20251201-000000-aaaaa2", fp="F1"))
    assert r["email"] == "suppressed" and "Eyni dataset" in r["note"]
    assert api._notify_completed_analysis(_result("20251201-000000-aaaaa3", fp="F2"))["email"] == "summary"
    r = api._notify_completed_analysis(_result("20251201-000000-aaaaa4", fp="F3"))       # 3rd from the same workspace
    assert r["email"] == "suppressed" and "iş sahəsi" in r["note"]
    assert _wait(lambda: len(mail) == 2) and len(mail) == 2


def test_global_and_disabled_limits():
    s = alerts.AlertSettings(public_max_per_session_day=5, public_max_per_day=1)
    import tempfile
    with tempfile.TemporaryDirectory() as d:
        old = alerts.EMAIL_LOG
        alerts.EMAIL_LOG = Path(d) / "log.jsonl"
        try:
            assert alerts.reserve_completed_analysis(fingerprint="a", analysis_id="X1", session="s1", settings=s) is None
            assert "ümumi" in alerts.reserve_completed_analysis(fingerprint="b", analysis_id="X2", session="s2", settings=s)
            assert "artıq" in alerts.reserve_completed_analysis(fingerprint="c", analysis_id="X1", session="s3", settings=s)
            off = s.model_copy(update={"public_auto_enabled": False})
            assert "söndürülüb" in alerts.reserve_completed_analysis(fingerprint="d", analysis_id="X9", session="s4", settings=off)
            # the workspace id itself is never written to the log
            assert "s1" not in alerts.EMAIL_LOG.read_text()
        finally:
            alerts.EMAIL_LOG = old


def test_no_email_without_meaningful_findings_or_configuration(api_mail, mail, monkeypatch):
    api = api_mail
    assert api._notify_completed_analysis(_result(events=[]))["note"] == "no_meaningful_findings"
    monkeypatch.setenv("WATTSON_EMAIL_ENABLED", "false")
    assert api._notify_completed_analysis(_result("20251201-000000-bbbbbb"))["email"] == "not_configured"
    assert mail == []


def test_public_visitor_cannot_send_or_address_email(api_mail, mail):
    r = client.post("/api/alerts/test-email", headers=PUBLIC)
    assert r.status_code == 403
    r = client.put("/api/alerts/settings", headers=PUBLIC, json=alerts.AlertSettings().model_dump())
    assert r.status_code == 403
    assert "recipient" not in alerts.AlertSettings.model_fields                # the recipient is not a client setting


def test_visitor_link_requires_admin_on_public_demo(api_mail, mail, monkeypatch):
    api = api_mail
    monkeypatch.setattr(api.demo, "ENABLED", True)
    monkeypatch.setenv("WATTSON_ADMIN_TOKEN", "t" * 32)
    tok = alerts.make_link("visitor-session-1", "A1", "EV-ABCDEF-01", "2025-01-25T08:00:00", "AL-000000000000")
    assert client.get(f"/api/alerts/link/{tok}").status_code == 403
    ok = client.get(f"/api/alerts/link/{tok}", headers={"x-wattson-admin": "t" * 32})
    assert ok.status_code == 200 and ok.json()["at"].startswith("2025-01-25") and ok.json()["finding_id"] == "EV-ABCDEF-01"
