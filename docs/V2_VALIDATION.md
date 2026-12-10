# Wattson Intelligence V2: validation against V1

Status: branch `feature/wattson-intelligence-v2`, comparison mode. V1 remains the primary result until V2 is approved.
The engineering analysis (method 1.1.0) was not changed.

## 1. Reference dataset (2025, A-binası)

Both engines run in the same pipeline run, on the same baseline.

| | V1 | V2 |
|---|---|---|
| Official findings | 12 | 12 (each confirms a V1 finding) |
| Official excess | 92,768.5 kWh | 88,374.3 kWh |
| Recurring non-working-day schedule | 18,543 kWh (Jan 1 – Dec 31) | 14,672 kWh (Jan 1 – Dec 7; recurs on 103 of 118 days, SNR 46, Yüksək) |
| Confidence display | identical "4/4 metod" for 10 of 12 | 5 Yüksək, 7 Orta, each with reasons |
| Edge trimming | Jul 15–18 | Jul 15–16 (2 normal edge days cut) |

* V2's recurring estimate is lower because the empty-building reference includes the energy needed by the duty staff
  present. It owns the energy only where no temporary anomaly owns it; the 551 kWh Nov 15–30 non-working-day episode is
  reported on top of it. There is no double counting: the ledger check passes and the monthly sum equals the official
  total.
* Recurring categories checked and **not** confirmed:
  * early start (elevated on 1 % of working days);
  * late stop (8 %);
  * full load at low occupancy (no such hours);
  * night base-load drift (no level shift).
* Causal replay: 6 of 11 temporary findings would have been detected during the event, with a median lag of 0.5 days
  and a maximum of 3.
* Savings scenarios (base 75 %): 50,053 kWh ≈ 6,256.66 AZN at 0.125 AZN/kWh. Before a causal detection plus 2 repair
  days, 21,636 kWh of temporary waste is not counted as preventable.
* Explained increases: 7 evenings (242 kWh) explained by people present (late work, 1 probable event).

## 2. Synthetic study (held-out seed 4242, 6 scenarios)

**This is synthetic: it is not accuracy against the hidden hackathon answers.** Seed 7 was used during development. Seed
4242 was run once after development was finished, and no threshold was changed after seeing it.

Each scenario adds:
* temporary events (V1 injector);
* recurring faults: one runs all year, one for part of the year;
* 5–6 late-work evenings with many extra people and the energy those people need. These are not waste.

The study uses the official matching rule: date overlap, the same daypart, and a predicted length at most 2× the true
length.

| Metric | V1 | V2 |
|---|---|---|
| Precision | 0.658 | **0.929** |
| Recall | 0.874 | **0.903** |
| F1 | 0.747 | **0.914** |
| Energy within ±30 % | 0.765 | **0.805** |
| People-explained evenings reported as waste (of 29) | 19 | **0** |
| People-explained evenings listed as "Səbəbi olan artım" | — | 29 / 29 |
| Recall: recurring early start (all year / part year) | 0.5 | **1.0** |
| False findings on the waste-free building | **0** | 1 (74 kWh, evening, 7 days) |

The other types (night, evening, early, heating, cooling, degradation, spike, recurring late stop and non-working-day
schedule) have equal recall in both engines. V2 reuses V1's segmentation and is therefore never worse on them.

## 3. Known limitations / open points

* **One small false finding** on the waste-free synthetic building: a 74 kWh evening candidate that V1 rejects with its
  additional filters (≥ 6 % relative excess, ≥ 2 agreeing baselines), which V2 does not apply. A candidate fix is to add
  V1's alternative-agreement gate to V2's official eligibility. It must be validated on a NEW seed, not on 4242.
* The placebo noise uses Huber + profile out-of-sample residuals: HGB takes 16 s per fit on this CPU, which is too slow
  for 52 folds. This is conservative, because their noise is higher than HGB's in-sample noise.
* The empty-building reference is learned at night. Daytime solar gain is not modelled separately.
* Confidence levels are a documented evidence score, not calibrated probabilities.
* Runtime: V2 adds about 35 s per analysis on this CPU.

## 4. Tests
* `backend/tests/test_intelligence_v2.py`: 13 tests covering:
  * recurring waste that the baseline learns as normal;
  * no recurring findings on a waste-free building;
  * the ledger invariant and a single source for totals;
  * evidence-based confidence;
  * the 7-column official table;
  * energy and money kept separate, and the tariff;
  * rate clamps;
  * detection-aware temporary savings;
  * the occupancy cause filter;
  * unknown occupancy never treated as zero;
  * the schedule mismatch warning;
  * duration-matched noise and extrapolation;
  * determinism.
* Existing suite unchanged: 120 passed, 2 skipped (`not slow`). Frontend: `tsc -b` and `vite build` pass;
  `test:sim` 61/61.
