"""Screenshots of routes at several widths, with console/page errors and layout checks (horizontal overflow).

Usage: python scripts/ui_shots.py --routes /,/forecast --widths 1440,390 --out ../outputs/shots/tag [--full]
"""
import argparse
import json
import sys
from pathlib import Path

from playwright.sync_api import sync_playwright

ap = argparse.ArgumentParser()
ap.add_argument("--base", default="http://127.0.0.1:5173")
ap.add_argument("--routes", default="/")
ap.add_argument("--widths", default="1440")
ap.add_argument("--out", required=True)
ap.add_argument("--full", action="store_true")
ap.add_argument("--wait", type=int, default=1500)
ap.add_argument("--click", default=None, help="text of a button to click before the screenshot")
args = ap.parse_args()
out = Path(args.out)
out.mkdir(parents=True, exist_ok=True)

with sync_playwright() as p:
    browser = p.chromium.launch(channel="chrome", headless=True, args=["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"])
    for w in [int(x) for x in args.widths.split(",")]:
        ctx = browser.new_context(viewport={"width": w, "height": 900 if w > 600 else 844}, locale="az-AZ",
                                  device_scale_factor=1)
        page = ctx.new_page()
        errs: list[str] = []
        page.on("console", lambda m: errs.append(f"console.{m.type}: {m.text[:240]}") if m.type == "error" else None)
        page.on("pageerror", lambda e: errs.append(f"pageerror: {str(e)[:240]}"))
        page.on("response", lambda r: errs.append(f"HTTP {r.status} {r.url}") if "/api/" in r.url and r.status >= 500 else None)
        for r in args.routes.split(","):
            errs.clear()
            page.goto(args.base + r, wait_until="load")
            page.wait_for_timeout(args.wait)
            if args.click:
                page.get_by_text(args.click, exact=False).first.click()
                page.wait_for_timeout(800)
            name = ("home" if r == "/" else r.strip("/").replace("/", "_").replace("?", "_")) + f"_{w}"
            page.screenshot(path=str(out / f"{name}.png"), full_page=args.full)
            ov = page.evaluate("() => document.documentElement.scrollWidth - window.innerWidth")
            text = page.inner_text("body")
            print(json.dumps({"route": r, "w": w, "overflow_px": ov, "errors": list(dict.fromkeys(errs))[:6],
                              "bad_text": [t for t in ("NaN", "undefined", "Infinity") if t in text]}, ensure_ascii=False), flush=True)
        ctx.close()
    browser.close()
