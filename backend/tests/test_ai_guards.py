import asyncio
import json

import httpx
import pytest

from energenius.ai import gateway as gw
from energenius.ai.context import build_context, fallback_answer
from energenius.ai.gateway import AIUnavailable, Gateway, unsupported_numbers
from energenius.api import _reference_mismatches, _verify_answer

RES = {"events": [{"eid": "EV-ABCDEF-01", "start": "2025-08-12", "end": "2025-09-26"},
                  {"eid": "EV-ABCDEF-02", "start": "2025-06-20", "end": "2025-07-14"}]}


def test_unsupported_numbers_flags_invented_values():
    ctx = {"excess": 24253.7, "share": 0.2137, "txt": "orta 423.5"}
    ans = {"answer_az": "Artıq 24 253.7 kVt·saat (21.4%), orta 423.5; qənaət 15 000 kVt·saat, 3 mərtəbə, 2025-ci il."}
    assert unsupported_numbers(ans, ctx) == ["15 000"]


def test_reference_mismatch_detects_swapped_dates():
    ans = {"answer_az": "EV-ABCDEF-01 2025-06-20 tarixində başlayıb. EV-ABCDEF-02 2025-06-20 — 2025-07-14."}
    m = _reference_mismatches(ans, RES)
    assert len(m) == 1 and "EV-ABCDEF-01" in m[0]


def test_verify_answer_strips_unknown_ids():
    ans = {"answer_az": "ok", "evidence_ids": ["EV-ABCDEF-01", "EV-202407-001"], "limitations": []}
    out = _verify_answer(ans, RES, {"x": 1}, "")
    assert out["evidence_ids"] == ["EV-ABCDEF-01"]


class FakeResp:
    def __init__(self, status, body):
        self.status_code, self._b = status, body

    def json(self):
        return self._b


def run_with(monkeypatch, handler):
    class C:
        def __init__(self, *a, **k):
            pass

        async def __aenter__(self):
            return self

        async def __aexit__(self, *a):
            return False

        async def post(self, url, json=None):
            return handler(url, json)

    monkeypatch.setattr(gw.httpx, "AsyncClient", C)
    monkeypatch.setattr(gw, "OLLAMA_ENABLED", True)
    return asyncio.run(Gateway().ask([{"role": "user", "content": "salam"}], {"a": 1}, use_cache=False))


def test_gateway_valid_json(monkeypatch):
    body = {"answer_az": "Cavab", "summary": "", "evidence_ids": [], "recommendations": [], "limitations": [], "suggested_followups": []}
    ans, meta = run_with(monkeypatch, lambda u, j: FakeResp(200, {"message": {"content": "<think>x</think>" + json.dumps(body)}}))
    assert ans.answer_az == "Cavab" and meta["attempts"] == 1


def test_gateway_malformed_json_retries_then_fails(monkeypatch):
    calls = []

    def h(u, j):
        calls.append(1)
        return FakeResp(200, {"message": {"content": "not json"}})
    with pytest.raises(AIUnavailable):
        run_with(monkeypatch, h)
    assert len(calls) == 2


def test_gateway_connection_error(monkeypatch):
    def h(u, j):
        raise httpx.ConnectError("refused")
    with pytest.raises(AIUnavailable):
        run_with(monkeypatch, h)


def test_gateway_timeout(monkeypatch):
    def h(u, j):
        raise httpx.ReadTimeout("slow")
    with pytest.raises(AIUnavailable):
        run_with(monkeypatch, h)


def test_context_without_analysis_and_fallback():
    ctx = build_context("İyul ayında nə qədər enerji?", None, "/dashboard", None)
    assert ctx["mövcud_məlumat"]["aktiv_analiz"] is False
    fb = fallback_answer("x", ctx)
    assert "dil modeli tərəfindən yaradılmayıb" in fb["limitations"][0]
    # with nothing specific asked, the fallback admits the model is unavailable instead of reciting statistics
    assert "əlçatan deyil" in fb["answer_az"] and "kVt·saat" not in fb["answer_az"]


def test_reference_correction_and_flagging():
    from energenius import api
    r = {"events": [
        {"eid": "EV-AAAAAA-01", "start": "2025-08-12", "end": "2025-09-26"},
        {"eid": "EV-AAAAAA-02", "start": "2025-06-20", "end": "2025-07-14"},
        {"eid": "EV-AAAAAA-03", "start": "2025-01-01", "end": "2025-12-31"},
        {"eid": "EV-AAAAAA-04", "start": "2025-04-07", "end": "2025-04-22"},
    ]}
    ans = {"answer_az": "Ən böyük israf EV-AAAAAA-01 (2025-06-20..2025-07-14) dövründədir. "
                        "EV-AAAAAA-04 2025-03-03 günü.", "evidence_ids": ["EV-AAAAAA-01"], "limitations": []}
    out = api._verify_answer(ans, r)
    # exact boundary dates of -02 quoted with the wrong ID -> repaired (not confused with the all-year -03)
    assert "EV-AAAAAA-02 (2025-06-20" in out["answer_az"]
    assert out["corrected_references"] == ["EV-AAAAAA-01 → EV-AAAAAA-02 (2025-06-20 — 2025-07-14)"]
    # a single arbitrary date outside -04 is flagged, never rewritten
    assert "EV-AAAAAA-04 2025-03-03" in out["answer_az"]
    assert out["mismatched_references"] == ["EV-AAAAAA-04 (2025-04-07 — 2025-04-22) ilə 2025-03-03"]
    assert "EV-AAAAAA-01" not in out["evidence_ids"] and "EV-AAAAAA-02" in out["evidence_ids"]


