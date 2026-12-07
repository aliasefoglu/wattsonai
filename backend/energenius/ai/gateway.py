"""Backend AI gateway to a local Ollama server (default qwen3:30b).

Browser -> FastAPI -> Ollama. Single-flight queue (one generation at a time), timeouts,
limited retry on malformed JSON, response schema validation, LRU cache. Thinking is
disabled and any <think> text is stripped; raw reasoning is never returned.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import os
import re
import time
from collections import OrderedDict
from typing import Any

import httpx
from pydantic import BaseModel, Field, ValidationError

from .context import TOPICS, for_model
from .prompt import CHAT_PROMPT, SYSTEM_PROMPT

OLLAMA_BASE_URL = os.environ.get("OLLAMA_BASE_URL", "http://127.0.0.1:11434").rstrip("/")
OLLAMA_MODEL = os.environ.get("OLLAMA_MODEL", "qwen3:30b")
OLLAMA_TIMEOUT = float(os.environ.get("OLLAMA_TIMEOUT_SECONDS", "300"))
OLLAMA_ENABLED = os.environ.get("OLLAMA_ENABLED", "true").lower() not in ("0", "false", "no")
OLLAMA_THINK = os.environ.get("OLLAMA_THINK", "false").lower() in ("1", "true", "yes")
OLLAMA_NUM_CTX = int(os.environ.get("OLLAMA_NUM_CTX", "8192"))
MAX_CONTEXT_CHARS = int(os.environ.get("ENERGENIUS_AI_MAX_CONTEXT_CHARS", "7000"))
# keep the model resident between requests (Ollama keep_alive: "-1" = until Ollama stops; e.g. "30m" to free RAM sooner)
OLLAMA_KEEP_ALIVE = os.environ.get("OLLAMA_KEEP_ALIVE", "-1")
# streaming chat: smaller prompt budget than the structured reports
# Same window as the report path: Ollama reloads the whole model (minutes on this CPU box) whenever num_ctx changes.
CHAT_NUM_CTX = int(os.environ.get("OLLAMA_CHAT_NUM_CTX", str(OLLAMA_NUM_CTX)))
CHAT_MAX_CONTEXT_CHARS = int(os.environ.get("ENERGENIUS_AI_CHAT_CONTEXT_CHARS", "6000"))
CHAT_HISTORY_TURNS = 10        # previous messages kept (5 exchanges), oldest dropped first
CHAT_HISTORY_CHARS = 4500      # and at most this much history text, to bound CPU prompt evaluation
_DETAIL_RE = re.compile(r"ətraflı|etrafli|detallı|detalli|addım-addım|addim-addim|geniş|genis|hərtərəfli|izah et|izahla|plan", re.I)


def _keep_alive():
    """Ollama accepts a duration string or a number of seconds (-1 = forever)."""
    try:
        return int(OLLAMA_KEEP_ALIVE)
    except ValueError:
        return OLLAMA_KEEP_ALIVE


class AIAnswer(BaseModel):
    answer_az: str = Field(..., min_length=1)
    summary: str = ""
    evidence_ids: list[str] = Field(default_factory=list)
    possible_causes: list[str] = Field(default_factory=list)
    recommendations: list[str] = Field(default_factory=list)
    verification_actions: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)
    data_provenance: list[str] = Field(default_factory=list)
    suggested_followups: list[str] = Field(default_factory=list)


ANSWER_SCHEMA = {
    "type": "object",
    "properties": {
        "answer_az": {"type": "string"},
        "summary": {"type": "string"},
        "evidence_ids": {"type": "array", "items": {"type": "string"}},
        "possible_causes": {"type": "array", "items": {"type": "string"}},
        "recommendations": {"type": "array", "items": {"type": "string"}},
        "verification_actions": {"type": "array", "items": {"type": "string"}},
        "limitations": {"type": "array", "items": {"type": "string"}},
        "data_provenance": {"type": "array", "items": {"type": "string"}},
        "suggested_followups": {"type": "array", "items": {"type": "string"}},
    },
    "required": ["answer_az", "summary", "evidence_ids", "recommendations", "limitations", "suggested_followups"],
}


class Action(BaseModel):
    action: str
    horizon: str = ""  # təcili | qısa müddətli | uzun müddətli


class FindingReport(BaseModel):
    problem_az: str = Field(..., min_length=1)
    evidence: list[str] = Field(default_factory=list)
    confirmed_facts: list[str] = Field(default_factory=list)
    hypotheses: list[str] = Field(default_factory=list)
    confidence_explanation: str = ""
    engineering_interventions: list[str] = Field(default_factory=list)
    immediate_actions: list[str] = Field(default_factory=list)
    short_term_actions: list[str] = Field(default_factory=list)
    long_term_actions: list[str] = Field(default_factory=list)
    saving_opportunity: str = ""
    financial_impact: str = ""
    priority: str = ""
    verification_steps: list[str] = Field(default_factory=list)
    evidence_ids: list[str] = Field(default_factory=list)
    limitations: list[str] = Field(default_factory=list)


_LIST = {"type": "array", "items": {"type": "string"}}
FINDING_SCHEMA = {
    "type": "object",
    "properties": {
        "problem_az": {"type": "string"}, "evidence": _LIST, "confirmed_facts": _LIST, "hypotheses": _LIST,
        "confidence_explanation": {"type": "string"}, "engineering_interventions": _LIST,
        "immediate_actions": _LIST, "short_term_actions": _LIST, "long_term_actions": _LIST,
        "saving_opportunity": {"type": "string"}, "financial_impact": {"type": "string"},
        "priority": {"type": "string", "enum": ["yüksək", "orta", "aşağı"]},
        "verification_steps": _LIST, "evidence_ids": _LIST, "limitations": _LIST,
    },
    "required": ["problem_az", "evidence", "confirmed_facts", "hypotheses", "confidence_explanation",
                 "engineering_interventions", "immediate_actions", "short_term_actions", "long_term_actions",
                 "saving_opportunity", "financial_impact", "priority", "verification_steps", "evidence_ids"],
}

_NUM_RE = re.compile(r"(?<![\w.])[-−]?\d{1,3}(?:[ \u00a0,]\d{3})+(?:[.,]\d+)?(?![\w])|(?<![\w.])[-−]?\d+(?:[.,]\d+)?(?![\w])")


def _parse_num(tok: str) -> float | None:
    t = tok.replace("−", "-").replace("\u00a0", " ")
    if re.fullmatch(r"-?\d{1,3}(?:[ ,]\d{3})+(?:[.,]\d+)?", t):
        t = re.sub(r"[ ,](?=\d{3}(?:\D|$))", "", t)
    t = t.replace(" ", "").replace(",", ".")
    try:
        return float(t)
    except ValueError:
        return None


def _collect_numbers(obj: Any, out: set[float]) -> None:
    if isinstance(obj, bool) or obj is None:
        return
    if isinstance(obj, (int, float)):
        out.add(float(obj)); return
    if isinstance(obj, str):
        for tok in _NUM_RE.findall(obj):
            v = _parse_num(tok)
            if v is not None:
                out.add(v)
        return
    if isinstance(obj, dict):
        for k, v in obj.items():
            _collect_numbers(k, out); _collect_numbers(v, out)
        return
    if isinstance(obj, (list, tuple)):
        for v in obj:
            _collect_numbers(v, out)


_UNIT_AFTER = re.compile(r"\s?(?:kVt·saat|kVt|MVt·saat|MVt|AZN|manat|ton)", re.I)


def unsupported_numbers(answer: dict, context: dict, extra_text: str = "", units_only: bool = False) -> list[str]:
    """Numbers in the model's text that cannot be traced to VERIFIED_CONTEXT (or the user's question).
    Small integers (<=31: days, floors, counts of items) and years are ignored. A number is supported if
    it matches a context value within rounding (1% relative or 0.051 absolute), also as a percentage of a
    0-1 share or as the magnitude of a negative value. units_only: check only figures followed by an energy or
    money unit (used for small talk and general knowledge, where other numbers are not claims about the building)."""
    known: set[float] = set()
    _collect_numbers(context, known)
    _collect_numbers(extra_text, known)
    known |= {k * 100 for k in list(known) if abs(k) <= 1.5}
    # a negative difference is usually written as its magnitude with the sign in words ("121,2 kVt·saat az")
    known |= {abs(k) for k in list(known)}
    kl = sorted(known)
    bad: list[str] = []
    texts: list[str] = []
    for v in answer.values():
        if isinstance(v, str):
            texts.append(v)
        elif isinstance(v, list):
            texts += [x for x in v if isinstance(x, str)]
    for t in texts:
        for mt in _NUM_RE.finditer(t):
            tok = mt.group(0)
            # units_only: only figures stated in energy/money units are claims about the building
            if units_only and not _UNIT_AFTER.match(t, mt.end()):
                continue
            x = _parse_num(tok)
            if x is None or (abs(x) <= 31 and float(x).is_integer()) or (1900 <= x <= 2100 and float(x).is_integer()):
                continue
            ok = any(abs(x - k) <= max(0.051, 0.01 * abs(k)) for k in kl)
            if not ok and tok.strip() not in bad:
                bad.append(tok.strip())
    return bad


# The installed qwen3:30b build always reasons in the open (think=false and /no_think are ignored): grammar-constrained
# output is the only reliable way to get the answer without a reasoning preamble. One string field keeps it cheap.
# The model routes each message itself: the fields before "answer" say what kind of message it is and which
# allowlisted data (topics, periods) the answer needs. They are generated before the answer text, so the backend can
# fetch missing data and re-run before any text is shown.
INTENTS = ["chat", "general", "building", "app", "clarify"]  # short ASCII values: fewer tokens before the answer
CHAT_SCHEMA = {"type": "object", "properties": {
    "intent": {"type": "string", "enum": INTENTS},
    "data": {"type": "array", "items": {"type": "string", "enum": TOPICS}},
    "periods": {"type": "array", "items": {"type": "string"}},
    "answer": {"type": "string"},
}, "required": ["intent", "data", "periods", "answer"]}
_ESC = {'"': '"', "\\": "\\", "/": "/", "b": "\b", "f": "\f", "n": "\n", "r": "\r", "t": "\t"}


class AnswerStream:
    """Incrementally decodes the string value of {"answer": "..."} from streamed JSON fragments; the fields
    generated before it (intent, data, periods) are available from plan() once the answer starts."""

    def __init__(self) -> None:
        self.state = "pre"  # pre -> in -> post
        self.head = ""
        self.esc = ""
        self.started = False

    def plan(self) -> dict:
        """intent/data/periods parsed from the JSON head (empty values if they cannot be parsed)."""
        try:
            d = json.loads(self.head + '"}')
        except ValueError:
            d = {}
        return {"intent": d.get("intent") if d.get("intent") in INTENTS else None,
                "data": [x for x in d.get("data", []) if isinstance(x, str)][:8] if isinstance(d.get("data"), list) else [],
                "periods": [str(x) for x in d.get("periods", [])][:4] if isinstance(d.get("periods"), list) else []}

    def feed(self, piece: str) -> str:
        out = []
        for ch in piece:
            if self.state == "pre":
                self.head += ch
                if re.search(r'"answer"\s*:\s*"$', self.head):
                    self.state = "in"
                    self.started = True
            elif self.state == "in":
                if self.esc:
                    self.esc += ch
                    if self.esc[1] == "u":
                        if len(self.esc) == 6:
                            try:
                                out.append(chr(int(self.esc[2:], 16)))
                            except ValueError:
                                pass
                            self.esc = ""
                    else:
                        out.append(_ESC.get(self.esc[1], self.esc[1]))
                        self.esc = ""
                elif ch == "\\":
                    self.esc = ch
                elif ch == '"':
                    self.state = "post"
                else:
                    out.append(ch)
        return "".join(out)


def _round_floats(o: Any) -> Any:
    """0.5249999999999999 -> 0.525: float noise costs prompt tokens; 3 decimals stays inside the number guard's tolerance."""
    if isinstance(o, float):
        return round(o, 3)
    if isinstance(o, dict):
        return {k: _round_floats(v) for k, v in o.items()}
    if isinstance(o, (list, tuple)):
        return [_round_floats(v) for v in o]
    return o


