"""Protected public-demo mode (hackathon): active only when WATTSON_DEMO_PASSWORD is set.

The browser reaches this API through the Vercel site (same-origin `/api/*` rewrite) and a Cloudflare
Quick Tunnel. Auth is a signed HttpOnly session cookie set by a small login page served here, because
HTTP Basic auth is not reliable for fetch(), downloads and streaming behind external rewrites.
`Authorization: Basic` (any user name + the password) is also accepted, for scripted checks.

Without the environment variable nothing here does anything: the local app is unchanged.
"""
from __future__ import annotations

import base64
import hashlib
import hmac
import html
import os
import secrets
import time
from collections import defaultdict, deque
from urllib.parse import parse_qs, quote

from fastapi import Request
from fastapi.responses import HTMLResponse, JSONResponse, RedirectResponse, Response

PASSWORD = os.environ.get("WATTSON_DEMO_PASSWORD", "")
ENABLED = bool(PASSWORD)
COOKIE = "wattson_demo"
SESSION_S = int(os.environ.get("WATTSON_DEMO_SESSION_HOURS", "96")) * 3600
MAX_BODY = int(os.environ.get("ENERGENIUS_MAX_UPLOAD_MB", "30")) * 1024 * 1024 + 64 * 1024
MAX_JSON_BODY = 256 * 1024
_KEY = hashlib.sha256(b"wattson-demo-session|" + PASSWORD.encode("utf-8")).digest()

PUBLIC = {"/api/auth/login", "/api/auth/logout", "/api/auth/status"}
# administrative / developer endpoints that are never reachable through the public demo
BLOCKED = [("PUT", "/api/ai/config"), ("GET", "/api/ai/diagnostics"), ("DELETE", "/api/datasets/")]

_fails: dict[str, deque] = defaultdict(deque)
FAIL_WINDOW_S, FAIL_MAX = 600, 8


def _sign(exp: int) -> str:
    return f"{exp}.{hmac.new(_KEY, str(exp).encode(), hashlib.sha256).hexdigest()}"


def _valid_token(tok: str | None) -> bool:
    if not tok or "." not in tok:
        return False
    exp_s, _ = tok.split(".", 1)
    if not exp_s.isdigit() or int(exp_s) < time.time():
        return False
    return hmac.compare_digest(tok, _sign(int(exp_s)))


def _password_ok(pw: str) -> bool:
    return hmac.compare_digest(pw.encode("utf-8"), PASSWORD.encode("utf-8"))


def _basic_ok(header: str) -> bool:
    if not header.lower().startswith("basic "):
        return False
    try:
        raw = base64.b64decode(header[6:].strip(), validate=True).decode("utf-8")
    except Exception:  # noqa: BLE001
        return False
    return _password_ok(raw.split(":", 1)[1] if ":" in raw else "")


def authenticated(request: Request) -> bool:
    return _valid_token(request.cookies.get(COOKIE)) or _basic_ok(request.headers.get("authorization", ""))


def _client(request: Request) -> str:
    return (request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for", "").split(",")[0].strip()
            or (request.client.host if request.client else "?"))


def _limited(ip: str) -> bool:
    q = _fails[ip]
    while q and q[0] < time.time() - FAIL_WINDOW_S:
        q.popleft()
    return len(q) >= FAIL_MAX


def _safe_next(n: str | None) -> str:
    n = n or "/"
    return n if n.startswith("/") and not n.startswith("//") and "\\" not in n and len(n) < 300 else "/"