def test_stream_payload_is_compact_and_stable():
    g = Gateway()
    ctx = {"ümumi": {"aşkarlanan_artıq_kVt_saat": 92769.0}, "pages": {"/waste": "İsraf aşkarlama"}}
    hist = [{"role": "user", "content": f"sual {i}"} if i % 2 == 0 else {"role": "assistant", "content": "x" * 2000} for i in range(25)]
    p = g.stream_payload(hist, ctx)
    msgs = p["messages"]
    # constant system prompt, then the earlier conversation (stable prefix across turns), then DATA, then the question
    assert msgs[0]["content"].startswith(gw.CHAT_PROMPT)
    assert msgs[-2]["role"] == "system" and msgs[-2]["content"].startswith("DATA:\n{") and ": " not in msgs[-2]["content"]
    assert msgs[-1]["role"] == "user" and msgs[-1]["content"].startswith("sual 24")
    history = msgs[1:-2]
    assert 0 < len(history) <= gw.CHAT_HISTORY_TURNS and history[0]["role"] == "user"
    assert sum(len(m["content"]) for m in history) <= gw.CHAT_HISTORY_CHARS
    assert all(len(m["content"]) <= 600 for m in history if m["role"] == "assistant")
    assert msgs[-1]["content"].endswith("/no_think") and p["stream"] is True and p["think"] is False
    assert p["options"]["num_predict"] == 480
    assert g.stream_payload([{"role": "user", "content": "Ətraflı izah et"}], ctx)["options"]["num_predict"] == 950
    # identical inputs -> identical request (no timestamps or random ids in the prompt)
    assert g.stream_payload(hist, ctx) == p


def test_answer_stream_decodes_split_json():
    src = '{"answer": "Bina \\"A\\"\nsətir \u0259 son"}'
    for step in (1, 2, 5, len(src)):
        d = gw.AnswerStream()
        assert "".join(d.feed(src[i:i + step]) for i in range(0, len(src), step)) == 'Bina "A"\nsətir ə son'
    assert Gateway().stream_payload([{"role": "user", "content": "x"}], {})["format"] == gw.CHAT_SCHEMA


def _tiny_analysis():
    """Two days (30 Jun, 1 Jul) of hourly data and one finding spanning both months."""
    ts = [f"2025-06-30T{h:02d}:00" for h in range(24)] + [f"2025-07-01T{h:02d}:00" for h in range(24)]
    actual = [10.0] * 48
    expected = [8.0] * 48
    rows = {"EV-AAAAAA-01": list(range(9, 19)) + list(range(33, 43))}  # 10 h each day -> 20 kWh per day
    ev = {"eid": "EV-AAAAAA-01", "start": "2025-06-30", "end": "2025-07-01", "daypart": "iş saatları", "excess_kwh": 40.0,
          "excess_low_kwh": 30.0, "excess_high_kwh": 50.0, "rel_excess": 0.25, "actual_kwh": 200.0, "expected_kwh": 160.0,
          "context": {"mean_temp_c": 30.0, "mean_occupancy": 100}, "confidence": 0.8, "selected": True,
          "hypothesis": {"cause": "x", "confirmation": "y", "prevention": "z"}, "evidence_short": "s"}
    res = {"dataset_name": "t", "dataset_period": {"start": "2025-06-30 00:00:00", "end": "2025-07-01 23:00:00"}, "analysis_id": "a",
           "kpis": {"total_kwh": 480.0, "expected_kwh": 384.0, "excess_kwh": 40.0, "waste_share": 0.08, "events_selected": 1, "events_candidates": 1},
           "events": [ev], "limitations": [],
           "monthly": [{"period": "2025-06", "label": "İyun 2025", "actual": 240.0, "expected": 192.0},
                       {"period": "2025-07", "label": "İyul 2025", "actual": 240.0, "expected": 192.0}]}
    series = {"ts": ts, "actual": actual, "expected": expected, "temperature": [30.0] * 48, "occupancy": [100] * 48,
              "workday": [True] * 48, "daypart": ["iş saatları"] * 48, "rows": rows}
    return res, series