class AIUnavailable(Exception):
    pass


class Gateway:
    def __init__(self):
        self.lock = asyncio.Semaphore(1)
        self.cache: OrderedDict[str, dict] = OrderedDict()
        self.cache_size = 128
        self.last_health: dict | None = None
        self.last_health_t = 0.0
        self.queue_depth = 0
        self.model = OLLAMA_MODEL
        self.think = OLLAMA_THINK

    def configure(self, model: str | None = None, think: bool | None = None) -> None:
        if model:
            self.model = model
        if think is not None:
            self.think = think
        self.last_health = None

    async def health(self, force: bool = False) -> dict:
        if not OLLAMA_ENABLED:
            return {"enabled": False, "reachable": False, "model_available": False, "model": OLLAMA_MODEL,
                    "message": "Lokal AI söndürülüb (OLLAMA_ENABLED=false)."}
        if not force and self.last_health and time.time() - self.last_health_t < 10:
            return {**self.last_health, "queue": self.queue_depth}
        out = {"enabled": True, "reachable": False, "model_available": False, "model": self.model, "think": self.think,
               "base_url": OLLAMA_BASE_URL, "loaded": False, "version": None}
        try:
            async with httpx.AsyncClient(timeout=4) as c:
                tags = (await c.get(f"{OLLAMA_BASE_URL}/api/tags")).json()
                out["reachable"] = True
                names = [m.get("name") for m in tags.get("models", [])]
                out["installed_models"] = names
                out["model_available"] = self.model in names or any(n.split(":")[0] == self.model for n in names)
                try:
                    out["version"] = (await c.get(f"{OLLAMA_BASE_URL}/api/version")).json().get("version")
                    ps = (await c.get(f"{OLLAMA_BASE_URL}/api/ps")).json()
                    out["loaded"] = any(m.get("name") == self.model for m in ps.get("models", []))
                except Exception:
                    pass
        except Exception as e:  # noqa: BLE001
            out["error"] = type(e).__name__
        out["message"] = ("Lokal AI hazırdır." if out["model_available"] else
                          ("Model tapılmadı: 'ollama pull " + self.model + "' lazımdır." if out["reachable"] else
                           "Lokal AI bağlantısı mövcud deyil. Ollama-nı işə salın: 'ollama serve' (və ya Ollama tətbiqini açın)."))
        self.last_health, self.last_health_t = out, time.time()
        return {**out, "queue": self.queue_depth}

    async def warmup(self) -> None:
        h = await self.health(force=True)
        if not h.get("model_available"):
            return
        try:
            async with httpx.AsyncClient(timeout=OLLAMA_TIMEOUT) as c:
                # load with the same num_ctx the real requests use (a different value forces a full reload)
                # and pre-fill the constant chat system prompt so the first question reuses its KV prefix
                await c.post(f"{OLLAMA_BASE_URL}/api/chat", json={
                    "model": self.model, "stream": False, "think": False, "keep_alive": _keep_alive(),
                    "messages": [{"role": "system", "content": CHAT_PROMPT}, {"role": "user", "content": "Salam /no_think"}],
                    "options": {"num_predict": 1, "num_ctx": CHAT_NUM_CTX}})
        except Exception:
            pass

    @staticmethod
    def _key(messages: list[dict], context: dict) -> str:
        return hashlib.sha256(json.dumps([messages, context], ensure_ascii=False, sort_keys=True, default=str).encode()).hexdigest()

    @staticmethod
    def _clean_json_text(text: str) -> str:
        text = re.sub(r"<think>.*?</think>", "", text, flags=re.S).strip()
        m = re.search(r"\{.*\}", text, flags=re.S)
        return m.group(0) if m else text

    async def ask(self, user_messages: list[dict], context: dict, use_cache: bool = True,
                  num_predict: int = 700, schema: dict | None = None, model_cls: type[BaseModel] = AIAnswer,
                  extra_system: str = "") -> tuple[Any, dict]:
        schema = schema or ANSWER_SCHEMA
        if not OLLAMA_ENABLED:
            raise AIUnavailable("disabled")
        ctx_txt = json.dumps(context, ensure_ascii=False, default=str)
        if len(ctx_txt) > MAX_CONTEXT_CHARS:
            ctx_txt = ctx_txt[:MAX_CONTEXT_CHARS] + "…(qısaldıldı)"
        msgs = [{"role": "system", "content": SYSTEM_PROMPT},
                {"role": "system", "content": "VERIFIED_CONTEXT:\n" + ctx_txt}]
        if extra_system:
            msgs.append({"role": "system", "content": extra_system})
        history = user_messages[-8:]
        for m in history:
            role = "assistant" if m.get("role") == "assistant" else "user"
            msgs.append({"role": role, "content": str(m.get("content", ""))[:4000]})
        if msgs[-1]["role"] == "user" and not self.think:
            msgs[-1]["content"] += "\n/no_think"
        key = self._key([history, self.model, self.think, schema], context)
        if use_cache and key in self.cache:
            self.cache.move_to_end(key)
            return model_cls(**self.cache[key]), {"cached": True, "model": self.model}
        self.queue_depth += 1
        try:
            async with self.lock:
                last_err = None
                for attempt in range(2):
                    t0 = time.perf_counter()
                    payload = {"model": self.model, "messages": msgs, "stream": False, "think": self.think,
                               "format": schema, "keep_alive": _keep_alive(),
                               "options": {"temperature": 0.1 if attempt == 0 else 0.0, "num_predict": num_predict,
                                           "num_ctx": OLLAMA_NUM_CTX}}
                    try:
                        async with httpx.AsyncClient(timeout=OLLAMA_TIMEOUT) as c:
                            r = await c.post(f"{OLLAMA_BASE_URL}/api/chat", json=payload)
                    except (httpx.ConnectError, httpx.ConnectTimeout) as e:
                        raise AIUnavailable("connect") from e
                    except httpx.ReadTimeout as e:
                        raise AIUnavailable("timeout") from e
                    if r.status_code != 200:
                        last_err = f"HTTP {r.status_code}"
                        if r.status_code == 404:
                            raise AIUnavailable("model_missing")
                        continue
                    body = r.json()
                    text = self._clean_json_text(body.get("message", {}).get("content", ""))
                    try:
                        ans = model_cls(**json.loads(text))
                    except (json.JSONDecodeError, ValidationError, TypeError) as e:
                        last_err = f"schema: {type(e).__name__}"
                        continue
                    meta = {"cached": False, "model": self.model, "think": self.think, "attempts": attempt + 1,
                            "latency_s": round(time.perf_counter() - t0, 2),
                            "eval_count": body.get("eval_count"), "prompt_eval_count": body.get("prompt_eval_count")}
                    self.cache[key] = ans.model_dump()
                    if len(self.cache) > self.cache_size:
                        self.cache.popitem(last=False)
                    return ans, meta
                raise AIUnavailable(f"invalid_response ({last_err})")
        finally:
            self.queue_depth -= 1

    # ------------------------------------------------------------------ streaming chat
    def stream_payload(self, user_messages: list[dict], context: dict) -> dict:
        """Chat request: system prompt -> building card -> earlier conversation -> DATA (only when there is any) ->
        current message. Everything before the newest turns is identical across requests, so Ollama reuses it from its
        KV cache; only the newest turns, DATA and the question are evaluated (prompt evaluation is the CPU bottleneck).
        DATA uses short keys (for_model), no whitespace; old assistant answers are trimmed."""
        ctx = for_model(context)
        card = ctx.pop("building", {})
        if ctx.get("current_page") in (None, "/assistant"):
            ctx.pop("current_page", None)
        ctx_txt = json.dumps(_round_floats(ctx), ensure_ascii=False, default=str, separators=(",", ":")) if ctx else ""
        if len(ctx_txt) > CHAT_MAX_CONTEXT_CHARS:
            ctx_txt = ctx_txt[:CHAT_MAX_CONTEXT_CHARS] + "…(qısaldıldı)"
        card_txt = "BUILDING:" + json.dumps(card, ensure_ascii=False, separators=(",", ":"))
        conv = [{"role": "assistant" if m.get("role") == "assistant" else "user", "content": str(m.get("content", ""))}
                for m in user_messages if str(m.get("content", "")).strip()]
        current = conv[-1] if conv and conv[-1]["role"] == "user" else {"role": "user", "content": ""}
        history = conv[:-1] if conv and conv[-1]["role"] == "user" else conv
        hist: list[dict] = []
        budget = CHAT_HISTORY_CHARS
        for m in reversed(history[-CHAT_HISTORY_TURNS:]):
            c = m["content"][:600 if m["role"] == "assistant" else 800]
            if len(c) > budget:
                break
            budget -= len(c)
            hist.insert(0, {"role": m["role"], "content": c})
        while hist and hist[0]["role"] == "assistant":  # a conversation excerpt starts with a user turn
            hist.pop(0)
        question = current["content"][:1500]
        detailed = bool(_DETAIL_RE.search(question))
        msgs = [{"role": "system", "content": CHAT_PROMPT + "\n" + card_txt}, *hist,
                *([{"role": "system", "content": "DATA:\n" + ctx_txt}] if ctx_txt else []),
                {"role": "user", "content": question + ("" if self.think else "\n/no_think")}]
        return {"model": self.model, "messages": msgs, "stream": True, "think": self.think, "keep_alive": _keep_alive(),
                "format": CHAT_SCHEMA,
                "options": {"temperature": 0.5, "top_p": 0.9, "num_predict": 950 if detailed else 480, "num_ctx": CHAT_NUM_CTX}}

    async def stream(self, user_messages: list[dict], context: dict, meta_out: dict):
        """Yields ("plan", {intent, data, periods}) once, when the answer starts, then ("delta", text) pieces as Ollama
        generates them. Fills meta_out with timings at the end. Single-flight like ask(); a cached identical request
        is replayed at once. Closing the generator early (aclose) cancels the Ollama request."""
        if not OLLAMA_ENABLED:
            raise AIUnavailable("disabled")
        payload = self.stream_payload(user_messages, context)
        key = "stream:" + self._key([payload["messages"], self.model, self.think], {})
        if key in self.cache:
            self.cache.move_to_end(key)
            meta_out.update({"cached": True, "model": self.model})
            yield "plan", self.cache[key].get("plan", {})
            yield "delta", self.cache[key]["text"]
            return
        self.queue_depth += 1
        tq = time.perf_counter()
        try:
            async with self.lock:
                t0 = time.perf_counter()
                # time spent waiting behind another generation (single-flight), reported separately from inference
                meta_out["queue_wait_s"] = round(meta_out.get("queue_wait_s", 0) + t0 - tq, 2)
                text, first = "", None
                dec = AnswerStream()
                try:
                    async with httpx.AsyncClient(timeout=httpx.Timeout(OLLAMA_TIMEOUT, connect=5)) as c:
                        async with c.stream("POST", f"{OLLAMA_BASE_URL}/api/chat", json=payload) as r:
                            if r.status_code == 404:
                                raise AIUnavailable("model_missing")
                            if r.status_code != 200:
                                raise AIUnavailable(f"HTTP {r.status_code}")
                            async for line in r.aiter_lines():
                                if not line:
                                    continue
                                ev = json.loads(line)
                                was = dec.started
                                piece = dec.feed(ev.get("message", {}).get("content", ""))
                                if dec.started and not was:
                                    yield "plan", dec.plan()
                                if first is None and piece:
                                    piece = piece.lstrip()
                                if piece:
                                    if first is None:
                                        first = time.perf_counter() - t0
                                    text += piece
                                    yield "delta", piece
                                if ev.get("done"):
                                    ns = 1e9
                                    meta_out.update({
                                        "cached": False, "model": self.model, "think": self.think, "streamed": True,
                                        "latency_s": round(time.perf_counter() - t0, 2),
                                        "first_token_s": round(first, 2) if first is not None else None,
                                        "prompt_eval_count": ev.get("prompt_eval_count"), "eval_count": ev.get("eval_count"),
                                        "prompt_eval_s": round(ev.get("prompt_eval_duration", 0) / ns, 2),
                                        "gen_tok_per_s": round(ev.get("eval_count", 0) / max(ev.get("eval_duration", 1) / ns, 1e-9), 1),
                                    })
                except (httpx.ConnectError, httpx.ConnectTimeout) as e:
                    raise AIUnavailable("connect") from e
                except httpx.ReadTimeout as e:
                    raise AIUnavailable("timeout") from e
                if text.strip():
                    self.cache[key] = {"text": text.strip(), "plan": dec.plan()}
                    if len(self.cache) > self.cache_size:
                        self.cache.popitem(last=False)
        finally:
            self.queue_depth -= 1


gateway = Gateway()
