# Wattson AI — Development Progress

## SESSION 4 (2026-12-07) — product design pass + forecasting
- Source snapshot before this session: `.backup/2026-12-07/` (no git repo).
- Design tokens set to the spec exactly (`src/index.css`: hover #11563A, body #64736B, muted #87938B, border #E1E7E2, warning #D99A32, new `forecast`, `forecast-soft`, `warning-soft`, `danger-soft`, `neutral`); violet removed (simulation tags neutral grey-green); card radius 18–20 px, buttons 12 px; content width 1440; page headings 30/34 px. Shared components `src/components/ds.tsx` (PageTitle, Disclosure, Metric, Dialog, InlineState).
- **Forecast (new)**: `backend/energenius/forecast.py` — calendar-profile models (seasonal naive / weekday profile / day-type profile) chosen by rolling-origin chronological backtest (6 weekly origins, no leakage), empirical 80% band from backtest residuals, no weather used, ≥56 days else `insufficient`. Pipeline stage `forecast` (never fails the analysis), `forecast.json` per run, summary in `result.forecast`, endpoint `GET /api/analysis/{id}/forecast` (older runs fitted once from their own cleaned CSV). Reference/bina_B data: WAPE 11.8%, 31% less error than seasonal naive. Page `/forecast` ("Enerji proqnozu"), nav entry under Analitika. Chat topic `proqnoz`.
- Chat: `ai/smalltalk.py` answers purely social messages (salam / necəsən / təşəkkür / sağ ol) instantly (0.04 s vs 40–60 s); anything with a request still goes to Qwen. Prompt: temperatures in DATA are outdoor. Exact-date check: "3 dekabr 2025" → 4970.1 / 5125.9 kVt·saat (matches series).
- Interpretation fix: schema was up to 19 list items in 900 tokens → truncated JSON (`invalid_response`). Now ≤3 items/list (2 cautions), one sentence each, num_predict 1600: 185 s, 757 tokens, 0 dropped.
- Pages: Analytics — 4 metric cards; daily/monthly chart = actual, dashed expected, red finding-based excess (#FCEEEE zone). Control — six categories (soyutma, isitmə, işıqlandırma, insan sayı, iş qrafiki, preventiv xidmət), data-driven cards + one labelled "Ümumi tövsiyə" per category (no invented benefit), comfort line per card, simulations open in a dialog, critical systems visible, audit log + BMS architecture in disclosures. Savings — hero (green value), 4-step non-overlapping accounting (detected → eligible → estimated → simulation), measure cards, scenario bars, tariff/recovery/cost/CO₂ in a "Parametrlər" dialog. Methodology — 4 named stages, general content visible without data, dataset metrics only with a completed analysis, ablation/CV under "Texniki məlumatlar". DataCenter — tabs Dataset yüklə / Aktiv analiz / Analiz tarixçəsi (search, pagination, files inside). Headings per spec. Assistant — general suggestions when no analysis; model name removed from status menu. Failed state shows the real (non-internal) reason.
- Tests: `test_forecast.py`, `test_smalltalk.py`, lifecycle test asserts forecast + instant small talk. 67 passed (incl. slow). `tsc -b` clean, build OK. Screenshots: `outputs/shots/s2` (1440), `s3` (390/820), 0 console errors, 0 overflow. Script: `backend/scripts/ui_shots.py` (use MSYS_NO_PATHCONV=1 from Git Bash).
- Known: Qwen sometimes appends an unprompted follow-up sentence; Twin keeps its overlay layout (stage ~75% + 320 px floating panel) rather than a hard 70/30 split.

## SESSION 3 (2026-12-06) — homepage + navigation redesign
- Design system v2 in `src/index.css`: semantic colour tokens (`page/surface/brand/brand-hover/brand-soft/heading/body/muted/border/warning/danger`), spacing/type CSS variables, `ds-*` component classes (container, card, buttons, tag, metric, segmented control). Legacy token names (`navy`, `teal`, `paper`, …) are aliased to the new green palette, so un-redesigned pages recolour automatically. Font: Inter (`@fontsource-variable/inter`, new npm dependency).
- Shared nav (`src/components/layout/AppShell.tsx`): floating white top navbar (max 1320 px, 68 px, radius 40) with dropdown groups Analitika / Optimallaşdırma / Resurslar (AI məsləhətçisi placed under Resurslar), status popover (backend, AI, active dataset — formerly the sidebar footer), settings icon, "Dataset yüklə" CTA; mobile menu. Dark sidebar removed.
- Logo: user-selected green building logo. Original `docs/brand/energenius-logo-original.png`; web copy `public/brand/wattson-logo.png`, favicon `public/brand/favicon-64.png`.
- Home (`src/pages/Home.tsx`): 42/58 hero, 3D panel + segmented control below it, horizontal active-analysis metrics card, run-progress card, "Əvvəlki analizlər" chips (replaces the city's per-building cards). The city is replaced by a single 12-storey office building in `src/tower/` (Day/Night, energy flow, waste map, drop-to-upload, overview, tour, upload/distribute/scan sequence). `src/city/` is still used for shared scene state (`cityState`, `fx`, `SceneDriver`, `DragBridge`, `StaticInstances`); the other city components are now unused.
- Home typography: Hanken Grotesk (`@fontsource-variable/hanken-grotesk`, imported in Home.tsx) via the `.type-home` wrapper, one weight step heavier (h1 700, cards/metrics/buttons 650, body 450). Chosen because it fully covers Azerbaijani (ə Ə ğ ı İ ş); Figtree, Instrument Sans, Outfit and Manrope lack ə/Ə. Navbar and other pages still use Inter.
- Home refinement (2026-12-06, later): hero headline "Enerjini anla, israfı azalt.", no badge; the 3 %/8 % waste thresholds and Səmərəli/Diqqət/Kritik classes are removed everywhere on Home — the waste map now only shows whether the active analysis found excess (> 0 kWh) plus the measured values. Analysis section = "Binanızın enerji mənzərəsi" bento (measured / expected / estimated excess / savings potential) with a collapsible "Dataset məlumatları".
- AI chat (Qənaətçi, renamed from Qənaət xala; new robot mascot `src/components/chat/Mascot.tsx`): new streaming endpoint `POST /api/ai/chat/stream` (NDJSON deltas, then a fact-checked `done` event with the same guards as `/api/ai/chat`). Compact plain-text `CHAT_PROMPT`, whitespace-free context JSON with floats rounded to 3 decimals (top 6 findings unless the full list is asked for; page directory only for navigation questions; ≤ 6 000 chars), last 4 turns only, `num_predict` 420 (900 when detail is requested), `keep_alive` -1. **All AI calls (chat, reports, warm-up) use the same `num_ctx` (8192)**: Ollama reloads the whole 18 GB model whenever it changes — 3+ min on this machine (env `OLLAMA_KEEP_ALIVE`). The JSON-schema path is kept for finding reports. Benchmark: `backend/scripts/ai_bench.py --mode legacy|stream` → `outputs/ai_bench.jsonl`.
- qwen3:30b here is a thinking-only build (think:false / /no_think ignored), so the streaming chat constrains output to `{"answer": string}` (`CHAT_SCHEMA`) and decodes the string incrementally (`AnswerStream`). Latency, same 2 questions, model resident: old path 229 s / 315 s with nothing shown until the end; new path first text after 40 s / 58 s, complete after 60 s / 74 s (prompt 1 741 / 2 696 tokens; prompt evaluation at ~40 tok/s is the bottleneck on this CPU).
- Dashboard redesign ("Enerji icmalı", src/pages/Dashboard.tsx): 3 KPI cards (measured / model estimate / estimated savings), collapsible "Analitik detallar", one "Enerji sərfiyyatı" chart with Aylıq/Gündəlik toggle plus table and PNG export, the top 3 findings, and a collapsible "Ətraflı analitika" section (timeline, confidence list, data quality). Filters moved into a "Filtrlər" popover with removable active-filter chips. Same derive.ts calculations; FilterBar.tsx is still used by other pages.
- Analytics redesign ("Enerji analitikası", src/pages/Analytics.tsx): underline tabs İstehlak / Baza xətti / Asılılıqlar / Xəritələr / Avadanlıq və qənaət; one consumption card with Saatlıq / Gündəlik / Aylıq (default Aylıq; the hourly view keeps all points and the zoom slider), temperature card below. New shared `src/components/charts/Panel.tsx` (v2 chart card: Ölçülmüş / Model label, minimal legend, "⋯" menu with table view, PNG and technical notes). Filter popover moved from Dashboard.tsx to `src/components/FiltersPopover.tsx` (shared, no visual change). Heatmaps restyled to the green / red palette (used only on this page). Calculations unchanged.
- Waste redesign ("Enerji israfı", src/pages/Waste.tsx): two summary cards (excess of the findings included in the report, and the count of included findings); finding cards (titles from time of day + finding type only, the cause is the analysis' own hypothesis framed as unconfirmed; sorted by excess or date; first 3 + "Daha çox göstər"); evidence in a right-side drawer opened by `?ev=` (with the "Hesabata daxil et" switch, a confidence explanation, methods, context, AI report and source rows); collapsible timeline + full technical table. The page has its own timeline that draws recurring / all-day findings only on the affected days (from the hourly `ts.event` flags); the shared EventTimeline (Dashboard) is unchanged.
- Digital twin redesign ("Rəqəmsal əkiz", src/pages/Twin.tsx + src/twin/BuildingScene.tsx; both used only by this page):
  - **Layout.** Large 3D stage with floating controls: a mode pill (7 modes unchanged), one toolbar (floor selector, day/night, section, plan view, 2D/3D, zoom, reset, fullscreen), a legend card per mode labelled Ölçülmüş / Simulyasiya, and a compact context panel. The panel shows measured, expected (model) and excess for the selected hour; excess is shown only in a selected-finding hour, otherwise "Aşkarlanmayıb".
  - **Simulated data.** Floor and room cards are marked as simulation. Extra values sit under "Ətraflı"; the optimized "−X%" and the backend `evidence_short` text (% and z-score) were removed from the default view.
  - **Time scrubber.** 24 hourly bars of the measured series, the expected line, and finding hours in red; a year strip of finding days (click to jump); play/pause; previous/next day.
  - **Settings.** Building configuration, the low-graphics toggle and a link to /settings are in a "Bina parametrləri" popover.
  - **Scene.** Homepage materials and lighting (stone, slab, reflective glass, Lightformer environment). City blocks, people, road and sea removed; clean rounded platform with lawns, a plaza and a few trees.
  - **Animation and framing.** Explode and floor isolation are animated: floors above the selected one lift. Warm night windows only where simulated lighting is on. Energy path from the substation up the riser. Red facade tint in anomaly mode. Camera framing accounts for the stage aspect ratio and the bottom overlay.
  - **Colour ramps.** `src/twin/layout.ts` uses continuous ramps instead of thresholds.
  - **Mobile.** Legend and scrubber stack below the canvas.
  - **Bug fix.** The timeseries is now requested when the analysis arrives; on a direct page load it was previously never fetched.
- Chat button: 52 px discreet. Other pages were not redesigned (next step: move them onto the `ds-*` classes, max width 1320).
- Verified: `tsc -b` clean, build OK, `ui_e2e.py --base http://127.0.0.1:4173` 12/12 routes, 0 errors.

## SESSION 2 CHECKPOINT (2026-12-03) — read this first
Done in session 2 (verified):
- Frontend compiles (`npx tsc -b` clean, `vite build` OK). `src/App.tsx` rewritten (AppShell + 12 routes + ChatWidget); `src/pages/Home.tsx` new: the original residential/school city (restored from `legacy/` into `src/city/`, fake telemetry removed) is the home centrepiece; dropping a file on the central building runs the REAL upload+analysis job; city buildings are coloured only from real backend analyses.
- Browser E2E (`backend/scripts/ui_e2e.py`, Playwright + installed Chrome): all 12 routes render, 0 console errors.
- API smoke (`backend/scripts/api_smoke.py --ai`): 27/27 checks incl. real qwen3:30b chat + explain-finding.
- AI: CPU-only machine (no GPU) -> qwen3:30b ~1-3 min per grounded answer. Context compacted, timeout 300 s, finding reports persisted on disk + background prefetch (`/api/ai/prefetch/{id}`), structured FindingReport schema, number guard (`unsupported_numbers`), ID/date mismatch guard, `/api/ai/config` (model/think switch).
- Fixed bugs: number parser read "84.225" as 84225 (critical); simulation optimized ratio always 1.0; dashboard KPI disagreed with official totals; fallback answer KeyError; AppShell padding.
- Building identifier column support (ingest `building`, run `building_id`).
- pytest suite `backend/tests` (42 fast tests pass; `-m slow` = full API analysis).
(superseded) Next was: held-out seed validation (`scripts/validate.py --seed 2026/31337`), start/setup scripts, README + METHODOLOGY, final report.

### Final state of session 2 (2026-12-03 evening, verified)
- Held-out synthetic validation (seed 7 = dev seed, not reported as headline): seed 2026 P 0.85 R 0.86 F1 0.85 kWh±30% 0.89; seed 31337 P 0.81 R 0.88 F1 0.84 kWh±30% 0.95; 0 false positives on the clean building in both. Weak types: spike, all-day. Files: `outputs/validation/seed_*.json`; `/api/validation` now returns the held-out mean.
- `docs/METHODOLOGY.md` written (method, ablation, CV, validation, AI guards, limitations).
- `start.ps1`/`stop.ps1` tested for real: start brings up :8000 + :4173 and the model is loaded ~40 s later (warmup moved from Start-Job, which died with the shell, to a detached process; console UTF-8 fixed).
- Home 3D city throttles itself (no post-FX, 24 fps, dpr 1) while an analysis runs; AI prefetch now waits until no analysis job is running. Reason: on this CPU-only PC the WebGL scene + Qwen starved the sklearn baseline (884 s instead of ~36 s).
- `ui_flow.py` (drop dataset on city -> analysis -> evidence) passes with 0 browser errors (293 s with browser + 19 GB model resident); `ui_e2e.py` 12/12 routes, 0 errors; pytest 42 passed.
- Reports page: "7 slaydlıq təqdimat (HTML → PDF)" link (`/api/export/<id>/slides`). Waste evidence tiles: badge layout fixed.
- AI reference repair (`_correct_references` in api.py): qwen3:30b repeatedly cited EV-01 with EV-02's dates for "largest waste" (context verified correct); IDs are now corrected when the exact boundary dates of one other finding are quoted, otherwise flagged. Unit test added (43 fast tests). Final api_smoke --ai: all deterministic checks + chat (318 s, corrected) pass; explain-finding re-checked directly (165 s, no unsupported numbers).
Known limitations: spike/all-day recall; analysis much slower when the AI model and the 3D scene compete for CPU; AI answers 1-3 min.


_Last updated: end of session 1 (2026-12-02/03). Resume from **“Exact next steps”** below._

> **Current state in one line:** the Python detection engine, CLI, official export, savings engine, AI gateway, simulation and FastAPI server are implemented and the CLI has been run successfully. Most new frontend pages are written but **the frontend has never been compiled or run**. `src/App.tsx` still routes to the deleted legacy pages and `Home.tsx` does not exist yet, so `npm run build` **will fail** until step 1 below is done.

---

## 1. Environment facts (verified this session)

| Item | Value |
|---|---|
| Project root | `C:\Users\Ali\Desktop\energenius` (not a git repository) |
| Python | Anaconda 3.13.9 (`python`); packages present: pandas, numpy, scikit-learn 1.8.0, fastapi 0.115.6, pydantic 2.9.2, uvicorn, python-multipart, openpyxl, httpx, pytest, statsmodels, matplotlib. **No new pip installs were needed.** `python-docx` is NOT installed (docx files were read via zipfile). |
| Node | v22.23.0. Existing deps: React 19, Vite 8, TS 7, Tailwind 4, three 0.187, @react-three/fiber 9, drei 10, postprocessing, recharts 3, lucide-react, framer-motion, react-router 7. **No new npm packages were added.** |
| Ollama | 0.40.19 at `http://localhost:11434`. `qwen3:30b` (Q4_K_M, qwen3moe 30.5B) is installed. The AI gateway has **not yet been called end-to-end**. |
| Source data (confidential) | Originals are in `C:\Users\Ali\Desktop\SOCAR_HAKATON\` (dataset xlsx, equipment xlsx, energy_clean.csv, notebook, task docx, report.docx, report_son.docx = unrelated OS report). Copies are in `data/samples/`, which is git-ignored. |
| Old frontend | The residential-city mock UI was **moved, not deleted**, to `legacy/src/` (git-ignored, excluded from the TS build). |

### Reference dataset verification (recomputed by our ingestion; all match the spec)
8,760 rows · 2025-01-01 00:00 → 2025-12-31 23:00 · total **1,199,912.91 kWh** · mean 136.98 · median 47.205 · min 25.71 · max 783.08 · occupancy mean 329.96, max 1,380, min 2 · temperature −2…32 °C · 240 working / 125 non-working days · 2,400 work-hour / 3,360 off-hour / 3,000 non-working-day observations. The header is auto-detected at pandas row 9; metadata rows are parsed into a dict.

### Key data observations (from EDA)
- Temperature is a smooth synthetic sinusoid plus a diurnal cycle.
- Non-working days sit at a flat ~45 kWh/h. Working-day nights (occupancy 4–6, the same as duty staff) sit at ~38 kWh/h. This gap is a recurring non-working-day waste of ~7 kWh/h.
- Clear working-hour (08–17) excess periods: mid/late Jan, Apr 7–May 6, Jun 20–Jul 16/18 (ramp), Aug 12–Sep 26 (Aug 12–20 plus Aug 25–Sep 26), Nov (~Nov 12–28, weaker from Oct 31). There are small off-hour/non-working elevations in March and Nov 15–30.

---

## 2. Completed work

### 2.1 Backend (`backend/`) — new Python package `energenius`
| File | Status | Content |
|---|---|---|
| `energenius/config.py` | done | `BuildingConfig` (floors, rooms_per_floor, optional per-floor rooms/areas, area, staff, work hours, common-area share, validation of impossible configs), `DetectionConfig` (all tunables), `MODEL_VERSION="wattson-hybrid-1.0.0"`, `DATA_DIR`/`OUTPUT_DIR` (env overridable). |
| `energenius/ingest.py` | done | Excel/CSV reading (delimiter sniffing, encodings incl. BOM, decimal commas), automatic header-row detection, AZ/EN column mapping with Azerbaijani letter folding, manual mapping, `SchemaError` carrying candidate columns, metadata extraction, SHA-256 fingerprint, equipment workbook parser. |
| `energenius/preprocess.py` | done | Builds a new clean frame (raw is never modified). Handles invalid timestamps, sub-hourly aggregation, duplicates (keep first), reindexing to a full hourly range (missing energy stays NaN, never 0), negatives → NaN, zero energy flagged, implausible temperatures, interpolated temperature (flagged), occupancy imputation (flagged), calendar from the dataset (per-date majority) or a weekday fallback, hour-type mismatch check, quality issues and transformations list, summary stats. ⚠ The `extreme_energy` info issue fires 2,373× on the reference data (bimodal load) — cosmetic, should be scoped per regime. |
| `energenius/features.py` | done | Time/cyclic/season features, HDD/CDD, rolling temperatures (thermal inertia), occupancy features, official dayparts. Night (23:00–04:59) crosses midnight: 23:00 belongs to the next morning's `part_date`, and that day's calendar decides workday vs non-working (clamped at the dataset end). `BASE_FEATURES` contain **no energy and no month/day-of-year** (no leakage, cannot memorise waste periods). |
| `energenius/baseline.py` | done | Three baselines: `HGBModel` (HistGradientBoosting, L1 loss), `HuberModel` (own IRLS Huber on a degree-day hinge design — sklearn's HuberRegressor was too slow), `ProfileModel` (workday × hour × 3 °C temperature-bin median with hierarchical fallback). `contamination_mask`: stage 0 is a quantile(0.3) HGB, then per-series daily CUSUM `core_segments` exclusion plus hourly z trimming, repeated 4×. `_coverage_guard` re-admits the lowest-residual whole daypart-days so that every workday × daypart × 2 °C cell keeps ≥45% (prevents extrapolation bias in hot or cold bands). Final expected = **median of the 3 baselines**. kNN comparable-hour matching (Method C). IsolationForest (auxiliary only). |
| `energenius/segments.py` | done | Daily daypart residual series (night/early/work/evening on working days plus all hours of non-working days), max-sum (CUSUM-equivalent) segments, `core_segments` (strong cores at k=2.5σ, boundary extension at 1σ, `_split_on_normal` splits chains across normal stretches), `split_level_changes` (binary segmentation at clear level steps; ramps are not split). **Scoring insight:** the jury merges pieces of one event (volumes summed) but one row covering two events can match neither, so splitting is the safer error. |
| `energenius/detect.py` | done | Hybrid detection. Recurring non-working-day rule: non-working days vs **unoccupied working-day nights** with 3 independent references (night HGB, early-morning HGB, temperature-band median); the systematic excess is attributed to non-working days and their official expected becomes `min(model, reference)`. Period segments per daypart. Spikes (hourly z>6 and >30% of expected). `_merge_allday`: constant added kW visible in ≥3 off-hour dayparts, or ≥2 plus non-working days, with per-hour excess ratio ≤2 becomes `bütün gün`; the work-hour part is estimated as constant × work hours, and rel_excess uses the measurable off-hour part. Event excess = Σ signed residual over the recurrence mask. Uncertainty = min/max over alternative baselines, kNN and ±1.96σ√n·AR inflation. Heuristic confidence = 0.4 statistical + 0.3 method agreement + 0.2 magnitude + 0.1 duration (documented as not a probability). Rule-based hypotheses by daypart × temperature (cooling/heating/deadband/schedule/non-working/baseload, plus a degradation note when the trend is positive) with confirmation and prevention text. Selection: confidence ≥0.45, rel ≥6%, ≥2 agreeing methods, excess ≥2% of the mean daily kWh, spikes need ≥2 hours, at most 25. IDs `EV-<FP6>-NN`. Azerbaijani short evidence text. |
| `energenius/savings.py` | done | Each selected finding is assigned to exactly one intervention (schedule / cooling / heating / deadband / baseload) via hourly masks, so there is no double counting. The simulation layer (occupancy-based lighting/plug control) applies only to working hours not covered by findings. Conservative/base/optimistic scenarios, recovery overrides, user tariff (default **None → "Məlumat daxil edilməyib"**), emission factor (None by default), implementation cost → payback, annualisation. |
| `energenius/export.py` | done | Official table with exactly the 7 columns (`№, Başlanğıc tarixi, Son tarix, Günün hissəsi, Artıq istehlak, kVt·saat, Ehtimal olunan səbəb, Sübut (qısa)`), ≤25 rows, allowed dayparts check, YYYY-MM-DD dates, formula-injection neutralisation. XLSX with sheets: Tapıntılar, Ətraflı sübut, Qənaət fərziyyələri, Məlumat keyfiyyəti, Avadanlıq, Metadata. Include/exclude by ID. |
| `energenius/pipeline.py` | done | `run_analysis()` with 10 real stages and a progress callback, timings, result JSON contract (analysis_id, fingerprint, model params, software versions, KPIs, monthly, events, savings, equipment check, baseline CV, limitations). Writes `outputs/runs/<id>/result.json`, `timeseries.json`, `event_rows.json`, `cleaned_with_baseline.csv` and exports. |
| `energenius/validation.py` | done | `baseline_cv` (6 contiguous blocks, clean rows only, 5 models incl. naive global-mean and hour×workday mean; MAE/RMSE/MedAE/WAPE/bias/95% coverage, per regime). `run_synthetic`: waste-free synthetic building (baseline + local ±30-day block bootstrap of clean residual days, excluding days near detected non-recurring events), 9 injected event types with random dates, lengths and magnitudes, official matching rules (intersection, ≤2× length, correct daypart, ±30% energy), per-type recall, **ablation** (naive threshold, hybrid without selection, hybrid selected). |
| `energenius/simulation.py` | done | Procedural room inventory (10 room types, deterministic sha256 seeds, areas fit within usable area, essential rooms flagged). `snapshot()` allocates the measured building hour to simulated rooms (baseline vs optimized control). `precondition()` RC-model comparison of fixed 05:00 / too-early 03:00 / adaptive start. All outputs are labelled Simulyasiya. |
| `energenius/presentation.py` | done | 7-slide markdown generated from the current analysis (no invented numbers). |
| `energenius/ai/prompt.py` | done | Centralised Qənaət xala system prompt (master-prompt text plus JSON-only instruction) and the greeting. |
| `energenius/ai/gateway.py` | done, **untested live** | Backend → Ollama `/api/chat`, `think:false`, `format`=JSON schema, temperature 0.1, num_predict 1024, num_ctx 8192, `/no_think` appended, `<think>` stripping, pydantic `AIAnswer` validation, 1 retry, single-flight semaphore, queue depth, LRU cache (128), health check (`/api/tags`, `/api/version`, `/api/ps`), warmup (keep_alive 30m), env config. |
| `energenius/ai/context.py` | done | Allowlisted deterministic facts router (overview, month totals via Azerbaijani month-stem detection, event briefs, non-working comparison, equipment, savings, methodology/validation, data quality, an explicit "no measured indoor temperature" statement, twin config), page list for navigation, deterministic fallback answer. |
| `energenius/api.py` | done, **never started** | FastAPI with all master-prompt endpoints: health, datasets upload/list/preview/quality/mapping/delete, analysis run (thread job with real stage states)/jobs/active/activate/summary/timeseries/findings/equipment, findings/{eid} and evidence (±7-day window, hourly profile, traceable source rows), savings/compute, building config GET/PUT, simulation/run and precondition, audit log, ai health/warmup/chat/explain-finding/greeting, export official/xlsx/csv/cleaned/presentation/package (zip), validation. Security: 30 MB limit, extension allowlist, xlsx magic check, filename sanitisation, ID regex validation, CORS limited to localhost:5173/4173. |
| `backend/detector.py` | done, **run successfully** | Standalone CLI (no frontend, no LLM). |

### 2.2 Frontend (`src/`) — rewritten, light theme, Azerbaijani UI
| File | Status |
|---|---|
| `vite.config.ts` | `/api` proxy → `ENERGENIUS_API` (default `http://127.0.0.1:8000`), host 127.0.0.1, long proxy timeout. |
| `src/index.css` | New tokens: navy #102D42, teal #087F78, green #176B4D, mint, amber, red, slate; utility classes (card, btn, chip, input, tbl), mascot animations, reduced-motion. |
| `src/lib/types.ts`, `api.ts`, `format.ts`, `derive.ts` | API contract types, fetch client, Azerbaijani formatting, validated dataviz palette (reference categorical order; `C.actual=#257de0`, `C.expected=#f47230`, excess `#dc3c3d`; validator run: the earlier custom palette FAILED so the reference palette is used), client-side filtering/aggregations, CSV download. |
| `src/state/store.ts` | New external store (active analysis, timeseries cache, AI health, building, filters, excluded IDs, prefs persisted in localStorage, pageState for AI context). |
| `src/components/ui.tsx` | Provenance badges (Ölçülmüş məlumat / Model tərəfindən hesablanıb / Simulyasiya / Fərziyyə / Təsdiqlənməlidir), PageHeader, Card, Kpi, Notice, NeedsAnalysis, Segmented, ConfidenceBar, DaypartTag. |
| `src/components/layout/AppShell.tsx` | Navy sidebar with the 12 sections, backend/AI status dots, "Tarixi məlumatların analizi" badge, mobile drawer. |
| `src/components/FilterBar.tsx`, `charts/ChartCard.tsx`, `charts/EventTimeline.tsx`, `charts/Heatmaps.tsx` | Filters (dates, month, day type, dayparts, min confidence); chart frame with table toggle and PNG export; Gantt-style timeline (click → evidence); hour×month and calendar heatmaps. |
| `src/components/chat/*` | `Xala.tsx` (original SVG mascot), `Chat.tsx` (shared conversation, suggestions, stop/cancel, offline banner), `ChatWidget.tsx` (floating bottom-right widget with live status), `AnswerView.tsx` (safe rendering, page links, evidence-ID chips, deterministic-fallback banner). |
| Pages | `DataCenter`, `Dashboard`, `Analytics` (5 tabs, ~20 charts), `Waste` (event table plus evidence panel with 4-layer hypothesis and AI explain), `Twin`, `Control`, `Savings`, `Assistant`, `Reports` (submission centre), `Methodology` (CV, synthetic, ablation), `Settings` (building config presets 12×55 / 8×40 / 16×60, per-floor rooms, prefs). |
| `src/twin/layout.ts`, `BuildingScene.tsx`, `FloorPlan2D.tsx` | Procedural admin tower (podium, entrance canopy, glass floors, instanced mullions, core, rooftop chillers/AHU/fans, energy-flow particles, Baku seafront hint, city blocks, trees, walking people), instanced rooms coloured per mode, floor/room picking, exploded floors, section clipping, top-down, reset/zoom, night mode; 2D SVG fallback. **Not yet compiled or visually checked.** |

### 2.3 Other files
- `.env.example` (frontend API plus Ollama variables) and `.gitignore` (data/, outputs/, *.xlsx, legacy/, venvs ignored).
- `legacy/src/` holds the old residential UI (archived).
- Removed from `src/`: old pages, city components, mock data, services, old Navbar/PageShell/ChartFrame (copies are in `legacy/`).

---

## 3. Results obtained so far (actually executed)

### Reference dataset (CLI; most recent full run = after patch 2, *before* the level-change split patch)
7 selected findings, ~92.8k kWh (7.7% of consumption). Totals here are recomputed from the listed rows:

| # | Period | Daypart | kWh |
|---|---|---|---|
| 1 | 2025-01-01 → 2025-12-31 | qeyri-iş günü (recurring) | 18,544 |
| 2 | 2025-01-15 → 01-31 | iş saatları | 5,034 |
| 3 | 2025-04-07 → 05-06 | iş saatları | 12,915 |
| 4 | 2025-06-20 → 07-18 | iş saatları | 23,711 |
| 5 | 2025-08-12 → 09-26 | iş saatları | 24,254 |
| 6 | 2025-11-12 → 11-28 | iş saatları | 7,747 |
| 7 | 2025-11-15 → 11-30 | qeyri-iş günü | ~565 |

The previous-analysis hypotheses (Apr 7–May 6, Jun 20–Jul 16, Aug 25–Sep 26, recurring non-working ≈21.5k) are broadly reproduced. Differences: Aug starts at Aug 12, and the Nov/Jan magnitudes differ. **The reference must be re-run after the split patch** — Aug 12–Sep 26 may now split into two rows, which is fine for scoring.

### Synthetic validation (`outputs/synthetic_validation.json`, 12 scenarios, seed 7, final code) — SYNTHETIC, not hidden-answer accuracy
| Approach | Precision | Recall | F1 | ±30% energy | FP on clean building |
|---|---|---|---|---|---|
| Naive threshold (daypart mean + 2σ) | 0.30 | 0.57 | 0.35 | 0.21 | 35 |
| Hybrid, all candidates | 0.71 | 0.99 | 0.82 | 0.88 | 3 |
| **Hybrid, official selection** | **0.95** | **0.97** | **0.96** | **0.89** | **0** |

Recall by type: evening 1.0, heating 1.0, early 0.875, allday 1.0, weekend_period 1.0, degradation 0.89, night 1.0, cooling 1.0, spike 1.0.

### Runtime
Full analysis ≈ 30–105 s depending on CPU load (baseline stage 16–48 s; the report stage includes the 5-model blocked CV, ~8–15 s). One synthetic scenario takes ~20–30 s.

---

## 4. Known bugs / incomplete items
1. **Frontend does not build yet:** `src/App.tsx` imports the removed pages and old Navbar; `src/pages/Home.tsx` is missing; `src/main.tsx` still imports `@fontsource/instrument-serif` (harmless but unused). Never type-checked: expect TS errors (recharts v3 typings for `onClick`/`Tooltip content`, `three-stdlib` OrbitControls type import, unused imports such as `Area`/`ReferenceArea` in Dashboard and `useRef` in Control, possible `instancedMesh` typing).
2. `BuildingScene.tsx`: the room visibility expression in the rooms `useEffect` is convoluted (floor isolation logic) and needs visual testing; there is a per-instance `new THREE.Euler` allocation in `setInst` (minor perf); the clipping plane constant is fixed at x=0.
3. `Twin.tsx`: the floor "Optimallaşdırılmış" line contains a no-op expression.
4. `preprocess.py`: the `extreme_energy` info issue is over-triggered (should be per regime).
5. API never started; endpoints untested (e.g. `/api/savings/compute` rebuilds a frame from timeseries — verify; `_find_event` scans all runs).
6. AI gateway never exercised against qwen3:30b; JSON-schema `format` support is assumed from Ollama 0.40.19 — verify, and fall back to `format:"json"` if needed.
7. `validation.py`: the `only` param skips scenarios but the aggregate is still computed over all of them; `candidates` debug field present (fine).
8. The `DataCenter` equipment upload sets `active_equipment` in state; a subsequent run uses it automatically (intended, but should be visible in the UI).
9. The analysis job runs in a thread; a stuck job blocks new runs (409) until the process restarts.

---

## 5. Remaining tasks from the master prompt (not started)
- **Home page** (`src/pages/Home.tsx`): hero with headline “Enerjini anla. İsrafı aşkarla. Gələcəyi qoru.”, supporting text, BuildingScene centrepiece with toggles (day/night, waste viz = anomaly mode, occupancy viz, current vs optimized), floor select, KPI strip from the active analysis, primary CTA → `/data`, secondary → `/twin`.
- **App.tsx** rewrite: AppShell + routes `/ /dashboard /data /analytics /waste /twin /control /savings /assistant /reports /methodology /settings` + ChatWidget + initial `refreshActive()/refreshAI()/loadBuilding()` + periodic AI health.
- Windows scripts: `setup.ps1`, `start.ps1`, `stop.ps1` (check python/node/ollama, `npm install`, start `uvicorn energenius.api:app --host 127.0.0.1 --port 8000` from `backend/`, start `npm run dev`, print URLs; no admin rights, no policy changes).
- `README.md` rewrite (all sections in §79) plus `docs/METHODOLOGY.md` (why it works, architecture/data-flow diagram, why not Isolation Forest/threshold/LLM alone, limitations) plus API docs (FastAPI `/docs` exists automatically).
- `backend/requirements.txt` (pandas, numpy, scikit-learn, fastapi, uvicorn, python-multipart, pydantic, openpyxl, httpx, pytest).
- Pytest suite `backend/tests/`: ingest (raw xlsx, clean csv, header shift, alt names, missing optional cols, semicolon + decimal comma, BOM), preprocess (duplicates, gaps, negatives, leap year 8,784 rows, partial year, sub-hourly), regression stats (exact reference totals/monthly), detection on synthetic injections (night, weekend, midnight-crossing, boundary events, no-waste case), export format validation, savings ≤ budget, building-config validation (12×55, 8×40, invalid), simulation determinism, AI gateway with a mocked Ollama (malformed JSON, timeout, unavailable), API integration with TestClient.
- Frontend: `npm run build` clean; browser E2E (Playwright not installed — use the `run`/browser skill or manual) of the full §71 workflow; responsive and keyboard checks.
- Re-run the reference analysis and synthetic validation with the final code; record runtimes (§72).
- Tariff: keep manual (no verified Tariff Council value was researched). Optional: research the official tariff and document it with source/date.
- Optional polish: ablation chart; bloom/postprocessing on night scene; OCR of report.docx not needed.

---

## 6. Exact next steps (priority order)
1. **Make the frontend compile:** write `src/App.tsx` (routes + AppShell + ChatWidget + bootstrap effects), write `src/pages/Home.tsx`, remove the instrument-serif import from `main.tsx`, run `npx tsc -b` and fix all type errors, then `npm run build`.
2. **Start the backend** (`cd backend; python -m uvicorn energenius.api:app --host 127.0.0.1 --port 8000`) and smoke-test with curl: upload `data/samples/Dataset_2025_ENERGY_AI_HACKATHON_v2.xlsx` (kind=energy) and the equipment xlsx (kind=equipment), run, poll the job, then fetch summary/timeseries/findings/evidence/export xlsx/csv/package, simulation, savings/compute.
3. **Test the AI end-to-end** with qwen3:30b: `/api/ai/health`, `/api/ai/chat` ("İyul ayında nə qədər enerji sərf olunub?", "7-ci mərtəbənin temperaturu neçə dərəcədir?"), `/api/ai/explain-finding`. Check JSON-schema output, latency and Azerbaijani quality; adjust `format` if needed.
4. Run `npm run dev`, open every page in a browser, and fix UI/3D bugs (twin floor isolation, picking, section, 2D fallback, chat widget overlap).
5. Re-run the CLI on the reference dataset with the final detector, plus `--validate 12`; copy results into the docs.
6. Write the pytest suite (§5) and run it; record actual results.
7. `setup.ps1` / `start.ps1` / `stop.ps1`, `requirements.txt`, README, `docs/METHODOLOGY.md`.
8. Test dataset replacement (upload a modified/synthetic dataset, e.g. a leap-year or 8×40 config) and confirm all pages update; test offline.
9. Final developer report (§82).

---

## 7. Commands that work now
```powershell
# CLI (verified):
cd C:\Users\Ali\Desktop\energenius\backend
$env:PYTHONIOENCODING="utf-8"
python -W ignore detector.py ..\data\samples\Dataset_2025_ENERGY_AI_HACKATHON_v2.xlsx --equipment ..\data\samples\Avadanliqlar_Uzre_Illik_Istehlak_2025_v2.xlsx --out ..\outputs\reference_run
# synthetic validation (slow, ~6 min):
python -W ignore detector.py ..\data\samples\Dataset_2025_ENERGY_AI_HACKATHON_v2.xlsx --out ..\outputs\validation_run --validate 12
# API (written, not yet started):
python -m uvicorn energenius.api:app --host 127.0.0.1 --port 8000
# Frontend (will fail until step 1):
cd ..; npm run dev   # http://127.0.0.1:5173, proxies /api
```
CLI options: `--floors --rooms --area --staff --work-start --work-end --tariff --min-confidence --validate N`. Note: on Windows set `PYTHONIOENCODING=utf-8`, because the console code page cp1252 breaks Azerbaijani print output.

---

## 8. Important technical decisions
- **The LLM never computes numbers.** All kWh values, dates and counts come from deterministic code; Qwen receives a VERIFIED_CONTEXT built by allowlisted query functions; unknown evidence IDs are stripped from answers; when offline, a deterministic labelled fallback is returned (never a fabricated model answer).
- **Baseline without leakage or calendar memorisation** (no energy lags, no month/doy); contamination-robust training (quantile start, CUSUM exclusion, coverage guard); ensemble median of 3 models.
- **Waste is one-sided:** the lower part of a context cell estimates normal.
- **Recurring non-working-day waste** is detectable only cross-regime (vs empty working-day nights), with 3 independent references.
- **Excess = signed residual sum over the recurrence mask** (unbiased for the ±30% criterion), not Σmax(0, r).
- **Prefer splitting over merging** (official duplicate rule).
- **Dayparts:** night = 23:00–04:59 dated by the morning; non-working days use their own category regardless of clock hour.
- **Savings:** one intervention per hour, recovery factors are explicit assumptions, no invented tariff/CO₂/prices.
- **Simulation:** room values are allocations of the measured building hour, always labelled Simulyasiya; anomalies are never attributed to floors.
- **Security:** localhost-only backend, CORS allowlist, upload limits and validation, formula-injection protection, data/ and outputs/ git-ignored.
- **Dataviz:** validated reference categorical palette, one-axis charts only, table view plus PNG export on every chart.

## 9. Scratch files (outside the project, may be lost)
`C:\Users\Ali\AppData\Local\Temp\claude\scratch\` holds the EDA plots, `patch*.py` (already applied) and `syn.py` (synthetic runner: `python syn.py` writes `outputs/synthetic_validation.json`; `python syn.py 0,1,4` runs selected scenarios). Nothing there is required to resume.

A copy of that runner is saved in the project as `backend/scripts/synthetic_runner.py` (run it from `backend/`; it writes `../outputs/synthetic_validation.json`).
