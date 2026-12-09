"""Open public-demo mode (hackathon): active only when WATTSON_PUBLIC_DEMO=1.

Anyone can use the site without signing in. To keep visitors apart and protect this computer:
- every visitor gets an anonymous, random workspace id in an HttpOnly cookie (no login, no password, no personal data);
  uploads, analyses, building settings and the audit log live in that visitor's own folder, so nobody can see or
  replace another visitor's data or analysis;
- per-client rate limits (requests, uploads, analyses, AI questions), a global cap on simultaneous AI generations,
  request-size limits and a per-workspace dataset quota;
- administrative / developer endpoints are unreachable; the API browser (/docs) is off;
- old workspaces are deleted automatically.

Without the environment variable nothing here does anything: the local app is unchanged.
"""
from __future__ import annotations

import asyncio
import os
import re
import secrets
import shutil
import time
from collections import defaultdict, deque
from contextvars import ContextVar
from pathlib import Path

from fastapi import Request
from fastapi.responses import JSONResponse

ENABLED = os.environ.get("WATTSON_PUBLIC_DEMO", "").lower() in ("1", "true", "yes")
COOKIE = "wattson_ws"
WORKSPACE_S = int(os.environ.get("WATTSON_WORKSPACE_HOURS", "48")) * 3600
MAX_UPLOAD_MB = int(os.environ.get("ENERGENIUS_MAX_UPLOAD_MB", "30"))
MAX_BODY = MAX_UPLOAD_MB * 1024 * 1024 + 64 * 1024
MAX_JSON_BODY = 256 * 1024
MAX_DATASETS = int(os.environ.get("WATTSON_MAX_DATASETS", "12"))
MAX_AI_CONCURRENT = int(os.environ.get("WATTSON_MAX_AI_CONCURRENT", "3"))

SESSION: ContextVar[str | None] = ContextVar("wattson_session", default=None)
_SID = re.compile(r"[a-f0-9]{32}")

# administrative / developer endpoints that are never reachable through the public demo
BLOCKED = [("PUT", "/api/ai/config"), ("GET", "/api/ai/diagnostics")]
# AI endpoints that start a generation on the local model
AI_PATHS = ("/api/ai/chat", "/api/ai/chat/stream", "/api/ai/explain-finding")
AI_PREFIXES = ("/api/ai/prefetch/",)

# (limit, window seconds) per client
LIMITS = {"all": (300, 60), "upload": (15, 3600), "run": (8, 3600), "ai": (20, 600)}
_hits: dict[tuple[str, str], deque] = defaultdict(deque)
_ai_slots: dict[int, float] = {}   # running AI generations -> start time (stale slots expire, so none can leak)
AI_SLOT_TTL_S = 600


def _ai_acquire() -> int | None:
    now = time.time()
    for k in [k for k, t in _ai_slots.items() if now - t > AI_SLOT_TTL_S]:
        _ai_slots.pop(k, None)
    if len(_ai_slots) >= MAX_AI_CONCURRENT:
        return None
    slot = secrets.randbits(48)
    _ai_slots[slot] = now
    return slot


class Scoped(os.PathLike):
    """A path under the current visitor's workspace (falls back to `base` outside a request, e.g. at startup).

    Used for the module-level folder/file constants of the API so that every existing endpoint becomes
    per-visitor without changing its code. Any Path method or `/` resolves to the visitor's real Path."""

    def __init__(self, base: Path, rel: str, is_dir: bool):
        self.base, self.rel, self.is_dir = Path(base), rel, is_dir

    def resolve_now(self) -> Path:
        sid = SESSION.get()
        root = self.base / "sessions" / sid if sid else self.base
        p = root / self.rel
        (p if self.is_dir else p.parent).mkdir(parents=True, exist_ok=True)
        return p

    def __truediv__(self, other):
        return self.resolve_now() / other

    def __fspath__(self) -> str:
        return str(self.resolve_now())

    def __str__(self) -> str:
        return str(self.resolve_now())

    def __getattr__(self, name):
        return getattr(self.resolve_now(), name)


def client_key(request: Request) -> str:
    # through Vercel the visitor's address is x-real-ip; direct tunnel requests fall back to Cloudflare's header
    return (request.headers.get("x-real-ip") or request.headers.get("cf-connecting-ip")
            or (request.client.host if request.client else "?"))


def _over(kind: str, who: str) -> bool:
    limit, window = LIMITS[kind]
    q = _hits[(kind, who)]
    now = time.time()
    while q and q[0] < now - window:
        q.popleft()
    if len(q) >= limit:
        return True
    q.append(now)
    return False


def _too_many(msg: str) -> JSONResponse:
    return JSONResponse({"detail": msg}, status_code=429, headers={"Retry-After": "60", "Cache-Control": "no-store"})


