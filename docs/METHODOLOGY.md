# Wattson AI — Methodology

## 1. Question answered for every hour
*"Given the hour of day, the working calendar, the outdoor temperature (and its recent history) and the number of people in the building, how much electricity should the building have used?"*
Excess consumption is **measured − expected**. A finding is a contiguous period in which that excess is systematic, large enough to matter, and confirmed by independent methods.

## 2. Pipeline (10 real stages, shown live in the UI)
1. **File check.** Size, type and xlsx signature.
2. **Schema detection.** Automatic header row (metadata rows above it are kept as metadata). Azerbaijani/English column mapping with letter folding (ə→e, ş→s …). Optional manual mapping. Optional building identifier.
3. **Cleaning.** Invalid timestamps; sub-hourly data aggregated to hours; duplicates (first kept); a full hourly index is rebuilt. Missing energy stays *missing* and is never set to 0. Negative values become missing. Temperature is interpolated and flagged. The working calendar comes from the dataset, or from weekdays as a fallback. Every change is listed in the quality report, and the raw file is never modified. Numbers in either decimal convention are parsed (`84.225`, `84,225`, `1.234,5`, `1,234.5`).
4. **Features.** Hour, weekday, cyclic encodings, heating/cooling degree hours, rolling temperatures (thermal inertia), occupancy and the official dayparts. Night (23:00–04:59) belongs to the following morning's date. **No energy lags and no month/day-of-year features**, so the model cannot memorise a waste period as "normal".
5. **Baseline (contamination-robust).** Three models: HistGradientBoosting (L1 loss), a Huber robust regression on a degree-day design, and a contextual median profile (workday × hour × 3 °C band). Their **median** is the expected value. Training starts from a low quantile model, then repeatedly excludes CUSUM-detected waste segments and extreme residuals. A coverage guard ensures that every workday × daypart × temperature cell keeps enough training hours.
6. **Scoring.** Residuals; Isolation Forest as an *auxiliary* signal only; nearest-neighbour (kNN) comparison against the 25 most similar hours.
7. **Event building.**
   * *Period waste.* Daily residual series per daypart (night, early morning, working hours, evening, non-working days). Max-sum/CUSUM segmentation finds the start and end, and clear level changes split a segment. The official rules merge pieces of one finding, but a row that spans two findings matches neither, so splitting is the safer error.
   * *Recurring waste (cross-regime rule).* Non-working days are compared with **unoccupied working-day nights** at the same temperature (3 independent references). Waste that repeats all year looks "normal" to any single baseline. This comparison exposes it.
   * *All-day waste.* A constant added load visible in ≥ 3 off-hour dayparts.
   * *Spikes.* Hourly z > 6 and more than 30 % above expected, for at least 2 hours.
8. **Selection and confidence.** Heuristic confidence = 0.4 statistical strength + 0.3 method agreement + 0.2 magnitude + 0.1 duration. It is a ranking score, **not a probability**. A finding is selected when confidence ≥ 0.45, it is ≥ 6 % above expected, ≥ 2 methods agree, and it is ≥ 2 % of the mean daily kWh. At most 25 findings are selected.
9. **Savings.** Each finding is assigned to exactly **one** intervention (schedule, cooling, heating, deadband, baseload) through hourly masks, so nothing is counted twice. Conservative, base and optimistic recovery factors are explicit assumptions. Money is shown only when the user enters a tariff. The occupancy-control simulation applies only to working hours not covered by findings. It is 0 when the data contains no low-occupancy working hours.
10. **Report.** Official 7-column table, evidence sheets, quality report, metadata (fingerprint, model version, parameters).

**Excess per finding** = Σ (measured − expected) over the finding's hours. The signed sum is unbiased for the ±30 % criterion. For the recurring rule the excess is (model − reference), and period findings on the same days use (measured − model), so overlapping findings are additive and never double counted.

## 3. Why not simpler approaches (ablation, same synthetic scenarios)
| Approach | Precision | Recall | F1 | kWh within ±30 % | False positives on a clean building |
|---|---|---|---|---|---|
| Naive threshold (daypart mean + 2σ) | 0.17 | 0.42 | 0.22 | 0.39 | 32 |
| Hybrid, all candidates | 0.69 | 0.86 | 0.75 | 0.89 | 4 |
| **Hybrid, official selection** | **0.85** | **0.86** | **0.85** | **0.89** | **0** |

(held-out seed 2026, 12 scenarios, 52 injected events; seed 31337: naive F1 0.39, hybrid selected F1 0.84)

