"""Evidence-based confidence (replaces the uniform "N/N methods agree" display).

The internal score is a documented weighted combination of evidence components in [0, 1]. It is NOT a
calibrated probability and is never shown as a percentage: users see Yüksək / Orta / Aşağı with the reasons.

  score = 0.30 * noise ratio      clip((SNR - s) / (2s), 0, 1), s = snr_min
        + 0.15 * placebo          1 - min(1, 20 * p)  (p = empirical exceedance among normal windows)
        + 0.15 * persistence      recurrence share (recurring) / min(1, days / 7) (temporary)
        + 0.15 * natural exp.     1 with >= min matches and mostly positive differences, 0.5 partial, 0 none
        + 0.10 * alternatives     share of alternative baselines / references that agree
        + 0.05 * comparables      min(1, matched comparison days / 10)
        + 0.10 * data completeness
  then multiplied by (1 - 0.5 * occupancy-explained share) and (1 - 0.5 * weather-extrapolated share).

Levels: Yüksək  score >= 0.70, SNR >= 2 s, placebo strong (p <= 0.02 or not applicable) and either a natural
                experiment or persistence >= 0.8;
        Orta    score >= 0.45 and SNR >= s;
        Aşağı   otherwise.
Without equipment telemetry this is always stated as a limitation.
"""
from __future__ import annotations

import math

from .config import IntelligenceConfig
from .types import Candidate


def assess(c: Candidate, cfg: IntelligenceConfig, telemetry: bool) -> dict:
    s = cfg.snr_min
    ev = c.evidence
    snr = c.snr if math.isfinite(c.snr) else 10 * s
    comp = {}
    comp["noise_ratio"] = min(max((snr - s) / (2 * s), 0.0), 1.0)
    comp["placebo"] = 1.0 - min(1.0, 20 * c.placebo_p) if c.placebo_p is not None else None
    if c.detector == "recurring":
        comp["persistence"] = float(ev.get("recurrence", {}).get("share", 0.0))
    else:
        comp["persistence"] = min(1.0, c.days / 7)
    nat = ev.get("natural_experiment") or {}
    if nat.get("available") and nat.get("supports"):
        comp["natural_experiment"] = 1.0
    elif nat.get("available") and not nat.get("contradicts"):
        comp["natural_experiment"] = 0.5
    else:
        comp["natural_experiment"] = 0.0      # none, or matched days do not show a lower load
    if c.detector == "recurring":
        comp["alternatives"] = 1.0 if (ev.get("alternative_reference") or {}).get("agrees") else 0.0
    else:
        a = ev.get("alternative_agreement")
        comp["alternatives"] = float(a) if a is not None else 0.5
    comp["comparables"] = min(1.0, nat.get("n_matched", 0) / 10)
    comp["data_completeness"] = float(ev.get("data_completeness", 1.0))
    occ_share = float(ev.get("occupancy_explained_share", 0.0) or 0.0)
    wx = float(ev.get("weather_extrapolated_share", ev.get("extrapolated_share", 0.0)) or 0.0)
    w = {"noise_ratio": 0.30, "placebo": 0.15, "persistence": 0.15, "natural_experiment": 0.15, "alternatives": 0.10,
         "comparables": 0.05, "data_completeness": 0.10}
    tot_w = sum(v for k, v in w.items() if comp.get(k) is not None)
    score = sum(w[k] * comp[k] for k in w if comp.get(k) is not None) / tot_w
    score *= (1 - 0.5 * occ_share) * (1 - 0.5 * wx)
    placebo_ok = c.placebo_p is None or c.placebo_p <= 0.02
    if score >= 0.70 and snr >= 2 * s and placebo_ok and (comp["natural_experiment"] >= 1.0 or comp["persistence"] >= 0.8):
        level = "Yüksək"
    elif score >= 0.45 and snr >= s:
        level = "Orta"
    else:
        level = "Aşağı"
    reasons = []
    reasons.append(f"Artıq istehlak uyğun müddətli normal dövrlərin səs-küyündən {snr:.1f} dəfə böyükdür "
                   f"(tələb olunan minimum {s:g})." if snr >= s else
                   f"Artıq istehlak normal səs-küyün yalnız {snr:.1f} mislidir (minimum {s:g}) — statistik sübut zəifdir.")
    if c.placebo_p is not None:
        reasons.append(f"Plasebo testi: eyni uzunluqlu normal pəncərələrin {c.placebo_p:.1%}-i bu qədər artıq yük göstərir.")
    if c.detector == "recurring":
        r = ev.get("recurrence", {})
        reasons.append(f"Təkrarlanma: uyğun {r.get('eligible_days', 0)} günün {r.get('share', 0):.0%}-də artıq yük var.")
    if nat.get("available") and not nat.get("contradicts"):
        reasons.append(f"Təbii eksperiment: oxşar hava və doluluq şəraitində {nat['n_matched']} müqayisə günü daha az enerji sərf edib "
                       f"(median fərq {nat['median_difference_kwh']:.0f} kVt·saat/gün; müsbət fərq günlərin {nat['share_positive']:.0%}-də).")
    elif nat.get("available"):
        reasons.append(f"Təbii eksperiment artıq yükü təsdiqləmir: {nat['n_matched']} oxşar müqayisə günü ilə median fərq "
                       f"{nat['median_difference_kwh']:.0f} kVt·saat/gün — alternativ izah mümkündür.")
    else:
        reasons.append("Təbii eksperiment yoxdur: oxşar şəraitdə səmərəli müqayisə günü tapılmadı — yüksək etibar üçün əlavə sübut tələb olunur.")
    if occ_share >= 0.2:
        reasons.append(f"Artımın {occ_share:.0%}-i insan sayı ilə izah olunur.")
    if wx >= 0.2:
        reasons.append(f"Saatların {wx:.0%}-i öyrənilmiş temperatur diapazonundan kənardadır (hava ilə izah ehtimalı).")
    if comp["data_completeness"] < 0.95:
        reasons.append(f"Məlumatların tamlığı {comp['data_completeness']:.0%} (doldurulmuş dəyərlər var).")
    if not telemetry:
        reasons.append("Birbaşa avadanlıq telemetriyası mövcud deyil — səbəb ehtimaldır, sahədə yoxlanılmalıdır.")
    summary = {
        "Yüksək": "Yüksək etibar: artıq istehlak normal dövrlərin səs-küyündən əhəmiyyətli dərəcədə yüksəkdir və davamlıdır"
                  + (" və oxşar şəraitdə daha səmərəli müqayisə günləri mövcuddur." if comp["natural_experiment"] >= 1.0 else "."),
        "Orta": "Orta etibar: artıq yük statistik cəhətdən əsaslıdır, lakin bəzi sübutlar (təbii eksperiment, telemetriya və ya "
                "alternativ modellər) natamamdır.",
        "Aşağı": "Aşağı etibar: sübut zəifdir və ya alternativ izahlar mümkündür.",
    }[level]
    return {"score": round(score, 4), "level": level, "summary": summary, "reasons": reasons, "components": comp,
            "occupancy_explained_share": occ_share, "weather_extrapolated_share": wx,
            "is_probability": False}