def _secure(request: Request) -> bool:
    return request.headers.get("x-forwarded-proto", request.url.scheme) == "https" or request.url.scheme == "https"


def dataset_count(uploads: Path) -> int:
    try:
        return sum(1 for d in uploads.iterdir() if d.is_dir())
    except OSError:
        return 0


async def middleware(request: Request, call_next):
    path, method = request.url.path, request.method
    for m, p in BLOCKED:
        if method == m and path == p:
            return JSONResponse({"detail": "Bu əməliyyat nümayiş versiyasında əlçatan deyil."}, status_code=403)
    if not path.startswith("/api/"):
        return JSONResponse({"detail": "Tapılmadı."}, status_code=404)

    who = client_key(request)
    if _over("all", who):
        return _too_many("Çox sayda sorğu göndərildi. Bir az gözləyib yenidən cəhd edin.")
    try:
        size = int(request.headers.get("content-length") or 0)
    except ValueError:
        size = 0
    if size > (MAX_BODY if path == "/api/datasets/upload" else MAX_JSON_BODY):
        return JSONResponse({"detail": f"Fayl və ya sorğu həcmi limiti keçir ({MAX_UPLOAD_MB} MB)."}, status_code=413)

    sid = request.cookies.get(COOKIE, "")
    new = not _SID.fullmatch(sid)
    if new:
        sid = secrets.token_hex(16)
    token = SESSION.set(sid)
    is_ai = method == "POST" and (path in AI_PATHS or path.startswith(AI_PREFIXES))
    slot = None
    try:
        if method == "POST" and path == "/api/datasets/upload":
            if _over("upload", who):
                return _too_many("Yükləmə limiti: saatda 15 fayl. Bir az sonra yenidən cəhd edin.")
            from .api import UPLOADS  # the visitor's own uploads folder
            if dataset_count(UPLOADS.resolve_now()) >= MAX_DATASETS:
                return JSONResponse({"detail": f"Bu nümayiş sessiyasında ən çox {MAX_DATASETS} fayl saxlanılır. "
                                               "Məlumat mərkəzində köhnə faylları silib yenidən cəhd edin."}, status_code=429)
        if method == "POST" and path == "/api/analysis/run" and _over("run", who):
            return _too_many("Analiz limiti: saatda 8 analiz. Bir az sonra yenidən cəhd edin.")
        if is_ai:
            if _over("ai", who):
                return _too_many("Süni intellekt sorğularının limiti: 10 dəqiqədə 20 sual. Bir az sonra yenidən yazın.")
            slot = _ai_acquire()
            if slot is None:
                return _too_many("Qənaətçi hazırda digər ziyarətçilərə cavab verir. Bir dəqiqə sonra yenidən yazın.")
        try:
            resp = await call_next(request)
        except Exception:
            _ai_slots.pop(slot, None)
            raise
        if slot is not None:
            # a streamed answer holds its slot until the stream ends (or the visitor disconnects)
            inner = getattr(resp, "body_iterator", None)
            if inner is not None:
                async def counted(it=inner, slot=slot):
                    try:
                        async for chunk in it:
                            yield chunk
                    finally:
                        _ai_slots.pop(slot, None)
                resp.body_iterator = counted()
            else:
                _ai_slots.pop(slot, None)
    finally:
        SESSION.reset(token)
    if new and f"{COOKIE}=" not in resp.headers.get("set-cookie", ""):
        resp.set_cookie(COOKIE, sid, max_age=WORKSPACE_S, httponly=True, secure=_secure(request), samesite="lax", path="/")
    resp.headers.setdefault("Cache-Control", "no-store")
    resp.headers["X-Robots-Tag"] = "noindex"
    return resp


def cleanup(*bases: Path, max_age_s: int = WORKSPACE_S, empty_age_s: int = 3600) -> int:
    """Delete visitor workspaces untouched for max_age_s (empty ones after an hour). Returns the number removed."""
    removed, now = 0, time.time()
    for base in bases:
        root = Path(base) / "sessions"
        if not root.exists():
            continue
        for d in root.iterdir():
            if not d.is_dir() or not _SID.fullmatch(d.name):
                continue
            try:
                files = [f for f in d.rglob("*") if f.is_file()]
                last = max([f.stat().st_mtime for f in files] + [d.stat().st_mtime])
            except OSError:
                continue
            if now - last > max_age_s or (not files and now - last > empty_age_s):
                shutil.rmtree(d, ignore_errors=True)
                removed += 1
    return removed


async def cleanup_loop(*bases: Path) -> None:
    while True:
        try:
            await asyncio.get_running_loop().run_in_executor(None, cleanup, *bases)
        except Exception:  # noqa: BLE001
            pass
        await asyncio.sleep(1800)