* **Isolation Forest alone** flags unusual hours, but it cannot say how much energy was wasted. It also misses persistent waste, which is "normal" by density. It is used only as a supporting signal.
* **An LLM alone** cannot compute reliable kWh values. In this system the language model never produces numbers (see §5).

## 4. Validation (actually executed)
### 4.1 Baseline accuracy: time-blocked cross-validation on the reference dataset
6 contiguous blocks, clean hours only (WAPE = Σ|error| / Σ actual):

| Model | MAE kWh/h | WAPE |
|---|---|---|
| Global mean | 96.8 | 90.2 % |
| Hour × workday mean | 18.3 | 17.0 % |
| Contextual median profile | 14.1 | 13.2 % |
| Huber robust regression | 7.7 | 7.2 % |
| HistGradientBoosting (L1) | 7.7 | 7.2 % |

### 4.2 Detection accuracy: synthetic injection study
A waste-free synthetic building is built from the reference data: the baseline plus a local block bootstrap of clean residual days. Random waste events of 9 types are injected with known truth (night, early morning, evening, all-day, weekend period, cooling, heating, gradual degradation, spikes). The full detector is then scored with the **official matching rules**: the period must intersect, be at most 2× the true length, and have the correct daypart; the kWh must be within ±30 %. Scenario 0 of every run contains no waste, which measures false alarms.

| Seed | Role | Precision | Recall | F1 | kWh within ±30 % | FP on clean building |
|---|---|---|---|---|---|---|
| 7 | used during development (optimistic) | 0.95 | 0.97 | 0.96 | 0.89 | 0 |
| **2026** | **held out** | **0.85** | **0.86** | **0.85** | **0.89** | **0** |
| **31337** | **held out** | **0.81** | **0.88** | **0.84** | **0.95** | **0** |
| **mean of held-out seeds** | | **0.83** | **0.87** | **0.85** | **0.92** | **0** |

Held-out recall by type (seed 2026 / 31337): night 1.00/1.00, early 1.00/1.00, evening 1.00/1.00, cooling 1.00/1.00, degradation 1.00/1.00, weekend period 0.88/1.00, heating 0.83/1.00, **spike 0.67/0.20**, **all-day 0.63/0.40**. Short spikes (a few hours) and constant all-day loads are the known weak cases. Likely causes, not yet verified: small spikes fall below the 2 %-of-daily-kWh materiality rule, and an all-day load may be reported as separate daypart rows instead of one "bütün gün" row. 52 and 54 events were injected.

**These are synthetic results, not accuracy against the hidden hackathon answers.** No threshold was tuned on the held-out seeds.

### 4.3 Reference dataset result
12 findings, 92,768.5 kWh (7.7 % of 1,199,912.9 kWh). Main findings: Aug 12–Sep 26 working hours (24,254 kWh, cooling); Jun 20–Jul 14 working hours (20,811 kWh); a recurring non-working-day baseload all year (18,543 kWh, +16 % over unoccupied working-day nights on 96 % of non-working days); Apr 7–May 6 shoulder-season working hours (3 rows, 12,915 kWh); Jan 15–31 and Nov 12–28 working hours; Nov 15–30 non-working days.

## 5. Local AI (Qənaətçi) and hallucination control
* Model: `qwen3:30b` through local Ollama, with thinking disabled by default, temperature 0.1 and a JSON-schema constrained output. Responses are validated with pydantic, with 1 retry on malformed JSON.
* **Grounding.** The question is routed to allowlisted deterministic query functions (overview, months, findings, non-working days, equipment, savings, methodology, data quality, twin). Only their outputs are sent as `VERIFIED_CONTEXT`.
* **Post-generation checks.** (1) Evidence IDs that are not in the analysis are removed. (2) Every number in the answer must be traceable to the context, within rounding. Untraceable numbers are listed and shown as a warning. (3) Sentence-level reference check: dates written next to an evidence ID must lie inside that finding's period, which catches the model mixing up two findings. (4) If such a sentence quotes the exact start or end date of exactly one other finding, the ID is corrected deterministically and the correction is shown to the user. This happened in a live test: qwen3:30b attributed EV-02's period to EV-01, and the answer was repaired. All other mismatches are only flagged.
* **Per-finding engineering report** (structured schema): problem, evidence, confirmed facts vs hypotheses, confidence explanation, interventions, immediate, short-term and long-term actions, savings, financial impact, priority and verification steps. Savings figures in the report come from the backend (excess × recovery factor), not from the model.
* **Offline or unavailable.** A deterministic, clearly labelled summary is returned instead of an invented answer.
* **Latency (measured, CPU only).** About 20 s for a short answer with a small context, and 1–3 min for a grounded answer (prompt evaluation is about 50–120 tokens/s, generation 4–17 tokens/s depending on context length). Reports for the 3 largest findings are pre-generated in the background after each analysis and cached on disk.

