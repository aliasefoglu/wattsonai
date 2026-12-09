"""Wattson Alert: structured notifications, notification history and protected e-mail delivery.

Sources (never mixed up):
  historical_analysis  - a finding of a completed analysis of an uploaded (past) dataset
  historical_replay    - a Wattson Live replay reached the moment a causal detector would have flagged a finding
  synthetic_simulation - a clearly labelled demo scenario of Wattson Live
  live_telemetry       - only for real incoming telemetry; no such source exists in this app, so none is created

E-mail is optional and costs nothing: SMTP of an account the owner authorises (e.g. Gmail + an app password), read
from environment variables or a private, git-ignored env file. Nothing is sent unless
  * e-mail is configured and enabled by the administrator,
  * the source type is enabled, the severity reaches the minimum,
  * the request that created the alert carries the administrator token (public visitors can never send e-mail),
  * the per-alert cooldown and the global hourly/daily caps allow it.
Delivery runs in a background thread with a bounded number of retries; analysis and rendering are never blocked.
"""
from __future__ import annotations

import hashlib
import html
import hmac
import json
import os
import re
import secrets
import smtplib
import ssl
import threading
import time
from datetime import datetime, timedelta, timezone
from email.message import EmailMessage
from pathlib import Path
from typing import Any, Callable, Literal

from pydantic import BaseModel, Field

from .config import DATA_DIR, ROOT
from .tariff import round_money

SOURCES = ("historical_analysis", "historical_replay", "synthetic_simulation", "live_telemetry")
SEVERITIES = ("info", "warning", "critical")
SOURCE_LABEL = {
    "historical_analysis": "Tarixi analiz nəticəsi",
    "historical_replay": "Simulyasiya xəbərdarlığı",
    "synthetic_simulation": "Simulyasiya xəbərdarlığı",
    "live_telemetry": "Canlı monitorinq xəbərdarlığı",
}
SOURCE_DETAIL = {
    "historical_analysis": "Tarixi dataset analizi",
    "historical_replay": "Tarixi məlumatın təkrarı (Wattson Live simulyasiyası)",
    "synthetic_simulation": "Nümunə (sintetik) simulyasiya ssenarisi",
    "live_telemetry": "Canlı telemetriya",
}
MONTHS_AZ = ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avqust", "sentyabr", "oktyabr", "noyabr", "dekabr"]


# ------------------------------------------------------------------ private env file (never committed)
def _load_env_file() -> None:
    for name in (".env.wattson", ".env.local"):
        p = ROOT / name
        if not p.exists():
            continue
        for line in p.read_text(encoding="utf-8").splitlines():
            line = line.strip()
            if not line or line.startswith("#") or "=" not in line:
                continue
            k, v = line.split("=", 1)
            k, v = k.strip(), v.strip().strip('"').strip("'")
            if k.startswith("WATTSON_") and k not in os.environ:
                os.environ[k] = v


_load_env_file()


def _env(k: str, default: str = "") -> str:
    return os.environ.get(k, default)


def email_config() -> dict:
    """SMTP settings from the environment. The password is never returned to any client."""
    return {
        "enabled_env": _env("WATTSON_EMAIL_ENABLED", "false").lower() in ("1", "true", "yes"),
        "host": _env("WATTSON_EMAIL_HOST", "smtp.gmail.com"),
        "port": int(_env("WATTSON_EMAIL_PORT", "587") or 587),
        "username": _env("WATTSON_EMAIL_USERNAME"),
        "password_set": bool(_env("WATTSON_EMAIL_APP_PASSWORD")),
        "tls": _env("WATTSON_EMAIL_TLS", "true").lower() in ("1", "true", "yes"),
        "recipient": _env("WATTSON_ALERT_RECIPIENT", "aliasefoglu@gmail.com"),
        "cooldown_min": int(_env("WATTSON_EMAIL_COOLDOWN_MINUTES", "15") or 15),
        "public_url": _env("WATTSON_PUBLIC_URL", "https://wattsonai.vercel.app").rstrip("/"),
    }


def configured() -> bool:
    c = email_config()
    return c["enabled_env"] and bool(c["username"]) and c["password_set"] and bool(c["recipient"])


def mask_email(e: str) -> str:
    if "@" not in e:
        return "—"
    user, dom = e.split("@", 1)
    return (user[:2] + "•••" if len(user) > 2 else user[:1] + "•••") + "@" + dom


