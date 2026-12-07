"""Interactive browser flow (Playwright + installed Chrome):
1) Home page: upload the dataset through the city's file input -> real analysis job -> result panel.
2) İsraf aşkarlama: open the largest finding's evidence panel.
3) AI assistant: ask Qənaət xala a question through the chat UI and wait for the grounded answer.
Usage: python scripts/ui_flow.py <dataset.xlsx> [--base http://127.0.0.1:5173] [--no-ai]"""
import sys
import time
from pathlib import Path

from playwright.sync_api import sync_playwright

ROOT = Path(__file__).resolve().parents[2]
args = [a for a in sys.argv[1:] if not a.startswith("--")]
ds = args[0] if args else str(ROOT / "data/samples/Dataset_2025_ENERGY_AI_HACKATHON_v2.xlsx")
base = next((a.split("=", 1)[1] for a in sys.argv if a.startswith("--base=")), "http://127.0.0.1:5173")
out = ROOT / "outputs" / "screens"
out.mkdir(parents=True, exist_ok=True)
errors = []
with sync_playwright() as p:
    b = p.chromium.launch(channel="chrome", headless=True, args=(["--enable-unsafe-swiftshader", "--use-angle=swiftshader"] if "--swiftshader" in sys.argv else ["--use-angle=d3d11", "--enable-gpu", "--ignore-gpu-blocklist"]))
    page = b.new_page(viewport={"width": 1440, "height": 900})
    page.on("pageerror", lambda e: errors.append(str(e)[:300]))
    page.on("console", lambda m: errors.append(m.text[:300]) if m.type == "error" else None)
    page.goto(base + "/", wait_until="networkidle")
    t0 = time.time()
    page.locator("input[type=file]").set_input_files(ds)
    page.wait_for_timeout(4000)
    page.screenshot(path=str(out / "flow_1_home_running.png"))
    page.get_by_role("button", name="Nəticələr").wait_for(timeout=900000)
    print(f"home upload+analysis: {time.time() - t0:.1f}s", flush=True)
    page.wait_for_timeout(1500)
    page.screenshot(path=str(out / "flow_2_home_done.png"))
    page.get_by_role("button", name="İsraf dövrləri").click()
    page.wait_for_load_state("networkidle")
    page.locator("tbody tr").first.click()
    page.wait_for_timeout(3000)
    page.screenshot(path=str(out / "flow_3_waste_evidence.png"), full_page=True)
    if "--no-ai" not in sys.argv:
        page.goto(base + "/assistant", wait_until="networkidle")
        box = page.get_by_placeholder("Sualınızı yazın…")
        box.fill("Qeyri-iş günlərində nə qədər artıq enerji sərf olunub və bunu necə azaltmaq olar?")
        t1 = time.time()
        page.get_by_role("button", name="Göndər").click()
        page.wait_for_function("() => !document.querySelector('.typing')", timeout=600000, polling=2000)
        print(f"assistant answer: {time.time() - t1:.1f}s", flush=True)
        page.wait_for_timeout(1000)
        page.screenshot(path=str(out / "flow_4_assistant.png"), full_page=True)
    b.close()
print("errors:", errors[:10])
sys.exit(1 if errors else 0)
