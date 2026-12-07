"""7-slide presentation content generated from the current analysis (no invented numbers)."""
from __future__ import annotations


def _n(x, d=0):
    return "—" if x is None else f"{x:,.{d}f}".replace(",", " ")


def presentation_markdown(r: dict) -> str:
    k = r["kpis"]
    sel = sorted([e for e in r["events"] if e["selected"]], key=lambda e: -e["excess_kwh"])
    s = r["savings"]["scenarios"]
    cv = r.get("validation_metadata", {}).get("baseline_cv", {}).get("models", {})
    lines = [f"# Wattson AI — Hakaton təqdimatı", "",
             f"_Analiz {r['analysis_id']} · dataset `{r['dataset_name']}` · barmaq izi {r['dataset_fingerprint']} · model {r['model_version']}_", ""]
    lines += ["## Slayd 1 — Problem", "",
              f"- Dövr: {r['dataset_period']['start'][:10]} — {r['dataset_period']['end'][:10]}; ümumi istehlak **{_n(k['total_kwh'])} kVt·saat**.",
              f"- Aşkarlanan artıq enerji istehlakı: **{_n(k['excess_kwh'])} kVt·saat** ({(k['waste_share'] or 0) * 100:.1f}%), "
              f"{k['events_selected']} tapıntı ({k['high_confidence']} yüksək etibarlı).", "- Ən vacib hallar:"]
    for e in sel[:5]:
        lines.append(f"  - {e['start']} — {e['end']}, {e['daypart']}: {_n(e['excess_kwh'])} kVt·saat "
                     f"(+{(e['rel_excess'] or 0) * 100:.0f}%) [{e['eid']}]")
    lines += ["", "## Slayd 2 — Sübut", "",
              "- Hər saat üçün 'bu şəraitdə bina nə qədər sərf etməli idi?' sualına cavab verən baza xətti: saat, iş təqvimi, "
              "xarici temperatur və insan sayı əsasında (kontaminasiyaya davamlı HGB + Huber + kontekstual median).",
              "- Faktiki − gözlənilən qalıqlar gün hissələri üzrə gündəlik sıralara yığılır, CUSUM/max-sum ilə başlanğıc və son tapılır.",
              "- Qeyri-iş günləri eyni temperaturda boş iş günü gecələri ilə müqayisə olunur (rejimlərarası qayda).",
              "- Hər tapıntı oxşar şəraitli saatlarla (kNN) və alternativ baza xətləri ilə yoxlanılır.", "", "Baza xəttinin zaman-bloklu yoxlaması:"]
    for name, m in cv.items():
        lines.append(f"  - {name}: MAE {m['mae']:.1f} kVt·saat, WAPE {m['wape'] * 100:.1f}%")
    lines += ["", "Qısa sübutlar:"] + [f"  - {e['evidence_short']}" for e in sel[:5]]
    lines += ["", "## Slayd 3 — İnnovativ ideya", "",
              "- Qapalı dövrə: **Aşkarla → İzah et → Tövsiyə et → Simulyasiya et → Qarşısını al → Yoxla**.",
              "- Hər tapıntı növü avtomatik profilaktika siyasətinə çevrilir (cədvəl, deadband, COP monitorinqi, boş bina rejimi).",
              "- İnsan sayına əsaslanan, məxfiliyi qoruyan (üz tanıma yoxdur, yalnız anonim say) zonal idarəetmə.",
              "- Konfiqurasiya olunan 3D rəqəmsal əkiz və lokal AI məsləhətçi — Qənaətçi (Qwen3, internetsiz).", "",
              "## Slayd 4 — Prototip / Proof of Concept", "",
              "- Canlı: yeni dataset yüklənir → avtomatik sxem tanınması → keyfiyyət yoxlaması → model → tapıntılar → rəsmi Excel.",
              f"- Bu analizin icra müddəti: {_n(r['timings_s'].get('total'))} s (lokal kompüter).",
              "- Sübut paneli, 3D bina, otaq səviyyəli simulyasiya (Simulyasiya etiketi ilə), Qənaətçi ilə sual-cavab.", "",
              "## Slayd 5 — Qənaət", ""]
    for key in ("conservative", "base", "optimistic"):
        sc = s[key]
        azn = f", {_n(sc['total_annual_azn'], 0)} AZN" if sc["total_annual_azn"] is not None else ", tarif: Məlumat daxil edilməyib"
        lines.append(f"- {sc['label']} ssenari: **{_n(sc['total_annual_kwh'])} kVt·saat/il**{azn}")
    lines += ["- Fərziyyələr: hər tapıntı yalnız bir tədbirə aid edilir (saatlıq maska), bərpa əmsalları konfiqurasiya olunur; "
              "simulyasiya qənaəti yalnız tapıntılardan kənar saatlara tətbiq olunur — ikiqat sayma yoxdur.", "",
              "## Slayd 6 — Tətbiq və miqyaslandırma", "",
              "- Mövcud BMS ilə inteqrasiya konsepsiyası: BACnet/Modbus/MQTT, insan təsdiqli (human-in-the-loop) icra, audit jurnalı.",
              "- Mərtəbə/otaq sayı konfiqurasiya olunur — digər dövlət binalarına eyni proqram tətbiq edilir.",
              "- Tam lokal işləyir: məlumat bina şəbəkəsindən çıxmır.", "",
              "## Slayd 7 — Məhdudiyyətlər və növbəti addımlar", ""]
    lines += [f"- {x}" for x in r["limitations"]]
    lines += ["- Növbəti addımlar: alt-sayğaclar, daxili temperatur sensorları, sahədə yoxlama, BMS ilə pilot."]
    return "\n".join(lines) + "\n"


