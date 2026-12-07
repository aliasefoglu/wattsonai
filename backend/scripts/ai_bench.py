"""AI latency benchmark against the local Ollama model, using the real active analysis.

  python scripts/ai_bench.py --mode legacy   # the original chat path: JSON schema answer, no streaming
  python scripts/ai_bench.py --mode stream   # the streaming chat path (prompt + context exactly as the API builds it)

Each question is asked once after a warm-up call (model resident in RAM). Reports Ollama's own timings:
prompt tokens / prompt-eval time, generated tokens / generation time, time to first token (stream mode), total.
Results are appended to outputs/ai_bench.jsonl. Run it while nothing else is using the CPU."""
from __future__ import annotations

import argparse
import json
import sys
import time
from datetime import datetime
from pathlib import Path

import httpx

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from energenius.ai import gateway as gw  # noqa: E402
from energenius.ai.context import build_context  # noqa: E402
from energenius.config import DATA_DIR, OUTPUT_DIR  # noqa: E402

QUESTIONS = ["Binada ən böyük enerji israfı haradadır?", "İllik nə qədər qənaət etmək mümkündür?"]


def active_result() -> dict:
    state = json.loads((DATA_DIR / "state.json").read_text(encoding="utf-8"))
    return json.loads((OUTPUT_DIR / "runs" / state["active_analysis"] / "result.json").read_text(encoding="utf-8"))


def legacy_payload(q: str, ctx: dict) -> dict:
    """Byte-for-byte the request the original Gateway.ask() sent (JSON schema, 8 KB context cap, /no_think)."""
    from energenius.ai.prompt import SYSTEM_PROMPT as LEGACY_SYSTEM_PROMPT
    ctx_txt = json.dumps(ctx, ensure_ascii=False, default=str)
    if len(ctx_txt) > 7000:
        ctx_txt = ctx_txt[:7000] + "…(qısaldıldı)"
    msgs = [{"role": "system", "content": LEGACY_SYSTEM_PROMPT}, {"role": "system", "content": "VERIFIED_CONTEXT:\n" + ctx_txt},
            {"role": "user", "content": q + "\n/no_think"}]
    return {"model": gw.OLLAMA_MODEL, "messages": msgs, "stream": False, "think": False, "format": gw.ANSWER_SCHEMA,
            "keep_alive": "30m", "options": {"temperature": 0.1, "num_predict": 700, "num_ctx": 8192}}


def run(mode: str) -> list[dict]:
    r = active_result()
    out = []
    with httpx.Client(timeout=600) as c:
        # warm-up with the same num_ctx as the measured requests, otherwise Ollama reloads the model on the first one
        c.post(f"{gw.OLLAMA_BASE_URL}/api/generate", json={"model": gw.OLLAMA_MODEL, "prompt": "", "keep_alive": "30m",
                                                          "options": {"num_ctx": 8192 if mode == "legacy" else gw.CHAT_NUM_CTX}})
        for q in QUESTIONS:
            if mode == "legacy":
                ctx = build_context(q, r, "/", None, None)
            else:  # exactly what POST /api/ai/chat/stream attaches
                from types import SimpleNamespace
                from energenius.api import _chat_context
                ctx = _chat_context(q, r, SimpleNamespace(page="/", page_state=None))
            t0 = time.perf_counter()
            if mode == "legacy":
                body = c.post(f"{gw.OLLAMA_BASE_URL}/api/chat", json=legacy_payload(q, ctx)).json()
                ttft = None
                text = body.get("message", {}).get("content", "")
            else:
                payload = gw.gateway.stream_payload([{"role": "user", "content": q}], ctx)
                ttft, text, body = None, "", {}
                with c.stream("POST", f"{gw.OLLAMA_BASE_URL}/api/chat", json=payload) as resp:
                    for line in resp.iter_lines():
                        if not line:
                            continue
                        ev = json.loads(line)
                        piece = ev.get("message", {}).get("content", "")
                        if piece and ttft is None:
                            ttft = time.perf_counter() - t0
                        text += piece
                        if ev.get("done"):
                            body = ev
            total = time.perf_counter() - t0
            ns = 1e9
            row = {"mode": mode, "question": q, "total_s": round(total, 1), "first_token_s": round(ttft, 1) if ttft else None,
                   "prompt_tokens": body.get("prompt_eval_count"), "prompt_eval_s": round(body.get("prompt_eval_duration", 0) / ns, 1),
                   "gen_tokens": body.get("eval_count"), "gen_s": round(body.get("eval_duration", 0) / ns, 1),
                   "gen_tok_per_s": round(body.get("eval_count", 0) / max(body.get("eval_duration", 1) / ns, 1e-9), 1),
                   "load_s": round(body.get("load_duration", 0) / ns, 1), "chars": len(text), "time": datetime.now().isoformat(timespec="seconds")}
            print(json.dumps(row, ensure_ascii=False), flush=True)
            out.append(row)
    with open(OUTPUT_DIR / "ai_bench.jsonl", "a", encoding="utf-8") as f:
        for row in out:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")
    return out


if __name__ == "__main__":
    ap = argparse.ArgumentParser()
    ap.add_argument("--mode", choices=["legacy", "stream"], default="stream")
    run(ap.parse_args().mode)