# ------------------------------------------------------------------ admin
def admin_token() -> str:
    return _env("WATTSON_ADMIN_TOKEN")


def is_admin(header_value: str | None, *, local_request: bool, public_demo: bool) -> bool:
    """Administrator = the configured token (constant-time compare). On the local, non-public app a request from this
    computer is the owner. On the public demo only the token counts."""
    tok = admin_token()
    if tok and header_value and hmac.compare_digest(tok.encode(), header_value.encode()):
        return True
    return (not public_demo) and local_request


# ------------------------------------------------------------------ settings (server-wide, admin only)
class AlertSettings(BaseModel):
    email_enabled: bool = False
    historical_enabled: bool = True
    simulation_enabled: bool = True
    live_enabled: bool = False
    min_severity: Literal["info", "warning", "critical"] = "warning"
    cooldown_minutes: int = Field(15, ge=1, le=1440)
    historical_mode: Literal["summary", "individual"] = "summary"
    max_per_hour: int = Field(6, ge=1, le=30)
    max_per_day: int = Field(20, ge=1, le=100)


SETTINGS_FILE = DATA_DIR / "alert_settings.json"
EMAIL_LOG = DATA_DIR / "email_log.jsonl"
LINKS_FILE = DATA_DIR / "alert_links.json"
_lock = threading.RLock()


def get_settings() -> AlertSettings:
    try:
        return AlertSettings(**json.loads(Path(SETTINGS_FILE).read_text(encoding="utf-8")))
    except Exception:  # noqa: BLE001
        return AlertSettings(cooldown_minutes=email_config()["cooldown_min"])


def put_settings(s: AlertSettings) -> AlertSettings:
    p = Path(SETTINGS_FILE)
    p.parent.mkdir(parents=True, exist_ok=True)
    p.write_text(s.model_dump_json(indent=1), encoding="utf-8")
    return s


# ------------------------------------------------------------------ alert store (per workspace)
def _now() -> str:
    return datetime.now(timezone.utc).replace(microsecond=0).isoformat()


def dedup_key(source: str, dataset_id: str | None, analysis_id: str | None, finding_id: str | None, extra: str = "") -> str:
    raw = "|".join([source, dataset_id or "", analysis_id or "", finding_id or "", extra])
    return hashlib.sha256(raw.encode()).hexdigest()[:24]