def _esc(s) -> str:
    return (str(s).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;").replace('"', "&quot;"))


_MSHORT = ["Yan", "Fev", "Mar", "Apr", "May", "İyn", "İyl", "Avq", "Sen", "Okt", "Noy", "Dek"]


def _monthly_svg(monthly: list[dict], w: int = 860, h: int = 250) -> str:
    """Grouped bars: measured vs model-expected kWh per month (values straight from the analysis)."""
    if not monthly:
        return ""
    mx = max(max(m["actual"], m["expected"]) for m in monthly) or 1
    pad_l, pad_b, pad_t = 56, 26, 10
    cw = (w - pad_l - 10) / len(monthly)
    bw = cw * 0.34
    out = [f'<svg viewBox="0 0 {w} {h}" width="100%" role="img" aria-label="Aylıq faktiki və gözlənilən istehlak">']
    for i in range(5):
        v = mx * i / 4
        y = h - pad_b - (h - pad_b - pad_t) * i / 4
        out.append(f'<line x1="{pad_l}" x2="{w - 10}" y1="{y:.1f}" y2="{y:.1f}" stroke="#E1E7EB"/>'
                   f'<text x="{pad_l - 6}" y="{y + 4:.1f}" text-anchor="end" font-size="11" fill="#5B6B78">{_n(v / 1000)}k</text>')
    for i, m in enumerate(monthly):
        x = pad_l + i * cw + cw * 0.14
        for j, (key, col) in enumerate((("actual", "#257de0"), ("expected", "#f47230"))):
            bh = (h - pad_b - pad_t) * m[key] / mx
            out.append(f'<rect x="{x + j * (bw + 2):.1f}" y="{h - pad_b - bh:.1f}" width="{bw:.1f}" height="{bh:.1f}" rx="2" fill="{col}"/>')
        out.append(f'<text x="{x + bw:.1f}" y="{h - 8}" text-anchor="middle" font-size="11" fill="#5B6B78">{_MSHORT[int(m["period"][5:7]) - 1]}</text>')
    out.append("</svg>")
    return "".join(out)


def presentation_html(r: dict, synthetic: dict | None = None) -> str:
    """Self-contained 16:9 slide deck (print to PDF from the browser). Every number comes from the analysis."""
    k = r["kpis"]
    sel = sorted([e for e in r["events"] if e["selected"]], key=lambda e: -e["excess_kwh"])
    sc = r["savings"]["scenarios"]
    tariff = r["savings"].get("tariff_azn_per_kwh")
    cv = r.get("validation_metadata", {}).get("baseline_cv", {}).get("models", {})
    rows = "".join(f"<tr><td>{_esc(e['start'])} — {_esc(e['end'])}</td><td>{_esc(e['daypart'])}</td><td class=r>{_n(e['excess_kwh'])}</td>"
                   f"<td class=r>{_n((e['rel_excess'] or 0) * 100)}%</td><td class=mono>{_esc(e['eid'])}</td></tr>" for e in sel[:5])
    ev_list = "".join(f"<li><b>{_esc(e['eid'])}</b> — {_esc(e['evidence_short'].split(' [EV-')[0])}</li>" for e in sel[:3])
    cv_rows = "".join(f"<tr><td>{_esc(name)}</td><td class=r>{_n(v.get('mae'), 1)}</td><td class=r>{_n((v.get('wape') or 0) * 100, 1)}%</td></tr>"
                      for name, v in cv.items())
    syn = ""
    if synthetic and synthetic.get("aggregate"):
        a = synthetic["aggregate"]
        syn = (f"<p class=note>Sintetik yoxlama ({_esc(synthetic.get('label', ''))}): precision {a['precision']:.2f}, recall {a['recall']:.2f}, "
               f"F1 {a['f1']:.2f}, kVt·saat ±30% daxilində {a['energy_within_30'] * 100:.0f}%. Bu, gizli cavablar üzrə dəqiqlik deyil.</p>")
    sav = "".join(f"<div class=kpi><div class=l>{_esc(v['label'])} ssenari</div><div class=v>{_n(v['total_annual_kwh'])}</div><div class=u>kVt·saat/il"
                  f"{'' if not tariff else ' · ' + _n(v['total_annual_azn']) + ' AZN'}</div></div>" for v in sc.values())
    items = "".join(f"<tr><td>{_esc(i['name'])}</td><td class=r>{_n(i['eligible_kwh'])}</td><td class=r>{_n(i['recovery'] * 100)}%</td>"
                    f"<td class=r>{_n(i['annual_kwh'])}</td></tr>" for i in sc["base"]["items"] if i["eligible_kwh"] > 0)
    zero = [i["name"] for i in sc["base"]["items"] if i["eligible_kwh"] <= 0]
    lim = "".join(f"<li>{_esc(x)}</li>" for x in r["limitations"][:6])
    period = f"{r['dataset_period']['start'][:10]} — {r['dataset_period']['end'][:10]}"
    foot = f"<footer>Wattson AI · analiz {_esc(r['analysis_id'])} · dataset {_esc(r['dataset_name'])} · {period}</footer>"

    def slide(n, title, body):
        return f'<section class=slide><div class=num>{n} / 7</div><h2>{title}</h2>{body}{foot}</section>'

    css = """
@page{size:1280px 720px;margin:0}*{box-sizing:border-box}body{margin:0;background:#E9EDF0;font-family:'Segoe UI',Manrope,Arial,sans-serif;color:#13212C}
.slide{width:1280px;height:720px;margin:24px auto;background:#fff;position:relative;padding:56px 72px;page-break-after:always;overflow:hidden;border-top:10px solid #102D42}
h1{font-size:44px;margin:0;color:#102D42;letter-spacing:-.02em}h2{font-size:34px;margin:0 0 22px;color:#102D42}
.num{position:absolute;top:22px;right:40px;font:12px monospace;color:#8795A1}footer{position:absolute;bottom:18px;left:72px;right:72px;font:11px monospace;color:#8795A1}
.kpis{display:flex;gap:16px;margin:18px 0}.kpi{flex:1;border:1px solid #E1E7EB;border-radius:12px;padding:14px 16px}.kpi .l{font-size:13px;color:#5B6B78}
.kpi .v{font-size:30px;font-weight:800;color:#102D42;margin-top:4px}.kpi .u{font-size:12px;color:#8795A1}.bad .v{color:#D94B4B}.good .v{color:#176B4D}
table{border-collapse:collapse;width:100%;font-size:15px}td,th{padding:7px 10px;border-bottom:1px solid #E1E7EB;text-align:left}th{font-size:12px;color:#5B6B78;text-transform:uppercase}
.r{text-align:right;font-variant-numeric:tabular-nums}.mono{font-family:monospace;font-size:12px;color:#087F78}ul{font-size:17px;line-height:1.5;margin:8px 0;padding-left:22px}
.note{font-size:13px;color:#5B6B78}.cols{display:grid;grid-template-columns:1fr 1fr;gap:36px}.tag{display:inline-block;background:#E8F5F0;color:#087F78;border-radius:999px;padding:3px 10px;font-size:12px;font-weight:700}
.legend span{display:inline-block;width:10px;height:10px;border-radius:2px;margin:0 6px 0 14px}
@media print{body{background:#fff}.slide{margin:0;box-shadow:none}}"""
    s1 = (f"<p class=tag>Problem</p><h1>Binada ildə {_n(k['excess_kwh'])} kVt·saat artıq enerji istehlakı</h1>"
          f"<div class=kpis><div class=kpi><div class=l>Ölçülmüş istehlak</div><div class=v>{_n(k['total_kwh'])}</div><div class=u>kVt·saat · {period}</div></div>"
          f"<div class='kpi bad'><div class=l>Aşkarlanan artıq istehlak</div><div class=v>{_n(k['excess_kwh'])}</div><div class=u>{_n((k['waste_share'] or 0) * 100, 1)}% · {k['events_selected']} tapıntı</div></div>"
          f"<div class=kpi><div class=l>Gözlənilən normal istehlak (model)</div><div class=v>{_n(k['expected_kwh'])}</div><div class=u>kVt·saat</div></div></div>"
          f"<table><tr><th>Dövr</th><th>Günün hissəsi</th><th class=r>Artıq, kVt·saat</th><th class=r>+%</th><th>Sübut ID</th></tr>{rows}</table>")
    s2 = (f"<div class=cols><div><p class=legend><span style='background:#257de0'></span>Faktiki<span style='background:#f47230'></span>Gözlənilən (model)</p>"
          f"{_monthly_svg(r.get('monthly', []), 560, 230)}<ul style='font-size:13px;line-height:1.4'>{ev_list}</ul></div>"
          f"<div><p class=note>Baza xəttinin zaman-bloklu çarpaz yoxlaması (təmiz saatlar)</p><table><tr><th>Model</th><th class=r>MAE</th><th class=r>WAPE</th></tr>{cv_rows}</table>{syn}</div></div>")
    s3 = ("<ul><li><b>Qapalı dövrə:</b> Aşkarla → İzah et → Tövsiyə et → Simulyasiya et → Qarşısını al → Yoxla.</li>"
          "<li><b>Rejimlərarası müqayisə:</b> qeyri-iş günləri eyni temperaturda boş iş günü gecələri ilə müqayisə olunur — il boyu təkrarlanan, adi baza xəttində 'normal' görünən israf da tapılır.</li>"
          "<li><b>Hər tapıntı növü avtomatik profilaktika siyasətinə çevrilir:</b> təqvimə bağlı 'boş bina' rejimi, deadband/interlock, çiller COP monitorinqi, adaptiv işə salma.</li>"
          "<li><b>Lokal AI məsləhətçi Qənaətçi</b> (Qwen3, internetsiz): yalnız yoxlanılmış rəqəmlərlə izah edir; uydurulmuş rəqəmlər avtomatik işarələnir.</li></ul>")
    s4 = ("<ul><li>Yeni dataset yüklənir → sxem avtomatik tanınır (AZ/EN sütunlar, başlıq sətri) → keyfiyyət yoxlaması → baza xətti → tapıntılar → rəsmi Excel.</li>"
          f"<li>Bu analiz lokal kompüterdə {_n(r.get('timings_s', {}).get('total'), 0)} s çəkib.</li>"
          "<li>Veb platforma: interaktiv şəhər, idarəetmə paneli, sübut paneli, 3D rəqəmsal əkiz, qənaət simulyatoru, Qənaətçi.</li>"
          "<li>Hər tapıntının sübutu: ölçülmüş vs gözlənilən, 4 müstəqil metodun razılığı, mənbə sətirləri.</li></ul>")
    s5 = (f"<div class=kpis>{sav}</div><table><tr><th>Tədbir (əsas ssenari)</th><th class=r>Uyğun artıq, kVt·saat</th><th class=r>Bərpa</th><th class=r>Qənaət, kVt·saat/il</th></tr>{items}</table>"
          f"<p class=note>Hər tapıntı yalnız bir tədbirə aid edilir — ikiqat sayma yoxdur. Bərpa əmsalları fərziyyədir; nəticə zəmanət deyil. "
          f"Tarif: {_n(tariff, 3) + ' AZN/kVt·saat' if tariff else 'daxil edilməyib'}."
          + (f" Datada əsası olmayan tədbirlər (0 kVt·saat): {_esc('; '.join(zero))}." if zero else "") + "</p>")
    s6 = ("<ul><li>Mövcud sayğac məlumatı ilə işləyir; əlavə avadanlıq tələb etmir. BMS inteqrasiyası (BACnet/Modbus) insan təsdiqi ilə.</li>"
          "<li>Mərtəbə/otaq sayı, iş saatları konfiqurasiya olunur — digər dövlət binalarına eyni proqram tətbiq olunur; datasetdə bina identifikatoru varsa hər bina ayrıca analiz olunur.</li>"
          "<li>Tam lokal: məlumat bina şəbəkəsindən çıxmır, ödənişli API yoxdur.</li></ul>")
    s7 = f"<ul>{lim}</ul><p class=note>Növbəti addımlar: alt-sayğaclar, daxili temperatur sensorları, sahədə yoxlama, BMS ilə pilot.</p>"
    body = "".join(slide(i + 1, t, b) for i, (t, b) in enumerate([
        ("", s1), ("Sübut", s2), ("İdeya", s3), ("Prototip / Proof of Concept", s4), ("Qənaət", s5), ("Tətbiq", s6), ("Məhdudiyyətlər", s7)]))
    return f"<!DOCTYPE html><html lang=az><head><meta charset=utf-8><title>Wattson AI — təqdimat</title><style>{css}</style></head><body>{body}</body></html>"
