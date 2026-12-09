"""Engineering reference registry of the independent engineering analysis.

Each entry separates the publication (verified bibliographic facts) from the VALUE used by the app. Values marked
status="supplied" come from the user's supplied reference material and were checked only for consistency
(unit conversions); the exact clause/table must be confirmed against a licensed copy of the standard.
Nothing here claims regulatory compliance of the building.
"""
from __future__ import annotations

REFERENCES: list[dict] = [
    {"id": "ashrae-fund", "title": "ASHRAE Handbook — Fundamentals", "publisher": "ASHRAE", "edition": "2021 (SI/I-P)",
     "category": "İstilik yükləri", "parameter": "İnsanların istilik ayırması (orta aktiv ofis işi)",
     "value": "250 Btu/h həssas (≈73,3 Vt) + 200 Btu/h gizli (≈58,6 Vt) = ≈131,9 Vt/nəfər",
     "used_for": "Bədən istiliyinin elektrik ekvivalenti (yalnız göstərici, empirik baza xəttinin içindədir)",
     "status": "supplied", "url": "https://www.ashrae.org/technical-resources/ashrae-handbook"},
    {"id": "ashrae-g14", "title": "ASHRAE Guideline 14 — Measurement of Energy, Demand, and Water Savings", "publisher": "ASHRAE",
     "edition": "2014", "category": "Metodologiya", "parameter": "Temperaturdan asılı change-point (5 parametrli) reqressiya modelləri",
     "value": "Model forması: a + b·max(0, Th−T) + c·max(0, T−Tc)", "used_for": "Sabit yük B(T) və adam başına referans r(T)",
     "status": "verified-concept", "url": "https://www.ashrae.org/technical-resources/standards-and-guidelines"},
    {"id": "ashrae-901", "title": "ANSI/ASHRAE/IES Standard 90.1 — Energy Standard for Sites and Buildings", "publisher": "ASHRAE/IES",
     "edition": "2019/2022", "category": "Səmərəlilik", "parameter": "Hava ilə soyudulan çiller, tam yük minimum EER",
     "value": "EER 10,1 Btu/Wh ≈ COP 2,96 (10,1 ÷ 3,412)", "used_for": "Bədən istiliyinin soyutma elektrikinə çevrilməsi (avadanlığa xas COP yoxdursa)",
     "status": "supplied", "url": "https://www.ashrae.org/technical-resources/bookstore/standard-90-1"},
    {"id": "ashrae-621", "title": "ANSI/ASHRAE Standard 62.1 — Ventilation and Acceptable Indoor Air Quality", "publisher": "ASHRAE",
     "edition": "2019/2022", "category": "Ventilyasiya", "parameter": "Ofis sahəsi üçün minimum xarici hava",
     "value": "2,5 L/s·nəfər + 0,3 L/s·m² (5 cfm/nəfər + 0,06 cfm/ft²)", "used_for": "Ventilyasiya tələbinin göstəricisi (təmsili)",
     "status": "supplied", "url": "https://www.ashrae.org/technical-resources/bookstore/standards-62-1-62-2"},
    {"id": "cibse-tm46", "title": "CIBSE TM46 — Energy Benchmarks", "publisher": "CIBSE", "edition": "2008",
     "category": "Benchmark", "parameter": "General office", "value": "Elektrik 95 kVt·saat/m²·il; yanacaq (istilik) 120 kVt·saat/m²·il",
     "used_for": "Enerji intensivliyi müqayisəsi — yalnız elektrik benchmark-ı elektrik ölçməsi ilə müqayisə olunur",
     "status": "supplied", "url": "https://www.cibse.org/knowledge-research/knowledge-portal/tm46-energy-benchmarks"},
    {"id": "cibse-f", "title": "CIBSE Guide F — Energy Efficiency in Buildings", "publisher": "CIBSE", "edition": "3rd ed., 2012",
     "category": "Benchmark / tədbirlər", "parameter": "Ofis avadanlığı yükləri və enerji səmərəliliyi tədbirləri",
     "value": "Ofis avadanlığı üçün tipik quraşdırılmış yük ≈15 Vt/m² (yoxlama üçün)", "used_for": "Yoxlama göstəricisi",
     "status": "supplied", "url": "https://www.cibse.org/knowledge-research/knowledge-portal/guide-f-energy-efficiency-in-buildings"},
    {"id": "ecg19", "title": "Energy Consumption Guide 19 — Energy use in offices", "publisher": "Carbon Trust / BRECSU (UK)",
     "edition": "2000", "category": "Benchmark", "parameter": "Ofis binalarının tipik və yaxşı təcrübə göstəriciləri",
     "value": "Ofis tipinə görə kVt·saat/m²·il diapazonları", "used_for": "Yoxlama göstəricisi (köhnə nəşr, ehtiyatla)",
     "status": "supplied", "url": None},
    {"id": "en16798", "title": "EN 16798-1 — Energy performance of buildings: indoor environmental input parameters", "publisher": "CEN",
     "edition": "2019", "category": "Komfort", "parameter": "Daxili temperatur diapazonları (II kateqoriya, ofis)",
     "value": "Qış ≈20–24 °C, yay ≈23–26 °C", "used_for": "Komfort tövsiyələri (təmsili, universal hədd deyil)",
     "status": "supplied", "url": "https://standards.cencenelec.eu"},
    {"id": "gost30494", "title": "ГОСТ 30494-2011 — Здания жилые и общественные. Параметры микроклимата в помещениях",
     "publisher": "МГС (Avrasiya Standartlaşdırma Şurası)", "edition": "2011", "category": "Komfort",
     "parameter": "İnzibati otaqlar üçün optimal temperatur", "value": "Qış ≈19–21 °C, yay ≈23–25 °C",
     "used_for": "Komfort tövsiyələri (təmsili)", "status": "supplied", "url": None},
    {"id": "tariff-2024", "title": "Azərbaycan Respublikası Tarif (qiymət) Şurasının qərarı", "publisher": "Tarif (qiymət) Şurası",
     "edition": "29.12.2024", "category": "Tarif",
     "parameter": "3.2.2. Digər, o cümlədən avtomobillərə elektrik enerjisinin satışını həyata keçirən elektrik doldurma məntəqələri",
     "value": "12,5 qəpik/kVt·saat = 0,125 AZN/kVt·saat (nümayiş üçün standart)",
     "used_for": "Bütün maliyyə hesabları (Tənzimləmələrdə dəyişdirilə bilər)", "status": "supplied",
     "url": "https://tarifsurasi.gov.az"},
]

STATUS_LABEL = {
    "supplied": "Təqdim olunmuş istinad dəyəri — dəqiq bənd/cədvəl lisenziyalı nüsxədə yoxlanılmalıdır",
    "verified-concept": "Metodoloji anlayış (dəqiq parametr dəyəri deyil)",
}

# configurable engineering assumptions (defaults = supplied representative values; NOT universal)
DEFAULT_ASSUMPTIONS = {
    "body_sensible_w": 73.3,
    "body_latent_w": 58.6,
    "cop_cooling": 2.96,
    "vent_l_s_person": 2.5,
    "vent_l_s_m2": 0.3,
    "benchmark_elec_kwh_m2": 95.0,
    "benchmark_fossil_kwh_m2": 120.0,
    "t_heat_c": 12.0,
    "t_cool_c": 18.0,
}