class Store:
    """Alerts of one workspace in a JSON file. `path` may be a demo.Scoped path (resolved per request)."""

    def __init__(self, path):
        self.path = path

    def _p(self) -> Path:
        p = Path(os.fspath(self.path))
        p.parent.mkdir(parents=True, exist_ok=True)
        return p

    def all(self) -> list[dict]:
        try:
            return json.loads(self._p().read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            return []

    def save(self, items: list[dict]) -> None:
        p = self._p()
        tmp = p.with_suffix(".tmp")
        tmp.write_text(json.dumps(items[-500:], ensure_ascii=False, indent=0), encoding="utf-8")
        os.replace(tmp, p)

    def upsert(self, alert: dict) -> tuple[dict, bool]:
        """Insert unless an alert with the same dedup key exists; returns (alert, created)."""
        with _lock:
            items = self.all()
            for a in items:
                if a.get("dedupKey") == alert["dedupKey"]:
                    return a, False
            items.append(alert)
            self.save(items)
            return alert, True

    def update(self, aid: str, **kw) -> dict | None:
        with _lock:
            items = self.all()
            for a in items:
                if a["id"] == aid:
                    a.update(kw)
                    self.save(items)
                    return a
        return None

    def mark_read(self, aid: str | None = None) -> int:
        with _lock:
            items = self.all()
            n = 0
            for a in items:
                if (aid is None or a["id"] == aid) and not a.get("read"):
                    a["read"] = True
                    n += 1
            self.save(items)
            return n


def new_alert(*, source: str, severity: str, title: str, description: str, dataset_id: str | None, analysis_id: str | None,
              finding_id: str | None, event_start: str, event_end: str | None = None, detected_at: str | None = None,
              detection_method: str | None = None, excess_kwh: float | None = None, savings_kwh: float | None = None,
              tariff: float | None = None, cause: str | None = None, recommendation: str | None = None,
              confidence: float | None = None, hours: str | None = None, building: str | None = None,
              room_ids: list[str] | None = None, equipment_ids: list[str] | None = None, evidence_ids: list[str] | None = None,
              location_note: str | None = None, dedup_extra: str = "", scenario: str | None = None) -> dict:
    assert source in SOURCES and severity in SEVERITIES
    return {
        "id": "AL-" + secrets.token_hex(6).upper(),
        "dedupKey": dedup_key(source, dataset_id, analysis_id, finding_id, dedup_extra),
        "datasetId": dataset_id, "analysisId": analysis_id, "findingId": finding_id, "scenario": scenario,
        "source": source, "sourceLabel": SOURCE_LABEL[source], "severity": severity,
        "title": title, "description": description,
        "eventStartAt": event_start, "eventEndAt": event_end, "detectedAt": detected_at, "detectionMethod": detection_method,
        "createdAt": _now(), "hours": hours, "building": building,
        "roomIds": room_ids or [], "equipmentIds": equipment_ids or [],
        "locationNote": location_note or "Dəqiq fiziki yer məlum deyil: ölçmə bina səviyyəsindədir (otaq səviyyəli sayğac yoxdur).",
        "excessEnergyKwh": excess_kwh, "estimatedSavingsKwh": savings_kwh,
        "tariffAznPerKwh": tariff,
        "estimatedFinancialImpactAzn": round_money(excess_kwh * tariff) if (excess_kwh is not None and tariff) else None,
        "estimatedSavingsAzn": round_money(savings_kwh * tariff) if (savings_kwh is not None and tariff) else None,
        "causeHypothesis": cause, "recommendation": recommendation, "confidence": confidence,
        "evidenceIds": evidence_ids or ([finding_id] if finding_id else []),
        "deliveryStatus": "pending", "deliveryNote": None, "deliveredAt": None, "attempts": 0,
        "read": False,
    }


def severity_of(excess_kwh: float, confidence: float | None, rel: float | None) -> str:
    c = confidence or 0
    if c >= 0.75 and ((rel or 0) >= 0.25 or excess_kwh >= 2000):
        return "critical"
    if c >= 0.5:
        return "warning"
    return "info"


SEV_RANK = {"info": 0, "warning": 1, "critical": 2}


# ------------------------------------------------------------------ links (opaque, scoped, expiring)
def make_link(session: str | None, analysis_id: str | None, finding_id: str | None, at: str | None, alert_id: str) -> str:
    tok = secrets.token_urlsafe(18)
    with _lock:
        p = Path(LINKS_FILE)
        p.parent.mkdir(parents=True, exist_ok=True)
        try:
            links = json.loads(p.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            links = {}
        now = time.time()
        links = {k: v for k, v in links.items() if v.get("exp", 0) > now}
        links[tok] = {"session": session, "analysis_id": analysis_id, "finding_id": finding_id, "at": at, "alert": alert_id,
                      "exp": now + 14 * 86400}
        p.write_text(json.dumps(links), encoding="utf-8")
    return tok


def resolve_link(tok: str) -> dict | None:
    if not re.fullmatch(r"[A-Za-z0-9_\-]{16,40}", tok or ""):
        return None
    try:
        links = json.loads(Path(LINKS_FILE).read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return None
    v = links.get(tok)
    if not v or v.get("exp", 0) < time.time():
        return None
    return v


# ------------------------------------------------------------------ e-mail content
def date_az(iso: str | None) -> str:
    if not iso:
        return "—"
    d = datetime.fromisoformat(iso[:19])
    return f"{d.day} {MONTHS_AZ[d.month - 1]} {d.year}"


def _n(x: float | None, nd: int = 0) -> str:
    if x is None:
        return "—"
    s = f"{x:,.{nd}f}".replace(",", " ")
    return s.replace(".", ",")


def subject(a: dict) -> str:
    kind = {"historical_analysis": "Enerji israfı xəbərdarlığı", "historical_replay": "Simulyasiya xəbərdarlığı",
            "synthetic_simulation": "Simulyasiya xəbərdarlığı", "live_telemetry": "Canlı monitorinq xəbərdarlığı"}[a["source"]]
    return f"Wattson AI | {kind} — {date_az(a['eventStartAt'])}"


def _rows(a: dict) -> list[tuple[str, str]]:
    period = date_az(a["eventStartAt"]) + (f" — {date_az(a['eventEndAt'])}" if a.get("eventEndAt") and a["eventEndAt"][:10] != a["eventStartAt"][:10] else "")
    rows = [("Məlumat mənbəyi", SOURCE_DETAIL[a["source"]]), ("Bina", a.get("building") or "—"), ("Tarix", period)]
    if a.get("hours"):
        rows.append(("Saat", a["hours"]))
    if a["source"] == "historical_replay":
        rows.append(("Anomaliyanın təxmini başlanğıcı", date_az(a["eventStartAt"])))
        rows.append(("Kauzal aşkarlama anı (simulyasiya)", (a.get("detectedAt") or "—").replace("T", " ")[:16]))
    rows.append(("Artıq istehlak", f"{_n(a.get('excessEnergyKwh'))} kVt·saat" if a.get("excessEnergyKwh") is not None else "—"))
    if a.get("estimatedFinancialImpactAzn") is not None:
        rows.append(("Maliyyə təsiri", f"{_n(a['estimatedFinancialImpactAzn'], 2)} AZN (tarif {_n(a['tariffAznPerKwh'], 3)} AZN/kVt·saat)"))
    if a.get("estimatedSavingsKwh") is not None:
        rows.append(("Qənaət potensialı", f"{_n(a['estimatedSavingsKwh'])} kVt·saat" + (f" ≈ {_n(a['estimatedSavingsAzn'], 2)} AZN" if a.get("estimatedSavingsAzn") is not None else "")))
    rows.append(("Ehtimal olunan səbəb", a.get("causeHypothesis") or "—"))
    if a.get("confidence") is not None:
        rows.append(("Etibar göstəricisi", f"{_n(a['confidence'] * 100)}% (evristik göstərici, ehtimal deyil)"))
    rows.append(("Yer", a.get("locationNote") or "—"))
    return rows


def render(a: dict, live_url: str | None, report_url: str | None) -> tuple[str, str]:
    """(html, text). Values come only from the alert (computed by the analysis), nothing is hard-coded."""
    cfg = email_config()
    badge = a["sourceLabel"]
    head = "Enerji israfı aşkarlanıb" if a["source"] != "synthetic_simulation" else "Simulyasiyada problem aşkarlanıb"
    historical_note = ""
    if a["source"] == "historical_analysis":
        historical_note = (f"Bu, {date_az(a['eventStartAt'])} tarixinə aid tarixi tapıntıdır — binada hazırda baş verən hadisə deyil.")
    elif a["source"] == "historical_replay":
        historical_note = ("Bu bildiriş Wattson Live-da tarixi məlumatın təkrarı zamanı yaradılıb (simulyasiya). "
                           "Hadisə keçmiş dövrə aiddir; binada hazırda baş verən hadisə deyil.")
    elif a["source"] == "synthetic_simulation":
        historical_note = "Bu, nümunə (sintetik) simulyasiya ssenarisidir; real ölçmə deyil."
    tr = "".join(
        f'<tr><td style="padding:7px 0;color:#5B6B63;font-size:13px;width:44%;vertical-align:top">{html.escape(k)}</td>'
        f'<td style="padding:7px 0;color:#142E24;font-size:13.5px;font-weight:600;vertical-align:top">{html.escape(v)}</td></tr>'
        for k, v in _rows(a))
    btn = lambda url, label, primary: (  # noqa: E731
        f'<a href="{html.escape(url)}" style="display:inline-block;margin:4px 8px 4px 0;padding:11px 18px;border-radius:999px;'
        f'font-size:14px;font-weight:600;text-decoration:none;{"background:#176B49;color:#ffffff" if primary else "background:#EEF5F0;color:#176B49"}">{html.escape(label)}</a>')
    buttons = (btn(live_url, "3D simulyasiyada araşdır", True) if live_url else "") + (btn(report_url, "Ətraflı hesabata bax", False) if report_url else "")
    logo = f"{cfg['public_url']}/brand/wattson-logo.png"
    html_body = f"""<!DOCTYPE html><html lang="az"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>{html.escape(subject(a))}</title></head>
<body style="margin:0;padding:0;background:#F4F6F3;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#F4F6F3;padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:600px;background:#ffffff;border-radius:18px;border:1px solid #E3E8E4;overflow:hidden">
<tr><td style="padding:22px 26px 14px;border-bottom:3px solid #176B49">
<img src="{logo}" alt="" width="34" height="30" style="vertical-align:middle;border:0"> <span style="font-size:18px;font-weight:700;color:#142E24;vertical-align:middle;letter-spacing:-0.3px">WATTSON AI</span>
</td></tr>
<tr><td style="padding:22px 26px 6px">
<span style="display:inline-block;padding:4px 10px;border-radius:999px;background:{'#FDF1E2' if a['source'] != 'historical_analysis' else '#EEF5F0'};color:{'#9A6A1F' if a['source'] != 'historical_analysis' else '#176B49'};font-size:12px;font-weight:700">{html.escape(badge)}</span>
<h1 style="margin:12px 0 4px;font-size:22px;line-height:1.25;color:#142E24">{html.escape(head)}</h1>
<p style="margin:0 0 6px;color:#3D4B44;font-size:14px;line-height:1.5">{html.escape(a['title'])}</p>
<p style="margin:0;color:#5B6B63;font-size:12.5px;line-height:1.5">{html.escape(historical_note)}</p>
</td></tr>
<tr><td style="padding:8px 26px 4px"><table role="presentation" width="100%" cellpadding="0" cellspacing="0">{tr}</table></td></tr>
<tr><td style="padding:12px 26px 4px"><div style="background:#F4F8F5;border-radius:12px;padding:12px 14px">
<div style="font-size:12px;font-weight:700;color:#176B49;margin-bottom:4px">Tövsiyə olunan tədbir</div>
<div style="font-size:13.5px;color:#142E24;line-height:1.5">{html.escape(a.get('recommendation') or 'Tapıntının sübutlarını yoxlayın və cavabdeh mühəndislə təsdiqləyin.')}</div></div></td></tr>
<tr><td style="padding:16px 26px 8px">{buttons}</td></tr>
<tr><td style="padding:14px 26px 22px;color:#8A968F;font-size:11.5px;line-height:1.5;border-top:1px solid #EEF1EE">
Qiymətləndirmələr modelə əsaslanır və zəmanət deyil. Virtual idarəetmə real avadanlığa əmr göndərmir. İdentifikator: {html.escape(a['id'])}<br>
Wattson AI · Enerjini anla. İsrafı azalt.</td></tr>
</table></td></tr></table></body></html>"""
    text = "\n".join([
        "WATTSON AI", "", head, badge, a["title"], historical_note, "",
        *[f"{k}: {v}" for k, v in _rows(a)], "",
        "Tövsiyə olunan tədbir:", a.get("recommendation") or "—", "",
        *( [f"3D simulyasiyada araşdır: {live_url}"] if live_url else []),
        *( [f"Ətraflı hesabata bax: {report_url}"] if report_url else []),
        "", f"İdentifikator: {a['id']}",
    ])
    return html_body, text


def render_summary(alerts: list[dict], analysis: dict, tariff: float, live_url: str | None) -> tuple[str, str, str]:
    """One consolidated e-mail for a completed historical analysis (instead of one e-mail per finding)."""
    tot = sum(a.get("excessEnergyKwh") or 0 for a in alerts)
    subj = f"Wattson AI | Tarixi analiz nəticəsi — {analysis.get('dataset_name', '')}"
    lines = [f"{date_az(a['eventStartAt'])}" + (f" — {date_az(a['eventEndAt'])}" if a.get("eventEndAt") and a["eventEndAt"][:10] != a["eventStartAt"][:10] else "")
             + f" · {_n(a.get('excessEnergyKwh'))} kVt·saat · {a['title']}" for a in alerts[:10]]
    li = "".join(f'<li style="margin:0 0 6px;font-size:13px;color:#142E24">{html.escape(x)}</li>' for x in lines)
    more = f"<p style='font-size:12.5px;color:#5B6B63'>… və daha {len(alerts) - 10} tapıntı.</p>" if len(alerts) > 10 else ""
    cfg = email_config()
    btn = f'<a href="{html.escape(live_url)}" style="display:inline-block;padding:11px 18px;border-radius:999px;background:#176B49;color:#fff;font-weight:600;text-decoration:none;font-size:14px">3D simulyasiyada araşdır</a>' if live_url else ""
    body = f"""<!DOCTYPE html><html lang="az"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"></head>
<body style="margin:0;background:#F4F6F3;font-family:Inter,Segoe UI,Helvetica,Arial,sans-serif"><table role="presentation" width="100%" style="padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" style="max-width:600px;background:#fff;border-radius:18px;border:1px solid #E3E8E4">
<tr><td style="padding:22px 26px 14px;border-bottom:3px solid #176B49"><img src="{cfg['public_url']}/brand/wattson-logo.png" alt="" width="34" height="30" style="vertical-align:middle"> <b style="font-size:18px;color:#142E24;vertical-align:middle">WATTSON AI</b></td></tr>
<tr><td style="padding:20px 26px"><span style="display:inline-block;padding:4px 10px;border-radius:999px;background:#EEF5F0;color:#176B49;font-size:12px;font-weight:700">Tarixi analiz nəticəsi</span>
<h1 style="font-size:21px;color:#142E24;margin:12px 0 6px">{len(alerts)} rəsmi tapıntı</h1>
<p style="font-size:13.5px;color:#3D4B44;margin:0 0 12px">Dataset: {html.escape(str(analysis.get('dataset_name', '')))} · Ümumi artıq istehlak {_n(tot)} kVt·saat ≈ {_n(round_money(tot * tariff), 2)} AZN (tarif {_n(tariff, 3)} AZN/kVt·saat).
Bunlar tarixi datasetə aid nəticələrdir, binada hazırda baş verən hadisələr deyil.</p><ul style="padding-left:18px;margin:0">{li}</ul>{more}<div style="margin-top:16px">{btn}</div></td></tr>
<tr><td style="padding:14px 26px 22px;color:#8A968F;font-size:11.5px;border-top:1px solid #EEF1EE">Qiymətləndirmələr modelə əsaslanır və zəmanət deyil. Wattson AI · Enerjini anla. İsrafı azalt.</td></tr>
</table></td></tr></table></body></html>"""
    text = "\n".join(["WATTSON AI", "", f"Tarixi analiz nəticəsi: {len(alerts)} rəsmi tapıntı", *lines, "", *( [f"3D simulyasiyada araşdır: {live_url}"] if live_url else [])])
    return subj, body, text


# ------------------------------------------------------------------ delivery
def _smtp_send(msg: EmailMessage) -> None:
    c = email_config()
    pw = _env("WATTSON_EMAIL_APP_PASSWORD")
    ctx = ssl.create_default_context()
    if c["port"] == 465:
        with smtplib.SMTP_SSL(c["host"], c["port"], context=ctx, timeout=20) as s:
            s.login(c["username"], pw)
            s.send_message(msg)
    else:
        with smtplib.SMTP(c["host"], c["port"], timeout=20) as s:
            if c["tls"]:
                s.starttls(context=ctx)
            s.login(c["username"], pw)
            s.send_message(msg)


# tests replace this with a mock; real code uses SMTP
transport: Callable[[EmailMessage], None] = _smtp_send
RETRIES = 3
BACKOFF_S = (2.0, 8.0, 20.0)


def build_message(subj: str, html_body: str, text: str) -> EmailMessage:
    c = email_config()
    msg = EmailMessage()
    msg["Subject"] = subj
    msg["From"] = f"Wattson AI <{c['username']}>"
    msg["To"] = c["recipient"]
    msg.set_content(text)
    msg.add_alternative(html_body, subtype="html")
    return msg


def _log(entry: dict) -> None:
    try:
        p = Path(EMAIL_LOG)
        p.parent.mkdir(parents=True, exist_ok=True)
        with p.open("a", encoding="utf-8") as f:
            f.write(json.dumps(entry, ensure_ascii=False) + "\n")
    except OSError:
        pass


def _log_entries() -> list[dict]:
    try:
        return [json.loads(x) for x in Path(EMAIL_LOG).read_text(encoding="utf-8").splitlines() if x.strip()]
    except Exception:  # noqa: BLE001
        return []


def last_delivery() -> dict | None:
    sent = [e for e in _log_entries() if e.get("status") == "sent"]
    return sent[-1] if sent else None


def recent_counts() -> tuple[int, int]:
    now = time.time()
    sent = [e for e in _log_entries() if e.get("status") == "sent"]
    return sum(1 for e in sent if now - e.get("ts", 0) < 3600), sum(1 for e in sent if now - e.get("ts", 0) < 86400)


def gate(a: dict, settings: AlertSettings, *, admin: bool) -> str | None:
    """Reason why an alert must NOT be e-mailed, or None when it may be."""
    if not configured():
        return "not_configured"
    if not settings.email_enabled:
        return "E-poçt bildirişləri administrator tərəfindən söndürülüb."
    if not admin:
        return "Yalnız administrator sessiyasında yaradılan xəbərdarlıqlar e-poçtla göndərilir."
    src_on = {"historical_analysis": settings.historical_enabled, "historical_replay": settings.simulation_enabled,
              "synthetic_simulation": settings.simulation_enabled, "live_telemetry": settings.live_enabled}[a["source"]]
    if not src_on:
        return "Bu mənbə növü üçün e-poçt bildirişləri söndürülüb."
    if SEV_RANK[a["severity"]] < SEV_RANK[settings.min_severity]:
        return "Xəbərdarlıq səviyyəsi minimum həddən aşağıdır."
    now = time.time()
    for e in reversed(_log_entries()):
        if e.get("dedupKey") == a["dedupKey"] and e.get("status") == "sent" and now - e.get("ts", 0) < settings.cooldown_minutes * 60:
            return "Təkrar bildiriş intervalı (cooldown) bitməyib."
    h, d = recent_counts()
    if h >= settings.max_per_hour or d >= settings.max_per_day:
        return "E-poçt limiti dolub (saatlıq/gündəlik)."
    return None


def deliver_async(store: Store, a: dict, subj: str, html_body: str, text: str, on_done: Callable[[dict], None] | None = None,
                  sync: bool = False) -> None:
    """Send in a background thread with bounded retries; the alert's deliveryStatus is updated in its store."""
    path = Path(os.fspath(store.path))   # resolve the visitor's workspace now, not inside the thread
    st = Store(path)

    def run():
        msg = build_message(subj, html_body, text)
        err = None
        for i in range(RETRIES):
            st.update(a["id"], attempts=i + 1)
            try:
                transport(msg)
                ts = time.time()
                st.update(a["id"], deliveryStatus="sent", deliveredAt=_now(), deliveryNote=None)
                _log({"ts": ts, "at": _now(), "status": "sent", "alert": a["id"], "dedupKey": a["dedupKey"], "source": a["source"],
                      "to": mask_email(email_config()["recipient"])})
                if on_done:
                    on_done({"status": "sent"})
                return
            except Exception as e:  # noqa: BLE001
                err = f"{type(e).__name__}: {str(e)[:160]}"
                if i < RETRIES - 1 and not sync:
                    time.sleep(BACKOFF_S[i])
        st.update(a["id"], deliveryStatus="failed", deliveryNote=f"Göndərilmədi ({RETRIES} cəhd): {err}")
        _log({"ts": time.time(), "at": _now(), "status": "failed", "alert": a["id"], "dedupKey": a["dedupKey"], "error": err})
        if on_done:
            on_done({"status": "failed", "error": err})

    if sync:
        run()
    else:
        threading.Thread(target=run, daemon=True).start()


def dispatch(store: Store, a: dict, *, admin: bool, session: str | None, sync: bool = False) -> dict:
    """Decide and (maybe) send one alert. Returns the updated alert."""
    s = get_settings()
    why = gate(a, s, admin=admin)
    if why == "not_configured":
        return store.update(a["id"], deliveryStatus="not_configured", deliveryNote="E-poçt konfiqurasiya edilməyib (SMTP məlumatları yoxdur).") or a
    if why:
        return store.update(a["id"], deliveryStatus="suppressed", deliveryNote=why) or a
    tok = make_link(session, a.get("analysisId"), a.get("findingId"), a.get("detectedAt") or a.get("eventStartAt"), a["id"])
    base = email_config()["public_url"]
    live_url = f"{base}/live?alert={tok}"
    report_url = f"{base}/waste?alert={tok}" if a.get("findingId") else None
    h, t = render(a, live_url, report_url)
    store.update(a["id"], deliveryStatus="pending", deliveryNote="Göndərilir…")
    deliver_async(store, a, subject(a), h, t, sync=sync)
    return a