def _page(next_: str, error: str = "") -> HTMLResponse:
    err = f'<p class="err">{html.escape(error)}</p>' if error else ""
    body = f"""<!doctype html><html lang="az"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1"><meta name="robots" content="noindex">
<title>Wattson AI — giriş</title><style>
*{{box-sizing:border-box}}body{{margin:0;min-height:100vh;display:grid;place-items:center;background:#F5F6F4;
font-family:Inter,system-ui,-apple-system,"Segoe UI",sans-serif;color:#142E24;padding:20px}}
.card{{width:100%;max-width:400px;background:#fff;border:1px solid #E1E7E2;border-radius:18px;padding:32px}}
h1{{font-size:24px;margin:0 0 8px}}p{{color:#64736B;font-size:15px;line-height:1.5;margin:0 0 24px}}
label{{display:block;font-size:14px;font-weight:600;margin-bottom:8px}}
input{{width:100%;font:inherit;font-size:16px;padding:12px 14px;border:1px solid #E1E7E2;border-radius:12px;outline:none}}
input:focus{{border-color:#176B49;box-shadow:0 0 0 3px #E8F3EC}}
button{{margin-top:16px;width:100%;font:inherit;font-size:16px;font-weight:600;color:#fff;background:#176B49;border:0;
border-radius:12px;padding:12px;cursor:pointer}}button:hover{{background:#11563A}}
.err{{color:#DC4545;background:#FCEEEE;border-radius:12px;padding:10px 12px;font-size:14px;margin:0 0 16px}}
.brand{{font-weight:700;color:#176B49;font-size:14px;margin-bottom:24px}}</style></head><body>
<form class="card" method="post" action="/api/auth/login"><div class="brand">Wattson AI</div>
<h1>Demo girişi</h1><p>Bu nümayiş versiyası qorunur. Davam etmək üçün təşkilatçıların verdiyi şifrəni daxil edin.</p>{err}
<label for="pw">Şifrə</label><input id="pw" name="password" type="password" autocomplete="current-password" required autofocus>
<input type="hidden" name="next" value="{html.escape(next_)}"><button type="submit">Daxil ol</button></form></body></html>"""
    return HTMLResponse(body, status_code=401 if error else 200, headers={"Cache-Control": "no-store"})


def _secure(request: Request) -> bool:
    return request.headers.get("x-forwarded-proto", request.url.scheme) == "https" or request.url.scheme == "https"


async def login(request: Request) -> Response:
    if request.method == "GET":
        return _page(_safe_next(request.query_params.get("next")))
    ip = _client(request)
    if _limited(ip):
        return _page("/", "Çox sayda uğursuz cəhd. 10 dəqiqə sonra yenidən yoxlayın.")
    raw = (await request.body())[:4096].decode("utf-8", "replace")
    form = {k: v[0] for k, v in parse_qs(raw).items()}
    nxt = _safe_next(form.get("next"))
    if not _password_ok(form.get("password", "")):
        _fails[ip].append(time.time())
        return _page(nxt, "Şifrə yanlışdır.")
    _fails.pop(ip, None)
    r = RedirectResponse(nxt, status_code=303)
    r.set_cookie(COOKIE, _sign(int(time.time()) + SESSION_S), max_age=SESSION_S, httponly=True,
                 secure=_secure(request), samesite="lax", path="/")
    r.headers["Cache-Control"] = "no-store"
    return r


async def middleware(request: Request, call_next):
    path = request.url.path
    if path in ("/api/auth/login",):
        return await login(request) if request.method in ("GET", "POST") else Response(status_code=405)
    if path == "/api/auth/status":
        return JSONResponse({"authenticated": authenticated(request)}, headers={"Cache-Control": "no-store"})
    if path == "/api/auth/logout":
        r = RedirectResponse("/api/auth/login", status_code=303)
        r.delete_cookie(COOKIE, path="/")
        return r
    if not authenticated(request):
        return JSONResponse({"detail": "Giriş tələb olunur.", "login": "/api/auth/login?next=" + quote("/")},
                            status_code=401, headers={"Cache-Control": "no-store"})
    for m, p in BLOCKED:
        if request.method == m and (path == p or (p.endswith("/") and path.startswith(p))):
            return JSONResponse({"detail": "Bu əməliyyat nümayiş versiyasında söndürülüb."}, status_code=403)
    try:
        size = int(request.headers.get("content-length") or 0)
    except ValueError:
        size = 0
    limit = MAX_BODY if path == "/api/datasets/upload" else MAX_JSON_BODY
    if size > limit:
        return JSONResponse({"detail": "Sorğu həcmi limiti keçir."}, status_code=413)
    resp = await call_next(request)
    resp.headers.setdefault("Cache-Control", "no-store")
    resp.headers["X-Robots-Tag"] = "noindex"
    return resp