def test_exact_day_question_uses_day_not_month():
    res, series = _tiny_analysis()
    ctx = build_context("1 iyulda istehlak necə olub?", res, "/assistant", None, None, series)
    assert "aylar" not in ctx  # no silent fallback to the monthly total
    day = ctx["günlər"][0]["günlər"][0]
    assert day["tarix"] == "2025-07-01" and day["faktiki_kVt_saat"] == 240.0 and day["ölçülmüş_saat_sayı"] == 24
    assert day["bu_gün_tapıntılara_aid_artıq_kVt_saat"] == 20.0
    assert day["bu_günə_düşən_tapıntılar"][0]["bütün_tapıntı_dövrünün_cəmi_kVt_saat_başqa_aylar_daxil"] == 40.0
    # a date outside the data is reported as missing, never estimated
    miss = build_context("5 may 2024", res, "/assistant", None, None, series)["günlər"][0]
    assert "günlər" not in miss and "yoxdur" in miss["qeyd"]
    # a bare decimal is not a date
    assert "günlər" not in build_context("israf payı 5.5% nədir?", res, "/assistant", None, None, series)


def test_month_attributes_only_its_share_of_a_multi_month_finding():
    res, series = _tiny_analysis()
    ctx = build_context("İyul ayında istehlak niyə yüksəkdir?", res, "/assistant", None, None, series)
    jul = ctx["aylar"][0]
    ev = jul["əlaqəli_tapıntılar"][0]
    assert ev["bu_dövrdəki_artıq_kVt_saat"] == 20.0 and ev["bütün_tapıntı_dövrünün_cəmi_kVt_saat_başqa_aylar_daxil"] == 40.0
    assert jul["bu_ayda_tapıntılara_aid_artıq_kVt_saat"] == 20.0


def test_answer_stream_exposes_routing_fields():
    src = '{"intent":"building","data":["qənaət"],"periods":["2025-08"],"answer":"Avqustda ..."}'
    for step in (1, 3, len(src)):
        d = gw.AnswerStream()
        out = ""
        for i in range(0, len(src), step):
            out += d.feed(src[i:i + step])
            if d.started:
                # available as soon as the answer starts, before any answer text is shown
                assert d.plan() == {"intent": "building", "data": ["qənaət"], "periods": ["2025-08"]}
        assert out == "Avqustda ..."
    assert list(gw.CHAT_SCHEMA["required"]) == ["intent", "data", "periods", "answer"]


def test_small_talk_gets_no_statistics_and_model_requests_are_allowlisted():
    from energenius.ai.context import assemble_context, merge_plan, plan_retrieval
    res, series = _tiny_analysis()
    for q in ["Salam", "Ay insan necesen abicigim", "Dostum səbirli ol!", "Çox sağ ol", "Mənə bir zarafat danış"]:
        ctx = assemble_context(plan_retrieval(q), res, "/assistant", {"page": "assistant"}, None, series)
        assert set(ctx) == {"mövcud_məlumat", "cari_səhifə"}, q  # no building statistics for small talk
    # follow-ups are resolved by the model, which names topics and periods; only allowlisted ones are accepted
    plan = plan_retrieval("Bəs bunu necə düzəldək?")
    assert merge_plan(plan, ["tapıntılar", "rm -rf", "sql"], ["2025-07", "2025-07-01", "bad", "2025-13"]) is True
    assert plan["topics"] == {"tapıntılar"} and plan["months"] == {7} and plan["dates"] == {(2025, 7, 1)}
    assert merge_plan(plan, ["tapıntılar"], ["2025-07"]) is False  # nothing new -> no second pass
    ctx = assemble_context(plan, res, "/assistant", None, None, series)
    assert {"aylar", "günlər", "bütün_seçilmiş_tapıntılar", "məhdudiyyətlər"} <= set(ctx)


def test_units_only_check_ignores_general_numbers():
    ctx = {"ümumi": {"x": 100.0}}
    ans = {"answer_az": "HVAC adətən 40-60% enerji sərf edir. Binanızda 555 kVt·saat israf var."}
    assert unsupported_numbers(ans, ctx, units_only=True) == ["555"]
    assert "555" in unsupported_numbers(ans, ctx) and len(unsupported_numbers(ans, ctx)) > 1


def test_model_payload_uses_short_keys_and_skips_empty_data():
    from energenius.ai.context import assemble_context, plan_retrieval
    res, series = _tiny_analysis()
    g = Gateway()
    small = g.stream_payload([{"role": "user", "content": "Salam"}], assemble_context(plan_retrieval("Salam"), res, "/assistant", None, None, series))
    # small talk: system prompt (+ constant building card) and the message, no DATA block
    assert [m["role"] for m in small["messages"]] == ["system", "user"] and "BUILDING:" in small["messages"][0]["content"]
    ctx = assemble_context(plan_retrieval("1 iyulda istehlak necə olub?"), res, "/assistant", None, None, series)
    data = g.stream_payload([{"role": "user", "content": "1 iyulda istehlak necə olub?"}], ctx)["messages"][-2]["content"]
    assert data.startswith("DATA:") and "findings_excess_in_day_kwh" in data and "bu_gün_tapıntılara" not in data
