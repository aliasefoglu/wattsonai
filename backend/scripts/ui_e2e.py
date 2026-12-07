"""Browser end-to-end check of the website (requires: pip install playwright; uses the installed Chrome).

Usage (backend and `npm run dev` running):  python scripts/ui_e2e.py [--upload path.xlsx] [--out ../outputs/screens]
Visits every route, records console errors / page errors / failed API calls, saves full-page screenshots.
With --upload it drops the dataset onto the Data Center upload input and runs the analysis through the UI."""
import argparse
import json
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROUTES = ["/", "/dashboard", "/data", "/analytics", "/waste", "/twin", "/control", "/savings", "/assistant", "/reports", "/methodology", "/settings"]
ap = argparse.ArgumentParser()
ap.add_argument("--base", default="http://127.0.0.1:5173")
ap.add_argument("--out", default=str(Path(__file__).resolve().parents[2] / "outputs" / "screens"))
ap.add_argument("--upload", default=None)
ap.add_argument("--routes", default=None)
ap.add_argument("--width", type=int, default=1440)
ap.add_argument("--height", type=int, default=900)
args = ap.parse_args()
out = Path(args.out)
out.mkdir(parents=True, exist_ok=True)
routes = args.routes.split(",") if args.routes else ROUTES
report = {}

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True, args=(["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] if "--swiftshader" in sys.argv else ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"]))
    ctx = browser.new_context(viewport={"width": args.width, "height": args.height}, locale="az-AZ")
    page = ctx.new_page()
    errs: list[str] = []
    page.on("console", lambda m: errs.append(f"console.{m.type}: {m.text[:300]}") if m.type in ("error",) else None)
    page.on("pageerror", lambda e: errs.append(f"pageerror: {str(e)[:300]}"))
    page.on("response", lambda r: errs.append(f"HTTP {r.status} {r.url}") if "/api/" in r.url and r.status >= 500 else None)

    if args.upload:
        page.goto(args.base + "/data", wait_until="networkidle")
        page.locator("input[type=file]").first.set_input_files(args.upload)
        t0 = time.time()
        # wait for the run button, click it
        btn = page.get_by_role("button", name="Analizi başlat")
        btn.wait_for(timeout=60000)
        btn.click()
        page.wait_for_function("() => document.body.innerText.includes('Analiz tamamlandı')", timeout=900000)
        report["upload_run_s"] = round(time.time() - t0, 1)
        page.screenshot(path=str(out / "data_after_run.png"), full_page=True)

    for r in routes:
        errs.clear()
        t0 = time.time()
        page.goto(args.base + r, wait_until="networkidle")
        page.wait_for_timeout(2500 if r in ("/", "/twin") else 1200)
        name = "home" if r == "/" else r.strip("/")
        page.screenshot(path=str(out / f"{name}.png"), full_page=r not in ("/",))
        text = page.inner_text("body")
        report[r] = {"load_s": round(time.time() - t0, 2), "errors": list(dict.fromkeys(errs))[:10],
                     "has_nan": "NaN" in text or "undefined" in text, "chars": len(text)}
        print(r, json.dumps(report[r], ensure_ascii=False), flush=True)
    browser.close()

(out / "report.json").write_text(json.dumps(report, ensure_ascii=False, indent=1), encoding="utf-8")
bad = [r for r, v in report.items() if isinstance(v, dict) and (v["errors"] or v["has_nan"])]
print("routes with problems:", bad)
sys.exit(1 if bad else 0)