## 6. Digital twin and simulation
Only building-level totals are measured. Room areas, room loads, indoor temperatures and equipment states are **simulations**: a deterministic procedural inventory, and allocation of the measured hour to rooms. They are always labelled *Simulyasiya*. The optimized-control comparison reuses the calibration of the current-operation allocation, so its reduction is visible. Simulated savings are illustrative and not guaranteed. Anomalies are never attributed to floors.

## 7. Limitations
* One building-level meter: causes are engineering hypotheses (*Təsdiqlənməlidir*) and must be verified on site.
* The baseline learns "normal" from history. Waste present in every comparable hour can only be found by cross-regime comparison.
* The confidence score is heuristic. The synthetic validation uses one building's structure.
* No indoor temperature, sub-meter or BMS data was available. The tariff and emission factor must be entered by the user.

## 8. Wattson Intelligence Engine V2 (branch `feature/wattson-intelligence-v2`, comparison mode)

V2 runs **next to** V1 in the same analysis, on the same contamination-robust baseline. V1 numbers are not changed by
it, and V1 remains the primary result until V2 is approved. The code is in `backend/energenius/intelligence/`.

| Stage | What it does |
|---|---|
| Building profile | Area, staff, working hours and systems are read from the dataset header first, then from Settings. Each value records its source: dataset, user configuration, estimate, assumption or unknown. A mismatch between the dataset and Settings shows a confirmation warning. |
| Occupancy classes | Confirmed empty, low (below 10 % of the reliable peak), normal, high or unknown. Unknown occupancy is never treated as zero. |
| Placebo noise | Exact leave-one-week-out: each week is predicted by Huber and profile models that never saw it. The best model on normal hours is chosen by out-of-sample WAPE. The noise of an anomaly uses the cumulative residuals of normal windows with the same hours of day, day type and number of days, so it is never compared with an hourly MAD. Too few windows → the noise is extrapolated and flagged as unreliable. |
| Recurring Waste Detector | Independent of the ML baseline. Load is compared with an **empty-building reference**: a temperature-band median learned only from quiet hours, refitted iteratively without persistently elevated nights, plus the energy needed by the people actually present. Categories: early start, late stop, non-working-day schedule (holidays reported separately), full load at low occupancy, and night base-load drift. A category becomes **one** finding per recurrence period when at least 60 % of comparable days are elevated and the cumulative excess is at least 2.3 × the noise. |
| Natural experiments | Each elevated day is matched with the most similar efficient day: same day type, ±45 days of season, temperature and occupancy within 0.25 standard deviations. The difference is reported with its dates. This is observational evidence, not proof of cause. |
| Temporary Anomaly Detector | V1's segmentation candidates are re-evaluated: normal edge days are trimmed, the placebo SNR must be ≥ 2.3, energy is split by daypart, and the natural experiment, occupancy, weather, data-quality and alternative-baseline evidence are added. Causal replay gives the first day the anomaly could have been detected using past data only. |
| Cause filter | The baseline is evaluated with the actual occupancy and with the typical occupancy. Above the occupancy range observed in a context, people are allowed linearly using the measured energy per extra person-hour. Increases explained by people (late work, weekend work, shifts, probable events) are listed separately and are not counted as waste. |
| Confidence | A documented weighted score: SNR, placebo, persistence, natural experiment, alternative models, comparables and data completeness, reduced by the occupancy-explained and weather-extrapolated shares. Users see only Yüksək / Orta / Aşağı with the reasons. It is not a calibrated probability, and the uniform "N/N methods agree" badge is removed. |
| Ledger | One allocation per interval: recurring part, temporary part and eligible excess. For every interval, the energy allocated to findings never exceeds the eligible excess (checked). Official findings (≤ 25, priority = energy × confidence) are summed from the ledger. The monthly and annual numbers come from the same ledger. Candidates outside the table are shown separately and never added to the official total. |
| Savings | Energy = preventable waste × implementation rate × category factor. Money = energy × tariff. Scenarios: 50 / 75 / 90 %, editable. For temporary faults only the energy after first detection plus repair time counts. If detection could not be measured causally, an assumed lag is used and labelled as an assumption. |

Outputs: `result.intelligence` (one object used by the V2 panel, Excel V2 sheets, chat topic `v2_mühərrik`, e-mail confidence
and the replay links), plus `ledger_v2.csv` with one row per hour.

### 8.1 V1 vs V2 validation
See `V2_VALIDATION.md` (the reference dataset and a synthetic study with a held-out seed).
